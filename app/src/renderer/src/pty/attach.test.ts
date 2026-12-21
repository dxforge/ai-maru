// @vitest-environment jsdom
import { Terminal, type IModes } from '@xterm/xterm'
import { describe, expect, it } from 'vitest'
import { coreMatch } from '../../../shared/core-source'
import { handleKittyGraphics } from '../terminal/imageLayer'
import { attach, GONE_MESSAGE } from './attach'
import type { PtyConnection, PtyMessage } from './connection'

function fakeTerminal(cols: number, rows: number) {
  const term = {
    cols,
    rows,
    written: [] as unknown[],
    drawn: [] as (() => void)[],
    write(data: unknown, cb?: () => void) {
      term.written.push(data)
      if (cb) term.drawn.push(cb)
    },
    resize(c: number, r: number) {
      term.cols = c
      term.rows = r
    },
    type: (() => {}) as (data: string) => void,
    onData(cb: (data: string) => void) {
      term.type = cb
    },
    binary: (() => {}) as (data: string) => void,
    onBinary(cb: (data: string) => void) {
      term.binary = cb
    },
    resized: (() => {}) as (size: { cols: number; rows: number }) => void,
    onResize(cb: (size: { cols: number; rows: number }) => void) {
      term.resized = cb
    }
  }
  return term
}

function fakeConnection() {
  let deliver: (msg: PtyMessage) => void = () => {}
  let close: () => void = () => {}
  const acked: number[] = []
  const state = { closedByUs: 0 }
  const conn: PtyConnection = {
    send: () => {},
    ack: (bytes) => acked.push(bytes),
    onMessage: (cb) => (deliver = cb),
    onClose: (cb) => (close = cb),
    kill: () => {},
    close: () => state.closedByUs++
  }
  return { conn, acked, state, deliver: (msg: PtyMessage) => deliver(msg), close: () => close() }
}

const handlers = {
  onExit: () => {},
  onGone: () => {},
  onSpawned: () => {},
  onOpenFailed: () => {}
}

const latin1 = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0))

const REPLAY_END = JSON.stringify({ type: 'replay_end' })

const header = (type: string): string =>
  JSON.stringify({ type, cols: 20, rows: 4, cursor_x: 0, cursor_y: 0 })

/** `maru-pty` 가 resync 헤더 뒤에 보내는 바이트(`attach.rs` 의 `VT_RESET`). Rust 바이트 문자열의 `\xNN` 만 푼다. */
const VT_RESET = coreMatch(
  'crates/maru-pty/src/attach.rs',
  /^const VT_RESET: &\[u8\] = b"((?:\\x[0-9a-f]{2}|[ -!#-[\]-~])+)";$/m
).replace(/\\x([0-9a-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))

type Drawn = {
  lines: string[]
  cursor: number[]
  buffer: string
  modes: IModes
}

async function drawn(messages: PtyMessage[]): Promise<Drawn> {
  const term = new Terminal({ cols: 20, rows: 4, allowProposedApi: true })
  const { conn, deliver } = fakeConnection()
  attach(term, conn, handlers)
  for (const m of messages) deliver(m)
  await new Promise<void>((done) => term.write('', done))
  const b = term.buffer.active
  const lines = Array.from({ length: b.length }, (_, y) => b.getLine(y)!.translateToString(true))
  const cursor = [b.cursorX, b.cursorY]
  const result = { lines, cursor, buffer: b.type, modes: { ...term.modes } }
  term.dispose()
  return result
}

describe('attach', () => {
  it('붙기 전의 입력은 attach 요청 뒤에 보내고, 붙기 전의 resize 는 보내지 않는다', () => {
    const term = fakeTerminal(80, 24)
    const sent: PtyMessage[] = []
    const conn: PtyConnection = { ...fakeConnection().conn, send: (msg) => sent.push(msg) }
    const pty = attach(term as unknown as Terminal, conn, handlers)
    term.type('a')
    term.binary('m')
    term.resize(100, 24)
    term.resized({ cols: 100, rows: 24 })
    expect(sent).toEqual([])
    pty.start()
    pty.start()
    term.type('b')
    expect(
      sent.map((m) => (typeof m === 'string' ? JSON.parse(m) : new TextDecoder().decode(m)))
    ).toEqual([expect.objectContaining({ type: 'attach', cols: 100, rows: 24 }), 'a', 'm', 'b'])
  })

  it('자리를 내준 뒤 밀려 resync 를 받으면 그 크기를 따른다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, deliver } = fakeConnection()
    attach(term as unknown as Terminal, conn, handlers)
    deliver(JSON.stringify({ type: 'role', role: 'observer' }))
    deliver(
      JSON.stringify({
        type: 'resync',
        cols: 100,
        rows: 30,
        cursor_x: 0,
        cursor_y: 0
      })
    )
    expect([term.cols, term.rows]).toEqual([100, 30])
  })

  // 출력이 이어지는 pty 에서는 재생과 그 뒤 출력이 한 메시지로 올 수 있다.
  it('재생이 든 메시지 뒤에 자기 시퀀스를 덧쓰지 않는다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, deliver } = fakeConnection()
    attach(term as unknown as Terminal, conn, handlers)
    deliver(
      JSON.stringify({
        type: 'attached',
        cols: 80,
        rows: 24,
        cursor_x: 0,
        cursor_y: 0
      })
    )
    const replayAndOutput = new TextEncoder().encode('replay\r\nmore output')
    deliver(replayAndOutput)
    expect(term.written).toEqual([replayAndOutput])
  })

  it('되살린 pty 가 없으면 이유를 보이고, 이어 띄운 새 셸을 받는다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, deliver } = fakeConnection()
    const calls: string[] = []
    attach(term as unknown as Terminal, conn, {
      ...handlers,
      onExit: () => calls.push('exit'),
      onGone: () => calls.push('gone'),
      onSpawned: (_id, cwd) => calls.push(`spawned ${cwd}`),
      onOpenFailed: () => calls.push('failed')
    })
    deliver(JSON.stringify({ type: 'gone' }))
    deliver(JSON.stringify({ type: 'spawned', id: 'p-00000001', cwd: '/w' }))
    expect(calls).toEqual(['gone', 'spawned /w'])
    expect(term.written).toEqual([])
    deliver(JSON.stringify({ type: 'attached', cols: 80, rows: 24, cursor_x: 2, cursor_y: 0 }))
    const replay = [new TextEncoder().encode('\x1b[H'), new TextEncoder().encode('% ')]
    for (const part of replay) deliver(part)
    deliver(REPLAY_END)
    const output = new TextEncoder().encode('later')
    deliver(output)
    expect(term.written).toHaveLength(4)
    expect(term.written.slice(0, 2)).toEqual(replay)
    expect(term.written[2]).toContain(GONE_MESSAGE)
    expect(term.written[3]).toBe(output)
  })

  it('받은 출력은 터미널이 처리한 뒤에 그 바이트 수만큼 처리했다고 알린다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, acked, deliver } = fakeConnection()
    attach(term as unknown as Terminal, conn, handlers)
    deliver(header('attached'))
    deliver(new Uint8Array(5))
    deliver(REPLAY_END)
    deliver(new Uint8Array(3))
    expect(acked).toEqual([])
    for (const done of term.drawn) done()
    expect(acked).toEqual([5, 3])
  })

  it('창을 숨기면 받거나 그린 것이 없어도 그리지 않은 출력을 처리했다고 알리고, 연결이 닫히면 더 듣지 않는다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, acked, deliver, close } = fakeConnection()
    attach(term as unknown as Terminal, conn, handlers)
    deliver(header('attached'))
    deliver(REPLAY_END)
    deliver(new Uint8Array(5))
    let hidden = true
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    try {
      document.dispatchEvent(new Event('visibilitychange'))
      expect(acked).toEqual([5])
      hidden = false
      deliver(new Uint8Array(3))
      close()
      hidden = true
      document.dispatchEvent(new Event('visibilitychange'))
      expect(acked).toEqual([5])
    } finally {
      delete (document as { hidden?: boolean }).hidden
    }
  })

  it('터미널을 치우며 닫으면 연결을 닫고, 핸들러를 부르지 않고, 창이 숨어도 더 알리지 않는다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, acked, state, deliver } = fakeConnection()
    const calls: string[] = []
    const pty = attach(term as unknown as Terminal, conn, {
      ...handlers,
      onExit: () => calls.push('exit'),
      onOpenFailed: () => calls.push('failed')
    })
    deliver(header('attached'))
    deliver(REPLAY_END)
    deliver(new Uint8Array(5))
    pty.close()
    expect(state.closedByUs).toBe(1)
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    try {
      document.dispatchEvent(new Event('visibilitychange'))
      expect(acked).toEqual([])
    } finally {
      delete (document as { hidden?: boolean }).hidden
    }
    expect(calls).toEqual([])
    expect(term.written).toHaveLength(1)
  })

  it('gone 뒤 새 셸이 붙지 못하고 끝나면 이유를 끝난 알림 앞에 보인다', () => {
    for (const end of [
      { type: 'exit', code: 1, signal: null },
      { type: 'error', code: 'open_failed', message: 'no shell' }
    ]) {
      const term = fakeTerminal(80, 24)
      const { conn, deliver } = fakeConnection()
      attach(term as unknown as Terminal, conn, handlers)
      deliver(JSON.stringify({ type: 'gone' }))
      deliver(JSON.stringify(end))
      expect(term.written[0]).toBe(GONE_MESSAGE)
    }
  })

  it('gone 뒤 새 셸에 붙었다는 응답만 오고 재생 없이 닫혀도 이유를 보인다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, deliver, close } = fakeConnection()
    attach(term as unknown as Terminal, conn, handlers)
    deliver(JSON.stringify({ type: 'gone' }))
    deliver(JSON.stringify({ type: 'attached', cols: 80, rows: 24, cursor_x: 0, cursor_y: 0 }))
    close()
    expect(term.written[0]).toBe(GONE_MESSAGE)
  })

  it('gone 뒤 새 셸을 띄우지 못하고 닫히면 실패로 알린다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, deliver, close } = fakeConnection()
    const failed: string[] = []
    attach(term as unknown as Terminal, conn, { ...handlers, onOpenFailed: (m) => failed.push(m) })
    deliver(JSON.stringify({ type: 'gone' }))
    close()
    expect(failed).toEqual(['disconnected before the pty started'])
    expect(term.written[0]).toBe(GONE_MESSAGE)
  })

  it('셸이 끝난 뒤 연결이 닫히면 끊김을 보이지 않는다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, deliver, close } = fakeConnection()
    let exits = 0
    attach(term as unknown as Terminal, conn, { ...handlers, onExit: () => exits++ })
    deliver(JSON.stringify({ type: 'exit' }))
    close()
    expect(exits).toBe(1)
    expect(term.written).toEqual([])
  })

  it('셸의 종료 코드와 시그널을 넘기고, 없는 값은 null 로 넘긴다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, deliver } = fakeConnection()
    const exits: unknown[] = []
    attach(term as unknown as Terminal, conn, { ...handlers, onExit: (e) => exits.push(e) })
    deliver(JSON.stringify({ type: 'exit', code: 3, signal: null }))
    deliver(JSON.stringify({ type: 'exit', code: null, signal: 9 }))
    deliver(JSON.stringify({ type: 'exit' }))
    expect(exits).toEqual([
      { code: 3, signal: null },
      { code: null, signal: 9 },
      { code: null, signal: null }
    ])
  })

  it('셸이 끝나지 않았는데 연결이 닫히면 끊김을 보인다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, deliver, close } = fakeConnection()
    attach(term as unknown as Terminal, conn, handlers)
    deliver(JSON.stringify({ type: 'spawned', id: 'p-1', cwd: '/' }))
    close()
    expect(String(term.written)).toContain('disconnected from the pty')
  })

  it('새로 띄운 pty 의 디렉토리를 알리고 터미널에는 쓰지 않는다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, deliver } = fakeConnection()
    const spawned: string[] = []
    attach(term as unknown as Terminal, conn, {
      ...handlers,
      onSpawned: (id, cwd) => spawned.push(`${id} ${cwd}`)
    })
    deliver(JSON.stringify({ type: 'spawned', id: 'p-1', cwd: '/a b' }))
    expect(spawned).toEqual(['p-1 /a b'])
    expect(term.written).toEqual([])
  })

  it('pty 를 띄우지 못했다는 오류는 터미널에 쓰지 않고 알리기만 하고, 다른 오류는 터미널에 쓴다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, deliver } = fakeConnection()
    const failed: string[] = []
    attach(term as unknown as Terminal, conn, {
      ...handlers,
      onOpenFailed: (message) => failed.push(message)
    })
    deliver(JSON.stringify({ type: 'error', code: 'bad_request', message: 'x' }))
    deliver(JSON.stringify({ type: 'error', code: 'open_failed', message: 'no shell' }))
    expect(failed).toEqual(['no shell'])
    expect(term.written).toHaveLength(1)
    expect(String(term.written)).toContain('bad_request')
  })

  it('pty 가 뜨기 전에 exit 없이 닫히면 끊김은 쓰지 않고 띄우지 못한 것으로 알리고, 뜬 뒤에 닫히면 끊김을 쓴다', () => {
    for (const [spawnFirst, expected, written] of [
      [false, ['disconnected before the pty started'], 0],
      [true, [], 1]
    ] as const) {
      const term = fakeTerminal(80, 24)
      const { conn, deliver, close } = fakeConnection()
      const failed: string[] = []
      attach(term as unknown as Terminal, conn, {
        ...handlers,
        onOpenFailed: (message) => failed.push(message)
      })
      if (spawnFirst) deliver(JSON.stringify({ type: 'spawned', id: 'p-1', cwd: '/' }))
      close()
      expect(failed).toEqual(expected)
      expect(term.written).toHaveLength(written)
    }
  })

  it('open_failed 뒤에 연결이 닫혀도 한 번만 알린다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, deliver, close } = fakeConnection()
    const failed: string[] = []
    attach(term as unknown as Terminal, conn, {
      ...handlers,
      onOpenFailed: (message) => failed.push(message)
    })
    deliver(JSON.stringify({ type: 'error', code: 'open_failed', message: 'no shell' }))
    close()
    expect(failed).toEqual(['no shell'])
  })

  it('이전 maru-pty 가 보내는 foreground·program_status 와 모르는 메시지는 무시한다', () => {
    const term = fakeTerminal(80, 24)
    const { conn, deliver } = fakeConnection()
    const got: unknown[] = []
    attach(term as unknown as Terminal, conn, {
      onExit: () => got.push('exit'),
      onGone: () => got.push('gone'),
      onSpawned: () => got.push('spawned'),
      onOpenFailed: () => got.push('failed')
    })
    deliver(JSON.stringify({ type: 'foreground', pid: 7, cwd: '/x' }))
    deliver(JSON.stringify({ type: 'program_status', records: [] }))
    deliver(JSON.stringify({ type: 'state', cwd: '/x', records: [] }))
    expect(got).toEqual([])
    expect(term.written).toEqual([])
  })
  // resync 의 RIS 가 끝나지 않은 시퀀스를 끊고 모드를 기본값으로 돌린다는 계약(`docs/contracts/terminal-grid-and-replay.md` 의
  // "밀린 클라이언트는 RIS 와 재생으로 다시 맞춘다")을 확인한다.
  it.each([
    ['UTF-8 글자', '\xea\xb0'],
    ['CSI', '\x1b[38;5;'],
    ['OSC', '\x1b]0;ti']
  ])('프레임이 %s 중간에서 끝난 뒤 resync 를 받으면 화면이 재생과 같다', async (_, cut) => {
    // 재생도 서버 VT 에서 끝나지 않은 글자(`다` 의 앞 두 바이트)로 끝나고, 다음 프레임이 그 마지막 바이트로 시작한다.
    const replay = '\x1b[H\x1b[2Jhello\r\n$ \xea\xb0\x80\xeb\x8b'
    const next = latin1('\xa4 tail')
    const resynced = await drawn([
      header('attached'),
      latin1('before\r\n'),
      latin1(`$ ${cut}`),
      header('resync'),
      latin1(VT_RESET),
      latin1(replay),
      REPLAY_END,
      next
    ])
    const fresh = await drawn([header('attached'), latin1(replay), REPLAY_END, next])
    expect(resynced).toEqual(fresh)
    expect(fresh.lines[1]).toBe('$ 가다 tail')
  })
  it.each([
    ['대체 화면', '\x1b[?1049h', (d: Drawn) => d.buffer === 'alternate'],
    ['스크롤 영역', '\x1b[2;3r', (d: Drawn) => d.lines.join('|') !== 'x|a|b|c'],
    ['bracketed paste', '\x1b[?2004h', (d: Drawn) => d.modes.bracketedPasteMode],
    ['커서 숨김 모드', '\x1b[?25l', (d: Drawn) => !d.modes.showCursor]
  ])(
    '버려진 출력이 %s 를 켰어도 resync 뒤의 화면과 모드는 재생과 같다',
    async (_, mode, changed) => {
      // `replay` 는 화면만 다시 그리므로 resync 뒤의 모드는 기본값이어야 한다. `next` 의 줄바꿈이 스크롤 영역을 드러낸다.
      const replay = '\x1b[H\x1b[2Jx'
      const next = latin1('\r\na\r\nb\r\nc')
      const lost = [header('attached'), latin1(mode)]
      // 버려진 출력의 모드가 남으면 다르게 보인다는 것을 먼저 확인한다.
      expect(changed(await drawn([...lost, latin1(replay), next]))).toBe(true)
      const resynced = await drawn([
        ...lost,
        header('resync'),
        latin1(VT_RESET),
        latin1(replay),
        REPLAY_END,
        next
      ])
      const fresh = await drawn([header('attached'), latin1(replay), REPLAY_END, next])
      expect(resynced).toEqual(fresh)
      expect(changed(fresh)).toBe(false)
    }
  )
  // 재생한 placeholder 가 이미지를 다시 찾을 수 있도록, resync 헤더 뒤에 오는 RIS 로는 이미지를 지우지 않는다.
  it('resync 헤더 뒤의 RIS 로는 이미지를 지우지 않고, 그 뒤 프로그램이 보낸 RIS 로는 지운다', async () => {
    const term = new Terminal({ cols: 20, rows: 4, allowProposedApi: true })
    const got: string[] = []
    const output = handleKittyGraphics(term, { handle: () => {}, reset: () => got.push('reset') })
    const { conn, deliver } = fakeConnection()
    attach(term, conn, { ...handlers, output })
    deliver(header('attached'))
    deliver(header('resync'))
    deliver(latin1(`${VT_RESET}\x1b[H\x1b[2Jreplayed`))
    deliver(REPLAY_END)
    await new Promise<void>((done) => term.write('', done))
    expect(got).toEqual([])
    deliver(latin1('\x1bc'))
    await new Promise<void>((done) => term.write('', done))
    expect(got).toEqual(['reset'])
    term.dispose()
  })
  it('재생이 커서를 숨겼으면 resync 뒤에도 커서가 숨어 있다', async () => {
    const replay = '\x1b[H\x1b[2Jx\x1b[?25l'
    const resynced = await drawn([
      header('attached'),
      header('resync'),
      latin1(VT_RESET),
      latin1(replay),
      REPLAY_END
    ])
    expect(resynced.modes.showCursor).toBe(false)
    expect(resynced).toEqual(await drawn([header('attached'), latin1(replay), REPLAY_END]))
  })
})
