import type { Page } from '@playwright/test'
import {
  activeHeader,
  clickMenu,
  expect,
  focusPane,
  inProgram,
  newWorkspace,
  paneHeader,
  panes,
  programStatus,
  resizeBy,
  run,
  setZoom,
  shellSize,
  shellValue,
  split,
  test,
  toggleView,
  typesInto,
  cellGroups,
  cellViews,
  writeConfig
} from './app'

function bandBelowPane(page: Page): Promise<{ gap: number; above: number }> {
  return page.evaluate(() => {
    const card = document.querySelector('.panes.selected')!
    const r = card.querySelector('.cell-band')!.getBoundingClientRect()
    const pane = card.querySelector('.pane-header')!.getBoundingClientRect()
    return { gap: card.getBoundingClientRect().bottom - r.bottom, above: r.top - pane.bottom }
  })
}

test('pane 헤더를 누르면 그 pane 이 포커스를 받고 키가 그리로 간다', async ({ launch }) => {
  const { app, page } = await launch()
  await split(app, page, 'split-right', 2)

  await paneHeader(page, 0).click()

  await typesInto(page, 0, 'header')
  await paneHeader(page, 1).click()
  await typesInto(page, 1, 'again')
})

test('columns 에서 고르지 않은 cell 의 pane 헤더를 누르면 그 cell 을 고르고, pane 테두리가 그 pane 으로 옮겨 가고, 키가 그 pane 으로 간다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await newWorkspace(launched, 2)
  await toggleView({ app, page }, 'columns')
  const rings = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.columns .panes')].map((c) =>
        [...c.querySelectorAll('.pane')].map((p) => getComputedStyle(p, '::after').content)
      )
    )
  await expect.poll(rings).toEqual([['none'], ['""']])

  await cellViews(page).nth(0).locator('.pane-header').click()

  await expect(cellGroups(page).nth(0)).toHaveClass(/selected/)
  await expect.poll(rings).toEqual([['""'], ['none']])
  await typesInto(page, 0, 'other')
})

test('columns 의 cell 띠를 누르면 그 cell 을 고르고 키가 그리로 간다', async ({ launch }) => {
  const launched = await launch()
  const { app, page } = launched
  await newWorkspace(launched, 2)
  await toggleView({ app, page }, 'columns')
  const bands = page.locator('.cell-band')
  await expect(bands).toHaveCount(2)

  await bands.nth(0).click()

  await expect(cellGroups(page).nth(0)).toHaveClass(/selected/)
  await run(page, 'echo first-$((1+1))', 'first-2')
})

test('single 보기에서도 선택된 cell 의 띠만 보이고, 카드 맨 아래 pane 헤더 아래에 놓이며, 눌러도 키 입력이 터미널에 남는다', async ({
  launch
}) => {
  const launched = await launch()
  await newWorkspace(launched, 2)
  const { page } = launched
  const bands = page.locator('.cell-band')
  await expect(bands).toHaveCount(2)
  await expect(bands.nth(1)).toBeVisible()
  await expect(bands.nth(0)).toBeHidden()
  expect(await bandBelowPane(page)).toEqual({ gap: 0, above: 0 })

  await bands.nth(1).click()
  await run(page, 'echo keep-$((1+1))', 'keep-2')
})

test('pane 헤더에 마우스를 올리면 지금 cols×rows 를 tooltip 으로 보이고, 상태 아이콘과 알림 글은 자기 tooltip 을 보인다', async ({
  launch,
  dataDir
}) => {
  const { app, page } = await launch()
  await split(app, page, 'split-right', 2)
  const tip = page.locator('#app-tooltip')
  const tty = await shellValue(page, dataDir, 'right', '$(tty)')
  const shellText = async () => {
    const { cols, rows } = await shellSize(page)
    return `${cols}×${rows}`
  }

  await test.step('헤더는 지금 크기를 보이고, 떠 있는 동안 크기가 바뀌면 바뀐 크기를 보인다', async () => {
    const before = await shellText()
    await activeHeader(page).locator('.title').hover()
    await expect(tip).toHaveText(before)
    await clickMenu(app, 'increase-font-size')
    await expect(tip).toHaveText(/^\d+×\d+$/)
    await expect(tip).not.toHaveText(before)
    const after = (await tip.textContent())!
    await expect.poll(shellText).toBe(after)
  })

  await test.step('알림 글은 알림을, 그 pane 의 이름은 크기를 보인다', async () => {
    await focusPane(app, page, 'focus-pane-left', 0)
    await page.keyboard.type(`printf '\\033]9;hello\\007' > ${tty}\n`)
    const header = paneHeader(page, 1)
    await header.locator('.notification').hover()
    await expect(tip).toHaveText('hello')
    await header.locator('.title').hover()
    await expect(tip).toHaveText(/^\d+×\d+$/)
  })

  await test.step('상태 아이콘은 상태를 보인다', async () => {
    await inProgram(page)
    await page.keyboard.type(programStatus('working'))
    await expect(activeHeader(page)).toHaveClass(/working/)
    await activeHeader(page).locator('.status-icon').hover()
    await expect(tip).toHaveText('Working')
  })
})

async function measure(page: Page) {
  return page.evaluate(() => {
    const grid = document.querySelector('.panes.selected .grid')!.getBoundingClientRect()
    // pane 경계가 맞추는 격자이자 터미널의 글자 칸 크기.
    const vars = getComputedStyle(document.querySelector('.panes.selected')!)
    const cellWidth = parseFloat(vars.getPropertyValue('--cell'))
    const unit = parseFloat(vars.getPropertyValue('--row'))
    return [...document.querySelectorAll('.panes.selected .pane')].map((pane) => {
      const box = pane.getBoundingClientRect()
      const head = pane.querySelector('.pane-header')!.getBoundingClientRect()
      const screen = pane.querySelector('.xterm-screen')!.getBoundingClientRect()
      return {
        left: box.left - grid.left,
        right: box.right - grid.left,
        top: box.top - grid.top,
        bottom: box.bottom - grid.top,
        headTop: head.top - grid.top,
        headHeight: head.height,
        rows: Math.round(screen.height / unit),
        firstRow: screen.top - grid.top,
        unit,
        cellWidth,
        gridWidth: grid.width,
        gridHeight: grid.height
      }
    })
  })
}

/** 레이아웃이 px 를 1/64 단위로 반올림하므로, 글자 칸의 배수에서 벗어난 정도를 글자 칸에 대한 비율로 본다. */
const offGrid = (px: number, cell: number): number => Math.abs(px / cell - Math.round(px / cell))

function expectOnGrid(
  boxes: Awaited<ReturnType<typeof measure>>,
  header: 'bottom' | 'top' = 'bottom'
) {
  for (const b of boxes) {
    expect(b.headHeight).toBeCloseTo(b.unit, 1)
    if (header === 'bottom') {
      expect(b.headTop).toBeCloseTo(b.bottom - b.unit, 1)
      expect(b.firstRow).toBeCloseTo(b.top, 1)
    } else {
      expect(b.headTop).toBeCloseTo(b.top, 1)
      expect(b.firstRow).toBeCloseTo(b.top + b.unit, 1)
    }
    expect(offGrid(b.top, b.unit)).toBeLessThan(0.01)
    expect(offGrid(b.left, b.cellWidth)).toBeLessThan(0.01)
  }
}

function expectRowsMatch(boxes: Awaited<ReturnType<typeof measure>>) {
  for (const b of boxes) expect(b.rows).toBe(Math.floor((b.bottom - b.top) / b.unit + 1e-6) - 1)
}

for (const header of ['bottom', 'top'] as const) {
  test(`헤더가 ${header === 'bottom' ? '아래' : '위'}일 때 pane 을 나누면 경계가 행·열 격자에 놓여 나란한 pane 의 행이 이어지고, 경계선은 좌우 pane 사이에만 자리를 차지하지 않고 긋는다`, async ({
    launch,
    dataDir
  }) => {
    if (header === 'top') writeConfig(dataDir, '[layout]\nheader = "top"\n')
    const { app, page } = await launch()
    await split(app, page, 'split-right', 2)
    await split(app, page, 'split-down', 3)

    const [left, topRight, bottomRight] = await measure(page)
    expectOnGrid([left, topRight, bottomRight], header)
    expect(topRight.left).toBeCloseTo(left.right, 1)
    expect(bottomRight.top).toBeCloseTo(topRight.bottom, 1)
    expect(topRight.right).toBeCloseTo(left.gridWidth, 1)
    expect(bottomRight.bottom).toBeCloseTo(left.gridHeight, 1)
    expect(left.bottom).toBeCloseTo(left.gridHeight, 1)
    const lines = await page.evaluate(() =>
      [...document.querySelectorAll('.panes.selected .pane')].map(
        (p) => getComputedStyle(p, '::before').content
      )
    )
    expect(lines).toEqual(['none', '""', '""'])
    await expect(async () => expectRowsMatch(await measure(page))).toPass()

    if (header === 'bottom')
      await test.step('pane 을 나누면 pane 마다 cell 의 어느 가장자리에 닿는지 class 로 단다', async () => {
        const edges = await page.evaluate(() =>
          [...document.querySelectorAll('.panes.selected .pane')].map((p) =>
            ['left', 'top', 'right', 'bottom'].filter((e) => p.classList.contains(`at-${e}`))
          )
        )
        expect(edges).toEqual([
          ['left', 'top', 'bottom'],
          ['top', 'right'],
          ['right', 'bottom']
        ])
      })
  })
}

test('사이드바나 Canvas 를 열고 닫아도 pane 경계는 행·열 격자에 놓인다. pane 을 닫으면 남은 pane 이 다시 행·열 격자에 놓이고 행을 채운다', async ({
  launch
}) => {
  const { app, page } = await launch()
  await split(app, page, 'split-right', 2)
  await split(app, page, 'split-down', 3)

  await test.step('사이드바나 Canvas 를 열고 닫아도 pane 경계는 행·열 격자에 놓인다', async () => {
    for (const id of ['toggle-sidebar', 'toggle-canvas'] as const) {
      const before = await measure(page)
      await clickMenu(app, id)
      await expect
        .poll(async () => (await measure(page))[0].gridWidth)
        .not.toBe(before[0].gridWidth)
      expectOnGrid(await measure(page))
    }
  })

  await test.step('pane 을 닫으면 남은 pane 이 다시 행·열 격자에 놓이고 행을 채운다', async () => {
    await clickMenu(app, 'close-pane')

    await expect(panes(page)).toHaveCount(2)
    await expect(async () => expectRowsMatch(await measure(page))).toPass()
    expectOnGrid(await measure(page))
  })
})

test('줌 1.5 에서 행 높이가 소수이고 영역 높이가 행의 배수 근처여도, 모든 pane 이 격자에 놓이고 헤더를 뺀 높이를 행으로 채운다', async ({
  launch
}) => {
  const { app, page } = await launch()
  await setZoom(app, 1.5)
  await split(app, page, 'split-right', 2)
  await split(app, page, 'split-down', 3)
  expect((await measure(page))[0].unit % 1).not.toBe(0)

  for (const offset of [0, 0.25, 0.5, 0.75]) {
    const [box] = await measure(page)
    const target = (Math.floor(box.gridHeight / box.unit) + offset) * box.unit
    const factor = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()
    )
    await resizeBy(app, 0, Math.round((target - box.gridHeight) * factor))
    await expect(async () => {
      const boxes = await measure(page)
      expectOnGrid(boxes)
      expectRowsMatch(boxes)
    }).toPass()
  }
})

test('pane 헤더는 기본으로 pane 맨 아래에 있고 본문은 헤더 위에서 끝나며, 위아래로 나누면 위 pane 의 헤더가 경계가 된다', async ({
  launch
}) => {
  const { app, page } = await launch()
  await split(app, page, 'split-down', 2)
  const [top, bottom] = await measure(page)
  expectOnGrid([top, bottom])
  expect(top.headTop + top.headHeight).toBeCloseTo(bottom.top, 1)

  const covered = await page.evaluate(() => {
    const pane = document.querySelector('.panes.selected .pane')!
    const head = pane.querySelector('.pane-header')!
    const body = pane.querySelector('.body')!.getBoundingClientRect()
    const r = head.getBoundingClientRect()
    return {
      overlap: body.bottom - r.top,
      hit: head.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    }
  })
  expect(covered.overlap).toBeCloseTo(0, 1)
  expect(covered.hit).toBe(true)
})
