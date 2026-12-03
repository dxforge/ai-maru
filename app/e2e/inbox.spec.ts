import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, run, screen, screenText, test } from './app'

test('터미널에서 띄운 monitor 가 자기 pty 로 보낸 메시지를 JSON 한 줄로 받고, 긴 메시지는 read 로 읽힌다', async ({
  launch
}) => {
  const { page } = await launch()
  await page.keyboard.type('"$MARU_CLI" claude monitor | cat &\n')
  await page.keyboard.type('sleep 1; maru inbox push "$MARU_PTY_ID" "hello $((1+1))"\n')
  await expect(screen(page)).toShow('"body":"hello 2"')
  await page.keyboard.type('maru inbox push "$MARU_PTY_ID" "$(printf "y%.0s" $(seq 300))"\n')
  await expect(screen(page)).toShow('"truncated":true')
  await page.keyboard.type('maru inbox read | head -c 30; echo; echo read-$((1+1))\n')
  await expect(screen(page)).toShow('--- from p-')
  await expect(screen(page)).toShow('read-2')
})

test('join 한 claude 세션의 터미널에서 monitor 가 남의 글의 알림을 받고, 새 세션이 시작되면 받지 않는다', async ({
  launch,
  dataDir
}) => {
  const { page } = await launch()
  // pty 의 셸은 앱의 `MARU_*` 를 물려받지 않는다(`ptyEnv`). 정하지 않으면 사용자의 방 파일에 쓴다.
  const isolated = `export MARU_ROOM_DB='${join(dataDir, 'rooms.sqlite')}'; echo isolated-$((1+1))`
  await run(page, isolated, 'isolated-2')
  await page.keyboard.type('"$MARU_CLI" claude monitor | cat &\n')
  await page.keyboard.type('sleep 1; maru room new design; maru room join design --as alice\n')
  const joining = 'CLAUDE_CODE_SESSION_ID=s1 maru room join design --as bob; echo joined-$((1+1))'
  await run(page, joining, 'joined-2')
  await run(page, 'maru room post design --as alice x', '"event":"room"')
  await expect(screen(page)).toShow('run `maru room read 1 --as=bob`')
  const started = '{"hook_event_name":"SessionStart","session_id":"s2"}'
  await run(page, `echo '${started}' | maru claude hook`, 'You are in AI Maru pty')
  await run(page, 'maru room post design --as alice y; echo posted-$((1+1))', 'posted-2')
  await expect(screen(page)).toShow(/bob\s+not notified/)
  expect((await screenText(screen(page))).split('"event":"room"')).toHaveLength(2)
  expect(existsSync(join(dataDir, 'rooms.sqlite'))).toBe(true)
})
