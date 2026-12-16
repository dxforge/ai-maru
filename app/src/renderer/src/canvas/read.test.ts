import { describe, expect, it } from 'vitest'
import { mermaidDoc, type CanvasItem } from '../../../shared/canvas'
import { getDoc, listRows, removeDoc } from './read'
import { createCanvas } from './store'

const AT = Date.UTC(2026, 11, 8, 1, 2, 3)

function canvasOf(...items: CanvasItem[]) {
  const c = createCanvas(undefined, () => AT)
  for (const item of items) c.put(item)
  return c
}

const md = (id: string, text: string, more: Partial<CanvasItem> = {}): CanvasItem =>
  ({ id, kind: 'markdown', text, ...more }) as CanvasItem

const items: CanvasItem[] = [
  md('plan', '# 설계\n\n본문\n', { cell: 'c-1', pty: 'p-1' }),
  md('plan', '# 다른 cell\n', { cell: 'c-2', pty: 'p-2' }),
  md('loose', '본문만\n', { title: '제목' }),
  md('/r/flow.mmd', mermaidDoc('graph LR\n'), { path: '/r/flow.mmd', cell: 'c-1' }),
  {
    id: '/r/a.ts',
    kind: 'code',
    name: 'a.ts',
    text: 'const a = 1\n',
    path: '/r/a.ts',
    line: 7,
    cell: 'c-1'
  },
  {
    id: 'shot',
    kind: 'image',
    name: 'shot.png',
    mime: 'image/png',
    bytes: new Uint8Array([1]),
    path: '/r/shot.png',
    cell: 'c-3'
  }
]
const knowsOpen = (cell: string) => ['c-1', 'c-2', 'c-9'].includes(cell)

describe('listRows', () => {
  const c = canvasOf(...items)

  it('cell 의 문서를 목록 순서대로 cell·id·제목·종류·경로·pty·넣은 시각으로 낸다', () => {
    expect(listRows(c.entries(), knowsOpen, { cell: 'c-1' })).toEqual({
      docs: [
        {
          cell: 'c-1',
          id: '/r/a.ts',
          title: 'a.ts',
          kind: 'code',
          path: '/r/a.ts',
          at: '2026-12-08T01:02:03.000Z'
        },
        {
          cell: 'c-1',
          id: '/r/flow.mmd',
          title: 'flow.mmd',
          kind: 'markdown',
          path: '/r/flow.mmd',
          at: '2026-12-08T01:02:03.000Z'
        },
        {
          cell: 'c-1',
          id: 'plan',
          title: '설계',
          kind: 'markdown',
          pty: 'p-1',
          at: '2026-12-08T01:02:03.000Z'
        }
      ]
    })
  })

  it('all 은 모든 cell 과 cell 없는 문서를, cell null 은 cell 없는 문서만 낸다', () => {
    const all = listRows(c.entries(), knowsOpen, { all: true })
    expect('docs' in all && all.docs.map((d) => [d.cell, d.id])).toEqual([
      // 코드 문서는 강조를 기다리는 동안 들어온 문서 뒤에 넣으므로 맨 위다.
      ['c-1', '/r/a.ts'],
      ['c-3', 'shot'],
      ['c-1', '/r/flow.mmd'],
      [null, 'loose'],
      ['c-2', 'plan'],
      ['c-1', 'plan']
    ])
    const none = listRows(c.entries(), knowsOpen, { cell: null })
    expect('docs' in none && none.docs.map((d) => [d.id, d.title])).toEqual([['loose', '제목']])
  })

  it('아는 cell 이면 문서가 없어도 빈 목록이고, 문서만 남은 닫힌 cell 도 아는 cell 이다', () => {
    expect(listRows(c.entries(), knowsOpen, { cell: 'c-9' })).toEqual({ docs: [] })
    const closed = listRows(c.entries(), knowsOpen, { cell: 'c-3' })
    expect('docs' in closed && closed.docs.map((d) => d.id)).toEqual(['shot'])
  })

  it('모르는 cell 은 no_cell 이다', () => {
    expect(listRows(c.entries(), knowsOpen, { cell: 'c-404' })).toEqual({
      error: 'no_cell',
      message: 'no cell c-404'
    })
  })
})

describe('getDoc', () => {
  const c = canvasOf(...items)
  const get = (q: Parameters<typeof getDoc>[2]) => getDoc(c.entries(), knowsOpen, q)

  it('마크다운은 넣은 원문 그대로, mermaid 파일은 감싼 펜스를 뺀 원문이다', () => {
    expect(get({ id: 'plan', cell: 'c-1' })).toEqual({
      doc: {
        cell: 'c-1',
        id: 'plan',
        title: '설계',
        kind: 'markdown',
        pty: 'p-1',
        at: '2026-12-08T01:02:03.000Z',
        text: '# 설계\n\n본문\n'
      }
    })
    expect(get({ id: '/r/flow.mmd', cell: 'c-1' })).toMatchObject({
      doc: { text: 'graph LR\n', path: '/r/flow.mmd' }
    })
  })

  it('코드는 원문과 줄을, 이미지는 이름·경로만 낸다', () => {
    expect(get({ id: '/r/a.ts', cell: 'c-1' })).toMatchObject({
      doc: { kind: 'code', text: 'const a = 1\n', line: 7 }
    })
    const image = get({ id: 'shot', cell: 'c-3' })
    expect(image).toMatchObject({ doc: { kind: 'image', name: 'shot.png', path: '/r/shot.png' } })
    expect('doc' in image && 'text' in image.doc).toBe(false)
  })

  it('cell null 은 cell 없는 문서에서 찾는다', () => {
    expect(get({ id: 'loose', cell: null })).toMatchObject({
      doc: { cell: null, text: '본문만\n' }
    })
    expect(get({ id: 'plan', cell: null })).toEqual({
      error: 'no_doc',
      message: 'no document plan without a cell'
    })
  })

  it('cell 없이 찾으면 하나뿐일 때 그것을, 여러 cell 에 있으면 그 cell 들을 알린다', () => {
    expect(get({ id: 'shot' })).toMatchObject({ doc: { cell: 'c-3' } })
    expect(get({ id: 'plan' })).toEqual({
      error: 'ambiguous',
      message: 'document plan is in more than one cell (c-2, c-1); give the cell'
    })
  })

  it('없는 id·모르는 cell 은 오류다', () => {
    expect(get({ id: 'nope' })).toEqual({ error: 'no_doc', message: 'no document nope' })
    expect(get({ id: 'plan', cell: 'c-9' })).toEqual({
      error: 'no_doc',
      message: 'no document plan in cell c-9'
    })
    expect(get({ id: 'plan', cell: 'c-404' })).toEqual({
      error: 'no_cell',
      message: 'no cell c-404'
    })
  })
})

describe('removeDoc', () => {
  it('cell 의 id 문서를 지우고, cell null 이면 cell 없는 문서를 지운다', () => {
    const c = canvasOf(...items)
    expect(removeDoc(c.discard, { id: 'plan', cell: 'c-1' })).toEqual({ removed: true })
    expect(removeDoc(c.discard, { id: 'loose', cell: null })).toEqual({ removed: true })
    expect(removeDoc(c.discard, { id: 'shot', cell: 'c-3' })).toEqual({ removed: true })
    expect(c.entries().map((e) => [e.cell ?? null, e.id])).toEqual([
      ['c-1', '/r/a.ts'],
      ['c-1', '/r/flow.mmd'],
      ['c-2', 'plan']
    ])
  })

  it('그 cell 에 없는 id 는 no_doc 이고 다른 cell 의 같은 id 는 지우지 않는다', () => {
    const c = canvasOf(...items)
    expect(removeDoc(c.discard, { id: 'shot', cell: 'c-1' })).toEqual({
      error: 'no_doc',
      message: 'no document shot in cell c-1'
    })
    expect(removeDoc(c.discard, { id: 'plan', cell: null })).toEqual({
      error: 'no_doc',
      message: 'no document plan without a cell'
    })
    expect(c.entries()).toHaveLength(items.length)
  })
})
