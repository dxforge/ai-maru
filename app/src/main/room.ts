import { InvalidParams, type Handlers } from './cli-server'

// 거절된 뒤에도 --seen 을 붙이라고 안내하면, 남보다 느린 claude 는 거듭 거절되어 한 글도 올리지 못할 수 있다.
function note(id: number, kind: string, to: string): string {
  const read = `run \`maru room read ${id} --as=${to}\`.`
  if (kind !== 'post') return read
  const post = `maru room post ${id} --as=${to}`
  return [
    read,
    `Reply with \`${post} --seen <last entry you read> <text>\` only if you have something to add.`,
    `If that exits with code 7, read again. If you still have something to add, post it without --seen: \`${post} <text>\`.`
  ].join(' ')
}

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0
const isText = (v: unknown): v is string => typeof v === 'string' && v !== ''

/** 방의 상태는 방 파일에 있다(`docs/contracts/room.md`). 앱은 그 파일을 열지 않고 알림을 쌓지 않는다. */
export function roomHandlers({
  emit,
  listening
}: {
  emit: (pty: string, event: object) => boolean
  listening: (pty: string) => boolean
}): Handlers {
  return {
    'room.notify': (params, pty) => {
      const { room, id, entry, kind, from, to, called } = params
      if (!isText(room)) throw new InvalidParams('params.room must be a room name')
      if (!isCount(id)) throw new InvalidParams('params.id must be a room id')
      if (!isCount(entry)) throw new InvalidParams('params.entry must be an entry number')
      if (!isText(kind)) throw new InvalidParams('params.kind must be an entry kind')
      if (!isText(from)) throw new InvalidParams('params.from must be a member name')
      if (!isText(to)) throw new InvalidParams('params.to must be a member name')
      if (typeof called !== 'boolean') throw new InvalidParams('params.called must be a boolean')
      const event = { event: 'room', room, id, entry, kind, from, to, called }
      return { delivered: emit(pty, { ...event, note: note(id, kind, to) }) }
    },
    'room.listening': (_params, pty) => ({ listening: listening(pty) })
  }
}
