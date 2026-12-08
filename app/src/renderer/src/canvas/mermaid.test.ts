import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ fail: true }))
vi.mock('mermaid', () => {
  if (state.fail) throw new Error('chunk failed')
  return {
    default: {
      mermaidAPI: { defaultConfig: { flowchart: { useMaxWidth: true } } },
      initialize: vi.fn(),
      render: vi.fn(async () => ({ svg: '<svg></svg>' })),
      parse: vi.fn(async (source: string) => {
        if (source === 'bad') throw new Error('Parse error on line 1:\nbad\n^\nExpecting X')
        return { diagramType: 'flowchart' }
      })
    }
  }
})

describe('loadMermaid', () => {
  it('mermaid 를 읽지 못하면 다음에 부를 때 다시 읽는다', async () => {
    const { loadMermaid } = await import('./mermaid')
    await expect(loadMermaid()).rejects.toThrow()
    state.fail = false
    const render = await loadMermaid()
    expect(await render('graph A', false)).toBe('<svg></svg>')
  })

  it('어두운 테마에서만 treeView 의 글자·선 색을 정한다', async () => {
    const { default: mermaid } = await import('mermaid')
    const { loadMermaid } = await import('./mermaid')
    const render = await loadMermaid()
    const initialize = vi.mocked(mermaid.initialize)
    initialize.mockClear()
    await render('graph A', true)
    await render('graph A', false)
    expect(initialize.mock.calls.map(([c]) => c.themeVariables)).toEqual([
      { treeView: { labelColor: expect.any(String), lineColor: expect.any(String) } },
      undefined
    ])
  })

  it('parseMermaid 는 mermaid 의 오류를 그대로 던지고, 설정은 그리는 것과 같은 차례에 한 번만 한다', async () => {
    const { default: mermaid } = await import('mermaid')
    const { loadMermaid, parseMermaid } = await import('./mermaid')
    const render = await loadMermaid()
    await render('graph A', true)
    const initialize = vi.mocked(mermaid.initialize)
    initialize.mockClear()
    await expect(parseMermaid('bad')).rejects.toThrow('Parse error on line 1:\nbad\n^\nExpecting X')
    await expect(parseMermaid('graph A')).resolves.toBeUndefined()
    expect(initialize).not.toHaveBeenCalled()
    const order: string[] = []
    vi.mocked(mermaid.render).mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 5))
      order.push('render')
      return { svg: '<svg></svg>' } as never
    })
    await Promise.all([
      render('graph A', true),
      parseMermaid('graph A').then(() => order.push('parse'))
    ])
    expect(order).toEqual(['render', 'parse'])
  })

  it('그리기 전에 parseMermaid 를 먼저 부르면 밝은 테마로 설정하고, 뒤의 어두운 그리기는 다시 설정한다', async () => {
    vi.resetModules()
    const { default: mermaid } = await import('mermaid')
    const { loadMermaid, parseMermaid } = await import('./mermaid')
    await parseMermaid('graph A')
    const render = await loadMermaid()
    await render('graph A', true)
    expect(vi.mocked(mermaid.initialize).mock.calls.map(([c]) => c.theme)).toEqual([
      'default',
      'dark'
    ])
  })
})
