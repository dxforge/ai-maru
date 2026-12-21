// @vitest-environment jsdom
import { Terminal } from '@xterm/xterm'
import { describe, expect, it } from 'vitest'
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

  it('resync 뒤의 RIS 한 번은 이미지를 지우지 않는다', async () => {
    const { term, got, layer } = setup()
    layer.resync()
    await write(term, '\x1bc')
    expect(got).toEqual([])
    await write(term, '\x1bc')
    expect(got).toEqual(['reset'])
  })

  it('resync 앞에 받아 xterm 이 아직 처리하지 않은 RIS 로는 지운다', async () => {
    const { term, got, layer } = setup()
    term.write('\x1bc')
    layer.resync()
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
