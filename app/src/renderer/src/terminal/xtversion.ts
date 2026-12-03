import type { Terminal } from '@xterm/xterm'

const NAME = 'ai-maru'

/**
 * XTVERSION 질의(`CSI > q`)에 xterm.js 대신 앱 이름으로 답한다. Claude Code 는 답이 `xterm.js` 로 시작하면 VS Code 터미널로
 * 보고, 파일 경로를 클릭해도 파일을 열지 않는다(2.1.335).
 */
export function answerXtVersion(term: Terminal): void {
  term.parser.registerCsiHandler({ prefix: '>', final: 'q' }, ([ps]) => {
    // xterm 의 `sendXtVersion` 처럼 0 이 아닌 인자에는 답하지 않는다.
    if (ps === 0) term.input(`\x1bP>|${NAME}\x1b\\`, false)
    return true
  })
}
