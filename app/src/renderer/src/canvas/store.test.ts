import { resolveObjectURL } from 'node:buffer'
import { Marked } from 'marked'
import { describe, expect, it, vi } from 'vitest'
import type { CanvasItem } from '../../../shared/canvas'
import { CodeBody } from './code'
import { MarkdownBody } from './markdown'
import {
  bodyOf,
  canZoomText,
  clockTime,
  CODE_WAIT_MS,
  codeBodyOf,
  copyOf,
  createCanvas,
  docKey,
  fileOf,
  groupChoices,
  openCells,
  viewKey,
  type Canvas,
  type CanvasPanel,
  type CellCanvas,
  type CellChoice,
  type OpenCell
} from './store'

const md = (id: string, text: string, title?: string): CanvasItem => ({
  id,
  kind: 'markdown',
  text,
  title
})

const image = (id: string, name: string): CanvasItem => ({
  id,
  kind: 'image',
  name,
  mime: 'image/png',
  bytes: new Uint8Array([1])
})

function titleOf(item: CanvasItem): string {
  const c = createCanvas()
  c.put(item)
  return c.docs.value[0].title
}

const docOf = (c: Canvas, id: string) => c.docs.value.find((d) => d.id === id)
const k = (id: string, cell?: string): string => docKey(id, cell)
const keys = (...ids: string[]): string[] => ids.map((id) => k(id))
const urlOf = (c: Canvas, id: string): string => (docOf(c, id) as { url: string }).url

function allPanel(now?: () => number) {
  const c = createCanvas(undefined, now)
  c.sync([A])
  const p = c.of('c-a')
  p.choose('all')
  return { c, p }
}

describe('createCanvas', () => {
  it('처음엔 문서도 없고 Canvas 도 닫혀 있다', () => {
    const c = createCanvas()
    c.sync([A])
    expect(c.docs.value).toEqual([])
    expect(c.of('c-a').open.value).toBe(false)
    expect([...c.expanded]).toEqual([])
  })

  it('새 문서는 펼친 채 맨 위에 들어가고 Canvas 가 열린다', () => {
    const { c, p } = allPanel()
    c.put(md('a', 'A'))
    c.expand(k('a'), false)
    c.put(md('b', 'B'))
    expect(c.docs.value.map((d) => d.id)).toEqual(['b', 'a'])
    expect([...c.expanded]).toEqual(keys('b'))
    expect(p.open.value).toBe(true)
  })

  it('같은 id 가 다시 오면 자리와 펼침 상태를 지킨 채 내용만 바뀐다', () => {
    const c = createCanvas()
    c.put(md('a', 'A'))
    c.put(md('b', 'B'))
    c.expand(k('a'), false)
    c.put(md('a', '# A2'))
    expect(c.docs.value.map((d) => d.id)).toEqual(['b', 'a'])
    expect(docOf(c, 'a')?.title).toBe('A2')
    expect(c.expanded.has(k('a'))).toBe(false)
  })

  const code = (line?: number): CanvasItem => ({
    id: '/r/a.ts',
    kind: 'code',
    name: 'a.ts',
    text: 'a\nb\nc\n',
    ...(line === undefined ? {} : { line })
  })

  it('코드 문서는 파일 이름이 제목이고, 같은 id 로 다시 오면 새 본문과 새 줄로 바뀐다', async () => {
    vi.spyOn(CodeBody.prototype, 'highlighted').mockResolvedValue('<span>a</span>')
    const c = createCanvas()
    c.put(code(2))
    await vi.waitFor(() => expect(docOf(c, '/r/a.ts')).toBeDefined())
    const first = codeBodyOf(docOf(c, '/r/a.ts')!)!
    expect(docOf(c, '/r/a.ts')?.title).toBe('a.ts')
    expect([first.code, first.count, first.line]).toEqual(['a\nb\nc', 3, 2])
    c.put(code(9))
    await vi.waitFor(() => expect(codeBodyOf(docOf(c, '/r/a.ts')!)!.id).not.toBe(first.id))
    expect(codeBodyOf(docOf(c, '/r/a.ts')!)!.line).toBe(3)
    expect(c.docs.value).toHaveLength(1)
    vi.restoreAllMocks()
  })

  it('코드 문서는 강조를 기다렸다 넣고, 기다리는 시간이 지나면 강조 없이 넣는다', async () => {
    vi.useFakeTimers()
    vi.spyOn(CodeBody.prototype, 'highlighted').mockReturnValue(new Promise(() => {}))
    const { c, p } = allPanel()
    c.put(code())
    await vi.advanceTimersByTimeAsync(CODE_WAIT_MS - 1)
    expect(c.docs.value).toEqual([])
    expect(p.open.value).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(c.docs.value.map((d) => d.id)).toEqual(['/r/a.ts'])
    expect(p.open.value).toBe(true)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('강조를 기다리는 동안 같은 문서가 다시 오면, 앞 것이 늦게 끝나도 마지막에 온 것을 덮지 않는다', async () => {
    vi.useFakeTimers()
    vi.spyOn(CodeBody.prototype, 'highlighted')
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValue('<span>a</span>')
    const c = createCanvas()
    c.put(code(1))
    c.put(code(2))
    await vi.advanceTimersByTimeAsync(0)
    expect(codeBodyOf(c.docs.value[0])!.line).toBe(2)
    await vi.advanceTimersByTimeAsync(CODE_WAIT_MS)
    expect(c.docs.value).toHaveLength(1)
    expect(codeBodyOf(c.docs.value[0])!.line).toBe(2)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('받은 시각을 붙이고, 같은 id 로 고치면 고친 시각으로 바꾼다', () => {
    let t = 1000
    const c = createCanvas(undefined, () => t)
    c.put(md('a', 'A'))
    t = 2000
    c.put(md('b', 'B'))
    expect(docOf(c, 'a')?.at).toBe(1000)
    t = 3000
    c.put(md('a', 'A2'))
    expect(docOf(c, 'a')?.at).toBe(3000)
    expect(docOf(c, 'b')?.at).toBe(2000)
  })

  it('같은 id 의 이미지가 다시 오면 앞 그림의 URL 을 놓는다', () => {
    const c = createCanvas()
    c.put(image('i', 'a.png'))
    const first = urlOf(c, 'i')
    c.put(image('i', 'a.png'))
    expect(resolveObjectURL(first)).toBeUndefined()
    expect(resolveObjectURL(urlOf(c, 'i'))).toBeDefined()
  })

  it('같은 id 로 이미지 대신 마크다운이 오면 그림의 URL 을 놓는다', () => {
    const c = createCanvas()
    c.put(image('i', 'a.png'))
    const url = urlOf(c, 'i')
    c.put(md('i', '# text'))
    expect(resolveObjectURL(url)).toBeUndefined()
    expect(docOf(c, 'i')?.kind).toBe('markdown')
    expect(docOf(c, 'i')?.title).toBe('text')
  })

  it('지우면 목록과 펼침 상태에서 빠지고, 이미지는 URL 을 놓는다', () => {
    const c = createCanvas()
    c.put(image('i', 'a.png'))
    c.put(md('a', 'A'))
    const url = urlOf(c, 'i')
    c.remove(k('i'))
    expect(c.docs.value.map((d) => d.id)).toEqual(['a'])
    expect([...c.expanded]).toEqual(keys('a'))
    expect(resolveObjectURL(url)).toBeUndefined()
    c.remove(k('nope'))
    expect(c.docs.value.map((d) => d.id)).toEqual(['a'])
  })

  it('지운 id 로 다시 오면 새 문서처럼 펼친 채 맨 위에 들어간다', () => {
    const c = createCanvas()
    c.put(md('a', 'A'))
    c.put(md('b', 'B'))
    c.remove(k('a'))
    c.put(md('a', 'A2'))
    expect(c.docs.value.map((d) => d.id)).toEqual(['a', 'b'])
    expect(c.expanded.has(k('a'))).toBe(true)
  })

  it('글자 배율은 100% 에서 시작해 그 문서에만 걸리고, 접었다 펴거나 같은 id 로 다시 와도 잇는다', () => {
    const c = createCanvas()
    c.put(md('a', 'A'))
    c.put(md('b', 'B'))
    c.put({ ...md('a', 'A'), cell: 'c-b' })
    expect(c.zoomOf(k('a'))).toBe(1)
    c.setZoom(k('a'), 1.5)
    expect([c.zoomOf(k('a')), c.zoomOf(k('b')), c.zoomOf(k('a', 'c-b'))]).toEqual([1.5, 1, 1])
    c.expand(k('a'), false)
    c.expand(k('a'), true)
    c.put(md('a', 'A2'))
    expect(c.zoomOf(k('a'))).toBe(1.5)
    c.setZoom(k('a'), 1)
    expect(c.zoomOf(k('a'))).toBe(1)
  })

  it('지운 문서의 글자 배율은 버려, 같은 id 로 다시 오면 100% 다', () => {
    const c = createCanvas()
    c.put(md('a', 'A'))
    c.setZoom(k('a'), 2)
    c.remove(k('a'))
    c.put(md('a', 'A2'))
    expect(c.zoomOf(k('a'))).toBe(1)
  })

  it('여러 문서를 함께 펼치고, 모두 접기·모두 펼치기는 보기의 모든 문서를 접고 펼친다', () => {
    const { c, p } = allPanel()
    c.put(md('a', 'A'))
    c.put(md('b', 'B'))
    c.expand(k('a'), false)
    c.expand(k('a'), true)
    expect([...c.expanded].toSorted()).toEqual(keys('a', 'b'))
    p.collapseAll()
    expect([...c.expanded]).toEqual([])
    expect(c.docs.value).toHaveLength(2)
    p.expandAll()
    expect([...c.expanded].toSorted()).toEqual(keys('a', 'b'))
  })

  it('붙잡은 동안 온 문서는 새 문서도 고친 문서도 넣지 않고 수만 세며, 놓으면 받은 순서와 받은 시각으로 넣는다', () => {
    let t = 1000
    const { c, p } = allPanel(() => t)
    c.put(md('a', '# A'))
    p.hold(true)
    t = 2000
    c.put(md('b', 'B'))
    c.put(md('a', '# A2'))
    c.put(md('c', 'C'))
    expect(c.docs.value.map((d) => d.id)).toEqual(['a'])
    expect(docOf(c, 'a')?.title).toBe('A')
    expect(p.held.value).toBe(3)
    t = 3000
    p.hold(false)
    expect(c.docs.value.map((d) => d.id)).toEqual(['c', 'b', 'a'])
    expect(docOf(c, 'a')?.title).toBe('A2')
    expect(docOf(c, 'a')?.at).toBe(2000)
    expect([...c.expanded].toSorted()).toEqual(keys('a', 'b', 'c'))
    expect(p.held.value).toBe(0)
  })

  it('쌓인 문서를 지금 넣어도 붙잡은 채라, 그 뒤에 온 문서는 다시 쌓인다', () => {
    const { c, p } = allPanel()
    c.put(md('a', 'A'))
    p.hold(true)
    c.put(md('b', 'B'))
    p.flush()
    expect(c.docs.value.map((d) => d.id)).toEqual(['b', 'a'])
    expect(p.held.value).toBe(0)
    c.put(md('c', 'C'))
    expect(c.docs.value.map((d) => d.id)).toEqual(['b', 'a'])
    expect(p.held.value).toBe(1)
  })

  it('닫으면 쌓인 문서를 넣고 다시 열지 않으며, 닫힌 Canvas 는 붙잡지 않는다', () => {
    const { c, p } = allPanel()
    c.put(md('a', 'A'))
    p.hold(true)
    c.put(md('b', 'B'))
    p.close()
    expect(c.docs.value.map((d) => d.id)).toEqual(['b', 'a'])
    expect(p.open.value).toBe(false)
    p.hold(true)
    c.put(md('c', 'C'))
    expect(c.docs.value.map((d) => d.id)).toEqual(['c', 'b', 'a'])
    expect(p.open.value).toBe(true)
  })

  it('붙잡은 동안 지운 문서가 쌓여 있었으면 놓을 때 새 문서처럼 들어간다', () => {
    const { c, p } = allPanel()
    c.put(md('a', 'A'))
    c.put(md('b', 'B'))
    p.hold(true)
    c.put(md('a', 'A2'))
    c.remove(k('a'))
    expect(c.docs.value.map((d) => d.id)).toEqual(['b'])
    p.hold(false)
    expect(c.docs.value.map((d) => d.id)).toEqual(['a', 'b'])
  })

  it('닫은 뒤 문서가 오면 다시 열린다', () => {
    const { c, p } = allPanel()
    c.put(md('a', 'A'))
    p.close()
    expect(p.open.value).toBe(false)
    c.put(md('a', 'A2'))
    expect(p.open.value).toBe(true)
  })

  it('닫은 Canvas 를 다시 열면 펼침 상태가 그대로다', () => {
    const { c, p } = allPanel()
    c.put(md('a', 'A'))
    c.put(md('b', 'B'))
    c.expand(k('b'), false)
    p.close()
    p.toggle()
    expect(p.open.value).toBe(true)
    expect([...c.expanded]).toEqual(keys('a'))
  })

  it('toggle 은 열린 Canvas 를 닫고 닫힌 Canvas 를 연다 — 문서가 없어도 연다', () => {
    const { c, p } = allPanel()
    p.toggle()
    expect(p.open.value).toBe(true)
    p.toggle()
    expect(p.open.value).toBe(false)
    c.put(md('a', 'A'))
    p.toggle()
    expect(p.open.value).toBe(false)
    p.toggle()
    expect(p.open.value).toBe(true)
  })

  it('Canvas 의 열림은 받은 Opener 에 두고 읽는다', () => {
    const calls: [string, boolean][] = []
    const opened = new Set(['c-b'])
    const c = createCanvas({
      isOpen: (cell) => opened.has(cell),
      setOpen: (cell, on) => void calls.push([cell, on])
    })
    c.sync([A, B])
    expect([c.of('c-a').open.value, c.of('c-b').open.value]).toEqual([false, true])
    c.put(owned('a', 'c-a'))
    c.of('c-b').close()
    expect(calls).toEqual([
      ['c-a', true],
      ['c-b', false]
    ])
  })
})

describe('복사·저장할 내용', () => {
  // 묶음을 HTML 로 만드는 것은 DOM 환경에서 도는 `markdown.test.ts` 가 확인한다. 여기서는 묶음을 모두 잇는지만 확인한다.
  it('마크다운은 원문과, 나눠 그린 묶음을 모두 이은 HTML 이다', async () => {
    vi.spyOn(MarkdownBody.prototype, 'html').mockImplementation((i) => `<p>${i}</p>`)
    const text = `# 제목\n\n${Array.from({ length: 3000 }, (_, i) => `문단 ${i} ${'x'.repeat(50)}`).join('\n\n')}\n`
    const c = createCanvas()
    c.put(md('a', text))
    const entry = docOf(c, 'a')!
    expect(bodyOf(entry)!.length).toBe(2)
    expect(await copyOf(entry)).toEqual({ text, html: '<p>0</p><p>1</p>' })
    expect(await fileOf(entry)).toEqual({ name: '제목.md', data: text })
    vi.restoreAllMocks()
  })

  it('코드는 줄바꿈을 손보지 않은 원문만 싣고, 그 원문을 저장한다', async () => {
    vi.spyOn(CodeBody.prototype, 'highlighted').mockResolvedValue('<span>a</span>')
    const c = createCanvas()
    c.put({ id: '/r/a.ts', kind: 'code', name: 'a.ts', text: 'a\r\nb\r\n', path: '/r/a.ts' })
    await vi.waitFor(() => expect(docOf(c, '/r/a.ts')).toBeDefined())
    const entry = docOf(c, '/r/a.ts')!
    expect(await copyOf(entry)).toEqual({ text: 'a\r\nb\r\n' })
    expect(await fileOf(entry)).toEqual({ name: 'a.ts', data: 'a\r\nb\r\n' })
    vi.restoreAllMocks()
  })

  it('mermaid 파일은 펜스를 벗긴 원문만 싣는다', async () => {
    const c = createCanvas()
    c.put({
      id: '/r/f.mmd',
      kind: 'markdown',
      text: '```mermaid\ngraph LR\n```\n',
      path: '/r/f.mmd'
    })
    expect(await copyOf(docOf(c, '/r/f.mmd')!)).toEqual({ text: 'graph LR\n' })
  })

  it('글자 배율 버튼은 마크다운·코드 문서에 두고, 이미지와 mermaid 파일 문서에는 두지 않는다', async () => {
    const c = createCanvas()
    c.put(md('m', '# 제목\n'))
    c.put({
      id: '/r/f.mmd',
      kind: 'markdown',
      text: '```mermaid\ngraph LR\n```\n',
      path: '/r/f.mmd'
    })
    c.put({ id: '/r/n.md', kind: 'markdown', text: '```mermaid\ngraph LR\n```\n', path: '/r/n.md' })
    c.put({ id: 'c', kind: 'code', name: 'a.ts', text: 'a\n' })
    c.put({ id: 'i', kind: 'image', name: 'p', mime: 'image/png', bytes: new Uint8Array([1]) })
    await vi.waitFor(() => expect(docOf(c, 'c')).toBeDefined())
    expect(['m', '/r/f.mmd', '/r/n.md', 'c', 'i'].map((id) => canZoomText(docOf(c, id)!))).toEqual([
      true,
      false,
      true,
      true,
      false
    ])
  })

  it('이미지는 복사하지 않고, 받은 바이트를 그대로 저장한다', async () => {
    const c = createCanvas()
    c.put({
      id: '/r/shot.png',
      kind: 'image',
      name: 'shot.png',
      mime: 'image/png',
      bytes: new Uint8Array([1, 2, 3]),
      path: '/r/shot.png'
    })
    const entry = docOf(c, '/r/shot.png')!
    expect(await copyOf(entry)).toBeUndefined()
    expect(await fileOf(entry)).toEqual({
      name: 'shot.png',
      data: new Uint8Array([1, 2, 3])
    })
  })

  it('같은 id 로 다시 온 문서는 새 내용을 싣는다', async () => {
    const c = createCanvas()
    c.put(md('a', 'first'))
    c.put(md('a', 'second'))
    await expect(fileOf(docOf(c, 'a')!)).resolves.toMatchObject({ data: 'second' })
  })
})

const owned = (id: string, cell?: string, text = id): CanvasItem => ({
  ...md(id, text, text),
  pty: 'p-1',
  ...(cell === undefined ? {} : { cell })
})

const shownTexts = (c: CellCanvas): [string | undefined, string][] =>
  c.shown.value.map((d) => [d.cell, d.title])

const named = (id: string, workspace: string, cell: string, branch?: string): OpenCell => ({
  id,
  group: `w-${workspace}`,
  name: { workspace, cell: branch === undefined ? { name: cell } : { name: cell, branch } }
})

const A = named('c-a', 'ws', 'app', 'main')
const B = named('c-b', 'ws', 'core')
const C = named('c-c', 'other', 'docs')

const flat = (c: CanvasPanel): CellChoice[] => c.choices.value.flatMap((g) => g.cells)

const shownIds = (c: CanvasPanel): string[] => c.shown.value.map((d) => d.id)

describe('cell 별 Canvas', () => {
  it('문서에 보낸 pty 와 cell 을 붙이고, 소속이 없으면 붙이지 않는다', () => {
    const c = createCanvas()
    c.put(owned('a', 'c-a'))
    c.put(md('n', 'N'))
    expect(docOf(c, 'a')).toMatchObject({ pty: 'p-1', cell: 'c-a' })
    expect(docOf(c, 'n')).not.toHaveProperty('pty')
    expect(docOf(c, 'n')).not.toHaveProperty('cell')
  })

  it('처음 보기는 This cell 이라, cell 마다 그 cell 의 문서만 보인다', () => {
    const c = createCanvas()
    c.sync([A, B])
    c.put(owned('a', 'c-a'))
    c.put(owned('b', 'c-b'))
    c.put(owned('n'))
    const a = c.of('c-a')
    expect(a.view.value).toEqual({ cell: 'c-a' })
    expect(a.self.value).toBe(true)
    expect(shownIds(a)).toEqual(['a'])
    expect(shownIds(c.of('c-b'))).toEqual(['b'])
  })

  it('같은 cell 이면 같은 Canvas 를 돌려주고, 보기는 Canvas 마다 따로다', () => {
    const c = createCanvas()
    c.sync([A, B])
    expect(c.of('c-a')).toBe(c.of('c-a'))
    c.of('c-a').choose('all')
    expect(c.of('c-a').view.value).toBe('all')
    expect(c.of('c-b').view.value).toEqual({ cell: 'c-b' })
  })

  it('문서는 그 문서가 보기에 드는 Canvas 만 열고, 다른 cell 의 Canvas 는 닫힌 채다', () => {
    const c = createCanvas()
    c.sync([A, B])
    const [a, b] = [c.of('c-a'), c.of('c-b')]
    c.put(owned('b', 'c-b'))
    expect([a.open.value, b.open.value]).toEqual([false, true])
    c.put(owned('n'))
    expect([a.open.value, b.open.value]).toEqual([false, true])
    b.close()
    a.choose({ cell: 'c-b' })
    c.put(owned('b', 'c-b'))
    expect([a.open.value, b.open.value]).toEqual([true, true])
  })

  it('All documents 보기의 Canvas 는 어느 cell 의 문서든, 소속 없는 문서도 연다', () => {
    const c = createCanvas()
    c.sync([A, B])
    const [a, b] = [c.of('c-a'), c.of('c-b')]
    a.choose('all')
    c.put(owned('n'))
    expect([a.open.value, b.open.value]).toEqual([true, false])
    a.close()
    c.put(owned('b', 'c-b'))
    expect([a.open.value, b.open.value]).toEqual([true, true])
  })

  it('보기에 드는 Canvas 가 없는 문서도 목록에는 넣는다', () => {
    const c = createCanvas()
    c.sync([A])
    c.put(owned('n'))
    expect(c.of('c-a').open.value).toBe(false)
    expect(c.docs.value.map((d) => d.id)).toEqual(['n'])
  })

  it('같은 이름의 cell 목록을 다시 받으면 고를 목록을 새로 만들지 않고, 이름이 바뀌면 새로 만든다', () => {
    const c = createCanvas()
    c.sync([A, B])
    const a = c.of('c-a')
    const before = a.choices.value
    c.sync([{ ...A }, { ...B }])
    expect(a.choices.value).toBe(before)
    c.sync([A, named('c-b', 'ws', 'renamed')])
    expect(flat(a).map((x) => x.name.cell.name)).toEqual(['renamed'])
  })

  it('This cell 보기는 고를 cell 목록에 자기 cell 을 넣지 않는다', () => {
    const c = createCanvas()
    c.sync([A, B, C])
    expect(flat(c.of('c-a')).map((x) => x.id)).toEqual(['c-b', 'c-c'])
    expect(flat(c.of('c-b')).map((x) => x.id)).toEqual(['c-a', 'c-c'])
  })

  it('모든 문서 보기는 소속이 없는 문서까지 모두 보인다', () => {
    const c = createCanvas()
    c.sync([A, B])
    c.put(owned('a', 'c-a'))
    c.put(owned('b', 'c-b'))
    c.put(owned('n'))
    const a = c.of('c-a')
    a.choose('all')
    expect(a.viewCell.value).toBeNull()
    expect(a.self.value).toBe(false)
    expect(shownIds(a)).toEqual(['n', 'b', 'a'])
  })

  it('다른 cell 을 고른 보기는 그 cell 의 문서만 보인다', () => {
    const c = createCanvas()
    c.sync([A, B])
    c.put(owned('a', 'c-a'))
    c.put(owned('b', 'c-b'))
    const a = c.of('c-a')
    a.choose({ cell: 'c-b' })
    expect(a.viewCell.value).toBe('c-b')
    expect(a.self.value).toBe(false)
    expect(shownIds(a)).toEqual(['b'])
  })

  it('새 문서가 와도 보기는 바뀌지 않는다', () => {
    const c = createCanvas()
    c.sync([A, B])
    const a = c.of('c-a')
    c.put(owned('b', 'c-b'))
    expect(a.view.value).toEqual({ cell: 'c-a' })
    expect(shownIds(a)).toEqual([])
    expect(c.docs.value.map((d) => d.id)).toEqual(['b'])
  })

  it('고를 cell 은 workspace 로 묶어 열린 cell 을 모두 두고, 그 뒤에 문서가 남은 닫힌 cell 을 둔다', () => {
    const c = createCanvas()
    const D = named('c-d', 'ws', 'docs')
    c.sync([A, B, C, D])
    c.put(owned('b', 'c-b'))
    c.put(owned('c', 'c-c'))
    c.sync([A, D])
    const a = c.of('c-a')
    expect(a.choices.value).toEqual([
      {
        id: 'w-ws',
        workspace: 'ws',
        cells: [
          { ...D, closed: false },
          { ...B, closed: true }
        ]
      },
      { id: 'w-other', workspace: 'other', cells: [{ ...C, closed: true }] }
    ])
    c.remove(k('b', 'c-b'))
    expect(flat(a).map((x) => x.id)).toEqual(['c-d', 'c-c'])
  })

  it('닫힌 cell 은 닫히기 직전의 이름을 쓰고, 다시 열리면 닫힌 cell 이 아니다', () => {
    const c = createCanvas()
    c.sync([A, B])
    const a = c.of('c-a')
    c.put(owned('b', 'c-b'))
    const moved = named('c-b', 'other', 'core', 'fix')
    c.sync([A, moved])
    c.sync([A])
    expect(c.nameOf('c-b')).toEqual(moved.name)
    expect(a.choices.value.map((g) => g.workspace)).toEqual(['other'])
    expect(flat(a).find((x) => x.id === 'c-b')).toEqual({ ...moved, closed: true })
    expect(c.isClosed('c-b')).toBe(true)
    expect(c.isClosed('c-a')).toBe(false)
    c.sync([A, B])
    expect(c.nameOf('c-b')).toEqual(B.name)
    expect(flat(a).filter((x) => x.closed)).toEqual([])
    expect(c.isClosed('c-b')).toBe(false)
  })

  it('닫힌 cell 을 고른 보기는 그 cell 에 남은 문서를 보인다', () => {
    const c = createCanvas()
    c.sync([A, B])
    c.put(owned('b', 'c-b'))
    c.sync([A])
    const a = c.of('c-a')
    a.choose({ cell: 'c-b' })
    expect(shownIds(a)).toEqual(['b'])
  })

  it('고른 닫힌 cell 은 문서가 모두 지워져도 고를 cell 에 남고, 다른 보기로 바꾸면 빠진다', () => {
    const c = createCanvas()
    c.sync([A, B])
    c.put(owned('b', 'c-b'))
    c.sync([A])
    const a = c.of('c-a')
    a.choose({ cell: 'c-b' })
    c.remove(k('b', 'c-b'))
    expect(flat(a)).toEqual([{ ...B, closed: true }])
    a.choose('all')
    expect(flat(a)).toEqual([])
  })

  it('cell 이 닫히면 그 Canvas 는 붙잡은 것을 놓고, 다시 열린 cell 은 처음 보기의 새 Canvas 를 받는다', () => {
    const c = createCanvas()
    c.sync([A, B])
    const a = c.of('c-a')
    a.choose('all')
    a.toggle()
    a.hold(true)
    c.put(owned('n'))
    expect(c.docs.value).toEqual([])
    c.sync([B])
    expect(c.docs.value.map((d) => d.id)).toEqual(['n'])
    c.sync([A, B])
    expect(c.of('c-a')).not.toBe(a)
    expect(c.of('c-a').view.value).toEqual({ cell: 'c-a' })
  })

  it('Current workspace 보기는 Canvas 가 붙은 cell 의 workspace 문서만 보이고, 그 cell 이 다른 workspace 로 옮겨지면 따라간다', () => {
    const c = createCanvas()
    c.sync([A, B, C])
    c.put(owned('a', 'c-a'))
    c.put(owned('b', 'c-b'))
    c.put(owned('c', 'c-c'))
    c.put(owned('n'))
    const a = c.of('c-a')
    a.choose('workspace')
    expect(a.viewWorkspace.value).toBe('w-ws')
    expect(a.viewCell.value).toBeNull()
    expect(shownIds(a)).toEqual(['b', 'a'])
    const movedA = { ...A, group: 'w-other', name: { ...A.name, workspace: 'other' } }
    c.sync([movedA, B, C])
    expect(a.viewWorkspace.value).toBe('w-other')
    expect(a.workspaceName.value).toBe('other')
    expect(shownIds(a)).toEqual(['c', 'a'])
  })

  it('Current workspace 보기는 그 workspace 의 닫힌 cell 에 남은 문서도 보인다', () => {
    const c = createCanvas()
    c.sync([A, B])
    c.put(owned('b', 'c-b'))
    c.sync([A])
    const a = c.of('c-a')
    a.choose('workspace')
    expect(shownIds(a)).toEqual(['b'])
  })

  it('모르는 cell 의 Canvas 는 Current workspace 보기에 아무 문서도 없다', () => {
    const c = createCanvas()
    c.sync([A])
    c.put(owned('a', 'c-a'))
    c.put(owned('n'))
    const x = c.of('c-x')
    x.choose('workspace')
    expect(x.viewWorkspace.value).toBeUndefined()
    expect(x.workspaceName.value).toBeUndefined()
    expect(shownIds(x)).toEqual([])
  })

  it('고른 workspace 의 보기는 그 workspace 의 문서만 보인다', () => {
    const c = createCanvas()
    c.sync([A, B, C])
    c.put(owned('a', 'c-a'))
    c.put(owned('c', 'c-c'))
    const a = c.of('c-a')
    a.choose({ workspace: 'w-other' })
    expect(a.viewWorkspace.value).toBe('w-other')
    expect(shownIds(a)).toEqual(['c'])
  })

  it('고른 workspace 의 cell 이 모두 닫혀 문서가 없어도 빈 묶음과 이름이 남고, 다른 보기로 바꾸면 빠진다', () => {
    const c = createCanvas()
    c.sync([A, B, C])
    const a = c.of('c-a')
    a.choose({ workspace: 'w-other' })
    c.sync([A, B])
    expect(a.choices.value.map((g) => [g.id, g.cells.length])).toEqual([
      ['w-ws', 1],
      ['w-other', 0]
    ])
    expect(a.workspaceName.value).toBe('other')
    a.choose('workspace')
    expect(a.choices.value.map((g) => g.id)).toEqual(['w-ws'])
  })

  it('workspace 를 고정해도 문서 없는 닫힌 cell 은 고정 전에 닫혔든 고정 중에 닫혔든 고를 cell 에 넣지 않는다', () => {
    const c = createCanvas()
    const D = named('c-d', 'ws', 'docs')
    const E = named('c-e', 'ws', 'e2e')
    c.sync([A, B, D, E])
    c.sync([A, D, E])
    const a = c.of('c-a')
    a.choose({ workspace: 'w-ws' })
    c.put(owned('d', 'c-d'))
    c.sync([A])
    expect(flat(a)).toEqual([{ ...D, closed: true }])
  })

  it('고정한 workspace 의 마지막 cell 이 다른 workspace 로 옮겨지면 빈 묶음과 이름이 남고, 다른 보기로 바꾸면 빠진다', () => {
    const c = createCanvas()
    c.sync([A, C])
    c.put(owned('c', 'c-c'))
    const a = c.of('c-a')
    a.choose({ workspace: 'w-other' })
    c.sync([A, { ...C, group: 'w-ws', name: { ...C.name, workspace: 'ws' } }])
    expect(a.choices.value.map((g) => [g.id, g.cells.length])).toEqual([
      ['w-ws', 1],
      ['w-other', 0]
    ])
    expect(a.workspaceName.value).toBe('other')
    expect(shownIds(a)).toEqual([])
    a.choose('all')
    expect(a.choices.value.map((g) => g.id)).toEqual(['w-ws'])
  })

  it('workspace 이름은 workspace 보기에서 그 workspace 의 것이고, 다른 보기에서는 없다', () => {
    const c = createCanvas()
    c.sync([A, C])
    const p = c.of('c-c')
    p.choose('workspace')
    expect(p.workspaceName.value).toBe('other')
    p.choose({ workspace: 'w-ws' })
    expect(p.workspaceName.value).toBe('ws')
    p.choose({ cell: 'c-a' })
    expect(p.workspaceName.value).toBeUndefined()
    p.choose('all')
    expect(p.workspaceName.value).toBeUndefined()
  })

  it('workspace 이름이 바뀌면 그 workspace 를 따라가는 보기와 고정한 보기 모두 새 이름을 보인다', () => {
    const c = createCanvas()
    c.sync([A, C])
    const following = c.of('c-c')
    following.choose('workspace')
    const fixed = c.of('c-a')
    fixed.choose({ workspace: 'w-other' })
    expect([following.workspaceName.value, fixed.workspaceName.value]).toEqual(['other', 'other'])
    c.sync([A, { ...C, name: { ...C.name, workspace: 'renamed' } }])
    expect([following.workspaceName.value, fixed.workspaceName.value]).toEqual([
      'renamed',
      'renamed'
    ])
  })

  it('workspace 보기에서는 그 workspace 의 문서만 그 Canvas 를 열고, 붙잡은 동안의 개수와 모두 접기도 그 문서에만 미친다', () => {
    const c = createCanvas()
    c.sync([A, B, C])
    const a = c.of('c-a')
    a.choose('workspace')
    c.put(owned('c', 'c-c'))
    c.put(owned('n'))
    expect(a.open.value).toBe(false)
    c.put(owned('b', 'c-b'))
    expect(a.open.value).toBe(true)
    a.collapseAll()
    expect([...c.expanded].toSorted()).toEqual([k('c', 'c-c'), k('n')].toSorted())
    a.hold(true)
    c.put(owned('a', 'c-a'))
    c.put(owned('c2', 'c-c'))
    c.put(owned('n2'))
    expect(a.held.value).toBe(1)
  })

  it('보이는 문서의 key 는 따라가는 보기와 그 대상에 고정한 보기가 같고, 따라가는 대상이 바뀌면 따라 바뀐다', () => {
    const c = createCanvas()
    c.sync([A, B, C])
    const a = c.of('c-a')
    expect(a.shownKey.value).toBe('cell:c-a')
    a.choose({ cell: 'c-a' })
    expect(a.shownKey.value).toBe('cell:c-a')
    a.choose('workspace')
    expect(a.shownKey.value).toBe('workspace:w-ws')
    c.sync([{ ...A, group: 'w-other' }, B, C])
    expect(a.shownKey.value).toBe('workspace:w-other')
    a.choose({ workspace: 'w-ws' })
    expect(a.shownKey.value).toBe('workspace:w-ws')
    a.choose('all')
    expect(a.shownKey.value).toBe('all')
  })

  it('모두 펼치기·모두 접기는 그 Canvas 보기의 문서에만 미친다', () => {
    const c = createCanvas()
    c.sync([A, B])
    c.put(owned('a', 'c-a'))
    c.put(owned('b', 'c-b'))
    const a = c.of('c-a')
    a.collapseAll()
    expect([...c.expanded]).toEqual([k('b', 'c-b')])
    c.expand(k('b', 'c-b'), false)
    a.expandAll()
    expect([...c.expanded]).toEqual([k('a', 'c-a')])
  })

  it('소속이 없거나 모르는 cell 은 이름이 없다', () => {
    const c = createCanvas()
    c.sync([A])
    expect(c.nameOf('c-a')).toEqual(A.name)
    expect(c.nameOf(undefined)).toBeUndefined()
    expect(c.nameOf('c-x')).toBeUndefined()
  })

  it('같은 id 라도 보낸 cell 이 다르면 따로 두고, 같은 cell 이면 고친다', () => {
    const c = createCanvas()
    c.sync([A, B])
    const a = c.of('c-a')
    c.put(owned('f', 'c-a', 'A'))
    c.put(owned('f', 'c-b', 'B'))
    c.put(owned('f', undefined, 'N'))
    a.choose('all')
    expect(shownTexts(a)).toEqual([
      [undefined, 'N'],
      ['c-b', 'B'],
      ['c-a', 'A']
    ])
    c.put(owned('f', 'c-a', 'A2'))
    c.put(owned('f', undefined, 'N2'))
    expect(shownTexts(a)).toEqual([
      [undefined, 'N2'],
      ['c-b', 'B'],
      ['c-a', 'A2']
    ])
    a.choose({ cell: 'c-a' })
    expect(shownTexts(a)).toEqual([['c-a', 'A2']])
  })

  it('펼침 상태와 지우기는 (cell, id) 의 그 문서에만 미친다', () => {
    const c = createCanvas()
    c.sync([A, B])
    c.put(owned('f', 'c-a'))
    c.put(owned('f', 'c-b'))
    c.expand(k('f', 'c-a'), false)
    expect([...c.expanded]).toEqual([k('f', 'c-b')])
    c.remove(k('f', 'c-b'))
    expect(c.docs.value.map((d) => d.cell)).toEqual(['c-a'])
    c.put(owned('f', 'c-b'))
    expect([...c.expanded].toSorted()).toEqual([k('f', 'c-b')])
  })

  it('붙잡은 Canvas 의 보기에 들지 않는 문서는 쌓지 않고 넣는다', () => {
    const c = createCanvas()
    c.sync([A, B])
    const a = c.of('c-a')
    c.put(owned('a', 'c-a'))
    a.hold(true)
    c.put(owned('a2', 'c-a'))
    c.put(owned('b', 'c-b'))
    c.put(owned('n'))
    expect(a.held.value).toBe(1)
    expect(c.docs.value.map((d) => d.id)).toEqual(['n', 'b', 'a'])
    expect(c.of('c-b').held.value).toBe(0)
  })

  it('쌓인 문서와 같은 문서는 붙잡은 Canvas 의 보기에 들지 않게 되어도 쌓아, 놓을 때 뒤에 온 것이 남는다', () => {
    const c = createCanvas()
    c.sync([A, B])
    const a = c.of('c-a')
    a.choose('all')
    c.put(owned('n'))
    a.hold(true)
    c.put(owned('b', 'c-b', 'B1'))
    a.choose({ cell: 'c-a' })
    c.put(owned('b', 'c-b', 'B2'))
    expect(c.docs.value.map((d) => d.id)).toEqual(['n'])
    a.hold(false)
    expect(c.docs.value.map((d) => d.title)).toEqual(['B2', 'n'])
  })

  it('붙잡는 Canvas 는 하나라, 다른 Canvas 를 붙잡으면 앞 것이 쌓은 문서를 넣는다', () => {
    const c = createCanvas()
    c.sync([A, B])
    const [a, b] = [c.of('c-a'), c.of('c-b')]
    a.toggle()
    b.toggle()
    a.hold(true)
    c.put(owned('a', 'c-a'))
    expect(a.held.value).toBe(1)
    b.hold(true)
    expect(a.held.value).toBe(0)
    expect(c.docs.value.map((d) => d.id)).toEqual(['a'])
    a.hold(false)
    c.put(owned('b', 'c-b'))
    expect(b.held.value).toBe(1)
  })
})

describe('창 Canvas', () => {
  it('처음 보기는 Current cell 이라 선택된 cell 을 따라가고, 선택된 cell 이 없으면 아무 문서도 없다', () => {
    const c = createCanvas()
    c.sync([A, B])
    c.put(owned('a', 'c-a'))
    c.put(owned('b', 'c-b'))
    c.put(owned('n'))
    const w = c.window
    expect(w.view.value).toBe('current')
    expect(w.viewCell.value).toBeUndefined()
    expect(shownIds(w)).toEqual([])
    c.sync([A, B], 'c-a')
    expect([w.viewCell.value, w.self.value]).toEqual(['c-a', false])
    expect(shownIds(w)).toEqual(['a'])
    c.sync([A, B], 'c-b')
    expect(shownIds(w)).toEqual(['b'])
  })

  it('columns 에서는 문서가 와도 창 Canvas 를 열지 않고 cell Canvas 만 열며, 손으로 연 창 Canvas 는 보기에 드는 문서를 보인다', () => {
    const c = createCanvas()
    c.sync([A, B], 'c-a')
    const w = c.window
    w.choose('all')
    c.put(owned('a', 'c-a'))
    expect([w.open.value, c.of('c-a').open.value]).toEqual([false, true])
    w.toggle()
    c.put(owned('n'))
    expect(w.open.value).toBe(true)
    expect(shownIds(w)).toEqual(['n', 'a'])
    w.close()
    expect(w.open.value).toBe(false)
  })

  it('single 에서는 보기에 드는 문서가 오면 창 Canvas 를 열고, cell Canvas 도 열어 둔다', () => {
    const c = createCanvas()
    c.setMode('single')
    c.sync([A, B], 'c-a')
    const w = c.window
    c.put(owned('b', 'c-b'))
    c.put(owned('n'))
    expect([w.open.value, c.of('c-b').open.value]).toEqual([false, true])
    c.put(owned('a', 'c-a'))
    expect([w.open.value, c.of('c-a').open.value]).toEqual([true, true])
    expect(shownIds(w)).toEqual(['a'])
  })

  it('single 에서 창 Canvas 의 보기가 All documents 면 cell 없는 문서로도 열리고, Current workspace 면 다른 workspace 의 문서로는 열리지 않는다', () => {
    const all = createCanvas()
    all.setMode('single')
    all.sync([A, B], 'c-a')
    all.window.choose('all')
    all.put(owned('n'))
    expect(all.window.open.value).toBe(true)

    const ws = createCanvas()
    ws.setMode('single')
    ws.sync([A, B, C], 'c-a')
    ws.window.choose('workspace')
    ws.put(owned('x', 'c-c'))
    ws.put(owned('n'))
    expect(ws.window.open.value).toBe(false)
    ws.put(owned('b', 'c-b'))
    expect(ws.window.open.value).toBe(true)
  })

  it('보기를 바꿔도 창 Canvas 와 cell Canvas 의 열림은 그대로다', () => {
    const c = createCanvas()
    c.setMode('single')
    c.sync([A, B], 'c-a')
    c.window.toggle()
    c.setMode('columns')
    expect([c.window.open.value, c.of('c-a').open.value]).toEqual([true, false])
    c.of('c-a').toggle()
    c.window.close()
    c.setMode('single')
    expect([c.window.open.value, c.of('c-a').open.value]).toEqual([false, true])
  })

  it('지금 보이는 Canvas 는 single 에서 창 Canvas, columns 에서 선택된 cell 의 Canvas 다', () => {
    const c = createCanvas()
    c.sync([A, B], 'c-b')
    expect(c.active.value).toBe(c.of('c-b'))
    c.setMode('single')
    expect(c.active.value).toBe(c.window)
    c.setMode('columns')
    c.sync([A, B])
    expect(c.active.value).toBeUndefined()
  })

  it('보기는 cell Canvas 와 따로이고, 고를 cell 목록에 열린 cell 을 모두 넣는다', () => {
    const c = createCanvas()
    c.sync([A, B], 'c-a')
    c.window.choose({ cell: 'c-b' })
    expect(c.of('c-a').view.value).toEqual({ cell: 'c-a' })
    expect(c.of('c-b').view.value).toEqual({ cell: 'c-b' })
    expect(flat(c.window).map((x) => x.id)).toEqual(['c-a', 'c-b'])
    c.put(owned('b', 'c-b'))
    c.sync([A, B], 'c-a')
    expect(shownIds(c.window)).toEqual(['b'])
  })

  it('Current workspace 보기는 선택된 cell 의 workspace 를 따라가고, 선택된 cell 이 없으면 아무 문서도 없다', () => {
    const c = createCanvas()
    c.sync([A, B, C], 'c-a')
    c.put(owned('a', 'c-a'))
    c.put(owned('b', 'c-b'))
    c.put(owned('x', 'c-c'))
    const w = c.window
    w.choose('workspace')
    expect(shownIds(w)).toEqual(['b', 'a'])
    c.sync([A, B, C], 'c-c')
    expect(shownIds(w)).toEqual(['x'])
    c.sync([A, B, C])
    expect(w.viewWorkspace.value).toBeUndefined()
    expect(shownIds(w)).toEqual([])
  })

  it('붙잡은 동안 보기에 드는 문서는 쌓고, 놓거나 닫으면 넣으며, cell Canvas 를 붙잡으면 앞 것을 놓는다', () => {
    const c = createCanvas()
    c.sync([A, B], 'c-a')
    const w = c.window
    w.toggle()
    w.hold(true)
    c.put(owned('a', 'c-a'))
    c.put(owned('b', 'c-b'))
    expect(w.held.value).toBe(1)
    expect(c.docs.value.map((d) => d.id)).toEqual(['b'])
    w.hold(false)
    expect(c.docs.value.map((d) => d.id)).toEqual(['a', 'b'])
    w.hold(true)
    c.put(owned('a2', 'c-a'))
    w.close()
    expect(c.docs.value.map((d) => d.id)).toEqual(['a2', 'a', 'b'])
    w.toggle()
    w.hold(true)
    c.put(owned('a3', 'c-a'))
    c.of('c-b').hold(true)
    expect([w.held.value, c.of('c-b').held.value]).toEqual([0, 0])
    expect(c.docs.value[0].id).toBe('a3')
  })

  it('닫힌 창 Canvas 는 붙잡지 않는다', () => {
    const c = createCanvas()
    c.sync([A], 'c-a')
    c.window.hold(true)
    c.put(owned('a', 'c-a'))
    expect(c.window.held.value).toBe(0)
    expect(c.docs.value.map((d) => d.id)).toEqual(['a'])
  })
})

describe('viewKey', () => {
  it('따라가는 보기, 고정한 cell, 고정한 workspace 를 서로 다른 key 로 가른다', () => {
    expect((['workspace', 'all', { cell: 'x' }, { workspace: 'x' }] as const).map(viewKey)).toEqual(
      ['workspace', 'all', 'cell:x', 'workspace:x']
    )
  })
})

describe('openCells', () => {
  it('workspace 순서, 그 안의 cell 순서로 workspace 와 이름을 붙이고, cell 이름은 창 제목처럼 포커스된 pane 으로 정한다', () => {
    const home = '/Users/me'
    const pane = (key: number, cwd: string, git?: { repo: string; branch: string }) => ({
      key,
      cwd,
      ...(git && { git: { ...git, common: `${cwd}/.git` } })
    })
    const cells = openCells(
      [
        {
          id: 'w-1',
          cells: [
            {
              id: 'c-1',
              focused: 2,
              panes: [pane(1, home), pane(2, '/r/app', { repo: 'app', branch: 'main' })]
            },
            { id: 'c-2', focused: 3, panes: [pane(3, '/tmp/x')] }
          ]
        },
        {
          id: 'w-2',
          name: 'Named',
          cells: [{ id: 'c-3', focused: 4, panes: [pane(4, '/r/core')] }]
        }
      ],
      home
    )
    expect(cells).toEqual([
      { id: 'c-1', group: 'w-1', name: { workspace: '~', cell: { name: 'app', branch: 'main' } } },
      { id: 'c-2', group: 'w-1', name: { workspace: '~', cell: { name: 'x' } } },
      { id: 'c-3', group: 'w-2', name: { workspace: 'Named', cell: { name: 'core' } } }
    ])
  })
})

describe('groupChoices', () => {
  const choice = (id: string, group: string, closed: boolean, workspace = group): CellChoice => ({
    id,
    group,
    name: { workspace, cell: { name: id } },
    closed
  })

  it('받은 순서로 workspace 를 묶고, 닫힌 cell 은 그 workspace 의 열린 cell 뒤에 둔다', () => {
    const groups = groupChoices([
      choice('a1', 'a', false),
      choice('b1', 'b', false),
      choice('a2', 'a', false),
      choice('a3', 'a', true, 'old name'),
      choice('b2', 'b', true)
    ])
    expect(groups.map((g) => [g.workspace, g.cells.map((c) => c.id)])).toEqual([
      ['a', ['a1', 'a2', 'a3']],
      ['b', ['b1', 'b2']]
    ])
  })

  it('없어진 workspace 의 닫힌 cell 은 남긴 이름으로 묶음을 만들어 뒤에 둔다', () => {
    const groups = groupChoices([
      choice('x1', 'x', true, 'gone'),
      choice('a1', 'a', false),
      choice('x2', 'x', true, 'gone')
    ])
    expect(groups.map((g) => [g.id, g.workspace, g.cells.map((c) => c.id)])).toEqual([
      ['a', 'a', ['a1']],
      ['x', 'gone', ['x1', 'x2']]
    ])
  })
})

describe('clockTime', () => {
  it('받은 시각을 그 자리의 HH:MM 으로 보인다', () => {
    expect(clockTime(new Date(2026, 0, 2, 9, 5, 59).getTime())).toBe('09:05')
    expect(clockTime(new Date(2026, 0, 2, 23, 40).getTime())).toBe('23:40')
  })
})

describe('문서 제목', () => {
  it('준 제목이 먼저다', () => {
    expect(titleOf(md('a', '# 머리', '제목'))).toBe('제목')
  })

  it('제목이 없으면 첫 heading 이다', () => {
    expect(titleOf(md('a', '본문\n\n## 둘째\n\n# 셋째'))).toBe('둘째')
  })

  it('heading 안의 인라인 마크다운은 글자만 남긴다', () => {
    expect(titleOf(md('a', '# **굵게** `code` [링크](https://x) <em>e</em>'))).toBe(
      '굵게 code 링크 e'
    )
  })

  it('heading 의 문자 참조는 본문처럼 풀고, 코드 안의 것은 글자 그대로 둔다', () => {
    expect(
      titleOf(md('a', '# Tom &amp; *J &lt;3&gt;* [&copy;](https://x) &#38; `&amp;` \\&amp;'))
    ).toBe('Tom & J <3> © & &amp; &amp;')
  })

  it('세미콜론 없는 참조는 본문처럼 풀지 않고, 세미콜론까지의 이름은 본문처럼 앞부분을 푼다', () => {
    expect(titleOf(md('a', '# &copy 2024 a &lt b &copyx; &notit;'))).toBe(
      '&copy 2024 a &lt b ©x; ¬it;'
    )
  })

  it('밑줄 heading 도 heading 이다', () => {
    expect(titleOf(md('a', '머리\n===\n'))).toBe('머리')
  })

  it('코드 블록 안의 # 줄은 heading 이 아니다', () => {
    expect(titleOf(md('a', '```sh\n# 주석\n```\n'))).toBe('Markdown')
  })

  it('heading 이 없으면 Markdown 이다', () => {
    expect(titleOf(md('a', '본문만'))).toBe('Markdown')
  })

  it('heading 이 없어도 파일에서 온 마크다운이면 파일 이름이다', () => {
    const flow = { ...md('/r/flow.mmd', '```mermaid\nflowchart LR\n```\n'), path: '/r/flow.mmd' }
    expect(titleOf(flow)).toBe('flow.mmd')
    expect(titleOf({ ...md('/r/a.md', '# 제목'), path: '/r/a.md' })).toBe('제목')
  })

  it('이미지는 파일 이름이다', () => {
    expect(titleOf(image('i', 'shot.png'))).toBe('shot.png')
  })

  it('이미지·코드 문서도 title 이 있으면 그것이다', async () => {
    expect(titleOf({ ...image('i', 'shot.png'), title: '화면' })).toBe('화면')
    const c = createCanvas()
    c.put({ id: '/r/a.ts', kind: 'code', name: 'a.ts', text: 'a', title: '코드' })
    await vi.waitFor(() => expect(docOf(c, '/r/a.ts')?.title).toBe('코드'))
  })

  it('lexing 하지 못한 문서도 버리지 않고 Markdown 이라는 제목으로 넣는다', () => {
    const lexer = vi.spyOn(Marked.prototype, 'lexer').mockImplementation(() => {
      throw new RangeError('Maximum call stack size exceeded')
    })
    try {
      const c = createCanvas()
      c.put(md('a', '# big\nline\n'))
      expect(c.docs.value.map((d) => d.title)).toEqual(['Markdown'])
      expect(bodyOf(c.docs.value[0])?.length).toBe(1)
    } finally {
      lexer.mockRestore()
    }
  })
})

describe('문서 본문', () => {
  it('넣을 때 한 번만 lexing 하고, 그 결과로 제목과 본문 묶음을 함께 만든다', () => {
    const lexer = vi.spyOn(Marked.prototype, 'lexer')
    try {
      const c = createCanvas()
      c.put(md('a', '# 머리\n\n본문'))
      expect(lexer).toHaveBeenCalledTimes(1)
      expect(c.docs.value[0].title).toBe('머리')
      expect(bodyOf(c.docs.value[0])?.length).toBe(1)
    } finally {
      lexer.mockRestore()
    }
  })

  it('같은 id 로 다시 오면 새 본문이고, 이미지에는 본문이 없다', () => {
    const c = createCanvas()
    c.put(md('a', 'old'))
    const old = bodyOf(c.docs.value[0])
    c.put(md('a', 'new'))
    expect(bodyOf(c.docs.value[0])).not.toBe(old)
    expect(bodyOf(c.docs.value[0])).toBe(bodyOf(c.docs.value[0]))
    c.put(image('i', 'shot.png'))
    expect(bodyOf(docOf(c, 'i')!)).toBeUndefined()
  })
})

describe('entries', () => {
  const ids = (c: Canvas) => c.entries().map((e) => `${e.cell ?? '-'}/${e.id}:${e.title}`)

  it('붙잡혀 아직 넣지 않은 문서를 넣을 때와 같은 자리·같은 key 한 번으로 든다', () => {
    const { c, p } = allPanel()
    c.put(md('a', '# A'))
    c.put({ ...md('a', '# Other'), cell: 'c-1' })
    p.hold(true)
    c.put(md('b', '# B'))
    c.put(md('a', '# A2'))
    c.put(md('a', '# A3'))
    expect(ids(c)).toEqual(['-/b:B', 'c-1/a:Other', '-/a:A3'])
    expect(c.docs.value.map((d) => d.title)).toEqual(['Other', 'A'])
    p.hold(false)
    expect(ids(c)).toEqual(['-/b:B', 'c-1/a:Other', '-/a:A3'])
  })

  it('강조를 기다리는 코드 문서도 들고, 붙잡힌 같은 문서보다 나중 것이 든다', async () => {
    vi.useFakeTimers()
    vi.spyOn(CodeBody.prototype, 'highlighted').mockReturnValue(new Promise(() => {}))
    try {
      const { c, p } = allPanel()
      c.put(md('m', '# M'))
      p.hold(true)
      c.put({ id: '/r/a.ts', kind: 'code', name: 'a.ts', text: 'a', title: 'old', path: '/r/a.ts' })
      await vi.advanceTimersByTimeAsync(CODE_WAIT_MS)
      c.put({ id: '/r/a.ts', kind: 'code', name: 'a.ts', text: 'b', line: 3, path: '/r/a.ts' })
      expect(c.docs.value.map((d) => d.id)).toEqual(['m'])
      const entries = c.entries()
      expect(entries.map((e) => [e.id, e.title])).toEqual([
        ['/r/a.ts', 'a.ts'],
        ['m', 'M']
      ])
      expect(entries[0]).toMatchObject({ kind: 'code', path: '/r/a.ts', line: 3 })
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('지운 문서는 들지 않는다', () => {
    const c = createCanvas()
    c.put(md('a', '# A'))
    c.remove(docKey('a'))
    expect(c.entries()).toEqual([])
  })
})

describe('discard', () => {
  it('그 cell 의 문서만 지우고 지운 것이 있었는지 돌려주며, 이미지는 URL 을 놓는다', () => {
    const c = createCanvas()
    c.put({ ...image('i', 'a.png'), cell: 'c-1' })
    c.put({ ...image('i', 'b.png'), cell: 'c-2' })
    c.put(md('i', 'loose'))
    const url = (c.docs.value.find((d) => d.key === k('i', 'c-1')) as { url: string }).url
    expect(c.discard(k('i', 'c-1'))).toBe(true)
    expect(c.docs.value.map((d) => d.key)).toEqual([k('i'), k('i', 'c-2')])
    expect(resolveObjectURL(url)).toBeUndefined()
    expect(c.discard(k('i', 'c-1'))).toBe(false)
    expect(c.discard(k('i'))).toBe(true)
    expect(c.docs.value.map((d) => d.key)).toEqual([k('i', 'c-2')])
  })

  it('붙잡혀 쌓인 이미지를 지우면 그 URL 도 놓는다', () => {
    const { c, p } = allPanel()
    c.put(md('a', 'A'))
    p.hold(true)
    c.put(image('i', 'a.png'))
    expect(p.held.value).toBe(1)
    const url = (c.entries().find((d) => d.id === 'i') as { url: string }).url
    expect(resolveObjectURL(url)).toBeDefined()
    expect(c.discard(k('i'))).toBe(true)
    expect(resolveObjectURL(url)).toBeUndefined()
    p.hold(false)
    expect(c.docs.value.map((d) => d.id)).toEqual(['a'])
  })

  it('붙잡혀 쌓인 같은 문서도 지워, 놓아도 다시 들지 않는다', () => {
    const { c, p } = allPanel()
    c.put(md('a', 'A'))
    c.put(md('b', 'B'))
    p.hold(true)
    c.put(md('a', 'A2'))
    c.put(md('n', 'N'))
    expect(c.discard(k('a'))).toBe(true)
    expect(c.docs.value.map((d) => d.id)).toEqual(['b'])
    expect(c.entries().map((d) => d.id)).not.toContain('a')
    expect(c.discard(k('n'))).toBe(true)
    expect(p.held.value).toBe(0)
    p.hold(false)
    expect(c.docs.value.map((d) => d.id)).toEqual(['b'])
    expect(c.entries().map((d) => d.id)).toEqual(['b'])
  })

  it('강조를 기다리는 코드 문서도 지워, 기다리는 시간이 지나도 들지 않는다', async () => {
    vi.useFakeTimers()
    vi.spyOn(CodeBody.prototype, 'highlighted').mockReturnValue(new Promise(() => {}))
    try {
      const c = createCanvas()
      c.put({ id: '/r/a.ts', kind: 'code', name: 'a.ts', text: 'a', path: '/r/a.ts' })
      await vi.advanceTimersByTimeAsync(CODE_WAIT_MS)
      expect(c.docs.value.map((d) => d.id)).toEqual(['/r/a.ts'])
      c.put({ id: '/r/a.ts', kind: 'code', name: 'a.ts', text: 'b', path: '/r/a.ts' })
      expect(c.discard(k('/r/a.ts'))).toBe(true)
      await vi.advanceTimersByTimeAsync(CODE_WAIT_MS)
      expect(c.docs.value).toEqual([])
      expect(c.entries()).toEqual([])
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })
})

describe('knows', () => {
  it('열린 cell 과 닫혀서 이름을 기억하는 cell 을 안다', () => {
    const c = createCanvas()
    expect(c.knows('c-a')).toBe(false)
    c.sync([A, B])
    c.sync([A])
    expect([c.knows('c-a'), c.knows('c-b'), c.knows('c-c')]).toEqual([true, true, false])
  })
})
