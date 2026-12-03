import type { Page } from '@playwright/test'
import {
  clickMenu,
  DOM_RENDERER,
  expect,
  openPalette,
  restartWith,
  rows,
  run,
  screen,
  test,
  type Launched
} from './app'

// Clear Scrollback 뒤 화면에 보이는 행을 `.xterm-rows` 로 재므로 터미널을 DOM renderer 로 그린다.

function scrolls(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const track = document.querySelector('.terminal-view.active .xterm-vertical')!
    const slider = track.querySelector('.xterm-slider')!
    return slider.getBoundingClientRect().height < track.getBoundingClientRect().height
  })
}

function firstRow(page: Page): Promise<string> {
  return rows(page).locator(':scope > div').first().innerText()
}

const pending = (n: number) => `echo pending-$((${n}+1))`

async function fillWithPending({ page }: Launched, n: number): Promise<void> {
  await run(page, 'seq 1 300', '300')
  await expect.poll(() => scrolls(page)).toBe(true)
  await page.keyboard.type(pending(n))
  await expect(screen(page)).toShow(pending(n))
}

async function expectCleared(page: Page, n: number): Promise<void> {
  await expect.poll(() => scrolls(page)).toBe(false)
  await expect.poll(() => firstRow(page)).toContain(pending(n))
  await expect(screen(page)).not.toShow('299')
}

test('Clear Scrollback 은 메뉴로도 팔레트로도 스크롤백과 커서 줄 위를 지워 치던 줄을 맨 위로 올리고, 지운 스크롤백은 재시작한 뒤에도 돌아오지 않는다', async ({
  launch
}) => {
  const launched = await launch(DOM_RENDERER)
  const { app, page } = launched

  await test.step('팔레트의 Clear Scrollback 도 지운다', async () => {
    await fillWithPending(launched, 1)
    await openPalette(launched)
    await page.keyboard.type('clear scrollback')
    await page.keyboard.press('Enter')
    await expectCleared(page, 1)
  })

  await test.step('Clear Scrollback 은 스크롤백과 커서 줄 위를 지워 치던 줄을 맨 위로 올리고, 친 글자는 그대로 셸에 간다', async () => {
    await page.keyboard.press('Enter')
    await fillWithPending(launched, 2)
    await clickMenu(app, 'clear-scrollback')
    await expectCleared(page, 2)

    await page.keyboard.press('Enter')
    await expect(screen(page)).toShow('pending-3')
    await expect.poll(() => firstRow(page)).toContain(pending(2))
  })

  await test.step('지운 스크롤백은 재시작한 뒤에도 돌아오지 않는다', async () => {
    await fillWithPending(launched, 3)
    await clickMenu(app, 'clear-scrollback')
    await expectCleared(page, 3)

    await restartWith(app)
    const again = await launch(DOM_RENDERER)
    await expect(screen(again.page)).toShow(pending(3))
    await expectCleared(again.page, 3)
  })
})

function row(page: Page, i: number): Promise<string> {
  return rows(page).locator(':scope > div').nth(i).innerText()
}

// 재시작한 앱은 maru-pty 의 화면을 재생해 받는다. 지운 뒤 화면이 재시작 전과 같으면 xterm 과 maru-pty 가
// 같은 바이트로 같게 지운 것이다.
test('Clear Scrollback 뒤 화면은 재시작해 재생한 화면과 같고, 커서 아래 줄은 남는다', async ({
  launch
}) => {
  const expectRows = async (page: Page) => {
    await expect.poll(() => row(page, 0)).toContain('mark-b')
    await expect.poll(() => row(page, 1)).toContain('mark-3')
  }
  const first = await launch(DOM_RENDERER)
  await run(
    first.page,
    `seq 1 300; printf "mark-a\\nmark-b\\nmark-$((2+1))\\033[A\\r"; read x`,
    'mark-3'
  )
  await expect.poll(() => scrolls(first.page)).toBe(true)

  await clickMenu(first.app, 'clear-scrollback')
  await expect.poll(() => scrolls(first.page)).toBe(false)
  await expectRows(first.page)
  const cleared = await rows(first.page).innerText()

  await restartWith(first.app)
  const { page } = await launch(DOM_RENDERER)
  await expectRows(page)
  expect(await rows(page).innerText()).toBe(cleared)
  expect(await scrolls(page)).toBe(false)
})
