import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import {
  cellsFor,
  DIACRITICS,
  fitInBox,
  KittyImages,
  parseCommand,
  PLACEHOLDER,
  placeholderCells,
  readPlaceholder,
  runs,
  SELECTORS,
  stripPlaceholders,
  type CellRead,
  type Decode
} from './kittyGraphics'

const P = String.fromCodePoint(PLACEHOLDER)
const d = (n: number): string => String.fromCodePoint(DIACRITICS[n])
const v = (n: number): string => String.fromCodePoint(SELECTORS[n])
const cell = (x: number, chars: string, fg = 0x887af3): CellRead => ({
  x,
  chars,
  fg
})

describe('DIACRITICS', () => {
  // kitty 의 `gen/rowcolumn-diacritics.txt` 에서 옮겨 적은 자리.
  it.each([
    [0, 0x0305],
    [1, 0x030d],
    [2, 0x030e],
    [100, 0x07eb],
    [200, 0x20d4],
    [296, 0x1d244]
  ])('%i 째는 U+%s 이다', (i, cp) => {
    expect(DIACRITICS[i]).toBe(cp)
  })

  it('297개이고 겹치는 글자가 없다', () => {
    expect(DIACRITICS).toHaveLength(297)
    expect(new Set(DIACRITICS).size).toBe(297)
  })
})

describe('SELECTORS', () => {
  it('254개이고 diacritic 과 겹치지 않으며, 폭을 바꾸는 VS15·VS16 은 없다', () => {
    expect(SELECTORS).toHaveLength(254)
    expect(new Set(SELECTORS).size).toBe(254)
    expect(SELECTORS.filter((cp) => DIACRITICS.includes(cp))).toEqual([])
    expect(SELECTORS).not.toContain(0xfe0e)
    expect(SELECTORS).not.toContain(0xfe0f)
  })
})

describe('readPlaceholder', () => {
  it('행·열·id 높은 바이트를 읽는다', () => {
    expect(readPlaceholder(P + d(3) + d(5) + d(7))).toEqual({ row: 3, col: 5, idHigh: 7 })
  })

  it('diacritic 대신 variation selector 로 실은 번호도 읽고, 둘이 섞여도 읽는다', () => {
    expect(readPlaceholder(P + v(3) + v(200) + v(7))).toEqual({ row: 3, col: 200, idHigh: 7 })
    expect(readPlaceholder(P + v(3) + d(260))).toEqual({ row: 3, col: 260 })
  })

  it('빠진 diacritic 은 undefined 다', () => {
    expect(readPlaceholder(P)).toEqual({})
    expect(readPlaceholder(P + d(2))).toEqual({ row: 2 })
  })

  it('표에 없는 글자 뒤는 읽지 않는다', () => {
    expect(readPlaceholder(P + d(1) + '\u0301' + d(4))).toEqual({ row: 1 })
  })

  it('placeholder 가 아니면 undefined 다', () => {
    expect(readPlaceholder('a' + d(1))).toBeUndefined()
    expect(readPlaceholder('')).toBeUndefined()
  })

  it('만든 placeholder 를 읽으면 그 값이다', () => {
    const n = fc.integer({ min: 0, max: DIACRITICS.length - 1 })
    fc.assert(
      fc.property(n, n, n, (row, col, idHigh) => {
        expect(readPlaceholder(P + d(row) + d(col) + d(idHigh))).toEqual({ row, col, idHigh })
      })
    )
  })
})

describe('stripPlaceholders', () => {
  it('placeholder 와 그 diacritic 을 뺀다', () => {
    expect(stripPlaceholders(`a ${P}${d(0)}${d(0)}${P}${d(0)}${P} b`)).toBe('a  b')
  })

  it('placeholder 에 붙은 variation selector 도 뺀다', () => {
    expect(stripPlaceholders(`a${P}${v(0)}${v(13)}${P}${v(253)} b`)).toBe('a b')
  })

  it('placeholder 에 붙지 않은 diacritic 은 남긴다', () => {
    expect(stripPlaceholders(`e${d(0)} ${P}x${d(0)}`)).toBe(`e${d(0)} x${d(0)}`)
  })

  it('placeholder 가 없으면 받은 글을 그대로 돌려준다', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme' }), (s) => {
        fc.pre(!s.includes(P))
        expect(stripPlaceholders(s)).toBe(s)
      })
    )
  })

  it('두 번 빼도 한 번 뺀 것과 같고 placeholder 가 남지 않는다', () => {
    const piece = fc.oneof(
      fc.string(),
      fc.constant(P),
      fc.integer({ min: 0, max: DIACRITICS.length - 1 }).map(d)
    )
    fc.assert(
      fc.property(fc.array(piece), (pieces) => {
        const once = stripPlaceholders(pieces.join(''))
        expect(once).not.toContain(P)
        expect(stripPlaceholders(once)).toBe(once)
      })
    )
  })
})

describe('placeholderCells', () => {
  it('diacritic 이 모두 있으면 그대로 읽고, 24bit 색이 id 다', () => {
    expect(placeholderCells([cell(4, P + d(1) + d(2))])).toEqual([
      { x: 4, id: 0x887af3, row: 1, col: 2 }
    ])
  })

  it('id 높은 바이트를 더한다', () => {
    expect(placeholderCells([cell(0, P + d(0) + d(0) + d(9), 0x000001)])[0].id).toBe(0x09000001)
  })

  it('diacritic 이 빠진 칸은 왼쪽 칸의 행을 잇고 열을 하나 늘린다', () => {
    const got = placeholderCells([cell(2, P + d(3) + d(5) + d(1)), cell(3, P + d(3)), cell(4, P)])
    expect(got).toEqual([
      { x: 2, id: 0x01887af3, row: 3, col: 5 },
      { x: 3, id: 0x01887af3, row: 3, col: 6 },
      { x: 4, id: 0x01887af3, row: 3, col: 7 }
    ])
  })

  it('왼쪽 칸이 떨어져 있거나 다른 이미지면 0 부터 시작한다', () => {
    const got = placeholderCells([
      cell(0, P + d(2) + d(4)),
      cell(2, P),
      cell(3, P, 0x123456),
      cell(4, 'a'),
      cell(5, P)
    ])
    expect(got.map(({ x, row, col }) => [x, row, col])).toEqual([
      [0, 2, 4],
      [2, 0, 0],
      [3, 0, 0],
      [5, 0, 0]
    ])
  })

  it('전경색이 기본색이면 id 의 낮은 24bit 는 0 이다', () => {
    expect(placeholderCells([{ x: 0, chars: P + d(0) + d(0), fg: undefined }])[0].id).toBe(0)
  })
})

describe('runs', () => {
  it('같은 이미지의 같은 행에서 칸과 열이 함께 이어지는 칸을 묶는다', () => {
    const c = (x: number, id: number, row: number, col: number) => ({ x, id, row, col })
    expect(
      runs([
        c(0, 1, 0, 0),
        c(1, 1, 0, 1),
        c(2, 1, 0, 3),
        c(3, 2, 0, 4),
        c(5, 2, 0, 5),
        c(6, 2, 1, 6)
      ])
    ).toEqual([
      { x: 0, width: 2, id: 1, row: 0, col: 0 },
      { x: 2, width: 1, id: 1, row: 0, col: 3 },
      { x: 3, width: 1, id: 2, row: 0, col: 4 },
      { x: 5, width: 1, id: 2, row: 0, col: 5 },
      { x: 6, width: 1, id: 2, row: 1, col: 6 }
    ])
  })
})

describe('fitInBox', () => {
  const cellSize = { width: 10, height: 20 }

  it('넓은 이미지는 폭에 맞추고 위아래 가운데에 둔다', () => {
    expect(fitInBox({ width: 200, height: 50 }, 4, 2, cellSize)).toEqual({
      x: 0,
      y: 15,
      width: 40,
      height: 10
    })
  })

  it('높은 이미지는 높이에 맞추고 좌우 가운데에 둔다', () => {
    expect(fitInBox({ width: 10, height: 80 }, 4, 2, cellSize)).toEqual({
      x: 17.5,
      y: 0,
      width: 5,
      height: 40
    })
  })

  it('비율을 지키고 상자 안에 든다', () => {
    const n = fc.integer({ min: 1, max: 4000 })
    fc.assert(
      fc.property(
        n,
        n,
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 1, max: 100 }),
        (w, h, cols, rows) => {
          const f = fitInBox({ width: w, height: h }, cols, rows, cellSize)
          const box = { width: cols * 10, height: rows * 20 }
          expect(f.width / f.height).toBeCloseTo(w / h, 6)
          expect(f.x).toBeGreaterThanOrEqual(-1e-9)
          expect(f.y).toBeGreaterThanOrEqual(-1e-9)
          expect(f.x * 2 + f.width).toBeCloseTo(box.width, 6)
          expect(f.y * 2 + f.height).toBeCloseTo(box.height, 6)
          expect(Math.min(f.x, f.y)).toBeCloseTo(0, 6)
        }
      )
    )
  })
})

describe('cellsFor', () => {
  it('이미지 크기를 글자 칸 크기로 나눠 올린다', () => {
    expect(cellsFor({ width: 21, height: 40 }, { width: 10, height: 20 })).toEqual({
      cols: 3,
      rows: 2
    })
    expect(cellsFor({ width: 1, height: 1 }, { width: 10, height: 20 })).toEqual({
      cols: 1,
      rows: 1
    })
  })
})

describe('parseCommand', () => {
  it('키와 payload 를 나눈다', () => {
    const { keys, payload } = parseCommand('a=T,U=1,i=7;QUJD')
    expect(Object.fromEntries(keys)).toEqual({ a: 'T', U: '1', i: '7' })
    expect(payload).toBe('QUJD')
  })

  it('payload 가 없으면 빈 글이고, = 가 없는 조각은 버린다', () => {
    const { keys, payload } = parseCommand('a=d,junk,d=I,i=5')
    expect(Object.fromEntries(keys)).toEqual({ a: 'd', d: 'I', i: '5' })
    expect(payload).toBe('')
  })
})

const HEADER = 33
function fakePng(text: string, size = { width: text.length, height: 1 }): Uint8Array {
  const png = new Uint8Array(HEADER + text.length)
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  const view = new DataView(png.buffer)
  view.setUint32(16, size.width)
  view.setUint32(20, size.height)
  png.set(new TextEncoder().encode(text), HEADER)
  return png
}

function harness(limit?: number) {
  const pending: { png: string; resolve: () => void; reject: () => void }[] = []
  const disposed: string[] = []
  let changes = 0
  const decode: Decode<string> = (png) =>
    new Promise((resolve, reject) => {
      const text = new TextDecoder().decode(png.subarray(HEADER))
      const view = new DataView(png.buffer, png.byteOffset)
      const size = { width: view.getUint32(16), height: view.getUint32(20) }
      pending.push({ png: text, resolve: () => resolve({ image: text, size }), reject })
    })
  const images = new KittyImages(
    decode,
    () => changes++,
    (image) => disposed.push(image),
    limit
  )
  // `KittyImages` 는 앞 디코딩이 끝나야 다음 `decode` 를 부르므로, `pending` 이 빌 때까지 resolve 하고 기다리기를 되풀이한다.
  const flush = () => new Promise((resolve) => setTimeout(resolve))
  const finish = async () => {
    await flush()
    while (pending.length) {
      for (const p of pending.splice(0)) p.resolve()
      await flush()
    }
  }
  return { images, pending, disposed, flush, finish, changes: () => changes }
}

const b64 = (s: string, size?: { width: number; height: number }) =>
  btoa(String.fromCharCode(...fakePng(s, size)))

describe('KittyImages', () => {
  it('a=T,U=1 로 받은 이미지와 배치 크기를 들고 있는다', async () => {
    const h = harness()
    h.images.handle(`a=T,U=1,q=2,f=100,i=8944371,c=27,r=8,p=1;${b64('png-1')}`)
    expect(h.images.get(8944371)).toBeUndefined()
    await h.finish()
    expect(h.images.get(8944371)).toMatchObject({ image: 'png-1', cols: 27, rows: 8 })
    expect(h.changes()).toBe(1)
  })

  it('a=t 로 받은 이미지도 들고 있고, 배치 크기를 주지 않으면 undefined 다', async () => {
    const h = harness()
    h.images.handle(`a=t,f=100,i=3;${b64('x')}`)
    await h.finish()
    expect(h.images.get(3)).toMatchObject({ image: 'x', cols: undefined, rows: undefined })
  })

  it('청크를 이어 받는다', async () => {
    const h = harness()
    const data = b64('chunked-image')
    h.images.handle(`a=T,U=1,f=100,i=5,m=1;${data.slice(0, 8)}`)
    h.images.handle(`m=1;${data.slice(8, 12)}`)
    h.images.handle(`m=0;${data.slice(12)}`)
    await h.finish()
    expect(h.images.get(5)?.image).toBe('chunked-image')
  })

  it.each([
    ['U=1 없는 a=T', `a=T,f=100,i=1;${b64('x')}`],
    ['PNG 가 아닌 형식', `a=T,U=1,f=32,s=1,v=1,i=1;${b64('xxxx')}`],
    ['파일로 보낸 이미지', `a=T,U=1,t=f,f=100,i=1;${b64('/tmp/x.png')}`],
    ['압축', `a=T,U=1,f=100,o=z,i=1;${b64('x')}`],
    ['id 없음', `a=T,U=1,f=100;${b64('x')}`],
    ['id 0', `a=T,U=1,f=100,i=0;${b64('x')}`],
    ['32bit 를 넘는 id', `a=T,U=1,f=100,i=4294967296;${b64('x')}`],
    ['질의', `a=q,f=100,i=1;${b64('x')}`],
    ['배치', 'a=p,i=1,U=1'],
    ['base64 가 아닌 payload', 'a=T,U=1,f=100,i=1;!!!']
  ])('%s 는 받지 않는다', async (_, command) => {
    const h = harness()
    h.images.handle(command)
    await h.finish()
    expect(h.images.get(1)).toBeUndefined()
    expect(h.images.get(4294967296)).toBeUndefined()
    expect(h.changes()).toBe(0)
  })

  it('a=d,d=I 는 그 id 만 지운다', async () => {
    const h = harness()
    h.images.handle(`a=T,U=1,f=100,i=1;${b64('one')}`)
    h.images.handle(`a=T,U=1,f=100,i=2;${b64('two')}`)
    await h.finish()
    h.images.handle('a=d,d=I,i=1,q=2')
    expect(h.images.get(1)).toBeUndefined()
    expect(h.images.get(2)?.image).toBe('two')
    expect(h.disposed).toEqual(['one'])
  })

  it.each(['a=d', 'a=d,d=a', 'a=d,d=A'])('%s 는 모두 지운다', async (command) => {
    const h = harness()
    h.images.handle(`a=T,U=1,f=100,i=1;${b64('one')}`)
    h.images.handle(`a=T,U=1,f=100,i=2;${b64('two')}`)
    await h.finish()
    h.images.handle(command)
    expect(h.images.get(1)).toBeUndefined()
    expect(h.images.get(2)).toBeUndefined()
    expect(h.disposed.sort()).toEqual(['one', 'two'])
  })

  it('같은 id 를 다시 받으면 바꾸고 앞의 이미지를 놓는다', async () => {
    const h = harness()
    h.images.handle(`a=T,U=1,f=100,i=1,c=27,r=8;${b64('small')}`)
    await h.finish()
    h.images.handle(`a=T,U=1,f=100,i=1,c=50,r=15;${b64('large')}`)
    await h.finish()
    expect(h.images.get(1)).toMatchObject({ image: 'large', cols: 50, rows: 15 })
    expect(h.disposed).toEqual(['small'])
  })

  it('디코딩 중에 같은 id 를 다시 받으면 늦게 끝난 앞의 디코딩은 버린다', async () => {
    const h = harness()
    h.images.handle(`a=T,U=1,f=100,i=1;${b64('old')}`)
    await h.flush()
    h.images.handle(`a=T,U=1,f=100,i=1;${b64('new')}`)
    await h.finish()
    expect(h.images.get(1)?.image).toBe('new')
    expect(h.disposed).toEqual(['old'])
  })

  it('디코딩 중에 지운 이미지는 디코딩이 끝나도 넣지 않는다', async () => {
    const h = harness()
    h.images.handle(`a=T,U=1,f=100,i=1;${b64('x')}`)
    await h.flush()
    h.images.handle('a=d,d=I,i=1')
    await h.finish()
    expect(h.images.get(1)).toBeUndefined()
    expect(h.disposed).toEqual(['x'])
  })

  it('reset 은 디코딩 중인 것과 받는 중인 청크까지 버린다', async () => {
    const h = harness()
    h.images.handle(`a=T,U=1,f=100,i=1;${b64('kept?')}`)
    h.images.handle(`a=T,U=1,f=100,i=2,m=1;${b64('ab')}`)
    h.images.reset()
    h.images.handle(`m=0;${b64('cd')}`)
    await h.finish()
    expect(h.images.get(1)).toBeUndefined()
    expect(h.images.get(2)).toBeUndefined()
  })

  it('디코딩에 실패하면 들고 있지 않는다', async () => {
    const h = harness()
    h.images.handle(`a=T,U=1,f=100,i=1;${b64('bad')}`)
    await h.flush()
    h.pending.splice(0)[0].reject()
    await h.flush()
    expect(h.images.get(1)).toBeUndefined()
    expect(h.changes()).toBe(0)
  })

  it('디코딩한 크기가 한도를 넘으면 오래된 이미지부터 놓고, 방금 받은 이미지는 남긴다', async () => {
    const h = harness(40)
    for (const [id, png] of [
      [1, 'aaaa'],
      [2, 'bbbb'],
      [3, 'cccc']
    ] as const) {
      h.images.handle(`a=T,U=1,f=100,i=${id};${b64(png)}`)
      await h.finish()
    }
    expect([1, 2, 3].map((id) => h.images.get(id)?.image)).toEqual([undefined, 'bbbb', 'cccc'])
    h.images.handle(`a=T,U=1,f=100,i=4;${b64('x'.repeat(10))}`)
    await h.finish()
    expect([2, 3, 4].map((id) => h.images.get(id) !== undefined)).toEqual([false, false, true])
  })

  it('디코딩하면 한도를 넘는 PNG 는 디코딩하지 않고 버린다', async () => {
    const h = harness(40)
    h.images.handle(`a=T,U=1,f=100,i=1;${b64('x'.repeat(11))}`)
    h.images.handle(`a=T,U=1,f=100,i=2;${b64('x', { width: 8000, height: 8000 })}`)
    await h.flush()
    expect(h.pending).toHaveLength(0)
    await h.finish()
    expect([1, 2].map((id) => h.images.get(id))).toEqual([undefined, undefined])
    expect(h.changes()).toBe(0)
  })

  it('PNG 머리가 아닌 payload 는 디코딩하지 않는다', async () => {
    const h = harness()
    h.images.handle(`a=T,U=1,f=100,i=1;${btoa('GIF89a' + 'x'.repeat(40))}`)
    await h.flush()
    expect(h.pending).toHaveLength(0)
  })

  it('디코딩은 한 번에 하나씩 하고, 차례를 기다리는 사이 바뀌거나 지운 id 는 디코딩하지 않는다', async () => {
    const h = harness()
    h.images.handle(`a=T,U=1,f=100,i=1;${b64('one')}`)
    h.images.handle(`a=T,U=1,f=100,i=2;${b64('two')}`)
    h.images.handle(`a=T,U=1,f=100,i=2;${b64('two-again')}`)
    h.images.handle(`a=T,U=1,f=100,i=3;${b64('three')}`)
    h.images.handle('a=d,d=I,i=3')
    await h.flush()
    expect(h.pending.map((p) => p.png)).toEqual(['one'])
    const decoded: string[] = []
    while (h.pending.length) {
      const p = h.pending.splice(0)
      decoded.push(...p.map((x) => x.png))
      p.forEach((x) => x.resolve())
      await h.flush()
      expect(h.pending.length).toBeLessThanOrEqual(1)
    }
    expect(decoded).toEqual(['one', 'two-again'])
    expect([1, 2, 3].map((id) => h.images.get(id)?.image)).toEqual(['one', 'two-again', undefined])
  })

  it('그린 뒤 알리다 던져도 다음 이미지는 디코딩한다', async () => {
    const pending: (() => void)[] = []
    let calls = 0
    const images = new KittyImages<string>(
      (png) =>
        new Promise((resolve) =>
          pending.push(() => resolve({ image: String(png.length), size: { width: 1, height: 1 } }))
        ),
      () => {
        if (calls++ === 0) throw new Error('draw failed')
      }
    )
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    images.handle(`a=T,U=1,f=100,i=1;${b64('one')}`)
    images.handle(`a=T,U=1,f=100,i=2;${b64('two')}`)
    for (let k = 0; k < 2; k++) {
      await new Promise((resolve) => setTimeout(resolve))
      pending.splice(0).forEach((resolve) => resolve())
    }
    await new Promise((resolve) => setTimeout(resolve))
    expect(images.get(2)).toBeDefined()
    expect(error).toHaveBeenCalledOnce()
    error.mockRestore()
  })

  it('a=d,d=i 도 그 id 만 지운다', async () => {
    const h = harness()
    h.images.handle(`a=T,U=1,f=100,i=1;${b64('one')}`)
    h.images.handle(`a=T,U=1,f=100,i=2;${b64('two')}`)
    await h.finish()
    h.images.handle('a=d,d=i,i=1')
    expect([1, 2].map((id) => h.images.get(id)?.image)).toEqual([undefined, 'two'])
  })

  it('청크를 받는 중에 a 나 i 가 있는 명령이 오면 받던 청크를 버리고 그 명령을 처리한다', async () => {
    const h = harness()
    h.images.handle(`a=T,U=1,f=100,i=1,m=1;${b64('ab')}`)
    h.images.handle(`a=T,U=1,f=100,i=2;${b64('two')}`)
    h.images.handle(`m=0;${b64('cd')}`)
    await h.finish()
    expect([1, 2].map((id) => h.images.get(id)?.image)).toEqual([undefined, 'two'])
  })
})
