import { execFile, spawn, type ChildProcess } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { createConnection, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, extname, join, normalize } from 'node:path'
import { promisify } from 'node:util'
import {
  test as base,
  expect as baseExpect,
  _electron as electron,
  type ElectronApplication,
  type Locator,
  type Page
} from '@playwright/test'
import electronPath from 'electron'
import { encodeFrame } from '../src/main/frame'
import { appSocketPath, foreground, killPtys, runDir } from '../src/main/pty'
import { gitEnv } from '../src/main/test-repo-env'
import type { CanvasCode, CanvasMarkdown } from '../src/shared/canvas'
import { PROTOCOL_VERSION, TAG_TEXT } from '../src/shared/protocol'
import type { PtyOpen } from '../src/shared/pty'
import { clampSidebarWidth, STATE_VERSIONS } from '../src/shared/screen'
import { GHOSTTY } from '../src/shared/theme'

export { git } from '../src/main/test-repo-env'

const CLI_BIN = process.env.MARU_CLI_BIN ?? join(__dirname, '../../core/target/debug/maru')

const appSockets = new WeakMap<Page, string>()

/** `launch` 의 env 로 주면 터미널을 DOM renderer 로 그린다. `.xterm-rows`(`rows`·`gridRows`)와 `.xterm-selection` 은 이때만 있다. */
export const DOM_RENDERER = { MARU_DOM_RENDERER: '1' }

export type Screen = { page: Page; pane: Locator }

export function screen(page: Page, pane?: number | Locator): Screen {
  if (pane === undefined) return { page, pane: activePane(page) }
  return { page, pane: typeof pane === 'number' ? panes(page).nth(pane) : pane }
}

/** `maru pty read` 로 읽은 pane 의 스크롤백과 화면의 글자다. 폭이 모자라 다음 행으로 접힌 줄은 한 줄로 이어 돌려준다. */
export async function screenText({ page, pane }: Screen): Promise<string> {
  const socket = appSockets.get(page)
  if (!socket) throw new Error('the page was not opened by launch')
  const pty = await pane.getAttribute('data-pty', { timeout: 1000 })
  if (!pty) throw new Error('the pane has no pty yet')
  const { stdout } = await promisify(execFile)(CLI_BIN, ['pty', 'read', pty], {
    env: { ...process.env, MARU_SOCKET: socket, MARU_PTY_ID: pty }
  })
  return stdout
}

/** xterm 이 그리는 행 수. `.xterm-screen` 의 높이를 글자 칸 높이(`--row`)로 나눠 renderer 와 상관없이 잰다. */
export function terminalRows({ pane }: Screen): Promise<number> {
  return pane.evaluate((el) => {
    const height = el.querySelector('.xterm-screen')!.getBoundingClientRect().height
    return Math.round(height / parseFloat(getComputedStyle(el).getPropertyValue('--row')))
  })
}

const shows = (text: string, expected: string | RegExp): boolean =>
  typeof expected === 'string' ? text.includes(expected) : new RegExp(expected).test(text)

export const expect = baseExpect.extend({
  /**
   * `screenText` 가 던져도 기한까지 다시 읽는다. 막 띄운 앱은 main 이 아직 pty 를 잡지 않아 `maru pty read` 가 실패할 수
   * 있는데, `expect.poll` 은 callback 이 던지면 다시 시도하지 않기 때문이다.
   */
  async toShow(received: Screen, expected: string | RegExp, options?: { timeout?: number }) {
    const deadline = Date.now() + (options?.timeout ?? this.timeout)
    let text = ''
    let error: unknown
    let pass: boolean
    for (;;) {
      try {
        text = await screenText(received)
        error = undefined
        pass = shows(text, expected)
      } catch (e) {
        error = e
        // 읽지 못한 채 끝나면 `not` 이어도 실패한다.
        pass = this.isNot
      }
      if ((error === undefined && pass !== this.isNot) || Date.now() >= deadline) break
      await new Promise((r) => setTimeout(r, 100))
    }
    const shown = error === undefined ? text.slice(-2000) : `failed to read: ${error}`
    return {
      pass,
      name: 'toShow',
      expected,
      actual: shown,
      message: () =>
        `${this.utils.matcherHint('toShow', 'screen', undefined, { isNot: this.isNot })}\n\n` +
        `Expected: ${this.isNot ? 'not ' : ''}${this.utils.printExpected(expected)}\n` +
        `Received: ${shown}`
    }
  }
})

export type Launched = { app: ElectronApplication; page: Page }

export type CanvasItem =
  | CanvasMarkdown
  | CanvasCode
  | { id: string; kind: 'image'; name: string; mime: string; svg: string }

/** main 을 거치지 않고 renderer 에 문서를 보낸다. main 이 붙이는 cell 은 여기서 보낼 때 선택된 cell 로 붙인다. */
export async function putCanvas(app: ElectronApplication, item: CanvasItem): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }, item) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents
    const cell: string | undefined = await contents.executeJavaScript(
      `document.querySelector('.panes.selected')?.dataset.cell`
    )
    const msg =
      item.kind === 'image'
        ? {
            id: item.id,
            kind: item.kind,
            name: item.name,
            mime: item.mime,
            bytes: Buffer.from(item.svg)
          }
        : item
    contents.send('canvas:put', { ...msg, cell })
  }, item)
}

type Fixtures = {
  dataDir: string
  launch: (
    env?: Record<string, string>,
    executablePath?: string,
    args?: string[],
    beforeWindow?: (app: ElectronApplication) => Promise<void>
  ) => Promise<Launched>
  defer: (fn: () => void) => void
}

export const test = base.extend<Fixtures>({
  // playwright 는 첫 인자가 객체 분해 패턴인지 보고 주입할 fixture 를 정하므로 `{}` 를 지우면 안 된다.
  // eslint-disable-next-line no-empty-pattern
  dataDir: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'maru-e2e-'))
    // 대부분의 테스트가 single 에서 시작한다고 가정하므로, 새 dataDir 에 보기 모드를 single 로 써 둔다. 기본값(columns)을 재는 테스트는 이 파일을 지운다.
    writeView(dir, { viewMode: 'single' })
    await use(dir)
    // 앱을 강제로 끝낸 테스트는 pty 를 남긴다.
    await killPtys(ptyDir(dir))
    rmSync(runBase(dir), { recursive: true, force: true, maxRetries: 3 })
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  },
  launch: async ({ dataDir }, use) => {
    const apps: ElectronApplication[] = []
    await use(async (env = {}, executablePath, args = [], beforeWindow) => {
      const launched = await launchApp(dataDir, env, executablePath, args, beforeWindow)
      apps.push(launched.app)
      return launched
    })
    for (const app of apps) {
      // 테스트가 다른 답으로 바꿔 두었을 수 있어, pty 를 끄는 End everything 으로 다시 답하게 한다.
      await stubDialog(app, END_EVERYTHING).catch(() => {})
      await app.close().catch(() => {})
    }
  },
  // eslint-disable-next-line no-empty-pattern
  defer: async ({}, use) => {
    const fns: (() => void)[] = []
    await use((fn) => fns.push(fn))
    for (const fn of fns) fn()
  }
})

const RUNNER_HOME = process.env.HOME

/**
 * Xcode 를 고른 Mac 에서 `/usr/bin/git`(xcrun shim)은 HOME 마다 처음 실행될 때 `xcodebuild -license check` 를 실행한다.
 * xcrun 은 그 결과를 HOME 경로별로 사용자 임시 디렉토리(`getconf DARWIN_USER_TEMP_DIR`)의 `xcrun_db` 에 둔다.
 * 그래서 테스트가 HOME 을 새로 주면, 셸과 앱이 그 HOME 에서 처음 실행하는 git 이 이 확인을 기다린다.
 * load average 가 100 을 넘은 Mac 에서 새 HOME 의 이 확인이 34.8초 걸렸다. 앱의 git 시간 제한(`GIT_TIMEOUT_MS`, 10초)과 `expect` 의 대기를 넘기는 시간이다.
 * 그래서 앱을 띄우기 전에 같은 HOME 으로 xcrun 을 한 번 실행해 확인을 끝내 둔다.
 * 이 확인에 쓴 시간만큼 테스트의 시간 제한을 늘린다. 확인이 시간 제한을 다 쓰면 테스트가 재는 동작까지 가지 못하기 때문이다.
 * 끝난 뒤에만 늘리면 확인이 시간 제한을 넘길 때 늘리기 전에 테스트가 시간 초과로 끝나기 때문이다.
 */
export async function checkXcodeLicense(env: Record<string, string>): Promise<void> {
  if (env.HOME === RUNNER_HOME) return
  const info = base.info()
  const timeout = info.timeout
  if (timeout) info.setTimeout(timeout + XCRUN_CHECK_LIMIT)
  const started = Date.now()
  await withXcrunLock(() =>
    promisify(execFile)('xcrun', ['--find', 'git'], { env }).catch(() => {})
  )
  if (timeout) info.setTimeout(timeout + Date.now() - started)
}

/** lock 대기와 확인에 주는 시간. 34.8초 걸린 확인 여덟 번을 차례로 기다릴 수 있다. */
const XCRUN_CHECK_LIMIT = 300_000

const XCRUN_LOCK = join(tmpdir(), 'maru-e2e-xcrun.lock')

/**
 * 처음 보는 HOME 의 xcrun 은 `xcrun_db` 를 읽어 항목을 더한 뒤 파일을 통째로 다시 쓴다.
 * 그래서 여러 worker 가 동시에 확인하면 나중에 쓴 쪽이 다른 worker 의 항목을 지운다(서로 다른 HOME 넷을 동시에 실행했을 때 하나가 빠졌다).
 * 이미 확인한 HOME 의 실행은 이 파일을 쓰지 않으므로, 확인을 한 번에 하나씩만 돌리면 항목이 지워지지 않는다.
 */
async function withXcrunLock<T>(fn: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      closeSync(openSync(XCRUN_LOCK, 'wx'))
      break
    } catch {
      // lock 을 잡은 worker 가 죽으면 lock 파일이 남으므로, 확인 한 번보다 충분히 오래된 lock 은 지운다.
      const held = statSync(XCRUN_LOCK, { throwIfNoEntry: false })
      if (held && Date.now() - held.mtimeMs > 120_000) rmSync(XCRUN_LOCK, { force: true })
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  try {
    return await fn()
  } finally {
    rmSync(XCRUN_LOCK, { force: true })
  }
}

function appEnv(
  dataDir: string,
  env: Record<string, string>,
  packaged: boolean
): Record<string, string> {
  const inherited = gitEnv()
  // 패키징한 앱이 번들 안의 바이너리를 쓰는지 봐야 하므로 바깥의 덮어쓰기를 물려주지 않는다.
  if (packaged) {
    delete inherited.MARU_PTY_BIN
    delete inherited.MARU_CLI_BIN
  }
  return {
    ...inherited,
    MARU_UNOBTRUSIVE: '1',
    SHELL: '/bin/bash',
    BASH_SILENCE_DEPRECATION_WARNING: '1',
    // 개발자의 `~/.ai-maru/config.toml` 을 읽지 않도록 테스트마다 다른 폴더를 준다. 폴더가 없는 채로 띄우는 테스트가 있으므로 폴더는 만들지 않는다.
    MARU_CONFIG_DIR: join(dataDir, 'config'),
    // 개발자의 `~/.ai-maru/run` 에 테스트마다 디렉토리를 남기지 않게 한다.
    MARU_RUN_DIR: runBase(dataDir),
    ...env
  } as Record<string, string>
}

function appArgs(dataDir: string, packaged: boolean, args: string[]): string[] {
  return [
    ...(packaged ? [] : ['.']),
    `--user-data-dir=${dataDir}`,
    ...IGNORE_SAVED_WINDOWS,
    ...(args.some((a) => a.startsWith(`${SCALE_SWITCH}=`)) ? [] : [`${SCALE_SWITCH}=2`]),
    ...args
  ]
}

/**
 * `launch` 와 같은 env·인자로 앱을 하나 더 띄운다. Playwright 로 띄우지 않는 것은 곧 끝나는 두 번째 인스턴스와 그것이
 * `app.relaunch()` 로 띄운 앱에 Playwright 가 붙을 수 없기 때문이다.
 */
export function spawnApp(dataDir: string, env: Record<string, string>): ChildProcess {
  return spawn(electronPath as unknown as string, appArgs(dataDir, false, []), {
    cwd: join(__dirname, '..'),
    env: appEnv(dataDir, env, false),
    stdio: ['ignore', 'ignore', 'pipe']
  })
}

/** Playwright 가 띄우지 않은 앱에 그 앱의 CLI 소켓으로 `maru` 를 돌린다. `pty` 의 pane 안에서 부른 것으로 친다. */
export async function cli(dataDir: string, pty: string, args: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)(CLI_BIN, args, {
    env: { ...process.env, MARU_SOCKET: appSocketPath(ptyDir(dataDir)), MARU_PTY_ID: pty }
  })
  return stdout
}

async function launchApp(
  dataDir: string,
  env: Record<string, string>,
  executablePath: string | undefined,
  args: string[],
  beforeWindow?: (app: ElectronApplication) => Promise<void>
): Promise<Launched> {
  const launchEnv = appEnv(dataDir, env, Boolean(executablePath))
  await checkXcodeLicense(launchEnv)
  const app = await electron.launch({
    executablePath,
    // Playwright 의 기본 colorScheme 은 `prefers-color-scheme` 을 light 로 고정해, renderer 가 `nativeTheme.themeSource` 를 따르지 못한다.
    colorScheme: null,
    args: appArgs(dataDir, Boolean(executablePath), args),
    env: launchEnv
  })
  // main 의 JS 가 끝난(`exit`) 뒤 Electron 이 하는 뒷정리(Chromium 의 종료 작업, macOS CoreAnalytics 의 exit barrier)는
  // 머신이 바쁘면 수십 초 걸린다. 테스트가 재는 앱의 종료 동작은 `exit` 전에 끝나므로, `exit` 가 나면 main 프로세스를
  // SIGKILL 로 바로 종료한다.
  await app.evaluate(() => {
    process.once('exit', () => process.kill(process.pid, 'SIGKILL'))
  })
  // 끄기는 늘 묻는다. 묻는 것을 재지 않는 테스트가 확인 창에 막히지 않게, pty 를 끄고 keep 을 켠 workspace 만 남기는 End everything 으로 답한다.
  await stubDialog(app, END_EVERYTHING)
  await beforeWindow?.(app)
  const page = await app.firstWindow()
  appSockets.set(page, appSocketPath(runDir(realpathSync(dataDir), launchEnv)))
  // single 보기에서는 고르지 않은 cell 이 숨으므로, 맨 앞 cell 이 아니라 고른 cell 의 터미널을 기다린다.
  await activeTerminal(page)
  return { app, page }
}

/**
 * macOS 가 Electron 에 "윈도우를 다시 여는 중 예기치 않게 종료되었다" 는 확인 창을 띄우는 상태가 되면, 그 뒤로 띄우는 앱마다 main 스레드가 `NSPersistentUIRestorer` 의 `NSAlert runModal` 에서 멈춰 창을 열지 못한다.
 * 이 인자를 주면 macOS 가 창 복원을 건너뛰므로, 그 상태에서도 앱이 확인 창 없이 뜬다.
 */
export const IGNORE_SAVED_WINDOWS = ['-ApplePersistenceIgnoreState', 'YES']

/** 창의 배율은 창이 놓인 모니터를 따르므로, 배율을 고정하지 않으면 테스트 결과가 실행하는 Mac 의 모니터 배치에 따라 달라진다. */
const SCALE_SWITCH = '--force-device-scale-factor'

// `launch` 에 넘기는 인자로 macOS 의 "스크롤 막대 보기" 설정을 바꾼다. Cocoa 가 `-키 값` 인자를 설정으로 읽기 때문이다.
export const CLASSIC_SCROLLBARS = ['-AppleShowScrollBars', 'Always']
export const OVERLAY_SCROLLBARS = ['-AppleShowScrollBars', 'WhenScrolling']

/** 끄기 확인 창의 버튼 순서(`quitDialog`). */
export const KEEP_TERMINALS = 0
export const KEEP_LAYOUT = 1
export const END_EVERYTHING = 2
export const CANCEL_QUIT = 3

export function stateFile(dataDir: string): string {
  return join(dataDir, 'state.json')
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 저장한 모양을 그대로 읽어 본다.
export function readState(dataDir: string): any {
  const text = readFileSync(stateFile(dataDir), 'utf8')
  try {
    return JSON.parse(text)
  } catch (err) {
    // 깨진 파일은 테스트가 끝나면 dataDir 와 함께 지워지므로, 원인을 볼 수 있게 내용을 오류에 담는다.
    throw new Error(`state.json is not JSON: ${JSON.stringify(text)}`, { cause: err })
  }
}

/** `state.json` 자리에 디렉토리를 두어 앱의 상태 저장을 실패하게 한다. 디렉토리 위로는 rename 하지 못하기 때문이다. */
export function blockStateWrites(dataDir: string): void {
  rmSync(stateFile(dataDir), { force: true })
  mkdirSync(stateFile(dataDir))
}

export function writeView(dataDir: string, view: object): void {
  writeFileSync(
    stateFile(dataDir),
    JSON.stringify({
      cells: null,
      panes: null,
      sessions: null,
      view: { version: STATE_VERSIONS.view, ...view }
    })
  )
}

export async function stubDialog(app: ElectronApplication, response: number): Promise<void> {
  await app.evaluate(({ dialog }, response) => {
    const calls: unknown[] = []
    Object.assign(globalThis, { dialogCalls: calls })
    dialog.showMessageBox = (async (opts: unknown) => {
      calls.push(opts)
      return { response, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
  }, response)
}

/**
 * `stubDialog` 와 같되 `answerDialog` 를 부를 때까지 답을 미룬다. 답을 바로 돌려주면 그 답으로 앱이 끝나 `dialogCalls` 로
 * 대화창이 불린 것을 볼 수 없는 경우에 쓴다.
 */
export async function holdDialogs(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    const calls: unknown[] = []
    const answers: ((response: number) => void)[] = []
    Object.assign(globalThis, { dialogCalls: calls, dialogAnswers: answers })
    dialog.showMessageBox = ((opts: unknown) =>
      new Promise((resolve) => {
        calls.push(opts)
        answers.push((response) => resolve({ response, checkboxChecked: false }))
      })) as typeof dialog.showMessageBox
  })
}

export async function answerDialog(
  app: ElectronApplication,
  i: number,
  response: number
): Promise<void> {
  await app.evaluate(
    (_, [i, response]) =>
      (globalThis as unknown as { dialogAnswers: ((r: number) => void)[] }).dialogAnswers[i](
        response
      ),
    [i, response] as const
  )
}

export type DialogCall = { message: string; detail: string; buttons: string[] }

export function dialogCalls(app: ElectronApplication): Promise<DialogCall[]> {
  return app.evaluate(() => (globalThis as unknown as { dialogCalls: DialogCall[] }).dialogCalls)
}

export async function closeWindow(app: ElectronApplication): Promise<void> {
  const closed = app.waitForEvent('close')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await closed
}

export function configFile(dataDir: string): string {
  return join(dataDir, 'config', 'config.toml')
}

export function writeConfig(dataDir: string, text: string): void {
  mkdirSync(join(dataDir, 'config'), { recursive: true })
  writeFileSync(configFile(dataDir), text)
}

/** 셸의 `$PWD` 와 견줄 수 있게 심볼릭 링크를 푼 경로를 준다. */
export function zshHome(dataDir: string, ...dirs: string[]): string {
  const home = join(dataDir, 'home')
  mkdirSync(home)
  for (const dir of dirs) mkdirSync(join(home, dir), { recursive: true })
  writeFileSync(join(home, '.zshrc'), "PS1='%# '\nMARK=rc-$((1+1))\n")
  return realpathSync(home)
}

export function wrapPtyBin(dataDir: string, name: string, prelude: string): string {
  const real = process.env.MARU_PTY_BIN ?? join(__dirname, '../../core/target/debug/maru-pty')
  const bin = join(dataDir, name)
  writeFileSync(bin, `#!/bin/sh\n${prelude}\nexec '${real}' "$@"\n`)
  chmodSync(bin, 0o755)
  return bin
}

export function slowPtyBin(dataDir: string, then = ''): string {
  return wrapPtyBin(dataDir, 'slow-pty', `sleep 1.5\n${then}`)
}

export function hostPid(app: ElectronApplication): Promise<number> {
  return app.evaluate(({ app }) => app.getAppMetrics().find((m) => m.name === 'maru-pty-host')!.pid)
}

/** `--` 뒤에 명령을 받은 pty 만 stderr 에 `boom-2` 를 쓰고 실패한다. 처음 pane 의 셸은 뜬다. */
export function failingCommandPtyBin(dataDir: string): string {
  return wrapPtyBin(
    dataDir,
    'failing-pty',
    `case " $* " in *" -- "*) echo "boom-$((1+1))" >&2; exit 1;; esac`
  )
}

export async function delayPtyPort(app: ElectronApplication, ms: number): Promise<void> {
  await app.evaluate(({ ipcMain }, ms) => {
    const [open] = ipcMain.listeners('pty:open')
    ipcMain.removeAllListeners('pty:open')
    ipcMain.on('pty:open', (event, ...args) => {
      const sender = event.sender
      const late = Object.create(event, {
        sender: {
          value: {
            postMessage: (...msg: Parameters<typeof sender.postMessage>) =>
              setTimeout(() => sender.postMessage(...msg), ms)
          }
        }
      })
      open(late, ...args)
    })
  }, ms)
}

/**
 * 창이 `pty:port` 를 `ms` 늦게 받게 한다. `delayPtyPort` 와 달리 `pty:open` listener 가 아니라 창의 `postMessage` 를 감싸므로,
 * `launch` 의 `beforeWindow` 로 부르면 창이 처음 여는 pty(되살린 pane 이 붙는 것)부터 늦춘다.
 */
export async function delayPtyPortFromStart(app: ElectronApplication, ms: number): Promise<void> {
  await app.evaluate(({ app, webContents }, ms) => {
    const delay = (contents: Electron.WebContents): void => {
      const post = contents.postMessage.bind(contents)
      contents.postMessage = (...msg: Parameters<typeof post>) => {
        if (msg[0] === 'pty:port') setTimeout(() => post(...msg), ms)
        else post(...msg)
      }
    }
    for (const contents of webContents.getAllWebContents()) delay(contents)
    app.on('web-contents-created', (_event, contents) => delay(contents))
  }, ms)
}

export type PtyEvents = { opens: (PtyOpen & { key: string })[]; kills: string[] }

export async function recordPtys(app: ElectronApplication): Promise<() => Promise<PtyEvents>> {
  await app.evaluate(({ ipcMain }) => {
    const events: PtyEvents = { opens: [], kills: [] }
    Object.assign(globalThis, { ptyEvents: events })
    ipcMain.prependListener('pty:open', (_event, key, open) => events.opens.push({ key, ...open }))
    ipcMain.prependListener('pty:kill', (_event, key) => events.kills.push(key))
  })
  return () => app.evaluate(() => (globalThis as unknown as { ptyEvents: PtyEvents }).ptyEvents)
}

function runBase(dataDir: string): string {
  // `os.tmpdir()` 가 길면 그 아래 dataDir 의 소켓 경로가 한도(macOS 103바이트)를 넘으므로, 길이가 정해진 `/tmp` 아래에 둔다.
  return join(
    '/tmp',
    `maru-e2e-run-${createHash('sha256').update(dataDir).digest('hex').slice(0, 8)}`
  )
}

export function ptyDir(dataDir: string): string {
  // Electron 은 `--user-data-dir` 의 심볼릭 링크를 풀어(`/var` → `/private/var`) userData 로 쓰므로 그 경로로 해시한다.
  return runDir(realpathSync(dataDir), { MARU_RUN_DIR: runBase(dataDir) })
}

export function ptyFiles(dataDir: string): string[] {
  try {
    return readdirSync(ptyDir(dataDir)).sort()
  } catch {
    return []
  }
}

export function sockets(dataDir: string): string[] {
  return ptyFiles(dataDir)
    .filter((n) => n.endsWith('.sock'))
    .map((n) => join(ptyDir(dataDir), n))
    .filter((p) => p !== appSocketPath(ptyDir(dataDir)))
}

export function foregroundNames(dataDir: string): Promise<(string | null)[]> {
  return Promise.all(
    sockets(dataDir).map((s) =>
      foreground(ptyDir(dataDir), basename(s, '.sock')).then(
        (f) => f.name,
        () => null
      )
    )
  )
}

function request(v: object): Buffer {
  const body = JSON.stringify({ ...v, protocol_version: PROTOCOL_VERSION })
  return encodeFrame(TAG_TEXT, Buffer.from(body))
}

export function attachFromOutside(sockPath: string, cols: number, rows: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = createConnection(sockPath, () => {
      sock.write(request({ type: 'attach', role: 'primary', cols, rows }))
      resolve(sock)
    })
    sock.on('data', () => {})
    sock.on('error', reject)
  })
}

export function resizeFromOutside(sock: Socket, cols: number, rows: number): void {
  sock.write(request({ type: 'resize', cols, rows }))
}

// xterm 이 그리는 canvas 가운데 render layer 가 아닌 것이 WebGL renderer 의 것이다.
export const WEBGL_CANVAS = '.xterm-screen > canvas:not([class*="-layer"])'

const GROUND = [1, 3, 5].map((i) => parseInt(GHOSTTY.background.slice(i, i + 2), 16))

export function isInk(data: number[], i: number): boolean {
  return (
    Math.abs(data[i] - GROUND[0]) +
      Math.abs(data[i + 1] - GROUND[1]) +
      Math.abs(data[i + 2] - GROUND[2]) >
    96
  )
}

export async function cellSize(page: Page): Promise<{ width: number; height: number }> {
  return page.locator('.panes.selected').evaluate((el) => {
    const s = getComputedStyle(el)
    return {
      width: parseFloat(s.getPropertyValue('--cell')),
      height: parseFloat(s.getPropertyValue('--row'))
    }
  })
}

export type Box = { x: number; y: number; width: number; height: number }

export type Pixels = { width: number; height: number; data: number[] }

export async function screenshotPixels(
  page: Page,
  clip: Box,
  scale: 'css' | 'device' = 'device'
): Promise<Pixels> {
  const png = await page.screenshot({ clip, scale })
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!
    context.drawImage(image, 0, 0)
    const { data } = context.getImageData(0, 0, image.width, image.height)
    return { width: image.width, height: image.height, data: [...data] }
  }, png.toString('base64'))
}

export function panes(page: Page) {
  return page.locator('.panes.selected .pane')
}

export function dimToken(pane: Locator): Promise<string> {
  return pane.locator('.body').evaluate((el) => {
    const style = getComputedStyle(el, '::after')
    if (style.content === 'none') return 'none'
    const probe = document.body.appendChild(document.createElement('div'))
    try {
      for (const token of ['--dim', '--dim-hover']) {
        probe.style.background = `var(${token})`
        if (getComputedStyle(probe).backgroundColor === style.backgroundColor) return token
      }
      return style.backgroundColor
    } finally {
      probe.remove()
    }
  })
}

export async function paneBox(page: Page, i: number) {
  return (await panes(page).nth(i).boundingBox())!
}

export function activePane(page: Page) {
  return page.locator('.pane:has(.terminal-view.active)')
}

/**
 * claude 가 보내는 것과 같은 OSC 7501 바이트를 pane 의 셸에서 PTY 출력으로 내보내 pty 프로세스가 받게 한다.
 */
export function programStatus(state: string, extra?: string, app = 'claude-code'): string {
  const fields = [`state=${state}`, app && `app=${app}`, extra].filter(Boolean).join(':')
  return `printf '\\033]7501;${fields}\\033\\\\'\n`
}

/**
 * claude 처럼 foreground 에 남아, 친 줄을 하나씩 돌리는 프로그램을 띄운다. maru-pty 는 `app` 이 붙은 루트 레코드를 보낸
 * foreground 리더가 바뀌면 레코드를 지운다. 프롬프트에서 보내면 셸이 다음 명령을 돌릴 때 지워지므로, 레코드를 보낸 뒤
 * 같은 pane 에서 다른 명령을 돌리는 테스트는 이 안에서 한다. 비대화형 sh 라 자식이 같은 프로세스 그룹에 남는다.
 */
export async function inProgram(page: Page): Promise<void> {
  await run(
    page,
    `sh -c 'echo program-$((6*7)); while IFS= read -r l; do eval "$l"; done'`,
    'program-42'
  )
}

export function activeHeader(page: Page) {
  return activePane(page).locator('.pane-header')
}

export async function toggleView(
  { app, page }: Launched,
  mode: 'single' | 'columns'
): Promise<void> {
  await clickMenu(app, 'toggle-view-mode')
  await expect(page.locator('.terminals')).toHaveClass(new RegExp(mode))
}

export function cellViews(page: Page) {
  return page.locator('.panes')
}

export function paneHeader(page: Page, i: number) {
  return panes(page).nth(i).locator('.pane-header')
}

/**
 * 포커스된 pane 의 DOM renderer 가 그린 행. `launch(DOM_RENDERER)` 로 띄운 테스트만 쓴다 — WebGL renderer 는 이 요소를
 * 만들지 않는다. 터미널 글자는 `screen` 으로 읽는다.
 */
export function rows(page: Page) {
  return page.locator('.terminal-view.active .xterm-rows')
}

let sizeMarker = 0

/** 폭이 바뀐 직후의 크기는 셸이 SIGWINCH 를 받기 전일 수 있어 기대한 열 수가 될 때까지 다시 잰다. */
export async function expectCols(page: Page, cols: number): Promise<void> {
  await expect.poll(async () => (await shellSize(page)).cols).toBe(cols)
}

export async function shellSize(page: Page): Promise<{ rows: number; cols: number }> {
  const marker = `size${++sizeMarker}`
  await page.keyboard.type(`clear; echo ${marker}=$(stty size | tr ' ' x)\n`)
  const re = new RegExp(`${marker}=(\\d+)x(\\d+)`)
  await expect(screen(page)).toShow(re)
  const m = (await screenText(screen(page))).match(re)!
  return { rows: Number(m[1]), cols: Number(m[2]) }
}

export async function activeTerminal(page: Page): Promise<void> {
  await page.waitForSelector('.terminal-view.active .xterm-screen')
}

export async function run(page: Page, command: string, expected: string | RegExp): Promise<void> {
  await page.keyboard.type(`${command}\n`)
  await expect(screen(page)).toShow(expected)
}

/**
 * `read` 가 세 번 연달아 같게 잰 값. 화면이 바뀌는 중에 잰 값을 거른다. WebGL renderer 는 커서(textarea)가 옮겨 간
 * 다음 프레임에 캔버스를 그리고, 셸은 resize 뒤 프롬프트를 다시 그리기 때문이다.
 */
export async function settled<T>(read: () => Promise<T>): Promise<T> {
  const seen: string[] = []
  await expect
    .poll(async () => {
      seen.push(JSON.stringify(await read()))
      return seen.length >= 3 && seen.slice(-3).every((v) => v === seen.at(-1))
    })
    .toBe(true)
  return JSON.parse(seen.at(-1)!)
}

/** 지금 focus 를 가진 pane 의 셸에서 `expr`(`$MARU_PTY_ID`·`$(tty)` 등)의 값을 읽는다. */
export async function shellValue(
  page: Page,
  dataDir: string,
  name: string,
  expr: string
): Promise<string> {
  const file = join(dataDir, `${name}.value`)
  await run(page, `echo ${expr} > '${file}'; echo saved-${name}-$((1+1))`, `saved-${name}-2`)
  return readFileSync(file, 'utf8').trim()
}

export async function typesInto(page: Page, i: number, marker: string): Promise<void> {
  await expect(panes(page).nth(i).locator('.terminal-view')).toHaveClass(/active/)
  await run(page, `echo ${marker}-$((1+1))`, `${marker}-2`)
}

export async function setZoom(app: ElectronApplication, level: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, level) => BrowserWindow.getAllWindows()[0].webContents.setZoomLevel(level),
    level
  )
}

export function gridRows(page: Page) {
  return rows(page).locator('> div')
}

/** cell 마다 하나인 사이드바의 첫 pane 줄. 누르면 그 pane 으로 가며 cell 을 고른다. */
export function cellItems(page: Page) {
  return page.locator('.sidebar .group > .pane-line:first-of-type > .pane-row')
}

export function cellPlaces(page: Page) {
  return cellItems(page).locator('.place')
}

export function paneRowPlaces(page: Page) {
  return page.locator('.sidebar .pane-row .place')
}

export function workspaceHeads(page: Page) {
  return page.locator('.sidebar .workspace-head')
}

export async function keepWorkspace(page: Page, i: number): Promise<void> {
  const keep = workspaceHeads(page).nth(i).locator('.keep')
  await workspaceHeads(page).nth(i).hover()
  await keep.click()
  await expect(keep).toHaveAttribute('aria-pressed', 'true')
}

export function cellGroups(page: Page) {
  return page.locator('.sidebar .group')
}

export function cellFavorite(page: Page, i: number) {
  return cellGroups(page).nth(i).locator('.pane-line').first().locator('.favorite')
}

export function workspaceNames(page: Page) {
  return page.locator('.sidebar .workspace-name')
}

export function paneRows(page: Page) {
  return page.locator('.sidebar .pane-row:not(.shell)')
}

export function shellRows(page: Page) {
  return page.locator('.sidebar .pane-row.shell')
}

export function sidebarCard(page: Page) {
  return page.locator('#sidebar-card')
}

/**
 * 사이드바 줄을 가리켜 카드를 띄우고 그 줄의 구역을 돌려준다. 헤더·cell 이 없는 workspace 의 줄의 카드는 구역이 하나뿐이라 그 구역이다.
 * 키 입력과 클릭이 카드를 닫으므로, 돌려받은 뒤 키를 눌렀으면 다시 부른다. 이미 가리키고 있던 줄이면 다시 띄우도록 먼저
 * 포인터를 사이드바 맨 위(창 드래그 영역)로 뺀다.
 */
export async function hoverCard(page: Page, row: Locator): Promise<Locator> {
  await page.mouse.move(0, 0)
  await row.hover()
  return sidebarCard(page).locator('.section.current, .section:only-of-type')
}

// Playwright 의 키 입력은 macOS 메뉴를 거치지 않아 메뉴 항목을 직접 누른다.
export async function clickMenu(app: ElectronApplication, id: string): Promise<void> {
  await app.evaluate(({ Menu }, id) => Menu.getApplicationMenu()!.getMenuItemById(id)!.click(), id)
}

/**
 * `clickMenu` 가 돌아와도 renderer 는 아직 포커스를 옮기기 전일 수 있어, 바로 친 글자 가운데 앞 글자가 옛 pane 에 들어갈 수 있다.
 * `TerminalView.vue` 는 `active` 가 바뀐 같은 flush 에서 `term.focus()` 를 부르므로, `.terminal-view` 가 `active` 가 되면 포커스도 옮겨 간 뒤다.
 */
export async function focusPane(
  app: ElectronApplication,
  page: Page,
  id: 'focus-pane-left' | 'focus-pane-right' | 'focus-pane-up' | 'focus-pane-down',
  i: number
): Promise<void> {
  await clickMenu(app, id)
  await expect(panes(page).nth(i).locator('.terminal-view')).toHaveClass(/active/)
}

// pty 가 다 뜨기 전에 재시작하면 다시 뜬 앱이 그 pty 에 붙을지가 시점에 달리므로, 부르는 쪽이 셸이 답한
// 것을 본 뒤에 부른다.
export async function restartWith(
  app: ElectronApplication,
  trigger: () => Promise<void> = () => clickMenu(app, 'restart')
): Promise<void> {
  await app.evaluate(({ app }) => {
    app.relaunch = () => {}
  })
  const closed = app.waitForEvent('close')
  await trigger()
  await closed
}

export async function pressNew(app: ElectronApplication): Promise<void> {
  await clickMenu(app, 'new-workspace')
}

async function openFromMenu(
  { app, page }: Launched,
  id: 'new-workspace' | 'new-cell',
  cellCount: number
): Promise<void> {
  await clickMenu(app, id)
  await expect(cellItems(page)).toHaveCount(cellCount)
  await activeTerminal(page)
}

export async function newWorkspace(launched: Launched, cellCount: number): Promise<void> {
  await openFromMenu(launched, 'new-workspace', cellCount)
}

export async function newCell(launched: Launched, cellCount: number): Promise<void> {
  await openFromMenu(launched, 'new-cell', cellCount)
}

export const marked = (name: string): string => `bash -c 'echo mark-${name}; read x'`

export async function split(
  app: ElectronApplication,
  page: Page,
  id: 'split-right' | 'split-down',
  count: number
): Promise<void> {
  await clickMenu(app, id)
  await expect(panes(page)).toHaveCount(count)
  await activeTerminal(page)
}

// e2e 의 창은 OS 포커스를 받지 않으므로, 창이 포커스를 잃고 되찾는 것은 `document.hasFocus` 와
// focus 이벤트로 흉내 낸다. 창이 비활성화될 때 포커스된 요소는 `activeElement` 로 남은 채 blur 를 받는다.
export async function windowLosesFocus(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.hasFocus = () => false
    document.activeElement?.dispatchEvent(new FocusEvent('blur'))
    window.dispatchEvent(new FocusEvent('blur'))
  })
}

export async function windowRegainsFocus(page: Page): Promise<void> {
  await page.evaluate(() => {
    delete (document as { hasFocus?: unknown }).hasFocus
    window.dispatchEvent(new FocusEvent('focus'))
  })
}

export async function openPalette({ app, page }: Launched): Promise<void> {
  await clickMenu(app, 'command-palette')
  await expect(page.locator('.palette .query')).toBeFocused()
}

export async function resizeBy(app: ElectronApplication, dw: number, dh: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, [dw, dh]) => {
      const win = BrowserWindow.getAllWindows()[0]
      const [w, h] = win.getContentSize()
      win.setContentSize(w + dw, h + dh)
    },
    [dw, dh]
  )
}

/** `change` 로 글자 칸 높이가 바뀔 때 보이는 터미널의 행 수가 중간 값 없이 한 번에 바뀌는지 잰다. */
export async function expectRowsChangeOnce(
  { page }: Launched,
  change: () => Promise<void>
): Promise<void> {
  const rowHeight = () =>
    rows(page).evaluate((r) => r.firstElementChild!.getBoundingClientRect().height)
  const before = await rowHeight()
  const old = await shellSize(page)

  await rows(page).evaluate((r) => {
    const counts = [r.childElementCount]
    Object.assign(window, { rowCounts: counts })
    new MutationObserver(() => {
      if (counts.at(-1) !== r.childElementCount) counts.push(r.childElementCount)
    }).observe(r, { childList: true })
  })
  await change()
  await expect.poll(rowHeight).not.toBe(before)
  const shell = await shellSize(page)
  expect(shell.rows).not.toBe(old.rows)
  const counts = await page.evaluate(() => (window as unknown as { rowCounts: number[] }).rowCounts)
  expect(counts.slice(1)).toEqual([shell.rows])
}

export async function resizeGridTo(
  app: ElectronApplication,
  page: Page,
  cells: number
): Promise<void> {
  const cell = await cellSize(page)
  const grid = (await page.locator('.panes.selected .grid').boundingBox())!
  await resizeBy(app, Math.round(cells * cell.width - grid.width), 0)
  // split 이 재는 영역 크기(`App.vue` 의 `gridSizes`)는 창 크기가 바뀐 뒤 ResizeObserver 콜백이 갱신한다. 그 전에 split 을
  // 보내면 `roomFor` 가 옛 폭으로 잰다. 좁혔으면 거절할 split 을 받고, 넓혔으면 될 split 을 거절한다. pane 요소도
  // `gridSizes` 로 놓이므로, 보이는 pane 요소들이 새 폭을 채울 때까지 기다린다. background pane 은 숨긴 채 오른쪽 끝에
  // 꺼냈다고 친 배치로 놓이므로 뺀다.
  await expect
    .poll(() =>
      page.locator('.panes.selected .pane:not(.background)').evaluateAll((els, width) => {
        const boxes = els.map((el) => el.getBoundingClientRect())
        return Math.round(
          (Math.max(...boxes.map((b) => b.right)) - Math.min(...boxes.map((b) => b.left))) / width
        )
      }, cell.width)
    )
    .toBe(cells)
}

export async function cellWidth(page: Page, i = 0): Promise<number> {
  return (await cellViews(page).nth(i).boundingBox())!.width
}

export async function sidebarWidth(page: Page): Promise<number> {
  return (await page.locator('.side').boundingBox())!.width
}

export const SIDEBAR_MIN_WIDTH = clampSidebarWidth(0)
export const SIDEBAR_MAX_WIDTH = clampSidebarWidth(Infinity)

/** 사이드바를 접고, `.side` 의 width transition 이 끝나 그린 폭이 접은 폭(inline style 의 width)과 같아질 때까지 기다린다. */
export async function collapseSidebar(app: ElectronApplication, page: Page): Promise<void> {
  const open = await sidebarWidth(page)
  await clickMenu(app, 'toggle-sidebar')
  await expect(page.locator('.sidebar')).toHaveClass(/collapsed/)
  await expect
    .poll(() =>
      page
        .locator('.side')
        .evaluate(
          (el) => el.getBoundingClientRect().width === parseFloat((el as HTMLElement).style.width)
        )
    )
    .toBe(true)
  expect(await sidebarWidth(page)).toBeLessThan(open)
}

export function sidebarResizer(page: Page): Locator {
  return page.locator('.side + .resizer')
}

export function canvasPanel(page: Page): Locator {
  return page.locator('.canvas')
}

export function canvasButton(page: Page): Locator {
  return page.locator('.panel-bar [data-panel="canvas"]')
}

export function canvasTitles(page: Page): Locator {
  return page.locator('.canvas .cards .title')
}

export function toast(page: Page): Locator {
  return page.locator('.toast')
}

export function canvasResizer(page: Page): Locator {
  return page.locator('.resizer:has(+ .canvas)')
}

/** Canvas 가 열리며 폭을 늘리는 transition 이 끝나 터미널 폭이 더 바뀌지 않을 때까지 기다린다. */
export async function canvasSettled(page: Page): Promise<void> {
  await expect(canvasPanel(page)).toBeVisible()
  await expect.poll(() => canvasPanel(page).evaluate((el) => el.getAnimations().length)).toBe(0)
}

export async function openCanvas({ app, page }: Launched): Promise<void> {
  await putCanvas(app, { id: 'a', kind: 'markdown', text: 'first' })
  await canvasSettled(page)
}

export async function canvasWidth(page: Page): Promise<number> {
  return (await canvasPanel(page).boundingBox())!.width
}

type Grab = { button?: 'left' | 'right' }

export async function grabHandle(
  page: Page,
  handle: Locator,
  dx: number,
  { button = 'left' }: Grab = {}
): Promise<void> {
  const box = (await handle.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down({ button })
  await page.mouse.move(x + dx, y, { steps: 4 })
}

export async function dragHandle(
  page: Page,
  handle: Locator,
  dx: number,
  grab: Grab = {}
): Promise<void> {
  await grabHandle(page, handle, dx, grab)
  await page.mouse.up({ button: grab.button ?? 'left' })
}

export async function dragCanvas(page: Page, dx: number): Promise<number> {
  const width = (await canvasWidth(page)) - dx
  await dragHandle(page, canvasResizer(page), dx)
  await expect.poll(() => canvasWidth(page)).toBe(width)
  return width
}

export async function watchTerminalWidths(page: Page): Promise<() => Promise<number[]>> {
  await page.evaluate(() => {
    const widths: number[] = []
    Object.assign(window, { widths })
    new ResizeObserver(([e]) => widths.push(e.contentRect.width)).observe(
      document.querySelector('.terminal-view.active .xterm-screen')!
    )
  })
  const widths = (): Promise<number[]> =>
    page.evaluate(() => (window as unknown as { widths: number[] }).widths)
  await expect.poll(widths).toHaveLength(1)
  return widths
}

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2'
}

/** 이 주소를 `ELECTRON_RENDERER_URL` 로 주면 앱이 dev 서버에서 뜬 것처럼 동작한다. */
export async function serveRenderer(defer: (fn: () => void) => void): Promise<string> {
  const root = join(__dirname, '../out/renderer')
  const server = createServer((req, res) => {
    const path = normalize(new URL(req.url!, 'http://x').pathname)
    const file = join(root, path === '/' ? 'index.html' : path)
    if (!file.startsWith(root) || !existsSync(file)) return void res.writeHead(404).end()
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  defer(() => server.close())
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
}

/**
 * Playwright 의 입력은 OS 의 창 끌기를 거치지 않는다. 그래서 테스트는 main 이 hit test 에 쓰는 drag
 * 영역을 Electron 의 디버그 로그에서 읽는다. 이 env 로 띄운 앱에 `dragRegion` 을 쓴다.
 */
export const DRAG_LOG_ENV = {
  ELECTRON_ENABLE_LOGGING: '1',
  ELECTRON_DEBUG_DRAGGABLE_REGIONS: '1'
}

/** 이 함수를 부른 뒤로 main 이 받은 마지막 drag 영역의 경계 상자(`x,y wxh`, 비었으면 `0,0 0x0`)를 준다. */
export function dragRegion(app: ElectronApplication): () => string | undefined {
  let last: string | undefined
  app.process().stderr!.on('data', (chunk: Buffer) => {
    for (const m of chunk.toString().matchAll(/\[draggable-regions\].*update #.*bounds (\S+ \S+)/g))
      last = m[1]
  })
  return () => last
}

/**
 * 좌표 (x, y) 가 창 끌기 영역(`drag`)인지, 밑의 요소가 마우스를 받는 자리(`no-drag`)인지를 Chromium 과 Electron 이 정하는
 * 규칙대로 계산한다. 테스트가 보내는 마우스 이벤트는 OS 의 창 끌기 처리를 거치지 않고 페이지에 바로 가서, 실제 마우스가
 * 영역에 막히는 것을 볼 수 없기 때문이다. 규칙: DOM 순서로 보이는 박스마다 영역을 모으고, 겹치면 z-index 와 상관없이
 * DOM 에서 뒤의 것이 이긴다.
 */
export async function appRegionAt(page: Page, x: number, y: number): Promise<string> {
  return (await appRegionsAt(page, [{ x, y }]))[0]
}

/** 점마다 `appRegionAt` 의 값을 한 번에 계산한다. */
export function appRegionsAt(page: Page, points: { x: number; y: number }[]): Promise<string[]> {
  return page.evaluate((points) => {
    const boxes: { mode: string; r: DOMRect }[] = []
    for (const el of Array.from(document.querySelectorAll('*'))) {
      const style = getComputedStyle(el)
      const mode = style.getPropertyValue('-webkit-app-region')
      if (mode === 'none' || style.visibility !== 'visible') continue
      const r = el.getBoundingClientRect()
      if (r.width && r.height) boxes.push({ mode, r })
    }
    return points.map(({ x, y }) => {
      let region = 'none'
      for (const { mode, r } of boxes)
        if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) region = mode
      return region
    })
  }, points)
}
