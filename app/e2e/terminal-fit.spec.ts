import type { ElectronApplication, Page } from '@playwright/test'
import { cellSize, expect, focusPane, panes, resizeBy, split, test, typesInto } from './app'

async function measure(app: ElectronApplication) {
  return (await app.firstWindow()).evaluate(() => {
    const screen = document.querySelector('.xterm-screen')!.getBoundingClientRect()
    const rows = Math.round(
      screen.height /
        parseFloat(getComputedStyle(document.querySelector('.panes')!).getPropertyValue('--row'))
    )
    const [header, band, cell] = ['.pane-header', '.cell-band', '.panes.selected'].map(
      (s) => document.querySelector(s)!.getBoundingClientRect().height
    )
    return {
      winWidth: innerWidth,
      winHeight: innerHeight,
      // cell 바깥의 여백(single 의 띠 반대쪽 끝)도 터미널이 채우지 않는 높이다.
      notTerminal: header + band + innerHeight - cell,
      width: screen.width,
      height: screen.height,
      rows,
      cellHeight: screen.height / rows
    }
  })
}

function expectFilled(m: Awaited<ReturnType<typeof measure>>) {
  expect(m.width).toBeLessThanOrEqual(m.winWidth)
  expect(m.height).toBeLessThanOrEqual(m.winHeight)
  expect(m.winHeight - m.notTerminal - m.height).toBeLessThan(m.cellHeight)
}

test('창을 줄이면 터미널이 같은 만큼 따라간다', async ({ launch }) => {
  const { app } = await launch()
  const dw = -200
  const before = await measure(app)
  await resizeBy(app, dw, -180)
  await expect.poll(async () => (await measure(app)).rows).not.toBe(before.rows)
  const after = await measure(app)

  expect(after.winWidth).toBe(before.winWidth + dw)
  expectFilled(after)
  // 터미널 폭의 증감은 창 너비의 증감과 한 글자 칸 안쪽으로 맞아야 한다. 글자 칸 너비는 글자 칸 높이보다 작으므로 높이를 상한으로 쓴다.
  expect(Math.abs(after.width - before.width - dw)).toBeLessThan(after.cellHeight)
})

function blankSpots(page: Page, i: number) {
  return panes(page)
    .nth(i)
    .evaluate((pane) => {
      const box = pane.getBoundingClientRect()
      const screen = pane.querySelector('.xterm-screen')!.getBoundingClientRect()
      const body = pane.querySelector('.body')!.getBoundingClientRect()
      return {
        gap: { x: box.left + 2, y: screen.top + screen.height / 2 },
        below: { x: screen.left + screen.width / 2, y: (screen.bottom + body.bottom) / 2 },
        belowHeight: body.bottom - screen.bottom
      }
    })
}

test('pane 의 왼쪽 여백이나 터미널 아래에 남는 자리를 눌러도 그 pane 의 터미널이 키를 받는다', async ({
  launch
}) => {
  const { app, page } = await launch()
  await split(app, page, 'split-right', 2)
  // 터미널 아래에 반 행이 남게 영역 높이를 맞춘다.
  const { height: row } = await cellSize(page)
  const grid = () =>
    page.locator('.panes.selected .grid').evaluate((el) => el.getBoundingClientRect().height)
  const before = await grid()
  await resizeBy(app, 0, Math.round((Math.floor(before / row) + 0.5) * row - before))
  await expect.poll(async () => (await blankSpots(page, 1)).belowHeight).toBeGreaterThan(row / 4)

  await focusPane(app, page, 'focus-pane-left', 0)
  const spots = await blankSpots(page, 1)
  await page.mouse.click(spots.gap.x, spots.gap.y)
  await typesInto(page, 1, 'gap')

  await focusPane(app, page, 'focus-pane-left', 0)
  await page.mouse.click(spots.below.x, spots.below.y)
  await typesInto(page, 1, 'below')
})
