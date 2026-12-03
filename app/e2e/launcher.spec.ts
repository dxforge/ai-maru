import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import {
  activeHeader,
  activePane,
  activeTerminal,
  cellGroups,
  cellItems,
  cli,
  clickMenu,
  dialogCalls,
  DOM_RENDERER,
  expect,
  openPalette,
  paneRows,
  panes,
  programStatus,
  restartWith,
  rows,
  run,
  screen,
  stubDialog,
  test,
  workspaceNames,
  writeConfig,
  zshHome,
  type Launched
} from './app'

function launcher(page: Page) {
  return page.locator('.palette.launcher')
}

function items(page: Page) {
  return launcher(page).locator('.item')
}

function query(page: Page) {
  return launcher(page).locator('.query')
}

/** 행의 글자. 최근 목록의 행에는 지우기 버튼의 아이콘 글자가 함께 들어 있어 행 대신 이것으로 잰다. */
function labels(page: Page) {
  return launcher(page).locator('.item .path')
}

function selected(page: Page) {
  return launcher(page).locator('.item.selected .path')
}

function section(page: Page) {
  return launcher(page).locator('.section')
}

async function toCommands(page: Page, label: string): Promise<void> {
  await page.keyboard.press('Enter')
  await expect(section(page).locator('.path')).toHaveText(label)
}

async function delayHandler(app: ElectronApplication, channel: string, ms = 800): Promise<void> {
  await app.evaluate(
    ({ ipcMain }, [channel, ms]) => {
      type Handler = (...args: unknown[]) => unknown
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers
      const original = handlers.get(channel)!
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, async (...args) => {
        await new Promise((r) => setTimeout(r, ms))
        return original(...args)
      })
    },
    [channel, ms] as const
  )
}

function writeLauncherState(dataDir: string, recent: string[], command: string): void {
  writeFileSync(join(dataDir, 'launcher.json'), JSON.stringify({ recent, command }))
}

async function finish(page: Page): Promise<void> {
  await page.keyboard.type('0\n')
  await expect(cellItems(page)).toHaveCount(1)
}

async function openLauncher({ app, page }: Launched): Promise<void> {
  await clickMenu(app, 'launcher')
  await expect(query(page)).toBeFocused()
}

function tool(dataDir: string): string {
  const bin = join(dataDir, 'tool')
  writeFileSync(bin, '#!/bin/sh\necho "$1-ran-in-$(pwd -P)"\nread code\nexit "$code"\n')
  chmodSync(bin, 0o755)
  return bin
}

function useTool(dataDir: string, config = ''): [string, string] {
  const bin = tool(dataDir)
  const commands: [string, string] = [`${bin} A`, `${bin} B`]
  writeConfig(dataDir, `${config}[launcher]\ncommands = ${JSON.stringify(commands)}\n`)
  return commands
}

type FakeClaude = { fake: string; env: Record<string, string>; signal(s: NodeJS.Signals): void }

function fakeClaude(dataDir: string): FakeClaude {
  const bin = join(dataDir, 'fakebin')
  mkdirSync(bin)
  const fake = join(bin, 'claude')
  const pidFile = join(dataDir, 'claude.pid')
  writeFileSync(
    fake,
    `#!/bin/sh\necho $$ > '${pidFile}'\n${programStatus('working')}exec sleep 60\n`,
    { mode: 0o755 }
  )
  writeConfig(dataDir, `[launcher]\ncommands = ["claude", "${fake}"]\n`)
  return {
    fake,
    env: { SHELL: '/bin/zsh', HOME: zshHome(dataDir), PATH: `${bin}:${process.env.PATH}` },
    signal(s) {
      process.kill(Number(readFileSync(pidFile, 'utf8')), s)
      rmSync(pidFile)
    }
  }
}

async function launchFake(launched: Launched, { fake }: FakeClaude, dir: string): Promise<void> {
  const { page } = launched
  await openLauncher(launched)
  await page.keyboard.type(dir)
  await toCommands(page, dir)
  await page.keyboard.type('fakebin')
  await expect(labels(page)).toHaveText([fake])
  await page.keyboard.press('Enter')
  await expect(launcher(page)).toHaveCount(0)
  await expect(activeHeader(page)).toHaveClass(/working/)
}

function project(dataDir: string, name: string): string {
  const dir = join(dataDir, name)
  mkdirSync(dir, { recursive: true })
  return realpathSync(dir)
}

async function launchAt(launched: Launched, dir: string, key = 'Enter'): Promise<void> {
  await openLauncher(launched)
  await launched.page.keyboard.type(dir)
  await toCommands(launched.page, dir)
  await launched.page.keyboard.press(key)
  await expect(launcher(launched.page)).toHaveCount(0)
  await activeTerminal(launched.page)
}

test('File 메뉴와 팔레트의 Open Launcher 가 런처를 열고, Esc 로 닫으면 키는 터미널로 간다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched

  await test.step('File 메뉴와 팔레트의 Open Launcher 가 런처를 열고, Esc 로 닫으면 키는 터미널로 간다', async () => {
    await openLauncher(launched)
    await page.keyboard.press('Escape')
    await expect(launcher(page)).toHaveCount(0)
    await run(page, 'echo back-$((1+1))', 'back-2')

    await openPalette(launched)
    await page.keyboard.type('launcher')
    await page.keyboard.press('Enter')
    await expect(page.locator('.palette:not(.launcher)')).toHaveCount(0)
    await expect(query(page)).toBeFocused()
  })

  await test.step('최근 목록이 비었으면 그렇다고 보이고, 입력이 경로가 아니면 Enter 는 아무것도 띄우지 않는다', async () => {
    await expect(launcher(page)).toContainText('No recent directories')
    await page.keyboard.type('anything')
    await page.keyboard.press('Enter')
    await expect(launcher(page)).toBeVisible()
    await expect(cellItems(page)).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(launcher(page)).toHaveCount(0)
  })

  await test.step('런처가 열린 채 메뉴의 다른 명령을 부르면 런처가 닫히고, 팔레트를 부르면 런처 대신 팔레트가 뜬다', async () => {
    await openLauncher(launched)
    await clickMenu(app, 'new-workspace')
    await expect(launcher(page)).toHaveCount(0)
    await expect(cellItems(page)).toHaveCount(2)

    await openLauncher(launched)
    await openPalette(launched)
    await expect(launcher(page)).toHaveCount(0)
  })
})

test('Enter 는 고른 디렉토리에서 명령을 새 workspace 에 띄우고, 명령이 0 으로 끝나면 pane·cell·workspace 가 닫힌다. ⌘Enter 는 지금 workspace 의 고른 cell 바로 뒤에 새 cell 로 띄운다', async ({
  launch,
  dataDir
}) => {
  useTool(dataDir)
  const dir = project(dataDir, 'proj-a')
  const launched = await launch()
  const { app, page } = launched

  await test.step('Enter 는 고른 디렉토리에서 명령을 새 workspace 에 띄우고, 명령이 0 으로 끝나면 pane·cell·workspace 가 닫힌다', async () => {
    await launchAt(launched, dir)
    await expect(cellItems(page)).toHaveCount(2)
    await expect(workspaceNames(page)).toHaveCount(2)
    await expect(cellGroups(page).nth(1)).toHaveClass(/selected/)
    await expect(screen(page)).toShow(`A-ran-in-${dir}`)

    await finish(page)
    await expect(workspaceNames(page)).toHaveCount(1)
    await run(page, 'echo left-$((1+1))', 'left-2')
  })

  await test.step('⌘Enter 는 지금 workspace 의 고른 cell 바로 뒤에 새 cell 로 띄운다', async () => {
    await clickMenu(app, 'new-cell')
    await expect(cellItems(page)).toHaveCount(2)
    await clickMenu(app, 'previous-cell')
    await expect(cellGroups(page).nth(0)).toHaveClass(/selected/)

    await launchAt(launched, dir, 'Meta+Enter')
    await expect(cellItems(page)).toHaveCount(3)
    await expect(workspaceNames(page)).toHaveCount(1)
    await expect(cellGroups(page).nth(1)).toHaveClass(/selected/)
    await expect(screen(page)).toShow(`A-ran-in-${dir}`)
  })
})

test('명령이 0 이 아닌 코드로 끝나면 pane 이 화면을 남긴 채 종료 코드를 보이고, ⌘W 는 묻지 않고 닫는다', async ({
  launch,
  dataDir
}) => {
  useTool(dataDir)
  const dir = project(dataDir, 'proj-a')
  const launched = await launch(DOM_RENDERER)
  const { app, page } = launched
  await launchAt(launched, dir)
  await expect(rows(page)).toContainText('A-ran-in-')
  await page.keyboard.type('3\n')
  await expect(rows(page)).toContainText('[exited with code 3]')
  await expect(rows(page)).toContainText(`A-ran-in-${dir}`)
  await expect(cellItems(page)).toHaveCount(2)
  await expect(activeHeader(page).locator('.command-tail')).toHaveText('3')
  await expect(activeHeader(page)).toHaveClass(/command-failed/)

  await stubDialog(app, 1)
  await clickMenu(app, 'close-pane')
  await expect(cellItems(page)).toHaveCount(1)
  expect(await dialogCalls(app)).toEqual([])
})

test('끝난 채 남은 pane 의 pty 는 maru pty list 의 EXIT 에 종료 코드가 찍히고, maru pty send 는 끝났다며 실패하고, maru pty kill 은 그 pane 을 닫는다. 도는 keep pane 도 maru pty kill 이 묻지 않고 닫고, 끝난 keep pane 은 maru pane close 로도 닫는다', async ({
  launch,
  dataDir
}) => {
  useTool(dataDir)
  const dir = project(dataDir, 'proj-a')
  const launched = await launch(DOM_RENDERER)
  const { app, page } = launched
  await stubDialog(app, 1)
  await expect(activePane(page)).toHaveAttribute('data-pty', /^p-/)
  const first = (await activePane(page).getAttribute('data-pty'))!
  await launchAt(launched, dir)
  await expect(rows(page)).toContainText('A-ran-in-')
  const kept = (await activePane(page).getAttribute('data-pty'))!
  await page.keyboard.type('3\n')
  await expect(rows(page)).toContainText('[exited with code 3]')

  const exitOf = async (): Promise<string | undefined> =>
    (await cli(dataDir, first, ['pty', 'list']))
      .split('\n')
      .find((l) => l.startsWith(`${kept}\t`))
      ?.split('\t')[5]
  await expect.poll(exitOf).toBe('3')
  const sent = await cli(dataDir, first, ['pty', 'send', kept, 'x']).then(
    () => '',
    (e: { stderr: string }) => e.stderr
  )
  expect(sent).toContain(`pty ${kept} has exited`)
  await cli(dataDir, first, ['pty', 'kill', kept])
  await expect(cellItems(page)).toHaveCount(1)

  // 도는 keep pane 도 `pty kill` 은 묻지 않고 닫는다.
  await launchAt(launched, dir)
  await expect(rows(page)).toContainText('A-ran-in-')
  const running = (await activePane(page).getAttribute('data-pty'))!
  await cli(dataDir, first, ['pty', 'kill', running])
  await expect(cellItems(page)).toHaveCount(1)
  expect(await dialogCalls(app)).toEqual([])

  // 끝난 채 남은 keep pane 은 `pane close` 로도 닫는다.
  await launchAt(launched, dir)
  await expect(rows(page)).toContainText('A-ran-in-')
  const ended = (await activePane(page).getAttribute('data-pty'))!
  await page.keyboard.type('3\n')
  await expect(rows(page)).toContainText('[exited with code 3]')
  const pane = (await cli(dataDir, first, ['pane', 'list']))
    .split('\n')
    .map((l) => l.split('\t'))
    .find((c) => c[1] === ended)?.[0]
  expect(pane).toMatch(/^n-[0-9a-f]{8}$/)
  await cli(dataDir, first, ['pane', 'close', pane!])
  await expect(cellItems(page)).toHaveCount(1)
})

test('런처로 띄운 claude 가 working 을 알린 뒤 SIGKILL 로 끝나면 Working 이 사라지고 끝난 시그널을 보인다', async ({
  launch,
  dataDir
}) => {
  const claude = fakeClaude(dataDir)
  const dir = project(dataDir, 'proj-a')
  const launched = await launch({ ...DOM_RENDERER, ...claude.env })
  const { page } = launched
  // `claude` 는 PATH 의 shim 을 거치고, 경로로 고른 명령은 거치지 않는다. 둘 다 zsh 가 exec 하므로 셸이 시그널로 끝난다.
  for (const start of [() => launchAt(launched, dir), () => launchFake(launched, claude, dir)]) {
    await start()
    await expect(activeHeader(page)).toHaveClass(/working/)
    await expect(paneRows(page)).toHaveClass(/working/)
    claude.signal('SIGKILL')
    await expect(rows(page)).toContainText('[exited with signal 9]')
    await expect(activeHeader(page)).not.toHaveClass(/working/)
    await expect(activeHeader(page)).toHaveClass(/command-failed/)
    await expect(paneRows(page)).toHaveCount(0)
  }
})

test('커서를 그린 내용 위에 두고 끝난 명령의 종료 코드는 그 내용을 덮지 않고 마지막 줄 아래에 쓴다. PATH 에 없는 명령은 셸의 오류와 종료 코드 127 을 남긴다', async ({
  launch,
  dataDir
}) => {
  const bin = join(dataDir, 'tui')
  writeFileSync(bin, "#!/bin/sh\nprintf 'top\\ninput\\nstatus-bar\\n\\033[2A'\nexit 3\n")
  chmodSync(bin, 0o755)
  writeConfig(dataDir, `[launcher]\ncommands = ["${bin}", "no-such-command-xyz"]\n`)
  const dir = project(dataDir, 'proj-a')
  const launched = await launch(DOM_RENDERER)
  const { page } = launched

  await test.step('커서를 그린 내용 위에 두고 끝난 명령의 종료 코드는 그 내용을 덮지 않고 마지막 줄 아래에 쓴다', async () => {
    await launchAt(launched, dir)
    await expect(rows(page)).toContainText('[exited with code 3]')
    const lines = (await rows(page).innerText()).split('\n').map((l) => l.trim())
    const status = lines.indexOf('status-bar')
    expect(status).toBeGreaterThan(lines.indexOf('input'))
    expect(lines.indexOf('[exited with code 3]')).toBe(status + 1)
  })

  await test.step('PATH 에 없는 명령은 셸의 오류와 종료 코드 127 을 남긴다', async () => {
    await openLauncher(launched)
    await page.keyboard.type(dir)
    await toCommands(page, dir)
    await page.keyboard.type('no-such')
    await expect(labels(page)).toHaveText(['no-such-command-xyz'])
    await page.keyboard.press('Enter')
    await expect(launcher(page)).toHaveCount(0)
    await expect(rows(page)).toContainText('[exited with code 127]')
    await expect(rows(page)).toContainText('no-such-command-xyz')
    await expect(cellItems(page)).toHaveCount(3)
  })
})

test('최근 목록은 런처로 연 디렉토리를 최근 순으로 보이고, 친 단어로 거르며, ⇧⌘⌫ 로 지운 행은 다시 띄워도 없다', async ({
  launch,
  dataDir
}) => {
  useTool(dataDir)
  const a = project(dataDir, 'proj-a')
  const b = project(dataDir, 'proj-b')
  const first = await launch()
  await launchAt(first, a)
  await finish(first.page)
  await launchAt(first, b)
  await finish(first.page)

  await openLauncher(first)
  await expect(section(first.page)).toHaveText('Recent')
  await expect(labels(first.page)).toHaveText([b, a])
  await first.page.keyboard.type('PROJ-A')
  await expect(labels(first.page)).toHaveText([a])
  await first.page.keyboard.press('Shift+Meta+Backspace')
  await expect(items(first.page)).toHaveCount(0)
  await expect(query(first.page)).toHaveValue('PROJ-A')
  await expect(launcher(first.page)).toContainText('No matching directories')
  await first.app.close()

  const again = await launch()
  await openLauncher(again)
  await expect(labels(again.page)).toHaveText([b])
})

test('/ 로 시작한 입력은 하위 디렉토리를 후보로 보이고, → 는 고른 후보로 한 단계 들어간다. Tab 은 고른 후보를 입력에 채우고 / 를 붙이며, / 로 끝난 경로에서 Enter 는 후보가 아니라 친 디렉토리를 고른다', async ({
  launch,
  dataDir
}) => {
  useTool(dataDir)
  const tree = project(dataDir, 'tree')
  for (const name of ['alpha', 'Beta', '.hidden', 'alpha/inner']) mkdirSync(join(tree, name))
  writeFileSync(join(tree, 'file'), '')
  const launched = await launch()
  const { page } = launched

  await test.step('Tab 은 고른 후보를 입력에 채우고 / 를 붙이며, / 로 끝난 경로에서 Enter 는 후보가 아니라 친 디렉토리를 고른다', async () => {
    await openLauncher(launched)
    await page.keyboard.type(`${tree}/al`)
    await expect(labels(page)).toHaveText([`${tree}/alpha`])
    await page.keyboard.press('Tab')
    await expect(query(page)).toHaveValue(`${tree}/alpha/`)
    await expect(labels(page)).toHaveText([`${tree}/alpha/inner`])
    await expect(launcher(page).locator('.item.selected')).toHaveCount(0)
    await toCommands(page, `${tree}/alpha`)
    await page.keyboard.press('Enter')
    await expect(launcher(page)).toHaveCount(0)
    await activeTerminal(page)
    await expect(screen(page)).toShow(`A-ran-in-${tree}/alpha`)
    await expect(screen(page)).not.toShow(`A-ran-in-${tree}/alpha/inner`)
  })

  await test.step('/ 로 시작한 입력은 하위 디렉토리를 후보로 보이고, → 는 고른 후보로 한 단계 들어간다', async () => {
    await openLauncher(launched)
    await page.keyboard.type(`${tree}/`)
    await expect(labels(page)).toHaveText([`${tree}/alpha`, `${tree}/Beta`])
    await page.keyboard.type('al')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowRight')
    await expect(query(page)).toHaveValue(`${tree}/al`)
    await page.keyboard.press('ArrowRight')
    await expect(query(page)).toHaveValue(`${tree}/alpha/`)
    await expect(labels(page)).toHaveText([`${tree}/alpha/inner`])

    await page.keyboard.press('Meta+Backspace')
    await expect(query(page)).toHaveValue('')

    await page.keyboard.type(`${tree}/alpha/in`)
    await expect(section(page)).toHaveText('Open directory')
    await toCommands(page, `${tree}/alpha/inner`)
    await page.keyboard.press('Enter')
    await expect(launcher(page)).toHaveCount(0)
    await activeTerminal(page)
    await expect(screen(page)).toShow(`A-ran-in-${tree}/alpha/inner`)
  })
})

test('후보가 오기 전에 누른 Enter 는 후보를 기다려 고른 후보의 명령 단계로 가고, 그 사이 한 번 더 누른 Enter 는 띄우지 않는다', async ({
  launch,
  dataDir
}) => {
  useTool(dataDir)
  const tree = project(dataDir, 'tree')
  mkdirSync(join(tree, 'alpha'))
  const launched = await launch()
  const { app, page } = launched
  await delayHandler(app, 'launcher:dirs')
  await openLauncher(launched)
  await page.keyboard.type(`${tree}/al`)
  await page.keyboard.press('Enter')
  await toCommands(page, `${tree}/alpha`)
  await expect(cellItems(page)).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(launcher(page)).toHaveCount(0)
  await activeTerminal(page)
  await expect(screen(page)).toShow(`A-ran-in-${tree}/alpha`)
})

test('~ 로 시작한 입력은 홈 아래의 디렉토리를 ~ 로 줄여 보이고, 연 디렉토리도 목록에 ~ 로 보인다', async ({
  launch,
  dataDir
}) => {
  useTool(dataDir)
  const home = project(dataDir, 'home')
  mkdirSync(join(home, 'code'))
  const launched = await launch({ HOME: home })
  const { page } = launched
  await openLauncher(launched)
  await page.keyboard.type('~/c')
  await expect(labels(page)).toHaveText(['~/code'])
  await toCommands(page, '~/code')
  await page.keyboard.press('Enter')
  await activeTerminal(page)
  await expect(screen(page)).toShow(`A-ran-in-${home}/code`)
  await finish(page)

  await openLauncher(launched)
  await expect(labels(page)).toHaveText(['~/code'])
})

test('없는 디렉토리는 띄우지 않고 런처 안에 이유를 보이며, 최근 목록의 행은 지우지 않는다', async ({
  launch,
  dataDir
}) => {
  useTool(dataDir)
  const gone = project(dataDir, 'gone')
  const launched = await launch()
  const { page } = launched
  await launchAt(launched, gone)
  await finish(page)
  rmSync(gone, { recursive: true })

  await openLauncher(launched)
  await expect(labels(page)).toHaveText([gone])
  await toCommands(page, gone)
  await page.keyboard.press('Enter')
  await expect(launcher(page).locator('.problem')).toHaveText(`No such directory: ${gone}`)
  await expect(cellItems(page)).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(labels(page)).toHaveText([gone])
})

test('명령 단계는 명령 뒤에 shell 을 붙여 보이고, 마지막으로 띄운 명령을 다음에 열 때와 재시작 뒤에도 먼저 고른다', async ({
  launch,
  dataDir
}) => {
  const [a, b] = useTool(dataDir)
  const dir = project(dataDir, 'proj-a')
  const first = await launch()
  const { app, page } = first
  await openLauncher(first)
  await page.keyboard.type(dir)
  await toCommands(page, dir)
  await expect(labels(page)).toHaveText([a, b, 'shell'])
  await expect(selected(page)).toHaveText(a)
  await page.keyboard.press('ArrowDown')
  await expect(selected(page)).toHaveText(b)
  await page.keyboard.press('Enter')
  await activeTerminal(page)
  await expect(screen(page)).toShow(`B-ran-in-${dir}`)

  await openLauncher(first)
  await page.keyboard.type(dir)
  await toCommands(page, dir)
  await expect(selected(page)).toHaveText(b)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await restartWith(app)

  const again = await launch()
  await openLauncher(again)
  await again.page.keyboard.type(dir)
  await toCommands(again.page, dir)
  await expect(selected(again.page)).toHaveText(b)
})

test('shell 은 명령 없이 고른 디렉토리에서 셸을 열고, 다음에 열 때 먼저 고른다', async ({
  launch,
  dataDir
}) => {
  useTool(dataDir)
  const dir = project(dataDir, 'proj-a')
  const launched = await launch()
  const { page } = launched
  await openLauncher(launched)
  await page.keyboard.type(dir)
  await toCommands(page, dir)
  await page.keyboard.type('shell')
  await expect(labels(page)).toHaveText(['shell'])
  await page.keyboard.press('Enter')
  await activeTerminal(page)
  await expect(workspaceNames(page)).toHaveCount(2)
  await run(page, 'echo at-$(pwd -P)', `at-${dir}`)

  await openLauncher(launched)
  await page.keyboard.type(dir)
  await toCommands(page, dir)
  await expect(selected(page)).toHaveText('shell')
})

test('명령 단계에서 Esc 나 입력이 빈 채 누른 ⌫ 는 디렉토리 단계로 돌아가고, 치던 입력을 되살린다. 명령 단계의 헤더는 ⌘ 를 누르고 있는 동안 New Workspace 대신 New Cell 을 보인다', async ({
  launch,
  dataDir
}) => {
  useTool(dataDir)
  const dir = project(dataDir, 'proj-a')
  const launched = await launch()
  const { page } = launched

  await test.step('명령 단계에서 Esc 나 입력이 빈 채 누른 ⌫ 는 디렉토리 단계로 돌아가고, 치던 입력을 되살린다', async () => {
    await openLauncher(launched)
    await page.keyboard.type(dir)
    await toCommands(page, dir)
    await expect(query(page)).toHaveValue('')
    await page.keyboard.press('Escape')
    await expect(query(page)).toHaveValue(dir)
    await expect(section(page)).toHaveText('Open directory')

    await toCommands(page, dir)
    await page.keyboard.type('x')
    await page.keyboard.press('Backspace')
    await expect(section(page).locator('.path')).toHaveText(dir)
    await page.keyboard.press('Backspace')
    await expect(query(page)).toHaveValue(dir)
    await page.keyboard.press('Escape')
    await expect(launcher(page)).toHaveCount(0)
  })

  await test.step('명령 단계의 헤더는 ⌘ 를 누르고 있는 동안 New Workspace 대신 New Cell 을 보인다', async () => {
    await openLauncher(launched)
    await expect(section(page).locator('.where')).toHaveCount(0)
    await page.keyboard.type(dir)
    await toCommands(page, dir)
    const where = section(page).locator('.where')
    await expect(where).toHaveText('New Workspace')
    await page.keyboard.down('Meta')
    await expect(where).toHaveText('New Cell')
    await page.keyboard.up('Meta')
    await expect(where).toHaveText('New Workspace')
  })
})

test('재시작 뒤에도 실패한 채 남긴 pane 은 화면과 종료 코드를 보이고, 런처의 목록이 남는다', async ({
  launch,
  dataDir
}) => {
  useTool(dataDir)
  const dir = project(dataDir, 'proj-a')
  const first = await launch(DOM_RENDERER)
  await launchAt(first, dir)
  await first.page.keyboard.type('4\n')
  await expect(rows(first.page)).toContainText('[exited with code 4]')
  await restartWith(first.app)

  const again = await launch(DOM_RENDERER)
  const { app, page } = again
  await expect(cellItems(page)).toHaveCount(2)
  const kept = panes(page).filter({ hasText: '[exited with code 4]' })
  await cellItems(page).nth(1).click()
  await expect(kept).toContainText(`A-ran-in-${dir}`)
  await expect(activeHeader(page).locator('.command-tail')).toHaveText('4')

  await openLauncher(again)
  await expect(labels(page)).toHaveText([dir])
  await page.keyboard.press('Escape')
  await stubDialog(app, 1)
  await clickMenu(app, 'close-pane')
  await expect(cellItems(page)).toHaveCount(1)
  expect(await dialogCalls(app)).toEqual([])
})

test('config.toml 의 launcher.commands 를 고치면 열린 런처의 명령도 바뀐다', async ({
  launch,
  dataDir
}) => {
  writeConfig(dataDir, '[launcher]\ncommands = ["first", "second"]\n')
  const dir = project(dataDir, 'proj-a')
  const launched = await launch()
  const { page } = launched
  await openLauncher(launched)
  await page.keyboard.type(dir)
  await toCommands(page, dir)
  await expect(labels(page)).toHaveText(['first', 'second', 'shell'])
  writeConfig(dataDir, '[launcher]\ncommands = ["third"]\n')
  await expect(labels(page)).toHaveText(['third', 'shell'])
  await expect(selected(page)).toHaveText('third')
})

test('런처가 아래일 때도 행은 위에서 아래로 놓이고 ArrowDown 으로 다음 행을 고르며, 한글을 조합하는 중의 Enter 는 띄우지 않는다', async ({
  launch,
  dataDir
}) => {
  const [a] = useTool(dataDir, '[layout]\npalette = "bottom"\n')
  const first = project(dataDir, 'proj-a')
  const second = project(dataDir, 'proj-b')
  writeLauncherState(dataDir, [first, second], a)
  const launched = await launch()
  const { page } = launched
  await openLauncher(launched)
  await expect(labels(page)).toHaveText([first, second])
  await expect(items(page).nth(0)).toHaveClass(/selected/)
  const [y0, y1] = await items(page).evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().y)
  )
  expect(y0).toBeLessThan(y1)
  const sectionY = (await section(page).boundingBox())!.y
  expect(sectionY).toBeLessThan(y0)
  await page.keyboard.press('ArrowDown')
  await expect(items(page).nth(1)).toHaveClass(/selected/)

  await query(page).dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(launcher(page)).toBeVisible()
  await expect(cellItems(page)).toHaveCount(1)

  await toCommands(page, second)
  await page.keyboard.press('Enter')
  await activeTerminal(page)
  await expect(screen(page)).toShow(`A-ran-in-${second}`)
})

test('디렉토리 행을 누르면 명령 단계로 가고, 명령 행을 누르면 새 workspace 에, ⌘ 를 누른 채 누르면 지금 workspace 의 새 cell 에 띄운다. 최근 목록 행에 마우스를 올리면 나오는 × 는 띄우지 않고 그 행을 지운다', async ({
  launch,
  dataDir
}) => {
  const [a] = useTool(dataDir)
  const first = project(dataDir, 'proj-a')
  const second = project(dataDir, 'proj-b')
  writeLauncherState(dataDir, [first, second], a)
  const launched = await launch()
  const { page } = launched

  await test.step('디렉토리 행을 누르면 명령 단계로 가고, 명령 행을 누르면 새 workspace 에, ⌘ 를 누른 채 누르면 지금 workspace 의 새 cell 에 띄운다', async () => {
    await openLauncher(launched)
    await items(page).nth(1).click()
    await expect(section(page).locator('.path')).toHaveText(second)
    await items(page).nth(0).click()
    await activeTerminal(page)
    await expect(workspaceNames(page)).toHaveCount(2)
    await expect(screen(page)).toShow(`A-ran-in-${second}`)
    await finish(page)

    await openLauncher(launched)
    await expect(labels(page)).toHaveText([second, first])
    await items(page).nth(1).click()
    await expect(section(page).locator('.path')).toHaveText(first)
    await items(page)
      .nth(0)
      .click({ modifiers: ['Meta'] })
    await activeTerminal(page)
    await expect(cellItems(page)).toHaveCount(2)
    await expect(workspaceNames(page)).toHaveCount(1)
    await expect(screen(page)).toShow(`A-ran-in-${first}`)
  })

  await test.step('최근 목록 행에 마우스를 올리면 나오는 × 는 띄우지 않고 그 행을 지운다', async () => {
    await page.mouse.move(0, 0)
    await openLauncher(launched)
    await expect(labels(page)).toHaveText([first, second])
    const remove = items(page).nth(1).locator('.remove')
    await expect(remove).toBeHidden()
    await items(page).nth(1).hover()
    await remove.click()
    await expect(labels(page)).toHaveText([first])
    await expect(section(page)).toHaveText('Recent')
    await expect(query(page)).toBeFocused()
    await expect(cellItems(page)).toHaveCount(2)
  })
})

test('최근 목록이 오기 전에 누른 Enter 는 목록과 기억한 명령을 기다려 맨 앞 디렉토리의 명령 단계로 간다', async ({
  launch,
  dataDir
}) => {
  const [, b] = useTool(dataDir)
  const dir = project(dataDir, 'proj-a')
  writeLauncherState(dataDir, [dir], b)
  const launched = await launch()
  await delayHandler(launched.app, 'launcher:read')
  await openLauncher(launched)
  await toCommands(launched.page, dir)
  await expect(selected(launched.page)).toHaveText(b)
  await launched.page.keyboard.press('Enter')
  await expect(launcher(launched.page)).toHaveCount(0)
  await activeTerminal(launched.page)
  await expect(screen(launched.page)).toShow(`B-ran-in-${dir}`)
})
