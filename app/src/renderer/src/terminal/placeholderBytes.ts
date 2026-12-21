import { DIACRITIC_INDEX, MARK_INDEX, SELECTORS } from './kittyGraphics'

// U+10EEEE 의 UTF-8.
const PLACEHOLDER_UTF8 = [0xf4, 0x8e, 0xbb, 0xae]

function utf8(cp: number): number[] {
  if (cp < 0x80) return [cp]
  if (cp < 0x800) return [0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)]
  if (cp < 0x10000) return [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)]
  return [
    0xf0 | (cp >> 18),
    0x80 | ((cp >> 12) & 0x3f),
    0x80 | ((cp >> 6) & 0x3f),
    0x80 | (cp & 0x3f)
  ]
}

const SELECTOR_UTF8 = SELECTORS.map(utf8)

function sequenceLength(lead: number): number {
  if (lead >= 0xf0 && lead <= 0xf7) return 4
  if (lead >= 0xe0) return 3
  if (lead >= 0xc0) return 2
  return 1
}

function decode(bytes: Uint8Array, at: number, length: number): number {
  if (length === 1) return bytes[at]
  let cp = bytes[at] & (0xff >> (length + 1))
  for (let k = 1; k < length; k++) cp = (cp << 6) | (bytes[at + k] & 0x3f)
  return cp
}

/**
 * pty 출력에서 Unicode placeholder 뒤의 diacritic(행·열·id 높은 바이트) 셋까지를 같은 번호의 variation selector
 * (`SELECTORS`)로 바꾼다. xterm 은 diacritic 을 글자 칸 밖까지 그려, 이미지 canvas 가 덮지 못하는 옆 칸에 점이 남기
 * 때문이다. variation selector 는 폭이 없고 그려지지 않는다. 번호가 `SELECTORS` 를 넘는 diacritic 은 그대로 둔다.
 * 이미 selector 로 온 번호는 그대로 두고 센다. 청크 경계에 걸린 글자는 다음 청크까지 들고 있는다.
 */
export class PlaceholderRewriter {
  private carry: Uint8Array | undefined
  // 마지막 placeholder 뒤에서 읽은 번호 글자(diacritic·selector) 수. placeholder 뒤가 아니면 -1.
  private marks = -1

  /** 출력이 처음부터 다시 온다(resync). 앞 스트림에서 들고 있던 것을 버린다. */
  reset(): void {
    this.carry = undefined
    this.marks = -1
  }

  rewrite(chunk: Uint8Array): Uint8Array {
    let input = chunk
    if (this.carry) {
      input = new Uint8Array(this.carry.length + chunk.length)
      input.set(this.carry)
      input.set(chunk, this.carry.length)
      this.carry = undefined
    }
    if (this.marks < 0 && !input.includes(0xf4)) return input
    // 2바이트 diacritic 이 4바이트 selector 가 되어도 두 배를 넘지 않는다.
    const out = new Uint8Array(input.length * 2)
    let n = 0
    let i = 0
    while (i < input.length) {
      if (this.marks >= 0) {
        const length = sequenceLength(input[i])
        if (i + length > input.length) {
          this.carry = input.slice(i)
          break
        }
        const cp = decode(input, i, length)
        const index = MARK_INDEX.get(cp)
        if (index !== undefined) {
          const replaced = DIACRITIC_INDEX.has(cp) ? SELECTOR_UTF8[index] : undefined
          if (replaced) out.set(replaced, n)
          else out.set(input.subarray(i, i + length), n)
          n += replaced ? replaced.length : length
          i += length
          this.marks = this.marks === 2 ? -1 : this.marks + 1
          continue
        }
        this.marks = -1
      }
      if (input[i] === 0xf4) {
        const rest = Math.min(4, input.length - i)
        let match = true
        for (let k = 0; k < rest; k++) if (input[i + k] !== PLACEHOLDER_UTF8[k]) match = false
        if (match && rest < 4) {
          this.carry = input.slice(i)
          break
        }
        if (match) {
          out.set(PLACEHOLDER_UTF8, n)
          n += 4
          i += 4
          this.marks = 0
          continue
        }
      }
      out[n++] = input[i++]
    }
    return out.subarray(0, n)
  }
}
