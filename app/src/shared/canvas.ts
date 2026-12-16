/**
 * 세 문서가 함께 갖는 필드. `title` 은 Canvas 목록에 보이는 제목으로, 없으면 마크다운은 첫 제목(제목이 없으면 `path` 의
 * 파일 이름), 코드·이미지는 `name` 이 보인다. `path` 는 문서를 읽은 파일의 절대경로다. 파일에서 오지 않은 문서(`text` 로
 * 넣은 마크다운, 클립보드에서 붙인 이미지)에는 `path` 가 없다.
 */
type CanvasDocBase = { id: string; title?: string; path?: string }

export type CanvasMarkdown = CanvasDocBase & { kind: 'markdown'; text: string }

export type CanvasImage = CanvasDocBase & {
  kind: 'image'
  name: string
  mime: string
  bytes: Uint8Array
}

/** 읽기 전용 코드 뷰. `line` 이 있으면 그 줄(1부터)로 스크롤해 강조한다. `name` 은 파일 이름으로, 강조할 언어를 고를 때도 쓴다. */
export type CanvasCode = CanvasDocBase & { kind: 'code'; name: string; text: string; line?: number }

export type CanvasDoc = CanvasMarkdown | CanvasImage | CanvasCode

/** 문서를 보낸 pty 와, main 이 문서를 창에 넘길 때 그 pty 가 있던 cell 의 id 다. main 이 cell 을 찾지 못하면 `cell` 이 없다. */
export type CanvasOwner = { pty?: string; cell?: string }

export type CanvasItem = CanvasDoc & CanvasOwner

const MERMAID_EXTS = ['.mmd', '.mermaid']

export function isMermaidPath(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  // `path.extname` 처럼, 이름이 `.mmd` 뿐인 파일은 확장자 없는 숨김 파일로 본다.
  return MERMAID_EXTS.some((ext) => name.length > ext.length && name.endsWith(ext))
}

/**
 * mermaid 파일의 원문을 그 원문 하나만 든 mermaid 코드 블록으로 감싼다. 펜스는 원문에서 가장 길게 이어진 backtick 보다
 * 한 개 길게(최소 3개) 써서, 원문 안에서 블록이 닫히지 않게 한다.
 */
export function mermaidDoc(source: string): string {
  const longest = (source.match(/`+/g) ?? []).reduce((n, run) => Math.max(n, run.length), 0)
  const fence = '`'.repeat(Math.max(3, longest + 1))
  const body = source.endsWith('\n') ? source : `${source}\n`
  return `${fence}mermaid\n${body}${fence}\n`
}

/**
 * `mermaidDoc` 이 감싼 문서에서 원문을 꺼낸다. 끝 줄바꿈이 없던 원문에는 `mermaidDoc` 이 붙인 줄바꿈이 남는다.
 * `mermaidDoc` 이 감싼 모양이 아니면 받은 그대로 돌려준다.
 */
export function mermaidSource(doc: string): string {
  const m = /^(`{3,})mermaid\n([\s\S]*)\1\n$/.exec(doc)
  return m ? m[2]! : doc
}

export const IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml'
}

/**
 * `canvas.put` 이 그리지 못한 그림 블록 하나. `index` 는 문서의 mermaid·svg 블록 가운데 몇 번째인지(1부터), `line` 은 그
 * 블록의 여는 펜스가 있는 문서의 줄(1부터)이다. mermaid 파일 문서는 파일 전체가 블록이라 `line` 이 없다. `error` 는 줄이지
 * 않은 오류 원문이다.
 */
export type BlockError = { index: number; kind: 'mermaid' | 'svg'; line?: number; error: string }

// 검사가 던지면 renderer 는 `unchecked` 로 답한다. main 이 마감까지 기다리지 않게 하기 위해서다.
export type CanvasPutReply = { blocks: BlockError[] } | { unchecked: true }

/** cell 이 없는 문서(main 이 넣을 때 pty 의 cell 을 찾지 못한 문서)를 list·get 의 인자와 출력에서 가리키는 값. */
export const NO_CELL = '-'

/** `cell` 이 null 이면 cell 이 없는 문서다. */
export type CanvasListQuery = { all: true } | { cell: string | null }

/** `cell` 이 없으면 모든 cell 에서 `id` 를 찾는다. */
export type CanvasGetQuery = { id: string; cell?: string | null }

/** `at` 은 renderer 가 문서를 받은 시각(ISO 8601)이다. */
export type CanvasRow = {
  cell: string | null
  id: string
  title: string
  kind: CanvasDoc['kind']
  path?: string
  pty?: string
  at: string
}

/** 마크다운·코드는 `text` 를, 이미지는 `name` 을 든다. `line` 은 링크가 가리킨 코드 문서의 줄이다. */
export type CanvasDocText = CanvasRow & { text?: string; line?: number; name?: string }

export type CanvasReadError = { error: 'no_doc' | 'no_cell' | 'ambiguous'; message: string }

export type CanvasListReply = { docs: CanvasRow[] } | CanvasReadError

export type CanvasGetReply = { doc: CanvasDocText } | CanvasReadError

/** `cell` 이 null 이면 cell 이 없는 문서를 지운다. */
export type CanvasRemoveQuery = { id: string; cell: string | null }

export type CanvasRemoveReply = { removed: true } | CanvasReadError
