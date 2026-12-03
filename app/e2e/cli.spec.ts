import { mkdirSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { appSocketPath } from '../src/main/pty'
import { DOM_RENDERER, expect, ptyDir, rows, screen, sockets, test } from './app'

test('터미널에서 maru ping 이 그 pty 의 id 를 돌려받고, 시스템·rc 가 PATH 에 넣는 디렉토리에 다른 maru 가 없으면 로그인 셸을 지나도 maru 는 이 빌드의 CLI 다', async ({
  launch,
  dataDir
}) => {
  const { app, page } = await launch()
  await page.keyboard.type('maru ping\n')
  await expect(screen(page)).toShow(/pong \(pty p-/)
  const [sock] = sockets(dataDir)
  await expect(screen(page)).toShow(`pong (pty ${basename(sock, '.sock')})`)
  const appPath = await app.evaluate(({ app }) => app.getAppPath())
  const bin = resolve(appPath, '../core/target/debug/maru')
  await page.keyboard.type(
    `test "$(command -v maru)" -ef '${bin}' && echo cli-$((1+1)) || echo cli-other\n`
  )
  await expect(screen(page)).toShow('cli-2')
})

test('앱 소켓을 열지 못해도 터미널은 뜨고, maru 는 앱에 닿지 않는다고 말한다', async ({
  launch,
  dataDir
}) => {
  mkdirSync(appSocketPath(ptyDir(dataDir)), { recursive: true })
  // 앱 소켓이 없으면 `maru pty read` 도 앱에 닿지 않으므로 DOM renderer 가 그린 행에서 읽는다.
  const { page } = await launch(DOM_RENDERER)
  await page.keyboard.type('maru ping; echo code-$?\n')
  await expect(rows(page)).toContainText('cannot reach the app')
  await expect(rows(page)).toContainText('code-1')
})
