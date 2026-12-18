import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Layout } from './layout'
import { createSizeFlash, SIZE_FLASH_MS } from './sizeFlash'

const layout: Layout = { pane: 1 }

describe('createSizeFlash', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('show 한 cell 에만 띄우고, 시간이 지나면 지운다', () => {
    const f = createSizeFlash()
    expect(f.shows(1, layout)).toBe(false)
    f.show(1, layout)
    expect([f.shows(1, layout), f.shows(2, layout)]).toEqual([true, false])
    vi.advanceTimersByTime(SIZE_FLASH_MS - 1)
    expect(f.shows(1, layout)).toBe(true)
    vi.advanceTimersByTime(1)
    expect(f.shows(1, layout)).toBe(false)
  })

  it('떠 있는 동안 다시 show 하면 그때부터 다시 센다', () => {
    const f = createSizeFlash()
    f.show(1, layout)
    vi.advanceTimersByTime(SIZE_FLASH_MS - 1)
    f.show(1, layout)
    vi.advanceTimersByTime(SIZE_FLASH_MS - 1)
    expect(f.shows(1, layout)).toBe(true)
    vi.advanceTimersByTime(1)
    expect(f.shows(1, layout)).toBe(false)
  })

  it('다른 cell 을 show 하면 앞 cell 은 바로 지운다', () => {
    const f = createSizeFlash()
    f.show(1, layout)
    f.show(2, layout)
    expect([f.shows(1, layout), f.shows(2, layout)]).toEqual([false, true])
  })

  it('떠 있는 동안 layout 이 바뀌면 지운다', () => {
    const f = createSizeFlash()
    f.show(1, layout)
    expect(f.shows(1, { pane: 1 })).toBe(false)
  })
})
