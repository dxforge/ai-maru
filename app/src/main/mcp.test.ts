import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { describe, expect, it } from 'vitest'
import type { CanvasDocText, CanvasRow } from '../shared/canvas'
import { createCanvasRequests, type CanvasPutResult } from './canvas'
import { InvalidParams } from './cli-server'
import {
  blockReport,
  CANVAS_GET_TOOL,
  CANVAS_LIST_TOOL,
  CANVAS_PUT_TOOL,
  CANVAS_REMOVE_TOOL,
  docContent,
  listText,
  mcpHandlers
} from './mcp'
import { createWindowReady } from './window-ready'

type Params = Record<string, unknown>

function hub(
  put: (params: Params, pty: string) => Promise<CanvasPutResult> = async () => ({ id: 'doc' }),
  read: {
    list?: (params: Params, pty: string) => Promise<{ docs: CanvasRow[] }>
    get?: (params: Params, pty: string) => Promise<CanvasDocText>
    remove?: (params: Params, pty: string) => Promise<null>
  } = {}
) {
  const calls: Record<string, unknown>[] = []
  const ptys: string[] = []
  const record =
    <R>(f: (params: Params, pty: string) => Promise<R>) =>
    (params: Params, pty: string) => {
      calls.push(params)
      ptys.push(pty)
      return f(params, pty)
    }
  const handlers = mcpHandlers({
    put: record(put),
    list: record(read.list ?? (async () => ({ docs: [] }))),
    get: record(
      read.get ??
        (async () => {
          throw new InvalidParams('no document')
        })
    ),
    remove: record(read.remove ?? (async () => null)),
    version: '1.2.3'
  })
  const send = (message: unknown) => handlers['mcp.message']({ message }, 'p-1') as Promise<unknown>
  return { send, calls, ptys }
}

const TOOLS = [CANVAS_PUT_TOOL, CANVAS_LIST_TOOL, CANVAS_GET_TOOL, CANVAS_REMOVE_TOOL]

const call = (args: unknown, name = 'canvas_put') => ({
  jsonrpc: '2.0',
  id: 7,
  method: 'tools/call',
  params: { name, arguments: args }
})

const toolError = (text: string) => ({
  message: { jsonrpc: '2.0', id: 7, result: { content: [{ type: 'text', text }], isError: true } }
})

describe('mcp.message', () => {
  it.each([[undefined], ['x'], [[{ jsonrpc: '2.0', id: 1, method: 'ping' }]], [null]])(
    'message %j 는 객체가 아니라 InvalidParams 다',
    async (message) => {
      await expect(hub().send(message)).rejects.toBeInstanceOf(InvalidParams)
    }
  )

  it('initialize 는 아는 버전이면 그대로 답하고 tools 를 알린다', async () => {
    const res = await hub().send({
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c' } }
    })
    expect(res).toEqual({
      message: {
        jsonrpc: '2.0',
        id: 0,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'ai-maru', version: '1.2.3' }
        }
      }
    })
  })

  it.each([['1999-01-01'], [undefined]])(
    'initialize 의 protocolVersion %j 은 모르는 버전이라 2025-11-25 로 답한다',
    async (protocolVersion) => {
      const res = await hub().send({
        jsonrpc: '2.0',
        id: 'a',
        method: 'initialize',
        params: { protocolVersion }
      })
      expect(res).toMatchObject({ message: { id: 'a', result: { protocolVersion: '2025-11-25' } } })
    }
  )

  it.each([['notifications/initialized'], ['notifications/cancelled'], ['tools/call']])(
    '알림 %s 에는 답하지 않는다',
    async (method) => {
      const { send, calls } = hub()
      expect(await send({ jsonrpc: '2.0', method, params: {} })).toBeNull()
      expect(calls).toEqual([])
    }
  )

  it('응답 메시지(method 없음)는 버린다', async () => {
    expect(await hub().send({ jsonrpc: '2.0', id: 1, result: {} })).toBeNull()
  })

  it('ping 은 빈 객체로 답한다', async () => {
    expect(await hub().send({ jsonrpc: '2.0', id: 3, method: 'ping' })).toEqual({
      message: { jsonrpc: '2.0', id: 3, result: {} }
    })
  })

  it('tools/list 는 canvas_put·canvas_list·canvas_get·canvas_remove 를 돌려준다', async () => {
    const res = await hub().send({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} })
    expect(res).toEqual({ message: { jsonrpc: '2.0', id: 4, result: { tools: TOOLS } } })
    expect(TOOLS.map((t) => t.name)).toEqual([
      'canvas_put',
      'canvas_list',
      'canvas_get',
      'canvas_remove'
    ])
  })

  it('canvas_put 설명이 가리키는 skill 이 앱 plugin 에 있다', () => {
    const name = /the maru:([\w-]+) skill/.exec(CANVAS_PUT_TOOL.description)![1]
    const skill = readFileSync(
      join(__dirname, '../../resources/claude-plugin/skills', name, 'SKILL.md'),
      'utf8'
    )
    expect(skill).toMatch(new RegExp(`^---\\nname: ${name}\\n`))
  })

  it('initialize 를 받지 않은 앱도 tools/list·tools/call 에 답한다', async () => {
    // 앱이 다시 뜨면 `maru mcp` 는 initialize 없이 새 앱에 다음 메시지를 보낸다.
    const { send, calls } = hub(async () => ({ id: 'd-1' }))
    await expect(
      send({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} })
    ).resolves.toMatchObject({ message: { result: { tools: TOOLS } } })
    await expect(send(call({ text: 'x' }))).resolves.toMatchObject({
      message: { id: 7, result: { content: [{ type: 'text', text: 'd-1' }] } }
    })
    expect(calls).toEqual([{ text: 'x' }])
  })

  it.each([['server/discover'], ['resources/list']])(
    '모르는 method %s 는 -32601 이다',
    async (method) => {
      const res = await hub().send({ jsonrpc: '2.0', id: 5, method })
      expect(res).toMatchObject({ message: { id: 5, error: { code: -32601 } } })
    }
  )
})

describe('tools/call canvas_put', () => {
  it('text·id·title 과 maru mcp 의 pty 를 canvas.put 처리로 넘기고 문서 id 를 text 로 돌려준다', async () => {
    const { send, calls, ptys } = hub(async () => ({ id: 'd-1' }))
    const res = await send(call({ text: '# hi', id: 'd-1', title: 'T' }))
    expect(calls).toEqual([{ text: '# hi', id: 'd-1', title: 'T' }])
    expect(ptys).toEqual(['p-1'])
    expect(res).toEqual({
      message: { jsonrpc: '2.0', id: 7, result: { content: [{ type: 'text', text: 'd-1' }] } }
    })
  })

  it('maru mcp 가 file 을 바꾼 path 를 canvas.put 처리로 넘긴다', async () => {
    const { send, calls } = hub(async () => ({ id: '/r/a.ts' }))
    const res = await send(call({ path: '/r/a.ts', title: 'T' }))
    expect(calls).toEqual([{ path: '/r/a.ts', title: 'T' }])
    expect(res).toMatchObject({ message: { result: { content: [{ text: '/r/a.ts' }] } } })
  })

  it.each([
    [{ text: 'x', file: 'a.md' }, 'give exactly one of text or file'],
    [{ text: 'x', path: '/a.md' }, 'give exactly one of text or file'],
    [{ file: 3 }, 'give exactly one of text or file'],
    [{}, 'give text or file'],
    [undefined, 'give text or file'],
    [{ text: '' }, 'text is empty'],
    [{ text: ' \n' }, 'text is empty']
  ])('arguments %j 는 canvas.put 처리를 부르지 않고 isError 결과다', async (args, reason) => {
    const { send, calls } = hub()
    expect(await send(call(args))).toEqual(toolError(reason))
    expect(calls).toEqual([])
  })

  it.each([
    [{ text: 1 }, 'text must be a string'],
    [{ text: 'x', id: '' }, 'id must be a non-empty string'],
    [{ text: 'x', title: 2 }, 'title must be a string'],
    [{ path: 'rel.ts' }, 'path must be an absolute path'],
    [{ path: '/no/such/file.ts' }, 'cannot read /no/such/file.ts']
  ])(
    'canvas.put 처리가 arguments %j 를 거절하면 그 이유를 params. 없이 isError 결과로 돌려준다',
    async (args, reason) => {
      const sent: unknown[] = []
      const win = {
        isDestroyed: () => false,
        webContents: { send: (...a: unknown[]) => sent.push(a) }
      }
      const { send } = hub(
        createCanvasRequests(
          () => win as unknown as BrowserWindow,
          createWindowReady(),
          () => undefined
        ).put
      )
      expect(await send(call(args))).toEqual(toolError(reason))
      expect(sent).toEqual([])
    }
  )

  it('canvas.put 처리가 그 밖의 이유로 실패하면 -32603 이다', async () => {
    const { send } = hub(async () => {
      throw new Error('no window to show the document in')
    })
    expect(await send(call({ text: 'x' }))).toEqual({
      message: {
        jsonrpc: '2.0',
        id: 7,
        error: { code: -32603, message: 'no window to show the document in' }
      }
    })
  })

  it('모르는 도구 이름은 -32602 이다', async () => {
    const { send, calls } = hub()
    const res = await send(call({ text: 'x' }, 'canvas_delete'))
    expect(res).toMatchObject({ message: { id: 7, error: { code: -32602 } } })
    expect(calls).toEqual([])
  })
})

describe('tools/call canvas_remove', () => {
  it('id 와 pty 를 canvas.remove 처리로 넘기고 지운 id 를 돌려준다', async () => {
    const { send, calls, ptys } = hub()
    const res = await send(call({ id: 'd', cell: 'c-1' }, 'canvas_remove'))
    expect(calls).toEqual([{ id: 'd' }])
    expect(ptys).toEqual(['p-1'])
    expect(res).toEqual({
      message: { jsonrpc: '2.0', id: 7, result: { content: [{ type: 'text', text: 'removed d' }] } }
    })
  })

  it('canvas.remove 처리가 찾지 못했다고 거절하면 그 이유로 isError 결과다', async () => {
    const { send } = hub(undefined, {
      remove: async () => {
        throw new InvalidParams('no document d in cell c-1')
      }
    })
    expect(await send(call({ id: 'd' }, 'canvas_remove'))).toEqual(
      toolError('no document d in cell c-1')
    )
  })
})

describe('canvas_put 의 블록 오류', () => {
  it('그리지 못한 블록을 id 다음 줄부터 블록마다 머리 줄과 두 칸 들여 쓴 오류로 적는다', async () => {
    const { send } = hub(async () => ({
      id: 'd-1',
      blocks: [
        { index: 1, kind: 'mermaid', line: 3, error: 'Parse error on line 2:\n^\nExpecting X' },
        { index: 3, kind: 'svg', error: 'No <svg> element in the svg block' }
      ]
    }))
    const res = await send(call({ text: '# hi', id: 'd-1' }))
    expect(res).toMatchObject({
      message: {
        result: {
          content: [
            {
              type: 'text',
              text: [
                'd-1',
                '그리지 못한 블록 2개:',
                '- 1번째 그림 블록(mermaid, 문서 3번째 줄부터):',
                '  Parse error on line 2:',
                '  ^',
                '  Expecting X',
                '- 3번째 그림 블록(svg):',
                '  No <svg> element in the svg block'
              ].join('\n')
            }
          ]
        }
      }
    })
    expect(res).not.toMatchObject({ message: { result: { isError: true } } })
  })

  it('검사가 마감까지 끝나지 않았으면 id 다음 줄에 그렇게 적는다', async () => {
    const { send } = hub(async () => ({ id: 'd-1', unchecked: true }))
    expect(await send(call({ text: 'x' }))).toMatchObject({
      message: { result: { content: [{ text: 'd-1\n블록 검사가 끝나지 않았다' }] } }
    })
  })

  it('그리지 못한 블록이 없으면 아무 줄도 더하지 않는다', () => {
    expect(blockReport({ id: 'd' })).toEqual([])
    expect(blockReport({ id: 'd', blocks: [] })).toEqual([])
  })
})

describe('tools/call canvas_list', () => {
  const row: CanvasRow = {
    cell: 'c-1',
    id: 'd',
    title: '설계',
    kind: 'markdown',
    pty: 'p-1',
    at: '2026-12-08T01:02:03.000Z'
  }

  it('cell·all 과 pty 를 canvas.list 처리로 넘기고 CLI 와 같은 헤더의 탭 구분 줄로 돌려준다', async () => {
    const { send, calls, ptys } = hub(undefined, {
      list: async () => ({
        docs: [
          row,
          { ...row, cell: null, id: '/r/a.ts', kind: 'code', path: '/r/a.ts', pty: undefined }
        ]
      })
    })
    const res = await send(call({ cell: 'c-2', all: false, extra: 1 }, 'canvas_list'))
    expect(calls).toEqual([{ cell: 'c-2', all: false }])
    expect(ptys).toEqual(['p-1'])
    expect(res).toMatchObject({
      message: {
        result: {
          content: [
            {
              type: 'text',
              text: [
                'CELL\tID\tTITLE\tKIND\tPATH\tPTY\tPUT',
                'c-1\td\t설계\tmarkdown\t\tp-1\t2026-12-08T01:02:03.000Z',
                '-\t/r/a.ts\t설계\tcode\t/r/a.ts\t\t2026-12-08T01:02:03.000Z'
              ].join('\n')
            }
          ]
        }
      }
    })
  })

  it('문서가 없으면 no docs 다', () => {
    expect(listText([])).toBe('no docs')
  })

  it('칸 안의 줄바꿈·탭은 공백으로 바꿔 줄과 칸을 지킨다', () => {
    const text = listText([{ ...row, title: 'a\tb\r\nc' }])
    expect(text.split('\n')[1]!.split('\t')).toEqual([
      'c-1',
      'd',
      'a b c',
      'markdown',
      '',
      'p-1',
      row.at
    ])
  })

  it('canvas.list 처리가 InvalidParams 로 거절하면 isError 결과다', async () => {
    const { send } = hub(undefined, {
      list: async () => {
        throw new InvalidParams('params.all cannot be used when params.cell is given')
      }
    })
    expect(await send(call({ all: true, cell: '-' }, 'canvas_list'))).toEqual(
      toolError('all cannot be used when params.cell is given')
    )
  })
})

describe('tools/call canvas_get', () => {
  it('id·cell 과 pty 를 canvas.get 처리로 넘기고 메타와 원문을 두 content 로 돌려준다', async () => {
    const text = '# 제목\n\n```mermaid\ngraph LR\n```\n'
    const { send, calls } = hub(undefined, {
      get: async () => ({ cell: 'c-1', id: 'd', title: '제목', kind: 'markdown', at: 'x', text })
    })
    const res = await send(call({ id: 'd', cell: 'c-1' }, 'canvas_get'))
    expect(calls).toEqual([{ id: 'd', cell: 'c-1' }])
    expect(res).toMatchObject({
      message: {
        result: {
          content: [
            { type: 'text', text: 'id: d\ncell: c-1\ntitle: 제목\nkind: markdown' },
            { type: 'text', text }
          ]
        }
      }
    })
  })

  it('메타 값의 탭·줄바꿈은 공백으로 바꿔 메타 줄을 더 만들지 않는다', () => {
    expect(
      docContent({
        cell: 'c-1',
        id: 'x',
        title: 'a\nkind: image\tb',
        kind: 'markdown',
        at: 'x',
        text: 'a\nb'
      })
    ).toEqual([
      { type: 'text', text: 'id: x\ncell: c-1\ntitle: a kind: image b\nkind: markdown' },
      { type: 'text', text: 'a\nb' }
    ])
  })

  it('코드 문서는 path·line 을, 이미지는 name·path 만 메타로 적고 원문 content 가 없다', () => {
    expect(
      docContent({
        cell: null,
        id: '/r/a.ts',
        title: 'a.ts',
        kind: 'code',
        at: 'x',
        path: '/r/a.ts',
        line: 12,
        text: 'x'
      })
    ).toEqual([
      {
        type: 'text',
        text: 'id: /r/a.ts\ncell: -\ntitle: a.ts\nkind: code\npath: /r/a.ts\nline: 12'
      },
      { type: 'text', text: 'x' }
    ])
    expect(
      docContent({
        cell: 'c-1',
        id: 's',
        title: 's.png',
        kind: 'image',
        at: 'x',
        path: '/r/s.png',
        name: 's.png'
      })
    ).toEqual([
      {
        type: 'text',
        text: 'id: s\ncell: c-1\ntitle: s.png\nkind: image\npath: /r/s.png\nname: s.png'
      }
    ])
  })

  it('canvas.get 처리가 찾지 못했다고 거절하면 그 이유로 isError 결과다', async () => {
    const { send } = hub()
    expect(await send(call({ id: 'nope' }, 'canvas_get'))).toEqual(toolError('no document'))
  })
})
