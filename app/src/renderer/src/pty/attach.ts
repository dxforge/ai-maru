import type { Terminal } from '@xterm/xterm'
import type { PtyExit } from '../../../shared/pty'
import type { PtyConnection } from './connection'
import { Acks } from './flow'

export type AttachHandlers = {
  onExit(exit: PtyExit): void
  /** 되살린 pane 의 pty 가 없었다. host 가 이어서 같은 연결로 새 셸을 띄운다(`onSpawned`). */
  onGone(): void
  /** 되살린 pane 이 붙으면 `cwd` 가 없다. */
  onSpawned(id: string, cwd: string | undefined): void
  /** pty 가 뜨기 전에 실패했다. 터미널에는 쓰지 않으므로 받는 쪽이 이유를 보인다. */
  onOpenFailed(message: string): void
  /** pty 출력을 xterm 에 쓰기 전에 거치는 필터. */
  output?: OutputFilter
}

export type OutputFilter = {
  /** 받은 출력 청크를 xterm 에 쓸 바이트로 바꾼다. */
  rewrite(chunk: Uint8Array): Uint8Array
  /**
   * resync 헤더를 받았다. 뒤이어 오는 출력은 maru-pty 가 보내는 RIS 와 재생이다. 받은 자리에서 부르므로, 그 앞에 받은
   * 출력을 xterm 이 아직 다 처리하지 않았을 수 있다.
   */
  resync(): void
}

export type Attachment = {
  readonly primary: boolean
  /** 터미널의 지금 크기로 pty 에 붙는다. 그 전의 입력은 모아 두었다가 붙은 뒤에 보낸다. */
  start(): void
  /** xterm 은 직접 지우지 않는다. maru-pty 가 지우는 바이트를 출력과 같은 순서로 보내 준다. */
  clearScrollback(): void
  /** 터미널을 치울 때 부른다. 연결을 닫고 핸들러는 부르지 않는다. */
  close(): void
}

// 새 셸이 그 자리에 뜨므로, 앞의 프로그램이 이어지지 않는다는 것을 보인다.
export const GONE_MESSAGE = '\r\n[the pty had ended; trying to start a new shell]\r\n'

/**
 * 새 셸의 첫 재생 뒤에 써서 `GONE_MESSAGE` 를 화면 맨 위에 끼우는 바이트. 첫 재생은 maru-pty 가 빈 화면에 그린다고 보고
 * 화면을 처음부터 그리므로, 그 전에 쓴 문구는 덮인다. 끼운 만큼 커서를 내려 셸이 아는 커서 자리와 화면을 맞춘다.
 * 커서 아래 빈 줄이 모자라면 먼저 그만큼 위 줄을 스크롤백으로 올린다 — 끼우기(IL)는 맨 아래 줄을 버리기 때문이다.
 * `cursorY` 는 재생이 끝난 뒤의 커서 행(0부터)이다.
 */
export function goneAbove(cols: number, rows: number, cursorY: number): string {
  const text = GONE_MESSAGE.trim().length
  const lines = Math.min(1 + Math.ceil(text / cols), rows - 1)
  const scroll = Math.max(0, lines - (rows - 1 - cursorY))
  const up = scroll > 0 ? `\x1b[${rows};1H${'\n'.repeat(scroll)}` : ''
  // xterm 은 저장한 커서를 버퍼의 줄로 기억해, 스크롤로 올린 만큼 같이 올라간 자리로 되돌린다.
  return `\x1b7${up}\x1b[H\x1b[${lines}L${GONE_MESSAGE}\x1b8\x1b[${lines}B`
}

export function attach(term: Terminal, conn: PtyConnection, handlers: AttachHandlers): Attachment {
  const encoder = new TextEncoder()
  const acks = new Acks(
    (bytes) => conn.ack(bytes),
    () => document.hidden
  )
  const visibility = (): void => acks.flush()
  document.addEventListener('visibilitychange', visibility)
  let primary = true
  // maru-pty 는 첫 프레임이 JSON 요청이 아니면 bad_request 로 연결을 끊는다.
  let queued: Uint8Array[] | undefined = []
  const input = (bytes: Uint8Array): void => {
    if (queued) queued.push(bytes)
    else if (primary) conn.send(bytes)
  }
  // 셸이 끝났거나 되살린 pty 가 없다 — 그 뒤 연결이 닫히는 것은 끊김이 아니다.
  let ended = false
  let spawned = false
  let failed = false
  let gone: 'no' | 'awaiting attach' | { cols: number; rows: number; cursorY: number } = 'no'
  // 새 셸에 붙지 못하고 끝나면 재생이 오지 않는다 — 그때는 끝났다는 알림 앞에 그대로 쓴다.
  const showGone = (): void => {
    if (gone === 'no') return
    gone = 'no'
    term.write(GONE_MESSAGE)
  }
  const openFailed = (message: string): void => {
    if (failed) return
    failed = true
    handlers.onOpenFailed(message)
  }

  conn.onMessage((msg) => {
    if (typeof msg !== 'string') {
      const bytes = msg.length
      acks.wrote(bytes)
      term.write(handlers.output?.rewrite(msg) ?? msg, () => acks.drew(bytes))
      return
    }
    const m = JSON.parse(msg)
    switch (m.type) {
      case 'attached':
        if (gone === 'awaiting attach') gone = { cols: m.cols, rows: m.rows, cursorY: m.cursor_y }
        if (!primary) term.resize(m.cols, m.rows)
        break
      case 'resync':
        // xterm 을 따로 reset 하지 않는다. maru-pty 가 이 헤더 뒤에 RIS 와 재생을 보낸다(`docs/contracts/terminal-grid-and-replay.md`).
        // 커서만 먼저 보이게 둔다. xterm 의 RIS 는 숨긴 커서를 되돌리지 않고, 재생은 커서가 숨었을 때만 `?25l` 을 싣기 때문이다.
        handlers.output?.resync()
        term.write('\x1b[?25h')
        if (!primary) term.resize(m.cols, m.rows)
        break
      case 'replay_end':
        if (typeof gone === 'object') {
          const { cols, rows, cursorY } = gone
          gone = 'no'
          term.write(goneAbove(cols, rows, cursorY))
        }
        break
      case 'size':
        term.resize(m.cols, m.rows)
        break
      case 'role':
        if (m.role === 'observer') {
          primary = false
          term.write('\r\n[another client took over input and size]\r\n')
        }
        break
      case 'spawned':
        spawned = true
        handlers.onSpawned(m.id, m.cwd)
        break
      case 'exit':
        showGone()
        ended = true
        handlers.onExit({ code: m.code ?? null, signal: m.signal ?? null })
        break
      case 'gone':
        gone = 'awaiting attach'
        handlers.onGone()
        break
      case 'error':
        showGone()
        if (m.code === 'open_failed') openFailed(m.message ?? '')
        else term.write(`\r\n[maru-pty: ${m.code}] ${m.message ?? ''}\r\n`)
        break
    }
  })
  conn.onClose(() => {
    document.removeEventListener('visibilitychange', visibility)
    showGone()
    if (ended) return
    // pty host 가 죽으면 open_failed 없이 닫힌다.
    if (!spawned) openFailed('disconnected before the pty started')
    else term.write('\r\n[disconnected from the pty]\r\n')
  })

  term.onData((data) => input(encoder.encode(data)))
  // 일부 마우스 보고는 UTF-8 이 아닌 바이트 문자열로 나온다.
  term.onBinary((data) => input(Uint8Array.from(data, (c) => c.charCodeAt(0))))
  term.onResize(({ cols, rows }) => {
    if (!queued && primary) conn.send(JSON.stringify({ type: 'resize', cols, rows }))
  })

  return {
    get primary() {
      return primary
    },
    start() {
      if (!queued) return
      conn.send(
        JSON.stringify({
          type: 'attach',
          role: 'primary',
          cols: term.cols,
          rows: term.rows
        })
      )
      for (const bytes of queued) conn.send(bytes)
      queued = undefined
    },
    clearScrollback() {
      if (!queued && primary) conn.send(JSON.stringify({ type: 'clear_scrollback' }))
    },
    close() {
      document.removeEventListener('visibilitychange', visibility)
      conn.close()
    }
  }
}
