// @vitest-environment jsdom
import { Terminal } from '@xterm/xterm'
import { describe, expect, it } from 'vitest'
import { attach } from '../pty/attach'
import type { PtyConnection, PtyMessage } from '../pty/connection'
import { handleKittyGraphics, paletteColor } from './imageLayer'

describe('paletteColor', () => {
  const theme = { red: '#aa0000', brightWhite: '#fefefe', extendedAnsi: ['#123456'] }

  it('0~15 는 theme 의 ANSI 색이다', () => {
    expect(paletteColor(1, theme)).toBe('#aa0000')
    expect(paletteColor(15, theme)).toBe('#fefefe')
    expect(paletteColor(2, theme)).toBeUndefined()
  })

  it('theme 의 extendedAnsi 가 있으면 그것을 쓴다', () => {
    expect(paletteColor(16, theme)).toBe('#123456')
  })

  it.each([
    [17, '#00005f'],
    [196, '#ff0000'],
    [231, '#ffffff'],
    [232, '#080808'],
    [255, '#eeeeee']
  ])('%i 는 xterm 의 256색 표대로 %s 다', (index, color) => {
    expect(paletteColor(index, {})).toBe(color)
  })
})

const write = (term: Terminal, data: string | Uint8Array) =>
  new Promise<void>((done) => term.write(data, done))

function setup() {
  const term = new Terminal({ cols: 20, rows: 4, allowProposedApi: true })
  const got: string[] = []
  const layer = handleKittyGraphics(term, {
    handle: (data) => got.push(`handle ${data}`),
    reset: () => got.push('reset')
  })
  return { term, got, layer }
}

describe('handleKittyGraphics', () => {
  it('APC G 의 본문을 넘기고 화면에는 아무것도 쓰지 않는다', async () => {
    const { term, got } = setup()
    await write(term, 'a\x1b_Ga=T,U=1,i=1;QUJD\x1b\\b')
    expect(got).toEqual(['handle a=T,U=1,i=1;QUJD'])
    expect(term.buffer.active.getLine(0)!.translateToString(true)).toBe('ab')
  })

  it('프로그램이 보낸 RIS 에 이미지를 지우고, xterm 도 화면을 지운다', async () => {
    const { term, got } = setup()
    await write(term, 'abc\x1bc')
    expect(got).toEqual(['reset'])
    expect(term.buffer.active.getLine(0)!.translateToString(true)).toBe('')
  })

  it('keepImagesThroughNextReset 뒤의 RIS 한 번은 이미지를 지우지 않는다', async () => {
    const { term, got, layer } = setup()
    layer.keepImagesThroughNextReset()
    await write(term, '\x1bc')
    expect(got).toEqual([])
    await write(term, '\x1bc')
    expect(got).toEqual(['reset'])
  })

  it('dispose 뒤에는 받지 않는다', async () => {
    const { term, got, layer } = setup()
    layer.dispose()
    await write(term, '\x1b_Gi=1\x1b\\\x1bc')
    expect(got).toEqual([])
  })
})

describe('resync 와 함께', () => {
  const latin1 = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0))
  const header = (type: string) =>
    JSON.stringify({ type, cols: 20, rows: 4, cursor_x: 0, cursor_y: 0 })

  // maru-pty 는 resync 헤더 뒤에 RIS 와 재생을 보낸다(`docs/contracts/terminal-grid-and-replay.md`). 재생한 placeholder 가
  // 이미지를 다시 찾을 수 있도록 그 RIS 로는 지우지 않는다.
  it('resync 헤더 뒤의 RIS 로는 이미지를 지우지 않고, 그 뒤 프로그램이 보낸 RIS 로는 지운다', async () => {
    const { term, got, layer } = setup()
    let deliver: (msg: PtyMessage) => void = () => {}
    const conn: PtyConnection = {
      send: () => {},
      ack: () => {},
      onMessage: (cb) => (deliver = cb),
      onClose: () => {},
      kill: () => {},
      close: () => {}
    }
    attach(term, conn, {
      onExit: () => {},
      onGone: () => {},
      onSpawned: () => {},
      onOpenFailed: () => {},
      onResync: () => layer.keepImagesThroughNextReset()
    })
    deliver(header('attached'))
    deliver(header('resync'))
    deliver(latin1('\x1bc\x1b[H\x1b[2Jreplayed'))
    deliver(JSON.stringify({ type: 'replay_end' }))
    await write(term, '')
    expect(got).toEqual([])
    deliver(latin1('\x1bc'))
    await write(term, '')
    expect(got).toEqual(['reset'])
  })
})
