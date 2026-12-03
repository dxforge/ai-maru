import { describe, expect, it } from 'vitest'
import { InvalidParams } from './cli-server'
import { roomHandlers } from './room'

const B = 'p-0000000b'
const C = 'p-0000000c'
const POST = {
  room: 'design',
  id: 3,
  entry: 13,
  kind: 'post',
  from: 'alice',
  to: 'bob',
  called: true
}

function setup(listening = [B]) {
  const sent: { pty: string; event: object }[] = []
  const handlers = roomHandlers({
    emit: (pty, event) => listening.includes(pty) && sent.push({ pty, event }) > 0,
    listening: (pty) => listening.includes(pty)
  })
  return { handlers, sent }
}

describe('room.notify', () => {
  it('주소의 pty 를 구독하는 monitor 에 본문 없이 보낸다', () => {
    const { handlers, sent } = setup()
    expect(handlers['room.notify'](POST, B)).toEqual({ delivered: true })
    expect(sent).toEqual([
      {
        pty: B,
        event: {
          event: 'room',
          ...POST,
          note: expect.stringMatching(
            /^run `maru room read 3 --as=bob`\. .*`maru room post 3 --as=bob --seen <.*`maru room post 3 --as=bob <text>`/
          )
        }
      }
    ])
  })

  it.each(['leave', 'close', '모르는 종류'])('%s 의 안내는 읽는 명령만이다', (kind) => {
    const { handlers, sent } = setup()
    handlers['room.notify']({ ...POST, kind, called: false }, B)
    expect(sent[0].event).toMatchObject({ kind, note: 'run `maru room read 3 --as=bob`.' })
  })

  it('모르는 params 는 알림에 싣지 않는다', () => {
    const { handlers, sent } = setup()
    handlers['room.notify']({ ...POST, text: '본문', pty: B, protocol_version: 1 }, B)
    expect(Object.keys(sent[0].event)).toEqual(['event', ...Object.keys(POST), 'note'])
  })

  it('구독이 없으면 버리고 전하지 못했다고 답한다', () => {
    const { handlers, sent } = setup()
    expect(handlers['room.notify'](POST, C)).toEqual({ delivered: false })
    expect(sent).toEqual([])
  })

  it.each([
    ['room', ''],
    ['room', 1],
    ['id', 0],
    ['id', '3'],
    ['entry', 1.5],
    ['entry', undefined],
    ['kind', ''],
    ['kind', ['post']],
    ['from', ''],
    ['to', undefined],
    ['called', 'true']
  ])('params.%s 가 %j 이면 거절한다', (key, value) => {
    const { handlers, sent } = setup()
    expect(() => handlers['room.notify']({ ...POST, [key]: value }, B)).toThrow(InvalidParams)
    expect(sent).toEqual([])
  })
})

describe('room.listening', () => {
  it('그 pty 를 구독하는 monitor 가 있는지 답한다', () => {
    const { handlers } = setup()
    expect(handlers['room.listening']({}, B)).toEqual({ listening: true })
    expect(handlers['room.listening']({}, C)).toEqual({ listening: false })
  })
})
