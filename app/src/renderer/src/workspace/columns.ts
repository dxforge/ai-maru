import { PANE_MAX_COLS, PANE_MIN } from '../../../shared/layout'
import { clampCanvasWidth } from '../../../shared/screen'
import { EPSILON } from './layout'

export function stepPaneCols(cols: number, by: 1 | -1, step: number): number {
  const min = PANE_MIN.cols
  const max = PANE_MAX_COLS
  if (cols > max) return by === -1 ? max : cols
  if (cols < min) return by === 1 ? min : cols
  const next = cols + by * step
  return next < min || next > max ? cols : next
}

export function paneColsOf(paneCols: number | undefined, columnCols: number): number {
  return paneCols ?? columnCols
}

/** Widen·Narrow Cell 로 바꾼 cell 의 `paneCols`. 설정값과 같아지면 지워, 그 뒤로는 설정을 따르게 한다. */
export function stepPaneColsOverride(
  paneCols: number | undefined,
  by: 1 | -1,
  layout: { columnCols: number; columnStep: number }
): number | undefined {
  const cols = stepPaneCols(paneColsOf(paneCols, layout.columnCols), by, layout.columnStep)
  return cols === layout.columnCols ? undefined : cols
}

export const SCROLLBAR_WIDTH = 8

/** 터미널 왼쪽 여백(px). `App.vue` 가 `--pad` 로 넘기고, `TerminalView.vue` 가 그 값을 `.xterm` 의 `padding-left` 로 둔다. */
export const TERMINAL_PADDING = 4

const CHROME = TERMINAL_PADDING + SCROLLBAR_WIDTH

/** 폭 `width` 인 pane 에 들어가는 터미널 열 수. `cellWidth` 는 0 보다 크다. */
export function fitCols(width: number, cellWidth: number): number {
  return Math.max(0, Math.floor((width - CHROME) / cellWidth + EPSILON))
}

/** 터미널 `cols` 열이 들어가는 pane 의 폭을 글자 칸 수로 올린 값. 글자 칸 폭을 모르면 0 이다. */
export function paneCells(cols: number, cellWidth: number): number {
  if (cellWidth <= 0) return 0
  return Math.ceil(cols + CHROME / cellWidth - EPSILON)
}

/**
 * columns 에서 터미널 `cols` 열이 들어가는 pane 의 폭(px). 글자 칸 폭의 배수라, pane 경계에 놓인 글자 열이 위아래 pane
 * 끼리 이어진다. 글자 칸 폭을 모르면 0 이다.
 */
export function columnWidth(cols: number, cellWidth: number): number {
  return paneCells(cols, cellWidth) * cellWidth
}

export function canvasWidthOf(
  set: number | undefined,
  legacy: number | undefined,
  columnCols: number,
  cellWidth: number
): number {
  return set ?? legacy ?? clampCanvasWidth(columnWidth(columnCols, cellWidth))
}

/**
 * Canvas 의 폭 잡이 자리. `left`·`right` 는 Canvas 의 그 끝 안쪽이고, `cell` 은 cell 의 오른쪽 끝이다. columns 는 Canvas 의
 * 오른쪽 끝을 끌어 카드 폭을 바꾼다. Canvas 가 오른쪽에 붙으면 그 끝이 cell 의 오른쪽 끝이므로, cell 끝에는 이 잡이만 두고
 * 터미널 경계(`.cell-edge`)는 터미널과 Canvas 사이로 옮긴다. columns 는 경계마다 잡이를 하나만 두고, 끌면 그 경계 바로 왼쪽
 * 것을 넓힌다. pane 경계도 왼쪽 pane 을 넓히고 나머지를 미는(`pushCols`) 규칙이기 때문이다. single 은 터미널 영역과 맞닿은
 * 끝을 끈다.
 */
export function canvasGrip(columns: boolean, side: 'left' | 'right'): 'left' | 'right' | 'cell' {
  if (columns) return side === 'right' ? 'cell' : 'right'
  return side === 'left' ? 'right' : 'left'
}

/**
 * 보이는 폭이 `from` 인 Canvas 의 폭 잡이(`grip`)를 `dx` 만큼 끌었을 때 저장할 폭. `room` 은 터미널 영역이 pane 의 최소
 * 크기까지 더 줄 수 있는 폭이고, single 은 Canvas 가 `from + room` 까지 넓어지면 멈춘다. 그보다 넓게 정해도 보이는 폭은
 * 그대로라 끌어도 움직이지 않기 때문이다. 영역이 좁아 Canvas 가 최소 폭보다 좁게 보여도 최소 폭 아래로는 저장하지 않는다.
 * 저장한 폭은 columns 에서도 쓰기 때문이다.
 */
export function draggedCanvasWidth(
  from: number,
  dx: number,
  grip: 'left' | 'right' | 'cell',
  room: number | undefined
): number {
  const max = room === undefined ? Infinity : from + room
  return clampCanvasWidth(Math.min(max, from + (grip === 'left' ? -dx : dx)))
}
