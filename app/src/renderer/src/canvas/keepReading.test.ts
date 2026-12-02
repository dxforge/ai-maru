import { describe, expect, it } from 'vitest'
import { readingShift } from './keepReading'

describe('readingShift', () => {
  it('맨 윗줄에 걸친 요소가 커지면, 그 줄에 있던 높이 비율의 자리가 다시 그 줄에 오게 옮긴다', () => {
    // 줄 100 은 요소(50~150)의 절반 자리다. 요소가 40~240 이 되면 절반 자리는 140 이다.
    expect(readingShift({ top: 50, height: 100 }, { top: 40, height: 200 }, 100)).toBe(40)
  })

  it('요소가 작아지면 거꾸로 옮긴다', () => {
    expect(readingShift({ top: 0, height: 200 }, { top: 0, height: 100 }, 100)).toBe(-50)
  })

  it('높이 0 인 기준(맨 윗줄 아래 첫 요소의 위 끝)은 그 끝이 옮긴 만큼 옮긴다', () => {
    expect(readingShift({ top: 80, height: 0 }, { top: 130, height: 0 }, 100)).toBe(50)
  })

  it('요소가 그대로면 옮기지 않는다', () => {
    expect(readingShift({ top: 30, height: 90 }, { top: 30, height: 90 }, 100)).toBe(0)
  })
})
