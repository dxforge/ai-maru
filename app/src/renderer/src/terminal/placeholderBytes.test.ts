import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { DIACRITICS, readPlaceholder, SELECTORS, stripPlaceholders } from './kittyGraphics'
import { PlaceholderRewriter } from './placeholderBytes'

const P = String.fromCodePoint(0x10eeee)
const d = (n: number): string => String.fromCodePoint(DIACRITICS[n])
const v = (n: number): string => String.fromCodePoint(SELECTORS[n])
const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** `chunks` 로 나눠 받은 출력을 바꿔 쓴 결과. */
function rewrite(...chunks: (string | Uint8Array)[]): string {
  const r = new PlaceholderRewriter()
  const out = chunks.map((c) => r.rewrite(typeof c === 'string' ? encoder.encode(c) : c))
  return decoder.decode(Buffer.concat(out))
}

/** 글을 placeholder 마다 잘라, 각 placeholder 가 싣는 번호를 읽는다. */
const readAll = (text: string) =>
  text
    .split(P)
    .slice(1)
    .map((s) => readPlaceholder(P + s))

describe('SELECTORS', () => {
  it('254개이고 diacritic 과 겹치지 않으며, 폭을 바꾸는 VS15·VS16 은 없다', () => {
    expect(SELECTORS).toHaveLength(254)
    expect(new Set(SELECTORS).size).toBe(254)
    expect(SELECTORS.filter((cp) => DIACRITICS.includes(cp))).toEqual([])
    expect(SELECTORS).not.toContain(0xfe0e)
    expect(SELECTORS).not.toContain(0xfe0f)
  })
})

describe('PlaceholderRewriter', () => {
  it('placeholder 뒤의 diacritic 셋을 같은 번호의 variation selector 로 바꾼다', () => {
    expect(rewrite(`a${P}${d(0)}${d(49)}${d(2)}b`)).toBe(`a${P}${v(0)}${v(49)}${v(2)}b`)
  })

  it('selector 로 실을 수 없는 번호와 넷째 diacritic 은 그대로 둔다', () => {
    expect(rewrite(`${P}${d(260)}${d(1)}`)).toBe(`${P}${d(260)}${v(1)}`)
    expect(rewrite(`${P}${d(1)}${d(2)}${d(3)}${d(4)}`)).toBe(`${P}${v(1)}${v(2)}${v(3)}${d(4)}`)
  })

  it('placeholder 에 붙지 않은 diacritic 은 그대로 둔다', () => {
    expect(rewrite(`e${d(0)} ${P}x${d(0)}`)).toBe(`e${d(0)} ${P}x${d(0)}`)
  })

  it('청크 경계가 placeholder·diacritic 의 바이트 가운데에 와도 하나로 받은 것과 같다', () => {
    const bytes = encoder.encode(`${P}${d(0)}${d(40)}x${P}${d(5)}`)
    const whole = rewrite(bytes)
    for (let cut = 1; cut < bytes.length; cut++)
      expect(rewrite(bytes.subarray(0, cut), bytes.subarray(cut))).toBe(whole)
  })

  it('reset 하면 들고 있던 조각을 버린다', () => {
    const r = new PlaceholderRewriter()
    const bytes = encoder.encode(P)
    expect(r.rewrite(bytes.subarray(0, 2))).toHaveLength(0)
    r.reset()
    expect(decoder.decode(r.rewrite(encoder.encode(`a${d(0)}`)))).toBe(`a${d(0)}`)
  })

  it('placeholder 가 없는 출력은 그대로 돌려준다', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme' }), (s) => {
        fc.pre(!s.includes(P))
        expect(rewrite(s)).toBe(s)
      })
    )
  })

  const piece = fc.oneof(
    fc.string({ unit: 'grapheme' }),
    fc.constant(P),
    fc.integer({ min: 0, max: DIACRITICS.length - 1 }).map(d)
  )
  const text = fc.array(piece).map((pieces) => pieces.join(''))

  it('어디서 나눠 받아도 하나로 받은 것과 같다', () => {
    fc.assert(
      fc.property(text, fc.array(fc.nat()), (s, cuts) => {
        const bytes = encoder.encode(s)
        const at = [...new Set(cuts.map((c) => c % (bytes.length + 1)))].sort((a, b) => a - b)
        const chunks = [0, ...at].map((from, i) => bytes.subarray(from, [...at, bytes.length][i]))
        expect(rewrite(...chunks)).toBe(rewrite(bytes))
      })
    )
  })

  it('placeholder 가 싣는 번호와 복사할 글은 바꾸기 전과 같고, 번호를 싣는 diacritic 은 selector 로 바뀐다', () => {
    fc.assert(
      fc.property(text, (s) => {
        const out = rewrite(s)
        expect(readAll(out)).toEqual(readAll(s))
        expect(stripPlaceholders(out)).toBe(stripPlaceholders(s))
        for (const after of out.split(P).slice(1)) {
          const marks = [...after].slice(0, 3)
          const first = marks.findIndex((c) => !SELECTORS.includes(c.codePointAt(0)!))
          if (first >= 0) {
            const index = DIACRITICS.indexOf(marks[first].codePointAt(0)!)
            expect(index < 0 || index >= SELECTORS.length).toBe(true)
          }
        }
      })
    )
  })
})
