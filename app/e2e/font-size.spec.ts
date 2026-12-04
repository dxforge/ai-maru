import type { ElectronApplication, Page } from '@playwright/test'
import {
  clickMenu,
  DOM_RENDERER,
  expect,
  expectRowsChangeOnce,
  newWorkspace,
  restartWith,
  shellSize,
  split,
  test,
  toggleView,
  cellViews
} from './app'
import { FONT_SIZE } from '../src/renderer/src/font'

// xterm 이 받은 글꼴은 DOM renderer 가 그린 행(`.xterm-rows`)의 스타일에만 드러나므로 터미널을 DOM renderer 로 그린다.

const BASE = `${FONT_SIZE}px`
const PLUS1 = `${FONT_SIZE + 1}px`
const PLUS2 = `${FONT_SIZE + 2}px`
const PLUS4 = `${FONT_SIZE + 4}px`

function fontSizes(page: Page): Promise<string[][]> {
  return cellViews(page).evaluateAll((ws) =>
    ws.map((w) =>
      Array.from(w.querySelectorAll('.xterm-rows'), (r) => getComputedStyle(r).fontSize)
    )
  )
}

const cardWidths = (page: Page): Promise<number[]> =>
  cellViews(page).evaluateAll((ws) => ws.map((w) => w.getBoundingClientRect().width))

const increase = (app: ElectronApplication) => clickMenu(app, 'increase-font-size')
const decrease = (app: ElectronApplication) => clickMenu(app, 'decrease-font-size')
const reset = (app: ElectronApplication) => clickMenu(app, 'reset-font-size')

test('Increase·Decrease·Reset Font Size 는 선택한 cell 의 모든 pane 만 1px 씩 바꾸고, 셸이 본 크기도 바뀐다', async ({
  launch
}) => {
  const launched = await launch(DOM_RENDERER)
  const { app, page } = launched
  await newWorkspace(launched, 2)
  await split(app, page, 'split-right', 2)
  const before = await shellSize(page)

  await increase(app)
  await increase(app)
  await expect.poll(() => fontSizes(page)).toEqual([[BASE], [PLUS2, PLUS2]])
  await expect
    .poll(async () => {
      const after = await shellSize(page)
      return after.cols < before.cols && after.rows < before.rows
    })
    .toBe(true)

  await decrease(app)
  await expect.poll(() => fontSizes(page)).toEqual([[BASE], [PLUS1, PLUS1]])

  await reset(app)
  await expect.poll(() => fontSizes(page)).toEqual([[BASE], [BASE, BASE]])
  await expect.poll(() => shellSize(page)).toEqual(before)
})

test('Reset Font Size 로 cell 의 글꼴을 되돌려도 터미널 행 수가 중간 값 없이 한 번에 바뀐다', async ({
  launch
}) => {
  const launched = await launch(DOM_RENDERER)
  const { app, page } = launched
  for (let i = 0; i < 4; i++) await increase(app)
  await expect.poll(() => fontSizes(page)).toEqual([[PLUS4]])
  await expectRowsChangeOnce(launched, () => reset(app))
})

test('columns 보기에서 크기를 키운 카드는 pane 이 80열인 채로 넓어지고, 재시작하면 cell 마다 바꾼 크기와 카드 폭, 셸이 본 크기를 되살린다', async ({
  launch
}) => {
  const launched = await launch(DOM_RENDERER)
  const { app, page } = launched
  await test.step('columns 보기에서 크기를 키운 카드는 pane 이 80열인 채로 넓어지고, 헤더도 그 크기를 따른다', async () => {
    await toggleView(launched, 'columns')
    await newWorkspace(launched, 2)
    for (let i = 0; i < 4; i++) await increase(app)
    await expect.poll(() => fontSizes(page)).toEqual([[BASE], [PLUS4]])
    await expect.poll(async () => (await shellSize(page)).cols).toBe(80)

    const measure = (i: number) =>
      cellViews(page)
        .nth(i)
        .evaluate((w) => ({
          width: w.getBoundingClientRect().width,
          header: w.querySelector('.pane-header')!.getBoundingClientRect().height,
          title: getComputedStyle(w.querySelector('.pane-header .title')!).fontSize
        }))
    const [small, large] = [await measure(0), await measure(1)]
    expect(large.width).toBeGreaterThan(small.width)
    expect(large.header).toBeGreaterThan(small.header)
    expect([small.title, large.title]).toEqual([BASE, PLUS4])
  })

  await test.step('재시작하면 cell 마다 바꾼 크기를 되살리고, columns 카드 폭과 셸이 본 크기도 그대로다', async () => {
    const widths = await cardWidths(page)
    const before = await shellSize(page)

    await restartWith(app)
    const again = await launch(DOM_RENDERER)
    await expect.poll(() => fontSizes(again.page)).toEqual([[BASE], [PLUS4]])
    await expect.poll(() => cardWidths(again.page)).toEqual(widths)
    await expect.poll(() => shellSize(again.page)).toEqual(before)
  })
})
