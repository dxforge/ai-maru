import type { Page } from '@playwright/test'
import {
  activePane,
  appRegionAt,
  cellGroups,
  cellItems,
  cellViews,
  clickMenu,
  cli,
  expect,
  focusPane,
  hoverCard,
  newCell,
  newWorkspace,
  paneBox,
  panes,
  resizeGridTo,
  restartWith,
  screen,
  settled,
  sidebarCard,
  split,
  test,
  toast,
  toggleView,
  typesInto,
  workspaceHeads
} from './app'

const paneRowsOf = (page: Page, cell: number) => cellGroups(page).nth(cell).locator('.pane-row')
const backgroundLine = (page: Page, cell: number) =>
  cellGroups(page).nth(cell).locator('.background-line')

test('background 로 돌린 pane 은 화면에서 빠져도 pty 가 돌고, 사이드바 줄을 누르면 원래 자리에 돌아와 포커스된다', async ({
  launch,
  dataDir
}) => {
  const { app, page } = await launch()
  await split(app, page, 'split-right', 2)
  await split(app, page, 'split-right', 3)
  await focusPane(app, page, 'focus-pane-left', 1)
  await typesInto(page, 1, 'middle')
  const middle = (await panes(page).nth(1).getAttribute('data-pty'))!

  await clickMenu(app, 'background-pane')
  await expect(panes(page).nth(1)).toHaveClass(/background/)
  await expect(panes(page).nth(1)).toBeHidden()
  const [left, right] = [await paneBox(page, 0), await paneBox(page, 2)]
  expect(right.x).toBeLessThan(left.x + left.width + 20)
  await expect(activePane(page)).toHaveCount(1)
  // DOM 포커스가 background 터미널에 남으면 이 입력이 그리로 간다.
  await page.keyboard.type('echo typed-$((2+3))\n')
  await expect(screen(page, activePane(page))).toShow('typed-5')

  await cli(dataDir, middle, ['pty', 'send', middle, 'echo while-away-$((1+1))\r'])
  const listed = await cli(dataDir, middle, ['pane', 'list'])
  const row = listed.split('\n').find((l) => l.includes(middle))!
  expect(row.split('\t').at(-1)).toBe('background')

  const rows = paneRowsOf(page, 0)
  await expect(rows).toHaveCount(3)
  await expect(backgroundLine(page, 0)).toHaveCount(1)
  const line = (await backgroundLine(page, 0).boundingBox())!
  for (const x of [line.x + 4, line.x + line.width - 4])
    expect(await appRegionAt(page, x, line.y + line.height / 2)).toBe('no-drag')
  await expect(await hoverCard(page, rows.nth(1))).toHaveCount(1)
  await backgroundLine(page, 0).hover()
  await expect(sidebarCard(page)).toBeVisible()
  await expect(sidebarCard(page).locator('.section.current')).toHaveCount(0)
  await expect(rows.nth(2)).toHaveAttribute('aria-label', /\. Background$/)
  await expect(rows.nth(1)).not.toHaveAttribute('aria-label', /\. Background$/)

  await rows.nth(2).click()
  await expect(panes(page).nth(1)).not.toHaveClass(/background/)
  await expect(backgroundLine(page, 0)).toHaveCount(0)
  await expect(panes(page).nth(1).locator('.terminal-view')).toHaveClass(/active/)
  await expect(screen(page, 1)).toShow('while-away-2')
  const [l, m, r] = [await paneBox(page, 0), await paneBox(page, 1), await paneBox(page, 2)]
  expect(l.x).toBeLessThan(m.x)
  expect(m.x).toBeLessThan(r.x)
})

test('cell 의 마지막 pane 을 background 로 돌려도 cell 은 사이드바에 남고 선택은 옆 cell 로 가며, 그 줄을 누르면 다시 나온다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await newCell(launched, 2)
  const pty = (await panes(page).first().getAttribute('data-pty'))!
  await typesInto(page, 0, 'last')
  await clickMenu(app, 'background-pane')

  await expect(cellItems(page)).toHaveCount(2)
  await expect(backgroundLine(page, 1)).toHaveCount(0)
  await expect(paneRowsOf(page, 1).first()).toHaveAttribute('aria-label', /\. Background$/)
  await expect(page.locator('.panes.empty')).toHaveCount(1)
  await expect(page.locator('.panes.empty')).toBeHidden()
  await expect(cellItems(page).nth(0)).toHaveClass(/focused/)
  await page.keyboard.type('echo other-$((4+4))\n')
  await expect(screen(page, activePane(page))).toShow('other-8')

  await clickMenu(app, 'next-cell')
  await expect(cellItems(page).nth(0)).toHaveClass(/focused/)

  await paneRowsOf(page, 1).first().click()
  await expect(page.locator('.panes.empty')).toHaveCount(0)
  await expect(panes(page)).toHaveCount(1)
  await expect(panes(page).first()).toHaveAttribute('data-pty', pty)
  await expect(screen(page, 0)).toShow('last-2')
})

test('background 로 둔 채 다시 띄워도 background 로 뜨고, 꺼내면 같은 pty 다', async ({
  launch
}) => {
  const { app, page } = await launch()
  await split(app, page, 'split-right', 2)
  await typesInto(page, 1, 'kept')
  const pty = await panes(page).nth(1).getAttribute('data-pty')
  await clickMenu(app, 'background-pane')
  await expect(panes(page).nth(1)).toHaveClass(/background/)

  await restartWith(app)
  const { page: again } = await launch()
  await expect(panes(again)).toHaveCount(2)
  await expect(panes(again).nth(1)).toHaveClass(/background/)
  await paneRowsOf(again, 0).nth(1).click()
  await expect(panes(again).nth(1)).not.toHaveClass(/background/)
  await expect(panes(again).nth(1)).toHaveAttribute('data-pty', pty!)
  await expect(screen(again, 1)).toShow('kept-2')
})

test('background pty 가 끝나면 그 줄이 사라지고, cell 의 마지막 pane 이었으면 cell 이 닫힌다', async ({
  launch,
  dataDir
}) => {
  const launched = await launch()
  const { app, page } = launched
  await split(app, page, 'split-right', 2)
  // 셸이 입력을 받기 전에 보내면 pty 를 찾지 못하거나 `exit` 가 처리되지 않으므로, 먼저 셸에 입력이 닿는 것을 본다.
  await typesInto(page, 1, 'second')
  const second = (await panes(page).nth(1).getAttribute('data-pty'))!
  await clickMenu(app, 'background-pane')
  await expect(paneRowsOf(page, 0)).toHaveCount(2)
  await cli(dataDir, second, ['pty', 'send', second, 'exit\r'])
  await expect(paneRowsOf(page, 0)).toHaveCount(1)
  await expect(panes(page)).toHaveCount(1)

  await newCell(launched, 2)
  await typesInto(page, 0, 'only')
  const only = (await panes(page).first().getAttribute('data-pty'))!
  await clickMenu(app, 'background-pane')
  await expect(page.locator('.panes.empty')).toHaveCount(1)
  await cli(dataDir, only, ['pty', 'send', only, 'exit\r'])
  await expect(cellItems(page)).toHaveCount(1)
  await expect(page.locator('.panes.empty')).toHaveCount(0)
})

test('maru pane new --background 로 띄운 pane 은 background 로 pty 가 돌고, 사이드바 줄을 누르면 나온다', async ({
  launch
}) => {
  const { page } = await launch()
  await page.keyboard.type(`maru pane new --background bash -c 'echo started-$((3+4)); read x'\n`)
  await expect(panes(page)).toHaveCount(2)
  await expect(panes(page).nth(1)).toHaveClass(/background/)
  await expect(panes(page).nth(0).locator('.terminal-view')).toHaveClass(/active/)
  const rows = paneRowsOf(page, 0)
  await expect(rows.nth(1)).toHaveAttribute('aria-label', /\. Background$/)
  await rows.nth(1).click()
  await expect(panes(page).nth(1)).not.toHaveClass(/background/)
  await expect(screen(page, 1)).toShow('started-7')
})

test('maru cell new --background 로 연 cell 은 화면에 뜨지 않고, 사이드바 줄로 꺼내면 같은 pty 다', async ({
  launch,
  dataDir
}) => {
  const { page } = await launch()
  await typesInto(page, 0, 'caller')
  const caller = (await panes(page).first().getAttribute('data-pty'))!
  // 끝 상태만 보면 새 cell 이 잠깐 보였다가 숨은 경우를 놓치므로, 새 cell 이 그려지거나 class 가 바뀔 때마다 그 상태를 남긴다.
  await page.evaluate(() => {
    const seen: string[] = []
    ;(window as unknown as { seen: string[] }).seen = seen
    const note = (el: Element): void => {
      if (!el.classList.contains('panes')) return
      const shown = Array.from(el.querySelectorAll('.pane')).some((p) => !p.matches('.background'))
      seen.push(
        `${(el as HTMLElement).dataset.cell}:${el.matches('.empty') ? 'empty' : 'shown'}:${shown}`
      )
    }
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'attributes') note(r.target as Element)
        r.addedNodes.forEach((n) => n instanceof Element && note(n))
      }
    }).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class']
    })
  })

  const out = await cli(dataDir, caller, [
    'cell',
    'new',
    '--background',
    'bash',
    '-c',
    'echo started-$((5+6)); read x'
  ])
  const [head, row] = out.trim().split('\n')
  expect(head).toBe('PANE\tPTY\tCELL')
  const [, pty, cell] = row.split('\t')
  await expect(cellItems(page)).toHaveCount(2)
  const opened = page.locator(`.panes[data-cell="${cell}"]`)
  await expect(opened).toHaveClass(/empty/)
  await expect(opened).toBeHidden()
  await expect(opened.locator('.pane')).toHaveClass(/background/)
  await expect(opened.locator('.pane')).toHaveAttribute('data-pty', pty)
  await expect(cellItems(page).nth(0)).toHaveClass(/focused/)
  await expect(panes(page).first().locator('.terminal-view')).toHaveClass(/active/)
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen)
  expect(seen.filter((s) => s.startsWith(`${cell}:`))).not.toHaveLength(0)
  expect(seen.filter((s) => s.startsWith(`${cell}:`) && !s.endsWith(':empty:false'))).toEqual([])
  const listed = (await cli(dataDir, caller, ['pane', 'list']))
    .split('\n')
    .find((l) => l.includes(pty))!
  expect(listed.split('\t').at(-1)).toBe('background')

  await expect(paneRowsOf(page, 1).first()).toHaveAttribute('aria-label', /\. Background$/)
  await paneRowsOf(page, 1).first().click()
  await expect(opened).not.toHaveClass(/empty/)
  await expect(opened).toHaveClass(/selected/)
  await expect(panes(page)).toHaveCount(1)
  await expect(panes(page).first()).toHaveAttribute('data-pty', pty)
  await expect(panes(page).first()).not.toHaveClass(/background/)
  await expect(screen(page, 0)).toShow('started-11')
})

test('maru pane background 로 떠 있는 pane 을 돌리고, ⌘P 전환기에서 그 pane 을 고르면 꺼낸다. 다른 pane 이 maru pane background 로 포커스 없는 pane 을 돌려도 입력창의 포커스는 그대로다', async ({
  launch,
  dataDir
}) => {
  const { app, page } = await launch()
  await split(app, page, 'split-right', 2)

  await test.step('maru pane background 로 떠 있는 pane 을 돌리고, ⌘P 전환기에서 그 pane 을 고르면 꺼낸다', async () => {
    await typesInto(page, 1, 'sent')
    const pty = (await panes(page).nth(1).getAttribute('data-pty'))!
    const listed = await cli(dataDir, pty, ['pane', 'list'])
    const id = listed
      .split('\n')
      .find((l) => l.includes(pty))!
      .split('\t')[0]
    expect(await cli(dataDir, pty, ['pane', 'background', id])).toBe('')
    await expect(panes(page).nth(1)).toHaveClass(/background/)
    await expect(panes(page).nth(0).locator('.terminal-view')).toHaveClass(/active/)
    await cli(dataDir, pty, ['pane', 'background', id])
    await expect(panes(page).nth(1)).toHaveClass(/background/)

    await clickMenu(app, 'go-to-pane')
    const items = page.locator('.palette.switcher .pane-item')
    await expect(items).toHaveCount(2)
    await items.nth(1).click()
    await expect(panes(page).nth(1)).not.toHaveClass(/background/)
    await expect(panes(page).nth(1).locator('.terminal-view')).toHaveClass(/active/)
    await expect(screen(page, 1)).toShow('sent-2')
  })

  await test.step('다른 pane 이 maru pane background 로 포커스 없는 pane 을 돌려도 입력창의 포커스는 그대로다', async () => {
    const pty = (await panes(page).nth(1).getAttribute('data-pty'))!
    const other = (await panes(page).nth(0).getAttribute('data-pty'))!
    const id = (await cli(dataDir, pty, ['pane', 'list']))
      .split('\n')
      .find((l) => l.includes(other))!
      .split('\t')[0]
    const head = page.locator('.sidebar .workspace-head').nth(0)
    await head.hover()
    await head.locator('.workspace-menu-button').click()
    const input = page.locator('.sidebar .workspace-name-input')
    await expect(input).toBeFocused()

    await cli(dataDir, pty, ['pane', 'background', id])
    await expect(panes(page).nth(0)).toHaveClass(/background/)
    await expect(input).toBeFocused()
  })
})

test('background 로 띄운 pane 은 보이는 pane 을 나눠도 터미널 크기가 바뀌지 않는다', async ({
  launch,
  dataDir
}) => {
  const { app, page } = await launch()
  await typesInto(page, 0, 'first')
  const shown = (await panes(page).first().getAttribute('data-pty'))!
  const opened = await cli(dataDir, shown, ['pane', 'new', '--background'])
  const pty = opened.trim().split('\n')[1].split('\t')[1]
  let n = 0
  const sizeOf = async (): Promise<string> => {
    const re = new RegExp(`size${++n}=(\\d+x\\d+)`)
    await cli(dataDir, pty, ['pty', 'send', pty, `echo size${n}=$(stty size | tr ' ' x)\r`])
    let found: string | undefined
    await expect
      .poll(async () => (found = (await cli(dataDir, pty, ['pty', 'read', pty])).match(re)?.[1]))
      .toBeTruthy()
    return found!
  }
  const before = await sizeOf()
  await split(app, page, 'split-right', 3)
  await split(app, page, 'split-right', 4)
  expect(await sizeOf()).toBe(before)
})

const paneIdOf = async (dataDir: string, caller: string, pty: string): Promise<string> =>
  (await cli(dataDir, caller, ['pane', 'list']))
    .split('\n')
    .find((l) => l.includes(pty))!
    .split('\t')[0]

const cliError = (dataDir: string, caller: string, args: string[]): Promise<string> =>
  cli(dataDir, caller, args).then(
    (out) => Promise.reject(new Error(`succeeded: ${out}`)),
    (err: { stderr: string }) => err.stderr
  )

test('maru pane foreground 는 다른 cell 의 background pane 을 원래 자리로 되돌리고 그 cell 과 pane 으로 화면과 포커스를 옮긴다. --no-focus 면 보던 cell·입력·스크롤이 그대로다', async ({
  launch,
  dataDir
}) => {
  const launched = await launch()
  const { app, page } = launched
  await toggleView(launched, 'columns')
  await split(app, page, 'split-right', 2)
  await split(app, page, 'split-right', 3)
  await focusPane(app, page, 'focus-pane-left', 1)
  await typesInto(page, 1, 'middle')
  const middle = (await panes(page).nth(1).getAttribute('data-pty'))!
  const id = await paneIdOf(dataDir, middle, middle)
  await cli(dataDir, middle, ['pane', 'background', id])
  const pane = page.locator(`.pane[data-pty="${middle}"]`)
  await expect(pane).toHaveClass(/background/)
  await newCell(launched, 2)
  await typesInto(page, 0, 'other')
  // 왼쪽 cell 이 넓어지면 앱이 스크롤을 옮겨 보던 cell 을 화면의 같은 x 에 둔다. 그래서 `scrollLeft` 가 아니라 그 x 를 잰다.
  const viewed = async (): Promise<number> => (await cellViews(page).nth(1).boundingBox())!.x
  const x = await settled(viewed)
  const order = (): Promise<number[]> =>
    cellViews(page)
      .first()
      .evaluate((cell) =>
        [...cell.querySelectorAll('.pane')].map(
          (e) => e.getBoundingClientRect().x - cell.getBoundingClientRect().x
        )
      )

  await test.step('--no-focus 면 원래 자리로 돌아오되 보던 cell·입력·스크롤은 그대로다', async () => {
    expect(await cli(dataDir, middle, ['pane', 'foreground', '--no-focus', id])).toBe('')
    await expect(pane).not.toHaveClass(/background/)
    await expect(cellViews(page).nth(1)).toHaveClass(/selected/)
    await expect(panes(page).first().locator('.terminal-view')).toHaveClass(/active/)
    const [l, m, r] = await order()
    expect(l).toBeLessThan(m)
    expect(m).toBeLessThan(r)
    expect(await settled(viewed)).toBe(x)
    await page.keyboard.type('echo kept-$((2+5))\n')
    await expect(screen(page, 0)).toShow('kept-7')
  })

  await test.step('--no-focus 없이 부르면 그 cell 을 고르고 그 pane 에 입력이 간다', async () => {
    await cli(dataDir, middle, ['pane', 'background', id])
    await expect(pane).toHaveClass(/background/)
    expect(await cli(dataDir, middle, ['pane', 'foreground', id])).toBe('')
    await expect(cellViews(page).nth(0)).toHaveClass(/selected/)
    await expect(pane).not.toHaveClass(/background/)
    await expect(pane.locator('.terminal-view')).toHaveClass(/active/)
    await page.keyboard.type('echo back-$((3+5))\n')
    await expect(screen(page, pane)).toShow('back-8')
  })

  await test.step('이미 보이는 pane 이면 배치는 그대로이고, --no-focus 가 없을 때만 그 pane 으로 옮긴다', async () => {
    await clickMenu(app, 'next-cell')
    await expect(cellViews(page).nth(1)).toHaveClass(/selected/)
    const before = await order()
    await cli(dataDir, middle, ['pane', 'foreground', '--no-focus', id])
    await expect(cellViews(page).nth(1)).toHaveClass(/selected/)
    await cli(dataDir, middle, ['pane', 'foreground', id])
    await expect(cellViews(page).nth(0)).toHaveClass(/selected/)
    await expect(pane.locator('.terminal-view')).toHaveClass(/active/)
    expect(await order()).toEqual(before)
  })

  await test.step('없는 pane 이면 오류로 끝난다', async () => {
    expect(await cliError(dataDir, middle, ['pane', 'foreground', 'n-0000ffff'])).toContain(
      'no pane n-0000ffff'
    )
  })
})

test('maru pane foreground --no-focus 로 같은 cell 의 pane 을 되돌리면 배치가 바뀐 cell 의 오른쪽 끝에 놓이고 치던 터미널에 입력이 계속 간다', async ({
  launch,
  dataDir
}) => {
  const { app, page } = await launch()
  await split(app, page, 'split-right', 2)
  const back = (await panes(page).nth(1).getAttribute('data-pty'))!
  const id = await paneIdOf(dataDir, back, back)
  await cli(dataDir, back, ['pane', 'background', id])
  await split(app, page, 'split-down', 3)
  const typing = activePane(page)
  await typesInto(page, 2, 'typing')
  const typingPty = (await typing.getAttribute('data-pty'))!

  await cli(dataDir, back, ['pane', 'foreground', '--no-focus', id])
  const pane = page.locator(`.pane[data-pty="${back}"]`)
  await expect(pane).not.toHaveClass(/background/)
  const shown = await paneBox(page, 1)
  for (const i of [0, 2]) {
    const other = await paneBox(page, i)
    expect(shown.x).toBeGreaterThan(other.x + other.width - 20)
  }
  await expect(page.locator(`.pane[data-pty="${typingPty}"] .terminal-view`)).toHaveClass(/active/)
  expect(
    await page.evaluate(
      (pty) =>
        !!document.querySelector(`.pane[data-pty="${pty}"]`)?.contains(document.activeElement),
      typingPty
    )
  ).toBe(true)
  await page.keyboard.type('echo still-$((6+1))\n')
  await expect(screen(page, page.locator(`.pane[data-pty="${typingPty}"]`))).toShow('still-7')
})

test('maru pane foreground 는 되돌릴 자리가 없으면 토스트 없이 no space 오류로 끝나고 pane 은 background 로, 포커스는 치던 pane 에 남는다. 사이드바 줄을 누르면 토스트를 띄운다', async ({
  launch,
  dataDir
}) => {
  const { app, page } = await launch()
  // 하한 두 개(글자 칸 46개)는 들어가고 세 개(글자 칸 69개)는 들어가지 않는 폭이다.
  await resizeGridTo(app, page, 58)
  await split(app, page, 'split-right', 2)
  const back = (await panes(page).nth(1).getAttribute('data-pty'))!
  const id = await paneIdOf(dataDir, back, back)
  await cli(dataDir, back, ['pane', 'background', id])
  await split(app, page, 'split-right', 3)
  const typing = (await activePane(page).getAttribute('data-pty'))!

  expect(await cliError(dataDir, back, ['pane', 'foreground', id])).toContain(
    'no space to bring the pane back'
  )
  const pane = page.locator(`.pane[data-pty="${back}"]`)
  await expect(pane).toHaveClass(/background/)
  await expect(toast(page)).toHaveCount(0)
  await expect(activePane(page)).toHaveAttribute('data-pty', typing)
  await page.keyboard.type('echo still-$((2+2))\n')
  await expect(screen(page, activePane(page))).toShow('still-4')

  await paneRowsOf(page, 0).and(page.locator('[aria-label$=". Background"]')).click()
  await expect(toast(page)).toContainText('No space for a new pane')
  await expect(pane).toHaveClass(/background/)
})

test('maru pane foreground --no-focus 는 모든 pane 이 숨어 고른 cell 이 없으면 그 cell 을 고르고, 열려 있던 ⌘P 전환기의 입력창은 포커스를 지킨다', async ({
  launch,
  dataDir
}) => {
  const { app, page } = await launch()
  const pty = (await panes(page).first().getAttribute('data-pty'))!
  const id = await paneIdOf(dataDir, pty, pty)
  await cli(dataDir, pty, ['pane', 'background', id])
  await expect(page.locator('.panes.empty')).toHaveCount(1)
  await clickMenu(app, 'go-to-pane')
  const query = page.locator('.palette.switcher .query')
  await expect(query).toBeFocused()

  expect(await cli(dataDir, pty, ['pane', 'foreground', '--no-focus', id])).toBe('')
  const pane = page.locator(`.pane[data-pty="${pty}"]`)
  await expect(pane).not.toHaveClass(/background/)
  await expect(pane.locator('.terminal-view')).toHaveClass(/active/)
  await expect(cellViews(page).nth(0)).toHaveClass(/selected/)
  await expect(query).toBeFocused()
})

test('maru pane foreground 는 다른 workspace 의 pane 이면 접힌 그 workspace 를 펴고 그 pane 으로 키 입력을 옮긴다', async ({
  launch,
  dataDir
}) => {
  const launched = await launch()
  const { app, page } = launched
  await split(app, page, 'split-right', 2)
  const back = (await panes(page).nth(1).getAttribute('data-pty'))!
  const id = await paneIdOf(dataDir, back, back)
  await cli(dataDir, back, ['pane', 'background', id])
  await newWorkspace(launched, 2)
  await workspaceHeads(page).nth(0).click()
  await expect(workspaceHeads(page).nth(0)).toHaveAttribute('aria-label', /^Expand /)

  expect(await cli(dataDir, back, ['pane', 'foreground', id])).toBe('')
  await expect(workspaceHeads(page).nth(0)).toHaveAttribute('aria-label', /^Collapse /)
  const pane = page.locator(`.pane[data-pty="${back}"]`)
  await expect(pane.locator('.terminal-view')).toHaveClass(/active/)
  await page.keyboard.type('echo moved-$((3+4))\n')
  await expect(screen(page, pane)).toShow('moved-7')
})
