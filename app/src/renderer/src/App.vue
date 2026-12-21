<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  reactive,
  ref,
  shallowReactive,
  shallowRef,
  useTemplateRef,
  watch,
  watchEffect
} from 'vue'
import { available, commands, enabledIn, type CommandId } from '../../shared/commands'
import { PANE_MAX_COLS, PANE_MIN } from '../../shared/layout'
import { cellLabel, windowTitle, workspaceName } from '../../shared/names'
import type { JobView } from '../../shared/job'
import type { PaneReply, PaneTarget } from '../../shared/pane'
import { clampCanvasWidth, clampSidebarWidth, type ScreenState } from '../../shared/screen'
import { chords, commandKeys, matchesKeys, secondaryCommand } from '../../shared/shortcuts'
import { isLight, uiColors, xtermTheme } from '../../shared/theme'
import { putAndCheck } from './canvas/blockCheck'
import { parseMermaid } from './canvas/mermaid'
import { getDoc, listRows, removeDoc } from './canvas/read'
import { createCanvas, openCells } from './canvas/store'
import { svgError } from './canvas/svgBlocks'
import { createSeenTracker } from './pty/seen'
import { createPtyStates, syncPtyStates } from './pty/states'
import { holdFocus } from './terminal/focusHold'
import { syncJobs } from './workspace/jobs'
import CanvasPanel from './components/CanvasPanel.vue'
import CommandPalette from './components/CommandPalette.vue'
import LauncherPalette, { type Launch, type LaunchWhere } from './components/LauncherPalette.vue'
import PaneSwitcher from './components/PaneSwitcher.vue'
import { createChordKeys } from './chord'
import { prefersDark } from './colorScheme'
import { listenWindowPointer } from './windowPointer'
import PaneHeader from './components/PaneHeader.vue'
import PanelBar, { type Panel } from './components/PanelBar.vue'
import { FileText } from '@lucide/vue'
import WorkspaceSidebar from './components/WorkspaceSidebar.vue'
import TerminalView from './components/TerminalView.vue'
import ToastStack from './components/ToastStack.vue'
import { missingFonts } from './config/fonts'
import { commandArgv } from './config/launcher'
import type { Anchor } from './launcher/anchor'
import { SHELL, samePath } from '../../shared/launcher'
import { configToast, createConfig } from './config/store'
import { fontSizeOverride, stepFontSize, type TerminalFont } from './config/terminal'
import { activeTheme, windowTheme } from './themes'
import { restoreToast } from './toast/restore'
import { unkeptTitle } from './toast/unkept'
import { createToasts } from './toast/store'
import {
  canvasWidthOf,
  fitCols,
  paneColsOf,
  stepPaneColsOverride,
  TERMINAL_PADDING
} from './workspace/columns'
import { edgeScrollStep, leadAfter } from './workspace/edgeScroll'
import { tildePath } from './workspace/cwd'
import { sizeText } from './workspace/display'
import {
  areaOf,
  columnsWidthOf,
  paneMin,
  roomForLayout,
  roomForSplit,
  snapRects,
  widthsOf,
  type Box,
  type ColumnCols,
  type Size
} from './workspace/grid'
import {
  edgesOf,
  EPSILON,
  rects,
  sameShape,
  splitsWhole,
  atRightEnd,
  type Layout,
  type FocusDirection,
  type SplitDirection
} from './workspace/layout'
import {
  dividers,
  equalizeAll,
  equalizeLine,
  keyResize,
  moveDivider,
  type Divider,
  type ResizeContext,
  type Target
} from './workspace/resize'
import {
  arrangementKey,
  easeInOut,
  type Scrolling,
  scrollPlan,
  shapeOf,
  shiftScrolling,
  smoothReveal
} from './workspace/reveal'
import { createSizeFlash } from './workspace/sizeFlash'
import { unreadWorkspaces, urgentStates } from './workspace/status'
import { switcherRows } from './workspace/switcherRows'
import {
  createWorkspaces,
  focusedPane,
  type Cell,
  type PaneCommand,
  type PaneInit,
  type PlaceError,
  workspaceDir
} from './workspace/store'

const canvas = createCanvas({
  isOpen: (id) => workspaces.cellById(id)?.canvas?.open === true,
  setOpen: (id, on) => {
    const c = workspaces.cellById(id)
    if (c) workspaces.setCanvas(c.key, { open: on })
  }
})
window.maru.onCanvasPut(
  (item, request) =>
    void putAndCheck(item, request, canvas.put, { parse: parseMermaid, svgError }, (id, reply) =>
      window.maru.canvasReply(id, reply)
    )
)
window.maru.onCanvasList((query, request) =>
  window.maru.canvasReply(request, listRows(canvas.entries(), canvas.knows, query))
)
window.maru.onCanvasGet((query, request) =>
  window.maru.canvasReply(request, getDoc(canvas.entries(), canvas.knows, query))
)
window.maru.onCanvasRemove((query, request) =>
  window.maru.canvasReply(request, removeDoc(canvas.discard, query))
)

const barPanels = computed((): Panel[] => [
  {
    id: 'canvas',
    title: 'Canvas',
    icon: FileText,
    open: canvas.active.value?.open.value === true,
    command: viewMode.value === 'single' ? 'toggle-canvas' : 'toggle-cell-canvas'
  }
])

const ptyStates = createPtyStates()
const workspaces = createWorkspaces(window.maru.gitHead, ptyStates, { home: window.maru.home })
syncPtyStates((pty, entry) => {
  ptyStates.apply(pty, entry)
  workspaces.applyState(pty)
}, window.maru)

const home = window.maru.home
const shell = window.maru.shell
watch(
  () => [openCells(workspaces.list.value, home), workspaces.selected()?.id] as const,
  ([cells, current]) => canvas.sync(cells, current),
  { immediate: true }
)

const jobs = shallowRef<JobView[]>([])
syncJobs((list) => (jobs.value = list), window.maru)
// job 과 pane 의 명령이 돈 시간은 분 단위로 보이므로 그보다 잦게만 다시 센다.
const now = ref(Date.now())
setInterval(() => {
  const running =
    jobs.value.some((j) => !j.exit) ||
    workspaces.cells().some((c) => c.panes.some((p) => ptyStates.command(p.ptyId)?.running))
  if (running) now.value = Date.now()
}, 30_000)

function killJob(pty: string): void {
  void window.maru.killJob(pty)
}

const toasts = createToasts()
const config = createConfig(window.maru.config, (r) => {
  const toast = configToast(r, missingFonts(r.names), tildePath(r.path, home))
  if (toast) toasts.put('config', toast)
  else toasts.close('config')
})
window.maru.onConfig(config.apply)
const headerBottom = computed(() => config.layout.value.header === 'bottom')

const theme = computed(() => activeTheme(config.theme.value, prefersDark.value))
const terminalTheme = computed(() => xtermTheme(theme.value))
const light = computed(() => isLight(theme.value))
watchEffect(() => {
  for (const [name, color] of Object.entries(uiColors(theme.value)))
    document.documentElement.style.setProperty(
      `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`,
      color
    )
  window.maru.applyTheme(windowTheme(config.theme.value, prefersDark.value))
})

const sizeFlash = createSizeFlash()

function sizesOf(c: Cell): string {
  const panes = views.value.find((v) => v.c.key === c.key)?.panes ?? []
  return JSON.stringify(panes.map(({ size }) => size))
}

async function flashResize(c: Cell, change: () => void): Promise<void> {
  const before = sizesOf(c)
  change()
  // 처음 쓰는 글꼴 크기는 터미널이 새 글꼴을 받아 글자 칸을 잰 뒤에야 열·행 수가 나온다.
  await nextTick()
  if (c.layout && sizesOf(c) !== before) sizeFlash.show(c.layout)
}

async function resizeByCommand(change: (c: Cell) => void): Promise<void> {
  const c = workspaces.selected()
  if (c) await flashResize(c, () => change(c))
}

function stepFont(by: 1 | -1): void {
  void resizeByCommand((c) => {
    const configured = config.font.value.fontSize
    const size = stepFontSize(c.fontSize ?? configured, by)
    workspaces.setFontSize(c.key, fontSizeOverride(size, configured))
  })
}

function resetFont(): void {
  void resizeByCommand((c) => workspaces.setFontSize(c.key, undefined))
}

function stepWidth(by: 1 | -1): void {
  if (viewMode.value !== 'columns') return
  void resizeByCommand((c) =>
    workspaces.setPaneCols(c.key, stepPaneColsOverride(c.paneCols, by, config.layout.value))
  )
}

function resetWidth(): void {
  if (viewMode.value !== 'columns') return
  void resizeByCommand((c) => workspaces.setPaneCols(c.key, undefined))
}

function focusedDir(): string | undefined {
  const c = workspaces.selected()
  return c && focusedPane(c).cwd
}

function newWorkspace(): void {
  workspaces.open(focusedDir())
}

function newCell(): void {
  workspaces.openCell(focusedDir())
}

type Terminal = InstanceType<typeof TerminalView>
const terminals = new Map<number, Terminal>()
function setTerminal(key: number, t: unknown): void {
  if (t) terminals.set(key, t as Terminal)
  else terminals.delete(key)
}

function focusedTerminal(): Terminal | undefined {
  const c = workspaces.selected()
  return c && terminals.get(c.focused)
}

const seenTracker = createSeenTracker({
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  delay: () => config.notification.value.seenMs,
  viewed: window.maru.ptyViewed,
  seen: window.maru.ptySeen
})

function viewedPty(): string | null {
  const c = workspaces.selected()
  if (!document.hasFocus() || !c || !terminals.get(c.focused)?.$el.contains(document.activeElement))
    return null
  return focusedPane(c).ptyId
}

// focusout 동안에는 `activeElement` 가 아직 다음 요소로 바뀌지 않았을 수 있어, 이벤트가 끝난 뒤에 본다.
const updateViewed = (): void => void setTimeout(() => seenTracker.view(viewedPty()))
for (const type of ['focusin', 'focusout']) document.addEventListener(type, updateViewed)
for (const type of ['focus', 'blur']) window.addEventListener(type, updateViewed)
watch(() => config.notification.value.seenMs, updateViewed)

const menuFor = ref<number | null>(null)

// 보이지 않는 터미널에는 포커스를 줄 수 없어, 선택이 화면에 반영된 뒤에 준다.
async function focusSelected(): Promise<void> {
  await nextTick()
  focusedTerminal()?.focus()
}

// 선택이 그대로인 클릭에서는 TerminalView 의 active watch 와 아래의 스크롤 watch 가 돌지 않아,
// 여기서 포커스를 주고 스크롤로 밀려난 pane 을 다시 보인다.
function selectCell(key: number, reveal = true): void {
  const c = workspaces.cells().find((x) => x.key === key)
  if (c && !c.layout) return selectPane(key, c.focused)
  if (!reveal) stayScroll = true
  workspaces.select(key)
  void focusSelected().then(() => (reveal ? revealFocused(true) : (stayScroll = false)))
}

function stepCell(by: 1 | -1): void {
  const key = workspaces.step(by)
  if (key !== undefined) selectCell(key)
}

function stepPane(by: 1 | -1): void {
  const key = workspaces.stepPane(by)
  if (key !== undefined) selectCell(key)
}

let closingPane = false
let pendingCloses = 0

// ⌘W 를 꾹 누르면 누를 때마다 focus 된 pane 을 하나씩 닫는다. 다음에 닫을 pane 은 앞의 pane 이 닫혀야 정해지므로,
// 확인하는 동안 온 ⌘W 는 세어 두었다가 이어서 닫는다. 확인 창이 떴으면 세어 둔 것은 버린다.
// 확인 창이 떠 있는 동안 pane 이 스스로 닫혔으면 `removePane` 은 아무것도 하지 않는다.
async function closePane(): Promise<void> {
  if (closingPane) {
    pendingCloses++
    return
  }
  closingPane = true
  try {
    for (;;) {
      const c = workspaces.selected()
      if (!c) break
      const p = focusedPane(c)
      const { close, asked } = await window.maru.confirmClosePane({ pane: p.id, pty: p.ptyId })
      if (close) removePane(p.key)
      if (asked || pendingCloses === 0) break
      pendingCloses--
    }
  } finally {
    closingPane = false
    pendingCloses = 0
    void focusSelected()
  }
}

function selectedWorkspace() {
  const c = workspaces.selected()
  return c && workspaces.workspaceOf(c.key)
}

// 마지막 cell 이 닫히면 store 가 keep 을 끈 workspace 를 지운다. 남은 workspace 는 이어서 목록에서 뺀다.
// cell 의 job 은 cell 이 닫힐 때 main 이 끈다.
async function closeWorkspace(key?: number): Promise<void> {
  const w =
    key === undefined ? selectedWorkspace() : workspaces.list.value.find((x) => x.key === key)
  if (!w) return
  const panes = w.cells.flatMap((x) => x.panes.map((p) => p.key))
  if ((await window.maru.confirmCloseWorkspace(w.id)).close) {
    for (const p of panes) removePane(p)
    workspaces.discard(w.key)
  }
  void focusSelected()
}

// `maru pane new`·`maru cell new` 로 열어 pty 가 뜨기를 기다리는 pane → 답할 요청 id. `cell` 은 `cell.new` 의 답에 싣는
// 새 cell 의 id 다. 명령이 곧바로 끝나면 답하기 전에 cell 이 닫힐 수 있으므로 열 때 적어 둔다.
// CLI 로 연 pane(`paneRequests` 에 있는 pane)에는 다시 열기를 두지 않는다. template 이 이 map 을 읽어 `retryable` 을 정하므로 reactive 로 둔다.
const paneRequests = shallowReactive(new Map<number, { id: number; cell?: string }>())

function answerPaneRequest(pane: number, reply: PaneReply): void {
  const request = paneRequests.get(pane)
  if (!request) return
  paneRequests.delete(pane)
  const { id, cell } = request
  window.maru.paneReply(id, reply && 'pty' in reply && cell ? { ...reply, cell } : reply)
}

function removePane(pane: number, message = 'the pane was closed before its pty started'): void {
  // pty 가 스스로 끝나 닫는 pane 도 kill 을 보낸다 — `docs/contracts/cell-and-window-requests.md` 의
  // "pane·cell 이 닫힌 것은 kill 로 안다". 이미 끝난 pty 의 kill 은 pty 소켓에 닿지 못해 아무것도 하지 않는다(`main/pty.ts` 의 `requestKill`).
  terminals.get(pane)?.kill()
  answerPaneRequest(pane, { error: 'open_failed', message })
  const pty = workspaces.pane(pane)?.ptyId
  if (pty) ptyStates.remove(pty)
  heldSizes.delete(pane)
  workspaces.closePane(pane)
}

// background 터미널에 포커스가 남으면 키 입력이 그리로 가므로, 보이는 pane 이 남지 않아도 포커스를 뺀다.
function backgroundPane(key: number | undefined): void {
  if (key === undefined || workspaces.pane(key)?.background) return
  const size = views.value.flatMap((v) => v.panes).find((v) => v.p.key === key)?.size
  if (size) heldSizes.set(key, size)
  const focused = terminals.get(key)?.$el.contains(document.activeElement)
  if (focused) (document.activeElement as HTMLElement).blur()
  workspaces.sendToBackground(key)
  // 포커스가 이 터미널에 있었을 때만 다시 맞춘다. CLI 로 pane 을 돌릴 때 입력창·전환기에 있던 포커스를 터미널로 옮기지 않기 위해서다.
  if (focused) void focusSelected()
}

function onSpawned(pane: number, pty: string, dir: string | undefined): void {
  const id = workspaces.pane(pane)?.id
  if (id) answerPaneRequest(pane, { pane: id, pty })
  if (dir !== undefined) workspaces.setSpawnedDir(pane, dir)
}

// ⌘D 로 나눈 pane 은 오류를 보인 채 남지만, `maru pane new`·`maru cell new` 의 pane 은 띄운 쪽이 이유를
// 받으므로 닫는다.
function paneFailed(pane: number, message: string): void {
  if (paneRequests.has(pane)) removePane(pane, message)
}

// 앞 pty 를 끄기 전에 새 pty 를 연다. pane 하나뿐인 cell 에서 앞 연결의 kill 이 먼저 가면, main 이 그 cell 을 닫힌
// 것으로 보고 cell 의 job 을 끈다(`docs/contracts/cell-and-window-requests.md` 의 "pane·cell 이 닫힌 것은 kill 로 안다").
async function reopenPane(pane: number): Promise<void> {
  const old = terminals.get(pane)
  const oldPty = workspaces.reopen(pane)
  if (oldPty === undefined) return
  ptyStates.remove(oldPty)
  // 새 pty id 를 `key` 로 받은 `TerminalView` 가 mount 하며 연결을 연다.
  await nextTick()
  old?.kill()
}

// 터미널 글자에서 찾은 링크는 `a/b.ext` 같은 글을 경로로 잘못 본 것일 수 있다. 실패를 알리지 않으면 왜 열리지 않는지 알 수 없다.
function linkFailed(reason: string): void {
  toasts.put('link', { level: 'warning', title: "Couldn't open the link", lines: [reason] })
}

const noPane = (target: PaneTarget): PaneReply => ({
  error: 'no_pane',
  message: 'pane' in target ? `no pane ${target.pane}` : `no pane for pty ${target.pty}`
})

// `cell` 로 가리키면 그 cell 의 아무 pane 에서 cell 전체를 나눈다. `full` 은 나눌 pane 의 cell 만 보기 때문이다.
window.maru.onPaneNew((id, req) => {
  const { cwd, direction, command, full, cell, background } = req
  let from: number | undefined
  if (cell === undefined) {
    from = workspaces.paneOf(req)?.key
    if (from === undefined) return window.maru.paneReply(id, noPane(req))
  } else {
    from = workspaces.cellById(cell)?.focused
    if (from === undefined) {
      return window.maru.paneReply(id, { error: 'no_cell', message: `no cell ${cell}` })
    }
  }
  const whole = full || cell !== undefined
  if (!background && !roomFor(from, direction, whole)) {
    return window.maru.paneReply(id, { error: 'no_space', message: 'no space for a new pane' })
  }
  const pane = workspaces.splitFrom(from, direction, { startDir: cwd, command }, whole, background)
  paneRequests.set(pane, { id })
})

window.maru.onCellNew((id, { cell, cwd, command, place, background }) => {
  const pane = workspaces.openCellFrom(cell, { startDir: cwd, command }, place, background)
  if (typeof pane !== 'number') {
    return window.maru.paneReply(id, { error: 'bad_place', message: placeErrors[pane] })
  }
  paneRequests.set(pane, { id, cell: workspaces.owner(pane)?.id })
})

const placeErrors: Record<PlaceError, string> = {
  no_caller: 'this terminal is not in a cell, so there is no workspace to place the new cell in',
  no_cell: 'the cell to place the new cell by was closed',
  other_workspace: 'the cell to place the new cell by is not in the workspace of this terminal'
}

// `pane:cancel` 은 main 이 시간 초과한 요청의 id 를 싣는다. 그 요청으로 열어 아직 pty 를 기다리는 pane 을 닫는다
// (`docs/contracts/cell-and-window-requests.md` 의 "시간 초과한 pane 요청은 창이 취소한다").
window.maru.onPaneCancel((id) => {
  for (const [pane, request] of paneRequests) {
    if (request.id === id) return removePane(pane, 'the request timed out')
  }
})

window.maru.onPaneBackground((id, target) => {
  const pane = workspaces.paneOf(target)
  if (!pane) return window.maru.paneReply(id, noPane(target))
  backgroundPane(pane.key)
  window.maru.paneReply(id, null)
})

window.maru.onPaneForeground((id, { focus, ...target }) => {
  const pane = workspaces.paneOf(target)
  if (!pane) return window.maru.paneReply(id, noPane(target))
  if (!focus) holdFocus()
  if (!bringBackPane(pane.key, false)) {
    return window.maru.paneReply(id, {
      error: 'no_space',
      message: 'no space to bring the pane back'
    })
  }
  const at = focus && workspaces.locate(pane.ptyId)
  if (at) reveal(at.workspace, at.cell, at.pane)
  window.maru.paneReply(id, null)
})

window.maru.onPaneClose((id, target) => {
  const pane = workspaces.paneOf(target)
  if (!pane) return window.maru.paneReply(id, noPane(target))
  // 자기 pane 을 닫는 CLI 는 pty 와 함께 끝나므로 끄기 전에 답한다.
  window.maru.paneReply(id, null)
  removePane(pane.key)
})

// 기억한 값을 처음 값으로 쓴다. 나중에 적용하면 사이드바를 기본값(열림·280px)으로 그린 뒤 기억한 값으로 transition 이 돈다.
const prefs = window.maru.viewPrefs
const sidebarOpen = ref(prefs.sidebar?.open ?? true)
const folded = reactive(new Set<number>())
function toggleFold(key: number): void {
  if (!folded.delete(key)) folded.add(key)
}
function openMenu(key: number): void {
  menuFor.value = key
}
function closeMenu(key: number, name: string | null, refocus: boolean): void {
  if (name !== null) workspaces.rename(key, name)
  // 다른 workspace 의 메뉴를 열어 이 메뉴가 빠졌으면 새 메뉴는 그대로 둔다.
  if (menuFor.value !== key) return
  menuFor.value = null
  if (refocus) void focusSelected()
}
// 메뉴를 연 동안 그 workspace 가 닫히면 메뉴는 `done` 을 보내지 않고 사라지므로, 여기서 메뉴를 닫은 것으로 한다. 포커스를
// 들고 있던 이름 칸도 없어지므로 터미널에 포커스를 돌려준다.
watch(
  () => menuFor.value !== null && !workspaces.list.value.some((w) => w.key === menuFor.value),
  (gone) => {
    if (!gone) return
    menuFor.value = null
    void focusSelected()
  }
)

function toggleFavorite(cell: number, pane?: number): void {
  const result = workspaces.toggleFavorite(cell, pane)
  if (result !== 'ok') {
    toasts.put('favorite', {
      level: 'warning',
      title: "Couldn't add to Favorites",
      lines: [
        result === 'not-kept'
          ? 'Keep Workspace to add favorites.'
          : "The pane's directory isn't known yet."
      ]
    })
    return
  }
  toasts.close('favorite')
  void focusSelected()
}

const UNDO_TIMEOUT = 8000

function toggleKeep(workspace: number): void {
  const unkept = workspaces.toggleKeep(workspace)
  if (unkept) {
    const name = workspaceName(unkept.workspace, home)
    toasts.put('unkeep', {
      level: 'info',
      title: unkeptTitle(unkept, name),
      lines: [],
      action: { label: 'Undo', run: () => workspaces.reinstate(unkept) },
      timeout: UNDO_TIMEOUT
    })
  }
  void focusSelected()
}

// 토스트의 버튼을 누르면 포커스가 버튼으로 가므로, 동작한 뒤 터미널로 돌려준다.
function actToast(id: string): void {
  toasts.act(id)
  void focusSelected()
}

async function isDirectory(dir: string): Promise<boolean> {
  const reason = await window.maru.notDirectory(dir)
  if (reason) {
    toasts.put('favorite', {
      level: 'warning',
      title: "Couldn't open the directory",
      lines: [reason]
    })
    return false
  }
  toasts.close('favorite')
  return true
}

async function openIn(workspace: number, dir: string, pane: PaneCommand): Promise<void> {
  if (!(await isDirectory(dir))) return
  const key = workspaces.openIn(workspace, dir, pane)
  if (key !== undefined) selectCell(key)
}

/**
 * `anchor` 가 없으면 런처를 다른 팔레트처럼 창 아래(위) 가운데에 띄운다. 디렉토리가 없어 런처를 띄우지 않았으면 false 를
 * 돌려준다.
 */
async function openDir(workspace: number, dir: string, anchor?: Anchor): Promise<boolean> {
  if (!(await isDirectory(dir))) return false
  // 즐겨찾기는 workspace 디렉토리와 다른 폴더라, 그 workspace 의 명령을 보이면 고른 폴더가 아닌 곳에서 뜬다. 그래서 줄의
  // 종류가 아니라 경로로 가린다.
  const w = workspaces.list.value.find((x) => x.key === workspace)
  const root = w && ownDir(w)
  const own = root !== undefined && samePath(root, dir) ? workspace : undefined
  launchAt.value = { dir, where: 'cell', inWorkspace: workspace, shell: true, anchor, own }
  overlay.value = 'launch'
  return true
}

const DEFAULT_SIDEBAR_WIDTH = 280
const sidebarWidth = ref(prefs.sidebar?.width ?? DEFAULT_SIDEBAR_WIDTH)
// 토스트는 사이드바 안쪽 양옆 12px 을 비운다.
const toastWidth = computed(
  () => Math.max(sidebarOpen.value ? sidebarWidth.value : 0, DEFAULT_SIDEBAR_WIDTH) - 24
)
// 신호등 버튼 묶음 폭에 양옆 12px 씩을 더한 폭이다.
const RAIL_WIDTH = 85
// 끌고 있는 경계다. 사이드바면 'side', 창 Canvas 면 'canvas', cell 에 붙은 Canvas 면 그 cell 의 key 다.
const resizing = ref<'side' | 'canvas' | number | null>(null)
const side = useTemplateRef<HTMLElement>('side')

// columns 보기에서 끝까지 스크롤한 채 pane 이나 Canvas 를 좁히면 내용 폭이 줄어 브라우저가 스크롤을 당긴다. 그만큼 cell 이
// 포인터 밑에서 옆으로 밀린다. 끄는 동안은 시작할 때의 스크롤 폭을 붙잡아 두고, 터미널 영역을 스크롤하며 넓혔으면 넓어진 폭을 붙잡는다.
const scrollHold = ref(0)

type EdgeFollow = { move(x: number): void; at(x: number): number; stop(): void }

// columns 에서 cell 의 오른쪽 경계(`handle`)를 터미널 영역 오른쪽 끝까지 끌면, 터미널 영역을 스크롤하며 계속 넓힌다.
// 포인터가 화면 끝에 닿으면 더 오른쪽으로 갈 수 없기 때문이다. 스크롤한 만큼 포인터를 더 끈 것으로 셈해 `apply` 에 그 x 를
// 넘긴다. 경계가 옮겨 간 만큼 터미널 영역을 스크롤한다. 포인터가 움직일 때는 부르는 쪽이 `at(x)` 로 셈한 x 를 쓴다.
function followEdge(
  handle: Element,
  start: number,
  unit: number,
  apply: (x: number) => void
): EdgeFollow {
  const area = terminalsArea.value
  if (viewMode.value !== 'columns' || !area) return { move: () => {}, at: (x) => x, stop: () => {} }
  const from = area.scrollLeft
  // 포인터가 영역 오른쪽 밖에 있어도 경계는 영역의 오른쪽 여백 안쪽에 둔다. 포인터를 따라 영역 밖으로 나가면 경계가
  // 보이지 않기 때문이다. 폭을 `unit` 으로 반올림하므로 반 `unit` 안쪽에서 멈춘다. 이미 그보다 오른쪽에 있는 경계는 잡은
  // 자리에 둔다.
  const box = area.getBoundingClientRect()
  const inner =
    box.left + area.clientLeft + area.clientWidth - parseFloat(getComputedStyle(area).paddingRight)
  const cap = Math.max(start, inner - (handle.getBoundingClientRect().right - start) - unit / 2)
  let x = start
  let lead = 0
  let stopped = false
  const at = (to: number): number => Math.min(to, cap) + lead
  const tick = async (): Promise<void> => {
    const step = edgeScrollStep(area.getBoundingClientRect().right, start, x)
    if (step > 0) {
      lead = leadAfter(lead, step, area.scrollLeft - from, unit)
      const before = handle.getBoundingClientRect().left
      apply(at(x))
      await nextTick()
      if (stopped) return
      scrollHold.value = Math.max(scrollHold.value, area.scrollWidth)
      area.scrollLeft += Math.max(0, handle.getBoundingClientRect().left - before)
    }
    frame = requestAnimationFrame(() => void tick())
  }
  let frame = requestAnimationFrame(() => void tick())
  return {
    move: (to) => (x = to),
    at,
    stop: () => {
      stopped = true
      cancelAnimationFrame(frame)
    }
  }
}

// 드래그하는 도중 패널을 닫으면 `.resizer` 가 DOM 에서 빠져 `pointerup` 을 받지 못하므로, window 에서 받는다.
function drag(e: PointerEvent, panel: 'side' | 'canvas' | Cell, move: (x: number) => void): void {
  if (e.button !== 0) return
  const inCell = typeof panel === 'object'
  resizing.value = inCell ? panel.key : panel
  const area = terminalsArea.value
  if (inCell && area) scrollHold.value = area.scrollWidth
  // 패널이 닫히거나 보기가 바뀌어 빠진 뒤에도 포인터를 따라 폭을 바꾸면, 보이지 않는 폭이 바뀌어 저장된다.
  const open = (): boolean =>
    inCell
      ? viewMode.value === 'columns' && canvas.of(panel.id).open.value
      : panel === 'side'
        ? sidebarOpen.value
        : viewMode.value === 'single' && canvas.window.open.value
  const follow = inCell
    ? followEdge(e.currentTarget as Element, e.clientX, 1, (x) => (open() ? move(x) : end()))
    : undefined
  const step = (m: PointerEvent): void => {
    if (!open()) return end()
    follow?.move(m.clientX)
    move(follow ? follow.at(m.clientX) : m.clientX)
  }
  const end = (): void => {
    off()
    follow?.stop()
    resizing.value = null
    scrollHold.value = 0
  }
  const off = listenWindowPointer(step, end)
}

function resizeSidebar(e: PointerEvent): void {
  // `max-width: 50vw` 로 줄어 있거나 펴지는 중이면 정한 폭(`sidebarWidth`)과 보이는 폭이 달라, 보이는 폭에서 시작한다.
  const from = side.value!.getBoundingClientRect().width - e.clientX
  drag(e, 'side', (x) => (sidebarWidth.value = clampSidebarWidth(from + x)))
}

const canvasWidth = ref(prefs.canvas?.width)
const canvasPanel = useTemplateRef<InstanceType<typeof CanvasPanel>>('canvasPanel')

function resizeWindowCanvas(e: PointerEvent): void {
  const box = canvasPanel.value!.panel!.getBoundingClientRect()
  const from = box.width + e.clientX
  // 정한 폭(`canvasWidth`)이 보이는 폭보다 커지지 않게, 터미널 영역의 폭이 0 이 되는 데서 멈춘다.
  const max = box.width + terminalsArea.value!.getBoundingClientRect().width
  drag(e, 'canvas', (x) => (canvasWidth.value = Math.min(max, clampCanvasWidth(from - x))))
}

// 폭을 정한 적 없는 cell Canvas 의 폭이다. 시작할 때 읽은 창 Canvas 의 폭이라, 창 Canvas 를 끌어도 cell Canvas 는 바뀌지 않는다.
const startCanvasWidth = prefs.canvas?.width

function resetCanvasWidth(c: Cell): void {
  equalizing = c.key
  workspaces.setCanvas(c.key, { width: undefined })
  void nextTick(() => (equalizing = undefined))
}

function resizeCanvas(e: PointerEvent, c: Cell): void {
  const from = (e.currentTarget as Element)
    .closest('.panes')!
    .querySelector('aside.canvas')!
    .getBoundingClientRect().width
  drag(e, c, (x) => workspaces.setCanvas(c.key, { width: clampCanvasWidth(from + x - e.clientX) }))
}

function moveCanvas(to: 'left' | 'right', c = workspaces.selected()): void {
  if (c) workspaces.setCanvas(c.key, { side: to })
}

const viewMode = ref<'single' | 'columns'>(prefs.viewMode ?? 'columns')
watch(viewMode, canvas.setMode, { immediate: true })
// 글자 칸 크기는 글꼴이 정하므로 글꼴마다 마지막으로 잰 값 하나로 셈한다. 그래서 새로 연 cell 도 같은 글꼴의 터미널이
// 잰 값으로 바로 그린다.
const cells = reactive(new Map<string, Size>())
const FALLBACK_ROW = 18
const NO_CELL: Size = { width: 0, height: 0 }

const fontKey = (f: TerminalFont): string => `${f.fontFamily}\n${f.fontSize}\n${f.lineHeight}`
const cellOf = (font: TerminalFont): Size => cells.get(fontKey(font)) ?? NO_CELL
const rowOf = (cell: Size): number => cell.height || FALLBACK_ROW

function fontOf(c: Pick<Cell, 'fontSize'>): TerminalFont {
  const font = config.font.value
  return c.fontSize === undefined ? font : { ...font, fontSize: c.fontSize }
}

function gridVars(cell: Size, font: TerminalFont) {
  return {
    '--row': `${rowOf(cell)}px`,
    '--cell': `${cell.width}px`,
    '--pad': `${TERMINAL_PADDING}px`,
    '--font-size': `${font.fontSize}px`,
    '--font-family': font.fontFamily
  }
}

const sameSize = (a: Size | undefined, b: Size): boolean =>
  a?.width === b.width && a.height === b.height

/**
 * cell 마다 pane 이 놓이는 영역(`.grid`)의 크기다. CSS 가 정하는 띠와 여백의 크기를 JS 에서 다시 계산하지 않도록
 * `.grid` 를 잰다.
 * `.grid` 를 직접 재도 되는 것은 `.grid` 를 둘러싼 띠·single 의 여백이 줄 높이(`--row`)를 따르지 않기 때문이다.
 * 줄 높이를 따르는 요소가 `.grid` 밖에 생기면, 줄 높이가 바뀐 첫 렌더에서 pane 이 옛 영역 크기에 맞춰 놓이고 영역을
 * 다시 잰 뒤 한 번 더 놓인다. 그래서 터미널 프로그램이 resize 를 두 번 받는다. 그때는 `.panes` 를 재고 그 요소의
 * 높이를 뺀다.
 */
const gridSizes = reactive(new Map<number, Size>())
const gridEls = new Map<number, Element>()
const gridKeys = new WeakMap<Element, number>()
// 사이드바·Canvas 폭이 transition 으로 바뀌는 동안 pane 크기를 다시 재면 터미널이 프레임마다 맞춰져 PTY 크기가
// 여러 번 바뀐다. 그동안은 재지 않고, 끝난 뒤 다시 잰다.
const panels = (): Element[] => [
  ...[side.value, canvasPanel.value?.panel].filter((el) => !!el),
  ...(terminalsArea.value?.querySelectorAll('aside.canvas') ?? [])
]
// `transitionrun` 은 transition 이 생긴 다음 프레임에 온다. 그래서 그것으로 움직임을 알면, 그 전 프레임의 크기로 터미널을
// 한 번 더 맞춘다. transition 은 스타일을 계산할 때 생기므로, `gridObserver` 콜백이 돌 때는 `getAnimations()` 에 이미 있다.
// 폭이 아닌 transition 은 보지 않는다. Canvas 가 닫힐 때의 visibility 는 늘 180ms 를 다 채워, 되돌아가느라 일찍 끝난
// 폭의 `transitionend` 를 놓치게 한다.
const PANEL_SIZES = ['width', 'flex-basis']
const panelsMoving = (): boolean =>
  panels().some((el) =>
    el
      .getAnimations()
      .some(
        (a) =>
          a.playState === 'running' &&
          a instanceof CSSTransition &&
          PANEL_SIZES.includes(a.transitionProperty)
      )
  )
const gridObserver = new ResizeObserver((entries) => {
  if (panelsMoving()) return
  for (const {
    target,
    contentRect: { width, height }
  } of entries) {
    const key = gridKeys.get(target)
    if (key === undefined) continue
    const old = gridSizes.get(key)
    if (!sameSize(old, { width, height })) gridSizes.set(key, { width, height })
  }
})
function observeGrid(key: number, el: unknown): void {
  const old = gridEls.get(key)
  if (old === el) return
  if (old) gridObserver.unobserve(old)
  if (el instanceof Element) {
    gridEls.set(key, el)
    gridKeys.set(el, key)
    gridObserver.observe(el)
  } else {
    gridEls.delete(key)
    gridSizes.delete(key)
  }
}
onBeforeUnmount(() => gridObserver.disconnect())

function panelTransition(e: TransitionEvent): void {
  if (!PANEL_SIZES.includes(e.propertyName)) return
  if (!panels().includes(e.target as Element)) return
  // 움직이는 도중에 다시 토글하면 `transitioncancel` 이 오지만, 그때는 이미 반대로 가는 transition 이 돌고 있다.
  if (panelsMoving()) return
  // 다시 observe 하면 지금 크기로 콜백이 한 번 온다.
  for (const el of gridEls.values()) {
    gridObserver.unobserve(el)
    gridObserver.observe(el)
  }
}

function setCell(font: TerminalFont, c: Size): void {
  const key = fontKey(font)
  if (!sameSize(cells.get(key), c)) cells.set(key, c)
}

type TerminalSize = { cols: number; rows: number }

function placement(b: Box, unit: string, size?: TerminalSize) {
  return {
    style: {
      left: `${b.left}${unit}`,
      top: `${b.top}${unit}`,
      width: `${b.width}${unit}`,
      height: `${b.height}${unit}`
    },
    size
  }
}

/** pane 상자 `b` 에 놓을 터미널의 열·행 수. 행 수는 헤더 한 행을 뺀 높이로 센다. */
function terminalSize(b: Box, cell: Size): TerminalSize | undefined {
  if (cell.width <= 0 || cell.height <= 0) return undefined
  const rows = Math.max(0, Math.floor(b.height / cell.height - 1 + EPSILON))
  return { cols: fitCols(b.width, cell.width), rows }
}

function placements(layout: Layout, size: Size | undefined, cell: Size, cols: ColumnCols) {
  const widths = widthsOf(cols)
  const shares = rects(layout, widths)
  const at = (pane: number) => edgesOf(shares.get(pane)!)
  // 영역을 재기 전의 첫 렌더는 비율로 그린다. 터미널은 열·행 수를 받을 때까지 pty 에 붙지 않는다.
  if (!size)
    return new Map(
      [...shares].map(([pane, r]) => [
        pane,
        {
          ...placement(
            { left: r.x * 100, top: r.y * 100, width: r.w * 100, height: r.h * 100 },
            '%'
          ),
          at: at(pane)
        }
      ])
    )
  return new Map(
    [...snapRects(layout, size, cell, widths, paneMin(cell))].map(([pane, b]) => [
      pane,
      { ...placement(b, 'px', terminalSize(b, cell)), at: at(pane) }
    ])
  )
}

function columnColsOf(c: Pick<Cell, 'paneCols'>): ColumnCols {
  return viewMode.value === 'columns'
    ? paneColsOf(c.paneCols, config.layout.value.columnCols)
    : undefined
}

function moveFocus(direction: FocusDirection): void {
  const c = workspaces.selected()
  if (c) workspaces.moveFocus(direction, widthsOf(columnColsOf(c)))
}

function roomOf(c: Cell, layout: Layout) {
  return {
    layout,
    cell: cellOf(fontOf(c)),
    measured: gridSizes.get(c.key),
    cols: columnColsOf(c)
  }
}

function roomFor(from: number, direction: SplitDirection, full: boolean): boolean {
  const c = workspaces.owner(from)
  if (!c?.layout) return true
  return roomForSplit(roomOf(c, c.layout), {
    from,
    direction,
    full: splitsWhole(c.layout, from, full)
  })
}

function roomForHome(pane: number, home: Layout): boolean {
  const c = workspaces.owner(pane)
  return !c?.layout || roomForLayout(roomOf(c, c.layout), home)
}

function canSplit(direction: SplitDirection): boolean {
  const c = workspaces.selected()
  return !!c && roomOrWarn(c.focused, direction, false)
}

function roomOrWarn(from: number, direction: SplitDirection, full: boolean): boolean {
  if (!roomFor(from, direction, full)) {
    toasts.put('split', {
      level: 'warning',
      title: 'No space for a new pane',
      lines: [`Each pane keeps at least ${PANE_MIN.cols} columns and ${PANE_MIN.rows} rows.`]
    })
    return false
  }
  toasts.close('split')
  return true
}

function splitSelected(direction: SplitDirection, init?: PaneInit): void {
  if (canSplit(direction)) workspaces.split(direction, init)
}

/**
 * 끌거나 ⌃⌘방향키로 바꾸는 중인 cell 의 layout. pane 상자는 이것으로 그리고, 터미널의 열·행 수는 저장된 layout 으로
 * 준다. 그래서 놓을 때 pty 크기가 한 번만 바뀐다. 끄는 동안 크기 변경이 몰리면 claude 가 거듭 다시 그리기 때문이다.
 */
type Preview = { cell: number; layout: Layout; by: 'drag' | 'key' }
const preview = shallowRef<Preview | null>(null)

function shownLayout(c: Cell): Layout | null {
  const p = preview.value
  return p && c.layout && p.cell === c.key && sameShape(p.layout, c.layout) ? p.layout : c.layout
}

function boxesOf(c: Cell, layout: Layout): Map<number, Box> | undefined {
  const measured = gridSizes.get(c.key)
  const cell = cellOf(fontOf(c))
  if (!measured || cell.width <= 0 || cell.height <= 0) return undefined
  const cols = columnColsOf(c)
  return snapRects(
    layout,
    areaOf(layout, cols, cell, measured),
    cell,
    widthsOf(cols),
    paneMin(cell)
  )
}

function canvasWidthFor(c: Cell, cellWidth: number): number {
  return canvasWidthOf(c.canvas?.width, startCanvasWidth, config.layout.value.columnCols, cellWidth)
}

function visibleCols(cellWidth: number): number {
  const area = terminalsArea.value
  if (!area) return PANE_MAX_COLS
  const style = getComputedStyle(area)
  const width = area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  return Math.min(PANE_MAX_COLS, fitCols(width, cellWidth))
}

function resizeContext(c: Cell, layout: Layout): ResizeContext | undefined {
  const boxes = boxesOf(c, layout)
  if (!boxes) return undefined
  const cell = cellOf(fontOf(c))
  return {
    boxes,
    cell,
    min: paneMin(cell),
    widths: widthsOf(columnColsOf(c)),
    maxCols: visibleCols(cell.width)
  }
}

function commitPreview(): void {
  const p = preview.value
  if (!p) return
  preview.value = null
  const c = workspaces.cells().find((x) => x.key === p.cell)
  if (c && p.layout !== c.layout) workspaces.resize(c.key, p.layout)
}

function dragDivider(e: PointerEvent, c: Cell, d: Target): void {
  if (e.button !== 0) return
  commitPreview()
  const base = c.layout
  if (!base) return
  const ctx = resizeContext(c, base)
  if (!ctx) return
  const axis = d.split === 'right' ? 'clientX' : 'clientY'
  const unit = d.split === 'right' ? ctx.cell.width : ctx.cell.height
  const from = e[axis]
  let last = 0
  let moved = false
  preview.value = { cell: c.key, layout: base, by: 'drag' }
  const area = terminalsArea.value
  if (viewMode.value === 'columns' && area) scrollHold.value = area.scrollWidth
  const handle = e.currentTarget as Element
  handle.setPointerCapture(e.pointerId)
  const follow = (at: number): void => {
    // 끄는 중에 ⌃⌘방향키로 바꾼 크기를 덮지 않도록 끌기를 그친다.
    if (preview.value?.cell !== c.key || preview.value.by !== 'drag') return end()
    // 끄는 동안 pane 이 닫히거나 나뉘면 끌던 경계가 없어진 것이라 버린다.
    if (!c.layout || !sameShape(c.layout, base)) {
      preview.value = null
      return end()
    }
    const delta = Math.round((at - from) / unit)
    if (delta === last) return
    last = delta
    moved = true
    preview.value = { cell: c.key, layout: moveDivider(base, d, delta, ctx), by: 'drag' }
  }
  const edgeFollow = d.kind === 'edge' ? followEdge(handle, from, unit, follow) : undefined
  const step = (m: PointerEvent): void => {
    edgeFollow?.move(m[axis])
    follow(edgeFollow ? edgeFollow.at(m[axis]) : m[axis])
  }
  const end = (u?: PointerEvent): void => {
    off()
    edgeFollow?.stop()
    scrollHold.value = 0
    commitPreview()
    // `.split-handle` 이 경계 오른쪽 pane 의 왼쪽 여백을 덮는다. 끌지 않고 놓으면 그 여백을 누른 것처럼 밑의 pane 에 포커스를 준다.
    if (!moved && u?.type === 'pointerup') {
      const pane = paneAt(c, u.clientX, u.clientY)
      if (pane !== undefined) terminals.get(pane)?.focus()
    }
  }
  const off = listenWindowPointer(step, end)
}

function paneAt(c: Cell, x: number, y: number): number | undefined {
  const el = document
    .elementsFromPoint(x, y)
    .map((e) => e.closest<HTMLElement>('.pane'))
    .find((e) => e !== null)
  const pty = el?.dataset.pty
  return pty === undefined ? undefined : c.panes.find((p) => p.ptyId === pty)?.key
}

function handleKey(d: Divider): string {
  return d.kind === 'line' ? `${d.path.join('.')}:${d.index}` : 'edge'
}

function handleStyle(d: Divider): Record<string, string> {
  const [along, across, length] =
    d.split === 'right' ? ['left', 'top', 'height'] : ['top', 'left', 'width']
  return { [along]: `${d.pos}px`, [across]: `${d.start}px`, [length]: `${d.end - d.start}px` }
}

function equalizeAt(c: Cell, d: Target): void {
  commitPreview()
  if (!c.layout) return
  const next = equalizeLine(c.layout, d, widthsOf(columnColsOf(c)), cellOf(fontOf(c)).width)
  equalizing = c.key
  void flashResize(c, () => workspaces.resize(c.key, next))
  // 크기가 그대로면 배치가 바뀌지 않아 아래 watch 가 돌지 않으므로, 그 watch 가 돌 차례가 지난 뒤에 지운다.
  void nextTick(() => (equalizing = undefined))
}

function equalizeSelected(): void {
  commitPreview()
  void resizeByCommand((c) => {
    if (c.layout) workspaces.resize(c.key, equalizeAll(c.layout, widthsOf(columnColsOf(c))))
  })
}

function resizeSelected(dir: FocusDirection, commit: boolean): void {
  const c = workspaces.selected()
  if (!c) return
  if (preview.value && (preview.value.cell !== c.key || preview.value.by !== 'key')) commitPreview()
  const base = shownLayout(c)
  if (!base) return
  const ctx = resizeContext(c, base)
  if (!ctx) return
  preview.value = { cell: c.key, layout: keyResize(base, c.focused, dir, ctx), by: 'key' }
  if (commit) commitPreview()
}

// background 로 돌릴 때의 터미널 크기. background 동안 이 크기를 그대로 주어 pty 가 크기 변경을 받지 않게 한다.
const heldSizes = new Map<number, TerminalSize>()

const views = computed(() =>
  workspaces.cells().map((c) => {
    const selected = c.key === workspaces.selectedKey.value
    const font = fontOf(c)
    const cell = cellOf(font)
    const measured = gridSizes.get(c.key)
    const cols = columnColsOf(c)
    const shown = shownLayout(c)
    const width = shown ? columnsWidthOf(shown, cols, cell) : undefined
    const place = (l: Layout) =>
      placements(l, measured && areaOf(l, cols, cell, measured), cell, cols)
    const places = shown ? place(shown) : new Map<number, never>()
    const saved = shown === c.layout ? places : place(c.layout!)
    const flashed = sizeFlash.shows(shown)
    const boxes =
      shown && (selected || viewMode.value === 'columns') ? boxesOf(c, shown) : undefined
    const lines = boxes ? dividers(shown!, boxes, widthsOf(cols)) : []
    // 보일 때의 크기가 없는 pane(background 로 떴거나 앱을 다시 띄운 pane)은 지금 꺼냈다고 친 배치의 크기를 받는다.
    // 크기를 받아야 pty 가 시작하기 때문이다.
    const backgroundPlace = (key: number) => {
      const at = place(atRightEnd(c.layout, key)).get(key)!
      // 처음 받은 크기를 그대로 둔다. 다시 계산하면 보이는 pane 이 나뉘거나 닫힐 때마다 background pty 가 resize 를 받는다.
      if (at.size && !heldSizes.has(key)) heldSizes.set(key, at.size)
      const held = heldSizes.get(key)
      return held ? { ...at, size: held } : at
    }
    const canvasSide: 'left' | 'right' = c.canvas?.side ?? 'right'
    const canvasOpen = viewMode.value === 'columns' && c.canvas?.open === true
    return {
      c,
      selected,
      empty: !shown,
      font,
      vars: gridVars(cell, font),
      width: width === undefined ? undefined : `${width}px`,
      canvas: {
        panel: canvas.of(c.id),
        open: canvasOpen,
        side: canvasSide,
        width: canvasWidthFor(c, cell.width),
        // cell Canvas 의 폭 잡이는 Canvas 의 오른쪽 끝이고, 끌면 카드 폭이 바뀐다. Canvas 가 오른쪽에 붙으면 그 끝이 cell 의
        // 오른쪽 끝이므로 cell 끝에는 이 잡이만 두고, 터미널 경계(`.cell-edge`)는 터미널과 Canvas 사이로 옮긴다. 경계마다 잡이를
        // 하나만 두고 끌면 그 경계 바로 왼쪽 것을 넓힌다. pane 경계도 왼쪽 pane 을 넓히고 나머지를 미는(`pushCols`) 규칙이기
        // 때문이다.
        atCell: canvasOpen && canvasSide === 'right'
      },
      handles: lines.filter((d) => d.kind === 'line'),
      edge: lines.find((d) => d.kind === 'edge'),
      panes: c.panes.map((p) => {
        if (p.background) {
          return { p, active: false, ...backgroundPlace(p.key), badge: undefined }
        }
        const { size: next, ...rest } = places.get(p.key)!
        const size = saved.get(p.key)!.size
        const changed = next && size && (next.cols !== size.cols || next.rows !== size.rows)
        return {
          p,
          active: selected && p.key === c.focused,
          ...rest,
          size,
          badge: next && (changed || flashed) ? sizeText(next) : undefined
        }
      })
    }
  })
)

const urgent = computed(() => urgentStates(workspaces.list.value, ptyStates.state))
const unread = computed(() => unreadWorkspaces(workspaces.list.value, ptyStates.notification))

// 터미널 아래에 남는 한 행 미만의 자리는 xterm 요소 밖이라, 눌러도 xterm 이 포커스를 주지 않는다.
function focusFromBody(e: MouseEvent, pane: number): void {
  if ((e.target as Element).closest('.xterm')) return
  e.preventDefault()
  terminals.get(pane)?.focus()
}

// columns 에서는 다른 cell 의 pane 도 보여 눌러 포커스를 줄 수 있으므로, 그 cell 을 선택한다.
// 포커스가 같은 pane 으로 돌아올 때도 불려, 여기서 pane 을 다시 보이면 스크롤해 둔 자리를 잃는다.
function focusPane(cell: number, pane: number): void {
  workspaces.focusPane(pane)
  workspaces.select(cell)
}

function bringBackPane(pane: number, warn: boolean): boolean {
  return (
    !workspaces.pane(pane)?.background ||
    workspaces.bringBack(
      pane,
      () => (warn ? roomOrWarn : roomFor)(pane, 'right', true),
      (home) => roomForHome(pane, home)
    )
  )
}

function selectPane(cell: number, pane: number): void {
  if (!bringBackPane(pane, true)) return
  workspaces.focusPane(pane)
  selectCell(cell)
}

function reveal(workspace: number, cell: number, pane?: number): void {
  folded.delete(workspace)
  if (pane !== undefined) selectPane(cell, pane)
  else selectCell(cell)
}

// 데스크톱 알림을 누르면 그 pane 을 선택한다. job 은 pane 이 없으므로 job 이 든 cell 을 선택한다.
window.maru.onPaneSelect(({ pty }) => {
  const at = workspaces.locate(pty, jobs.value.find((j) => j.pty === pty)?.cell)
  if (at) reveal(at.workspace, at.cell, at.pane)
})

// 순서가 바뀌면 Vue 가 터미널의 DOM 을 옮기고, 옮겨진 터미널은 포커스를 잃는다.
function moveCell(cell: number, to: { workspace: number; index: number } | 'new'): void {
  workspaces.moveCell(cell, to)
  void focusSelected()
}

function moveWorkspace(workspace: number, index: number): void {
  workspaces.moveWorkspace(workspace, index)
  void focusSelected()
}

const appTitle = document.title
watchEffect(() => {
  const c = workspaces.selected()
  const p = c && focusedPane(c)
  document.title = p ? windowTitle(cellLabel(p)) : appTitle
  window.maru.setWindowPath(p?.cwd ?? '')
})

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const terminalsArea = useTemplateRef<HTMLElement>('terminalsArea')
// 앱이 뜬 뒤 되살린 cell 을 다 잴 때까지는 화면이 처음 그려지는 중이라 스크롤도 바로 맞춘다.
let settled = false
const SCROLL_MS = 300
let scrollFrame = 0
let scrolling: Scrolling | undefined
let holdFrame = 0
// Canvas 를 눌러 cell 을 고를 때 true 다. 누른 Canvas 는 이미 보이는데, cell 과 Canvas 가 화면보다 넓으면 고른 cell 의 pane
// 을 보이려고 스크롤할 때 누른 Canvas 가 화면 밖으로 밀리기 때문이다.
let stayScroll = false

// columns 에서 끝까지 스크롤한 채 cell 이나 Canvas 가 좁아지거나 cell 이 닫히면, 스크롤을 내용의 끝까지 당긴다.
// `attachOverlayScroll` 이 터미널 영역 안에 그린 스크롤바는 스크롤한 만큼 옮겨 가므로 스크롤 폭을 지금 자리에 붙잡는다.
// 그래서 브라우저가 스크롤을 당기지 않아 맨 끝 cell 오른쪽에 빈 자리가 남는다.
function fitScroll(): void {
  const area = terminalsArea.value
  if (!area || viewMode.value !== 'columns') return
  const origin = area.getBoundingClientRect().left + area.clientLeft - area.scrollLeft
  const pad = parseFloat(getComputedStyle(area).paddingRight)
  let end = scrollHold.value
  for (const el of area.querySelectorAll(':scope > .panes'))
    end = Math.max(end, el.getBoundingClientRect().right - origin + pad)
  const max = Math.max(0, end - area.clientWidth)
  if (area.scrollLeft > max) area.scrollLeft = max
}
const panesObserver = new ResizeObserver(fitScroll)
const panesEls = new Map<number, Element>()
function observePanes(key: number, el: unknown): void {
  const old = panesEls.get(key)
  if (old === el) return
  if (old) panesObserver.unobserve(old)
  if (el instanceof Element) {
    panesEls.set(key, el)
    panesObserver.observe(el)
  } else {
    panesEls.delete(key)
    void nextTick(fitScroll)
  }
}
onBeforeUnmount(() => panesObserver.disconnect())
// 끄는 동안 붙잡아 둔 스크롤 폭을 놓을 때도 내용 폭이 줄 수 있다.
watch(
  scrollHold,
  (hold) => {
    if (!hold) fitScroll()
  },
  { flush: 'post' }
)

// cell 이 화면보다 넓을 수 있어, cell 이 아니라 포커스된 pane 이 보이게 한다.
function revealFocused(smooth: boolean): void {
  cancelAnimationFrame(holdFrame)
  const area = terminalsArea.value
  const target = focusedTerminal()?.$el as HTMLElement | undefined
  if (viewMode.value !== 'columns' || !area || !target) return
  cancelAnimationFrame(scrollFrame)
  scrolling = undefined
  const from = area.scrollLeft
  // 멈출 자리는 브라우저가 셈하게 한다. 같은 task 안에서 되돌리므로 그 자리가 그려지지는 않는다.
  target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
  const to = area.scrollLeft
  if (!smoothReveal({ smooth, settled, reducedMotion: reducedMotion.matches, from, to })) return
  area.scrollLeft = from
  // Chromium 의 smooth `scrollIntoView` 는 새로 부를 때마다 지금 자리에서 다시 가속해, 포커스를 빠르게 이어 옮기면
  // 뒤처진다. 그래서 늘 `SCROLL_MS` 안에 끝나게 직접 움직인다.
  const start = performance.now()
  const s = (scrolling = { from, to, last: from })
  const step = (now: number): void => {
    // 사용자가 그사이 스크롤했으면 그 자리를 뺏지 않는다.
    if (area.scrollLeft !== s.last) return void (scrolling = undefined)
    const t = Math.min((now - start) / SCROLL_MS, 1)
    area.scrollLeft = s.from + (s.to - s.from) * easeInOut(t)
    s.last = area.scrollLeft
    if (t < 1) scrollFrame = requestAnimationFrame(step)
    else scrolling = undefined
  }
  scrollFrame = requestAnimationFrame(step)
}

function cellX(key: number | undefined): number | undefined {
  const area = terminalsArea.value
  const el = key === undefined ? undefined : gridEls.get(key)
  if (!area || !el) return undefined
  return el.getBoundingClientRect().left - area.getBoundingClientRect().left
}

// `x` 는 바뀌기 전에 `key` 의 cell 이 있던 화면 x 다. 같은 프레임 안에서 맞추므로 옮겨 가는 모습은 그려지지 않는다.
function holdCell(key: number | undefined, x: number, take: boolean): void {
  cancelAnimationFrame(holdFrame)
  const area = terminalsArea.value
  const now = cellX(key)
  if (!area || now === undefined) return
  const from = area.scrollLeft
  area.scrollLeft = from + now - x
  // 부드러운 스크롤이 도는 중이면 출발점과 도착점을 같은 만큼 옮겨 이어 간다. 멈추면 사용자가 고른 pane 에 닿지 못하기 때문이다.
  if (scrolling)
    Object.assign(scrolling, shiftScrolling(scrolling, area.scrollLeft - from, area.scrollLeft))
  // 새로 포커스를 받은 cell 이 닫힌 cell 보다 넓어 포커스된 pane 이 화면 밖에 남으면 그것만 보이게 한다.
  if (take) revealFocused(false)
  // 앞의 cell 의 Canvas 가 열리거나 닫히는 동안에는 Canvas 폭이 transition 으로 바뀌므로 `key` 의 cell 이 프레임마다 밀린다.
  // 그래서 움직임이 끝날 때까지 프레임마다 다시 맞춘다.
  if (!panelsMoving()) return
  const last = area.scrollLeft
  holdFrame = requestAnimationFrame(() => {
    // 사용자가 그사이 스크롤했으면 그 자리를 뺏지 않는다.
    if (scrolling || area.scrollLeft === last) holdCell(key, x, take)
  })
}

const arrangement = computed(() => arrangementKey(views.value))
const focusedShape = computed(() => {
  const v = views.value.find((x) => x.selected)
  return v && shapeOf(v)
})
const scrollSources = [
  viewMode,
  () => workspaces.selectedKey.value ?? undefined,
  () => workspaces.selected()?.focused,
  focusedShape,
  arrangement
] as const
// 경계를 두 번 눌러 크기를 되돌리는 cell 이다.
let equalizing: number | undefined
const grip = (): number | undefined =>
  preview.value?.by === 'drag'
    ? preview.value.cell
    : (equalizing ?? (typeof resizing.value === 'number' ? resizing.value : undefined))
let beforeX: number | undefined
// cell 을 화면의 같은 x 에 두려면 배치가 바뀌기 전의 자리가 필요하므로, DOM 이 바뀌기 전에 잰다.
// 포커스된 cell 이 닫힌 경우에도 그 자리를 쓰므로, 바뀌기 전에 선택돼 있던 cell 을 잰다.
watch(
  scrollSources,
  (_, [, prevCell]) => {
    beforeX = viewMode.value === 'columns' && settled ? cellX(grip() ?? prevCell) : undefined
  },
  { flush: 'pre' }
)
// 포커스가 그대로여도 앞의 cell 이 닫히거나 폭이 바뀌면 pane 이 밀려나므로 배치도 지켜본다.
// 보기를 바꾸면 화면 전체가 한 번에 다시 그려지므로, `viewMode` 가 바뀐 호출은 스크롤도 바로 맞춘다.
watch(
  scrollSources,
  ([mode, cell, pane, shape], [prevMode, prevCell, prevPane, prevShape]) => {
    const x = beforeX
    beforeX = undefined
    if (stayScroll && mode === prevMode) return
    const plan = scrollPlan({
      modeChanged: mode !== prevMode,
      settled,
      grip: grip(),
      before: { cell: prevCell, pane: prevPane, shape: prevShape },
      after: { cell, pane, shape },
      beforeGone: !workspaces.cells().some((c) => c.key === prevCell)
    })
    if (plan === 'reveal' || x === undefined) revealFocused(mode === prevMode)
    else holdCell(plan === 'grip' ? grip() : cell, x, plan === 'take')
  },
  { flush: 'post' }
)

// 마우스 트래킹이 켜진 터미널에서 xterm 은 모든 wheel 을 preventDefault 한다. 프로그램에는 deltaY 만
// 보내므로 가로 스와이프는 프로그램에도 스크롤에도 가지 않는다. 스크롤백이 없는 alt buffer 에서도 xterm 은
// wheel 을 화살표 키로 바꾸고 preventDefault 한다. xterm 의 리스너보다 먼저 전파를 끊어 기본 스크롤이
// 일어나게 한다. attachCustomWheelEventHandler 에서 false 를 돌려줘도 그 리스너는 preventDefault 를 부른다.
function keepHorizontalScroll(e: WheelEvent): void {
  if (viewMode.value === 'columns' && Math.abs(e.deltaX) > Math.abs(e.deltaY)) e.stopPropagation()
}

type Overlay = 'palette' | 'launcher' | 'launch' | 'switcher'
const overlay = ref<Overlay | null>(null)
/** `own` 은 런처에 명령 목록을 보일 workspace 의 key 다. */
type LaunchAt =
  | { dir?: string; where: LaunchWhere; inWorkspace?: undefined; own?: number }
  | {
      dir: string
      where: 'cell'
      inWorkspace: number
      shell: true
      anchor?: Anchor
      own?: number
    }
const launchAt = ref<LaunchAt>({ where: 'cell' })

/** workspace 의 명령이 뜨는 디렉토리다. keep 을 켜지 않았거나 디렉토리를 모르면 없다. */
function ownDir(w: Parameters<typeof workspaceDir>[0]): string | undefined {
  return w.kept ? workspaceDir(w) : undefined
}

const ownLaunch = computed(() => {
  const key = launchAt.value.own
  const w = key === undefined ? undefined : workspaces.list.value.find((x) => x.key === key)
  const dir = w && ownDir(w)
  return dir === undefined ? undefined : { dir, commands: w!.commands ?? [] }
})
const palette = useTemplateRef<InstanceType<typeof CommandPalette>>('palette')
const launcher = useTemplateRef<InstanceType<typeof LauncherPalette>>('launcher')
const switcher = useTemplateRef<InstanceType<typeof PaneSwitcher>>('switcher')
const switcherList = computed(() =>
  switcherRows(
    workspaces.list.value,
    {
      shown: ptyStates.shown,
      command: ptyStates.command,
      notification: ptyStates.notification,
      tasks: ptyStates.tasks,
      home,
      shell
    },
    workspaces.selectedKey.value
  )
)

function switchTo(workspace: number, cell: number, pane: number): void {
  closeOverlay('switcher')
  reveal(workspace, cell, pane)
}

async function switchToDir(workspace: number, dir: string): Promise<void> {
  if (!(await openDir(workspace, dir))) closeOverlay('switcher')
}

const OPENS = {
  launcher: 'launcher',
  'command-palette': 'palette',
  'go-to-pane': 'switcher'
} as const satisfies Partial<Record<CommandId, Overlay>>

const overlayInputs = { launcher, palette, switcher }

function openOverlay(which: keyof typeof overlayInputs): void {
  overlay.value = which
  overlayInputs[which].value?.focus()
}

/**
 * `which` 를 주면 그것이 떠 있을 때만 닫는다. 팔레트와 런처를 바꿔 열면 닫히는 쪽이 보낸 close 가 늦게 와서 새로 연
 * 쪽을 닫을 수 있기 때문이다.
 */
function closeOverlay(which?: Overlay): void {
  if (overlay.value === null || (which && overlay.value !== which)) return
  overlay.value = null
  // 팔레트에서 고른 명령은 팔레트를 닫은 뒤에 돈다(`runCommand`). 그 명령이 workspace 메뉴를 열었으면 메뉴의 이름
  // 입력창이 포커스를 가져가므로 터미널에 포커스를 주지 않는다.
  void nextTick(() => {
    if (menuFor.value === null) void focusSelected()
  })
}

const SPLIT_OF: Partial<Record<LaunchWhere, SplitDirection>> = {
  'split-right': 'right',
  'split-down': 'down'
}

/** `at` 은 디렉토리 단계 없이 띄운 런처의 `launchAt` 이다. 디렉토리 단계부터 연 런처는 넘기지 않는다. */
function launch({ dir, command, where, own, add }: Launch, at?: LaunchAt): void {
  const pane = command === SHELL ? {} : ({ command: commandArgv(command), keep: true } as const)
  const split = SPLIT_OF[where]
  if (own && at?.own !== undefined && dir !== undefined) {
    void launchOwn(at, dir, pane, add ? command : undefined)
    return closeOverlay()
  }
  if (at?.inWorkspace !== undefined) void openIn(at.inWorkspace, at.dir, pane)
  else if (where === 'cell') workspaces.openCell(dir, pane)
  else if (where === 'workspace') workspaces.open(dir, pane)
  // 목록을 띄운 뒤 창이 작아졌으면 자리가 없을 수 있어 다시 본다.
  else if (split) splitSelected(split, { startDir: dir, ...pane })
  closeOverlay()
}

/**
 * workspace 의 명령을 그 workspace 디렉토리에서 띄운다. 디렉토리가 없어졌으면 띄우지도 `added` 를 더하지도 않는다. 디렉토리를
 * 확인하는 동안 선택이 바뀌어도 고른 때의 cell 에 띄운다.
 */
async function launchOwn(
  at: LaunchAt,
  dir: string,
  pane: PaneCommand,
  added: string | undefined
): Promise<void> {
  const cell = workspaces.selectedKey.value ?? undefined
  if (!(await isDirectory(dir))) return
  if (added !== undefined) workspaces.addCommand(at.own!, added)
  const split = SPLIT_OF[at.where]
  if (at.inWorkspace !== undefined) {
    const key = workspaces.openIn(at.inWorkspace, dir, pane)
    if (key !== undefined) selectCell(key)
    return
  }
  if (at.where === 'cell') workspaces.openCell(dir, pane, cell)
  else if (split) {
    const c = workspaces.cells().find((x) => x.key === cell)
    if (!c || !roomOrWarn(c.focused, split, false)) return
    workspaces.split(split, { startDir: dir, ...pane }, c.key)
  }
  // 런처를 닫을 때 준 포커스는 디렉토리를 확인하기 전의 pane 에 갔으므로 새 pane 으로 옮긴다. 그 사이에 다른
  // overlay 가 떴으면 그 입력창의 포커스를 뺏지 않는다.
  if (overlay.value === null) void focusSelected()
}

function openLaunch(where: LaunchWhere): void {
  const split = SPLIT_OF[where]
  if (split && !canSplit(split)) return closeOverlay()
  const own = where === 'workspace' ? undefined : selectedWorkspace()?.key
  launchAt.value = { dir: focusedDir(), where, own }
  overlay.value = 'launch'
}

const handlers: Record<CommandId, () => void> = {
  'new-workspace': newWorkspace,
  'new-cell': newCell,
  'split-right': () => splitSelected('right'),
  'split-down': () => splitSelected('down'),
  'launch-cell': () => openLaunch('cell'),
  'launch-workspace': () => openLaunch('workspace'),
  'launch-split-right': () => openLaunch('split-right'),
  'launch-split-down': () => openLaunch('split-down'),
  'close-pane': () => void closePane(),
  'background-pane': () => backgroundPane(workspaces.selected()?.focused),
  'close-workspace': () => void closeWorkspace(),
  'rename-workspace': () => {
    const w = selectedWorkspace()
    if (w) openMenu(w.key)
  },
  'toggle-keep-workspace': () => {
    const w = selectedWorkspace()
    if (w) toggleKeep(w.key)
  },
  'toggle-favorite-cell': () => {
    const key = workspaces.selectedKey.value
    if (key !== null) toggleFavorite(key)
  },
  'next-cell': () => stepCell(1),
  'previous-cell': () => stepCell(-1),
  'next-pane': () => stepPane(1),
  'previous-pane': () => stepPane(-1),
  'focus-pane-left': () => moveFocus('left'),
  'focus-pane-right': () => moveFocus('right'),
  'focus-pane-up': () => moveFocus('up'),
  'focus-pane-down': () => moveFocus('down'),
  'resize-pane-left': () => resizeSelected('left', true),
  'resize-pane-right': () => resizeSelected('right', true),
  'resize-pane-up': () => resizeSelected('up', true),
  'resize-pane-down': () => resizeSelected('down', true),
  'equalize-panes': equalizeSelected,
  launcher: () => openOverlay(OPENS.launcher),
  'command-palette': () => openOverlay(OPENS['command-palette']),
  'go-to-pane': () => openOverlay(OPENS['go-to-pane']),
  'toggle-sidebar': () => {
    sidebarOpen.value = !sidebarOpen.value
    // 사이드바를 접거나 펴면 메뉴가 ⋮ 버튼에서 떨어진다. 터미널에 포커스를 주면 메뉴가 포커스를 잃어 고치던 이름을 정하고
    // 닫힌다.
    if (menuFor.value !== null) void focusSelected()
  },
  'toggle-canvas': canvas.window.toggle,
  'toggle-cell-canvas': () => canvas.active.value?.toggle(),
  'move-cell-canvas-left': () => moveCanvas('left'),
  'move-cell-canvas-right': () => moveCanvas('right'),
  'toggle-view-mode': () => {
    viewMode.value = viewMode.value === 'single' ? 'columns' : 'single'
  },
  'increase-font-size': () => stepFont(1),
  'decrease-font-size': () => stepFont(-1),
  'reset-font-size': resetFont,
  'widen-cell': () => stepWidth(1),
  'narrow-cell': () => stepWidth(-1),
  'reset-cell-width': resetWidth,
  'clear-scrollback': () => focusedTerminal()?.clearScrollback(),
  restart: window.maru.restart
}

// `runCommand` 는 overlay 를 여는 명령(`OPENS`)과 chord 의 명령 목록을 부르는 명령을 실행할 때 떠 있는 overlay 를
// 닫지 않는다. 같은 overlay 를 다시 열면 입력을 그대로 두고 포커스만 되찾고, 다른 overlay 를 열면 `overlay` 가 바뀌며
// 떠 있던 overlay 가 닫히기 때문이다.
// 이 앱에서 쓸 수 없거나(`available`) 지금 보기에서 꺼진(`enabledIn`) 명령은 실행하지 않는다. 보기를 바꾼 뒤 main 이 메뉴를
// 다시 걸기 전까지는 메뉴가 옛 보기대로 켜져 있기 때문이다.
function runCommand(id: CommandId): void {
  const command = commands.find((c) => c.id === id)!
  if (!available(command, window.maru) || !enabledIn(command, viewMode.value)) return
  if (!(id in OPENS) && !(id in chords)) closeOverlay()
  handlers[id]()
}
window.maru.onCommand(runCommand)

function isTextInput(t: EventTarget | null): boolean {
  if (t instanceof HTMLTextAreaElement) return !t.classList.contains('xterm-helper-textarea')
  return t instanceof HTMLInputElement || (t instanceof HTMLElement && t.isContentEditable)
}
const chord = createChordKeys()
window.addEventListener('blur', chord.blur)
// 메뉴의 ⌘T 가 두 번째 키를 같이 받지 않게 창의 keydown 에서 먼저 받아 막는다. 기다리는 동안 누른 다른 키는 터미널에
// 가지 않게 capture 단계에서 멈춘다.
window.addEventListener(
  'keydown',
  (e) => {
    const canStart = overlay.value === null && !isTextInput(e.target)
    const step = chord.down(e, performance.now(), canStart)
    if (!step.consume) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (step.run) runCommand(step.run)
  },
  { capture: true }
)
window.addEventListener(
  'keyup',
  (e) => {
    if (!chord.up(e.code)) return
    e.preventDefault()
    e.stopImmediatePropagation()
  },
  { capture: true }
)

const RESIZE_KEYS = (['left', 'right', 'up', 'down'] as const).map((dir) => ({
  dir,
  keys: commandKeys(`resize-pane-${dir}`)!
}))
// ⌃⌘방향키는 메뉴보다 먼저 받아 미리보기만 옮기고, ⌃ 나 ⌘ 를 놓을 때 한 번에 반영한다. 메뉴로 받으면 누르고 있는 동안
// 반복 입력마다 pty 크기가 바뀐다.
window.addEventListener(
  'keydown',
  (e) => {
    const dir = RESIZE_KEYS.find((k) => matchesKeys(e, k.keys))?.dir
    if (!dir || overlay.value !== null || isTextInput(e.target)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    resizeSelected(dir, false)
  },
  { capture: true }
)
window.addEventListener('keyup', (e) => {
  if ((e.key === 'Control' || e.key === 'Meta') && preview.value?.by === 'key') commitPreview()
})
window.addEventListener('blur', () => {
  if (preview.value?.by === 'key') commitPreview()
})

// ⇧⌘방향키는 macOS 의 텍스트 선택 키이므로, 입력창에 포커스가 있으면 `secondaryCommand` 의 키는 입력창에 맡긴다. 메뉴에 건 키는 입력창에서도 돈다.
window.addEventListener('keydown', (e) => {
  const id = secondaryCommand(e)
  if (id === undefined || isTextInput(e.target)) return
  e.preventDefault()
  runCommand(id)
})

function openFolded(): string[] {
  return workspaces.list.value.filter((w) => folded.has(w.key)).map((w) => w.id)
}

function screen(): ScreenState {
  return {
    ...workspaces.snapshot(),
    sidebar: { open: sidebarOpen.value, width: sidebarWidth.value, folded: openFolded() },
    viewMode: viewMode.value,
    ...(canvasWidth.value === undefined ? {} : { canvas: { width: canvasWidth.value } })
  }
}

void window.maru.restoreScreen().then((r) => {
  if (r?.layout?.workspaces.length) {
    workspaces.restore(r.layout, r.ptys)
    for (const w of workspaces.list.value) if (prefs.folded?.includes(w.id)) folded.add(w.key)
  }
  // cell 이 없는 workspace 만 되살렸으면 고를 cell 이 없으므로, 레이아웃이 없을 때처럼 터미널 하나를 연다.
  if (!workspaces.cells().length) workspaces.open()
  for (const notice of r?.notice ?? []) toasts.put(`restore-${notice}`, restoreToast(notice))
  // 되살린 cell 은 아직 그려지기 전이라 잰 것이 없다. cell 을 다 잰 뒤 `flush: 'post'` 인 스크롤 watch 가 먼저
  // 돌도록, `settled` 는 그다음 프레임에 켠다.
  const unwatch = watch(
    () => workspaces.cells().every((c) => gridSizes.has(c.key)),
    (all) => {
      if (!all) return
      unwatch()
      requestAnimationFrame(() => (settled = true))
    }
  )
  watch(screen, window.maru.saveScreen, { immediate: true })
  // 되살린 터미널이 `pty:open` 을 보낸 다음 tick 에 부른다(`docs/contracts/cell-and-window-requests.md` 의 "`pane:ready` 는 되살린 터미널이 `pty:open` 을 보낸 뒤에 간다").
  void nextTick(window.maru.paneReady)
})
</script>

<template>
  <div
    class="app"
    :class="{ 'header-bottom': headerBottom, light }"
    @transitionend="panelTransition"
    @transitioncancel="panelTransition"
  >
    <div
      ref="side"
      class="side"
      :class="{ resizing: resizing === 'side' }"
      :style="{ width: `${sidebarOpen ? sidebarWidth : RAIL_WIDTH}px` }"
    >
      <WorkspaceSidebar
        :collapsed="!sidebarOpen"
        :workspaces="workspaces.list.value"
        :selected-key="workspaces.selectedKey.value"
        :shown="ptyStates.shown"
        :command="ptyStates.command"
        :notification="ptyStates.notification"
        :tasks="ptyStates.tasks"
        :urgent="urgent"
        :unread="unread"
        :folded="folded"
        :jobs="jobs"
        :now="now"
        :home="home"
        :shell="shell"
        :menu-for="menuFor"
        @focus="selectPane"
        @fold="toggleFold"
        @kill-job="killJob"
        @move-cell="moveCell"
        @move-workspace="moveWorkspace"
        @open-menu="openMenu"
        @close-menu="closeMenu"
        @toggle-keep="toggleKeep"
        @toggle-favorite="toggleFavorite"
        @open-dir="openDir"
        @remove-favorite="workspaces.removeFavorite"
        @close-workspace="(key: number) => void closeWorkspace(key)"
      />
    </div>
    <div v-if="sidebarOpen" class="resizer" @mousedown.prevent @pointerdown="resizeSidebar" />
    <div class="main">
      <div class="main-top window-drag" />
      <div
        ref="terminalsArea"
        v-overlay-scroll.children="viewMode === 'columns' ? 'x' : null"
        class="terminals"
        :class="viewMode"
        @wheel.capture="keepHorizontalScroll"
      >
        <div
          v-for="{
            c,
            selected,
            empty,
            width,
            canvas: cv,
            font,
            vars,
            panes,
            handles,
            edge
          } in views"
          :key="c.key"
          :ref="(el) => observePanes(c.key, el)"
          class="panes"
          :data-cell="c.id"
          :class="{ selected, empty }"
          :style="vars"
        >
          <div class="cell-band" @mousedown.prevent="selectCell(c.key)" />
          <div class="cell-body" :class="`canvas-${cv.side}`">
            <div :ref="(el) => observeGrid(c.key, el)" class="grid" :style="{ width }">
              <div
                v-for="{ p, active, style, size, at, badge } in panes"
                :key="p.key"
                class="pane"
                :class="{
                  background: p.background,
                  focused: active,
                  'at-left': at.left,
                  'at-top': at.top,
                  'at-right': at.right,
                  'at-bottom': at.bottom
                }"
                :data-pty="p.ptyId"
                :style="style"
                @focusin="focusPane(c.key, p.key)"
              >
                <PaneHeader
                  :status="ptyStates.shown(p.ptyId)"
                  :command="ptyStates.command(p.ptyId)"
                  :notification="ptyStates.notification(p.ptyId)"
                  :pane="p"
                  :focused="active"
                  :now="ptyStates.command(p.ptyId)?.running ? now : 0"
                  :shell="shell"
                  :size="size && sizeText(size)"
                  @mousedown.prevent="terminals.get(p.key)?.focus()"
                />
                <div class="body" @mousedown="(e) => focusFromBody(e, p.key)">
                  <TerminalView
                    :key="p.ptyId"
                    :ref="(t) => setTerminal(p.key, t)"
                    :pty-id="p.ptyId"
                    :cell-id="c.id"
                    :start-dir="p.startDir"
                    :command="p.command"
                    :attach="p.attach"
                    :keep="p.keep"
                    :retryable="!paneRequests.has(p.key)"
                    :active="active"
                    :shown="!p.background && (selected || viewMode === 'columns')"
                    :font="font"
                    :theme="terminalTheme"
                    :focus-on-drop="config.focusOnDrop.value"
                    :cols="size?.cols"
                    :rows="size?.rows"
                    @exit="removePane(p.key)"
                    @gone="workspaces.respawned(p.key)"
                    @failed="(message) => paneFailed(p.key, message)"
                    @retry="reopenPane(p.key)"
                    @spawned="(dir) => onSpawned(p.key, p.ptyId, dir)"
                    @link-failed="linkFailed"
                    @cell="(cell) => setCell(fontOf(c), cell)"
                  />
                </div>
                <div v-if="badge" class="size-badge">{{ badge }}</div>
              </div>
              <div
                v-for="d in handles"
                :key="handleKey(d)"
                class="split-handle"
                :class="d.split"
                :style="handleStyle(d)"
                @mousedown.prevent
                @pointerdown="(e) => dragDivider(e, c, d)"
                @dblclick="equalizeAt(c, d)"
              />
            </div>
            <CanvasPanel
              v-if="viewMode === 'columns'"
              :canvas="cv.panel"
              :width="cv.width"
              :side="cv.side"
              :grip="cv.side === 'left'"
              :resizing="resizing === c.key"
              @grip="(e) => resizeCanvas(e, c)"
              @reset-width="resetCanvasWidth(c)"
              @move="(to) => moveCanvas(to, c)"
              @select="selectCell(c.key, false)"
            />
          </div>
          <div
            v-if="edge"
            class="cell-edge"
            :class="{ inner: cv.atCell }"
            :style="cv.atCell ? { left: width } : undefined"
            @mousedown.prevent
            @pointerdown="(e) => dragDivider(e, c, edge)"
            @dblclick="equalizeAt(c, edge)"
          />
          <div
            v-if="edge && cv.atCell"
            class="cell-canvas-edge"
            @mousedown.prevent
            @pointerdown="(e) => resizeCanvas(e, c)"
            @dblclick="resetCanvasWidth(c)"
            @click="selectCell(c.key, false)"
          />
        </div>
        <div v-if="scrollHold" class="scroll-hold" :style="{ left: `${scrollHold - 1}px` }" />
      </div>
    </div>
    <div
      v-if="viewMode === 'single' && canvas.window.open.value"
      class="resizer canvas-edge"
      @mousedown.prevent
      @pointerdown="resizeWindowCanvas"
    />
    <CanvasPanel
      v-if="viewMode === 'single'"
      ref="canvasPanel"
      :canvas="canvas.window"
      :width="canvasWidth"
      :resizing="resizing === 'canvas'"
    />
    <PanelBar :panels="barPanels" @run="runCommand" />
    <ToastStack
      :toasts="toasts.list.value"
      :width="toastWidth"
      @close="toasts.close"
      @act="actToast"
    />
    <CommandPalette
      v-if="overlay === 'palette'"
      ref="palette"
      :position="config.layout.value.palette"
      :view-mode="viewMode"
      @run="runCommand"
      @close="closeOverlay('palette')"
    />
    <LauncherPalette
      v-else-if="overlay === 'launcher'"
      ref="launcher"
      :position="config.layout.value.palette"
      :commands="config.launcher.value.commands"
      :home="home"
      @launch="launch"
      @close="closeOverlay('launcher')"
    />
    <PaneSwitcher
      v-else-if="overlay === 'switcher'"
      ref="switcher"
      :position="config.layout.value.palette"
      :rows="switcherList"
      @pane="switchTo"
      @dir="switchToDir"
      @close="closeOverlay('switcher')"
    />
    <LauncherPalette
      v-else-if="overlay === 'launch'"
      :key="launchAt.inWorkspace === undefined ? launchAt.where : 'in-workspace'"
      :position="config.layout.value.palette"
      :commands="config.launcher.value.commands"
      :home="home"
      :at="launchAt"
      :own="ownLaunch"
      @launch="(l) => launch(l, launchAt)"
      @remove="(c: string) => workspaces.removeCommand(launchAt.own!, c)"
      @close="closeOverlay('launch')"
    />
  </div>
</template>

<style scoped>
.app {
  --panel-duration: 180ms;
  --panel-easing: cubic-bezier(0.2, 0.8, 0.2, 1);
  --main-gap-y: var(--space-4);
  --main-gap-x: var(--space-4);
  --resizer-width: 6px;
  /* `.resizer` 가 여백 안에 들어가는 폭이다. 여백이 `.resizer` 보다 좁으면 나머지 폭은 패널 쪽에 겹친다. */
  --resizer-in-gap: min(var(--main-gap-x), var(--resizer-width));
  position: relative;
  display: flex;
  height: 100%;
  background: var(--side);
}

/* 창 폭의 반이라는 상한은 width 와 따로 두어, 창 크기를 바꿀 때는 transition 없이 바로 따라간다. */
.side {
  flex: none;
  display: flex;
  max-width: 50vw;
  overflow: hidden;
  background: var(--side);
  transition: width var(--panel-duration) var(--panel-easing);
}

.side.resizing {
  transition: none;
}

/* `.resizer` 는 터미널 영역 옆 여백과 패널 쪽에만 겹친다. 카드에 걸치면 맨 끝 터미널의 스크롤바를 가린다. */
.resizer {
  -webkit-app-region: no-drag;
  flex: none;
  /* Canvas 쪽 경계는 DOM 에서 뒤에 오는 Canvas 보다 위에 그려야 포인터 이벤트를 받는다. */
  z-index: 2;
  width: var(--resizer-width);
  margin: 0 calc(-1 * var(--resizer-in-gap)) 0 calc(var(--resizer-in-gap) - var(--resizer-width));
  cursor: col-resize;
}

.resizer.canvas-edge {
  margin: 0 calc(var(--resizer-in-gap) - var(--resizer-width)) 0 calc(-1 * var(--resizer-in-gap));
}

/* 사이드바·Canvas·panel bar 맨 위 줄의 아래 선을 여백에도 그어, 세 패널이 터미널 영역 밑으로 이어져 보이게 한다. */
.main {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  padding: var(--main-gap-y) var(--main-gap-x);
  background: linear-gradient(var(--line), var(--line)) 0 var(--titlebar-height) / 100% 1px
    no-repeat;
}

/* 터미널 영역 위 여백을 창 드래그 영역으로 둔다. 양옆 여백은 `.resizer` 자리라 뺀다. */
.main-top {
  position: absolute;
  top: 0;
  left: var(--main-gap-x);
  right: var(--main-gap-x);
  height: var(--main-gap-y);
}

.terminals {
  position: relative;
  flex: 1;
  min-width: 0;
  z-index: 1;
  --terminals-radius: var(--radius-3);
  border-radius: var(--terminals-radius);
  box-shadow:
    0 0 0 1px color-mix(in srgb, var(--line), var(--fg) 12%),
    inset 0 1px 0 color-mix(in srgb, var(--fg) 6%, transparent),
    0 8px 32px rgb(0 0 0 / 0.5);
  --terminals-ground: color-mix(in srgb, var(--side), var(--ground));
  background: var(--terminals-ground);
}

.light .terminals {
  box-shadow:
    0 0 0 1px var(--line),
    0 4px 20px rgb(0 0 0 / 0.12);
}

/* 사이드바가 펴지는 동안 pane 은 이전 폭으로 남아, 자르지 않으면 Canvas 를 덮는다. single 의 cell 은 띠 반대쪽 끝의
   여백 말고는 이 영역을 채우므로, cell 의 모서리는 영역과 같은 반지름이다. */
.single {
  --cell-radius: var(--terminals-radius);
  overflow: clip;
}

/* single 의 cell 이 터미널 영역 높이를 다 채우면, 띠 반대쪽 끝 pane 의 focus 테두리가 영역 끝에 붙는다. 그 끝에만 여백을 둔다. */
.single .panes {
  bottom: var(--space-2);
}

.header-bottom .single .panes {
  top: var(--space-2);
  bottom: 0;
}

/* 보이지 않는 터미널도 자리를 차지해야 창 크기를 따라가고, 보일 때 다시 맞추지 않아도 된다. */
/* 바탕을 띠 색으로 둔다. 둥글게 자른 pane 영역(`.grid`)의 띠 쪽 모서리 바깥이 띠와 같은 색으로 보여야 하기 때문이다. */
.panes {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  visibility: hidden;
  border-radius: var(--cell-radius);
  background: var(--cell-band);
}

.panes.selected {
  visibility: visible;
}

.cell-band {
  flex: none;
  height: 4px;
}

.header-bottom .cell-band {
  order: 1;
}

.cell-body {
  display: flex;
  flex: 1;
  min-height: 0;
  border-radius: var(--cell-radius);
  overflow: clip;
}

.cell-body.canvas-left > .canvas {
  order: -1;
}

/* 모서리는 `.cell-body` 가 둥글게 자른다. 여기서도 둥글리면 Canvas 와 맞닿은 모서리가 파인다. */
.grid {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: clip;
}

.columns {
  --cell-radius: var(--radius-2);
  display: flex;
  /* cell 사이는 행을 이어 쓸 필요가 없어 틈을 두고 카드로 나눈다. */
  gap: var(--space-4);
  padding: var(--space-4);
  /* 포커스를 따라 scrollIntoView 할 때도 카드를 영역 끝에 붙이지 않고 같은 여백을 남긴다. */
  scroll-padding: var(--space-4);
  /* 시스템 스크롤바가 overlay 인지는 `attachOverlayScroll` 이 처음 씌울 때 한 번만 잰다. 그 뒤 시스템 설정을 고전
     스크롤바로 바꾸면 native 스크롤바가 자리를 차지한다. 그때도 넘치기 시작하거나 그칠 때 터미널의 줄 수가 바뀌지 않게
     스크롤바 자리를 늘 잡아 둔다. */
  overflow-x: scroll;
}

/* columns 의 가로 스크롤바는 숨은 동안 클릭을 받지 않는다. 숨은 막대가 cell 의 아래 끝을 덮어, 헤더가 위면 터미널
   마지막 줄의 클릭을, 헤더가 아래면 cell 띠의 클릭을 가져가기 때문이다. 그래서 이 막대는 다른 영역과 달리 숨은 자리에
   마우스를 올려도 나타나지 않는다. 스크롤해 나타난 동안과 그 위에 마우스를 올린 동안(`os-scrollbar-interaction`)에만
   클릭을 받는다. 라이브러리가 트랙과 손잡이에 `pointer-events: auto` 를 따로 걸므로, 자식에도 `none` 을 건다. */
.columns > :deep(.os-scrollbar-auto-hide-hidden:not(.os-scrollbar-interaction)),
.columns > :deep(.os-scrollbar-auto-hide-hidden:not(.os-scrollbar-interaction) *) {
  pointer-events: none;
}

.columns .panes {
  position: relative;
  flex: none;
  visibility: visible;
}

.columns .grid {
  flex: none;
}

/* cell 의 테두리다. 띠는 테두리 밖에 두고, pane 영역과 Canvas(`.cell-body`)를 그 바깥 1px 로 감싼다. 안쪽에 그리면
   그 위에 놓인 pane 이 덮어 보이지 않기 때문이다. 띠 쪽 테두리는 띠 1px 위에 겹친다. 고르지 않은 cell 도 옅게 그린다.
   그리지 않으면 Canvas 의 경계선만 보여 cell 의 범위가 어긋나 보이기 때문이다. 고른 cell 은 진하게 그린다.
   single 은 고른 cell 하나만 보이므로 그리지 않는다. */
.columns .cell-body {
  box-shadow: 0 0 0 1px var(--line);
}

.columns .panes.selected .cell-body {
  box-shadow: 0 0 0 1px var(--cell-edge);
}

/* 보이는 pane 이 없는 cell 과 background pane 은 화면에서 빠지되, 터미널은 pty 에 붙은 채 마운트해 둔다. */
.columns .panes.empty {
  position: absolute;
}

.panes.empty,
.pane.background {
  visibility: hidden;
  pointer-events: none;
}

.pane {
  position: absolute;
  /* 다른 클라이언트가 primary 면 터미널은 그 클라이언트의 열·행 수를 따르므로, pane 보다 넓으면 옆 pane 과 패널을 덮는다.
     hidden 이면 pane 이 스크롤 영역이 되어, pane 보다 큰 터미널을 scrollIntoView 할 때 헤더가 밀려 올라간다. */
  overflow: clip;
  background: var(--ground);
}

/* 좌우 pane 의 경계선. 자리를 차지하지 않게 겹친다 — `docs/contracts/terminal-grid-and-replay.md` 의 "열 수 셈이 빼는 폭과 CSS 가 그리는 폭은 같다". */
.pane:not(.at-left)::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 3;
  width: 1px;
  background: var(--pane-line);
}

/* pane 경계를 끄는 손잡이. 보이는 선은 1px 경계선 그대로 두고, 잡는 영역만 선 양쪽으로 넓힌다. */
.split-handle {
  position: absolute;
  z-index: 5;
}

.split-handle.right {
  width: var(--split-grab);
  transform: translateX(-50%);
  cursor: col-resize;
}

.split-handle.down {
  height: var(--split-grab);
  transform: translateY(-50%);
  cursor: row-resize;
}

/* columns 의 cell 오른쪽 끝. `.grid` 가 자르지 않게 `.panes` 에 둔다. */
.cell-edge,
.cell-canvas-edge {
  position: absolute;
  top: 0;
  bottom: 0;
  right: 0;
  z-index: 5;
  width: var(--split-grab);
  transform: translateX(50%);
  cursor: col-resize;
}

.cell-edge.inner {
  right: auto;
  transform: translateX(-50%);
}

.scroll-hold {
  position: absolute;
  top: 0;
  width: 1px;
  height: 1px;
  pointer-events: none;
}

.size-badge {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 5;
  transform: translate(-50%, -50%);
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-2);
  background: var(--raised);
  color: var(--fg);
  box-shadow: 0 2px 8px rgb(0 0 0 / 30%);
  font: var(--text-3) var(--font-ui);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

/* 위아래 pane 의 경계선. 헤더의 터미널 반대쪽 가장자리에 자리를 차지하지 않게 겹친다 — `docs/contracts/terminal-grid-and-replay.md` 의 "pane 헤더는 터미널 한 행이다". */
.pane-header {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 2;
  box-shadow:
    inset 0 1px 0 var(--pane-line),
    inset 0 -1px 0 var(--header-edge, transparent);
}

/* 터미널은 받은 열·행 수만큼만 그리므로, 본문 오른쪽과 아래에 한 글자 칸 미만의 빈 자리가 남을 수 있다. */
.body {
  position: absolute;
  top: var(--row);
  bottom: 0;
  left: 0;
  right: 0;
}

.header-bottom .pane-header {
  top: auto;
  bottom: 0;
  box-shadow:
    inset 0 -1px 0 var(--pane-line),
    inset 0 1px 0 var(--header-edge, transparent);
}

.header-bottom .body {
  top: 0;
  bottom: var(--row);
}

.pane:not(.focused) > .body::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 1;
  background: var(--dim);
  pointer-events: none;
}

.pane:not(.focused):hover > .body::after {
  background: var(--dim-hover);
}

/* 입력을 받는 pane 의 테두리다. 경계선처럼 자리를 차지하지 않게 헤더와 터미널 가장자리 위에 겹친다. cell 의 모서리에
   닿는 모서리만 cell 과 같은 반지름으로 둥글게 해, 그 모서리에서 테두리가 잘리지 않는다. 다른 모서리는 옆 pane 과
   맞닿으므로 각지게 둔다. 마우스를 올린 pane 에는 이 테두리와 헤더 선을 붙이지 않는다. 입력이 가는 pane 을 테두리로
   계속 구분하기 위해서다. */
.pane.focused::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 4;
  box-shadow: inset 0 0 0 1px var(--accent);
  pointer-events: none;
}

.pane.at-top.at-left::after {
  border-top-left-radius: var(--cell-radius);
}

.pane.at-top.at-right::after {
  border-top-right-radius: var(--cell-radius);
}

.pane.at-bottom.at-left::after {
  border-bottom-left-radius: var(--cell-radius);
}

.pane.at-bottom.at-right::after {
  border-bottom-right-radius: var(--cell-radius);
}

.pane.focused > .pane-header {
  --header-edge: var(--accent);
}
</style>
