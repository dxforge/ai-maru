import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WEBGL_RETRY_DELAYS_MS, WEBGL_STABLE_MS, WebglRetry } from './webgl-retry'

describe('WebglRetry', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('실패할 때마다 다음 간격 뒤 다시 붙이고, 간격을 다 쓰면 막힌 채 남는다', () => {
    const retry = vi.fn()
    const r = new WebglRetry(retry)
    for (const [i, delay] of WEBGL_RETRY_DELAYS_MS.entries()) {
      r.failed()
      expect(r.blocked).toBe(true)
      vi.advanceTimersByTime(delay - 1)
      expect(retry).toHaveBeenCalledTimes(i)
      vi.advanceTimersByTime(1)
      expect(retry).toHaveBeenCalledTimes(i + 1)
      expect(r.blocked).toBe(false)
    }
    r.failed()
    vi.advanceTimersByTime(60_000)
    expect(retry).toHaveBeenCalledTimes(WEBGL_RETRY_DELAYS_MS.length)
    expect(r.blocked).toBe(true)
  })

  it('기다리는 동안 reset 하면 다시 붙이지 않는다', () => {
    const retry = vi.fn()
    const r = new WebglRetry(retry)
    r.failed()
    r.reset()
    expect(r.blocked).toBe(false)
    vi.advanceTimersByTime(60_000)
    expect(retry).not.toHaveBeenCalled()
  })

  it('간격을 다 쓴 뒤 reset 하면 처음 간격부터 다시 센다', () => {
    const retry = vi.fn()
    const r = new WebglRetry(retry)
    for (const delay of WEBGL_RETRY_DELAYS_MS) {
      r.failed()
      vi.advanceTimersByTime(delay)
    }
    r.failed()
    r.reset()
    r.failed()
    vi.advanceTimersByTime(WEBGL_RETRY_DELAYS_MS[0])
    expect(retry).toHaveBeenCalledTimes(WEBGL_RETRY_DELAYS_MS.length + 1)
  })

  it('다시 붙인 뒤 오래 버티면 처음 간격부터 다시 센다', () => {
    const retry = vi.fn()
    const r = new WebglRetry(retry)
    for (let i = 0; i <= WEBGL_RETRY_DELAYS_MS.length; i++) {
      r.failed()
      vi.advanceTimersByTime(WEBGL_RETRY_DELAYS_MS[0])
      expect(retry).toHaveBeenCalledTimes(i + 1)
      r.attached()
      vi.advanceTimersByTime(WEBGL_STABLE_MS)
    }
  })

  it('버티는 시간이 차기 전에 잃으면 횟수를 이어 센다', () => {
    const retry = vi.fn()
    const r = new WebglRetry(retry)
    for (const delay of WEBGL_RETRY_DELAYS_MS) {
      r.failed()
      vi.advanceTimersByTime(delay)
      r.attached()
      vi.advanceTimersByTime(WEBGL_STABLE_MS - 1)
    }
    r.failed()
    vi.advanceTimersByTime(WEBGL_STABLE_MS)
    expect(retry).toHaveBeenCalledTimes(WEBGL_RETRY_DELAYS_MS.length)
    expect(r.blocked).toBe(true)
  })
})
