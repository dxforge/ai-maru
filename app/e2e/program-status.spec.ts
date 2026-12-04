import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import {
  activeHeader,
  clickMenu,
  expect,
  focusPane,
  hoverCard,
  inProgram,
  newWorkspace,
  paneRows,
  panes,
  programStatus as status,
  run,
  shellRows,
  shellValue,
  split,
  test,
  typesInto,
  cellGroups as groups,
  windowLosesFocus,
  writeConfig,
  zshHome
} from './app'
import { DEFAULT_NOTIFICATION } from '../src/renderer/src/config/notification'

const SEEN_MS = DEFAULT_NOTIFICATION.seenMs!

/** 보고 있는 pane 에 쓴 done 이 바로 idle 로 바뀌지 않게 한다. done 을 보이는 것을 재는 테스트가 쓴다. */
function keepDone(dataDir: string): void {
  writeConfig(dataDir, '[notification]\nseen-ms = false\n')
}

test('claude 가 clear 를 보내지 못하고 죽어도 foreground 가 셸로 돌아오면 상태가 사라진다', async ({
  launch,
  dataDir
}) => {
  const home = zshHome(dataDir)
  const bin = join(dataDir, 'fakebin')
  mkdirSync(bin)
  const pidFile = join(dataDir, 'claude.pid')
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh\necho $$ > '${pidFile}'\n${status('idle')}sleep 60\n`,
    { mode: 0o755 }
  )
  const { page } = await launch({
    SHELL: '/bin/zsh',
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`
  })
  await page.keyboard.type('claude\n')
  await expect(paneRows(page)).toHaveClass(/idle/)

  process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL')

  await expect(paneRows(page)).toHaveCount(0)
  await expect(activeHeader(page).locator('.claude-icon')).toHaveCount(0)
})

test('claude 가 clear 없이 끝나면 maru status 로 쓴 하위 레코드도 함께 지운다', async ({
  launch,
  dataDir
}) => {
  const home = zshHome(dataDir)
  const bin = join(dataDir, 'fakebin')
  mkdirSync(bin)
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh\nprintf '\\033]7501;state=done:app=claude-code\\033\\\\'\n"$MARU_CLI" status put blocked --id ask --kind question\nsleep 2\n`,
    { mode: 0o755 }
  )
  const { page } = await launch({
    SHELL: '/bin/zsh',
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`
  })
  await page.keyboard.type('claude\n')
  await expect(paneRows(page)).toHaveClass(/blocked/)

  await expect(paneRows(page)).toHaveCount(0)
  await expect(activeHeader(page).locator('.claude-icon')).toHaveCount(0)
})

test('OSC 7501 보고가 오면 사이드바의 pane 줄과 pane 헤더의 상태가 바뀌고, clear 로 사라진다', async ({
  launch,
  dataDir
}) => {
  keepDone(dataDir)
  const { page } = await launch()
  await expect(paneRows(page)).toHaveCount(0)
  await page.keyboard.type(status('working'))
  await expect(paneRows(page)).toHaveClass(/working/)
  await expect(paneRows(page).locator('.title')).toHaveText('Claude')
  await expect((await hoverCard(page, paneRows(page))).locator('.head .icon')).toHaveClass(
    /working/
  )
  await expect(activeHeader(page).locator('.status-icon')).toHaveAttribute(
    'data-tooltip',
    'Working'
  )
  await expect(activeHeader(page)).toHaveClass(/working/)
  await page.keyboard.type("printf '\\e]0;task-%s\\a' $((6*7))\n")
  await expect(paneRows(page).locator('.title')).toHaveText('task-42')
  await expect(paneRows(page)).toHaveAttribute('aria-label', 'Working: task-42, ~')
  await expect(activeHeader(page).locator('.claude-icon')).toHaveCount(1)
  await page.keyboard.type(status('blocked', 'kind=permission:msg=aGk='))
  await expect(paneRows(page)).toHaveClass(/blocked/)
  await expect(paneRows(page)).toHaveAttribute('aria-label', /^Blocked: /)
  await expect(activeHeader(page)).toHaveClass(/blocked/)
  await page.keyboard.type(status('done'))
  await expect(paneRows(page)).toHaveClass(/done/)
  await expect(activeHeader(page).locator('.status-icon')).toHaveAttribute('data-tooltip', 'Done')
  await page.keyboard.type(status('idle'))
  await expect(paneRows(page)).toHaveClass(/idle/)
  await expect(activeHeader(page)).toHaveClass(/idle/)
  await page.keyboard.type(status('clear'))
  await expect(paneRows(page)).toHaveCount(0)
  await expect(activeHeader(page)).not.toHaveClass(/idle/)
  await expect(activeHeader(page).locator('.claude-icon')).toHaveCount(0)
})

test('상태가 있는 pane 의 셸이 끝나면 pane 과 함께 사라지고, 다른 pane 의 상태는 그대로다', async ({
  launch,
  dataDir
}) => {
  keepDone(dataDir)
  const { app, page } = await launch()
  await split(app, page, 'split-right', 2)
  await page.keyboard.type(status('working'))
  await focusPane(app, page, 'focus-pane-left', 0)
  await page.keyboard.type(status('done'))
  await expect(paneRows(page)).toHaveClass([/done/, /working/])

  await page.keyboard.type('exit\n')
  await expect(panes(page)).toHaveCount(1)
  await expect(paneRows(page)).toHaveCount(1)
  await expect(paneRows(page)).toHaveClass(/working/)
})

test('pane 줄을 누르면 셸 pane 이든 다른 cell 의 pane 이든 골라 그 pane 에 키 입력이 간다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await split(app, page, 'split-right', 2)

  await test.step('셸 pane 의 줄을 눌러도 그 pane 에 키 입력이 간다', async () => {
    await shellRows(page).nth(0).click()

    await expect(shellRows(page).nth(0)).toHaveClass(/focused/)
    await typesInto(page, 0, 'shell-row')
  })

  await test.step('pane 줄을 누르면 그 cell 을 고르고 그 pane 에 키 입력이 간다', async () => {
    await focusPane(app, page, 'focus-pane-right', 1)
    await page.keyboard.type(status('working'))
    await expect(paneRows(page)).toHaveClass(/working/)
    await clickMenu(app, 'focus-pane-left')
    await newWorkspace(launched, 2)

    await paneRows(page).click()
    await expect(groups(page).nth(0)).toHaveClass(/selected/)
    await expect(paneRows(page)).toHaveClass(/focused/)
    await typesInto(page, 1, 'row')

    await clickMenu(app, 'focus-pane-left')
    await expect(paneRows(page)).not.toHaveClass(/focused/)
    await paneRows(page).click()
    await expect(paneRows(page)).toHaveClass(/focused/)
    await typesInto(page, 1, 'same')
  })
})

/** 지금 focus 를 가진 pane 의 pty id. */
function ptyIdOf(page: Page, dataDir: string, name: string): Promise<string> {
  return shellValue(page, dataDir, name, '$MARU_PTY_ID')
}

test('보고 있는 pane 에 온 done 은 바로 idle 이 되고, 앱 창에 focus 가 없을 때 온 done 은 남는다', async ({
  launch
}) => {
  const { page } = await launch()
  await page.keyboard.type(status('working'))
  await expect(paneRows(page)).toHaveClass(/working/)
  await page.keyboard.type(status('done'))
  await expect(paneRows(page)).toHaveClass(/idle/)

  await windowLosesFocus(page)
  await page.keyboard.type(status('done'))
  await expect(paneRows(page)).toHaveClass(/done/)
  await page.waitForTimeout(SEEN_MS)
  await expect(paneRows(page)).toHaveClass(/done/)
})

test('idle 로 바꿀 때 루트와 하위의 done 은 idle 이 되고 blocked·error 는 그대로다', async ({
  launch,
  dataDir
}) => {
  const { app, page } = await launch()
  const left = await ptyIdOf(page, dataDir, 'left')
  await inProgram(page)
  await run(
    page,
    'maru status put done --app claude-code --title T --msg finished && maru status put done --id build && maru status put blocked --id ask --kind question && maru status put error --id fail; echo put-$((1+1))',
    'put-2'
  )
  await expect(paneRows(page)).toHaveClass(/blocked/)
  await split(app, page, 'split-right', 2)
  await page.waitForTimeout(SEEN_MS)
  await expect(paneRows(page)).toHaveClass(/blocked/)

  await page.keyboard.type(`maru status clear --pty ${left} --id ask\n`)
  await expect(paneRows(page)).toHaveClass(/error/)
  // build 가 done 으로 남았으면 루트의 idle 대신 done 을 보인다.
  await page.keyboard.type(`maru status clear --pty ${left} --id fail\n`)
  await expect(paneRows(page)).toHaveClass(/idle/)
  await expect(paneRows(page).locator('.title')).toHaveText('Claude')
  // idle 로 다시 쓴 루트 레코드가 app 과 message 를 그대로 가졌다.
  const out = join(dataDir, 'panes.out')
  await run(page, `maru pane list >${out}; echo listed-$?`, 'listed-0')
  const row = readFileSync(out, 'utf8')
    .split('\n')
    .map((l) => l.split('\t'))
    .find((cols) => cols[1] === left)!
  expect([row[2], row[3], row[8]]).toEqual(['idle', 'claude-code', 'finished'])
})
