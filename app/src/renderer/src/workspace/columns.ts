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

/**
 * columns 에서 pane 하나를 넓힐 수 있는 열 수. `area` 는 터미널 영역 안쪽 폭, `canvas` 는 그 cell 에 열린 Canvas 의
 * 폭(닫혔으면 0)이다. Canvas 폭을 빼는 것은 넓힌 cell 이 Canvas 와 함께 화면에 들어가게 하기 때문이다.
 */
export function visiblePaneCols(area: number, canvas: number, cellWidth: number): number {
  return Math.min(PANE_MAX_COLS, fitCols(area - canvas, cellWidth))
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
 * Canvas 의 폭 잡이가 Canvas 의 어느 끝에 있는가. columns 는 Canvas 의 오른쪽 끝을 끌어 카드 폭을 바꾼다. single 은 터미널
 * 영역과 맞닿은 끝을 끈다.
 */
export function canvasGrip(columns: boolean, side: 'left' | 'right'): 'left' | 'right' {
  return columns || side === 'left' ? 'right' : 'left'
}

/**
 * columns 에서 Canvas 가 더 넓어질 수 있는 폭. `area` 는 터미널 영역 안쪽 폭, `terminals` 는 그 cell 의 터미널 영역(`.grid`)
 * 폭, `canvas` 는 Canvas 의 보이는 폭이다. cell 의 터미널 영역과 Canvas 를 합친 폭이 `area` 를 넘지 않게 한다. `.cell-edge`
 * 로 넓힐 때의 상한(`visiblePaneCols`)과 같은 기준이다.
 */
export function columnsCanvasRoom(area: number, terminals: number, canvas: number): number {
  return Math.max(0, area - terminals - canvas)
}

/**
 * 보이는 폭이 `from` 인 Canvas 의 폭 잡이(`grip`)를 `dx` 만큼 끌었을 때 저장할 폭. `room` 은 Canvas 가 더 넓어질 수 있는
 * 폭이다. 영역이 좁아 Canvas 가 최소 폭보다 좁게 보여도 최소 폭 아래로는 저장하지 않는다. 저장한 폭은 columns 와 single 이
 * 함께 쓰기 때문이다.
 */
export function draggedCanvasWidth(
  from: number,
  dx: number,
  grip: 'left' | 'right',
  room: number | undefined
): number {
  const max = room === undefined ? Infinity : from + room
  return clampCanvasWidth(Math.min(max, from + (grip === 'right' ? dx : -dx)))
}
