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
 * cell Canvas 의 폭 잡이 자리. `right` 는 Canvas 의 오른쪽 끝 안쪽이고, `cell` 은 cell 의 오른쪽 끝이다. Canvas 의 오른쪽
 * 끝을 끌어 카드 폭을 바꾼다. Canvas 가 오른쪽에 붙으면 그 끝이 cell 의 오른쪽 끝이므로, cell 끝에는 이 잡이만 두고 터미널
 * 경계(`.cell-edge`)는 터미널과 Canvas 사이로 옮긴다. 경계마다 잡이를 하나만 두고, 끌면 그 경계 바로 왼쪽 것을 넓힌다.
 * pane 경계도 왼쪽 pane 을 넓히고 나머지를 미는(`pushCols`) 규칙이기 때문이다.
 */
export function canvasGrip(side: 'left' | 'right'): 'right' | 'cell' {
  return side === 'right' ? 'cell' : 'right'
}
