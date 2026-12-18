import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearCols, removePane, splitPane, type Layout } from './layout'
import { createSizeFlash, SIZE_FLASH_MS } from './sizeFlash'

const layout: Layout = { pane: 1 }
const other: Layout = { pane: 1 }

describe('createSizeFlash', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('show 한 layout 에만 띄우고, 시간이 지나면 지운다', () => {
    const f = createSizeFlash()
    expect([f.shows(layout), f.shows(null)]).toEqual([false, false])
    f.show(layout)
    expect([f.shows(layout), f.shows(other)]).toEqual([true, false])
    vi.advanceTimersByTime(SIZE_FLASH_MS - 1)
    expect(f.shows(layout)).toBe(true)
    vi.advanceTimersByTime(1)
    expect(f.shows(layout)).toBe(false)
  })

  it('떠 있는 동안 다시 show 하면 그때부터 다시 센다', () => {
    const f = createSizeFlash()
    f.show(layout)
    vi.advanceTimersByTime(SIZE_FLASH_MS - 1)
    f.show(layout)
    vi.advanceTimersByTime(SIZE_FLASH_MS - 1)
    expect(f.shows(layout)).toBe(true)
    vi.advanceTimersByTime(1)
    expect(f.shows(layout)).toBe(false)
  })

  it('다른 layout 을 show 하면 앞의 것은 바로 지운다', () => {
    const f = createSizeFlash()
    f.show(layout)
    f.show(other)
    expect([f.shows(layout), f.shows(other)]).toEqual([false, true])
  })

  it('떠 있는 동안 pane 을 나누거나 닫으면 지우고, 폭 명령이 지울 열 수가 없으면 그대로 둔다', () => {
    const f = createSizeFlash()
    const two = splitPane(layout, 1, 2, 'right')
    f.show(two)
    expect(f.shows(splitPane(two, 2, 3, 'down'))).toBe(false)
    expect(f.shows(removePane(two, 2)!.layout)).toBe(false)
    expect(f.shows(clearCols(two))).toBe(true)
  })
})
