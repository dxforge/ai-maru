// @vitest-environment jsdom
import { Terminal } from '@xterm/xterm'
import { describe, expect, it } from 'vitest'
import { answerXtVersion } from './xtversion'

const write = (term: Terminal, data: string) => new Promise<void>((done) => term.write(data, done))

async function answers(query: string): Promise<string[]> {
  const term = new Terminal({ allowProposedApi: true })
  answerXtVersion(term)
  const sent: string[] = []
  term.onData((data) => sent.push(data))
  await write(term, query)
  term.dispose()
  return sent
}

describe('answerXtVersion', () => {
  it.each(['\x1b[>q', '\x1b[>0q'])('%j 에 앱 이름으로 한 번 답한다', async (query) => {
    expect(await answers(query)).toEqual(['\x1bP>|ai-maru\x1b\\'])
  })

  it('0 이 아닌 인자에는 답하지 않는다', async () => {
    expect(await answers('\x1b[>1q')).toEqual([])
  })

  it('q 로 끝나는 다른 시퀀스(DECSCUSR)에는 답하지 않는다', async () => {
    expect(await answers('\x1b[2 q')).toEqual([])
  })

  it('답해도 올려 보던 스크롤백 자리는 그대로다', async () => {
    const term = new Terminal({ allowProposedApi: true })
    answerXtVersion(term)
    const lines = Array.from({ length: 60 }, (_, i) => `${i}\r\n`).join('')
    await write(term, lines)
    term.scrollToTop()
    await write(term, '\x1b[>q')
    expect(term.buffer.active.viewportY).toBe(0)
    term.dispose()
  })
})
