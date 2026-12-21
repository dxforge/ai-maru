/**
 * kitty graphics protocol 가운데 Claude Code 가 썸네일에 쓰는 부분 — `U=1` 가상 배치와 Unicode placeholder.
 * 규격: https://sw.kovidgoyal.net/kitty/graphics-protocol/#unicode-placeholders
 *
 * 프로그램은 이미지를 `a=T,U=1` 로 보낸 뒤 화면에 U+10EEEE 를 찍는다. 그 글자 칸에 붙은 diacritic 셋이 이미지의 몇째
 * 행·열 조각인지와 id 의 가장 높은 바이트를 싣고, 전경색(24bit)이 id 의 나머지 세 바이트를 싣는다. 이 파일은 DOM 과
 * 상관없는 해석만 한다. 그리기는 `imageLayer.ts` 가 한다.
 */

export const PLACEHOLDER = 0x10eeee

// kitty 의 `gen/rowcolumn-diacritics.txt` 순서. 표의 n 째 글자가 행·열 번호 n 이다.
const DIACRITIC_RANGES =
  '305 30D-30E 310 312 33D-33F 346 34A-34C 350-352 357 35B 363-36F 483-487 592-595 597-599 59C-5A1 5A8-5A9 ' +
  '5AB-5AC 5AF 5C4 610-617 657-65B 65D-65E 6D6-6DC 6DF-6E2 6E4 6E7-6E8 6EB-6EC 730 732-733 735-736 73A 73D ' +
  '73F-741 743 745 747 749-74A 7EB-7F1 7F3 816-819 81B-823 825-827 829-82D 951 953-954 F82-F83 F86-F87 ' +
  '135D-135F 17DD 193A 1A17 1A75-1A7C 1B6B 1B6D-1B73 1CD0-1CD2 1CDA-1CDB 1CE0 1DC0-1DC1 1DC3-1DC9 1DCB-1DCC ' +
  '1DD1-1DE6 1DFE 20D0-20D1 20D4-20D7 20DB-20DC 20E1 20E7 20E9 20F0 2CEF-2CF1 2DE0-2DFF A66F A67C-A67D ' +
  'A6F0-A6F1 A8E0-A8F1 AAB0 AAB2-AAB3 AAB7-AAB8 AABE-AABF AAC1 FE20-FE26 10A0F 10A38 1D185-1D189 ' +
  '1D1AA-1D1AD 1D242-1D244'

export const DIACRITICS: readonly number[] = DIACRITIC_RANGES.split(' ').flatMap((range) => {
  const [from, to = from] = range.split('-').map((h) => parseInt(h, 16))
  return Array.from({ length: to - from + 1 }, (_, i) => from + i)
})

/**
 * diacritic 대신 읽는 variation selector. n 째가 번호 n 이다. `PlaceholderRewriter`(`placeholderBytes.ts`)가 xterm 에
 * 넘기기 전에 diacritic 을 이것으로 바꾼다. VS15·VS16(U+FE0E·FE0F)은 xterm 이 글자 폭을 바꾸므로 뺀다.
 */
export const SELECTORS: readonly number[] = [
  ...Array.from({ length: 14 }, (_, i) => 0xfe00 + i),
  ...Array.from({ length: 240 }, (_, i) => 0xe0100 + i)
]

export const MARK_INDEX: ReadonlyMap<number, number> = new Map([
  ...DIACRITICS.map((cp, i) => [cp, i] as const),
  ...SELECTORS.map((cp, i) => [cp, i] as const)
])

/** 글자 칸 하나의 placeholder 해석. 빠진 diacritic 은 `undefined` 다. `idHigh` 는 이미지 id 의 가장 높은 바이트다. */
export type Placeholder = { row?: number; col?: number; idHigh?: number }

export function readPlaceholder(chars: string): Placeholder | undefined {
  if (chars.codePointAt(0) !== PLACEHOLDER) return undefined
  const read: number[] = []
  for (const c of [...chars].slice(1, 4)) {
    const i = MARK_INDEX.get(c.codePointAt(0)!)
    if (i === undefined) break
    read.push(i)
  }
  return { row: read[0], col: read[1], idHigh: read[2] }
}

export function stripPlaceholders(text: string): string {
  if (!text.includes(String.fromCodePoint(PLACEHOLDER))) return text
  let out = ''
  let inPlaceholder = false
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    if (cp === PLACEHOLDER) inPlaceholder = true
    else if (!(inPlaceholder && MARK_INDEX.has(cp))) {
      inPlaceholder = false
      out += ch
    }
  }
  return out
}

/** 한 행에서 placeholder 칸 하나. `x` 는 터미널의 열, `row`·`col` 은 이미지 안의 조각 자리다. */
export type PlaceholderCell = { x: number; id: number; row: number; col: number }

export type CellRead = { x: number; chars: string; fg: number | undefined }

/**
 * 한 행의 글자 칸에서 placeholder 칸을 골라 이미지 id 와 조각 자리를 정한다. 규격대로, diacritic 이 빠진 칸은 바로 왼쪽
 * 칸이 같은 이미지의 placeholder 일 때 그 행을 잇고 열은 하나 늘린다. 왼쪽에서 이을 수 없으면 0 이다.
 */
export function placeholderCells(cells: Iterable<CellRead>): PlaceholderCell[] {
  const out: PlaceholderCell[] = []
  let prev: PlaceholderCell | undefined
  for (const { x, chars, fg } of cells) {
    const p = readPlaceholder(chars)
    if (!p) {
      prev = undefined
      continue
    }
    const low = fg ?? 0
    const left = prev && prev.x === x - 1 && (prev.id & 0xffffff) === low ? prev : undefined
    const idHigh = p.idHigh ?? (left ? Math.floor(left.id / 0x1000000) : 0)
    const cell = {
      x,
      id: (idHigh * 0x1000000 + low) >>> 0,
      row: p.row ?? left?.row ?? 0,
      col: p.col ?? (left ? left.col + 1 : 0)
    }
    out.push(cell)
    prev = cell
  }
  return out
}

export type Run = { x: number; width: number; id: number; row: number; col: number }

export function runs(cells: readonly PlaceholderCell[]): Run[] {
  const out: Run[] = []
  for (const c of cells) {
    const last = out[out.length - 1]
    if (
      last &&
      last.id === c.id &&
      last.row === c.row &&
      last.x + last.width === c.x &&
      last.col + last.width === c.col
    )
      last.width++
    else out.push({ x: c.x, width: 1, id: c.id, row: c.row, col: c.col })
  }
  return out
}

export type Size = { width: number; height: number }

/**
 * 이미지를 `cols`×`rows` 글자 칸 상자 안에 비율을 지켜 가운데에 맞춘 자리. 상자 왼쪽 위에서 잰 값이다.
 * 규격은 Unicode placeholder 의 이미지를 이렇게 맞춘다.
 */
export function fitInBox(
  image: Size,
  cols: number,
  rows: number,
  cell: Size
): { x: number; y: number; width: number; height: number } {
  const box = { width: cols * cell.width, height: rows * cell.height }
  const scale = Math.min(box.width / image.width, box.height / image.height)
  const width = image.width * scale
  const height = image.height * scale
  return { x: (box.width - width) / 2, y: (box.height - height) / 2, width, height }
}

/** 배치 크기를 주지 않은 이미지가 차지하는 글자 칸 수. 규격대로 이미지의 픽셀 크기를 글자 칸 크기로 나눠 올린다. */
export function cellsFor(image: Size, cell: Size): { cols: number; rows: number } {
  return {
    cols: Math.max(1, Math.ceil(image.width / cell.width)),
    rows: Math.max(1, Math.ceil(image.height / cell.height))
  }
}

/** APC `G` 의 본문(식별 글자 `G` 를 뺀 것)을 키와 payload 로 나눈다. */
export function parseCommand(data: string): { keys: Map<string, string>; payload: string } {
  const semi = data.indexOf(';')
  const control = semi < 0 ? data : data.slice(0, semi)
  const keys = new Map<string, string>()
  for (const pair of control.split(',')) {
    const eq = pair.indexOf('=')
    if (eq > 0) keys.set(pair.slice(0, eq), pair.slice(eq + 1))
  }
  return { keys, payload: semi < 0 ? '' : data.slice(semi + 1) }
}

/** 받아 둔 이미지. `cols`·`rows` 는 배치 크기이고, 주지 않았으면 그릴 때 `cellsFor` 로 정한다. */
export type StoredImage<T> = { image: T; size: Size; cols?: number; rows?: number }

/** PNG 바이트를 그릴 수 있는 이미지로 바꾼다. 실패하면 reject 한다. */
export type Decode<T> = (png: Uint8Array) => Promise<{ image: T; size: Size }>

// 한 터미널이 들고 있는 이미지를 디코딩한 크기(RGBA 4바이트 × 픽셀 수) 합의 한도. 넘으면 오래된 이미지부터 버린다. PNG
// 바이트로 세면 작은 PNG 가 큰 픽셀 버퍼로 풀리는 것을 막지 못한다.
const STORE_LIMIT = 64 * 1024 * 1024
// 청크로 받는 중인 이미지의 한도. 넘으면 그 이미지를 버린다.
const CHUNKS_LIMIT = 32 * 1024 * 1024

type Pending = { id: number; cols?: number; rows?: number; chunks: string[]; length: number }

/**
 * kitty graphics 명령을 받아 이미지를 들고 있는다. 받는 것은 Claude Code 가 쓰는 범위다: `U=1` 인 `a=T`, `a=t`, `t=d`,
 * `f=100`, 청크(`m=1`), `a=d`. 그 밖의 명령은 버린다. 질의(`a=q`)에는 답하지 않는다. 답하면 다른 프로그램이 커서 자리
 * 배치를 보내는데, 그것은 그리지 않기 때문이다.
 */
export class KittyImages<T> {
  private readonly images = new Map<number, StoredImage<T> & { bytes: number }>()
  private pending: Pending | undefined
  // 같은 id 를 다시 받으면 앞서 디코딩 중인 이미지는 버린다.
  private readonly generation = new Map<number, number>()
  private nextGeneration = 0
  // 디코딩은 한 번에 하나씩 한다. 동시에 디코딩하면 한도 아래 이미지라도 여러 장이 한꺼번에 메모리를 잡기 때문이다.
  private decoding: Promise<void> = Promise.resolve()

  constructor(
    private readonly decode: Decode<T>,
    private readonly changed: () => void,
    private readonly dispose: (image: T) => void = () => {},
    private readonly limit = STORE_LIMIT
  ) {}

  get(id: number): StoredImage<T> | undefined {
    return this.images.get(id)
  }

  handle(data: string): void {
    const { keys, payload } = parseCommand(data)
    // 청크의 뒤 조각은 `m` 과 payload 만 싣는다.
    if (this.pending && !keys.has('a') && !keys.has('i')) return this.continue(keys, payload)
    this.pending = undefined
    const action = keys.get('a') ?? 't'
    if (action === 'd') return this.delete(keys)
    if (action !== 'T' && action !== 't') return
    if (keys.get('U') !== '1' && action === 'T') return
    if ((keys.get('t') ?? 'd') !== 'd' || keys.get('f') !== '100' || keys.has('o')) return
    const id = Number(keys.get('i'))
    if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff) return
    this.pending = {
      id,
      cols: positive(keys.get('c')),
      rows: positive(keys.get('r')),
      chunks: [],
      length: 0
    }
    this.continue(keys, payload)
  }

  reset(): void {
    this.pending = undefined
    this.generation.clear()
    if (!this.images.size) return
    for (const id of [...this.images.keys()]) this.remove(id)
    this.changed()
  }

  private continue(keys: Map<string, string>, payload: string): void {
    const p = this.pending!
    p.chunks.push(payload)
    p.length += payload.length
    if (p.length > CHUNKS_LIMIT) {
      this.pending = undefined
      return
    }
    if (keys.get('m') === '1') return
    this.pending = undefined
    this.store(p)
  }

  private store(p: Pending): void {
    let png: Uint8Array
    try {
      const binary = atob(p.chunks.join(''))
      png = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) png[i] = binary.charCodeAt(i)
    } catch {
      return
    }
    // 디코딩하기 전에 IHDR 에 적힌 크기로 한도를 본다. 디코딩한 뒤에 세면 작은 PNG 가 큰 픽셀 버퍼로 풀리는 것을 막지
    // 못하기 때문이다. PNG signature 가 없으면 크기를 읽을 수 없으므로 버린다.
    const header = pngSize(png)
    if (!header || header.width * header.height * 4 > this.limit) return
    const generation = ++this.nextGeneration
    this.generation.set(p.id, generation)
    const current = () => this.generation.get(p.id) === generation
    this.decoding = this.decoding.then(async () => {
      if (!current()) return
      let decoded: Awaited<ReturnType<Decode<T>>>
      try {
        decoded = await this.decode(png)
      } catch {
        if (current()) this.generation.delete(p.id)
        return
      }
      const { image, size } = decoded
      if (!current()) return this.dispose(image)
      this.generation.delete(p.id)
      this.remove(p.id)
      this.images.set(p.id, {
        image,
        size,
        cols: p.cols,
        rows: p.rows,
        bytes: size.width * size.height * 4
      })
      this.evict(p.id)
      this.changed()
    })
    this.decoding = this.decoding.catch((e) => console.error('maru: cannot store the image:', e))
  }

  private delete(keys: Map<string, string>): void {
    const what = keys.get('d') ?? 'a'
    if (what === 'a' || what === 'A') return this.reset()
    if (what !== 'i' && what !== 'I') return
    const id = Number(keys.get('i'))
    this.generation.delete(id)
    if (!this.images.has(id)) return
    this.remove(id)
    this.changed()
  }

  private remove(id: number): void {
    const stored = this.images.get(id)
    if (!stored) return
    this.images.delete(id)
    this.dispose(stored.image)
  }

  // Map 은 넣은 순서를 지키므로 앞의 것이 오래된 것이다. 방금 받은 이미지는 버리지 않는다.
  private evict(keep: number): void {
    let total = 0
    for (const s of this.images.values()) total += s.bytes
    for (const id of [...this.images.keys()]) {
      if (total <= this.limit) return
      if (id === keep) continue
      total -= this.images.get(id)!.bytes
      this.remove(id)
    }
  }
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function pngSize(png: Uint8Array): Size | undefined {
  if (png.length < 24 || PNG_SIGNATURE.some((b, i) => png[i] !== b)) return undefined
  if (String.fromCharCode(...png.subarray(12, 16)) !== 'IHDR') return undefined
  const view = new DataView(png.buffer, png.byteOffset, 24)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

function positive(value: string | undefined): number | undefined {
  const n = Number(value)
  return value !== undefined && Number.isInteger(n) && n > 0 ? n : undefined
}
