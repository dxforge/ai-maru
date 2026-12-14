import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  MessageChannelMain,
  Notification,
  nativeTheme,
  powerMonitor,
  screen,
  shell,
  utilityProcess
} from 'electron'
import {
  canvasPaste,
  copyFormats,
  createCanvasRequests,
  docSaver,
  ownerOf,
  putCanvas,
  type CellOf
} from './canvas'
import {
  closePaneDialog,
  createQuitPermission,
  QUIT_OUTCOMES,
  quitDialog,
  runningDialog,
  runningPanes,
  runningProgram,
  stopJobDialog,
  type Dialog,
  type ProgramDeps
} from './close-confirm'
import {
  AfterReply,
  CliError,
  listenCli,
  optionalBoolean,
  REFUSED,
  type Handlers
} from './cli-server'
import { configDir, configFile, readConfigFile, watchConfig } from './config-file'
import { createDesktopNotifications, type DesktopNotice } from './desktop-notification'
import { gitHead } from './git'
import { createInbox } from './inbox'
import { mcpHandlers } from './mcp'
import { installCommandMenu } from './menu'
import { createMonitor } from './monitor'
import { isDevReload } from './navigation'
import { createPanes } from './pane'
import { ptyCli } from './pty-cli'
import { isObject } from '../shared/object'
import { roomHandlers } from './room'
import { createWindowReady } from './window-ready'
import { createJobs, JOB_REPLY_MS } from './job'
import { removeTmpFiles } from './json-file'
import { createLauncherStore, listDirs, notDirectory } from './launcher'
import { longestExistingPaths, openLink, type LinkOpener } from './links'
import { createPortWatch, readPorts } from './ports'
import {
  checkRestart,
  rendererGoneDialog,
  restartDialog,
  restartOutcome,
  restartRefusal,
  type RendererGone,
  type RestartCheck
} from './restart'
import {
  appSocketPath,
  capturePty,
  foreground,
  foregroundCwd,
  killPty,
  keepAttachable,
  killPtys,
  liveRecords,
  JOB_KILL_TIMEOUT_MS,
  JOB_SPAWN_TIMEOUT_MS,
  QUIT_TIMEOUT_MS,
  processExists,
  ptyExit,
  readRecord,
  runDir,
  ptyLive,
  spawnPty,
  startDir,
  subscribeState,
  utf8Locale,
  waitPtyExit,
  writePtyInput,
  type CliAccess
} from './pty'
import { readLoginStartedMs } from './login-session'
import type { OpenRequest } from './pty-host'
import { createHostLink } from './host-link'
import { createPtyCells } from './pty-cells'
import { createPtyStates } from './pty-state'
import { claudeNotificationHandlers } from './claude-notification'
import { createSeen } from './seen'
import {
  createStateStore,
  initialState,
  readState,
  removeOldStateFiles,
  startRestore,
  stateFile,
  type FinishOptions,
  type Outcome,
  type StateStore
} from './state'
import {
  lostInstance,
  runLsappinfo,
  secondInstanceAction,
  TAKEOVER_REQUEST,
  takeOver,
  waitGone
} from './takeover'
import {
  initialPlacement,
  presentWindow,
  showsInactive,
  trackWindowState,
  windowBounds,
  type WindowState
} from './window-state'
import { jobName, type JobView } from '../shared/job'
import { isPathCandidates } from '../shared/link'
import { paneRows } from '../shared/pane-list'
import type { CloseAnswer, PaneReply, PaneRow } from '../shared/pane'
import { statusText } from '../shared/program-status'
import {
  joinTables,
  parseScreen,
  paneShowing,
  screenPanes,
  type Restore,
  type ScreenState,
  type ViewPrefs
} from '../shared/screen'
import { isPaneId, isPtyId, newPtyId, type PtyOpen } from '../shared/pty'
import { GHOSTTY, isLight, parseWindowTheme, type WindowTheme } from '../shared/theme'

const runFile = promisify(execFile)

function ptyDir(): string {
  return runDir(app.getPath('userData'))
}

const capturePtyText = (pty: string): Promise<string> => capturePty(ptyDir(), pty, JOB_REPLY_MS)
const pastePtyText = (pty: string, text: string): Promise<'written' | 'exited'> =>
  writePtyInput(ptyDir(), pty, text, JOB_REPLY_MS, true)

function coreBin(override: string | undefined, name: string): string {
  return (
    override ??
    (app.isPackaged
      ? join(process.resourcesPath, 'bin', name)
      : join(app.getAppPath(), '../core/target/debug', name))
  )
}

function ptyBin(): string {
  return coreBin(process.env.MARU_PTY_BIN, 'maru-pty')
}

function resourceDir(name: string): string {
  return app.isPackaged
    ? join(process.resourcesPath, name)
    : join(app.getAppPath(), 'resources', name)
}

function cliAccess(): CliAccess {
  return {
    socket: appSocketPath(ptyDir()),
    bin: coreBin(process.env.MARU_CLI_BIN, 'maru')
  }
}

function sendToWindows(channel: string, ...args: unknown[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, ...args)
  }
}

// 재시작한 앱의 monitor 는 표를 되살리기 전에도 붙으므로, 보류한 알림은 되살린 뒤에 보낸다.
let jobs: ReturnType<typeof createJobs> | null = null
let jobsRestored: Promise<void> = Promise.resolve()

const shellPidOf = async (id: string): Promise<number | null> =>
  (await readRecord(ptyDir(), id))?.shell_pid ?? null

const monitor = createMonitor({
  shellPidOf,
  onSubscribe: (pty) => void jobsRestored.then(() => jobs?.subscribed(pty))
})

const inbox = createInbox({ isLive: (id) => ptyLive(ptyDir(), id), emit: monitor.emit })

// 창은 하나다.
function mainWindow(): BrowserWindow | undefined {
  return BrowserWindow.getAllWindows()[0]
}

const ptyCells = createPtyCells()

function ptyLabel(pty: string): string | undefined {
  const row = currentPaneRows()?.find((r) => r.pty === pty)
  if (row) return row.title
  const job = jobs?.get(pty)
  return job && jobName(job)
}

function bringToFront(win: BrowserWindow | undefined): void {
  if (win?.isMinimized()) win.restore()
  win?.focus()
}

// macOS 에서는 띄운 알림 객체가 GC 되면 눌러도 click 이 오지 않으므로 객체를 쥐고 있는다. macOS 는 알림 센터로 넘어간 알림의
// close 를 알리지 않을 수 있어서 pty 마다 마지막 알림만 쥔다. 그래서 같은 pty 의 앞 알림을 누르면 아무 일도 없고, 뒤 알림을 누르면
// 그 pane 을 연다.
const shownNotifications = new Map<string, Notification>()

function showNotification(pty: string, notice: DesktopNotice, clicked: () => void): void {
  // e2e 의 창(`unobtrusive`)은 OS 포커스를 받지 않아, 포커스 조건만 보면 테스트가 사용자의 화면에 알림을 띄우므로 e2e 에서는
  // 띄우지 않는다.
  if (unobtrusive || !Notification.isSupported()) return
  const n = new Notification(notice)
  shownNotifications.set(pty, n)
  const drop = (): void => {
    if (shownNotifications.get(pty) === n) shownNotifications.delete(pty)
  }
  n.on('close', drop)
  n.on('failed', drop)
  n.on('click', () => {
    drop()
    clicked()
  })
  n.show()
}

const desktopNotifications = createDesktopNotifications({
  now: Date.now,
  focused: () => BrowserWindow.getFocusedWindow() !== null,
  label: ptyLabel,
  status: (pty) => statusText(ptyStates.records(pty)),
  show: showNotification,
  open: (pty) => {
    const win = mainWindow()
    if (!win || win.isDestroyed()) return
    bringToFront(win)
    win.webContents.send('pane:select', { pty })
  }
})

// renderer 가 `pty:viewed` 로 알린, 입력 focus 를 가진 pane 의 pty. renderer 를 다시 읽으면 renderer 가 다시 알리기 전까지 보고 있는 pty 가 없는 것으로 친다.
let viewedPty: string | null = null

// main 은 renderer 가 붙어 있든 아니든 pty 마다 상태 구독을 열어 마지막 상태를 든다(`docs/contracts/pty-state.md` 의 "main 이 pty 마다 상태를 구독해 든다").
const ptyStates = createPtyStates({
  subscribe: (id, on) => subscribeState(ptyDir(), id, on),
  isLive: (id) => ptyLive(ptyDir(), id),
  emit: (pty, entry) => sendToWindows('pty:state', pty, entry),
  notified: desktopNotifications,
  viewing: (pty) => pty === viewedPty,
  doneWhileViewed: (pty, records) => void seen(pty, records)
})

const seen = createSeen({
  records: ptyStates.records,
  run: async (args) => {
    const cli = cliAccess()
    await runFile(cli.bin, args, { env: { ...process.env, MARU_SOCKET: cli.socket } })
  }
})

const windowReady = createWindowReady()
const cellOf: CellOf = (pty) => jobs?.cellOf(pty)
const panes = createPanes(
  (channel, id, arg) => {
    const win = mainWindow()
    if (!win || win.isDestroyed()) return false
    win.webContents.send(channel, id, arg)
    return true
  },
  cellOf,
  (pty) => screenPanes(currentScreen()).panes.find((p) => p.ptyId === pty)?.id,
  windowReady
)

const devServer = Boolean(process.env.ELECTRON_RENDERER_URL)
// renderer 가 보낸 마지막 화면. 자주 오고 읽는 일은 드물므로, 받은 값을 그대로 두었다가 읽을 때 `parseScreen` 으로 검사한다.
let lastScreen: unknown = null

function currentScreen(): ScreenState | null {
  return parseScreen(lastScreen)
}

function currentPaneRows(): PaneRow[] | null {
  const screen = currentScreen()
  return screen && paneRows(screen.workspaces, ptyStates.state, process.env.SHELL, process.env.HOME)
}
let restarting = false
let store: StateStore | null = null
let outcome: Outcome | null = null
// `outcome` 이 `keep` 이 아닐 때 끝내며 남길 pty. 설치된 앱이 붙을 수 있다고 재시작 확인이 고른 pty 이므로, 이 앱이
// 붙을 수 있는 버전으로 다시 거르지 않는다(`restartOutcome`). 설치본은 이 앱보다 높은 버전도 받을 수 있다.
let keptPtys = new Set<string>()
let savedWindow: (() => WindowState) | null = null

/**
 * 변경이 쏟아질 때(창을 끌어 옮기는 동안 `move`, 출력마다 바뀌는 제목) 한 번에 모아 쓴다. 앱이 죽으면 마지막 0.5초의
 * 변경만 잃는다.
 */
const STATE_DEBOUNCE_MS = 500

function viewPrefs(): ViewPrefs {
  const { viewMode, sidebar, folded, canvas } = store?.view() ?? {}
  return { viewMode, sidebar, folded, canvas }
}

function openPaneCount(): number {
  const screen = currentScreen()
  return screen ? screenPanes(screen).panes.length : (store?.paneCount() ?? 0)
}

const DEFAULT_WINDOW_THEME: WindowTheme = {
  background: GHOSTTY.background,
  mode: isLight(GHOSTTY) ? 'light' : 'dark'
}
let theme: WindowTheme | null = null

function applyTheme(next: WindowTheme): void {
  if (theme && next.background === theme.background && next.mode === theme.mode) return
  theme = next
  store?.setTheme(next)
  // 창 틀이 시스템 설정 대신 터미널 배경을 따라야, 어두운 터미널 위에 밝은 타이틀바가 뜨지 않는다.
  nativeTheme.themeSource = next.mode
  const win = mainWindow()
  if (win && !win.isDestroyed()) win.setBackgroundColor(next.background)
}

function versionsFile(): string {
  return process.env.MARU_STATE_VERSIONS_FILE ?? resourceDir('state-versions.json')
}

function restartCheck(): Promise<RestartCheck> {
  return checkRestart({ devServer, bin: ptyBin(), versionsFile: versionsFile(), dir: ptyDir() })
}

/** 쓰지 못하면 던진다. 다음에 뜬 앱이 고른 결과를 모르기 때문이다. */
function finishWith(o: Outcome, options?: FinishOptions, keep: string[] = []): void {
  if (outcome) return
  try {
    if (savedWindow) store?.setWindow(savedWindow())
  } catch {
    // 창이 이미 닫혔다. 마지막으로 알린 창 상태가 남아 있다.
  }
  if (o === 'keep') jobs?.detach()
  try {
    store?.finish(o, options)
  } catch (err) {
    if (o === 'keep') jobs?.resume()
    throw err
  }
  settle(o, keep)
}

function settle(o: Outcome, keep: string[]): void {
  outcome = o
  keptPtys = new Set(keep)
  quitPermission.allow()
}

function quitWith(o: Outcome, options?: FinishOptions, keep: string[] = []): void {
  try {
    finishWith(o, options, keep)
  } catch (err) {
    console.error('maru: cannot save the state before quitting:', err)
    // 고른 대로 끝낸다. pty 를 남기면 다음 실행이 디스크에 남은 마지막 상태로 다시 붙을 수 있다.
    if (o === 'keep') jobs?.detach()
    store?.stop()
    settle(o, keep)
  }
}

function finishRestart(check: RestartCheck, finish = finishWith): void {
  const next = restartOutcome(check)
  finish(next.outcome, { drop: next.drop }, next.keep)
}

function relaunch(): void {
  if (restarting) return
  restarting = true
  app.relaunch()
  app.quit()
}

/**
 * 창을 잃은 앱을 끝내, 새 세션의 두 번째 인스턴스가 다시 띄울 수 있게 한다(`takeover.ts`). 창을 보일 수 없으므로 대화상자를
 * 띄우지 않는다. `restartCheck` 가 맞지 않아도 `restartOutcome` 이 고른 대로 끝낸다. 넘겨받지 않으면 사용자가 결국 프로세스를
 * 꺼 pty 를 모두 잃기 때문이다.
 */
async function handOver(): Promise<void> {
  if (devServer) return
  finishRestart(await restartCheck(), quitWith)
  app.quit()
}

let menuMode: ScreenState['viewMode'] | undefined

// 재시작은 renderer 를 거치지 않는다. renderer 가 멈췄을 때도 메뉴로 재시작할 수 있어야 하기 때문이다.
function installMenu(mode: ScreenState['viewMode']): void {
  if (mode === menuMode) return
  menuMode = mode
  installCommandMenu(
    (id) =>
      id === 'restart' ? void restartByUser() : mainWindow()?.webContents.send('command:run', id),
    { canRestart: !devServer },
    mode
  )
}

async function restartByUser(): Promise<void> {
  const check = await restartCheck()
  if (!check.ok && check.reason === 'dev_server') return
  if (!check.ok && !(await confirm(restartDialog(check)))) return
  try {
    finishRestart(check)
  } catch (err) {
    dialog.showErrorBox('Cannot restart', err instanceof Error ? err.message : String(err))
    return
  }
  relaunch()
}

function forgetDocument(): void {
  windowReady.unready()
  viewedPty = null
}

let askingAfterCrash = false

async function rendererGone(gone: RendererGone): Promise<void> {
  console.error('maru: renderer gone', gone.reason, gone.exitCode)
  forgetDocument()
  // 종료가 정해진 뒤 창이 닫히며 renderer 가 끝나는 것은 묻지 않는다.
  if (outcome || askingAfterCrash) return
  askingAfterCrash = true
  try {
    const { choices, ...options } = rendererGoneDialog(gone, !devServer)
    const { response } = await dialog.showMessageBox({ type: 'warning', ...options, defaultId: 0 })
    // 대화창이 떠 있는 동안 메뉴의 Restart 나 끄기 대화창에서 종료가 정해졌으면 그 종료를 따른다.
    if (outcome) return
    const chosen = choices[response]
    if (chosen === 'restart') await restartByUser()
    else if (chosen === 'quit') confirmQuit()
  } finally {
    askingAfterCrash = false
  }
}

const restartHandlers: Handlers = {
  'app.restart': async (params) => {
    const kill = optionalBoolean(params.kill_ptys, 'kill_ptys')
    const check = await restartCheck()
    if (!check.ok && check.reason === 'dev_server') {
      throw new CliError(
        REFUSED,
        'restart_unavailable',
        'an app started by the dev server cannot restart itself'
      )
    }
    if (!check.ok && !kill) {
      const { code, message } = restartRefusal(check)
      throw new CliError(REFUSED, code, message, {
        ptys: check.ptys,
        recovered: check.recovered,
        result: check.result
      })
    }
    finishRestart(check)
    return new AfterReply(null, relaunch)
  }
}

const programDeps: ProgramDeps = {
  foreground: (id) => foreground(ptyDir(), id),
  shellPid: shellPidOf,
  command: (id) => ptyStates.command(id)
}

async function confirm(options: Dialog): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    ...options,
    defaultId: 1,
    cancelId: 1
  })
  return response === 0
}

let asking = false

async function checkClose(find: () => Promise<Dialog | null>): Promise<CloseAnswer> {
  if (asking) return { close: false, asked: true }
  const options = await find()
  if (options === null) return { close: true, asked: false }
  if (asking) return { close: false, asked: true }
  asking = true
  try {
    return { close: await confirm(options), asked: true }
  } finally {
    asking = false
  }
}

// 닫기 확인(⌘W·⇧⌘W·창 닫기·⌘Q)은 모두 창이 마지막으로 알린 화면(`currentScreen`)에서 pane·cell 을 찾는다.
// 화면에 아직 없는 pane 은 명령 pane 인지 모르므로 foreground 로 가른다.
async function closePaneCheck(paneId: string, pty: string): Promise<Dialog | null> {
  const pane = paneShowing(currentScreen(), paneId, pty) ?? { ptyId: pty }
  const program = await runningProgram(pane, programDeps)
  // pane 을 닫아 cell 이 닫히면 `sendKill` 이 그 cell 의 job 도 끈다.
  const cell = ptyCells.closes(pty)
  return closePaneDialog(program, cell && jobs ? jobs.runningNames(cell) : [])
}

async function closeWorkspaceCheck(workspace: string): Promise<Dialog | null> {
  const { panes, cells } = screenPanes(currentScreen(), workspace)
  const running = {
    panes: await runningPanes(panes, programDeps),
    jobs: jobs?.running(new Set(cells)) ?? 0
  }
  return runningDialog(running, 'Close this workspace?', 'Close')
}

/**
 * `lsof` 를 한 번 돌리는 데 54ms 걸렸으므로 5초 주기의 부하는 작다. 사용자는 dev 서버가 포트를 연 뒤 5초 안에 사이드바에서
 * 그 포트를 본다.
 */
const PORT_INTERVAL_MS = 5_000

const SHUTDOWN_GRACE_MS = 60_000
const quitPermission = createQuitPermission(SHUTDOWN_GRACE_MS)
let quitCheck: Promise<void> | null = null

/**
 * 한 번 통과한 종료는 끝까지 묻지 않는다. `will-quit` 이 pty 를 끈 뒤 부르는 `app.quit()` 도 `before-quit` 를 거친다.
 * 묻지 않고 끝나는 종료(OS 종료, 시그널)는 pty 가 OS 와 함께 끝나거나 이 앱이 끄므로 레이아웃만 남긴다.
 */
function mayQuit(): boolean {
  if (!quitPermission.allowed() && outcome !== 'keep') return false
  quitPermission.allow()
  if (!outcome) quitWith('layout')
  return true
}

/** 창이 하나라 창을 닫는 것은 앱을 끝내는 것이다. 그래서 창 닫기도 ⌘Q 와 같이 확인을 받은 뒤 앱을 끝낸다. */
function confirmQuit(): void {
  if (quitCheck) return
  quitCheck = (async () => {
    if (!quitPermission.allowed()) {
      const open = openPaneCount()
      if (open === 0) {
        quitWith('end')
      } else {
        const { panes } = screenPanes(currentScreen())
        const running = {
          panes: await runningPanes(panes, programDeps),
          jobs: jobs?.running() ?? 0
        }
        const { response } = await dialog.showMessageBox({
          type: 'question',
          ...quitDialog({ open, ...running }),
          defaultId: 0,
          cancelId: QUIT_OUTCOMES.length
        })
        const chosen = QUIT_OUTCOMES[response]
        if (!chosen) return
        quitWith(chosen)
      }
    }
    quitPermission.allow()
    app.quit()
  })().finally(() => (quitCheck = null))
}

const canvasRequests = createCanvasRequests(mainWindow, windowReady, cellOf)

const cliHandlers: Handlers = {
  ping: (_params, pty) => ({ pty }),
  'pane.list': () => {
    const panes = currentPaneRows()
    if (!panes) throw new Error('the window has not reported its layout yet')
    return { panes }
  },
  ...canvasRequests.handlers,
  ...mcpHandlers({ ...canvasRequests, version: app.getVersion() }),
  ...monitor.handlers,
  ...claudeNotificationHandlers(ptyStates.notify),
  ...inbox,
  ...roomHandlers(monitor),
  ...panes.handlers,
  ...restartHandlers
}

const unobtrusive = Boolean(process.env.MARU_UNOBTRUSIVE)
// 다른 작업이 띄운 dev 앱이 사용자가 보던 앱 앞으로 나오지 않게 한다.
const showInactive = showsInactive(process.env)

function openExternal(url: string): void {
  if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
}

function createWindow(state: WindowState | null): void {
  const displays = screen.getAllDisplays().map((d) => d.bounds)
  const restored = windowBounds(state, displays)
  const win = new BrowserWindow({
    width: 1000,
    height: 700,
    // 화면에 올린 창은 실제 커서가 창 위에 있거나 지나가면 OS 의 마우스 이벤트를 받는다. 그러면 hover 로 동작이 바뀌는 테스트의
    // 결과가 사용자의 커서 위치에 따라 달라지므로, e2e 의 창(`unobtrusive`)은 끝까지 띄우지 않는다. Playwright 가 띄우지 않은
    // 창의 페이지도 보이고 포커스된 것으로 다루므로, 그 창에서도 그리기·입력·스크린샷이 된다.
    // 자리를 되살리지 않은 e2e 의 창은 주 모니터에 둔다. 배율을 고정해도 창이 놓인 모니터에 따라 그린 픽셀이 달라질 수 있기
    // 때문이다(WebGL 로 DPR 1 에 그린 조합 중 글자를 픽셀로 재던 테스트가 외장 HiDPI 모니터에서 실패했다). Electron 의 기본
    // 배치가 어느 모니터에 창을 놓는지는 확인하지 않았다.
    ...initialPlacement(restored, unobtrusive, screen.getPrimaryDisplay().workArea),
    show: !unobtrusive && !showInactive,
    focusable: !unobtrusive,
    backgroundColor: (theme ?? DEFAULT_WINDOW_THEME).background,
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // DevTools 에서는 메뉴와 상관없이 창을 새로 고칠 수 있는데, 새로 고치면 workspace 목록을 잃는다.
      devTools: !app.isPackaged
    }
  })
  if (unobtrusive) {
    // `maximize()` 는 띄우지 않은 창도 띄우므로, e2e 의 창은 `maximize()` 를 부른 직후에 다시 숨긴다. 숨겨도 최대화 상태는 그대로다.
    // `show` 이벤트에서 숨기면 이벤트가 오기 전에 부른 `minimize()` 가 풀린다.
    const maximize = win.maximize.bind(win)
    win.maximize = () => {
      maximize()
      win.hide()
    }
  }
  win.webContents.on('will-navigate', (event, url) => {
    if (isDevReload(url, win.webContents.getURL(), process.env.ELECTRON_RENDERER_URL)) return
    event.preventDefault()
    openExternal(url)
  })
  // `will-navigate` 가 navigation 을 막으면 문서가 그대로이므로, 새 문서로 바뀐 뒤(`did-navigate`)에 `unready` 를 부른다.
  win.webContents.on('did-navigate', forgetDocument)
  win.webContents.on('render-process-gone', (_event, details) => void rendererGone(details))
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: 'deny' }
  })
  win.on('close', (event) => {
    if (mayQuit()) return
    event.preventDefault()
    confirmQuit()
  })
  win.on('closed', () => void (viewedPty = null))
  presentWindow(win, state, showInactive, () => {
    savedWindow = trackWindowState(win, (s) => store?.setWindow(s))
  })
  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * Dock 에서 띄운 앱은 LANG 을 받지 못해, 로케일을 스스로 정하지 않는 셸(bash 등)이 US-ASCII 로 떠
 * 한글 입력을 버린다. 지역 설정으로 채운다.
 */
function hostEnv(): NodeJS.ProcessEnv {
  const env = process.env
  if (process.platform !== 'darwin' || env.LANG || env.LC_ALL || env.LC_CTYPE) return env
  return { ...env, LANG: utf8Locale(app.getSystemLocale()) }
}

/**
 * 넘겨받기 요청을 받은 첫 인스턴스가 끝나기를 기다리는 상한이다. 첫 인스턴스의 `will-quit` 이 pty host 를 `QUIT_TIMEOUT_MS`
 * 까지 기다리므로 그보다 3초 길게 잡는다.
 */
const TAKEOVER_WAIT_MS = QUIT_TIMEOUT_MS + 3000

const lost = lostInstance({
  platform: process.platform,
  userData: app.getPath('userData'),
  self: process.pid,
  alive: processExists,
  run: runLsappinfo(process.env.MARU_LSAPPINFO_BIN ?? '/usr/bin/lsappinfo')
})

// 두 번째 실행이 같은 pty 디렉토리에서 pty 를 하나 더 띄우지 않게 끝낸다.
if (!app.requestSingleInstanceLock(lost === null ? undefined : TAKEOVER_REQUEST)) {
  if (lost !== null) {
    void takeOver(lost, {
      gone: (pid) => waitGone(pid, app.getPath('userData'), TAKEOVER_WAIT_MS),
      // 이 프로세스는 새 세션에서 떴으므로 다시 띄운 앱은 창을 띄운다.
      relaunch: () => {
        app.relaunch()
        app.exit()
      },
      quit: () => app.quit(),
      log: (message) => console.error(message)
    })
  } else {
    console.error(
      `maru: another instance is using ${app.getPath('userData')}; quitting. Start with --user-data-dir=<dir> (pnpm dev -- --user-data-dir=<dir>) to run alongside it.`
    )
    app.quit()
  }
} else {
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    const action = secondInstanceAction(data, app.isReady(), unobtrusive)
    if (action === 'hand-over') void handOver()
    else if (action === 'front') bringToFront(mainWindow())
  })
  app.whenReady().then(start)
}

function start(): void {
  if (unobtrusive) app.dock?.hide()
  const userData = app.getPath('userData')
  const read = readState(stateFile(userData))
  removeOldStateFiles(userData)
  const launcherFile = join(userData, 'launcher.json')
  for (const file of [stateFile(userData), launcherFile]) removeTmpFiles(file)
  const initial = initialState(read)
  const { sessions } = initial
  const layout = joinTables(initial, read.view.selected)
  store = createStateStore({
    path: stateFile(userData),
    debounceMs: STATE_DEBOUNCE_MS,
    initial,
    // Node 의 `timeOrigin` 은 이 프로세스가 뜬 시각이다.
    appStarted: performance.timeOrigin
  })
  applyTheme(read.view.theme ?? DEFAULT_WINDOW_THEME)
  ipcMain.on('theme:apply', (_event, t: unknown) => {
    const parsed = parseWindowTheme(t)
    if (parsed) applyTheme(parsed)
  })
  const plan = (async () => {
    const [live, loginStarted] = await Promise.all([
      liveRecords(ptyDir()),
      process.platform === 'darwin' ? readLoginStartedMs('/bin/ps', process.getuid!()) : null
    ])
    const p = startRestore(read, layout, sessions, live, loginStarted)
    // `cells` 를 읽지 못한 `empty` 는 `initialState` 가 이미 비웠다.
    if (p.mode === 'layout') store?.discard('layout')
    return p
  })()
  // `killPtys` 는 `keep` 에 없는 pty 를 모두 끄므로, 새 pty 는 이 정리가 끝난 뒤에 띄운다.
  const leftovers = plan.then(async (p) => {
    const keep = new Set(p.keep)
    await killPtys(ptyDir(), undefined, keepAttachable(keep))
    for (const id of keep) ptyStates.watch(id)
  })
  let toRestore: Promise<Restore> | null = plan.then((p) => ({
    layout: p.layout,
    ptys: p.attach,
    notice: p.notice
  }))
  ipcMain.handle('screen:restore', () => {
    const r = toRestore
    toRestore = null
    return r
  })
  ipcMain.on('screen:prefs', (event) => (event.returnValue = viewPrefs()))
  const launcher = createLauncherStore(launcherFile)
  ipcMain.handle('launcher:read', () => launcher.read())
  ipcMain.handle('launcher:launched', (_event, dir: unknown, command: unknown) =>
    typeof dir === 'string' && typeof command === 'string'
      ? launcher.launched(dir, command)
      : { ok: false, reason: 'not a directory path' }
  )
  ipcMain.handle('launcher:command', (_event, command: unknown) =>
    typeof command === 'string' ? launcher.launchedCommand(command) : undefined
  )
  ipcMain.handle('launcher:forget', (_event, dir: unknown) =>
    typeof dir === 'string' ? launcher.forget(dir) : launcher.read()
  )
  ipcMain.handle('launcher:not-directory', (_event, dir: unknown) =>
    typeof dir === 'string' ? notDirectory(dir) : 'not a directory path'
  )
  ipcMain.handle('launcher:dirs', (_event, dir: unknown) =>
    typeof dir === 'string' ? listDirs(dir) : []
  )
  const configPath = configFile()
  let config = readConfigFile(configPath)
  ipcMain.on('config:read', (event) => (event.returnValue = config))
  // 내용이 같아도 저장할 때마다 보낸다. 사용자가 닫은 토스트도 같은 내용으로 다시 저장하면 다시 띄워야 하기 때문이다.
  const stopConfig = watchConfig(configDir(), () => {
    config = readConfigFile(configPath)
    const win = mainWindow()
    if (win && !win.isDestroyed()) win.webContents.send('config:changed', config)
  })
  ipcMain.on('screen:state', (_event, screen: unknown) => {
    lastScreen = screen
    store?.setScreen(screen)
    const mode = isObject(screen) ? screen.viewMode : undefined
    if (mode === 'single' || mode === 'columns') installMenu(mode)
  })
  const refused: CloseAnswer = { close: false, asked: false }
  ipcMain.handle('pane:confirm-close', (_event, target: unknown) => {
    const { pane, pty } = isObject(target) ? target : {}
    return isPaneId(pane) && isPtyId(pty) ? checkClose(() => closePaneCheck(pane, pty)) : refused
  })
  ipcMain.handle('workspace:confirm-close', (_event, workspace: unknown) =>
    typeof workspace === 'string' ? checkClose(() => closeWorkspaceCheck(workspace)) : refused
  )
  powerMonitor.on('shutdown', () => quitPermission.shutdown())
  // 시그널을 보낸 쪽(`kill`, 터미널의 Ctrl-C)이 이미 끄기로 했으므로 묻지 않는다. Electron 은 이 시그널을 `before-quit` 로 넘긴다.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => {
      quitPermission.allow()
      app.quit()
    })
  }
  ipcMain.on('app:restart', () => void restartByUser())
  const cli = cliAccess()
  const setup = { cli, zdotdir: resourceDir('zsh'), claudePlugin: resourceDir('claude-plugin') }
  // pane 의 셸과 같은 환경(LANG 보정 포함)으로 job 을 띄운다.
  const jobEnv = hostEnv()
  // job 은 host 를 거치지 않으므로, 앱을 끌 때 main 이 띄우던 job 을 직접 기다린다.
  const jobSpawns = new Set<Promise<void>>()
  let quitting = false
  const jobTable = createJobs({
    newId: newPtyId,
    cellOf: ptyCells.cellOf,
    spawn: async (id, cwd, command) => {
      await ready
      // 앱을 끄기 시작하면(`will-quit`) 새 job 은 띄우지 않는다. `will-quit` 은 그때 띄우던 job 만 기다리므로, 그 뒤에 뜬 job 의 pty 는 끄는 순서에서 빠진다.
      if (quitting) throw new Error('AI Maru is quitting')
      const spawned = startDir(cwd).then(async (dir) => {
        const state = await spawnPty(ptyBin(), ptyDir(), setup, id, dir, command, {
          keep: true,
          env: jobEnv,
          signal: AbortSignal.timeout(JOB_SPAWN_TIMEOUT_MS),
          killTimeoutMs: JOB_KILL_TIMEOUT_MS
        })
        if (state === 'live') ptyStates.watch(id)
      })
      const settled = spawned.then(
        () => {},
        () => {}
      )
      jobSpawns.add(settled)
      void settled.then(() => jobSpawns.delete(settled))
      await spawned
    },
    waitExit: (id) => waitPtyExit(ptyDir(), id),
    capture: capturePtyText,
    paste: pastePtyText,
    kill: (id) => killPty(ptyDir(), id),
    emit: monitor.emit,
    now: Date.now,
    changed: () => {
      store?.setJobs(jobTable.list())
      sendJobs()
      portWatch.update()
    }
  })
  jobs = jobTable
  const portWatch = createPortWatch({
    active: () => jobTable.running() > 0,
    measure: async () => {
      const running = jobTable.list().filter((j) => !j.exit)
      const pids = await Promise.all(running.map((j) => shellPidOf(j.pty)))
      const roots = new Map<string, number>()
      running.forEach((j, i) => pids[i] !== null && roots.set(j.pty, pids[i]))
      return readPorts(roots)
    },
    changed: () => sendJobs(),
    intervalMs: PORT_INTERVAL_MS
  })
  const jobViews = (): JobView[] =>
    jobTable.list().map(({ pty, name, cell, command, started, exit }) => ({
      pty,
      name,
      cell,
      command,
      started,
      exit,
      ports: portWatch.ports(pty)
    }))
  const sendJobs = (): void => sendToWindows('jobs:changed', jobViews())
  ipcMain.handle('jobs:list', () => jobViews())
  // 끝난 job 은 목록에서 지우기만 하므로 묻지 않는다.
  ipcMain.handle('job:kill', async (_event, pty: unknown) => {
    if (!isPtyId(pty)) return
    const { close } = await checkClose(async () => {
      const j = jobTable.get(pty)
      return j && !j.exit ? stopJobDialog(j) : null
    })
    if (close) await jobTable.kill(pty)
  })
  // `leftovers` 의 `killPtys` 는 job pty 를 끄지 않으므로 그것을 기다리지 않고 되살린다.
  jobsRestored = plan.then((p) => {
    if (p.mode === 'full' && sessions) jobTable.restore(sessions.jobs)
  })
  void jobsRestored.then(() => store?.enable())
  // 터미널은 CLI 없이도 쓸 수 있어야 한다. env 는 그대로 넣어 CLI 가 앱에 닿지 않는다고 말하게 한다.
  const ptyHandlers = ptyCli({
    screen: currentScreen,
    jobs: jobTable.list,
    state: ptyStates.state,
    exit: (pty) => ptyExit(ptyDir(), pty),
    capture: capturePtyText,
    paste: pastePtyText,
    killJob: jobTable.kill,
    closePty: panes.closePty,
    shell: process.env.SHELL,
    home: process.env.HOME
  })
  const cliServer = listenCli(cli.socket, {
    ...cliHandlers,
    ...jobTable.handlers,
    ...ptyHandlers
  }).catch((err) => {
    console.error(`maru: cannot listen on ${cli.socket}:`, err)
    return null
  })
  // 셸이 뜨자마자 `maru` 를 불러도 닿게.
  const ready = Promise.all([leftovers, cliServer])
  // pty 바이트는 pty host 와 renderer 사이를 오가고 main 을 지나지 않는다. main 을 지나면 출력이
  // 쏟아질 때 main 이 막혀 창 조작까지 멈추기 때문이다.
  const host = createHostLink({
    ready,
    fork: () =>
      utilityProcess.fork(join(__dirname, 'pty-host.js'), [], {
        serviceName: 'maru-pty-host',
        env: hostEnv()
      }),
    onEvent: (msg) => {
      if (msg?.type === 'live' && isPtyId(msg.id)) ptyStates.watch(msg.id)
    },
    // 포트의 반대쪽이 사라져도 renderer 의 MessagePort 는 알려 주지 않으므로 main 이 `pty:lost` 로 알린다.
    onExit: () => sendToWindows('pty:lost'),
    quitTimeoutMs: QUIT_TIMEOUT_MS,
    kill: (pid) => process.kill(pid, 'SIGKILL')
  })
  ipcMain.on('pane:reply', (_event, id: number, reply: PaneReply) => panes.reply(id, reply))
  ipcMain.on('canvas:reply', (_event, id: number, reply: unknown) =>
    canvasRequests.reply(id, reply)
  )
  ipcMain.on('pane:ready', () => windowReady.ready())
  ipcMain.handle('git:head', (_event, cwd: unknown) =>
    typeof cwd === 'string' ? gitHead(cwd) : null
  )
  ipcMain.handle('pty:states', () => ptyStates.entries())
  ipcMain.on('pty:seen', (_event, pty: unknown) => {
    if (!isPtyId(pty)) return
    ptyStates.seen(pty)
    void seen(pty)
  })
  ipcMain.on('pty:viewed', (_event, pty: unknown) => {
    viewedPty = isPtyId(pty) ? pty : null
  })
  const linkOpener: LinkOpener = {
    openExternal: (url) => shell.openExternal(url),
    openPath: (path) => shell.openPath(path),
    putCanvas: (doc, pty) => putCanvas(mainWindow, windowReady, doc, ownerOf(pty, cellOf)),
    foregroundCwd: (id) => foregroundCwd(ptyDir(), id)
  }
  ipcMain.handle('link:open', (_event, text: unknown, pty: unknown) => {
    if (typeof text !== 'string' || typeof pty !== 'string') {
      return { ok: false, reason: 'not a link' }
    }
    return openLink(text, pty, linkOpener)
  })
  const paste = canvasPaste(mainWindow, windowReady, cellOf, () => clipboard.read())
  const pasteFailed = (e: unknown): void => console.error('maru: cannot put the pasted image:', e)
  ipcMain.on('canvas:paste-files', (_event, pty: unknown, paths: unknown) => {
    if (!isPtyId(pty) || !Array.isArray(paths) || !paths.every((p) => typeof p === 'string')) return
    paste.files(pty, paths).catch(pasteFailed)
  })
  ipcMain.on('canvas:paste-clipboard', (_event, pty: unknown) => {
    if (isPtyId(pty)) paste.clipboard(pty).catch(pasteFailed)
  })
  ipcMain.handle('canvas:copy-image', (_event, png: unknown) => {
    if (!(png instanceof Uint8Array)) throw new Error('canvas:copy-image takes PNG bytes')
    const blob = new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' })
    return clipboard.write([new ClipboardItem({ 'image/png': blob })])
  })
  ipcMain.handle('canvas:copy-doc', (_event, text: unknown, html: unknown) =>
    clipboard.write([new ClipboardItem(copyFormats(text, html))])
  )
  const saveDoc = docSaver(
    () => app.getPath('downloads'),
    async (defaultPath) => {
      const win = mainWindow()
      const options = { defaultPath }
      const { canceled, filePath } = await (win
        ? dialog.showSaveDialog(win, options)
        : dialog.showSaveDialog(options))
      return canceled || !filePath ? undefined : filePath
    }
  )
  ipcMain.handle('canvas:save-doc', (_event, name: unknown, data: unknown) => saveDoc(name, data))
  ipcMain.handle('link:longest-existing', (_event, groups: unknown, pty: unknown) => {
    if (!Array.isArray(groups) || !groups.every(isPathCandidates) || typeof pty !== 'string') {
      return []
    }
    return longestExistingPaths(groups, pty, linkOpener)
  })
  // `win.focus()` 만으로는 macOS 에서 다른 앱이 활성일 때 앱이 활성화되지 않는 것으로 보이므로 `app.focus({ steal: true })` 를 먼저 부른다.
  ipcMain.on('window:activate', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    app.focus({ steal: true })
    bringToFront(win)
  })
  ipcMain.on('window:path', (event, path: unknown) => {
    if (process.platform === 'darwin' && typeof path === 'string')
      BrowserWindow.fromWebContents(event.sender)?.setRepresentedFilename(path)
  })
  const sendKill = (key: string): void => {
    const closed = ptyCells.close(key)
    if (!closed) return
    // cell 의 마지막 pane 을 지우면 renderer 가 cell 도 지운다(`docs/contracts/cell-and-window-requests.md` 의 "pane·cell 이 닫힌 것은 kill 로 안다").
    if (closed.closed) void jobTable.closeCell(closed.closed)
    ptyStates.forget(closed.pty)
    host.kill({ type: 'kill', id: closed.pty, dir: ptyDir() })
  }
  // `docs/contracts/pty-lifecycle.md` 의 "새로 고친 문서는 이전 문서의 pty 에 붙지 않는다".
  const opened = new Map<number, Set<string>>()
  app.on('web-contents-created', (_event, contents) => {
    let leaving = new Set<string>()
    // 이동이 시작된 뒤 새 문서가 연 pty 를 끄지 않게, 시작할 때 있던 pty 만 끈다.
    contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) leaving = new Set(opened.get(contents.id))
    })
    // 닫은 pane 과 같은 `sendKill` 로 끄므로, 창을 새로 고치면 그 창 cell 의 job 도 꺼진다.
    contents.on('did-navigate', () => {
      for (const key of leaving) {
        opened.get(contents.id)?.delete(key)
        sendKill(key)
      }
      leaving = new Set()
    })
    contents.once('destroyed', () => opened.delete(contents.id))
  })
  ipcMain.on('pty:open', (event, key: string, open: PtyOpen) => {
    const { id, cell, cwd, command, attach, keep } = open
    const keys = opened.get(event.sender.id) ?? new Set<string>()
    opened.set(event.sender.id, keys.add(key))
    ptyCells.open(key, id, cell)
    const { port1, port2 } = new MessageChannelMain()
    const req: OpenRequest = {
      type: 'open',
      id,
      cwd,
      command,
      attach,
      keep,
      dir: ptyDir(),
      bin: ptyBin(),
      setup
    }
    host.open(req, port1, () => event.sender.postMessage('pty:port', key, [port2]))
  })

  ipcMain.on('pty:kill', (event, key: string) => {
    opened.get(event.sender.id)?.delete(key)
    sendKill(key)
  })

  app.on('window-all-closed', () => app.quit())
  app.on('child-process-gone', (_event, details) => {
    if (details.type === 'GPU')
      console.error('maru: GPU process gone', details.reason, details.exitCode)
  })
  app.on('before-quit', (event) => {
    if (mayQuit()) return
    event.preventDefault()
    confirmQuit()
  })
  // pty 는 앱과 따로 떠 있는 프로세스라 앱이 끝나도 남는다.
  let ptysKilled = false
  app.on('will-quit', (event) => {
    if (ptysKilled) return
    event.preventDefault()
    stopConfig()
    portWatch.stop()
    quitting = true
    const keepPtys = outcome === 'keep'
    void Promise.all([
      // pty 를 남기고 끝낼 때도 host 를 기다린다. host 가 받은 kill 을 마치기 전에 끝나면 닫은 pane 의 pty 가 남고, 다음 실행이 그 pty 를 Recovered workspace 에 열기 때문이다.
      Promise.all([
        host.stop(keepPtys),
        // job 의 시작 폴더 확인(`startDir`)에는 시간 제한이 없다. 응답하지 않는 마운트에 있는 job 때문에 앱이 꺼지지 않을 수 있으므로, host 와 같은 상한까지만 기다린다.
        keepPtys || Promise.race([Promise.all(jobSpawns), sleep(QUIT_TIMEOUT_MS)])
      ]).then(() =>
        keepPtys ? undefined : killPtys(ptyDir(), undefined, (rec) => keptPtys.has(rec.id))
      ),
      cliServer.then((server) => server?.close())
    ]).finally(() => {
      ptysKilled = true
      app.quit()
    })
  })

  installMenu(viewPrefs().viewMode ?? 'columns')
  createWindow(read.view.window ?? null)
}
