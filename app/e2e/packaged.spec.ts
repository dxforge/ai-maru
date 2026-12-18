import { FuseV1Options, FuseVersion, flipFuses, getCurrentFuseWire } from '@electron/fuses'
import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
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

// 로그인 키체인과 키체인 검색 목록을 건드리지 않게, 신뢰하지 않은 자체 서명 인증서를 임시 키체인에만 둔다.
function signingKeychain(dir: string, name: string): string {
  const path = (file: string): string => join(dir, file)
  const openssl = (...args: string[]): unknown =>
    execFileSync('/usr/bin/openssl', args, { stdio: 'pipe' })
  const security = (...args: string[]): unknown =>
    execFileSync('/usr/bin/security', args, { stdio: 'pipe' })
  const [key, cert, p12] = [path('key.pem'), path('cert.pem'), path('id.p12')]
  const keychain = path('signing.keychain-db')
  openssl(
    ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${name}`],
    ...['-addext', 'keyUsage=critical,digitalSignature'],
    ...['-addext', 'extendedKeyUsage=critical,codeSigning', '-keyout', key, '-out', cert]
  )
  openssl('pkcs12', '-export', '-inkey', key, '-in', cert, '-passout', 'pass:e2e', '-out', p12)
  security('create-keychain', '-p', 'e2e', keychain)
  security('unlock-keychain', '-p', 'e2e', keychain)
  security('import', p12, '-k', keychain, '-P', 'e2e', '-T', '/usr/bin/codesign')
  // 이 설정이 없으면 codesign 이 키를 쓸 때 macOS 가 창을 띄워 묻는다.
  security('set-key-partition-list', '-S', 'apple-tool:,apple:', '-s', '-k', 'e2e', keychain)
  return keychain
}

function designatedRequirement(app: string): string {
  return execFileSync('codesign', ['-d', '-r-', app], { encoding: 'utf8', stdio: 'pipe' }).trim()
}

// macOS 는 앱에 준 권한을 designated requirement 로 찾는다.
test('MARU_SIGN_IDENTITY 로 서명하면 내용이 다른 두 빌드의 designated requirement 가 같고, 없는 인증서면 빌드가 실패한다', async () => {
  test.setTimeout(300_000)
  const dir = mkdtempSync(join(tmpdir(), 'maru-sign-'))
  try {
    const keychain = signingKeychain(dir, 'Maru E2E Signing')
    const build = async (identity: string, version: string): Promise<string> => {
      const output = join(dir, version)
      await promisify(execFile)(
        join(__dirname, '../node_modules/.bin/electron-builder'),
        [
          `-c.directories.output=${output}`,
          `-c.extraMetadata.version=${version}`,
          '-c.npmRebuild=false'
        ],
        {
          cwd: join(__dirname, '..'),
          env: { ...process.env, CSC_KEYCHAIN: keychain, MARU_SIGN_IDENTITY: identity }
        }
      )
      return designatedRequirement(join(output, basename(join(built, '..')), basename(built)))
    }
    const [one, two, missing] = await Promise.allSettled([
      build('Maru E2E Signing', '0.0.1'),
      build('Maru E2E Signing', '0.0.2'),
      build('Maru E2E Missing', '0.0.3')
    ])
    const requirement = expect.stringMatching(
      /identifier "com\.dxforge\.ai-maru" and certificate leaf = H"[0-9a-f]{40}"/
    )
    expect(one).toEqual({ status: 'fulfilled', value: requirement })
    expect(two).toEqual(one)
    expect(missing).toMatchObject({
      status: 'rejected',
      reason: { stdout: expect.stringContaining('no identity found') }
    })
    expect(designatedRequirement(built)).toContain('cdhash')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
