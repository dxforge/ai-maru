import { describe, expect, it } from 'vitest'
import { edgeScrollStep, leadAfter } from './edgeScroll'
import { SCROLL_EDGE, SCROLL_MAX } from './sidebarDrag'

describe('edgeScrollStep', () => {
  it('영역 오른쪽 끝에서 SCROLL_EDGE 안쪽부터 스크롤하고, 더 들어갈수록 빨라져 끝을 넘으면 SCROLL_MAX 다', () => {
    expect(edgeScrollStep(1000, 500, 1000 - SCROLL_EDGE)).toBe(0)
    expect(edgeScrollStep(1000, 500, 1000 - SCROLL_EDGE / 2)).toBe(Math.ceil(SCROLL_MAX / 2))
    expect(edgeScrollStep(1000, 500, 1000)).toBe(SCROLL_MAX)
    expect(edgeScrollStep(1000, 500, 1200)).toBe(SCROLL_MAX)
  })

  it('영역 끝에 붙은 경계를 잡기만 하면 스크롤하지 않고, 잡은 자리보다 오른쪽으로 끌어야 스크롤한다', () => {
    expect(edgeScrollStep(1000, 990, 990)).toBe(0)
    expect(edgeScrollStep(1000, 990, 985)).toBe(0)
    expect(edgeScrollStep(1000, 990, 991)).toBeGreaterThan(0)
    expect(edgeScrollStep(1000, 990, 990 + SCROLL_EDGE)).toBe(SCROLL_MAX)
  })
})

describe('leadAfter', () => {
  it('띠가 따라 스크롤하는 동안은 한 프레임만큼씩 늘어난다', () => {
    expect(leadAfter(0, 10, 0, 1)).toBe(10)
    expect(leadAfter(10, 10, 10, 1)).toBe(20)
  })

  it('폭이 상한에 닿아 띠가 스크롤되지 않으면 스크롤된 폭보다 한 프레임과 unit 넘게 앞서지 않는다', () => {
    let lead = 0
    for (let i = 0; i < 100; i++) lead = leadAfter(lead, 15, 40, 8)
    expect(lead).toBe(40 + 15 + 8)
  })
})
