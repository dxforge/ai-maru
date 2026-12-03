// @vitest-environment jsdom
import type { Terminal } from '@xterm/xterm'
import { describe, expect, it } from 'vitest'
import { keepLinkClicks } from './links'

type Case = {
  tracking?: Terminal['modes']['mouseTrackingMode']
  hovering?: boolean
  event?: MouseEventInit
}

function press(c: Case) {
  const element = document.createElement('div')
  const screenElement = document.createElement('div')
  element.append(screenElement)
  const got = { reachedElement: false, reachedScreen: false, focused: false, prevented: false }
  element.addEventListener('mousedown', () => (got.reachedElement = true))
  const term = {
    screenElement,
    modes: { mouseTrackingMode: c.tracking ?? 'any' } as Terminal['modes'],
    focus: () => void (got.focused = true)
  }
  keepLinkClicks(term, () => c.hovering ?? true)
  screenElement.addEventListener('mousedown', () => (got.reachedScreen = true))
  const event = new MouseEvent('mousedown', {
    bubbles: true,
    cancelable: true,
    metaKey: true,
    ...c.event
  })
  screenElement.dispatchEvent(event)
  got.prevented = event.defaultPrevented
  return got
}

describe('keepLinkClicks', () => {
  it('링크 위 ⌘+누름은 화면 요소에서 멈추고 터미널에 포커스를 준다', () => {
    expect(press({})).toEqual({
      reachedElement: false,
      reachedScreen: true,
      focused: true,
      prevented: true
    })
  })

  it.each<[string, Case]>([
    ['⌘ 없는 누름', { event: { metaKey: false } }],
    ['왼쪽이 아닌 버튼', { event: { button: 2 } }],
    ['링크 밖의 ⌘+누름', { hovering: false }],
    ['마우스를 받지 않는 프로그램', { tracking: 'none' }]
  ])('%s: 그대로 올라간다', (_name, c) => {
    expect(press(c)).toEqual({
      reachedElement: true,
      reachedScreen: true,
      focused: false,
      prevented: false
    })
  })
})
