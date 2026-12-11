import type { Locator, Page } from '@playwright/test'
import {
  activePane,
  CLASSIC_SCROLLBARS,
  clickMenu,
  expect,
  expectCols,
  gapAfterLastCell,
  newWorkspace,
  panes,
  run,
  screen,
  settled,
  shellSize,
  split,
  test,
  toggleView,
  cellGroups,
  cellItems,
  cellViews
} from './app'

async function inView(page: Page, el: Locator): Promise<boolean> {
  const area = (await page.locator('.terminals').boundingBox())!
  const box = (await el.boundingBox())!
  return box.x >= area.x - 1 && box.x + box.width <= area.x + area.width + 1
}

async function expectRevealed(page: Page): Promise<void> {
  await expect.poll(() => inView(page, activePane(page))).toBe(true)
  await expectInstantPlace(page)
}

/**
 * 앱의 스크롤이 브라우저가 `scrollIntoView` 로 셈한 자리에 다다를 때까지 기다린다. `inView` 만 기다리면 스크롤이
 * 몇 px 남은 마지막 프레임에 이 검사를 할 수 있기 때문이다. 셈한 자리는 pane 과 영역 끝 사이에 `scroll-padding` 만큼
 * 여백을 남겨, 그 여백이 다 줄기 전에 pane 이 영역 안에 든다. `scrollIntoView` 로 옮긴 `scrollLeft` 는 같은 task 안에서
 * 원래 자리로 되돌린다. 되돌리지 않으면 앱이 그 변화를 사용자의 스크롤로 보고 진행 중인 스크롤을 멈춘다.
 */
async function expectInstantPlace(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const area = document.querySelector('.terminals')!
        const left = area.scrollLeft
        document
          .querySelector('.terminal-view.active')!
          .scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
        const place = area.scrollLeft
        area.scrollLeft = left
        return place - left
      })
    )
    .toBe(0)
}

async function overflows(page: Page): Promise<boolean> {
  return page.locator('.terminals').evaluate((el) => el.scrollWidth > el.clientWidth)
}

test('View 메뉴의 Toggle View Mode 는 cell 을 가로로 늘어놓아 80열로 보이고, 다시 누르면 선택한 것만 보인다. columns 에서 사이드바로 고른 cell 만 선택 표시를 하고, 다른 cell 을 고르면 표시가 옮겨 간다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await run(page, 'X=a-$((1+1)); echo set-$((1+2))', 'set-3')
  await newWorkspace(launched, 2)
  const single = await shellSize(page)
  expect(single.cols).not.toBe(80)

  await toggleView(launched, 'columns')

  await expect(cellViews(page).nth(0)).toBeVisible()
  await expect(cellViews(page).nth(1)).toBeVisible()
  const [a, b] = [
    (await cellViews(page).nth(0).boundingBox())!,
    (await cellViews(page).nth(1).boundingBox())!
  ]
  expect(b.x).toBeGreaterThanOrEqual(a.x + a.width)
  expect(b.y).toBe(a.y)
  expect(b.height).toBe(a.height)
  await expectCols(page, 80)

  await test.step('columns 에서 사이드바로 고른 cell 만 선택 표시를 하고, 다른 cell 을 고르면 표시가 옮겨 간다', async () => {
    await cellItems(page).nth(0).click()
    await expect(cellViews(page).nth(0)).toHaveClass(/selected/)
    await expect(cellViews(page).nth(1)).not.toHaveClass(/selected/)

    await cellItems(page).nth(1).click()
    await expect(cellViews(page).nth(1)).toHaveClass(/selected/)
    await expect(cellViews(page).nth(0)).not.toHaveClass(/selected/)
  })

  await cellItems(page).first().click()
  await expectCols(page, 80)
  await run(page, 'echo "x=$X"', 'x=a-2')

  await toggleView(launched, 'single')

  await expect(cellViews(page).nth(0)).toBeVisible()
  await expect(cellViews(page).nth(1)).toBeHidden()
  await expect.poll(() => page.locator('.terminals').evaluate((el) => el.scrollLeft)).toBe(0)
  await expectCols(page, single.cols)
})

test('columns 에서 다른 cell 의 pane 을 누르면 그 cell 을 선택하고 키가 그리로 간다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await run(page, 'X=a-$((1+1)); echo set-$((1+2))', 'set-3')
  await newWorkspace(launched, 2)
  await run(page, 'X=b-$((2+2)); echo set-$((2+3))', 'set-5')
  await toggleView(launched, 'columns')

  await cellViews(page).nth(0).locator('.pane').click()

  await expect(cellGroups(page).first()).toHaveClass(/selected/)
  await expect(cellGroups(page).nth(1)).not.toHaveClass(/selected/)
  await run(page, 'echo "x=$X"', 'x=a-2')
  await split(launched.app, page, 'split-right', 2)
  await expect(cellViews(page).nth(1).locator('.pane')).toHaveCount(1)
})

test('columns 에서 넘치면 가로로 스크롤하고, 포커스가 간 pane 이 보이도록 따라간다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await newWorkspace(launched, 2)
  await newWorkspace(launched, 3)
  await toggleView(launched, 'columns')
  const area = page.locator('.terminals')
  expect(await overflows(page)).toBe(true)
  await expect.poll(() => inView(page, activePane(page))).toBe(true)
  await expect.poll(() => inView(page, cellViews(page).nth(0))).toBe(false)

  await cellItems(page).first().click()
  await expect.poll(() => inView(page, cellViews(page).nth(0))).toBe(true)

  await newWorkspace(launched, 4)
  await expect(cellGroups(page).nth(1)).toHaveClass(/selected/)
  await expect.poll(() => inView(page, cellViews(page).nth(1))).toBe(true)

  await cellItems(page).first().click()
  await split(app, page, 'split-right', 2)
  await expect.poll(() => inView(page, activePane(page))).toBe(true)
  await expect.poll(() => inView(page, panes(page).nth(0))).toBe(false)
  await clickMenu(app, 'focus-pane-left')
  await expect.poll(() => inView(page, panes(page).nth(0))).toBe(true)
  await expect(panes(page).nth(0).locator('.terminal-view')).toHaveClass(/active/)

  await area.evaluate((el) => (el.scrollLeft = el.scrollWidth))
  await expect.poll(() => inView(page, activePane(page))).toBe(false)
  await cellItems(page).first().click()
  await expect.poll(() => inView(page, activePane(page))).toBe(true)
})

test('columns 에서 앞의 cell 이 닫혀도 포커스된 pane 이 화면에 남고 키를 받는다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await newWorkspace(launched, 2)
  await newWorkspace(launched, 3)
  await toggleView(launched, 'columns')
  await cellItems(page).first().click()
  await page.keyboard.type('sleep 1.5; exit\n')
  await cellItems(page).nth(1).click()
  await expect.poll(() => inView(page, activePane(page))).toBe(true)

  await expect(cellItems(page)).toHaveCount(2)

  await expect.poll(() => inView(page, activePane(page))).toBe(true)
  await expect(cellGroups(page).first()).toHaveClass(/selected/)
  await run(page, 'echo typed-$((1+1))', 'typed-2')
})

async function cellXsDuring(
  page: Page,
  cell: string,
  act: () => Promise<unknown>,
  settleMs = 600
): Promise<number[]> {
  await page.evaluate((cell) => {
    const w = window as unknown as { xs: number[]; xsOn: boolean }
    w.xs = []
    w.xsOn = true
    const area = document.querySelector('.terminals')!
    const step = (): void => {
      const el = document.querySelector(`.panes[data-cell="${cell}"]`)
      if (el) w.xs.push(el.getBoundingClientRect().left - area.getBoundingClientRect().left)
      if (w.xsOn) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }, cell)
  await act()
  await page.waitForTimeout(settleMs)
  return page.evaluate(() => {
    const w = window as unknown as { xs: number[]; xsOn: boolean }
    w.xsOn = false
    return w.xs
  })
}

async function scrollSettled(page: Page): Promise<void> {
  const area = page.locator('.terminals')
  let last = -1
  await expect
    .poll(async () => {
      const now = await area.evaluate((el) => el.scrollLeft)
      const same = now === last
      last = now
      return same
    })
    .toBe(true)
}

/** `xs` 가 `x` 에 닿은 뒤로는 줄곧 `x` 인지. 닿기 전 프레임은 닫히기 전의 자리다. */
function stayedAt(xs: number[], x: number): boolean {
  const at = xs.indexOf(x)
  return at >= 0 && xs.slice(at).every((v) => v === x)
}

async function closeFocusedCell(page: Page, count: number): Promise<{ x: number; xs: number[] }> {
  const area = (await page.locator('.terminals').boundingBox())!
  const x = (await page.locator('.panes.selected').boundingBox())!.x - area.x
  const i = await cellViews(page).evaluateAll((els) =>
    els.findIndex((el) => el.classList.contains('selected'))
  )
  const next = (await cellViews(page)
    .nth(i === count - 1 ? i - 1 : i + 1)
    .getAttribute('data-cell'))!
  const xs = await cellXsDuring(page, next, async () => {
    await page.keyboard.type('exit\n')
    await expect(cellViews(page)).toHaveCount(count - 1)
  })
  await expect(page.locator(`.panes[data-cell="${next}"]`)).toHaveClass(/selected/)
  return { x, xs }
}

const openCells = (n: number): string =>
  Array.from({ length: n }, () => 'maru cell new >/dev/null').join('; ') + '\n'

test('columns 에서 포커스된 cell 이 닫히면 포커스를 받은 이웃 cell 이 그 자리에 온다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await toggleView(launched, 'columns')
  await page.keyboard.type(openCells(5))
  await expect(cellViews(page)).toHaveCount(6)
  await cellItems(page).nth(1).click()
  await expect(cellViews(page).nth(1)).toHaveClass(/selected/)
  await scrollSettled(page)
  const right = await closeFocusedCell(page, 6)
  expect(stayedAt(right.xs, right.x)).toBe(true)
  await run(page, 'echo typed-$((1+1))', 'typed-2')

  // 맨 끝 cell 이 닫히면 왼쪽 이웃이 포커스를 받는다.
  await cellItems(page).nth(4).click()
  await expect(cellViews(page).nth(4)).toHaveClass(/selected/)
  await scrollSettled(page)
  const left = await closeFocusedCell(page, 5)
  expect(stayedAt(left.xs, left.x)).toBe(true)
  await run(page, 'echo typed-$((2+1))', 'typed-3')
})

test('고전 스크롤바 설정의 columns 에서 가로 스크롤바의 손잡이를 끌거나 트랙을 눌러도 터미널이 포커스를 지켜, 이어 친 키가 터미널에 간다', async ({
  launch
}) => {
  const launched = await launch({}, undefined, CLASSIC_SCROLLBARS)
  const { page } = launched
  await toggleView(launched, 'columns')
  await newWorkspace(launched, 2)
  expect(await overflows(page)).toBe(true)
  await expectRevealed(page)
  const focused = () =>
    page.evaluate(() => document.activeElement?.closest('.terminal-view.active') !== null)
  expect(await focused()).toBe(true)

  const area = page.locator('.terminals')
  const bar = area.locator('> .os-scrollbar-horizontal')
  const handle = bar.locator('.os-scrollbar-handle')
  await area.evaluate((el) => el.scrollBy({ left: -1, behavior: 'instant' }))
  await expect(bar).not.toHaveClass(/os-scrollbar-auto-hide-hidden/)
  const grab = (await handle.boundingBox())!
  await page.mouse.move(grab.x + grab.width / 2, grab.y + grab.height / 2)
  await expect(bar).toHaveClass(/os-scrollbar-interaction/)

  const before = await area.evaluate((el) => el.scrollLeft)
  await page.mouse.down()
  await page.mouse.move(grab.x - grab.width, grab.y + grab.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect.poll(() => area.evaluate((el) => el.scrollLeft)).toBeLessThan(before)
  expect(await focused()).toBe(true)

  const dragged = await area.evaluate((el) => el.scrollLeft)
  const track = (await bar.boundingBox())!
  const moved = (await handle.boundingBox())!
  expect(moved.x + moved.width).toBeLessThan(track.x + track.width - 8)
  await page.mouse.click(track.x + track.width - 4, moved.y + moved.height / 2)
  await expect.poll(() => area.evaluate((el) => el.scrollLeft)).toBeGreaterThan(dragged)
  expect(await focused()).toBe(true)

  await run(page, 'echo typed-$((1+1))', 'typed-2')
})

test('columns 에서 마우스 트래킹을 켠 터미널 위에서도 가로 스와이프로 스크롤하고, 세로 wheel 은 프로그램에 간다. 마우스 트래킹 없는 alt buffer 위의 가로 스와이프는 화살표 키가 되지 않고 스크롤한다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await newWorkspace(launched, 2)
  await newWorkspace(launched, 3)
  await toggleView(launched, 'columns')
  await cellItems(page).first().click()
  const area = page.locator('.terminals')

  await test.step('columns 에서 마우스 트래킹을 켠 터미널 위에서도 가로 스와이프로 스크롤하고, 세로 wheel 은 프로그램에 간다', async () => {
    await expect.poll(() => area.evaluate((el) => el.scrollLeft)).toBe(0)
    await run(page, "printf '\\033[?1000h'; echo on-$((1+1))", 'on-2')
    await expect(activePane(page).locator('.xterm')).toHaveClass(/enable-mouse-events/)
    const box = (await activePane(page).locator('.xterm-screen').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)

    await page.mouse.wheel(300, 0)
    await expect.poll(() => area.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)

    await area.evaluate((el) => (el.scrollLeft = 0))
    await page.keyboard.type('cat -v\n')
    await page.mouse.wheel(0, 100)
    await expect(screen(page)).toShow('^[[M')
    expect(await area.evaluate((el) => el.scrollLeft)).toBe(0)
  })

  await test.step('columns 에서 마우스 트래킹 없는 alt buffer 위의 가로 스와이프는 화살표 키가 되지 않고 스크롤한다', async () => {
    await page.keyboard.press('Control+C')
    await run(page, "printf '\\033[?1000l'; echo off-$((1+1))", 'off-2')
    await expect(activePane(page).locator('.xterm')).not.toHaveClass(/enable-mouse-events/)
    await expect.poll(() => area.evaluate((el) => el.scrollLeft)).toBe(0)
    await run(page, "printf '\\033[?1049h'; echo alt-$((1+1)); cat -v", 'alt-2')
    const box = (await activePane(page).locator('.xterm-screen').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)

    await page.mouse.wheel(300, 60)
    await expect.poll(() => area.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)

    await area.evaluate((el) => (el.scrollLeft = 0))
    await page.mouse.wheel(0, 100)
    await expect(screen(page)).toShow('^[[B')
  })
})

test('고전 스크롤바 설정의 columns 에서 끝까지 스크롤한 채 맨 끝 cell 을 좁히거나 닫아도, 맨 끝 cell 오른쪽에 빈 자리가 남지 않는다', async ({
  launch
}) => {
  const launched = await launch({}, undefined, CLASSIC_SCROLLBARS)
  const { app, page } = launched
  await toggleView(launched, 'columns')
  await page.keyboard.type(openCells(2))
  await expect(cellViews(page)).toHaveCount(3)
  await cellItems(page).nth(2).click()
  await expect(cellViews(page).nth(2)).toHaveClass(/selected/)
  const area = page.locator('.terminals')
  const toEnd = async () => {
    await area.evaluate((el) => (el.scrollLeft = el.scrollWidth))
    await settled(() => area.evaluate((el) => el.scrollLeft))
  }
  for (let i = 0; i < 3; i++) await clickMenu(app, 'widen-cell')
  await expect.poll(async () => (await shellSize(page)).cols).toBeGreaterThan(100)
  await toEnd()
  for (let i = 0; i < 6; i++) await clickMenu(app, 'narrow-cell')
  await expect.poll(async () => (await shellSize(page)).cols).toBeLessThan(40)
  expect(await settled(() => gapAfterLastCell(page))).toBeLessThanOrEqual(1)

  await toEnd()
  await page.keyboard.type('exit\n')
  await expect(cellViews(page)).toHaveCount(2)
  expect(await overflows(page)).toBe(true)
  expect(await settled(() => gapAfterLastCell(page))).toBeLessThanOrEqual(1)
})
