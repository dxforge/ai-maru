import type { Page } from '@playwright/test'
import {
  cellSize,
  clickMenu,
  expect,
  expectCols,
  newWorkspace,
  paneBox,
  restartWith,
  run,
  screen,
  screenText,
  shellSize,
  split,
  test,
  toggleView,
  writeConfig
} from './app'

const handle = (page: Page) => page.locator('.panes.selected .split-handle.right')
const badges = (page: Page) => page.locator('.panes.selected .size-badge')

async function countResizes(page: Page): Promise<void> {
  await run(page, "n=0; trap 'n=$((n+1))' WINCH; echo trap-$((1+1))", 'trap-2')
}

async function resizes(page: Page, marker: string): Promise<number> {
  await run(page, `clear; echo ${marker}=$n`, new RegExp(`${marker}=\\d+`))
  const text = await screenText(screen(page))
  return Number(text.match(new RegExp(`${marker}=(\\d+)`))![1])
}

async function center(page: Page) {
  const box = (await handle(page).boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

test('경계를 끄는 동안은 cols×rows 만 보이고, 놓을 때 pty 크기가 한 번 바뀐다. ⌃⌘방향키를 누르고 있는 동안은 경계만 움직이고, ⌃⌘ 를 놓을 때 한 번 반영한다', async ({
  launch
}) => {
  const { app, page } = await launch()
  await split(app, page, 'split-right', 2)
  await countResizes(page)
  let dragged = 0

  await test.step('경계를 끄는 동안은 cols×rows 만 보이고, 놓을 때 pty 크기가 한 번 바뀐다', async () => {
    const before = await shellSize(page)
    const cell = await cellSize(page)
    const from = await center(page)

    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x - 10 * cell.width, from.y, { steps: 10 })
    await expect(badges(page)).toHaveCount(2)
    await expect(badges(page).nth(1)).toHaveText(`${before.cols + 10}×${before.rows}`)
    await page.mouse.up()
    await expect(badges(page)).toHaveCount(0)

    expect((await shellSize(page)).cols).toBe(before.cols + 10)
    dragged = await resizes(page, 'drag')
    expect(dragged).toBe(1)
  })

  await test.step('⌃⌘방향키를 누르고 있는 동안은 경계만 움직이고, ⌃⌘ 를 놓을 때 한 번 반영한다', async () => {
    const before = await shellSize(page)

    await page.keyboard.down('Control')
    await page.keyboard.down('Meta')
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft')
    await expect(badges(page).nth(1)).toHaveText(`${before.cols + 4}×${before.rows}`)
    await page.keyboard.up('Meta')
    await page.keyboard.up('Control')
    await expect(badges(page)).toHaveCount(0)

    expect((await shellSize(page)).cols).toBe(before.cols + 4)
    expect((await resizes(page, 'keys')) - dragged).toBe(1)
  })
})

test('경계를 더블클릭하면 그 줄이 다시 같은 크기가 되고, 끈 크기는 재시작 뒤에도 남는다', async ({
  launch
}) => {
  const first = await launch()
  await split(first.app, first.page, 'split-right', 2)
  const cell = await cellSize(first.page)
  const from = await center(first.page)
  await first.page.mouse.move(from.x, from.y)
  await first.page.mouse.down()
  await first.page.mouse.move(from.x + 12 * cell.width, from.y, { steps: 4 })
  await first.page.mouse.up()
  const dragged = [await paneBox(first.page, 0), await paneBox(first.page, 1)]
  expect(dragged[0].width - dragged[1].width).toBeGreaterThan(20 * cell.width)
  const before = await shellSize(first.page)

  await restartWith(first.app)
  const { page } = await launch()
  await expect.poll(() => paneBox(page, 0)).toEqual(dragged[0])
  await expect.poll(() => shellSize(page)).toEqual(before)

  await handle(page).dblclick()
  await expect
    .poll(async () => Math.abs((await paneBox(page, 0)).width - (await paneBox(page, 1)).width))
    .toBeLessThanOrEqual(cell.width)
})

/**
 * 크기 표시는 잠깐 떴다가 사라지므로, 나중에 읽으면 놓칠 수 있다. 그래서 표시가 바뀔 때마다 그 글을 cell 별로 기록한다.
 * 돌려준 함수는 `act` 를 하는 동안 뜬 표시를 준다.
 */
async function recordBadges(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { seenBadges: seen })
    new MutationObserver(() => {
      for (const cell of document.querySelectorAll('.panes')) {
        const texts = Array.from(cell.querySelectorAll('.size-badge'), (b) => b.textContent)
        const line = `${cell.classList.contains('selected') ? 'selected' : 'other'} ${texts.join(' ')}`
        if (texts.length && seen.at(-1) !== line) seen.push(line)
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  return async (act: () => Promise<void>): Promise<string[]> => {
    await act()
    await expect(page.locator('.size-badge')).toHaveCount(0)
    return page.evaluate(() => (window as unknown as { seenBadges: string[] }).seenBadges.splice(0))
  }
}

test('Widen·Narrow·Reset Cell Width 와 글꼴 크기 명령은 바꾼 크기를 그 cell 의 pane 에 잠깐 띄운다. 크기가 그대로인 명령, 설정 저장, 나누기에는 띄우지 않는다', async ({
  launch,
  dataDir
}) => {
  test.setTimeout(60_000)
  const launched = await launch()
  const { app, page } = launched
  await toggleView(launched, 'columns')
  await newWorkspace(launched, 2)
  await split(app, page, 'split-right', 2)
  await split(app, page, 'split-right', 3)
  await clickMenu(app, 'background-pane')
  await expect(page.locator('.panes.selected .pane:not(.background)')).toHaveCount(2)
  await expectCols(page, 80)
  const { rows } = await shellSize(page)
  const shown = await recordBadges(page)
  const command = (id: string) =>
    shown(async () => {
      await clickMenu(app, id)
      await expect(badges(page)).toHaveCount(2)
    })

  await test.step('폭 명령', async () => {
    expect(await command('widen-cell')).toEqual([`selected 100×${rows} 100×${rows}`])
    await expectCols(page, 100)
    expect(await command('narrow-cell')).toEqual([`selected 80×${rows} 80×${rows}`])
    await command('widen-cell')
    expect(await command('reset-cell-width')).toEqual([`selected 80×${rows} 80×${rows}`])
  })

  await test.step('경계를 옮긴 뒤의 폭 명령', async () => {
    await shown(() => page.keyboard.press('Control+Meta+ArrowRight'))
    await expectCols(page, 81)
    expect(await command('widen-cell')).toEqual([`selected 100×${rows} 100×${rows}`])
    expect(await command('reset-cell-width')).toEqual([`selected 80×${rows} 80×${rows}`])
  })

  await test.step('글꼴 크기 명령', async () => {
    for (const id of ['increase-font-size', 'decrease-font-size', 'decrease-font-size']) {
      const seen = await command(id)
      const now = await shellSize(page)
      expect(seen).toEqual([`selected ${now.cols}×${now.rows} ${now.cols}×${now.rows}`])
    }
    expect(await command('reset-font-size')).toEqual([`selected 80×${rows} 80×${rows}`])
  })

  await test.step('크기가 그대로인 명령, 설정 저장, 나누기', async () => {
    const seen = await shown(async () => {
      await clickMenu(app, 'reset-cell-width')
      await clickMenu(app, 'reset-font-size')
      writeConfig(dataDir, '[layout]\ncolumn-cols = 90\n')
      await expectCols(page, 90)
      await split(app, page, 'split-down', 4)
      await expect.poll(async () => (await shellSize(page)).rows).toBeLessThan(rows)
    })
    expect(seen).toEqual([])
  })
})

test('글꼴 크기 명령은 처음 쓰는 크기여도 열·행 수가 그대로면 크기를 띄우지 않는다', async ({
  launch,
  dataDir
}) => {
  // 글꼴이 크면 1px 을 키워도 행 수가 그대로인 단계가 생긴다. 32px 이 상한이다.
  writeConfig(dataDir, '[terminal]\nfont-size = 27\n')
  const launched = await launch()
  const { app, page } = launched
  await toggleView(launched, 'columns')
  await expectCols(page, 80)
  const shown = await recordBadges(page)
  let before = await shellSize(page)
  let same = 0
  const fontSize = () =>
    page
      .locator('.panes.selected .grid')
      .evaluate((el) => getComputedStyle(el).getPropertyValue('--font-size'))

  for (let size = 28; size <= 33; size++) {
    let now = before
    const seen = await shown(async () => {
      await clickMenu(app, 'increase-font-size')
      await expect.poll(fontSize).toBe(`${Math.min(size, 32)}px`)
      now = await shellSize(page)
    })
    if (now.rows === before.rows) same++
    expect(seen, `${size}px`).toEqual(
      now.rows === before.rows ? [] : [`selected ${now.cols}×${now.rows}`]
    )
    before = now
  }
  // 마지막은 상한이라 늘 그대로다.
  expect(same).toBeGreaterThan(1)
})

test('single 보기에서는 글꼴 크기 명령만 바꾼 크기를 띄운다', async ({ launch }) => {
  const { app, page } = await launch()
  await shellSize(page)
  const shown = await recordBadges(page)
  let now = { cols: 0, rows: 0 }
  const seen = await shown(async () => {
    await clickMenu(app, 'widen-cell')
    await clickMenu(app, 'increase-font-size')
    await expect(badges(page)).toHaveCount(1)
    now = await shellSize(page)
  })
  expect(seen).toEqual([`selected ${now.cols}×${now.rows}`])
})

test('Equalize Panes 와 경계 더블클릭은 바꾼 크기를 그 cell 의 pane 에 잠깐 띄우고, 크기가 그대로면 띄우지 않는다', async ({
  launch
}) => {
  test.setTimeout(60_000)
  const launched = await launch()
  const { app, page } = launched
  await split(app, page, 'split-right', 2)
  const even = await shellSize(page)
  const shown = await recordBadges(page)
  const equalize = () => clickMenu(app, 'equalize-panes')
  const widen = () =>
    shown(async () => {
      for (let i = 0; i < 3; i++) await page.keyboard.press('Control+Meta+ArrowLeft')
      await expectCols(page, even.cols + 3)
    })
  const flashed = (act: () => Promise<void>) =>
    shown(async () => {
      await act()
      await expect(page.locator('.size-badge')).toHaveCount(2)
    })
  const evenBadges = [
    expect.stringMatching(new RegExp(`^selected \\d+×${even.rows} ${even.cols}×${even.rows}$`))
  ]

  await test.step('single 보기의 Equalize Panes', async () => {
    await widen()
    expect(await flashed(equalize)).toEqual(evenBadges)
    expect(await shellSize(page)).toEqual(even)
  })

  await test.step('single 보기의 경계 더블클릭', async () => {
    await widen()
    expect(await flashed(() => handle(page).dblclick())).toEqual(evenBadges)
    expect(await shellSize(page)).toEqual(even)
  })

  await test.step('⌃⌘방향키를 누르고 있는 동안의 Equalize Panes', async () => {
    const seen = await flashed(async () => {
      await page.keyboard.down('Control')
      await page.keyboard.down('Meta')
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft')
      await expect(badges(page).nth(1)).toHaveText(`${even.cols + 3}×${even.rows}`)
      await equalize()
      await page.keyboard.up('Meta')
      await page.keyboard.up('Control')
    })
    expect(seen.slice(-1)).toEqual(evenBadges)
    expect(await shellSize(page)).toEqual(even)
  })

  await test.step('크기가 그대로일 때', async () => {
    const seen = await shown(async () => {
      await equalize()
      await handle(page).dblclick()
      await shellSize(page)
    })
    expect(seen).toEqual([])
  })

  await test.step('columns 보기의 Equalize Panes 와, 선택하지 않은 cell 의 오른쪽 끝 더블클릭', async () => {
    await toggleView(launched, 'columns')
    await expectCols(page, 80)
    const { rows } = await shellSize(page)
    const both = `80×${rows} 80×${rows}`
    const widenColumn = () =>
      shown(async () => {
        await page.keyboard.press('Control+Meta+ArrowRight')
        await expectCols(page, 81)
      })
    await widenColumn()
    expect(await flashed(equalize)).toEqual([`selected ${both}`])

    await widenColumn()
    await newWorkspace(launched, 2)
    await shellSize(page)
    const edge = page.locator('.panes:not(.selected) .cell-edge')
    expect(await flashed(() => edge.dblclick())).toEqual([`other ${both}`])
  })

  await test.step('행 수만 바뀌는 Equalize Panes 와 경계 더블클릭', async () => {
    await split(app, page, 'split-down', 2)
    const { cols, rows } = await shellSize(page)
    const down = page.locator('.panes.selected .split-handle.down')
    for (const act of [equalize, () => down.dblclick()]) {
      await shown(async () => {
        for (let i = 0; i < 3; i++) await page.keyboard.press('Control+Meta+ArrowUp')
        await expect.poll(() => shellSize(page)).toEqual({ cols, rows: rows + 3 })
      })
      expect(await flashed(act)).toEqual([
        expect.stringMatching(new RegExp(`^selected ${cols}×\\d+ ${cols}×${rows}$`))
      ])
    }
  })
})
