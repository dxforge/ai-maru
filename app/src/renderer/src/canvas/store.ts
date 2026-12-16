import {
  computed,
  effectScope,
  reactive,
  readonly,
  ref,
  shallowRef,
  toRaw,
  type EffectScope
} from 'vue'
import { isMermaidPath, type CanvasItem, type CanvasOwner } from '../../../shared/canvas'
import type { ScreenState } from '../../../shared/screen'
import {
  cellLabel,
  focusedPane,
  workspaceName,
  type Label,
  type Named
} from '../../../shared/names'
import { CodeBody } from './code'
import { docSource, fileName, saveName, type DocSource } from './docFile'
import { fullHtml } from './fill'
import { MarkdownBody, prepareMarkdown } from './markdown'

// `at` 은 renderer 가 문서를 받은 시각(ms)이다. 문서를 고쳐 보냈으면 고친 시각이다.
export type CanvasEntry = CanvasOwner & { key: string; path?: string } & (
    | { id: string; kind: 'markdown'; title: string; at: number }
    | { id: string; kind: 'image'; title: string; at: number; url: string; name: string }
    | { id: string; kind: 'code'; title: string; at: number; line?: number }
  )

/**
 * 문서는 (cell, id) 로 구별한다. 같은 cell 이 같은 id 로 보내면 그 문서를 고치고, 다른 cell 이 같은 id 로 보내면 다른
 * 문서다. 링크로 연 파일은 경로가 id 라, 두 cell 이 같은 파일을 열어도 각자의 문서로 남게 하기 위해서다. 소속 없는
 * 문서끼리는 id 만으로 구별한다.
 */
export function docKey(id: string, cell?: string): string {
  return JSON.stringify([cell ?? null, id])
}

/**
 * cell 의 workspace 이름과, 창 제목과 같은 cell 이름. workspace 는 cell 이 지금 속한 것이다. 그래서 cell 을 다른 workspace 로
 * 옮기면 그 cell 의 문서 이름도 옮긴 workspace 를 따른다.
 */
export type CellName = { workspace: string; cell: Label }

export type OpenCell = { id: string; group: string; name: CellName }

/**
 * Canvas 하나의 보기다. `{ cell }` 은 그 cell 의 문서만 보인다. cell Canvas 가 붙은 cell 을 고른 `{ cell }` 이 「This cell」
 * 이다. `'current'` 는 창 Canvas 만 쓰며 선택된 cell 을 따라간다. `'workspace'` 는 cell Canvas 면 붙은 cell 이, 창 Canvas
 * 면 선택된 cell 이 지금 속한 workspace 를 따라가고, `{ workspace }` 는 그 workspace 에 고정한다. `{ workspace }` 의 값은
 * workspace 이름이 아니라 workspace id(`OpenCell.group`)다.
 */
export type CanvasView = 'current' | 'workspace' | 'all' | { cell: string } | { workspace: string }

export function viewKey(v: CanvasView): string {
  if (typeof v === 'string') return v
  return 'cell' in v ? `cell:${v.cell}` : `workspace:${v.workspace}`
}

export type CellChoice = OpenCell & { closed: boolean }

export type ChoiceGroup = { id: string; workspace: string; cells: CellChoice[] }

type NamedWorkspace = {
  id: string
  name?: string
  cells: readonly { id: string; focused: number; panes: readonly (Named & { key: number })[] }[]
}

export function openCells(workspaces: readonly NamedWorkspace[], home?: string): OpenCell[] {
  return workspaces.flatMap((w) => {
    const workspace = workspaceName(w, home)
    return w.cells.map((c) => ({
      id: c.id,
      group: w.id,
      name: { workspace, cell: cellLabel(focusedPane(c)) }
    }))
  })
}

export function groupChoices(choices: readonly CellChoice[]): ChoiceGroup[] {
  const groups = new Map<string, ChoiceGroup>()
  for (const c of [...choices].sort((a, b) => Number(a.closed) - Number(b.closed))) {
    const g = groups.get(c.group)
    if (g) g.cells.push(c)
    else groups.set(c.group, { id: c.group, workspace: c.name.workspace, cells: [c] })
  }
  return [...groups.values()]
}

export type Canvas = ReturnType<typeof createCanvas>

export type CellCanvas = ReturnType<Canvas['of']>

/** 창 Canvas 와 cell Canvas 가 함께 갖는 모양이다. 창 Canvas 는 `cell` 이 없다. */
export type CanvasPanel = Omit<CellCanvas, 'cell'> & { cell: string | undefined }

export type Opener = { isOpen(cell: string): boolean; setOpen(cell: string, on: boolean): void }

export function memoryOpener(): Opener {
  const opened = reactive(new Set<string>())
  return {
    isOpen: (cell) => opened.has(cell),
    setOpen: (cell, on) => void (on ? opened.add(cell) : opened.delete(cell))
  }
}

/**
 * 문서 목록은 창 하나에 하나이고, 보기·붙잡기·여닫기는 창 오른쪽의 Canvas(`window`)와 cell 에 붙은 Canvas(`of(cell)`)마다
 * 따로다. 같은 문서가 여러 Canvas 의 보기에 들 수 있으므로 접기·글자 배율·지우기는 모든 Canvas 에 함께 미친다.
 * 창 Canvas 는 `viewMode` 가 single 일 때만, cell Canvas 는 columns 일 때만 보인다.
 */
export function createCanvas(opener: Opener = memoryOpener(), now: () => number = Date.now) {
  const docs = ref<CanvasEntry[]>([])
  const expanded = reactive(new Set<string>())
  const zooms = reactive(new Map<string, number>())

  // 붙잡은 동안(`hold(true)`) 그 Canvas 의 보기에 드는 문서는 목록에 넣지 않고 쌓아 둔다. 목록이 바뀌면 커서 아래의 버튼이
  // 다른 문서의 것으로 바뀌어, 누르려던 것과 다른 문서가 지워지기 때문이다. 포인터는 Canvas 하나에만 있으므로 붙잡는
  // Canvas 도 하나다. 닫힌 Canvas 는 누를 수 없으므로 붙잡지 않는다.
  const holding = shallowRef<Holder>()
  const held = ref<CanvasEntry[]>([])

  const views = reactive(new Map<string, CanvasView>())
  const windowView = ref<CanvasView>('current')
  const windowOpen = ref(false)
  const mode = ref<ScreenState['viewMode']>('columns')
  const cells = shallowRef<readonly OpenCell[]>([])
  const current = ref<string>()
  // 닫힌 cell 은 workspace 목록에서 빠져 이름을 구할 수 없으므로, 빠지기 직전의 이름을 기억해 둔다.
  const closed = reactive(new Map<string, OpenCell>())
  // 고정한 workspace 의 cell 이 모두 닫히거나 다른 workspace 로 옮겨지면 `choices` 에 그 workspace 의 cell 이 없어 이름을
  // 구할 수 없으므로, 이름을 따로 기억해 둔다.
  const workspaceNames = reactive(new Map<string, string>())
  const panels = new Map<string, { scope: EffectScope; panel: ReturnType<typeof cellPanel> }>()

  /** 열린 cell 과 선택된 cell 이 바뀔 때마다 부른다. */
  function sync(next: readonly OpenCell[], selected?: string): void {
    const ids = new Set(next.map((c) => c.id))
    for (const c of cells.value) if (!ids.has(c.id)) closed.set(c.id, c)
    for (const id of ids) closed.delete(id)
    for (const c of next) workspaceNames.set(c.group, c.name.workspace)
    for (const [id, { scope }] of panels) {
      if (ids.has(id)) continue
      scope.stop()
      panels.delete(id)
      views.delete(id)
      if (holding.value?.cell === id) unhold()
    }
    // `App.vue` 의 watch 는 다른 cell 을 고르거나 cell 이름만 바뀌어도 `sync` 를 부른다. 목록이 그대로이면 `cells` 를 바꾸지 않는다. 바꾸면 `cells` 를 읽는 `choices` 와 드롭다운이 다시 그려지기 때문이다.
    if (JSON.stringify(next) !== JSON.stringify(cells.value)) cells.value = next
    current.value = selected
  }

  function cellOf(cell: string | undefined): OpenCell | undefined {
    if (cell === undefined) return undefined
    return cells.value.find((c) => c.id === cell) ?? closed.get(cell)
  }

  const viewOf = (cell: string): CanvasView => views.get(cell) ?? { cell }

  // `cell` 은 Canvas 가 붙은 cell 이고, 창 Canvas 면 없다.
  function targetOf(v: CanvasView, cell: string | undefined): Target {
    if (v === 'current') return current.value === undefined ? undefined : { cell: current.value }
    if (v !== 'workspace') return v
    const workspace = cellOf(cell ?? current.value)?.group
    return workspace === undefined ? undefined : { workspace }
  }

  function inTarget(t: Target, entry: CanvasEntry): boolean {
    if (t === undefined) return false
    if (t === 'all') return true
    return 'cell' in t ? entry.cell === t.cell : cellOf(entry.cell)?.group === t.workspace
  }

  // 같은 문서가 강조를 기다리는 동안 다시 오면, 늦게 끝난 앞 것이 새 것을 덮지 않게 마지막으로 온 것만 넣는다.
  const waiting = new Map<string, CanvasEntry>()

  // 코드 문서는 강조를 잠깐 기다렸다 넣는다. 강조가 제때 오면 색 없는 글자를 그렸다가 색을 입히는 깜빡임 없이 처음부터
  // 색 입힌 화면을 그린다.
  function put(item: CanvasItem): void {
    const entry = toEntry(item, now())
    const code = codeBodyOf(entry)
    if (!code) {
      waiting.delete(entry.key)
      return show(entry)
    }
    waiting.set(entry.key, entry)
    void code.ready(CODE_WAIT_MS).then(() => {
      if (waiting.get(entry.key) !== entry) return
      waiting.delete(entry.key)
      show(entry)
    })
  }

  // Canvas 의 보기(`viewOf`·`windowView`)에 드는 문서가 오면 그 Canvas 만 연다. 보기에 들지 않는 Canvas 를 열어도 그 문서는
  // 보이지 않고 터미널 영역만 좁아지기 때문이다.
  // cell Canvas 는 single 에서도 열어 두어, columns 로 가면 열려 보이게 한다. 창 Canvas 는 single 에서만 연다. columns 에서
  // 열면 사용자가 닫아 둔 창 Canvas 가 single 로 돌아왔을 때 열려 있기 때문이다.
  // 같은 문서가 먼저 쌓여 있으면 뒤의 것도 쌓는다. 따로 넣으면 앞 것이 놓일 때 뒤의 것을 덮기 때문이다.
  function show(entry: CanvasEntry): void {
    for (const c of cells.value)
      if (inTarget(targetOf(viewOf(c.id), c.id), entry)) opener.setOpen(c.id, true)
    if (mode.value === 'single' && inTarget(targetOf(windowView.value, undefined), entry))
      windowOpen.value = true
    const h = holding.value
    if (h?.inView(entry) || held.value.some((d) => d.key === entry.key)) held.value.push(entry)
    else place(entry)
  }

  function flush(): void {
    for (const entry of held.value.splice(0)) place(entry)
  }

  function unhold(): void {
    holding.value = undefined
    flush()
  }

  // 다른 Canvas 를 붙잡으면 앞 Canvas 가 쌓은 문서를 먼저 목록에 넣는다. 그러지 않으면 앞 Canvas 의 보기에 드는 문서가 쌓인
  // 채 남기 때문이다. 붙잡기를 푸는 요청은 지금 붙잡은 Canvas 에서 온 것만 받는다. 앞 Canvas 의 mouseleave 가 다음 Canvas 의
  // mouseenter 보다 늦게 와도 새로 붙잡은 Canvas 를 풀지 않기 위해서다.
  function hold(h: Holder, on: boolean): void {
    if (!on) {
      if (holding.value === h) unhold()
      return
    }
    if (holding.value !== undefined && holding.value !== h) unhold()
    if (h.isOpen()) holding.value = h
  }

  // 닫으면서 쌓인 문서는 목록에 넣기만 하고 Canvas 는 열지 않는다. put 처럼 열면 닫은 Canvas 가 바로 다시 열리기 때문이다.
  function setOpen(h: Holder, on: boolean): void {
    if (!on && holding.value === h) unhold()
    h.setOpen(on)
  }

  function place(entry: CanvasEntry): void {
    const replaced = placeIn(docs.value, entry)
    if (replaced) release(replaced)
    else expanded.add(entry.key)
  }

  /**
   * 강조를 기다리거나 붙잡혀 아직 목록에 넣지 않은 문서까지 넣은 뒤의 목록이다. 넣을 때와 같은 규칙으로 겹치므로 같은
   * 문서는 한 번만, 마지막으로 온 것으로 든다.
   */
  function entries(): CanvasEntry[] {
    const list = [...docs.value]
    for (const entry of [...held.value, ...waiting.values()]) placeIn(list, entry)
    return list
  }

  /**
   * 패널의 삭제 버튼은 보이는 카드만 지운다. 붙잡혀 쌓인 같은 문서는 사용자가 아직 보지 못한 새 문서이므로, 놓을 때 새 문서처럼
   * 든다. 지운 문서가 있었으면 true 를 돌려준다.
   */
  function remove(key: string): boolean {
    const i = docs.value.findIndex((d) => d.key === key)
    if (i === -1) return false
    release(docs.value[i])
    docs.value.splice(i, 1)
    expanded.delete(key)
    zooms.delete(key)
    return true
  }

  /**
   * `canvas.remove` 요청이 부른다. 목록의 문서와 함께, 붙잡혀 쌓였거나 강조를 기다리는 같은 key 의 문서도 지운다. 남기면 쌓인
   * 것을 놓거나 강조가 끝날 때 지운 문서가 다시 들기 때문이다. 지운 문서가 있었으면 true 를 돌려준다. 계약은
   * `docs/contracts/cell-and-window-requests.md` 의 remove 절에 있다.
   */
  function discard(key: string): boolean {
    const kept: CanvasEntry[] = []
    for (const e of held.value) {
      if (e.key === key) release(e)
      else kept.push(e)
    }
    const inHeld = kept.length < held.value.length
    if (inHeld) held.value = kept
    const inWaiting = waiting.delete(key)
    return remove(key) || inHeld || inWaiting
  }

  function expand(key: string, on: boolean): void {
    if (on) expanded.add(key)
    else expanded.delete(key)
  }

  const shared = {
    expanded: readonly(expanded),
    expand,
    remove,
    flush,
    zoomOf: (key: string): number => zooms.get(key) ?? 1,
    setZoom: (key: string, scale: number): void => void zooms.set(key, scale),
    nameOf: (cell: string | undefined): CellName | undefined => cellOf(cell)?.name,
    isClosed: (cell: string): boolean => closed.has(cell)
  }

  type Spec<C extends string | undefined> = {
    cell: C
    view(): CanvasView
    choose(v: CanvasView): void
    isOpen(): boolean
    setOpen(on: boolean): void
  }

  function makePanel<C extends string | undefined>(spec: Spec<C>) {
    const { cell } = spec
    const view = computed(spec.view)
    const target = computed(() => targetOf(view.value, cell))
    const inView = (entry: CanvasEntry): boolean => inTarget(target.value, entry)
    const holder: Holder = { cell, inView, isOpen: spec.isOpen, setOpen: spec.setOpen }

    /**
     * 보기가 고른 cell 의 id. cell 보기가 아니면 null, 창 Canvas 의 「Current cell」 인데 선택된 cell 이 없으면 undefined 다.
     */
    const viewCell = computed((): string | null | undefined => {
      const t = target.value
      if (typeof t === 'object' && 'cell' in t) return t.cell
      return view.value === 'current' ? undefined : null
    })

    /** 보기가 고른 workspace 의 id. workspace 보기가 아니면 null, 따라갈 cell 을 모르면 undefined 다. */
    const viewWorkspace = computed((): string | null | undefined => {
      const t = target.value
      if (typeof t === 'object' && 'workspace' in t) return t.workspace
      return view.value === 'workspace' ? undefined : null
    })

    // 고른 닫힌 cell 은 문서가 모두 지워져도 남긴다. 빠지면 드롭다운에 체크된 항목이 없어지기 때문이다. cell Canvas 가 붙은
    // cell 은 「This cell」 로 고르므로 넣지 않는다.
    const choices = computed((): ChoiceGroup[] => {
      const groups = groupChoices([
        ...cells.value.filter((c) => c.id !== cell).map((c) => ({ ...c, closed: false })),
        ...[...closed.values()]
          .filter((c) => c.id === viewCell.value || docs.value.some((d) => d.cell === c.id))
          .map((c) => ({ ...c, closed: true }))
      ])
      // 고정한 workspace 의 그룹이 없으면(cell 이 모두 닫혔거나 다른 workspace 로 옮겨졌으면) 빈 `ChoiceGroup` 으로
      // 남긴다. 빠지면 드롭다운에 체크된 항목이 없어지기 때문이다.
      const fixed = view.value === 'workspace' ? null : viewWorkspace.value
      const name = typeof fixed === 'string' ? workspaceNames.get(fixed) : undefined
      if (typeof fixed === 'string' && name !== undefined && !groups.some((g) => g.id === fixed))
        groups.push({ id: fixed, workspace: name, cells: [] })
      return groups
    })

    return {
      ...shared,
      cell,
      open: computed(spec.isOpen),
      shown: computed(() => docs.value.filter(inView)),
      held: computed(() => held.value.filter(inView).length),
      view,
      viewCell,
      viewWorkspace,
      self: computed(() => cell !== undefined && viewCell.value === cell),
      workspaceName: computed((): string | undefined => {
        const ws = viewWorkspace.value
        return typeof ws === 'string' ? workspaceNames.get(ws) : undefined
      }),
      // 거르는 대상이 같은 보기는 같은 key 다. 따라가는 `'workspace'` 는 지금 따라간 workspace 의 key 를 쓴다.
      shownKey: computed((): string =>
        target.value === undefined ? viewKey(view.value) : viewKey(target.value)
      ),
      choices,
      choose: spec.choose,
      hold: (on: boolean): void => hold(holder, on),
      expandAll: (): void => docs.value.filter(inView).forEach((d) => expanded.add(d.key)),
      collapseAll: (): void => docs.value.filter(inView).forEach((d) => expanded.delete(d.key)),
      close: (): void => setOpen(holder, false),
      toggle: (): void => setOpen(holder, !spec.isOpen())
    }
  }

  function cellPanel(cell: string) {
    return makePanel({
      cell,
      view: () => viewOf(cell),
      choose: (v) => void views.set(cell, v),
      isOpen: () => opener.isOpen(cell),
      setOpen: (on) => opener.setOpen(cell, on)
    })
  }

  /** cell 에 붙은 Canvas. cell 마다 한 번 만들어, 그 cell 이 닫힐 때까지 같은 것을 돌려준다. */
  function of(cell: string): ReturnType<typeof cellPanel> {
    let p = panels.get(cell)
    if (!p) {
      const scope = effectScope(true)
      p = { scope, panel: scope.run(() => cellPanel(cell))! }
      panels.set(cell, p)
    }
    return p.panel
  }

  const windowPanel = makePanel({
    cell: undefined,
    view: () => windowView.value,
    choose: (v) => void (windowView.value = v),
    isOpen: () => windowOpen.value,
    setOpen: (on) => void (windowOpen.value = on)
  })

  return {
    ...shared,
    docs: readonly(docs),
    knows: (cell: string): boolean => cellOf(cell) !== undefined,
    entries,
    discard,
    sync,
    put,
    of,
    window: windowPanel,
    setMode: (m: ScreenState['viewMode']): void => void (mode.value = m),
    active: computed(() => {
      if (mode.value === 'single') return windowPanel
      return current.value === undefined ? undefined : of(current.value)
    })
  }
}

type Target = 'all' | { cell: string } | { workspace: string } | undefined

type Holder = {
  cell: string | undefined
  inView(entry: CanvasEntry): boolean
  isOpen(): boolean
  setOpen(on: boolean): void
}

/**
 * `entry` 를 `list` 에 넣는다. 같은 문서가 있으면 그 자리에서 바꾸고 바뀐 문서를 돌려준다. 바뀐 문서는 위로 올리지 않는다.
 * 올리면 보낸 쪽이 문서를 고칠 때마다 목록 순서가 바뀌기 때문이다.
 */
function placeIn(list: CanvasEntry[], entry: CanvasEntry): CanvasEntry | undefined {
  const i = list.findIndex((d) => d.key === entry.key)
  if (i === -1) {
    list.unshift(entry)
    return undefined
  }
  const replaced = list[i]
  list[i] = entry
  return replaced
}

function release(entry: CanvasEntry): void {
  if (entry.kind === 'image') URL.revokeObjectURL(entry.url)
}

// 렌더한 HTML 은 문서마다 담아 두어, 카드를 접었다 펴거나 보기를 바꿔 본문을 다시 그릴 때 렌더하지 않는다. 같은 id 로
// 다시 오면 새 entry 라 새로 렌더한다. reactive 한 목록에 넣으면 Vue 가 토큰까지 proxy 로 감싸므로 entry 밖에 둔다.
const bodies = new WeakMap<CanvasEntry, MarkdownBody>()
const codeBodies = new WeakMap<CanvasEntry, CodeBody>()
const sources = new WeakMap<CanvasEntry, DocSource>()
const diagrams = new WeakSet<CanvasEntry>()

export const CODE_WAIT_MS = 100

export function bodyOf(entry: CanvasEntry): MarkdownBody | undefined {
  return bodies.get(toRaw(entry))
}

export function codeBodyOf(entry: CanvasEntry): CodeBody | undefined {
  return codeBodies.get(toRaw(entry))
}

export function sourceOf(entry: CanvasEntry): DocSource | undefined {
  return sources.get(toRaw(entry))
}

/** 이미지 문서는 제목 줄에서 복사하지 않는다. 그림 복사는 확대·축소 막대(`zoomBox.ts`)가 맡는다. */
export function canCopy(entry: CanvasEntry): boolean {
  const source = sourceOf(entry)
  return source !== undefined && 'text' in source
}

/**
 * 제목 줄의 글자 배율 버튼을 둘 문서인가. 이미지 문서와 mermaid 파일 문서는 내용이 그림뿐이라 글자 배율을 따르지 않는다.
 * 그 크기는 그림의 zoom bar(`zoomBox.ts`)가 맡는다.
 */
export function canZoomText(entry: CanvasEntry): boolean {
  return entry.kind !== 'image' && !diagrams.has(toRaw(entry))
}

export async function copyOf(
  entry: CanvasEntry
): Promise<{ text: string; html?: string } | undefined> {
  const source = sourceOf(entry)
  if (!source || !('text' in source)) return undefined
  const body = source.rich ? bodyOf(entry) : undefined
  return body ? { text: source.text, html: await fullHtml(body) } : { text: source.text }
}

export async function fileOf(
  entry: CanvasEntry
): Promise<{ name: string; data: string | Uint8Array } | undefined> {
  const source = sourceOf(entry)
  if (!source) return undefined
  const data = 'text' in source ? source.text : new Uint8Array(await source.blob.arrayBuffer())
  return { name: source.name, data }
}

function toEntry(item: CanvasItem, at: number): CanvasEntry {
  const owner: CanvasOwner & { key: string; path?: string } = {
    key: docKey(item.id, item.cell),
    ...(item.path === undefined ? {} : { path: item.path }),
    ...(item.pty === undefined ? {} : { pty: item.pty }),
    ...(item.cell === undefined ? {} : { cell: item.cell })
  }
  if (item.kind === 'markdown') {
    const { heading, parts } = prepareMarkdown(item.text)
    const title = item.title || heading || (item.path && fileName(item.path)) || 'Markdown'
    const entry: CanvasEntry = { id: item.id, kind: 'markdown', title, at, ...owner }
    bodies.set(entry, new MarkdownBody(parts))
    sources.set(entry, docSource(item, heading))
    if (item.path && isMermaidPath(item.path)) diagrams.add(entry)
    return entry
  }
  if (item.kind === 'code') {
    const title = item.title || item.name
    const entry: CanvasEntry = {
      id: item.id,
      kind: 'code',
      title,
      at,
      ...(item.line === undefined ? {} : { line: item.line }),
      ...owner
    }
    codeBodies.set(entry, new CodeBody(item.text, item.name, item.line))
    sources.set(entry, docSource(item))
    return entry
  }
  const blob = new Blob([item.bytes as BlobPart], { type: item.mime })
  const url = URL.createObjectURL(blob)
  const entry: CanvasEntry = {
    id: item.id,
    kind: 'image',
    title: item.title || item.name,
    at,
    url,
    name: item.name,
    ...owner
  }
  sources.set(entry, { name: saveName(item), blob })
  return entry
}

export function clockTime(at: number): string {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
