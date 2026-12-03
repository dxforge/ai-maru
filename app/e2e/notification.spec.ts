import type { Locator, Page } from '@playwright/test'
import {
  cellGroups,
  cellItems,
  expect,
  focusPane,
  hoverCard,
  type Launched,
  newWorkspace,
  paneHeader,
  run,
  shellRows,
  shellValue,
  split,
  test,
  windowLosesFocus,
  windowRegainsFocus,
  workspaceHeads,
  writeConfig
} from './app'
import { DEFAULT_NOTIFICATION } from '../src/renderer/src/config/notification'

const SEEN_MS = DEFAULT_NOTIFICATION.seenMs!

function osc777(title: string, body: string, tty?: string): string {
  return `printf '\\033]777;notify;${title};${body}\\033\\\\'${tty ? ` > ${tty}` : ''}\n`
}

function osc9(body: string, tty?: string): string {
  return `printf '\\033]9;${body}\\007'${tty ? ` > ${tty}` : ''}\n`
}

/** 지금 focus 를 가진 pane 의 터미널 장치. 다른 pane 에서 이 장치에 쓰면 그 pane 의 프로그램이 쓴 것과 같다. */
function ttyOf(page: Page, dataDir: string, name: string): Promise<string> {
  return shellValue(page, dataDir, name, '$(tty)')
}

/**
 * 셸이 답하기를 기다린 뒤 pane 이름을 읽는다. main 은 pty host 에게서 `live` 를 받은 뒤에야 구독을 연다. 구독하기 전에 온
 * 알림은 받지 않는다. 셸이 답할 때는 구독이 열려 있는 것으로 보인다.
 */
async function shellNameOf(page: Page, row: Locator): Promise<string> {
  await run(page, 'echo ready-$((1+1))', 'ready-2')
  return (await row.locator('.title').textContent())!
}

async function splitAndLeave(
  launched: Launched,
  dataDir: string
): Promise<{ tty: string; shellName: string }> {
  const { app, page } = launched
  await split(app, page, 'split-right', 2)
  const shellName = await shellNameOf(page, shellRows(page).nth(1))
  const tty = await ttyOf(page, dataDir, 'right')
  await focusPane(app, page, 'focus-pane-left', 0)
  return { tty, shellName }
}

test('다른 pane 에 온 OSC 777·OSC 9 알림은 사이드바 행과 pane 헤더에 보이고, 그 pane 에 들어가 머물면 돌아온다', async ({
  launch,
  dataDir
}) => {
  const launched = await launch()
  const { app, page } = launched
  const { tty, shellName } = await splitAndLeave(launched, dataDir)
  const row = shellRows(page).nth(1)
  const header = paneHeader(page, 1)

  await test.step('다른 pane 에 OSC 777 알림이 오면 사이드바 행 제목이 알림 본문이 되고 pane 헤더에 제목·본문이 붙으며, 그 pane 에 들어가 머물면 떠나지 않아도 돌아온다', async () => {
    await page.keyboard.type(osc777('Tests', '3 failed; see log', tty))
    await expect(row.locator('.title')).toHaveText('3 failed; see log')
    await expect(row.locator('.state')).toHaveClass(/unread/)
    await expect(row).toHaveAttribute('aria-label', /\. Notification: Tests: 3 failed; see log$/)
    const card = await hoverCard(page, row)
    await expect(card.locator('.name')).toHaveText(shellName)
    await expect(card.locator('.notice')).toHaveText('Tests: 3 failed; see log')
    await expect(header.locator('.title')).toHaveText(shellName)
    await expect(header.locator('.notification')).toHaveText('Tests: 3 failed; see log')
    await expect(header.locator('.status-icon')).toHaveClass(/unread/)
    await expect(shellRows(page).nth(0).locator('.state')).not.toHaveClass(/unread/)

    await focusPane(app, page, 'focus-pane-right', 1)
    await expect(row.locator('.title')).toHaveText(shellName)
    await expect(row.locator('.state')).not.toHaveClass(/unread/)
    await expect(header.locator('.notification')).toHaveCount(0)
    await expect(header.locator('.status-icon')).not.toHaveClass(/unread/)
  })

  await test.step('OSC 9 알림은 본문을 행 제목과 헤더에 쓰고, 새 알림은 이전 것을 대신하며, 진행률 9;4 는 알림이 아니다', async () => {
    await focusPane(app, page, 'focus-pane-left', 0)
    await run(page, `printf '\\033]9;4;1;50\\007' > ${tty}; echo progress-$((1+1))`, 'progress-2')
    await expect(row.locator('.state')).not.toHaveClass(/unread/)
    await expect(row.locator('.title')).toHaveText(shellName)

    await page.keyboard.type(osc9('build done', tty))
    await expect(row.locator('.title')).toHaveText('build done')
    await expect(header.locator('.notification')).toHaveText('build done')
    await page.keyboard.type(osc777('Deploy', 'ok', tty))
    await expect(row.locator('.title')).toHaveText('ok')
    await expect(header.locator('.notification')).toHaveText('Deploy: ok')
  })

  await test.step('pane 헤더의 자리가 모자라면 알림 글이 pane 이름보다 먼저 줄어든다', async () => {
    await page.keyboard.type(osc777('Tests', 'x'.repeat(300), tty))
    await expect(header.locator('.notification')).toContainText('xxx')
    const clipped = (el: Element): boolean => el.scrollWidth > el.clientWidth
    expect(await header.locator('.notification').evaluate(clipped)).toBe(true)
    expect(await header.locator('.title').evaluate(clipped)).toBe(false)
  })
})

test('보고 있는 pane 에 온 알림은 띄우지 않고, 앱 창에 focus 가 없을 때 온 알림은 띄운다', async ({
  launch
}) => {
  const { page } = await launch()
  const row = shellRows(page).nth(0)
  const shellName = await shellNameOf(page, row)
  await run(page, `${osc9('seen').trimEnd()}; echo sent-$((1+1))`, 'sent-2')
  // 알림은 화면 글자와 다른 경로로 오므로, 띄웠다면 보일 만큼 기다린다.
  await page.waitForTimeout(SEEN_MS)
  await expect(row.locator('.state')).not.toHaveClass(/unread/)
  await expect(row.locator('.title')).toHaveText(shellName)

  await windowLosesFocus(page)
  await page.keyboard.type(osc9('away'))
  await expect(row.locator('.title')).toHaveText('away')
  await windowRegainsFocus(page)
  await expect(row.locator('.title')).toHaveText(shellName)
})

test('notification.seen-ms = false 면 보고 있는 pane 에 온 알림도 남는다', async ({
  launch,
  dataDir
}) => {
  writeConfig(dataDir, '[notification]\nseen-ms = false\n')
  const { page } = await launch()
  const row = shellRows(page).nth(0)
  await shellNameOf(page, row)
  await page.keyboard.type(osc9('kept'))
  await expect(row.locator('.title')).toHaveText('kept')
  await page.waitForTimeout(SEEN_MS)
  await expect(row.locator('.title')).toHaveText('kept')
})

test('접은 workspace 는 읽지 않은 알림이 있으면 이름 뒤에 점을 보인다', async ({
  launch,
  dataDir
}) => {
  const l = await launch()
  const { page } = l
  const first = await ttyOf(page, dataDir, 'first')
  await newWorkspace(l, 2)
  const head = workspaceHeads(page).nth(0)
  await head.click()
  await expect(head).toHaveAttribute('aria-expanded', 'false')
  await expect(head.locator('.unread-dot')).toHaveCount(0)

  await page.keyboard.type(osc9('hello', first))
  await expect(head.locator('.unread-dot')).toHaveCount(1)
})

test('claude 의 Notification hook 은 상태가 같은 내용을 보이는 종류면 점만 달고 앞 알림의 글을 두며, 그 밖의 종류는 글을 보이고, 그 pane 의 OSC 알림도 그대로 보인다', async ({
  launch,
  dataDir
}) => {
  const { app, page } = await launch()
  await split(app, page, 'split-right', 2)
  const row = shellRows(page).nth(1)
  const header = paneHeader(page, 1)
  const shellName = await shellNameOf(page, row)
  const pty = await shellValue(page, dataDir, 'pty', '$MARU_PTY_ID')
  const tty = await ttyOf(page, dataDir, 'right')
  await focusPane(app, page, 'focus-pane-left', 0)

  const hook = (type: string, message: string, mark: string): Promise<void> => {
    const payload = JSON.stringify({
      hook_event_name: 'Notification',
      notification_type: type,
      message
    })
    return run(
      page,
      `printf '%s' '${payload}' | MARU_PTY_ID=${pty} "$MARU_CLI" claude hook && echo ${mark}-$((1+1))`,
      `${mark}-2`
    )
  }

  await hook('permission_prompt', 'Claude needs your permission', 'asked')
  await expect(row.locator('.state')).toHaveClass(/unread/)
  await expect(row.locator('.title')).toHaveText(shellName)
  await expect(row).toHaveAttribute('aria-label', /\. Notification$/)
  await expect(header.locator('.status-icon')).toHaveClass(/unread/)
  await expect(header.locator('.notification')).toHaveCount(0)

  await page.keyboard.type(osc9('shown', tty))
  await expect(row.locator('.title')).toHaveText('shown')

  await hook('push_notification', 'Deploy finished', 'pushed')
  await expect(row.locator('.title')).toHaveText('Deploy finished')
  await expect(header.locator('.notification')).toHaveText('Deploy finished')

  await hook('idle_prompt', 'Claude is waiting for your input', 'idle')
  await expect(row.locator('.title')).toHaveText('Deploy finished')
  await expect(header.locator('.notification')).toHaveText('Deploy finished')
})

test('pane:select 가 오면 그 pane 이나 job 이 든 cell 을 고르고, 접은 workspace 는 편다', async ({
  launch,
  dataDir
}) => {
  const l = await launch()
  const { app, page } = l
  const first = await shellValue(page, dataDir, 'first', '$MARU_PTY_ID')

  await test.step('job 의 pty 로 pane:select 가 오면 그 job 이 든 cell 을 고른다', async () => {
    const job = await shellValue(page, dataDir, 'job', '$(maru job new --name sleeper sleep 600)')
    await newWorkspace(l, 2)
    await expect(cellGroups(page).nth(1)).toHaveClass(/selected/)

    await app.evaluate(({ BrowserWindow }, pty) => {
      BrowserWindow.getAllWindows()[0].webContents.send('pane:select', { pty })
    }, job)
    await expect(cellGroups(page).nth(0)).toHaveClass(/selected/)
  })

  await test.step('데스크톱 알림을 누른 것처럼 pane:select 가 오면 그 pane 을 고르고 접은 workspace 를 편다', async () => {
    await cellItems(page).nth(1).click()
    await expect(cellGroups(page).nth(1)).toHaveClass(/selected/)
    const head = workspaceHeads(page).nth(0)
    await head.click()
    await expect(head).toHaveAttribute('aria-expanded', 'false')

    await app.evaluate(({ BrowserWindow }, pty) => {
      BrowserWindow.getAllWindows()[0].webContents.send('pane:select', { pty })
    }, first)
    await expect(head).toHaveAttribute('aria-expanded', 'true')
    await expect(cellGroups(page).nth(0)).toHaveClass(/selected/)
    await expect(shellRows(page).nth(0)).toHaveClass(/focused/)
    await run(page, 'echo $MARU_PTY_ID', first)
  })
})
