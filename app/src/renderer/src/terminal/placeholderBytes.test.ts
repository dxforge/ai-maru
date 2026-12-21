import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  DIACRITICS,
  PLACEHOLDER,
  readPlaceholder,
  SELECTORS,
  stripPlaceholders
} from './kittyGraphics'
import { PlaceholderRewriter } from './placeholderBytes'

const P = String.fromCodePoint(PLACEHOLDER)
const d = (n: number): string => String.fromCodePoint(DIACRITICS[n])
const v = (n: number): string => String.fromCodePoint(SELECTORS[n])
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function rewrite(...chunks: (string | Uint8Array)[]): string {
  const r = new PlaceholderRewriter()
  const out = chunks.map((c) => r.rewrite(typeof c === 'string' ? encoder.encode(c) : c))
  return decoder.decode(Buffer.concat(out))
}

const readAll = (text: string) =>
  text
    .split(P)
    .slice(1)
    .map((s) => readPlaceholder(P + s))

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

  it.each([
    ['continuation 이 아닌 둘째 바이트', [0xcc, 0x45, 0x41]],
    ['overlong 으로 쓴 diacritic', [0xe0, 0x8c, 0x85, 0x41]],
    ['쓰지 않는 첫 바이트', [0xfa, 0xa3, 0xa0, 0x41]]
  ])('placeholder 뒤의 %s 는 번호로 읽지 않고 바이트를 그대로 옮긴다', (_, after) => {
    const bytes = Uint8Array.from([...encoder.encode(P), ...after])
    const whole = new PlaceholderRewriter().rewrite(bytes)
    expect([...whole]).toEqual([...bytes])
    for (let cut = 1; cut < bytes.length; cut++) {
      const r = new PlaceholderRewriter()
      const parts = [r.rewrite(bytes.subarray(0, cut)), r.rewrite(bytes.subarray(cut))]
      expect([...Buffer.concat(parts)]).toEqual([...bytes])
    }
  })

  it('UTF-8 이 아닌 바이트가 섞여도 selector 로 바꾼 것 밖의 바이트는 잃지 않는다', () => {
    const toDiacritic = new Map(
      SELECTORS.map((cp, i) => [
        Buffer.from(String.fromCodePoint(cp)).toString('hex'),
        encoder.encode(d(i))
      ])
    )
    // selector 를 다시 diacritic 으로 돌린다. selector 는 UTF-8 로 3바이트(FE00–FE0D)나 4바이트다.
    const undo = (bytes: Uint8Array): number[] => {
      const out: number[] = []
      for (let i = 0; i < bytes.length;) {
        const n = [3, 4].find((n) =>
          toDiacritic.has(Buffer.from(bytes.subarray(i, i + n)).toString('hex'))
        )
        if (n === undefined) {
          out.push(bytes[i++])
          continue
        }
        out.push(...toDiacritic.get(Buffer.from(bytes.subarray(i, i + n)).toString('hex'))!)
        i += n
      }
      return out
    }
    const bytePiece = fc.oneof(
      fc.uint8Array({ maxLength: 4 }),
      fc.constant(encoder.encode(P)),
      fc.integer({ min: 0, max: SELECTORS.length - 1 }).map((n) => encoder.encode(d(n)))
    )
    fc.assert(
      fc.property(fc.array(bytePiece), (pieces) => {
        // 끝에 덜 온 글자는 다음 청크를 기다리므로, 끝을 ASCII 로 닫는다.
        const bytes = Uint8Array.from([...pieces.flatMap((b) => [...b]), 0x78])
        fc.pre(!SELECTORS.some((cp) => decoder.decode(bytes).includes(String.fromCodePoint(cp))))
        expect(undo(new PlaceholderRewriter().rewrite(bytes))).toEqual([...bytes])
      })
    )
  })

  it('placeholder 를 지나야 seen 이 된다', () => {
    const r = new PlaceholderRewriter()
    r.rewrite(encoder.encode(`a${d(0)}`))
    expect(r.seen).toBe(false)
    r.rewrite(encoder.encode(`b${P}`))
    expect(r.seen).toBe(true)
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
