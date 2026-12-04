import { FuseV1Options, FuseVersion, flipFuses, getCurrentFuseWire } from '@electron/fuses'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { STATE_VERSIONS } from '../src/shared/screen'
import { cellPlaces, expect, restartWith, screen, stubDialog, test, zshHome } from './app'

let built: string
let installed: string
let installDir: string

// 체크아웃 밖, 이름에 공백이 든 경로에서 띄워야 설치한 앱과 같은 조건이 된다.
test.beforeAll(async () => {
  built = process.env.MARU_PACKAGED_APP ?? ''
  if (!built) throw new Error('MARU_PACKAGED_APP is not set — run pnpm test:e2e:packaged')
  installDir = mkdtempSync(join(tmpdir(), 'maru-packaged-'))
  installed = join(installDir, basename(built))
  execFileSync('cp', ['-c', '-R', built, installed])
  // Playwright 는 `--inspect` 로 main 프로세스에 붙으므로, 사본에서만 그 fuse 를 켜고 다시 ad-hoc 서명한다.
  await flipFuses(installed, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: true,
    [FuseV1Options.EnableNodeCliInspectArguments]: true
  })
})

test.afterAll(() => {
  rmSync(installDir, { recursive: true, force: true })
})

function executable(): string {
  return join(installed, 'Contents/MacOS', basename(installed, '.app'))
}

// 앱 바이너리가 ELECTRON_RUN_AS_NODE 를 받아들이면 Node 로 떠서 Playwright 가 붙지 못한다.
test('체크아웃 밖에 둔 설치본이 ELECTRON_RUN_AS_NODE 를 줘도 AI Maru 로 떠 터미널을 열고, maru ping 이 앱에 닿는다', async ({
  launch
}) => {
  const { app, page } = await launch({ ELECTRON_RUN_AS_NODE: '1' }, executable())
  expect(await app.evaluate(({ app }) => app.getName())).toBe('AI Maru')
  await page.keyboard.type('maru ping\n')
  await expect(screen(page)).toShow(/pong \(pty p-/)
})

test('빌드한 앱은 Node 로 실행하는 경로를 끄고 app.asar 에서만 앱을 읽는다', async () => {
  const wire = await getCurrentFuseWire(built)
  const state = (fuse: FuseV1Options): string => String.fromCharCode(wire[fuse]!)
  expect({
    runAsNode: state(FuseV1Options.RunAsNode),
    nodeOptions: state(FuseV1Options.EnableNodeOptionsEnvironmentVariable),
    inspect: state(FuseV1Options.EnableNodeCliInspectArguments),
    onlyAsar: state(FuseV1Options.OnlyLoadAppFromAsar)
  }).toEqual({ runAsNode: '0', nodeOptions: '0', inspect: '0', onlyAsar: '1' })
})

test('설치본의 터미널에서 maru 는 번들 안의 CLI 다', async ({ launch }) => {
  const { page } = await launch({}, executable())
  const bin = join(installed, 'Contents/Resources/bin/maru')
  await page.keyboard.type(
    `test "$(command -v maru)" -ef '${bin}' && echo cli-$((1+1)) || echo cli-other\n`
  )
  await expect(screen(page)).toShow('cli-2')
})

test('설치본의 터미널에서 MARU_CLI·MARU_CLAUDE_PLUGIN 은 번들 안을 가리키고, plugin 에 MCP 서버 설정이 있다', async ({
  launch
}) => {
  const { page } = await launch({}, executable())
  const bin = join(installed, 'Contents/Resources/bin/maru')
  const hooks = join(installed, 'Contents/Resources/claude-plugin/hooks/hooks.json')
  // plugin 의 MCP 서버 설정은 이름이 `.` 로 시작해도 설치본에 실려야 한다.
  await page.keyboard.type(
    `test "$MARU_CLI" -ef '${bin}' && test "$MARU_CLAUDE_PLUGIN/hooks/hooks.json" -ef '${hooks}' && test -f "$MARU_CLAUDE_PLUGIN/.mcp.json" && echo plugin-$((1+1)) || echo plugin-other\n`
  )
  await expect(screen(page)).toShow('plugin-2')
})

test('설치본의 zsh 터미널에서 claude 는 번들 안의 실행할 수 있는 shim 이다', async ({
  launch,
  dataDir
}) => {
  const { page } = await launch({ SHELL: '/bin/zsh', HOME: zshHome(dataDir) }, executable())
  const shim = join(installed, 'Contents/Resources/bin/claude')
  await page.keyboard.type(
    `test "$(whence -p claude)" -ef '${shim}' && test -x '${shim}' && echo shim-$((1+1)) || echo shim-other\n`
  )
  await expect(screen(page)).toShow('shim-2')
})

test('설치본의 zsh 에서 cell 이름이 cd 를 따른다', async ({ launch, dataDir }) => {
  const home = zshHome(dataDir, 'proj')
  const { page } = await launch({ SHELL: '/bin/zsh', HOME: home }, executable())
  await expect(cellPlaces(page)).toHaveText(['~'])
  await page.keyboard.type('cd proj\n')
  await expect(cellPlaces(page)).toHaveText(['proj'])
})

test('설치본에 상태 파일의 형식 버전이 실리고, 같은 빌드로의 재시작은 묻지 않는다', async ({
  launch
}) => {
  const file = join(installed, 'Contents/Resources/state-versions.json')
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(STATE_VERSIONS)
  const { app, page } = await launch({}, executable())
  await page.keyboard.type('echo up-$((1+1))\n')
  await expect(screen(page)).toShow('up-2')
  // 물으면 Cancel 로 답해 앱이 남고, 아래 restartWith 가 창이 닫히기를 기다리다 실패한다.
  await stubDialog(app, 1)
  await restartWith(app)
})
