import { isObject } from '../shared/object'
import { InvalidParams, type Handlers } from './cli-server'

// 계약은 core/crates/maru 의 모듈 doc 에 있다. `maru mcp` 가 MCP 메시지를 하나씩 `mcp.message` 로 보낸다.

/** 앱이 아는 MCP 버전. 클라이언트가 이 밖의 버전을 보내면 첫 버전으로 답한다. */
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

export const CANVAS_PUT_TOOL = {
  name: 'canvas_put',
  description:
    'Show a document in the AI Maru Canvas panel next to this terminal. Pass markdown in `text`, or a file path in `file`: markdown (.md, .markdown), a Mermaid diagram (.mmd, .mermaid), an image, or any other UTF-8 text file up to 5 MiB as code, highlighted when its language is known. Reuse the same `id` to replace a document you put before; a file without `id` uses its absolute path as the id, so putting it again replaces it. The reply is the document id. Markdown can hold ```mermaid and ```svg blocks for diagrams, charts and slide-like layouts; read the maru:canvas-markdown skill before writing them.',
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

type Message = Record<string, unknown>
type Deps = {
  put: (params: Record<string, unknown>) => Promise<{ id: string }>
  version: string
}
type SenderDeps = Omit<Deps, 'put'> & {
  /** `pty` 는 `maru mcp` 를 띄운 pty 다. */
  put: (params: Record<string, unknown>, pty: string) => Promise<{ id: string }>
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

async function callTool(params: Message, put: Deps['put']): Promise<object> {
  if (params.name !== 'canvas_put') {
    throw new RpcError(-32602, `unknown tool: ${String(params.name)}`)
  }
  const args = isObject(params.arguments) ? params.arguments : {}
  const { text, file, path, id, title } = args
  // `maru mcp` 는 `file` 을 절대경로로 바꿔 `path` 로 보내므로, 여기까지 온 `file` 은 `text` 와 같이 왔거나 문자열이 아니다.
  if (file !== undefined || (text !== undefined && path !== undefined)) {
    return toolError('give exactly one of text or file')
  }
  if (text === undefined && path === undefined) return toolError('give text or file')
  if (typeof text === 'string' && !/\S/.test(text)) return toolError('text is empty')
  try {
    const doc = await put({ text, path, id, title })
    return { content: [{ type: 'text', text: doc.id }] }
  } catch (err) {
    if (err instanceof InvalidParams) return toolError(err.message.replace(/^params\./, ''))
    throw err
  }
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
      return { tools: [CANVAS_PUT_TOOL] }
    case 'tools/call':
      return callTool(params, deps.put)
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
      const message = await handle(params.message, { ...deps, put: (p) => deps.put(p, pty) })
      return message && { message }
    }
  }
}
