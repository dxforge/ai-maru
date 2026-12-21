import versions from '../../resources/state-versions.json'
import type { GitHead } from './git'
import { isObject } from './object'
import { mapLayout, PANE_MAX_COLS, PANE_MIN, panes as leaves, type Layout } from './layout'
import { isPtyId, randomId } from './pty'

/**
 * `state.json` 의 표마다의 형식 버전이다. 번들의 `state-versions.json` 에서 읽어, 재시작 전 앱이 설치된 빌드의 같은 파일과
 * 견줄 수 있게 한다(`main/restart.ts`). 다음에 뜬 앱은 모르는 버전의 표를 버린다. 버전을 올리는 규칙은
 * `docs/contracts/versions-and-persistence.md` 의 "표 형식은 다른 빌드가 읽을 수 있게 바꾼다" 에 있다. 없어도 되는 필드를 더할 때는 해당 parse 함수에서도 옮긴다.
 * parse 함수는 아는 필드만 옮기고, 선택 필드는 빠뜨려도 타입 검사를 통과하기 때문이다.
 */
export const STATE_VERSIONS: {
  workspaces: number
  cells: number
  panes: number
  sessions: number
  view: number
} = versions

/**
 * `id` 는 pane 을 만들 때 정하고 실행이 바뀌어도 그대로다. `key` 는 화면 안의 번호로, 뜰 때마다 새로 매긴다.
 * `cwd`·`title`·`git` 은 저장할 때 화면에 보이던 값이다. main 은 `maru pane list` 의 이름을 이 값으로 짓고, 다시 뜬
 * 앱은 pty 의 상태가 오기 전까지 이 값을 보인다. `keep` 은 런처로 띄운 pane 에 붙는다. 앱은 그 pane 의 pty 를
 * `--keep` 으로 띄우고, 명령이 실패하면(`failedExit`) pane 을 남긴다. `background` 인 pane 은 화면에 보이지 않고 pty 만
 * 돈다. cell 의 `layout` 에서는 그 잎이 오른쪽 끝에 붙어 있고, 앱은 되살릴 때 그 잎을 뺀다. 옛 빌드는 이 필드를 몰라 보이는
 * pane 으로 연다.
 */
export type LayoutPane = {
  key: number
  id: string
  command?: string[]
  keep?: true
  background?: true
  cwd?: string
  title?: string
  git?: GitHead
}

export type ScreenPane = LayoutPane & { ptyId: string }

type CellOf<P> = {
  key: number
  id: string
  panes: P[]
  layout: Layout
  focused: number
  fontSize?: number
  /** columns 보기에서 늘어선 pane 하나가 받는 터미널 열 수. 없으면 설정 파일의 `layout.column-cols` 다. */
  paneCols?: number
  /**
   * pane 을 background 로 돌리기 전의 배치로, background pane 의 잎도 들어 있다. 꺼낼 때 여기서 아직 background 인 잎만
   * 뺀 모양으로 되돌린다. 나누기·닫기로 보이는 모양이 바뀌었거나 background pane 이 남지 않으면 없다.
   */
  home?: Layout
  canvas?: CanvasPrefs
}

/**
 * cell 에 붙는 Canvas 의 열림·폭·쪽이다. 닫혀 있고 폭을 정한 적 없고 오른쪽에 붙으면 없다. `width` 가 없으면 처음 폭
 * (`canvasWidthOf`)을 쓴다.
 */
export type CanvasPrefs = { open?: true; width?: number; side?: 'left' }

/**
 * `name` 은 사용자가 바꾼 이름이다. 없으면 `workspaceName` 이 짓는다. `dir` 이 첫 pane 의 작업 트리 안이면 그 저장소
 * 이름, 밖이면 `dir` 의 디렉토리 이름, `dir` 이 아직 없으면 첫 pane 의 저장소나 디렉토리 이름이다. `dir` 은 workspace 의
 * 디렉토리로, 홈 밖의 디렉토리로 한 번 정하면 바꾸지 않는다. 첫 cell 이 `cd` 하거나 다른 cell 이 첫 자리로 와도
 * workspace 의 경로가 따라 바뀌지 않게 하기 위해서다. `favorites` 는 즐겨찾기 디렉토리의 절대경로로, 넣은 순서다.
 * `kept` 인 workspace 는 마지막 cell 을 닫아도 남는다. cell 이 없는 workspace 는 이때만 있다. 즐겨찾기는 `kept` 인
 * workspace 만 갖는다. `commands` 는 이 workspace 의 런처 목록에만 보이는 명령(`launcher.commands` 의 항목과 같은 꼴)으로,
 * 더한 순서다. 즐겨찾기처럼 `kept` 인 workspace 만 갖는다.
 */
type WorkspaceOf<P> = {
  key: number
  id: string
  name?: string
  kept?: true
  dir?: string
  favorites?: string[]
  commands?: string[]
  cells: CellOf<P>[]
}

export type ScreenCell = CellOf<ScreenPane>
export type ScreenWorkspace = WorkspaceOf<ScreenPane>
type SavedWorkspace = WorkspaceOf<LayoutPane>

/** renderer 가 화면이 바뀔 때마다 main 에 보내는 화면이다. main 은 이것을 `state.json` 의 표로 나눠 쓴다. */
export type ScreenState = {
  workspaces: ScreenWorkspace[]
  /** 선택한 cell 의 key 다. */
  selected: number | null
  /**
   * `folded` 는 접힌 workspace 의 `id` 다. key 는 실행마다 새로 매길 수 있어, 저장한 key 가 다음 실행에서 다른
   * workspace 를 가리킬 수 있기 때문이다.
   */
  sidebar: { open: boolean; width: number; folded: string[] }
  viewMode: 'single' | 'columns'
  /**
   * 창 오른쪽 Canvas 의 폭이다. 끌어 바꾼 적이 없으면 없다. 그동안은 창 폭에 비례하는 기본 폭을 쓴다. Canvas 폭을 정한 적
   * 없는 cell 의 처음 폭으로도 읽는다.
   */
  canvas?: { width: number }
}

/** `state.json` 의 표 하나다. 줄의 순서가 화면의 순서다. */
export type Table<R> = { version: number; rows: R[] }

export type WorkspaceRow = Omit<SavedWorkspace, 'key' | 'cells'>

/** `cells` 표의 줄이다. 같은 `workspace` 의 줄끼리는 줄의 순서가 cell 의 순서다. 배치의 잎은 pane 의 id 다. */
export type CellRow = Omit<CellOf<never>, 'key' | 'panes' | 'layout' | 'focused' | 'home'> & {
  workspace: string
  layout: Layout<string>
  focused: string
  home?: Layout<string>
}

/** `panes` 표의 줄이다. 같은 `cell` 의 줄끼리는 줄의 순서가 cell 의 `panes` 순서다. */
export type PaneRow = Omit<LayoutPane, 'key'> & { cell: string }

export type PanePty = { pane: string; pty: string }

/** 표를 `joinTables` 로 이은, renderer 가 되살릴 workspace 목록이다. key 는 0 부터 새로 매긴다. */
export type SavedLayout = { workspaces: SavedWorkspace[]; selected: number | null }

/**
 * 다시 뜬 앱이 toast 로 알릴 것이다. `workspaces`·`cells`·`panes`·`sessions` 는 사용자가 고르지 않았는데 잃은 표다.
 * `protocol` 은 pty 프로토콜이 달라 `sessions` 를 버린 것이다. `recovered` 는 표를 잃어 붙을 pane 이 없던 pty 를
 * `Recovered` workspace 에 연 것이다. `login` 은 다시 붙거나 `Recovered` workspace 에 연 pty 가운데 지금 GUI 로그인
 * 세션이 시작되기 전에 떴거나 그 전에 뜬 앱이 띄운 pty 가 있다는 뜻이다.
 */
export type RestoreNotice =
  'workspaces' | 'cells' | 'panes' | 'sessions' | 'protocol' | 'recovered' | 'login'

/**
 * 뜰 때 main 이 renderer 에 주는 복원할 것이다. `ptys` 는 pane key 마다 붙을 pty 이고, null 이면 모든 pane 이 새 셸을
 * 띄운다. 표는 여럿을 함께 잃을 수 있으므로 `notice` 는 목록이다.
 */
export type Restore = {
  layout: SavedLayout | null
  ptys: Record<number, string> | null
  notice: RestoreNotice[]
}

export const SIDEBAR_WIDTH = { min: 200, max: 480 }
const CANVAS_MIN_WIDTH = 240

/** 첫 화면을 그리기 전에 renderer 가 받는 보기 설정이다. `folded` 는 접힌 workspace 의 `id` 다. */
export type ViewPrefs = {
  viewMode?: ScreenState['viewMode']
  sidebar?: { open: boolean; width: number }
  folded?: string[]
  canvas?: ScreenState['canvas']
}

type Obj = Record<string, unknown>

const isKey = (v: unknown): v is number => Number.isInteger(v)
const optString = (v: unknown): v is string | undefined => v === undefined || typeof v === 'string'
const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((a): a is string => typeof a === 'string')

function omit<T extends object, K extends keyof T>(o: T, ...keys: K[]): Omit<T, K> {
  const r = { ...o }
  for (const k of keys) delete r[k]
  return r
}

export function compact<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k]
  return o
}

function parseList<T>(v: unknown, parse: (x: unknown) => T | null, empty = false): T[] | null {
  if (!Array.isArray(v) || (!empty && v.length === 0)) return null
  const out = v.map(parse)
  return out.every((x) => x !== null) ? (out as T[]) : null
}

// 아래 parse 함수는 검사한 필드만 새 객체로 옮긴다. 받은 객체를 그대로 돌려주면 옛 빌드가 쓴 필드가 메모리에 남아 다음 저장에 다시 쓰인다.

// 크기 필드는 잘못된 값이면 그 필드만 버린다. 크기가 없으면 같은 크기로 그리므로 레이아웃은 그대로 살린다.
const sizeOf = (v: Obj): { weight?: number; cols?: number } =>
  compact({
    weight:
      typeof v.weight === 'number' && Number.isFinite(v.weight) && v.weight > 0
        ? v.weight
        : undefined,
    cols: isKey(v.cols) && v.cols >= PANE_MIN.cols && v.cols <= PANE_MAX_COLS ? v.cols : undefined
  })

function parseLayout<P>(v: unknown, isLeaf: (x: unknown) => x is P): Layout<P> | null {
  if (!isObject(v)) return null
  const { weight, cols } = sizeOf(v)
  const size = compact({ weight })
  if ('pane' in v) return isLeaf(v.pane) ? compact({ pane: v.pane, cols, weight }) : null
  if (v.split !== 'right' && v.split !== 'down') return null
  const first = parseLayout(v.first, isLeaf)
  const second = parseLayout(v.second, isLeaf)
  return first && second ? { split: v.split, first, second, ...size } : null
}

const isString = (v: unknown): v is string => typeof v === 'string'

function parseGit(v: unknown): GitHead | null {
  if (
    !isObject(v) ||
    typeof v.repo !== 'string' ||
    !optString(v.branch) ||
    !optString(v.common) ||
    !optString(v.sub)
  )
    return null
  return compact({ repo: v.repo, branch: v.branch, common: v.common, sub: v.sub })
}

function parsePaneFields(v: unknown): Omit<LayoutPane, 'key'> | null {
  if (!isObject(v) || typeof v.id !== 'string' || !optString(v.cwd) || !optString(v.title))
    return null
  const { command } = v
  if (command !== undefined && !isStrings(command)) return null
  const git = v.git === undefined ? undefined : parseGit(v.git)
  if (git === null) return null
  if (v.keep !== undefined && v.keep !== true) return null
  const keep = v.keep === true || undefined
  if (v.background !== undefined && v.background !== true) return null
  const background = v.background === true || undefined
  return compact({
    id: v.id,
    command,
    keep,
    background,
    cwd: v.cwd,
    title: v.title,
    git
  })
}

function parseScreenPane(v: unknown): ScreenPane | null {
  const pane = parsePaneFields(v)
  const { key, ptyId } = v as Obj
  return pane && isKey(key) && isPtyId(ptyId) ? { key, ...pane, ptyId } : null
}

function parseCellFields(v: Obj): Pick<CellOf<never>, 'fontSize' | 'paneCols'> | null {
  const { fontSize, paneCols } = v
  if (fontSize !== undefined && !(typeof fontSize === 'number' && Number.isFinite(fontSize)))
    return null
  if (paneCols !== undefined && !(isKey(paneCols) && paneCols > 0)) return null
  return { fontSize, paneCols }
}

// 읽지 못한 값은 cell 을 버리지 않고 그 값만 버린다. 잃어도 Canvas 가 닫힌 채 처음 폭으로 오른쪽에 붙을 뿐이기 때문이다.
function parseCellCanvas(v: unknown): CanvasPrefs | undefined {
  if (!isObject(v)) return undefined
  const { open, width, side } = v
  const canvas = compact<CanvasPrefs>({
    open: open === true || undefined,
    width:
      typeof width === 'number' && Number.isFinite(width) ? clampCanvasWidth(width) : undefined,
    side: side === 'left' ? side : undefined
  })
  return Object.keys(canvas).length ? canvas : undefined
}

function parseScreenCell(v: unknown): ScreenCell | null {
  if (!isObject(v) || !isKey(v.key) || typeof v.id !== 'string' || !isKey(v.focused)) return null
  const fields = parseCellFields(v)
  const panes = parseList(v.panes, parseScreenPane)
  const layout = parseLayout(v.layout, isKey)
  if (!fields || !panes || !layout) return null
  const home = parseLayout(v.home, isKey) ?? undefined
  const canvas = parseCellCanvas(v.canvas)
  return compact({
    key: v.key,
    id: v.id,
    panes,
    layout,
    focused: v.focused,
    ...fields,
    home,
    canvas
  })
}

function parseWorkspaceRow(w: unknown): WorkspaceRow | null {
  if (!isObject(w) || typeof w.id !== 'string') return null
  const { name: given, dir, favorites, commands } = w
  // 이 필드의 옛 이름이 `pinned` 다. 형식 버전을 올리지 않고 이름만 바꿔, 옛 빌드가 쓴 줄도 읽는다.
  const kept = 'kept' in w ? w.kept : w.pinned
  if (!optString(given) || !optString(dir)) return null
  if (favorites !== undefined && !isStrings(favorites)) return null
  if (kept !== undefined && kept !== true) return null
  // `rename`(`store.ts`)이 빈 이름을 받으면 이름을 지우는 것과 맞춰, 비었거나 공백뿐인 이름은 이름이 없는 것으로 본다.
  const name = given?.trim() ? given : undefined
  // 옛 빌드는 keep 을 켜지 않아도 즐겨찾기가 있으면 workspace 를 남겼다. 그 workspace 가 계속 남도록 keep 을 켠 것으로 읽는다.
  const isKept = kept === true || !!favorites?.length
  // `commands` 의 모양이 틀려도 workspace 는 버리지 않고 이 필드만 버린다. 명령 목록을 잃어도 workspace 의 나머지는
  // 그대로 쓸 수 있기 때문이다.
  const ownCommands =
    isKept && isStrings(commands) && commands.length && commands.every((c) => c.trim())
      ? [...new Set(commands)]
      : undefined
  return compact<WorkspaceRow>({
    id: w.id,
    name,
    kept: isKept || undefined,
    dir,
    favorites: favorites?.length ? favorites : undefined,
    commands: ownCommands
  })
}

function parseCellRow(v: unknown): CellRow | null {
  if (!isObject(v) || typeof v.id !== 'string' || typeof v.workspace !== 'string') return null
  if (typeof v.focused !== 'string') return null
  const fields = parseCellFields(v)
  const layout = parseLayout(v.layout, isString)
  if (!fields || !layout) return null
  // `home` 을 읽지 못하면 줄은 버리지 않고 `home` 만 버린다. `home` 이 없으면 background pane 을 꺼낼 때 cell 오른쪽 끝에 붙일 뿐이기 때문이다.
  const home = parseLayout(v.home, isString) ?? undefined
  const canvas = parseCellCanvas(v.canvas)
  return compact({
    id: v.id,
    workspace: v.workspace,
    layout,
    focused: v.focused,
    ...fields,
    home,
    canvas
  })
}

function parsePaneRow(v: unknown): PaneRow | null {
  const pane = parsePaneFields(v)
  const { cell } = v as Obj
  return pane && typeof cell === 'string' ? { ...pane, cell } : null
}

export function parseScreen(v: unknown): ScreenState | null {
  if (!isObject(v)) return null
  const { selected, sidebar } = v
  const workspaces = parseList(
    v.workspaces,
    (w): ScreenWorkspace | null => {
      const row = parseWorkspaceRow(w)
      if (!row || !isKey((w as Obj).key)) return null
      const cells = parseList((w as Obj).cells, parseScreenCell, !!row.kept)
      return cells && { key: (w as Obj).key as number, ...row, cells }
    },
    true
  )
  if (!workspaces) return null
  if (selected !== null && !isKey(selected)) return null
  const prefs = parseViewPrefs(v)
  if (!prefs.viewMode || !prefs.sidebar) return null
  if (v.canvas !== undefined && !prefs.canvas) return null
  if (!isObject(sidebar) || !isStrings(sidebar.folded)) return null
  return compact<ScreenState>({
    workspaces,
    selected,
    sidebar: { ...prefs.sidebar, folded: sidebar.folded },
    viewMode: prefs.viewMode,
    canvas: prefs.canvas
  })
}

/** 줄 하나라도 읽지 못하면 표를 잃는다. 일부 줄만 버리면 줄끼리 가리키는 id 가 어긋나기 때문이다. */
function parseTable<R>(
  v: unknown,
  version: number,
  parseRow: (x: unknown) => R | null
): Table<R> | null {
  if (!isObject(v) || v.version !== version) return null
  const rows = parseList(v.rows, parseRow, true)
  return rows && { version, rows }
}

export const parseWorkspacesTable = (v: unknown): Table<WorkspaceRow> | null =>
  parseTable(v, STATE_VERSIONS.workspaces, parseWorkspaceRow)
export const parseCellsTable = (v: unknown): Table<CellRow> | null =>
  parseTable(v, STATE_VERSIONS.cells, parseCellRow)
export const parsePanesTable = (v: unknown): Table<PaneRow> | null =>
  parseTable(v, STATE_VERSIONS.panes, parsePaneRow)

export type SplitScreen = {
  workspaces: Table<WorkspaceRow>
  cells: Table<CellRow>
  panes: Table<PaneRow>
  ptys: PanePty[]
  /** 선택한 cell 의 id 다. `view` 에 둔다. */
  selected?: string
}

export function splitScreen(screen: ScreenState): SplitScreen {
  const workspaces: WorkspaceRow[] = []
  const cells: CellRow[] = []
  const panes: PaneRow[] = []
  const ptys: PanePty[] = []
  let selected: string | undefined
  for (const { cells: wCells, ...rest } of screen.workspaces) {
    const w = omit(rest, 'key')
    workspaces.push(compact(w))
    for (const { key, panes: cPanes, layout, focused, home, ...c } of wCells) {
      if (key === screen.selected) selected = c.id
      const ids = new Map(cPanes.map((p) => [p.key, p.id]))
      const toId = (k: number): string => ids.get(k) ?? ''
      cells.push(
        compact({
          ...c,
          workspace: w.id,
          layout: mapLayout(layout, toId),
          focused: ids.get(focused) ?? cPanes[0].id,
          home: home && mapLayout(home, toId)
        })
      )
      for (const p of cPanes) {
        panes.push({ ...omit(p, 'key', 'ptyId'), cell: c.id })
        ptys.push({ pane: p.id, pty: p.ptyId })
      }
    }
  }
  const table = <R>(version: number, rows: R[]): Table<R> => ({ version, rows })
  return {
    workspaces: table(STATE_VERSIONS.workspaces, workspaces),
    cells: table(STATE_VERSIONS.cells, cells),
    panes: table(STATE_VERSIONS.panes, panes),
    ptys,
    ...(selected !== undefined && { selected })
  }
}

/** workspace·cell·pane 의 key 는 카운터 하나로 매기므로 셋을 모두 준다. */
export function layoutKeys(
  workspaces: { key: number; cells: { key: number; panes: { key: number }[] }[] }[]
): number[] {
  return workspaces.flatMap((w) => [
    w.key,
    ...w.cells.flatMap((c) => [c.key, ...c.panes.map((p) => p.key)])
  ])
}

function firstById<R extends { id: string }>(rows: R[]): R[] {
  const seen = new Set<string>()
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id))
}

export type Tables = {
  workspaces: Table<WorkspaceRow> | null
  cells: Table<CellRow> | null
  panes: Table<PaneRow> | null
}

/**
 * 표를 이어 renderer 가 되살릴 workspace 목록을 만든다. 잃은 표(null)는 그 표 만큼만 잃는다.
 * - `workspaces` 표에 없는 workspace 를 cell 이 가리키면, 그 id 로 이름 없는 workspace 를 cell 이 처음 나온 순서로 뒤에
 *   더한다.
 * - cell 의 배치가 가리키는 pane 이 `panes` 표에 그 cell 의 줄로 모두 있지 않거나 같은 pane 을 두 번 가리키면, 그 cell 을
 *   workspace 의 `dir` 에서 새 pane 하나로 연다.
 * - cell 이 없는 workspace 는 `kept` 일 때만 남긴다.
 */
export function joinTables(
  t: Tables,
  selected?: string,
  newPaneId = (): string => randomId('n')
): SavedLayout | null {
  type Pane = Omit<LayoutPane, 'key'>
  type Cell = Omit<CellRow, 'workspace'> & { panes: Pane[] }
  type Building = WorkspaceRow & { cells: Cell[] }
  const list: Building[] = firstById(t.workspaces?.rows ?? []).map((w) => ({ ...w, cells: [] }))
  const byId = new Map(list.map((w) => [w.id, w]))
  const panesOf = new Map<string, PaneRow[]>()
  for (const p of firstById(t.panes?.rows ?? []))
    panesOf.set(p.cell, [...(panesOf.get(p.cell) ?? []), p])
  for (const { workspace, ...c } of firstById(t.cells?.rows ?? [])) {
    let w = byId.get(workspace)
    if (!w) {
      w = { id: workspace, cells: [] }
      byId.set(workspace, w)
      list.push(w)
    }
    const ids = leaves(c.layout)
    const own = (panesOf.get(c.id) ?? []).filter((p) => ids.includes(p.id))
    if (own.length === ids.length && new Set(ids).size === ids.length) {
      const focused = ids.includes(c.focused) ? c.focused : ids[0]
      const home = c.home && leaves(c.home)
      const homeOk =
        home && new Set(home).size === home.length && home.every((id) => ids.includes(id))
      w.cells.push({
        ...omit(c, 'home'),
        ...(homeOk && { home: c.home }),
        focused,
        panes: own.map((p) => omit(p, 'cell'))
      })
    } else {
      const pane = compact({ id: newPaneId(), cwd: w.dir })
      w.cells.push({
        ...omit(c, 'home'),
        layout: { pane: pane.id },
        focused: pane.id,
        panes: [pane]
      })
    }
  }
  let next = 0
  let selectedKey: number | null = null
  const workspaces = list
    .filter((w) => w.kept || w.cells.length)
    .map(({ cells: built, ...w }): SavedWorkspace => {
      const key = next++
      const cells = built.map(({ panes: rows, layout, focused, home, ...c }) => {
        const cellKey = next++
        if (c.id === selected) selectedKey = cellKey
        const keys = new Map<string, number>()
        const panes = rows.map((p) => {
          keys.set(p.id, next)
          return { key: next++, ...p }
        })
        const keyOf = (id: string): number => keys.get(id) as number
        return {
          key: cellKey,
          ...c,
          panes,
          layout: mapLayout(layout, keyOf),
          focused: keyOf(focused),
          ...(home && { home: mapLayout(home, keyOf) })
        }
      })
      return { key, ...w, cells }
    })
  return workspaces.length ? { workspaces, selected: selectedKey } : null
}

export function screenPanes(
  screen: ScreenState | null,
  workspace?: string
): { panes: ScreenPane[]; cells: string[] } {
  const cells = (screen?.workspaces ?? [])
    .filter((w) => workspace === undefined || w.id === workspace)
    .flatMap((w) => w.cells)
  return { panes: cells.flatMap((c) => c.panes), cells: cells.map((c) => c.id) }
}

/** `pane` id 의 pane 이 지금도 `pty` 를 보이면 그 pane 이다. 화면에 없거나 그 사이 pty 가 바뀌었으면 undefined 다. */
export function paneShowing(
  screen: ScreenState | null,
  pane: string,
  pty: string
): ScreenPane | undefined {
  return screenPanes(screen).panes.find((p) => p.id === pane && p.ptyId === pty)
}

export function clampSidebarWidth(width: number): number {
  return Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, width))
}

export function clampCanvasWidth(width: number): number {
  return Math.max(CANVAS_MIN_WIDTH, width)
}

/**
 * 필드마다 따로 읽어 틀린 필드만 버린다. `parseScreen` 이 `ScreenState` 를, `parseViewPart`(`main/state.ts`)가
 * `state.json` 의 `view` 를 넘긴다. 그래서 `viewMode`·`sidebar`·`canvas` 의 이름을 바꾸면 `ScreenState` 의 것도
 * 같이 바꾸고 `view` 의 버전을 올린다.
 */
export function parseViewPrefs(v: unknown): ViewPrefs {
  if (!isObject(v)) return {}
  const { viewMode, sidebar, canvas, folded } = v
  const prefs: ViewPrefs = {}
  if (viewMode === 'single' || viewMode === 'columns') prefs.viewMode = viewMode
  if (isObject(sidebar) && typeof sidebar.open === 'boolean' && typeof sidebar.width === 'number')
    prefs.sidebar = { open: sidebar.open, width: clampSidebarWidth(sidebar.width) }
  if (isStrings(folded)) prefs.folded = [...folded]
  if (isObject(canvas) && typeof canvas.width === 'number')
    prefs.canvas = { width: clampCanvasWidth(canvas.width) }
  return prefs
}
