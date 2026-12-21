import { readonly, ref } from 'vue'
import { sameGitHead, type GitHead } from '../../../shared/git'
import { samePath } from '../../../shared/launcher'
import { autoWorkspaceName, focusedPane, gitRootOf, savedKeptName } from '../../../shared/names'
import type { PaneTarget } from '../../../shared/pane'
import type { ProgramStatusState } from '../../../shared/program-status'
import type { PtyState } from '../../../shared/pty-state'
import {
  layoutKeys,
  compact,
  type CanvasPrefs,
  type LayoutPane,
  type SavedLayout,
  type ScreenCell,
  type ScreenState,
  type ScreenWorkspace
} from '../../../shared/screen'
import { newPtyId, randomId } from '../../../shared/pty'
import { paneCwd, paneTitle } from './display'
import {
  appendLeaves,
  clearCols,
  neighbor,
  panes,
  removePane,
  sameShape,
  splitPane,
  splitRoot,
  splitsWhole,
  atRightEnd,
  type FocusDirection,
  type Layout,
  type SplitDirection,
  type Widths,
  withoutLeaves
} from './layout'

/**
 * `startDir` 는 셸이 뜬(또는 뜰) 디렉토리로, pty 상태가 cwd 를 주지 않을 때 `paneCwd` 가 화면 cwd 로 쓴다. 만들 때 요청한 디렉토리에서
 * 시작해, host 가 실제로 띄운 디렉토리(`setSpawnedDir`)나 되살린 cwd(`restore`)로 바뀐다. 셸을 띄울 때(`TerminalView`)와
 * `paneCwd` 만 읽고, 디렉토리가 필요한 나머지는 `cwd` 를 읽는다. `command` 는 셸이 실행하고 끝날 명령이다. `keep` 은
 * 런처로 띄운 pane 에 붙는다. 그 pane 은 명령이 실패해도 닫히지 않고 남는다(`ScreenPane`). `cwd`·`title` 은 화면에 보일
 * 값으로 `paneCwd`·`paneTitle` 이 고르고, `restoredTitle` 은 그 재료다. `cwd` 는 만들 때부터 채워 `startDir` 가 있으면 비지
 * 않는다. `attach` 는 재시작으로 되살린 pane 이 떠 있는 pty 에 붙어야 할 때 true 다. `gitRoot` 는 `git` 을 읽은 cwd 에서
 * 구한 작업 트리 최상위 경로이고, 구하지 못했으면 없다. `background` 인 pane 은 cell 의 `layout` 에 없고, 터미널은 화면 밖에
 * 붙은 채 pty 를 이어 간다.
 */
export type Pane = {
  key: number
  id: string
  ptyId: string
  startDir?: string
  command?: readonly string[]
  keep?: true
  cwd?: string
  title?: string
  git?: GitHead
  gitRoot?: string
  attach?: boolean
  restoredTitle?: string
  background?: true
}

/**
 * snapshot 에 싣지 않는 pane 필드. `attach` 는 `restore` 가 정하고, `gitRoot` 는 `git` 을 다시 읽으면 생긴다. 나머지는
 * 화면에 보이는 `cwd`·`title` 의 재료다. `startDir` 는 저장하지 않고 `restore` 가 저장된 `cwd` 로 채운다. `cwd` 는
 * `startDir` 가 있으면 비지 않으므로, `cwd` 만 저장해도 잃는 디렉토리가 없다.
 */
const UNSAVED = new Set(['attach', 'gitRoot', 'restoredTitle', 'startDir'])

function within(cwd: string, root: string | undefined): boolean {
  return root !== undefined && (cwd === root || cwd.startsWith(`${root}/`))
}

export type WorkspacesScreen = Pick<ScreenState, 'workspaces' | 'selected'>

/**
 * `panes` 는 연 순서다. 배치 순서로 그리면 나눌 때마다 터미널의 DOM 이 옮겨진다. `fontSize` 는 ⌘+ / ⌘- 로 바꾼
 * 터미널 글꼴 크기다. 없으면 설정 파일의 `font-size` 를 따른다. 보이는 pane 이 없으면(모두 background) `layout` 은 null
 * 이고 `focused` 는 마지막으로 포커스한 pane 이다. 그런 cell 은 선택하지 않는다.
 */
export type Cell = Omit<ScreenCell, 'panes' | 'layout'> & { panes: Pane[]; layout: Layout | null }

const backgroundKeys = (c: { panes: readonly { key: number; background?: true }[] }): Set<number> =>
  new Set(c.panes.filter((p) => p.background).map((p) => p.key))

function homeKept(c: Cell): Layout | undefined {
  if (!c.home) return undefined
  const shown = withoutLeaves(c.home, backgroundKeys(c))
  const same = shown && c.layout ? sameShape(shown, c.layout) : shown === c.layout
  return same ? c.home : undefined
}

/**
 * 마지막 cell 이 닫히면 workspace 도 닫힌다. keep 을 켠 workspace 만 `cells` 가 빈 채로 남는다.
 */
export type Workspace = Omit<ScreenWorkspace, 'cells'> & { cells: Cell[] }

export const findFavorite = (
  w: { favorites?: readonly string[] },
  dir: string | undefined
): string | undefined =>
  dir === undefined ? undefined : w.favorites?.find((f) => samePath(f, dir))

export { focusedPane }

/**
 * workspace 의 디렉토리다. keep 을 껐으면 첫 pane 이 지금 있는 디렉토리이고, 저장된 `dir` 은 그대로 쓰지 않는다. `dir` 은 첫
 * pane 의 cwd 가 바뀔 때만 따라가므로, cell 순서를 바꿔 첫 pane 이 바뀐 뒤에는 옛 값일 수 있기 때문이다.
 */
export function workspaceDir(
  w: Pick<Workspace, 'kept' | 'dir'> & {
    cells: readonly { panes: readonly Pick<Pane, 'cwd' | 'startDir'>[] }[]
  }
): string | undefined {
  if (w.kept) return w.dir
  const first = w.cells[0]?.panes[0]
  return first?.cwd ?? first?.startDir ?? w.dir
}

/** `stepPane` 은 보이는 pane 을 `panes(layout)` 순서로 직접 돌므로, 보이는 pane 의 순서를 여기서 바꾸면 `stepPane` 도 같이 바꾼다. */
export function orderedPanes<P extends { key: number; background?: true }>(c: {
  layout: Layout | null
  home?: Layout
  panes: readonly P[]
}): P[] {
  const shown = c.layout ? panes(c.layout).map((key) => c.panes.find((p) => p.key === key)!) : []
  const home = c.home ? panes(c.home) : []
  const at = (p: P): number => {
    const i = home.indexOf(p.key)
    return i < 0 ? Infinity : i
  }
  const background = c.panes.filter((p) => p.background)
  return [...shown, ...background.sort((p, q) => at(p) - at(q))]
}

export type PlaceError = 'no_caller' | 'no_cell' | 'other_workspace'

/** keep 을 끈 workspace 와, 닫았으면 그 자리 `at`, 지웠으면 그 즐겨찾기와 명령이다. */
export type Unkept = {
  workspace: Workspace
  at?: number
  favorites?: string[]
  commands?: string[]
}

export type PaneCommand = Pick<Pane, 'command' | 'keep'>

export type PaneInit = Pick<Pane, 'startDir'> & PaneCommand

/** pty 상태 저장소(`pty/states.ts`)에서 store 가 읽는 것. */
export type PaneSource = {
  get(ptyId: string): PtyState | undefined
  /** 루트 OSC 7501 레코드의 상태 */
  rootState(ptyId: string): ProgramStatusState | undefined
}

export function createWorkspaces(
  readGit: (cwd: string) => Promise<GitHead | null> = async () => null,
  source: PaneSource = { get: () => undefined, rootState: () => undefined },
  {
    ptyId = newPtyId,
    cellId = () => randomId('c'),
    workspaceId = () => randomId('w'),
    // pane id 는 pty id 와 따로 짓는다. Keep layout only 로 다시 뜨면 pane 은 남고 pty id 는 바뀌기 때문이다.
    paneId = () => randomId('n'),
    home
  }: {
    ptyId?: () => string
    cellId?: () => string
    workspaceId?: () => string
    paneId?: () => string
    home?: string
  } = {}
) {
  const list = ref<Workspace[]>([])
  const selectedKey = ref<number | null>(null)
  let nextKey = 0
  let reads = 0
  const lastRead = new Map<number, number>()
  const seen = new Map<
    number,
    { reports?: number; program?: ProgramStatusState; fromState: boolean }
  >()

  const cells = (): Cell[] => list.value.flatMap((w) => w.cells)

  const cell = (key: number): Cell | undefined => cells().find((c) => c.key === key)

  const selected = (): Cell | undefined =>
    selectedKey.value === null ? undefined : cell(selectedKey.value)

  function owner(pane: number): Cell | undefined {
    return cells().find((c) => c.panes.some((p) => p.key === pane))
  }

  function workspaceOf(cell: number): Workspace | undefined {
    return list.value.find((w) => w.cells.some((c) => c.key === cell))
  }

  const workspaceByKey = (key: number): Workspace | undefined =>
    list.value.find((w) => w.key === key)

  function newPane(init: PaneInit): Pane {
    const p: Pane = { key: nextKey++, id: paneId(), ptyId: ptyId(), ...init }
    refresh(p)
    return p
  }

  function createCell(init: PaneInit, background = false): Cell {
    const pane = newPane(init)
    if (background) pane.background = true
    return {
      key: nextKey++,
      id: cellId(),
      panes: [pane],
      layout: background ? null : { pane: pane.key },
      focused: pane.key
    }
  }

  /**
   * keep 을 끈 workspace 의 `dir` 은 자동 이름처럼 첫 pane 이 있는 디렉토리를 따라간다. keep 을 켜면 굳는다. 셸이 디렉토리를
   * 알리기 전에 keep 을 켜 `dir` 이 없으면 처음 알린 디렉토리로 정한다.
   */
  function settleDir(w: Workspace, dir: string | undefined): void {
    if (dir === undefined || (w.kept && w.dir !== undefined)) return
    w.dir = dir
    if (w.kept) w.name ??= autoWorkspaceName(w, home)
  }

  const headOf = (p: Pane): Workspace | undefined =>
    list.value.find((w) => w.cells[0]?.panes[0] === p)

  function createWorkspace(cell: Cell): Workspace {
    return { key: nextKey++, id: workspaceId(), cells: [cell] }
  }

  function open(startDir?: string, extra: PaneCommand = {}): void {
    const c = createCell({ startDir, ...extra })
    const at = list.value.findIndex((w) => w.cells.some((x) => x.key === selectedKey.value))
    list.value.splice(at < 0 ? list.value.length : at + 1, 0, createWorkspace(c))
    selectedKey.value = c.key
  }

  function openCellFrom(
    from: string | undefined,
    init: PaneInit,
    place?: { cell: string; before: boolean },
    background = false
  ): number | PlaceError {
    const w = list.value.find((x) => x.cells.some((y) => y.id === from))
    if (!w) {
      if (place) return 'no_caller'
      const c = createCell(init, background)
      list.value.push(createWorkspace(c))
      return c.focused
    }
    const { cell, before } = place ?? { cell: from!, before: false }
    const at = w.cells.findIndex((x) => x.id === cell)
    if (at < 0) return cells().some((x) => x.id === cell) ? 'other_workspace' : 'no_cell'
    return insertCell(w, before ? at : at + 1, init, background).focused
  }

  function insertCell(w: Workspace, at: number, init: PaneInit, background = false): Cell {
    const c = createCell(init, background)
    w.cells.splice(at, 0, c)
    return c
  }

  function dropUnkept(w: Workspace): number {
    if (w.cells.length || w.kept) return -1
    const at = list.value.indexOf(w)
    list.value.splice(at, 1)
    return at
  }

  /**
   * keep 을 켜거나 끈다. workspace 는 자리를 옮기지 않는다. 즐겨찾기와 명령은 keep 을 켠 workspace 만 가지므로 끌 때 함께
   * 지우고, cell 이 없는 workspace 는 닫는다. 지운 것이 있거나 workspace 를 닫았으면 `reinstate` 로 되돌릴 수 있게 그것을
   * 돌려주고, 아니면 `undefined` 를 돌려준다.
   */
  function toggleKeep(key: number): Unkept | undefined {
    const w = workspaceByKey(key)
    if (!w) return undefined
    if (!w.kept) {
      // keep 은 cell 을 다 닫아도 workspace 를 남긴다. 자동 이름과 `dir` 은 첫 pane 을 따라가므로, cell 을 닫고 열 때마다
      // 바뀌지 않게 지금 값으로 굳힌다. 디렉토리를 모르면 자동 이름이 `Shell` 이므로, 이름은 `settleDir` 가 디렉토리를
      // 정할 때 굳힌다.
      w.dir = workspaceDir(w)
      if (w.dir !== undefined) w.name ??= autoWorkspaceName(w, home)
      w.kept = true
      return undefined
    }
    const { favorites, commands } = w
    delete w.kept
    delete w.favorites
    delete w.commands
    const at = dropUnkept(w)
    if (at < 0)
      return favorites || commands ? compact({ workspace: w, favorites, commands }) : undefined
    return compact({ workspace: w, at, favorites, commands })
  }

  function reinstate({ workspace: w, at, favorites, commands }: Unkept): void {
    const gone = !workspaceByKey(w.key)
    if (at !== undefined && !gone) return
    w.kept = true
    // 즐겨찾기만 지운 뒤에도 Undo 전에 마지막 cell 을 닫아 workspace 가 닫히거나, keep 을 다시 켜 즐겨찾기를 더할 수 있다.
    if (favorites) w.favorites = [...new Set([...favorites, ...(w.favorites ?? [])])]
    if (commands) w.commands = [...new Set([...commands, ...(w.commands ?? [])])]
    if (gone) list.value.splice(Math.min(at ?? list.value.length, list.value.length), 0, w)
  }

  /**
   * pane 의 cwd 를 workspace 의 즐겨찾기에 넣거나 뺀다. `pane` 이 없으면 cell 의 포커스된 pane 이다. keep 을 켜지 않은
   * workspace 이면 `'not-kept'`, 그 pane 의 cwd 를 몰라 넣지도 빼지도 못했으면 `'no-dir'` 다.
   */
  function toggleFavorite(cell: number, pane?: number): 'ok' | 'not-kept' | 'no-dir' {
    const w = workspaceOf(cell)
    const c = w?.cells.find((x) => x.key === cell)
    const p = c && (pane === undefined ? focusedPane(c) : c.panes.find((x) => x.key === pane))
    if (!w || !p) return 'ok'
    if (!w.kept) return 'not-kept'
    const cwd = p.cwd
    if (cwd === undefined) return 'no-dir'
    const had = findFavorite(w, cwd)
    if (had !== undefined) dropFavorite(w, had)
    else w.favorites = [...(w.favorites ?? []), cwd]
    return 'ok'
  }

  function dropFavorite(w: Workspace, dir: string): void {
    const rest = w.favorites?.filter((f) => !samePath(f, dir))
    if (rest?.length) w.favorites = rest
    else delete w.favorites
  }

  function removeFavorite(workspace: number, dir: string): void {
    const w = workspaceByKey(workspace)
    if (w) dropFavorite(w, dir)
  }

  /** keep 을 켠 workspace 의 명령 목록 끝에 더한다. 이미 있으면 그대로 둔다. */
  function addCommand(workspace: number, command: string): void {
    const w = workspaceByKey(workspace)
    if (!w?.kept || w.commands?.includes(command)) return
    w.commands = [...(w.commands ?? []), command]
  }

  function removeCommand(workspace: number, command: string): void {
    const w = workspaceByKey(workspace)
    if (!w) return
    const rest = w.commands?.filter((c) => c !== command)
    if (rest?.length) w.commands = rest
    else delete w.commands
  }

  function openIn(workspace: number, dir: string, extra: PaneCommand = {}): number | undefined {
    const w = workspaceByKey(workspace)
    if (!w) return undefined
    const c = insertCell(w, w.cells.length, { startDir: dir, ...extra })
    selectedKey.value = c.key
    return c.key
  }

  function discard(key: number): void {
    const w = workspaceByKey(key)
    if (w && !w.cells.length) list.value.splice(list.value.indexOf(w), 1)
  }

  /** `from` 은 새 cell 을 바로 뒤에 둘 cell 이다. 없으면 선택한 cell 이다. */
  function openCell(startDir?: string, extra: PaneCommand = {}, from = selected()?.key): void {
    const w = from === undefined ? undefined : workspaceOf(from)
    if (!w) return open(startDir, extra)
    const at = w.cells.findIndex((c) => c.key === from) + 1
    selectedKey.value = insertCell(w, at, { startDir, ...extra }).key
  }

  function step(by: 1 | -1): number | undefined {
    const all = cells()
    const n = all.length
    const i = all.findIndex((c) => c.key === selectedKey.value)
    for (let k = 1; k <= n; k++) {
      const c = all[(((i + by * k) % n) + n) % n]
      if (c.layout) return c.key
    }
    return undefined
  }

  function visibleNear(rest: readonly Cell[], i: number): number | null {
    const after = rest.slice(i).find((c) => c.layout)
    return (after ?? rest.slice(0, i).findLast((c) => c.layout))?.key ?? null
  }

  function leaveEmpty(c: Cell): void {
    if (selectedKey.value !== c.key) return
    const all = cells()
    const i = all.indexOf(c)
    selectedKey.value = visibleNear(
      all.filter((x) => x !== c),
      i
    )
  }

  function stepPane(by: 1 | -1): number | undefined {
    const c = selected()
    if (c?.layout) {
      const order = panes(c.layout)
      const to = order[order.indexOf(c.focused) + by]
      if (to !== undefined) {
        c.focused = to
        return c.key
      }
    }
    const key = step(by)
    if (key === undefined) return undefined
    const next = cell(key)!
    next.focused = panes(next.layout!).at(by === 1 ? 0 : -1)!
    return key
  }

  function close(key: number): void {
    const w = workspaceOf(key)
    if (!w) return
    const i = cells().findIndex((c) => c.key === key)
    detach(
      w,
      w.cells.findIndex((c) => c.key === key)
    )
    if (selectedKey.value !== key) return
    selectedKey.value = visibleNear(cells(), i)
  }

  /**
   * cell 을 `to.workspace` 의 `to.index` 번째 cell 앞(옮기기 전 목록의 자리)으로 옮긴다. `'new'` 면 그 cell 하나로 된
   * workspace 를 목록 끝에 둔다. keep 을 끄고 cell 이 하나뿐인 workspace 면 새로 만들지 않고 그 workspace 를
   * id 그대로 끝으로 옮긴다. 선택·포커스는 바꾸지 않는다. 마지막 cell 이 빠진 workspace 는 keep 을 껐으면 닫는다.
   */
  function moveCell(key: number, to: { workspace: number; index: number } | 'new'): void {
    const from = workspaceOf(key)
    if (!from) return
    const at = from.cells.findIndex((c) => c.key === key)
    if (to === 'new') {
      // 새 workspace 를 만들지 않는 것은 닫기 확인이 보는 workspace id 를 바꾸지 않기 위해서다.
      if (from.cells.length === 1 && !from.kept) return moveWorkspace(from.key, list.value.length)
      const c = detach(from, at)
      const w = createWorkspace(c)
      settleDir(w, c.panes[0].cwd)
      list.value.push(w)
      return
    }
    const dest = workspaceByKey(to.workspace)
    // cell 이 하나뿐인 workspace 안에서 그 cell 을 옮기면 아무것도 하지 않는다. keep 을 껐으면 `detach` 가 cell 을 빼면서 그
    // workspace 를 목록에서 지우므로, 그대로 넣으면 cell 이 목록에 없는 workspace 에 들어가 사라지기 때문이다.
    if (!dest || (dest === from && from.cells.length === 1)) return
    const c = detach(from, at)
    dest.cells.splice(dest === from && at < to.index ? to.index - 1 : to.index, 0, c)
  }

  function detach(w: Workspace, at: number): Cell {
    const [c] = w.cells.splice(at, 1)
    if (w.cells.length) return c
    if (dropUnkept(w) < 0) settleDir(w, c.panes[0].cwd ?? c.panes[0].startDir)
    return c
  }

  /** workspace 를 `index` 번째 workspace 앞(옮기기 전 목록의 자리)으로 옮긴다. */
  function moveWorkspace(key: number, index: number): void {
    const at = list.value.findIndex((w) => w.key === key)
    if (at < 0) return
    const [w] = list.value.splice(at, 1)
    list.value.splice(at < index ? index - 1 : index, 0, w)
  }

  function rename(key: number, name: string): void {
    const w = workspaceByKey(key)
    if (!w) return
    const trimmed = name.trim()
    if (trimmed) w.name = trimmed
    else delete w.name
  }

  /** `cell` 이 없으면 선택한 cell 을 나눈다. */
  function split(direction: SplitDirection, init?: PaneInit, cell = selected()?.key): void {
    const c = cells().find((x) => x.key === cell)
    if (!c) return
    const from = focusedPane(c)
    c.focused = splitFrom(from.key, direction, init ?? { startDir: from.cwd })
  }

  function splitFrom(
    from: number,
    direction: SplitDirection,
    init: PaneInit,
    full = false,
    background = false
  ): number {
    const c = owner(from)!
    const p = newPane(init)
    if (background) p.background = true
    c.panes.push(p)
    const pane = p.key
    if (background) return pane
    delete c.home
    if (!c.layout) {
      c.layout = { pane }
      c.focused = pane
      // 모든 cell 이 비어 선택이 없었으면 보이는 pane 이 생긴 이 cell 을 고른다. 고르지 않으면 single 보기가 빈 화면이다.
      if (selectedKey.value === null) selectedKey.value = c.key
    } else if (splitsWhole(c.layout, from, full)) {
      c.layout = splitRoot(c.layout, pane, direction)
    } else {
      c.layout = splitPane(c.layout, from, pane, direction)
    }
    return pane
  }

  /**
   * pane 을 분할 트리에서만 빼므로 pty 는 그대로 남는다. 이미 돌린 pane 이 있고 `home` 이 지금 배치와 맞으면 `home` 을
   * 덮지 않는다. 덮으면 먼저 돌린 pane 의 자리를 잃어, 둘 이상을 돌린 뒤 꺼낼 때 원래 배치로 돌아가지 않기 때문이다.
   */
  function sendToBackground(key: number): void {
    const c = owner(key)
    const p = c?.panes.find((x) => x.key === key)
    if (!c?.layout || !p || p.background) return
    c.home = homeKept(c) ?? c.layout
    p.background = true
    const removed = removePane(c.layout, key)
    if (!removed) {
      c.layout = null
      return leaveEmpty(c)
    }
    c.layout = removed.layout
    if (c.focused === key) c.focused = removed.next
  }

  /**
   * background pane 을 원래 자리나 cell 오른쪽 끝에 되돌린다. 선택한 cell 과 포커스는 부른 쪽이 옮긴다. 다만 모든 pane 이
   * 숨었던 cell 이면 되돌린 pane 에 그 cell 의 포커스를 준다. 고른 cell 이 없었으면 그 cell 을 고른다. 고르지 않으면
   * single 보기가 빈 화면이 되기 때문이다.
   */
  function bringBack(
    key: number,
    roomAtEnd: () => boolean = () => true,
    roomAtHome: (home: Layout) => boolean = () => true
  ): boolean {
    const c = owner(key)
    const p = c?.panes.find((x) => x.key === key)
    if (!c || !p?.background) return false
    const rest = backgroundKeys(c)
    rest.delete(key)
    const kept = homeKept(c)
    const back = kept && panes(kept).includes(key) ? withoutLeaves(kept, rest)! : undefined
    const home = back && roomAtHome(back) ? back : undefined
    if (!home && !roomAtEnd()) return false
    delete p.background
    if (!home || rest.size === 0) delete c.home
    if (!c.layout) c.focused = key
    c.layout = home ?? atRightEnd(c.layout, key)
    if (selectedKey.value === null) selectedKey.value = c.key
    return true
  }

  function cellById(id: string): Cell | undefined {
    return cells().find((c) => c.id === id)
  }

  function paneByPty(id: string): Pane | undefined {
    for (const c of cells()) for (const p of c.panes) if (p.ptyId === id) return p
    return undefined
  }

  /** main 이 가리킨 pane 이다. `{pane}` 이면 그 id 의 pane, `{pty}` 면 그 pty 를 보이는 pane 이다. */
  function paneOf(target: PaneTarget): Pane | undefined {
    if ('pty' in target) return paneByPty(target.pty)
    for (const c of cells()) for (const p of c.panes) if (p.id === target.pane) return p
    return undefined
  }

  /**
   * pty `pty` 가 있는 자리. pane 의 pty 가 아니면 `jobCell`(그 pty 로 도는 job 이 든 cell 의 id)의 cell 이고, 이때
   * `pane` 은 없다.
   */
  function locate(
    pty: string,
    jobCell?: string
  ): { workspace: number; cell: number; pane?: number } | undefined {
    const pane = paneByPty(pty)
    const c = pane ? owner(pane.key) : jobCell === undefined ? undefined : cellById(jobCell)
    const w = c && workspaceOf(c.key)
    return w && { workspace: w.key, cell: c.key, pane: pane?.key }
  }

  function closePane(pane: number): void {
    lastRead.delete(pane)
    seen.delete(pane)
    const c = owner(pane)
    if (!c) return
    if (c.panes.length === 1) return close(c.key)
    c.panes = c.panes.filter((p) => p.key !== pane)
    const shown = c.layout && panes(c.layout)
    if (!shown?.includes(pane)) {
      if (c.home) c.home = withoutLeaves(c.home, new Set([pane])) ?? undefined
      if (!c.panes.some((p) => p.background)) delete c.home
      if (c.focused === pane) c.focused = shown?.[0] ?? c.panes[0].key
      return
    }
    delete c.home
    const removed = removePane(c.layout!, pane)
    if (!removed) {
      c.layout = null
      c.focused = c.panes[0].key
      return leaveEmpty(c)
    }
    c.layout = removed.layout
    if (c.focused === pane) c.focused = removed.next
  }

  function focusPane(pane: number): void {
    const c = owner(pane)
    if (c) c.focused = pane
  }

  function moveFocus(direction: FocusDirection, widths: Widths = 'even'): void {
    const c = selected()
    const to = c?.layout ? neighbor(c.layout, c.focused, direction, widths) : undefined
    if (to !== undefined) c!.focused = to
  }

  function pane(key: number): Pane | undefined {
    return owner(key)?.panes.find((p) => p.key === key)
  }

  /**
   * 화면에 보일 cwd 를 다시 고르고, 바뀌었거나 셸이 cwd 를 다시 보고했거나 루트 레코드의 상태가 바뀌었으면 git 을 다시
   * 읽는다. 셸은 프롬프트마다 cwd 를 보고하므로 같은 디렉토리에서 바꾼 branch 가 다음 프롬프트에 반영된다. Claude 를 띄운
   * pane 에는 프롬프트가 뜨지 않아 루트 레코드의 상태가 바뀔 때 읽는다. 한 턴에 `msg` 만 다른 working 보고가 여러 번
   * 오므로 레코드가 올 때마다 읽지는 않는다. 제목도 다시 고른다. git 을 읽었으면 true 다.
   */
  function refresh(p: Pane, keepCwd = false): boolean {
    const state = source.get(p.ptyId)
    const title = paneTitle({ state, restoredTitle: p.restoredTitle })
    if (p.title !== title) p.title = title
    const cwd = keepCwd && p.cwd !== undefined ? p.cwd : paneCwd({ ...p, state })
    const before = seen.get(p.key)
    const now = {
      reports: state?.cwdReports,
      program: source.rootState(p.ptyId),
      fromState: (state?.foregroundCwd ?? state?.cwd) != null
    }
    seen.set(p.key, now)
    const reported =
      before?.reports !== undefined && now.reports !== undefined && now.reports !== before.reports
    const changed = cwd !== p.cwd
    if (changed) {
      p.cwd = cwd
      const w = headOf(p)
      if (w) settleDir(w, cwd)
    }
    if (cwd === undefined || !(changed || reported || now.program !== before?.program)) return false
    // 작업 트리 밖으로 옮기면 답을 기다리지 않고 이전 저장소를 지운다. reftable 저장소는 `git` 을 실행해 읽으므로 답이
    // 늦게 오고, 그동안 이전 저장소의 이름과 branch 가 보이기 때문이다. 작업 트리 안이면 이름이 깜빡이지 않게 둔다.
    // 이전 cwd 를 셸이나 프로그램이 알리지 않았으면(띄운 경로·되살린 경로) 지우지 않는다. 셸은 띄운 경로를 심링크를 푼
    // 경로나 끝의 `/` 를 뺀 경로로 처음 보고하므로, 옮기지 않았어도 글자가 다를 수 있기 때문이다.
    if (changed && before?.fromState && p.git && !within(cwd, p.gitRoot)) {
      p.git = undefined
      p.gitRoot = undefined
    }
    readGitFor(p.key, cwd)
    return true
  }

  /** main 이 그 pty 의 상태를 바꾸거나 지웠다. */
  function applyState(ptyId: string): void {
    const p = paneByPty(ptyId)
    // main 은 끝난 pty 의 상태를 지우고, 그러면 cwd 는 셸을 띄운 디렉토리로 돌아간다. 그 알림이 셸의 exit 보다 먼저 오면,
    // keep 을 켰지만 아직 `dir` 이 없는 workspace 에서는 cell 을 닫는 `detach` 가 그 디렉토리를 workspace 의 디렉토리로
    // 적는다. 그래서 상태가 지워졌을 때는 마지막 cwd 를 둔다.
    if (p) refresh(p, source.get(ptyId) === undefined)
  }

  /**
   * host 가 셸을 실제로 띄운 디렉토리 `dir` 을 `startDir` 에 넣는다. 요청한 디렉토리가 없거나, 절대 경로가 아니거나,
   * 디렉토리가 아니거나, 들어갈 권한이 없으면 `dir` 은 `$HOME` 이다(`main/pty.ts` 의 `startDir`).
   */
  function setSpawnedDir(key: number, dir: string): void {
    const p = pane(key)
    if (!p) return
    p.startDir = dir
    const w = headOf(p)
    if (w) settleDir(w, dir)
    refresh(p)
  }

  /** 되살린 pane 의 pty 가 없어 host 가 같은 id 로 새 셸을 띄웠다. 앞의 명령과 제목은 그 셸의 것이 아니다. */
  function respawned(key: number): void {
    const p = pane(key)
    if (!p) return
    delete p.command
    delete p.keep
    p.restoredTitle = undefined
    refresh(p)
  }

  /**
   * pane 에 새 pty id 를 준다. 시작 디렉토리·명령·keep 은 그대로 두고, 되살린 pane 도 붙지 않고 새로 띄우게 한다.
   * 앞 pty id 를 돌려준다. 같은 id 로 다시 띄우면 앞 연결을 끄는 kill 이 새 pty 를 끌 수 있다.
   */
  function reopen(key: number): string | undefined {
    const p = pane(key)
    if (!p) return
    const old = p.ptyId
    p.ptyId = ptyId()
    delete p.attach
    p.restoredTitle = undefined
    refresh(p)
    return old
  }

  // pane 마다 마지막으로 청한 답만 쓴다. 답은 청한 순서대로 오지 않아, 늦게 온 답이 새 답을 덮을 수 있다.
  function claim(key: number): () => boolean {
    const read = ++reads
    lastRead.set(key, read)
    return () => lastRead.get(key) === read
  }

  // 읽지 못하면 저장소 밖으로 본다. 이전 디렉토리의 저장소가 새 디렉토리에 남지 않게 하기 위해서다.
  function readGitFor(key: number, cwd: string): void {
    const latest = claim(key)
    void readGit(cwd)
      .catch(() => null)
      .then((git) => {
        if (latest()) setGit(key, git ?? undefined, cwd)
      })
  }

  function setGit(key: number, git: GitHead | undefined, cwd: string): void {
    const p = pane(key)
    if (!p) return
    if (!sameGitHead(p.git, git)) p.git = git
    const root = git && gitRootOf(cwd, git.sub)
    if (p.gitRoot !== root) p.gitRoot = root
  }

  function setFontSize(key: number, size: number | undefined): void {
    const c = cell(key)
    if (c) c.fontSize = size
  }

  function setPaneCols(key: number, cols: number | undefined): void {
    const c = cell(key)
    if (!c) return
    if (cols === undefined) delete c.paneCols
    else c.paneCols = cols
    if (c.layout) c.layout = clearCols(c.layout)
  }

  /**
   * cell 의 Canvas 를 열고 닫거나 폭·쪽을 바꾼다. `width` 를 undefined 로 주면 처음 폭으로 돌아간다. 닫혀 있고 폭을 정한
   * 적 없고 오른쪽에 붙으면 `canvas` 를 지운다.
   */
  function setCanvas(
    key: number,
    patch: { open?: boolean; width?: number; side?: 'left' | 'right' }
  ): void {
    const c = cell(key)
    if (!c) return
    const next: CanvasPrefs = { ...c.canvas }
    if (patch.open !== undefined) next.open = patch.open || undefined
    if ('width' in patch) next.width = patch.width
    if (patch.side !== undefined) next.side = patch.side === 'left' ? 'left' : undefined
    compact(next)
    // 바뀐 것이 없으면 그대로 둔다. 새 객체를 넣으면 cell 을 읽는 화면과 저장이 다시 돌기 때문이다.
    if (JSON.stringify(next) === JSON.stringify(c.canvas ?? {})) return
    if (Object.keys(next).length) c.canvas = next
    else delete c.canvas
  }

  /** 크기만 바꾼 `layout` 으로 갈아 끼운다. pane 구조가 다르면 그동안 split·닫기가 있었던 것이라 버린다. */
  function resize(key: number, layout: Layout): void {
    const c = cell(key)
    if (c?.layout && sameShape(c.layout, layout)) c.layout = layout
  }

  // IPC 로 보내므로 JSON 으로 reactive proxy 를 벗긴다. `git` 은 main 이 `maru pane list` 의 이름을 짓는 데 쓴다.
  // `state.json` 의 배치는 cell 의 모든 pane 을 잎으로 가져야 하므로 background pane 을 오른쪽 끝에 붙인다.
  function snapshot(): WorkspacesScreen {
    const workspaces = list.value.map((w) => ({
      ...w,
      cells: w.cells.map((c) => ({
        ...c,
        layout: appendLeaves(
          c.layout,
          c.panes.filter((p) => p.background).map((p) => p.key)
        )
      }))
    }))
    const screen = { workspaces, selected: selectedKey.value }
    return JSON.parse(JSON.stringify(screen, (k, v) => (UNSAVED.has(k) ? undefined : v)))
  }

  /**
   * `ptys` 에 없는 pane 은 저장한 cwd 에서 새 셸을 띄운다. 명령은 다시 돌리지 않고, 앞의 프로그램이 정한 제목도
   * 쓰지 않는다.
   */
  function restore(layout: SavedLayout, ptys: Readonly<Record<number, string>> | null): void {
    const restorePane = (p: LayoutPane): Pane => {
      const pty = ptys?.[p.key]
      if (pty) return { ...p, ptyId: pty, startDir: p.cwd, attach: true, restoredTitle: p.title }
      const fresh: Pane = { key: p.key, id: p.id, ptyId: ptyId(), startDir: p.cwd }
      if (p.git) fresh.git = p.git
      if (p.background) fresh.background = true
      return fresh
    }
    list.value = layout.workspaces.map((w) => {
      const r: Workspace = {
        ...w,
        cells: w.cells.map((c) => {
          const away = new Set(c.panes.filter((p) => p.background).map((p) => p.key))
          const layout = withoutLeaves(c.layout, away)
          const focused =
            layout && !panes(layout).includes(c.focused) ? panes(layout)[0] : c.focused
          return { ...c, layout, focused, panes: c.panes.map(restorePane) }
        })
      }
      if (r.kept && r.name === undefined && r.dir !== undefined)
        r.name = savedKeptName(r, r.dir, home)
      // pty 에 다시 붙는 pane 은 `setSpawnedDir` 를 부르지 않으므로, keep 을 껐으면 저장한 cwd 로 정한다.
      settleDir(r, w.cells[0]?.panes[0]?.cwd)
      return r
    })
    const chosen = layout.selected === null ? undefined : cell(layout.selected)
    const all = cells()
    selectedKey.value =
      !chosen || chosen.layout
        ? layout.selected
        : visibleNear(
            all,
            all.findIndex((c) => c.key === chosen.key)
          )
    nextKey = Math.max(nextKey, ...layoutKeys(layout.workspaces).map((k) => k + 1))
    // main 의 상태가 화면보다 먼저 왔을 수 있다. 저장한 git 은 재시작하는 동안 바뀌었을 수 있어 다시 읽는다.
    for (const c of cells())
      for (const p of c.panes) if (!refresh(p) && p.cwd) readGitFor(p.key, p.cwd)
  }

  return {
    list: readonly(list),
    selectedKey: readonly(selectedKey),
    cells,
    open,
    openCell,
    openCellFrom,
    moveCell,
    moveWorkspace,
    rename,
    toggleKeep,
    reinstate,
    toggleFavorite,
    removeFavorite,
    addCommand,
    removeCommand,
    openIn,
    discard,
    split,
    splitFrom,
    pane,
    cellById,
    setCanvas,
    paneByPty,
    paneOf,
    locate,
    closePane,
    sendToBackground,
    bringBack,
    focusPane,
    moveFocus,
    owner,
    workspaceOf,
    applyState,
    setSpawnedDir,
    respawned,
    reopen,
    setFontSize,
    setPaneCols,
    resize,
    snapshot,
    restore,
    selected,
    step,
    stepPane,
    select: (key: number): void => void (selectedKey.value = key)
  }
}
