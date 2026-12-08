// @vitest-environment jsdom
import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { checkBlocks, diagramBlocks, putAndCheck, type BlockCheckers } from './blockCheck'
import * as markdown from './markdown'
import { svgError } from './svgBlocks'

const lexing = vi.hoisted(() => ({ throws: false }))
vi.mock('./markdown', async (original) => {
  const actual = await original<typeof import('./markdown')>()
  return {
    ...actual,
    lexMarkdown: (text: string) => {
      if (lexing.throws) throw new RangeError('Maximum call stack size exceeded')
      return actual.lexMarkdown(text)
    }
  }
})
const { prepareMarkdown, renderPart } = markdown

const at = (text: string) =>
  diagramBlocks(text).map(({ index, kind, line }) => ({ index, kind, line }))

describe('diagramBlocks', () => {
  it('mermaid·svg 블록을 함께 세고, 줄은 여는 펜스가 있는 줄이다', () => {
    const text = [
      '```mermaid', // 1
      'graph LR',
      '```',
      '',
      '```ts', // 5
      'const a = 1',
      '```',
      '',
      '~~~svg', // 9
      '<svg/>',
      '~~~',
      '',
      '````mermaid foo', // 13
      'pie',
      '````'
    ].join('\n')
    expect(diagramBlocks(text)).toEqual([
      { index: 1, kind: 'mermaid', line: 1, source: 'graph LR' },
      { index: 2, kind: 'svg', line: 9, source: '<svg/>' },
      { index: 3, kind: 'mermaid', line: 13, source: 'pie' }
    ])
  })

  it('CRLF 문서도 줄을 같게 센다', () => {
    expect(at('# t\r\n\r\n```mermaid\r\ngraph LR\r\n```\r\n')).toEqual([
      { index: 1, kind: 'mermaid', line: 3 }
    ])
  })

  it('목록·인용 안의 펜스도 화면 순서대로 세고 그 줄을 적는다', () => {
    const text = [
      '- 하나', // 1
      '- 둘',
      '',
      '  ```mermaid', // 4
      '  graph LR',
      '  ```',
      '',
      '> 인용', // 8
      '>',
      '> ```svg', // 10
      '> <svg/>',
      '> ```',
      '',
      '1. ```mermaid', // 14
      '   pie',
      '   ```'
    ].join('\n')
    expect(at(text)).toEqual([
      { index: 1, kind: 'mermaid', line: 4 },
      { index: 2, kind: 'svg', line: 10 },
      { index: 3, kind: 'mermaid', line: 14 }
    ])
  })

  it('같은 블록이 여러 번 있어도 각자의 줄을 적는다', () => {
    const block = '```mermaid\ngraph LR\n```\n'
    const item = '- ```mermaid\n  graph LR\n  ```\n'
    expect(at(`${block}\n${item}${item}\n${block}`).map((b) => b.line)).toEqual([1, 5, 8, 12])
  })

  it('들여 쓴 코드 블록·inline code·다른 언어는 블록이 아니다', () => {
    expect(at('    mermaid\n\n`mermaid`\n\n```Mermaid\nx\n```\n\n```\nmermaid\n```\n')).toEqual([])
  })

  it('빈 문서·블록 없는 문서는 블록이 없다', () => {
    expect(at('')).toEqual([])
    expect(at('# 제목\n\n본문\n')).toEqual([])
  })

  it('참조되지 않은 각주 정의 안의 블록은 화면이 그리지 않으므로 내지 않지만 순번으로는 센다', () => {
    const text = [
      '본문[^a]', // 1
      '',
      '[^a]: 실린 각주',
      '',
      '    ```svg', // 5
      '    <svg/>',
      '    ```',
      '',
      '[^b]: 실리지 않은 각주',
      '',
      '    ```mermaid', // 11
      '    bad',
      '    ```',
      '',
      '```mermaid', // 15
      'graph LR',
      '```'
    ].join('\n')
    expect(at(text)).toEqual([
      { index: 1, kind: 'svg', line: 5 },
      { index: 3, kind: 'mermaid', line: 15 }
    ])
    const el = document.createElement('div')
    el.innerHTML = prepareMarkdown(text).parts.map(renderPart).join('')
    expect(el.querySelectorAll('code.language-mermaid, code.language-svg')).toHaveLength(2)
  })

  it('lexing 이 던지면 블록이 없다', () => {
    lexing.throws = true
    try {
      expect(diagramBlocks('```mermaid\nx\n```\n')).toEqual([])
    } finally {
      lexing.throws = false
    }
  })

  const piece = fc.oneof(
    fc.constantFrom(
      '# 제목',
      '본문 `mermaid` 글',
      '---',
      '<div>html</div>',
      '    들여 쓴 코드',
      '| a |\n| - |\n| 1 |'
    ),
    fc
      .tuple(
        fc.constantFrom('```', '~~~', '````'),
        fc.constantFrom('mermaid', 'svg', 'mermaid foo', 'svg x=1', 'ts', '', 'Mermaid'),
        fc.array(fc.constantFrom('graph LR', 'A-->B', '<svg/>', '', '  pie'), { maxLength: 3 })
      )
      .map(([fence, info, body]) => [`${fence}${info}`, ...body, fence].join('\n')),
    fc.constantFrom('- ', '> ', '1. ').chain((mark) =>
      fc.constantFrom('```mermaid\nA-->B\n```', '```svg\n<svg/>\n```', '글').map((inner) =>
        inner
          .split('\n')
          .map(
            (l, i) => (i === 0 ? mark : mark.startsWith('>') ? '> ' : ' '.repeat(mark.length)) + l
          )
          .join('\n')
      )
    )
  )

  it('화면의 mermaid·svg 블록과 종류·원문·순서가 같다', () => {
    fc.assert(
      fc.property(
        fc.array(piece, { maxLength: 8 }),
        fc.constantFrom('\n\n', '\r\n\r\n'),
        (pieces, sep) => {
          const text = pieces.join(sep)
          const el = document.createElement('div')
          el.innerHTML = prepareMarkdown(text).parts.map(renderPart).join('')
          const drawn = [...el.querySelectorAll('pre > code')]
            .filter((c) => /\blanguage-(mermaid|svg)\b/.test(c.className))
            .map((c) => ({
              kind: c.className.replace('language-', ''),
              source: c.textContent!.replace(/\n$/, '')
            }))
          expect(
            diagramBlocks(text).map(({ kind, source }) => ({
              kind,
              source: source.replace(/\n$/, '')
            }))
          ).toEqual(drawn)
        }
      )
    )
  })

  it('이어 붙인 블록의 줄은 그 블록의 여는 펜스를 넣은 줄이다 — 목록·인용 안이어도 같다', () => {
    const fenced = fc
      .tuple(
        fc.constantFrom('mermaid', 'svg'),
        fc.array(fc.constantFrom('x', 'A-->B'), { maxLength: 4 }),
        fc.constantFrom(['', ''], ['- ', '  '], ['> ', '> '], ['10. ', '    '])
      )
      .map(([kind, body, [mark, indent]]) => ({
        kind,
        lines: [`${mark}\`\`\`${kind}`, ...[...body, '```'].map((l) => indent + l)]
      }))
    const other = fc.array(fc.constantFrom('본문', '# h', '- a', '> q', ''), {
      minLength: 1,
      maxLength: 3
    })
    fc.assert(
      fc.property(fc.array(fc.tuple(other, fenced), { maxLength: 6 }), (parts) => {
        const lines: string[] = []
        const want: { kind: string; line: number }[] = []
        for (const [before, block] of parts) {
          lines.push(...before, '')
          want.push({ kind: block.kind, line: lines.length + 1 })
          lines.push(...block.lines, '')
        }
        expect(diagramBlocks(lines.join('\n')).map(({ kind, line }) => ({ kind, line }))).toEqual(
          want
        )
      })
    )
  })
})

describe('checkBlocks', () => {
  const failing: BlockCheckers = {
    parse: async (source) => {
      if (source.includes('bad'))
        throw new Error(`Parse error on line 2:\n${source}\n---^\nExpecting 'X', got 'Y'`)
    },
    svgError
  }
  const md = (text: string, path?: string) => ({
    id: 'd',
    kind: 'markdown' as const,
    text,
    ...(path && { path })
  })

  it('그리지 못한 블록만 순번·종류·줄과 줄이지 않은 오류 원문으로 낸다', async () => {
    const text = '```mermaid\ngraph LR\n```\n\n```svg\n<p>no</p>\n```\n\n```mermaid\nbad\n```\n'
    expect(await checkBlocks(md(text), failing)).toEqual([
      { index: 2, kind: 'svg', line: 5, error: 'No <svg> element in the svg block' },
      {
        index: 3,
        kind: 'mermaid',
        line: 9,
        error: "Parse error on line 2:\nbad\n---^\nExpecting 'X', got 'Y'"
      }
    ])
  })

  it('svg 는 화면과 같은 이유로 거른다', async () => {
    const text = '```svg\n<svg width="10" height="10"/>\n```\n\n```svg\n<svg width="100%"/>\n```\n'
    expect(await checkBlocks(md(text), failing)).toEqual([
      {
        index: 2,
        kind: 'svg',
        line: 5,
        error: 'The <svg> element needs a viewBox or a numeric width and height'
      }
    ])
  })

  it('`.mmd`·`.mermaid` 파일은 줄을 적지 않는다', async () => {
    for (const path of ['/r/flow.mmd', '/r/flow.MERMAID']) {
      expect(await checkBlocks(md('```mermaid\nbad\n```\n', path), failing)).toEqual([
        { index: 1, kind: 'mermaid', error: expect.stringContaining('Parse error') }
      ])
    }
  })

  it('mermaid 를 읽지 못했거나 Error 가 아닌 것을 던지면 그 글을 오류로 낸다', async () => {
    const parse = vi
      .fn()
      .mockRejectedValueOnce(new Error('chunk failed'))
      .mockRejectedValueOnce('str')
    expect(
      await checkBlocks(md('```mermaid\na\n```\n\n```mermaid\nb\n```\n'), { parse, svgError })
    ).toEqual([
      { index: 1, kind: 'mermaid', line: 1, error: 'chunk failed' },
      { index: 2, kind: 'mermaid', line: 5, error: 'str' }
    ])
  })

  it('코드·이미지 문서와 블록 없는 마크다운은 검사하지 않는다', async () => {
    const parse = vi.fn()
    const check = { parse, svgError }
    expect(
      await checkBlocks(
        { id: 'a', kind: 'code', text: '```mermaid\nbad\n```', path: '/r/a.md', name: 'a.md' },
        check
      )
    ).toEqual([])
    expect(
      await checkBlocks(
        { id: 'b', kind: 'image', name: 'b.png', mime: 'image/png', bytes: new Uint8Array() },
        check
      )
    ).toEqual([])
    expect(await checkBlocks(md('# 글\n'), check)).toEqual([])
    expect(parse).not.toHaveBeenCalled()
  })
})

describe('putAndCheck', () => {
  const item = { id: 'd', kind: 'markdown' as const, text: '```mermaid\nbad\n```\n' }
  const bad = new Error('Parse error on line 1')
  const throwing: BlockCheckers = {
    parse: async () => {
      throw bad
    },
    svgError: () => undefined
  }

  it('답을 기다리지 않는 put 은 넣기만 하고 검사하지도 답하지도 않는다', async () => {
    const put = vi.fn()
    const parse = vi.fn()
    const reply = vi.fn()
    await putAndCheck(item, undefined, put, { parse, svgError }, reply)
    expect(put).toHaveBeenCalledWith(item)
    expect(parse).not.toHaveBeenCalled()
    expect(reply).not.toHaveBeenCalled()
  })

  it('답을 기다리는 put 은 넣은 뒤 그리지 못한 블록으로 답한다', async () => {
    const calls: string[] = []
    const reply = vi.fn(() => calls.push('reply'))
    await putAndCheck(item, 7, () => calls.push('put'), throwing, reply)
    expect(calls).toEqual(['put', 'reply'])
    expect(reply).toHaveBeenCalledWith(7, {
      blocks: [{ index: 1, kind: 'mermaid', error: 'Parse error on line 1', line: 1 }]
    })
  })

  it('검사가 던지면 unchecked 로 답한다', async () => {
    const reply = vi.fn()
    const svg = { ...item, text: '```svg\n<svg/>\n```\n' }
    const broken = (): never => {
      throw new Error('boom')
    }
    await putAndCheck(svg, 8, vi.fn(), { parse: async () => {}, svgError: broken }, reply)
    expect(reply).toHaveBeenCalledWith(8, { unchecked: true })
  })
})
