import type { Page } from '@playwright/test'
import { clickMenu, DOM_RENDERER, expect, restartWith, rows, run, test } from './app'

// Clear Scrollback 뒤 화면에 보이는 행을 `.xterm-rows` 로 재므로 터미널을 DOM renderer 로 그린다.

function scrolls(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const track = document.querySelector('.terminal-view.active .xterm-vertical')!
    const slider = track.querySelector('.xterm-slider')!
    return slider.getBoundingClientRect().height < track.getBoundingClientRect().height
  })
}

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
