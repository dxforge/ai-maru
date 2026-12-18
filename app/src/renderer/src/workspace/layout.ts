import { panes, type Layout, type SplitDirection } from '../../../shared/layout'

export { panes }
export type { Layout, SplitDirection }
export type FocusDirection = 'left' | 'right' | 'up' | 'down'

export type Rect = { x: number; y: number; w: number; h: number }

/**
 * 좌우로 나눈 폭을 `even` 은 그 방향으로 늘어선 항목(pane 하나, 또는 다른 방향으로 나눈 부분 하나)의 몫(`weight`)
 * 비율로 나눈다. `{ cols }` 는 columns 보기로, pane 마다 열 수(pane 의 `cols`, 없으면 `{ cols }` 의
 * 값)로 폭을 정한다. 위아래로 나눈 높이는 두 값 모두 몫 비율로 나눈다.
 */
export type Widths = 'even' | { cols: number }

export type Split = Extract<Layout, { split: SplitDirection }>

export function withoutWeight(layout: Layout): Layout {
  if (layout.weight === undefined) return layout
  const copy = { ...layout }
  delete copy.weight
  return copy
}

export function withoutCols(layout: Layout): Layout {
  if ('split' in layout || layout.cols === undefined) return layout
  const copy = { ...layout }
  delete copy.cols
  return copy
}

/**
 * `createSizeFlash`(`sizeFlash.ts`)가 `layout` 이 같은 객체인지로 표시를 유지할지 정하므로, 크기를 되돌리는 함수는 바뀐
 * 것이 없을 때 새 객체를 만들지 않아야 한다.
 */
export function withChildren(node: Split, first: Layout, second: Layout): Split {
  return first === node.first && second === node.second ? node : { ...node, first, second }
}

function withWeight(layout: Layout, weight: number | undefined): Layout {
  return weight === undefined ? withoutWeight(layout) : { ...layout, weight }
}

/**
 * 줄 `root` 의 크기를 지운다 — 항목의 몫과, 좌우 줄이면 항목 안 pane 의 열 수. 항목 안쪽의 다른 방향 나눔의 몫은
 * 그대로 둔다.
 * `root` 의 몫은 바깥 줄의 것이라 남긴다.
 */
function resetLine(root: Split): Split {
  const reset = (node: Layout): Layout => {
    const bare = withoutWeight(node)
    if ('split' in bare && bare.split === root.split) {
      return { ...bare, first: reset(bare.first), second: reset(bare.second) }
    }
    return root.split === 'right' ? clearCols(bare) : bare
  }
  return { ...root, first: reset(root.first), second: reset(root.second) }
}

const isItemOf = (root: Split, pane: number): boolean =>
  line(root, root.split).some((item) => 'pane' in item && item.pane === pane)

/**
 * `target` 을 나눈다. `target` 이 든 줄과 같은 방향이면 그 줄에 항목이 늘어 줄의 크기를 지운다. 다른 방향이면 `target`
 * 의 몫을 새 나눔 노드가 이어받아 줄은 그대로다.
 */
export function splitPane(
  layout: Layout,
  target: number,
  pane: number,
  split: SplitDirection,
  outer?: SplitDirection
): Layout {
  if ('pane' in layout) {
    if (layout.pane !== target) return layout
    return withWeight({ split, first: withoutWeight(layout), second: { pane } }, layout.weight)
  }
  const first = splitPane(layout.first, target, pane, split, layout.split)
  const second = splitPane(layout.second, target, pane, split, layout.split)
  if (first === layout.first && second === layout.second) return layout
  const next = { ...layout, first, second }
  return layout.split !== outer && layout.split === split && isItemOf(layout, target)
    ? resetLine(next)
    : next
}

export function splitRoot(layout: Layout, pane: number, split: SplitDirection): Layout {
  const next: Split = { split, first: withoutWeight(layout), second: { pane } }
  return 'split' in layout && layout.split === split ? resetLine(next) : next
}

export function atRightEnd(layout: Layout | null, pane: number): Layout {
  return layout ? splitRoot(layout, pane, 'right') : { pane }
}

/** `from` 이 배치에 없으면(background pane) 그 옆이 아니라 cell 전체를 나눈다. */
export function splitsWhole(layout: Layout, from: number, full: boolean): boolean {
  return full || !panes(layout).includes(from)
}

type Removed = { layout: Layout; next: number; lineChanged: boolean }

/**
 * `outer` 는 `layout` 이 든 줄의 방향이다. `lineChanged` 는 그 줄의 항목 수가 바뀌어 줄의 크기를 지워야 한다는 뜻이다.
 */
function remove(layout: Layout, target: number, outer?: SplitDirection): Removed | null {
  if ('pane' in layout) return null
  const { first, second, split } = layout
  const sibling =
    'pane' in first && first.pane === target
      ? second
      : 'pane' in second && second.pane === target
        ? first
        : undefined
  if (sibling) {
    const lineChanged = split === outer || ('split' in sibling && sibling.split === outer)
    // 형제가 같은 방향으로 나눈 것이면 그 나눔은 지운 pane 과 한 줄이었다.
    const rest = 'split' in sibling && sibling.split === split ? resetLine(sibling) : sibling
    return { layout: withWeight(rest, layout.weight), next: panes(sibling)[0], lineChanged }
  }
  for (const side of ['first', 'second'] as const) {
    const r = remove(layout[side], target, split)
    if (!r) continue
    const next: Split = { ...layout, [side]: r.layout }
    if (!r.lineChanged || split === outer) return { ...r, layout: next }
    return { layout: resetLine(next), next: r.next, lineChanged: false }
  }
  return null
}

/** 지운 pane 이 든 줄은 크기를 지운다. 그 줄이 없어지면 남은 쪽이 그 자리의 몫을 잇는다. */
export function removePane(
  layout: Layout,
  target: number
): { layout: Layout; next: number } | null {
  const r = remove(layout, target)
  return r && { layout: withoutWeight(r.layout), next: r.next }
}

export function clearCols(layout: Layout): Layout {
  if ('pane' in layout) return withoutCols(layout)
  return withChildren(layout, clearCols(layout.first), clearCols(layout.second))
}

export function sameShape(a: Layout, b: Layout): boolean {
  if ('pane' in a || 'pane' in b) return 'pane' in a && 'pane' in b && a.pane === b.pane
  return a.split === b.split && sameShape(a.first, b.first) && sameShape(a.second, b.second)
}

export function line(layout: Layout, split: SplitDirection): Layout[] {
  if ('pane' in layout || layout.split !== split) return [layout]
  return [...line(layout.first, split), ...line(layout.second, split)]
}

/**
 * columns 보기에서 `layout` 이 받는 열 수. 좌우는 더하고 위아래는 큰 쪽이다. 글자 칸 폭을 모를 때와 비율(`rects`)에
 * 쓴다 — px 폭은 `naturalWidth`(`grid.ts`)가 pane 마다 여백을 더해 잰다.
 */
export function naturalCols(layout: Layout, cols: number): number {
  if ('pane' in layout) return layout.cols ?? cols
  const [a, b] = [naturalCols(layout.first, cols), naturalCols(layout.second, cols)]
  return layout.split === 'right' ? a + b : Math.max(a, b)
}

export function weight(part: Layout, split: SplitDirection, widths: Widths): number {
  if (split === 'right' && widths !== 'even') return naturalCols(part, widths.cols)
  return line(part, split).reduce((sum, item) => sum + (item.weight ?? 1), 0)
}

function share(layout: Extract<Layout, { split: SplitDirection }>, widths: Widths): number {
  const { split } = layout
  const first = weight(layout.first, split, widths)
  return first / (first + weight(layout.second, split, widths))
}

/**
 * cell 을 0..1 로 둔 pane 상자. columns 보기의 좌우는 `snapRects`(`grid.ts`)처럼 항목마다 열 수만큼 주고, 줄의 마지막
 * 항목이 남는 폭을 채운다 — 줄마다 열 수가 다르면 좁은 줄의 마지막 pane 이 넓어진다.
 */
export function rects(
  layout: Layout,
  widths: Widths = 'even',
  at: Rect = { x: 0, y: 0, w: 1, h: 1 },
  perCol = widths === 'even' ? 0 : at.w / naturalCols(layout, widths.cols)
): Map<number, Rect> {
  if ('pane' in layout) return new Map([[layout.pane, at]])
  if (layout.split === 'right' && widths !== 'even') {
    const parts = line(layout, 'right')
    const out = new Map<number, Rect>()
    let x = at.x
    parts.forEach((part, i) => {
      const w = i === parts.length - 1 ? at.x + at.w - x : naturalCols(part, widths.cols) * perCol
      for (const entry of rects(part, widths, { ...at, x, w }, perCol)) out.set(...entry)
      x += w
    })
    return out
  }
  const [along, length] = layout.split === 'right' ? (['x', 'w'] as const) : (['y', 'h'] as const)
  const n = at[length] * share(layout, widths)
  const a = { ...at, [length]: n }
  const b = { ...at, [along]: at[along] + n, [length]: at[length] - n }
  return new Map([
    ...rects(layout.first, widths, a, perCol),
    ...rects(layout.second, widths, b, perCol)
  ])
}

export type Edges = { left: boolean; top: boolean; right: boolean; bottom: boolean }

/** `rects` 의 상자 `r` 이 cell 의 어느 가장자리에 닿는지. */
export function edgesOf(r: Rect): Edges {
  return {
    left: r.x < EPSILON,
    top: r.y < EPSILON,
    right: r.x + r.w > 1 - EPSILON,
    bottom: r.y + r.h > 1 - EPSILON
  }
}

export const EPSILON = 1e-9

export function neighbor(
  layout: Layout,
  from: number,
  dir: FocusDirection,
  widths: Widths = 'even'
): number | undefined {
  const all = rects(layout, widths)
  const cur = all.get(from)
  if (!cur) return undefined
  const [along, length, across, width] =
    dir === 'left' || dir === 'right'
      ? (['x', 'w', 'y', 'h'] as const)
      : (['y', 'h', 'x', 'w'] as const)
  const forward = dir === 'right' || dir === 'down'
  let best: { pane: number; overlap: number } | undefined
  for (const [pane, r] of all) {
    const gap = forward
      ? r[along] - (cur[along] + cur[length])
      : cur[along] - (r[along] + r[length])
    if (Math.abs(gap) > EPSILON) continue
    const overlap =
      Math.min(r[across] + r[width], cur[across] + cur[width]) - Math.max(r[across], cur[across])
    if (overlap > EPSILON && (!best || overlap > best.overlap + EPSILON)) best = { pane, overlap }
  }
  return best?.pane
}

/**
 * 저장할 때 background pane 의 잎을 트리 오른쪽 끝에 하나씩 붙인다. 보이는 줄의 크기는 지우지 않는다. `withoutLeaves` 로
 * 그 잎을 빼면 원래 트리로 돌아간다.
 */
export function appendLeaves(layout: Layout | null, keys: readonly number[]): Layout | null {
  return keys.reduce<Layout | null>(
    (l, pane) => (l ? { split: 'right', first: l, second: { pane } } : { pane }),
    layout
  )
}

export function withoutLeaves(layout: Layout, keys: ReadonlySet<number>): Layout | null {
  if ('pane' in layout) return keys.has(layout.pane) ? null : layout
  const first = withoutLeaves(layout.first, keys)
  const second = withoutLeaves(layout.second, keys)
  if (first && second) return withChildren(layout, first, second)
  const rest = first ?? second
  return rest && layout.weight !== undefined ? { ...rest, weight: layout.weight } : rest
}
