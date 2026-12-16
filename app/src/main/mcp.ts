import { NO_CELL, type CanvasDocText, type CanvasRow } from '../shared/canvas'
import { isObject } from '../shared/object'
import type { CanvasPutResult } from './canvas'
import { InvalidParams, type Handlers } from './cli-server'

// 계약은 core/crates/maru 의 모듈 doc 에 있다. `maru mcp` 가 MCP 메시지를 하나씩 `mcp.message` 로 보낸다.

/** 앱이 아는 MCP 버전. 클라이언트가 이 밖의 버전을 보내면 첫 버전으로 답한다. */
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

export const CANVAS_PUT_TOOL = {
  name: 'canvas_put',
  description:
    'Show a document in the AI Maru Canvas panel next to this terminal. Pass markdown in `text`, or a file path in `file`: markdown (.md, .markdown), a Mermaid diagram (.mmd, .mermaid), an image, or any other UTF-8 text file up to 5 MiB as code, highlighted when its language is known. Reuse the same `id` to replace a document you put before; a file without `id` uses its absolute path as the id, so putting it again replaces it. The reply is the document id; when ```mermaid or ```svg blocks in the markdown failed to draw, the reply also lists each one with its error, so fix those blocks and put the document again with the same id. Markdown can hold ```mermaid and ```svg blocks for diagrams, charts and slide-like layouts; read the maru:canvas-markdown skill before writing them.',
  inputSchema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'Markdown body. Give exactly one of text or file.' },
      file: {
        type: 'string',
        description:
          'Path of a file to show. The extension picks how it is shown, as when a path in the terminal is opened. A relative path is resolved against the directory this session started in, and later directory changes do not affect it, so prefer an absolute path.'
      },
      id: {
        type: 'string',
        description:
          'Document id. Reusing an id in the same cell replaces the existing document. Documents from other cells stay separate, even when they have the same id.'
      },
      title: {
        type: 'string',
        description:
          'Title shown in the Canvas list. Defaults to the first markdown heading, then the file name, then "Markdown".'
      }
    }
  }
}

const CELL_ARG = {
  type: 'string',
  description: `Cell id, e.g. c-1a2b3c4d, as listed by canvas_list. "${NO_CELL}" picks documents that belong to no cell.`
}

export const CANVAS_LIST_TOOL = {
  name: 'canvas_list',
  description:
    "List the documents in the AI Maru Canvas panel: cell, id, title, kind (markdown, code, image), file path, the pty that put it, and when it was put. By default lists the documents of this session's cell; give `cell` for another cell or `all` for every cell.",
  inputSchema: {
    type: 'object',
    properties: {
      cell: CELL_ARG,
      all: { type: 'boolean', description: 'List the documents of every cell.' }
    }
  }
}

export const CANVAS_GET_TOOL = {
  name: 'canvas_get',
  description:
    "Read a document in the AI Maru Canvas panel as it is shown: the markdown or code text it was put with, not the file read again. An image returns only its name and path. Ids are unique only within a cell, so give `cell` to read a document of another cell; by default it is this session's cell.",
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'Document id.' }, cell: CELL_ARG },
    required: ['id']
  }
}

export const CANVAS_REMOVE_TOOL = {
  name: 'canvas_remove',
  description:
    "Remove a document from the AI Maru Canvas panel. Removes only this session's cell's document with that id, the one canvas_put with the same id would replace. Images are removed the same way.",
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'Document id.' } },
    required: ['id']
  }
}

const TOOLS = [CANVAS_PUT_TOOL, CANVAS_LIST_TOOL, CANVAS_GET_TOOL, CANVAS_REMOVE_TOOL]

type Message = Record<string, unknown>
type Params = Record<string, unknown>
type Deps = {
  put: (params: Params) => Promise<CanvasPutResult>
  list: (params: Params) => Promise<{ docs: CanvasRow[] }>
  get: (params: Params) => Promise<CanvasDocText>
  remove: (params: Params) => Promise<null>
  version: string
}
/** 함수의 `pty` 는 `maru mcp` 를 띄운 pty 다. */
type SenderDeps = {
  [K in keyof Deps]: Deps[K] extends (p: Params) => infer R
    ? (p: Params, pty: string) => R
    : Deps[K]
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string
  ) {
    super(message)
  }
}

function toolError(text: string): object {
  return { content: [{ type: 'text', text }], isError: true }
}

/**
 * `maru canvas put` 의 stderr(`main.rs` 의 `block_report`)와 같은 글이어야 한다. 계약은
 * `docs/contracts/claude-integration.md` 에 있다.
 */
export function blockReport(result: CanvasPutResult): string[] {
  if (result.unchecked) return ['블록 검사가 끝나지 않았다']
  const blocks = result.blocks ?? []
  if (!blocks.length) return []
  return [
    `그리지 못한 블록 ${blocks.length}개:`,
    ...blocks.flatMap((b) => [
      `- ${b.index}번째 그림 블록(${b.kind}${b.line === undefined ? '' : `, 문서 ${b.line}번째 줄부터`}):`,
      ...b.error.split('\n').map((l) => `  ${l}`)
    ])
  ]
}

const LIST_HEADER = ['CELL', 'ID', 'TITLE', 'KIND', 'PATH', 'PTY', 'PUT']

// `maru canvas list` 와 같은 헤더와 탭 구분 줄이다. `main.rs` 의 `tsv_field` 와 같이 제어 문자를 공백으로 바꾼다. 탭·줄바꿈이
// 칸과 줄을 가르기 때문이다.
const field = (v: string | undefined): string =>
  (v ?? '').replace(/\r\n/g, '\n').replace(/\p{Cc}/gu, ' ')

export function listText(rows: readonly CanvasRow[]): string {
  if (!rows.length) return 'no docs'
  return [
    LIST_HEADER,
    ...rows.map((r) => [r.cell ?? NO_CELL, r.id, r.title, r.kind, r.path, r.pty, r.at])
  ]
    .map((row) => row.map(field).join('\t'))
    .join('\n')
}

export function docContent(doc: CanvasDocText): { type: 'text'; text: string }[] {
  const meta: [string, string | number | undefined][] = [
    ['id', doc.id],
    ['cell', doc.cell ?? NO_CELL],
    ['title', doc.title],
    ['kind', doc.kind],
    ['path', doc.path],
    ['name', doc.name],
    ['line', doc.line]
  ]
  const head = meta
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? field(v) : v}`)
    .join('\n')
  return [
    { type: 'text', text: head },
    ...(doc.text === undefined ? [] : [{ type: 'text' as const, text: doc.text }])
  ]
}

async function callTool(params: Message, deps: Deps): Promise<object> {
  const args = isObject(params.arguments) ? params.arguments : {}
  try {
    switch (params.name) {
      case 'canvas_put':
        return await callPut(args, deps.put)
      case 'canvas_list': {
        const { docs } = await deps.list({ cell: args.cell, all: args.all })
        return { content: [{ type: 'text', text: listText(docs) }] }
      }
      case 'canvas_get':
        return { content: docContent(await deps.get({ id: args.id, cell: args.cell })) }
      case 'canvas_remove':
        await deps.remove({ id: args.id })
        return { content: [{ type: 'text', text: `removed ${String(args.id)}` }] }
      default:
        throw new RpcError(-32602, `unknown tool: ${String(params.name)}`)
    }
  } catch (err) {
    if (err instanceof InvalidParams) return toolError(err.message.replace(/^params\./, ''))
    throw err
  }
}

async function callPut(args: Params, put: Deps['put']): Promise<object> {
  const { text, file, path, id, title } = args
  // `maru mcp` 는 `file` 을 절대경로로 바꿔 `path` 로 보내므로, 여기까지 온 `file` 은 `text` 와 같이 왔거나 문자열이 아니다.
  if (file !== undefined || (text !== undefined && path !== undefined)) {
    return toolError('give exactly one of text or file')
  }
  if (text === undefined && path === undefined) return toolError('give text or file')
  if (typeof text === 'string' && !/\S/.test(text)) return toolError('text is empty')
  const result = await put({ text, path, id, title })
  return { content: [{ type: 'text', text: [result.id, ...blockReport(result)].join('\n') }] }
}

async function result(method: string, params: Message, deps: Deps): Promise<unknown> {
  switch (method) {
    case 'initialize': {
      const asked = params.protocolVersion
      return {
        protocolVersion:
          typeof asked === 'string' && PROTOCOL_VERSIONS.includes(asked)
            ? asked
            : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'ai-maru', version: deps.version }
      }
    }
    case 'ping':
      return {}
    case 'tools/list':
      return { tools: TOOLS }
    case 'tools/call':
      return callTool(params, deps)
    default:
      throw new RpcError(-32601, `Method not found: ${method}`)
  }
}

/** 앱은 MCP 세션도 `initialize` 여부도 기억하지 않는다(`docs/contracts/claude-integration.md` 의 "앱은 MCP 세션의 상태를 두지 않는다"). 그래서 앱이 다시 떠도 claude 는 `initialize` 를 다시 보내지 않아도 된다. */
async function handle(msg: Message, deps: Deps): Promise<Message | null> {
  // 앱이 클라이언트에 거는 요청이 없으므로 응답이 올 일도 없다.
  if (typeof msg.method !== 'string') return null
  const notification = !('id' in msg)
  const id = msg.id
  const params = isObject(msg.params) ? msg.params : {}
  try {
    const value = await result(msg.method, params, deps)
    return notification ? null : { jsonrpc: '2.0', id, result: value }
  } catch (err) {
    if (notification) return null
    const code = err instanceof RpcError ? err.code : -32603
    const message = err instanceof Error ? err.message : String(err)
    return { jsonrpc: '2.0', id, error: { code, message } }
  }
}

export function mcpHandlers(deps: SenderDeps): Handlers {
  return {
    'mcp.message': async (params, pty) => {
      if (!isObject(params.message)) throw new InvalidParams('params.message must be an object')
      const message = await handle(params.message, {
        put: (p) => deps.put(p, pty),
        list: (p) => deps.list(p, pty),
        get: (p) => deps.get(p, pty),
        remove: (p) => deps.remove(p, pty),
        version: deps.version
      })
      return message && { message }
    }
  }
}
