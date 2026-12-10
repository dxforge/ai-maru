import { describe, expect, it } from 'vitest'
import { PANE_MAX_COLS } from '../../../shared/layout'
import {
  canvasGrip,
  canvasWidthOf,
  draggedCanvasWidth,
  columnsCanvasRoom,
  columnWidth,
  fitCols,
  paneCells,
  paneColsOf,
  stepPaneCols,
  stepPaneColsOverride,
  visiblePaneCols
} from './columns'

const CELL_WIDTHS = [7.82666, 7.8, 7.5, 8, 8.4296875, 9, 10.83]

describe('fitCols', () => {
  it('pane 폭에서 왼쪽 여백 4px 와 스크롤바 8px 를 뺀 폭에 들어가는 열 수다', () => {
    expect(fitCols(720, 7.82666)).toBe(90)
    expect(fitCols(12 + 80 * 9, 9)).toBe(80)
    expect(fitCols(12 + 80 * 9 - 0.01, 9)).toBe(79)
  })

  it('여백과 스크롤바보다 좁으면 0 이다', () => {
    expect(fitCols(10, 9)).toBe(0)
  })
})

describe('visiblePaneCols', () => {
  it('터미널 영역에서 열린 Canvas 폭을 뺀 폭에 들어가는 열 수다', () => {
    expect(visiblePaneCols(12 + 120 * 9, 0, 9)).toBe(120)
    expect(visiblePaneCols(12 + 120 * 9, 40 * 9, 9)).toBe(80)
  })

  it('Canvas 가 영역보다 넓으면 0 이고, 넓은 영역에서도 PANE_MAX_COLS 를 넘지 않는다', () => {
    expect(visiblePaneCols(300, 400, 9)).toBe(0)
    expect(visiblePaneCols(100_000, 0, 9)).toBe(PANE_MAX_COLS)
  })
})

describe('columnWidth', () => {
  it('열 수 × 글자 칸 폭에 왼쪽 여백 4px 와 스크롤바 8px 를 더하고, 글자 칸 폭의 배수로 올린다', () => {
    expect(columnWidth(80, 9)).toBe(738)
    expect(columnWidth(80, 7.8)).toBeCloseTo(639.6)
    expect(columnWidth(80, 6)).toBe(492)
  })

  it('글자 칸 폭을 모르면 0 이다', () => {
    expect(columnWidth(80, 0)).toBe(0)
  })

  it('그 폭을 다시 열 수로 세어도 같은 열 수다', () => {
    const cells = [...CELL_WIDTHS, ...Array.from({ length: 1600 }, (_, i) => 4 + i / 100)]
    for (const cell of cells)
      for (const cols of [20, 80, 110, 144, 500])
        expect(fitCols(columnWidth(cols, cell), cell)).toBe(cols)
  })

  it('글자 칸 폭의 배수다', () => {
    for (const cell of CELL_WIDTHS)
      for (const cols of [20, 80, 110, 144, 500]) {
        const n = columnWidth(cols, cell) / cell
        expect(n).toBeCloseTo(Math.round(n), 9)
      }
  })

  it('pane 여럿의 폭에서는 늘어선 pane 들의 여백·스크롤바 자리까지 열로 센다', () => {
    expect(fitCols(2 * columnWidth(80, 8), 8)).toBe(162)
    expect(fitCols(3 * columnWidth(80, 6), 6)).toBe(244)
  })
})

describe('paneCells', () => {
  it('열 수에 여백·스크롤바가 들어가는 글자 칸 수를 더한다', () => {
    expect(paneCells(20, 9)).toBe(22)
    expect(paneCells(20, 7.8)).toBe(22)
  })

  it('여백과 스크롤바가 글자 칸의 배수면 그 수만큼만 더한다', () => {
    expect(paneCells(20, 4)).toBe(23)
    expect(paneCells(20, 6)).toBe(22)
  })

  it('글자 칸 폭을 모르면 0 이다', () => {
    expect(paneCells(20, 0)).toBe(0)
  })
})

describe('paneColsOf', () => {
  it('바꾼 값이 있으면 그 값, 없으면 설정값이다', () => {
    expect(paneColsOf(120, 80)).toBe(120)
    expect(paneColsOf(undefined, 80)).toBe(80)
  })
})

describe('stepPaneColsOverride', () => {
  const layout = { columnCols: 80, columnStep: 20 }

  it('바꾼 적 없는 cell 은 설정값에서 시작한다', () => {
    expect(stepPaneColsOverride(undefined, 1, layout)).toBe(100)
    expect(stepPaneColsOverride(undefined, -1, layout)).toBe(60)
  })

  it('설정값으로 돌아오면 지운다', () => {
    expect(stepPaneColsOverride(100, -1, layout)).toBeUndefined()
    expect(stepPaneColsOverride(60, 1, layout)).toBeUndefined()
  })

  it('끝에서 더 가지 못해 그대로인 값은 남긴다', () => {
    expect(stepPaneColsOverride(500, 1, layout)).toBe(500)
    expect(stepPaneColsOverride(20, -1, layout)).toBe(20)
  })
})

describe('stepPaneCols', () => {
  it('넓히기는 지금 폭에 간격을 더하고, 좁히기는 뺀다', () => {
    expect(stepPaneCols(80, 1, 20)).toBe(100)
    expect(stepPaneCols(100, 1, 20)).toBe(120)
    expect(stepPaneCols(120, -1, 20)).toBe(100)
    expect(stepPaneCols(100, -1, 20)).toBe(80)
    expect(stepPaneCols(80, 1, 7)).toBe(87)
  })

  it('간격의 배수에서 벗어난 폭도 그 폭에서 간격만큼 바꾼다', () => {
    expect(stepPaneCols(95, 1, 20)).toBe(115)
    expect(stepPaneCols(115, 1, 20)).toBe(135)
    expect(stepPaneCols(95, -1, 20)).toBe(75)
    expect(stepPaneCols(75, -1, 20)).toBe(55)
  })

  it('다음 폭이 범위 밖이면 그대로 두어, 넓히기·좁히기가 서로를 되돌린다', () => {
    expect(stepPaneCols(30, -1, 20)).toBe(30)
    expect(stepPaneCols(490, 1, 20)).toBe(490)
    expect(stepPaneCols(20, -1, 20)).toBe(20)
    expect(stepPaneCols(500, 1, 20)).toBe(500)
    expect(stepPaneCols(40, -1, 20)).toBe(20)
    expect(stepPaneCols(480, 1, 20)).toBe(500)
    expect(stepPaneCols(20, 1, 480)).toBe(500)
    expect(stepPaneCols(21, 1, 480)).toBe(21)
  })

  it('지금 폭이 범위 밖이면 범위 쪽으로 누를 때만 가까운 끝값으로 옮긴다', () => {
    expect(stepPaneCols(600, -1, 20)).toBe(500)
    expect(stepPaneCols(600, 1, 20)).toBe(600)
    expect(stepPaneCols(10, 1, 20)).toBe(20)
    expect(stepPaneCols(10, -1, 20)).toBe(10)
  })
})

describe('canvasWidthOf', () => {
  it('끌어 정한 폭, 옛 창 하나의 Canvas 폭, pane 하나의 폭 순으로 쓴다', () => {
    expect(canvasWidthOf(300, 500, 80, 7)).toBe(300)
    expect(canvasWidthOf(undefined, 500, 80, 7)).toBe(500)
    expect(canvasWidthOf(undefined, undefined, 80, 7)).toBe(columnWidth(80, 7))
  })

  it('pane 하나의 폭이 Canvas 최소 폭보다 좁거나 글자 칸 폭을 모르면 최소 폭이다', () => {
    expect(canvasWidthOf(undefined, undefined, 20, 7)).toBe(240)
    expect(canvasWidthOf(undefined, undefined, 80, 0)).toBe(240)
  })
})

describe('canvasGrip', () => {
  it('columns 는 붙은 쪽과 상관없이 Canvas 의 오른쪽 끝을 끈다', () => {
    expect(canvasGrip(true, 'right')).toBe('right')
    expect(canvasGrip(true, 'left')).toBe('right')
  })

  it('single 은 터미널 영역과 맞닿은 끝을 끈다', () => {
    expect(canvasGrip(false, 'right')).toBe('left')
    expect(canvasGrip(false, 'left')).toBe('right')
  })
})

describe('columnsCanvasRoom', () => {
  it('cell 의 터미널 영역과 Canvas 를 합친 폭이 터미널 영역 안쪽 폭에 닿을 때까지 넓어질 수 있다', () => {
    expect(columnsCanvasRoom(1200, 600, 400)).toBe(200)
    expect(draggedCanvasWidth(400, 5000, 'right', columnsCanvasRoom(1200, 600, 400))).toBe(600)
  })

  it('이미 영역 폭을 넘었으면 더 넓어지지 않고 좁히기만 한다', () => {
    expect(columnsCanvasRoom(1200, 1000, 400)).toBe(0)
    expect(draggedCanvasWidth(400, 100, 'right', 0)).toBe(400)
    expect(draggedCanvasWidth(400, -100, 'right', 0)).toBe(300)
  })
})

describe('draggedCanvasWidth', () => {
  it('잡이가 오른쪽 끝이면 오른쪽으로, 왼쪽 끝이면 왼쪽으로 끌 때 넓어진다', () => {
    expect(draggedCanvasWidth(400, 50, 'right', undefined)).toBe(450)
    expect(draggedCanvasWidth(400, -50, 'right', undefined)).toBe(350)
    expect(draggedCanvasWidth(400, -50, 'left', undefined)).toBe(450)
    expect(draggedCanvasWidth(400, 50, 'left', undefined)).toBe(350)
  })

  it('single 은 터미널 영역이 더 줄 수 있는 폭(room)에서 멈춘다', () => {
    expect(draggedCanvasWidth(400, -300, 'left', 100)).toBe(500)
    expect(draggedCanvasWidth(400, 30, 'left', 100)).toBe(370)
  })

  it('최소 폭 아래로는 저장하지 않는다', () => {
    expect(draggedCanvasWidth(400, -300, 'right', undefined)).toBe(240)
    // 영역이 좁아 Canvas 가 최소 폭보다 좁게 보이고 터미널 영역이 더 줄 수 없을 때다.
    expect(draggedCanvasWidth(150, -10, 'left', 0)).toBe(240)
    expect(draggedCanvasWidth(150, 10, 'left', 0)).toBe(240)
  })
})
