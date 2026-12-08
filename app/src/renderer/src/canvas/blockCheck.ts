import type { Token, Tokens } from 'marked'
import {
  isMermaidPath,
  type BlockError,
  type CanvasItem,
  type CanvasPutReply
} from '../../../shared/canvas'
import { DRAWN } from './codeBlocks'
import { collectFootnotes, type FootnoteList } from './footnotes'
import { lexMarkdown } from './markdown'

export type DiagramBlock = { index: number; kind: BlockError['kind']; line: number; source: string }

// 각주 정의 안의 블록과 그 블록을 품은 가장 안쪽 정의의 `tokens` 다. 정의가 참조되지 않으면 화면이 그 블록을 그리지 않는다.
type Notes = Map<DiagramBlock, Token[]>

/**
 * 문서 안의 mermaid·svg 펜스 블록을 문서 순서대로 낸다. `index` 는 두 종류를 함께 센 순번(1부터), `line` 은 여는 펜스가 있는
 * 줄(1부터)이다. 종류는 화면처럼 info string 의 첫 단어로 정한다. `marked` 가 그 단어로 `language-*` class 를 달기 때문이다.
 * lexing 이 던지면 화면이 문서를 글자로 보이므로 블록이 없다. 참조되지 않은 각주 정의 안의 블록은 화면이 그리지 않으므로
 * 내지 않지만 `index` 로는 센다.
 */
export function diagramBlocks(text: string): DiagramBlock[] {
  let tokens: Token[]
  try {
    tokens = lexMarkdown(text)
  } catch {
    return []
  }
  const out: DiagramBlock[] = []
  const notes: Notes = new Map()
  // `marked` 는 줄바꿈을 `\n` 으로 바꾼 뒤 lexing 한다. 최상위 토큰의 `raw` 를 이으면 그 문서가 된다.
  walk(tokens, text.replace(/\r\n|\r/g, '\n'), 1, undefined, out, notes)
  if (!notes.size) return out
  // `collectFootnotes` 는 정의를 제자리에서 빼므로 걷기를 마친 뒤 부른다.
  const list = collectFootnotes(tokens, 'check') as FootnoteList | undefined
  const shown = new Set(list?.notes.map((n) => n.tokens))
  return out.filter((b) => !notes.has(b) || shown.has(notes.get(b)!))
}

function walk(
  tokens: readonly Token[],
  parent: string,
  parentLine: number,
  note: Token[] | undefined,
  out: DiagramBlock[],
  notes: Notes
): void {
  let at = 0
  let line = parentLine
  const moveTo = (to: number): void => {
    for (let i = parent.indexOf('\n', at); i !== -1 && i < to; i = parent.indexOf('\n', i + 1))
      line++
    at = to
  }
  for (const t of tokens) {
    let start = line
    const exact = t.raw ? parent.indexOf(t.raw, at) : -1
    if (exact !== -1) {
      moveTo(exact)
      start = line
      moveTo(exact + t.raw.length)
    } else {
      // 목록·인용·각주 안의 토큰은 들여쓰기·`>` 를 뗀 글에서 lexing 해 `raw` 가 부모 안에 그대로 있지 않다. 그래도 줄은
      // 그대로이므로 첫 줄을 찾아 그 줄부터 토큰의 줄 수만큼 건너뛴다. 찾지 못하면 앞 토큰이 끝난 줄을 쓴다.
      const first = t.raw
        .split('\n')
        .find((l) => l.trim())
        ?.trim()
      const found = first ? parent.indexOf(first, at) : -1
      if (found !== -1) {
        moveTo(found)
        start = line
        const rest = t.raw.replace(/\n+$/, '').split('\n').length - 1
        let end = found
        for (let i = 0; i < rest && end !== -1; i++) end = parent.indexOf('\n', end + 1)
        moveTo(end === -1 ? parent.length : end)
      }
    }
    if (t.type === 'code') {
      const kind = (t as Tokens.Code).lang?.match(/^\S*/)?.[0]
      if (isDrawn(kind)) {
        const block = { index: out.length + 1, kind, line: start, source: (t as Tokens.Code).text }
        out.push(block)
        if (note) notes.set(block, note)
      }
    }
    const children = childTokens(t)
    if (children)
      walk(children, t.raw, start, t.type === 'footnoteDef' ? children : note, out, notes)
  }
}

function isDrawn(kind: string | undefined): kind is BlockError['kind'] {
  return (DRAWN as readonly (string | undefined)[]).includes(kind)
}

// 펜스 블록을 품을 수 없는(안이 inline 토큰뿐인) 토큰이다.
const LEAVES = new Set([
  'paragraph',
  'heading',
  'text',
  'table',
  'html',
  'code',
  'space',
  'hr',
  'def'
])

function childTokens(t: Token): Token[] | undefined {
  if (LEAVES.has(t.type)) return undefined
  if (t.type === 'list') return (t as Tokens.List).items
  return 'tokens' in t ? t.tokens : undefined
}

/** 문서를 넣고, main 이 답을 기다리는 put(`request` 가 있음)이면 블록을 검사해 답한다. */
export async function putAndCheck(
  item: CanvasItem,
  request: number | undefined,
  put: (item: CanvasItem) => void,
  check: BlockCheckers,
  reply: (request: number, reply: CanvasPutReply) => void
): Promise<void> {
  put(item)
  if (request === undefined) return
  let answer: CanvasPutReply
  try {
    answer = { blocks: await checkBlocks(item, check) }
  } catch {
    answer = { unchecked: true }
  }
  reply(request, answer)
}

export type BlockCheckers = {
  parse: (source: string) => Promise<void>
  svgError: (source: string) => string | undefined
}

/**
 * mermaid 블록은 모두 한꺼번에 파싱을 맡긴다. 하나씩 기다리면 그 사이에 화면이 맡긴 그리기가 `mermaid.ts` 의 queue 에
 * 끼어들어 검사가 늦어지기 때문이다.
 * `.mmd`·`.mermaid` 파일은 파일 전체가 블록 하나라, mermaid 오류의 줄 번호가 곧 파일의 줄이므로 `line` 을 적지 않는다.
 */
export async function checkBlocks(item: CanvasItem, check: BlockCheckers): Promise<BlockError[]> {
  // `mermaid`·`svg` 라는 글자가 없는 문서는 lexing 하지 않는다. `put` 이 문서를 넣을 때(`toEntry`) 이미 한 번 lexing 했기 때문이다.
  if (item.kind !== 'markdown' || !DRAWN.some((kind) => item.text.includes(kind))) return []
  const whole = item.path !== undefined && isMermaidPath(item.path)
  const blocks = diagramBlocks(item.text)
  const results = await Promise.all(
    blocks.map((block) =>
      block.kind === 'svg' ? check.svgError(block.source) : parseError(check.parse, block.source)
    )
  )
  return blocks.flatMap(({ index, kind, line }, i) => {
    const error = results[i]
    if (error === undefined) return []
    return [whole ? { index, kind, error } : { index, kind, line, error }]
  })
}

async function parseError(
  parse: BlockCheckers['parse'],
  source: string
): Promise<string | undefined> {
  try {
    await parse(source)
    return undefined
  } catch (e) {
    return (e instanceof Error ? e.message : String(e)) || 'Unable to render the diagram'
  }
}
