import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  appRegionAt,
  canvasButton,
  canvasGrip,
  canvasPanel,
  canvasSettled,
  canvasWidth,
  cellItems,
  cellSize,
  CLASSIC_SCROLLBARS,
  collapseSidebar,
  clickMenu,
  dragCanvas,
  expect,
  gapAfterLastCell,
  grabHandle,
  newCell,
  openCanvas,
  openPalette,
  openWindowCanvas,
  putCanvas,
  restartWith,
  run,
  screen,
  settled,
  shellSize,
  test,
  toggleView,
  watchTerminalWidths,
  windowCanvas,
  windowCanvasResizer,
  windowCanvasWidth,
  writeConfig
} from './app'

const panel = canvasPanel
const titles = (page: Page) => panel(page).locator('.cards .title')
const markdown = (page: Page) => panel(page).locator('.markdown')
const card = (page: Page, id: string) => panel(page).locator(`.card[data-id="${id}"]`)

const nextFrame = (page: Page) =>
  page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())))

// 포인터를 제목 줄에 올려 버튼을 띄우고, `ARM_MS`(`StreamRow.vue`)가 지나 `.tools` 에 `ready` 클래스가 붙기를
// 기다린다. 올린 뒤 한 프레임을 기다리는 것은 올리기 전부터 붙어 있던 `ready` 클래스를 보지 않기 위해서다.
async function showTools(row: Locator): Promise<void> {
  await row.locator('.head').first().hover()
  await nextFrame(row.page())
  await expect(row.locator('.tools').first()).toHaveClass(/ready/)
}

async function removeButton(row: Locator): Promise<Locator> {
  await showTools(row)
  return row.locator('.remove')
}

/** 커서가 패널 안에 있으면 다음 문서가 쌓이므로 패널 밖으로 옮긴다. */
async function clearCanvas(page: Page): Promise<void> {
  const cards = panel(page).locator('.cards .card')
  for (let n = await cards.count(); n > 0; n--) {
    // 스크롤해 둔 문서는 제목 줄이 화면 밖에 있다.
    await panel(page)
      .locator('.scroll')
      .evaluate((el) => el.scrollTo(0, 0))
    await (await removeButton(cards.first())).click()
    await expect(cards).toHaveCount(n - 1)
  }
  await leavePanel(page)
}

test('마크다운을 넣으면 패널이 열려 GFM 으로 렌더되고 셸이 보는 폭이 줄어들며, 허용한 HTML 태그만 요소로 남고, 목록의 제목은 본문 heading 과 같은 글자로 보인다', async ({
  launch
}) => {
  const { app, page } = await launch()
  await test.step('마크다운을 넣으면 패널이 열려 GFM 으로 렌더되고, 셸이 보는 폭이 줄어든다', async () => {
    const before = await shellSize(page)

    await putCanvas(app, {
      id: 'a',
      kind: 'markdown',
      text: '# 설계 초안\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n~~old~~\n\n- [x] done\n'
    })

    await expect(panel(page)).toBeVisible()
    await expect(titles(page)).toHaveText(['설계 초안'])
    await expect(markdown(page).locator('h1')).toHaveText('설계 초안')
    await expect(markdown(page).locator('table td')).toHaveText(['1', '2'])
    await expect(markdown(page).locator('del')).toHaveText('old')
    await expect(markdown(page).locator('input[type=checkbox]')).toBeChecked()
    await expect.poll(async () => (await shellSize(page)).cols).toBeLessThan(before.cols)
  })

  await test.step('목록의 제목은 본문 heading 과 같은 글자로 보인다', async () => {
    await clearCanvas(page)
    await putCanvas(app, {
      id: 'a',
      kind: 'markdown',
      text: '# Tom &amp; *J &lt;3&gt;* [&copy;](https://x) &#38; `&amp;` \\&amp;'
    })

    const body = await markdown(page).locator('h1').textContent()
    expect(body).toBe('Tom & J <3> © & &amp; &amp;')
    await expect(titles(page)).toHaveText(body!)
  })

  await test.step('문서 안의 HTML 은 허용한 태그만 요소로 남고 스크립트는 돌지 않으며, 이미지는 대체 텍스트만 남는다', async () => {
    await clearCanvas(page)
    await putCanvas(app, {
      id: 'a',
      kind: 'markdown',
      text: [
        'before <kbd>⌘K</kbd>',
        '<div class="palette-backdrop" popover><input placeholder="fake">backdrop</div>',
        '<img src="x" onerror="window.pwned = 1"> <img src="https://example.com/raw.png">',
        '<script>window.pwned = 2</script>',
        '![원격 그림](https://example.com/a.png) ![상대 그림](./a.png)',
        'after'
      ].join('\n\n')
    })

    await expect(markdown(page)).toContainText('after')
    await expect(markdown(page).locator('kbd')).toHaveText('⌘K')
    await expect(markdown(page)).toContainText('backdrop')
    await expect(markdown(page)).toContainText('원격 그림 상대 그림')
    await expect(page.locator('.palette-backdrop, [placeholder="fake"]')).toHaveCount(0)
    await expect(markdown(page).locator('[popover]')).toHaveCount(0)
    await expect(markdown(page).locator('script, img')).toHaveCount(0)
    expect(await page.evaluate(() => (window as { pwned?: number }).pwned)).toBeUndefined()
  })
})

test('single 에서 문서가 오면 창 Canvas 가 열려 셸이 보는 폭이 줄고, Toggle Canvas 로 닫으면 넓어지며, 문서가 오면 다시 열린다', async ({
  launch
}) => {
  const { app, page } = await launch()
  const before = await shellSize(page)
  await putCanvas(app, { id: 'a', kind: 'markdown', text: 'first', title: 'A' })
  await expect(windowCanvas(page)).toBeVisible()
  await expect.poll(async () => (await shellSize(page)).cols).toBeLessThan(before.cols)

  await clickMenu(app, 'toggle-canvas')
  await expect(windowCanvas(page)).toBeHidden()
  // 문서를 받은 cell 의 Canvas 도 열렸지만 single 에서는 그리지 않으므로 셸 폭을 줄이지 않는다.
  await expect.poll(async () => (await shellSize(page)).cols).toBe(before.cols)
  await expect(page.locator('.panes .canvas')).toHaveCount(0)

  await putCanvas(app, { id: 'b', kind: 'markdown', text: 'second', title: 'B' })
  await expect(windowCanvas(page)).toBeVisible()
  await expect(card(page, 'b').locator('.markdown')).toHaveText('second')
})

test('columns 에서 cell Canvas 를 × 로 닫으면 Toggle Cell Canvas 를 누르거나 문서가 올 때 다시 열린다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await toggleView(launched, 'columns')
  await putCanvas(app, { id: 'a', kind: 'markdown', text: 'first', title: 'A' })
  await expect(panel(page)).toBeVisible()
  await expect(windowCanvas(page)).toHaveCount(0)

  await panel(page).getByRole('button', { name: 'Close Canvas' }).click()
  await expect(panel(page)).toBeHidden()
  await clickMenu(app, 'toggle-cell-canvas')
  await expect(panel(page)).toBeVisible()
  await expect(card(page, 'a').locator('.markdown')).toHaveText('first')

  await clickMenu(app, 'toggle-cell-canvas')
  await expect(panel(page)).toBeHidden()
  await putCanvas(app, { id: 'b', kind: 'markdown', text: 'second', title: 'B' })
  await expect(panel(page)).toBeVisible()
  await expect(card(page, 'b').locator('.markdown')).toHaveText('second')
})

test('single 에서 cell 을 바꿔도 창 Canvas 는 같은 폭으로 열린 채 고른 cell 의 문서를 보이고, panel bar 의 Canvas 아이콘·Toggle Canvas 로 여닫는다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  const win = windowCanvas(page)
  await newCell(launched, 2)
  await putCanvas(app, { id: 'b', kind: 'markdown', text: 'second', title: 'B' })
  await canvasSettled(page)
  await expect(canvasButton(page)).toHaveAttribute('aria-pressed', 'true')
  await expect(win.locator('.cards .title')).toHaveText(['B'])
  const width = await windowCanvasWidth(page)

  await cellItems(page).nth(0).click()
  await expect(win.locator('.cards .title')).toHaveCount(0)
  await expect(win).toBeVisible()
  expect(await windowCanvasWidth(page)).toBe(width)
  await putCanvas(app, { id: 'a', kind: 'markdown', text: 'first', title: 'A' })
  await expect(win.locator('.cards .title')).toHaveText(['A'])
  await cellItems(page).nth(1).click()
  await expect(win.locator('.cards .title')).toHaveText(['B'])
  expect(await windowCanvasWidth(page)).toBe(width)

  await canvasButton(page).click()
  await expect(win).toBeHidden()
  await expect(canvasButton(page)).toHaveAttribute('aria-pressed', 'false')
  await cellItems(page).nth(0).click()
  await expect(win).toBeHidden()
  await clickMenu(app, 'toggle-canvas')
  await expect(win).toBeVisible()
  await win.locator('.view').click()
  await expect(win.locator('.menu .current')).toHaveText('Current cell')
  await expect(win.locator('.menu .current .check svg')).toHaveCount(1)
})

const menuItem = (app: ElectronApplication, id: string) =>
  app.evaluate(({ Menu }, id) => {
    const item = Menu.getApplicationMenu()!.getMenuItemById(id)!
    return { enabled: item.enabled, accelerator: item.accelerator ?? null }
  }, id)

test('보기를 바꾸면 그 보기의 Canvas 만 보이고, 열림은 보기마다 따로이며, 메뉴·팔레트와 ⌥⌘B·panel bar 의 Canvas 아이콘은 보이는 Canvas 를 여닫고, 꺼진 명령은 메뉴를 눌러도 아무것도 바꾸지 않는다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  const cellPanel = page.locator('.panes.selected .canvas')

  await test.step('single 에서는 Toggle Canvas 만 켜지고 ⌥⌘B 가 걸린다', async () => {
    await openCanvas(launched)
    expect(await menuItem(app, 'toggle-canvas')).toEqual({
      enabled: true,
      accelerator: 'Alt+Command+B'
    })
    for (const id of ['toggle-cell-canvas', 'move-cell-canvas-left', 'move-cell-canvas-right'])
      expect(await menuItem(app, id)).toEqual({ enabled: false, accelerator: null })
    // `clickMenu` 는 꺼진 항목도 누른다. 켜져 있었다면 cell Canvas 가 왼쪽으로 옮겨, 다음 단계에서 cell 끝에 잡이가 없다.
    await clickMenu(app, 'move-cell-canvas-left')
  })

  await test.step('columns 로 가면 창 Canvas 는 빠지고, 문서를 받은 cell 의 Canvas 가 열려 보인다', async () => {
    await toggleView(launched, 'columns')
    await expect(windowCanvas(page)).toHaveCount(0)
    await expect(page.locator('.resizer.canvas-edge')).toHaveCount(0)
    await expect(cellPanel).toBeVisible()
    await expect(page.locator('.panes.selected .cell-canvas-edge')).toHaveCount(1)
    await expect
      .poll(() => menuItem(app, 'toggle-cell-canvas'))
      .toEqual({
        enabled: true,
        accelerator: 'Alt+Command+B'
      })
    expect(await menuItem(app, 'toggle-canvas')).toEqual({ enabled: false, accelerator: null })
    expect((await menuItem(app, 'move-cell-canvas-left')).enabled).toBe(true)
    // 켜져 있었다면 창 Canvas 가 닫혀, single 로 돌아왔을 때 보이지 않는다.
    await clickMenu(app, 'toggle-canvas')
  })

  await test.step('columns 의 팔레트에는 cell Canvas 의 명령이 있고 Toggle Canvas 는 없다', async () => {
    await openPalette(launched)
    await page.keyboard.type('canvas')
    await expect(page.locator('.palette .item')).toHaveText([
      'Toggle Cell Canvas⌥⌘B',
      'Move Cell Canvas Left',
      'Move Cell Canvas Right'
    ])
    await page.keyboard.press('Escape')
    await expect(page.locator('.palette')).toHaveCount(0)
  })

  await test.step('columns 의 panel bar 아이콘은 고른 cell 의 Canvas 를 여닫는다', async () => {
    await expect(canvasButton(page)).toHaveAttribute('aria-pressed', 'true')
    await canvasButton(page).click()
    await expect(cellPanel).toBeHidden()
    await expect(canvasButton(page)).toHaveAttribute('aria-pressed', 'false')
  })

  await test.step('single 로 돌아오면 창 Canvas 는 열려 있던 그대로 보이고, 닫힌 cell Canvas 는 columns 에서 닫힌 채다', async () => {
    await toggleView(launched, 'single')
    await expect(windowCanvas(page)).toBeVisible()
    await expect(cellPanel).toHaveCount(0)
    await expect
      .poll(() => menuItem(app, 'toggle-canvas'))
      .toEqual({ enabled: true, accelerator: 'Alt+Command+B' })
    expect(await menuItem(app, 'toggle-cell-canvas')).toEqual({ enabled: false, accelerator: null })
    await clickMenu(app, 'toggle-canvas')
    await expect(windowCanvas(page)).toBeHidden()
    await toggleView(launched, 'columns')
    await expect(cellPanel).toBeHidden()
    await toggleView(launched, 'single')
    await expect(windowCanvas(page)).toBeHidden()
  })
})

test('Canvas 폭을 끄는 도중 보기를 바꾸면 끌기가 끝나, 빠진 Canvas 의 폭은 보기를 바꾼 때의 폭 그대로다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched

  await test.step('single 에서 창 Canvas 를 끄는 도중 columns 로 가도 창 Canvas 의 폭은 그대로다', async () => {
    await openCanvas(launched)
    const width = (await windowCanvasWidth(page)) + 30
    await grabHandle(page, windowCanvasResizer(page), -30)
    await expect.poll(() => windowCanvasWidth(page)).toBe(width)
    await toggleView(launched, 'columns')
    await page.mouse.move(100, 300, { steps: 4 })
    await page.mouse.up()
    await toggleView(launched, 'single')
    expect(await windowCanvasWidth(page)).toBe(width)
  })

  await test.step('columns 에서 cell Canvas 를 끄는 도중 single 로 가도 cell Canvas 의 폭은 그대로다', async () => {
    await toggleView(launched, 'columns')
    // 오른쪽에 붙은 Canvas 의 잡이는 cell 끝이라, 눌러 둔 채면 화면 끝에서 영역을 밀어 폭이 계속 바뀐다.
    await clickMenu(launched.app, 'move-cell-canvas-left')
    await expect(page.locator('.panes.selected .canvas .grip')).toBeVisible()
    const grip = (await canvasGrip(page).boundingBox())!
    const width = (await canvasWidth(page)) + 30
    await grabHandle(page, canvasGrip(page), 30)
    await expect.poll(() => canvasWidth(page)).toBe(width)
    await toggleView(launched, 'single')
    await page.mouse.move(grip.x + 150, grip.y, { steps: 4 })
    await page.mouse.up()
    await toggleView(launched, 'columns')
    expect(await canvasWidth(page)).toBe(width)
  })
})

test('문서 안의 링크를 누르면 창은 그대로이고 그 주소를 바깥에서 연다', async ({ launch }) => {
  const { app, page } = await launch()
  await app.evaluate(({ shell }) => {
    const opened: string[] = []
    ;(globalThis as { opened?: string[] }).opened = opened
    shell.openExternal = async (url: string) => void opened.push(url)
  })
  const url = page.url()
  await putCanvas(app, { id: 'a', kind: 'markdown', text: '[site](https://example.com/x)' })
  await expect(markdown(page).locator('a')).toHaveCount(1)

  // 막힌 이동 뒤에는 playwright 의 locator 가 멈춰서, 누르는 것부터는 페이지 안에서 한다.
  await page.evaluate(() => {
    document.querySelector<HTMLAnchorElement>('.markdown a')!.click()
    window.open('https://example.com/y')
    location.href = 'file:///etc/hosts'
  })

  await expect
    .poll(() => app.evaluate(() => (globalThis as { opened?: string[] }).opened?.toSorted()))
    .toEqual(['https://example.com/x', 'https://example.com/y'])
  expect(
    await page.evaluate(() => [location.href, document.querySelectorAll('.xterm-screen').length])
  ).toEqual([url, 1])
})

function mixedDoc(bytes: number): string {
  const blocks: string[] = []
  for (let n = 0, length = 0; length < bytes; n++) {
    const b = [
      `## Section ${n}`,
      `Paragraph ${n} with **bold**, *em*, \`code\` and [a link](https://example.com/${n}). ` +
        'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor.',
      `- item ${n}\n- item with \`code\`\n- item three`,
      '```ts\nconst x = ' +
        n +
        '\nfunction f() {\n  return x * 2 // ' +
        'wide '.repeat(30) +
        '\n}\n```',
      '| a | b | c |\n| - | - | - |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |',
      `> quote ${n}\n> more`
    ].join('\n\n')
    blocks.push(b)
    length += b.length + 2
  }
  return [...blocks, 'END-MARK'].join('\n\n')
}

// 한 번에 렌더하면 1 MB 문서에서 창이 1.3 초 넘게 멈추고, 묶음으로 나눠 렌더하면 2 MB 문서에서 가장 긴 longtask 가
// 330 ms 였다(잰 값). 한도는 그 사이로 잡는다.
const LONG_TASK_LIMIT = 1_000

async function watchLongTasks(page: Page): Promise<() => Promise<number[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { longTasks: number[] }
    w.longTasks = []
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.longTasks.push(e.duration)
    }).observe({ type: 'longtask' })
  })
  return () => page.evaluate(() => (window as unknown as { longTasks: number[] }).longTasks)
}

test('큰 문서를 넣으면 위에서부터 채워 끝까지 그리고, 그동안 터미널은 입력을 받아 보인다', async ({
  launch
}) => {
  test.setTimeout(120_000)
  const { app, page } = await launch()
  const longTasks = await watchLongTasks(page)
  const end = markdown(page).getByText('END-MARK')
  // 셸이 문서를 넣은 뒤에 뜨면 입력이 보이기 전에 다 그릴 수 있으므로 셸을 먼저 띄워 둔다.
  await run(page, 'echo ready-$((1+1))', 'ready-2')
  await putCanvas(app, { id: 'a', kind: 'markdown', text: mixedDoc(2_000_000), title: 'A' })
  await expect(markdown(page).locator('h2').first()).toHaveText('Section 0')
  await expect(end).toHaveCount(0)
  // 그리는 동안에는 키 이벤트마다 그리던 묶음이 끝나기를 기다린다. 글자마다 보내면 다 그린 뒤에야 입력이 끝나므로
  // 한 번에 보낸다.
  await page.keyboard.insertText('echo typed-$((1+1000))')
  await page.keyboard.press('Enter')
  await expect(screen(page)).toShow('typed-1001')
  await expect(end).toHaveCount(0)

  await expect(end).toBeVisible({ timeout: 60_000 })
  expect(await markdown(page).locator('h2').count()).toBe(
    await markdown(page).locator('pre').count()
  )
  expect(Math.max(...(await longTasks()))).toBeLessThan(LONG_TASK_LIMIT)
})

test('marked 가 lexing 하지 못하는 큰 문서도 Markdown 이라는 제목의 카드에 원문 글자로 보인다', async ({
  launch
}) => {
  test.setTimeout(120_000)
  const { app, page } = await launch()
  const longTasks = await watchLongTasks(page)
  const text = '# big\n' + 'line\n'.repeat(3_000_000) + 'END-MARK\n'
  await putCanvas(app, { id: 'a', kind: 'markdown', text })
  await expect(titles(page)).toHaveText(['Markdown'])
  await expect(markdown(page).getByText('END-MARK')).toBeVisible({ timeout: 60_000 })
  await expect(markdown(page).locator('h1')).toHaveCount(0)
  expect(await markdown(page).evaluate((el) => el.textContent!.length)).toBe(text.length)
  expect(Math.max(...(await longTasks()))).toBeLessThan(LONG_TASK_LIMIT)
})

const mermaid = (source: string) => '```mermaid\n' + source + '\n```'
const diagrams = (page: Page) => markdown(page).locator('.diagram .zoom-view > svg')
// mermaid 내장 테마 `default` 의 노드 채움색이다.
const LIGHT_NODE = 'rgb(236, 236, 255)'
const nodeFill = (page: Page) =>
  diagrams(page)
    .first()
    .locator('.node rect')
    .first()
    .evaluate((el) => getComputedStyle(el).fill)

test('앱 테마의 밝기가 바뀌면 떠 있는 다이어그램을 그 밝기로 다시 그리고, 다이어그램 라벨의 HTML 은 popover 를 띄우지 못한다', async ({
  launch,
  dataDir
}) => {
  const { app, page } = await launch()
  await test.step('앱 테마의 밝기가 바뀌면 떠 있는 다이어그램을 그 밝기의 mermaid 테마로 다시 그린다', async () => {
    await putCanvas(app, { id: 'a', kind: 'markdown', text: mermaid('flowchart LR\n  A --> B') })
    await expect(diagrams(page)).toHaveCount(1)
    const dark = await nodeFill(page)
    expect(dark).not.toBe(LIGHT_NODE)
    writeConfig(dataDir, '[terminal]\ntheme = "Catppuccin Latte"\n')
    await expect.poll(() => nodeFill(page)).toBe(LIGHT_NODE)
    await expect(diagrams(page)).toHaveCount(1)
    writeConfig(dataDir, '[terminal]\ntheme = "Catppuccin Mocha"\n')
    await expect.poll(() => nodeFill(page)).toBe(dark)
  })

  await test.step('다이어그램 라벨의 HTML 이 popover 를 띄우지 못한다', async () => {
    await clearCanvas(page)
    const labels = [
      '<button popovertarget=p class=icon-button style=color:red>open</button><div id=p popover>fake</div>',
      '<button commandfor=q command=show-popover>command</button><div id=q popover>fake</div>',
      '<button commandfor=d command=show-modal>modal</button><dialog id=d>fake</dialog>'
    ]
    await putCanvas(app, {
      id: 'a',
      kind: 'markdown',
      text: mermaid(`flowchart LR\n${labels.map((l, i) => `  N${i}["${l}"]`).join('\n')}`)
    })
    const button = (text: string) => diagrams(page).locator('button', { hasText: text })
    await expect(button('open')).toHaveClass('icon-button')
    for (const text of ['open', 'command', 'modal']) await button(text).click()
    await expect(page.locator(':popover-open, dialog[open]')).toHaveCount(0)
    await expect(diagrams(page).locator('[popover], [popovertarget], dialog')).toHaveCount(0)
  })
})

test('svg 블록은 블록마다 가둬 그려 블록 안 스타일이 앱에 새지 않고 테마 색 변수를 따르며, 카드 너비에 맞춰 확대·축소 상자에 보이고, 원문 버튼으로 원문과 그림을 오간다', async ({
  launch,
  dataDir
}) => {
  const { app, page } = await launch()
  const csp: string[] = []
  // 이벤트 속성은 sanitize 가 지우기 전, `DOMPurify` 가 문서의 CSP 를 물려받은 `DOMParser` 로 읽을 때 막혔다는 보고를 남긴다.
  // 실행되지 않으므로 그 보고는 빼고, 블록의 스타일·이미지가 막힌 보고가 없는지만 본다.
  page.on('console', (m) => {
    const text = m.text()
    if (
      text.includes('Content Security Policy') &&
      !text.startsWith('Executing inline event handler')
    )
      csp.push(text)
  })
  const RED = 'rgb(255, 0, 0)'
  const source =
    '<svg viewBox="0 0 3000 300"><style>h1, p, .title { color: red !important }</style>' +
    '<rect class="box" width="3000" height="300" style="fill: var(--accent)"/>' +
    '<image href="x" onerror="window.leaked = 1"/><script>window.leaked = 1</script>' +
    '<a class="out" href="https://example.com/rich"><text x="10" y="150">out</text></a>' +
    '<marker id="head"/><rect id="body"/></svg>'
  const fixed =
    '<svg viewBox="0 0 10 10"><style>svg { position: fixed; inset: 0 }</style><rect width="10" height="10"/></svg>'
  const own =
    '<svg viewBox="0 0 10 10"><style>svg { fill: rgb(0, 128, 0) }</style><rect width="10" height="10"/></svg>'
  const nested =
    '<svg viewBox="0 0 10 10"><g fill="red"><svg width="10" height="10"><rect width="10" height="10"/></svg></g></svg>'
  await putCanvas(app, { id: 'b', kind: 'markdown', text: '# Other\n\nplain', title: 'B' })
  await putCanvas(app, {
    id: 'a',
    kind: 'markdown',
    text: [
      '# Rich',
      ...[source, fixed, own, nested].map((s) => '```svg\n' + s + '\n```'),
      'after'
    ].join('\n\n'),
    title: 'A'
  })
  const doc = card(page, 'a').locator('.markdown')
  const box = doc.locator('.svg-block').first()
  const rect = box.locator('rect.box')
  await expect(rect).toBeVisible()
  await expect(doc.locator('pre')).toHaveCount(4)
  for (const pre of await doc.locator('pre').all()) await expect(pre).toBeHidden()

  await test.step('블록마다 shadow root 에 담겨 블록 안 스타일이 앱의 제목·글·다른 문서에 걸리지 않는다', async () => {
    const hosts = await doc.evaluate((el) =>
      [...el.querySelectorAll('.svg-block .zoom-view > div')].map((h) => Boolean(h.shadowRoot))
    )
    expect(hosts).toEqual([true, true, true, true])
    for (const el of [
      doc.locator('h1'),
      doc.locator('p', { hasText: 'after' }),
      card(page, 'b').locator('h1')
    ])
      expect(await el.evaluate((e) => getComputedStyle(e).color)).not.toBe(RED)
    expect(
      await titles(page)
        .first()
        .evaluate((e) => getComputedStyle(e).color)
    ).not.toBe(RED)
  })

  await test.step('스크립트와 이벤트 속성은 돌지 않고, position: fixed 는 블록 밖을 덮지 않는다', async () => {
    expect(await page.evaluate(() => (window as { leaked?: number }).leaked)).toBeUndefined()
    // 블록 안 `id` 는 shadow tree 에 있어 `document` 의 속성을 덮지 않는다.
    expect(
      await page.evaluate(() => [document.head.nodeName, document.body.nodeName, 'body' in window])
    ).toEqual(['HEAD', 'BODY', false])
    // `inset: 0` 인 고정 크기 그림은 담는 상자의 가운데에 놓인다. 블록이 가두지 못하면 창 가운데에 놓인다.
    // 카드 너비가 바뀌는 중일 수 있어 두 상자를 한 번에 잰다.
    const centers = await doc
      .locator('.svg-block .zoom-view')
      .nth(1)
      .evaluate((el) =>
        [el, el.firstElementChild!.shadowRoot!.querySelector('svg')!].map((e) => {
          const r = e.getBoundingClientRect()
          return [r.x + r.width / 2, r.y + r.height / 2]
        })
      )
    expect(centers[1][0]).toBeCloseTo(centers[0][0], 0)
    expect(centers[1][1]).toBeCloseTo(centers[0][1], 0)
    expect(csp).toEqual([])
  })

  await test.step('viewBox 비율대로 카드 너비에 맞춰 줄고, 포인터를 올리면 확대·축소 버튼이 보인다', async () => {
    // 문서가 그려지는 동안 카드 너비가 바뀌므로, 두 너비를 한 번에 재어 같아질 때까지 기다린다.
    const widths = () =>
      box.evaluate((el) => {
        const host = el.querySelector('.zoom-view > div')!
        const shown = host.shadowRoot!.querySelector('rect')!.getBoundingClientRect()
        return [
          el.querySelector('.zoom-view')!.clientWidth,
          shown.width,
          shown.width / shown.height
        ]
      })
    await expect
      .poll(async () => {
        const [view, width] = await widths()
        return Math.abs(view - width) < 1
      })
      .toBe(true)
    expect((await widths())[2]).toBeCloseTo(10, 1)
    await box.hover()
    await expect(box.locator('.zoom-bar')).toBeVisible()
  })

  await test.step('블록 안 색 변수는 앱 테마를 따라, 테마를 바꾸면 그 색으로 바뀐다', async () => {
    const color = (name: string) =>
      page.evaluate((name) => {
        const probe = document.createElement('i')
        probe.style.color = getComputedStyle(document.documentElement).getPropertyValue(name)
        document.body.append(probe)
        const c = getComputedStyle(probe).color
        probe.remove()
        return c
      }, name)
    const accent = () => color('--accent')
    const fill = () => rect.evaluate((e) => getComputedStyle(e).fill)
    // `fill` 을 적지 않은 도형은 글자색으로 칠하고, 블록 안 `<style>` 이 루트 `svg` 에 준 `fill` 은 그 기본값을 이긴다.
    const fills = () =>
      doc.evaluate((el) =>
        // 포인터를 올린 블록의 `.zoom-view` 에는 스크롤바 요소도 붙는다.
        [...el.querySelectorAll('.svg-block .zoom-view > div')]
          .flatMap((h) => h.shadowRoot ?? [])
          .slice(1)
          .map((root) => getComputedStyle(root.querySelector('rect')!).fill)
      )
    expect(await fills()).toEqual([await color('--fg'), 'rgb(0, 128, 0)', RED])
    const dark = await accent()
    expect(await fill()).toBe(dark)
    writeConfig(dataDir, '[terminal]\ntheme = "Catppuccin Latte"\n')
    await expect.poll(accent).not.toBe(dark)
    expect(await fill()).toBe(await accent())
  })

  await test.step('원문 버튼을 누르면 그림 대신 원문이 보이고 확대·축소 버튼은 숨으며, 다시 누르면 그림으로 돌아간다', async () => {
    const toggle = box.getByRole('button', { name: 'Show source' })
    const code = box.locator('pre.zoom-source')
    await box.hover()
    await toggle.click()
    await expect(code).toBeVisible()
    await expect(code).toHaveText(source)
    await expect(rect).toBeHidden()
    await expect(box.getByRole('button', { name: 'Zoom in' })).toBeHidden()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await toggle.click()
    await expect(rect).toBeVisible()
    await expect(code).toHaveCount(0)
    await expect(box.getByRole('button', { name: 'Zoom in' })).toBeVisible()
  })

  await test.step('블록 안 링크를 누르면 창은 그대로이고 그 주소를 바깥에서 연다', async () => {
    await app.evaluate(({ shell }) => {
      const opened: string[] = []
      ;(globalThis as { opened?: string[] }).opened = opened
      shell.openExternal = async (url: string) => void opened.push(url)
    })
    const url = page.url()
    // `will-navigate` 가 navigation 을 막은 뒤에는 playwright 의 locator 가 멈추므로, 클릭은 페이지 안에서 보낸다.
    await page.evaluate(() =>
      document
        .querySelector('.svg-block .zoom-view > div')!
        .shadowRoot!.querySelector('a.out')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    )
    await expect
      .poll(() => app.evaluate(() => (globalThis as { opened?: string[] }).opened))
      .toEqual(['https://example.com/rich'])
    expect(page.url()).toBe(url)
  })
})

test('문서가 들어오거나 패널의 버튼을 눌러도 키 입력은 터미널로 간다', async ({ launch }) => {
  const { app, page } = await launch()
  let n = 0
  const typesIntoTerminal = async () => {
    n += 1
    await page.keyboard.type(`echo typed-$((${n}+1000))\n`)
    await expect(screen(page)).toShow(`typed-${n + 1000}`)
  }
  await putCanvas(app, { id: 'a', kind: 'markdown', text: 'doc', title: 'A' })
  await putCanvas(app, { id: 'b', kind: 'markdown', text: 'doc', title: 'B' })
  await expect(panel(page)).toBeVisible()
  await typesIntoTerminal()

  await titles(page).filter({ hasText: 'A' }).click()
  await typesIntoTerminal()
  await panel(page).locator('.collapse-all').click()
  await typesIntoTerminal()
  await panel(page).locator('.expand-all').click()
  await typesIntoTerminal()
  await showTools(card(page, 'a'))
  await card(page, 'a').locator('.copy').click()
  await expect(card(page, 'a').locator('.copy')).toHaveClass(/done/)
  await typesIntoTerminal()
  // 대화상자를 취소하면 ✓ 가 되지 않는다.
  await stubSaveDialog(app, [undefined])
  await showTools(card(page, 'a'))
  await card(page, 'a').locator('.save').click()
  await expect.poll(() => savePaths(app)).toHaveLength(1)
  await typesIntoTerminal()
  await expect(card(page, 'a').locator('.save')).not.toHaveClass(/done/)
  await (await removeButton(card(page, 'b'))).click()
  await expect(titles(page)).toHaveText(['A'])
  await typesIntoTerminal()
  await panel(page).getByRole('button', { name: 'Close Canvas' }).click()
  await expect(panel(page)).toBeHidden()
  await typesIntoTerminal()
  await canvasButton(page).click()
  await expect(windowCanvas(page)).toBeVisible()
  await typesIntoTerminal()
  await windowCanvas(page).locator('.collapse-all').click()
  await typesIntoTerminal()
  await canvasButton(page).click()
  await expect(windowCanvas(page)).toBeHidden()
  await typesIntoTerminal()
})

const long = (tag: string) => Array.from({ length: 200 }, (_, i) => `${tag} line ${i}`).join('\n\n')

// 패널 폭 transition 이 끝나기 전에 스크롤하면 폭이 넓어지면서 줄이 다시 감겨 scrollTop 이 맞지 않는다.
const settle = (page: Page) =>
  expect.poll(() => panel(page).evaluate((el) => el.getAnimations().length)).toBe(0)

// 같은 채널의 IPC 는 보낸 순서대로 오고 한 메시지의 listener 는 붙인 순서대로 불리므로, 앱보다 뒤에 붙인 이 listener
// 가 센 수만큼 앱이 문서를 받았다.
async function countPuts(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { puts?: number; maru: { onCanvasPut(cb: () => void): void } }
    if (w.puts === undefined) w.maru.onCanvasPut(() => w.puts!++)
    w.puts = 0
  })
  return () => page.evaluate(() => (window as unknown as { puts: number }).puts)
}

const held = (page: Page) => panel(page).locator('.held')

// Canvas 는 창 오른쪽에 있으므로 왼쪽 위 끝은 패널 밖이다.
const leavePanel = (page: Page) => page.mouse.move(1, 1)

test('커서가 패널 안에 있는 동안 온 문서는 쌓이고 커서가 나가거나 보기를 바꾸면 받은 순서대로 끼우며, ✕ 위에서 다른 ✕ 로 옮겨도 그 사이에 끼지 않는다', async ({
  launch
}) => {
  const { app, page } = await launch()
  await test.step('커서가 패널 안에 있는 동안 온 문서는 끼우지 않고 수만 보이며, 커서가 나가면 받은 순서대로 끼운다', async () => {
    await putCanvas(app, { id: 'a', kind: 'markdown', text: 'first', title: 'A' })
    await putCanvas(app, { id: 'b', kind: 'markdown', text: 'second', title: 'B' })
    await expect(markdown(page)).toHaveText(['second', 'first'])
    await settle(page)
    const puts = await countPuts(page)

    await card(page, 'a').locator('.markdown').hover()
    await putCanvas(app, { id: 'c', kind: 'markdown', text: 'third', title: 'C' })
    await putCanvas(app, { id: 'a', kind: 'markdown', text: 'first2', title: 'A' })
    await putCanvas(app, { id: 'd', kind: 'markdown', text: 'fourth', title: 'D' })
    await expect.poll(puts).toBe(3)
    await expect(titles(page)).toHaveText(['B', 'A'])
    await expect(markdown(page)).toHaveText(['second', 'first'])
    await expect(held(page)).toHaveText(/3 new/)

    await leavePanel(page)
    await expect(titles(page)).toHaveText(['D', 'C', 'B', 'A'])
    await expect(markdown(page)).toHaveText(['fourth', 'third', 'second', 'first2'])
    await expect(held(page)).toHaveCount(0)
  })

  await test.step('커서가 패널 안에 있는 채 보기를 바꿔 패널이 빠지면 쌓인 문서를 끼운다', async () => {
    await card(page, 'a').locator('.markdown').hover()
    await putCanvas(app, { id: 'e', kind: 'markdown', text: 'fifth', title: 'E' })
    await expect(held(page)).toHaveText(/1 new/)
    await toggleView({ app, page }, 'columns')
    await toggleView({ app, page }, 'single')
    await expect(titles(page)).toHaveText(['E', 'D', 'C', 'B', 'A'])
    await leavePanel(page)
  })

  await test.step('✕ 위에서 다른 ✕ 로 옮겨도 그 사이에 문서가 끼지 않아, 누르면 커서 아래의 그 문서가 지워진다', async () => {
    await clearCanvas(page)
    await putCanvas(app, { id: 'a', kind: 'markdown', text: 'first', title: 'A' })
    await putCanvas(app, { id: 'b', kind: 'markdown', text: 'second', title: 'B' })
    await expect(markdown(page)).toHaveText(['second', 'first'])
    await settle(page)
    const puts = await countPuts(page)

    await (await removeButton(card(page, 'b'))).hover()
    await putCanvas(app, { id: 'd', kind: 'markdown', text: 'new', title: 'D' })
    await expect.poll(puts).toBe(1)
    await (await removeButton(card(page, 'a'))).hover()
    await page.mouse.down()
    await page.mouse.up()
    await expect(titles(page)).toHaveText(['B'])

    await leavePanel(page)
    await expect(titles(page)).toHaveText(['D', 'B'])
  })
})

test('고전 스크롤바 설정에서도 Canvas 의 스크롤바는 자리를 차지하지 않고, 트랙을 누르면 숨은 뒤에도 한 페이지 넘어가며 터미널이 포커스를 지킨다', async ({
  launch
}) => {
  const { app, page } = await launch({}, undefined, CLASSIC_SCROLLBARS)
  await test.step('고전 스크롤바 설정에서도 Canvas 의 스크롤바는 자리를 차지하지 않아 고정된 제목 줄이 카드와 같은 폭이고, 스크롤을 멈춰 숨은 뒤에도 트랙을 누르면 한 페이지 넘어간다', async () => {
    const scroller = panel(page).locator('.scroll')
    await putCanvas(app, { id: 'b', kind: 'markdown', text: long('b'), title: 'B' })
    await settle(page)
    await titles(page).filter({ hasText: 'B' }).click()
    await expect(card(page, 'b').locator('.markdown')).toHaveCount(0)
    await leavePanel(page)
    await putCanvas(app, { id: 'a', kind: 'markdown', text: long('a'), title: 'A' })
    await settle(page)
    await scroller.evaluate((el) => el.scrollTo(0, 1000))

    const pinned = panel(page).locator('.pins.bottom .row[data-id="b"]')
    await expect(pinned).toBeVisible()
    expect(await scroller.evaluate((el: HTMLElement) => el.offsetWidth - el.clientWidth)).toBe(0)
    const pinnedBox = (await pinned.boundingBox())!
    const rowBox = (await card(page, 'b').locator('.row').boundingBox())!
    expect(pinnedBox.x).toBeCloseTo(rowBox.x, 0)
    expect(pinnedBox.width).toBeCloseTo(rowBox.width, 0)

    const bar = scroller.locator('> .os-scrollbar-vertical')
    await expect(bar).toHaveClass(/os-scrollbar-auto-hide-hidden/)
    const box = (await bar.boundingBox())!
    // clientHeight 는 정수로 반올림되지만 한 페이지는 소수 높이만큼 넘어간다.
    const [before, height] = await scroller.evaluate((el) => [
      el.scrollTop,
      el.getBoundingClientRect().height
    ])
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeCloseTo(before + height, 0)
  })

  await test.step('고전 스크롤바 설정에서 Canvas 의 스크롤바 트랙을 눌러도 터미널이 포커스를 지킨다', async () => {
    await clearCanvas(page)
    await putCanvas(app, { id: 'a', kind: 'markdown', text: long('a'), title: 'A' })
    await settle(page)
    const focused = () =>
      page.evaluate(() => document.activeElement?.closest('.terminal-view.active') !== null)
    expect(await focused()).toBe(true)

    const scroller = panel(page).locator('.scroll')
    const box = (await scroller.locator('> .os-scrollbar-vertical').boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 4)
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    expect(await focused()).toBe(true)
  })
})

test('터미널에서 maru canvas put 으로 보낸 마크다운이 패널에 렌더되고 id 가 찍힌다', async ({
  launch
}) => {
  const { page } = await launch()
  await page.keyboard.type("printf '# From CLI\\n\\nbody' | maru canvas put; echo code-$?\n")
  await expect(panel(page)).toBeVisible()
  await expect(titles(page)).toHaveText(['From CLI'])
  await expect(markdown(page).locator('h1')).toHaveText('From CLI')
  await expect(screen(page)).toShow(/[0-9a-f]{8}-[0-9a-f]{4}-/)
  await expect(screen(page)).toShow('code-0')
})

const mcpLine = (msg: object) => `'${JSON.stringify({ jsonrpc: '2.0', ...msg })}'`

test('maru mcp 에 canvas_put 을 부르면 패널에 렌더되고 문서 id 를 답한다', async ({ launch }) => {
  const { page } = await launch()
  const init = mcpLine({ id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
  const put = mcpLine({
    id: 1,
    method: 'tools/call',
    params: { name: 'canvas_put', arguments: { text: '# From MCP', id: 'mcp-doc' } }
  })
  await page.keyboard.type(`printf '%s\\n' ${init} ${put} | maru mcp; echo code-$?\n`)
  await expect(titles(page)).toHaveText(['From MCP'])
  await expect(markdown(page).locator('h1')).toHaveText('From MCP')
  await expect(screen(page)).toShow('"text":"mcp-doc"')
  await expect(screen(page)).toShow('code-0')
})

test('maru canvas put 과 maru mcp 의 file 로 넣은 코드 파일은 강조한 코드 뷰로 보이고, 같은 파일을 다시 넣으면 그 문서가 바뀐다', async ({
  launch,
  dataDir
}) => {
  const { page } = await launch()
  writeFileSync(join(dataDir, 'repro.cjs'), 'const a = 1\n')
  await run(page, `cd '${dataDir}'; maru canvas put ./repro.cjs; echo code-$?`, 'code-0')
  await expect(titles(page)).toHaveText(['repro.cjs'])
  await expect(panel(page).locator('.code .text span').first()).toHaveText('const')

  writeFileSync(join(dataDir, 'repro.cjs'), 'let b = 2\n')
  const put = mcpLine({
    id: 1,
    method: 'tools/call',
    params: { name: 'canvas_put', arguments: { file: 'repro.cjs', title: 'Repro' } }
  })
  await run(page, `printf '%s\\n' ${put} | maru mcp; echo code-$((1+2))`, 'code-3')
  await expect(titles(page)).toHaveText(['Repro'])
  await expect(panel(page).locator('.code .text span').first()).toHaveText('let')
})

const viewButton = (page: Page) => panel(page).locator('.views .view')
const viewMenu = (page: Page) => panel(page).locator('.views .menu')
test('두 cell 이 같은 id 로 보낸 문서는 따로 남고, 접기와 ✕ 는 그 cell 의 문서에만 미친다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await putCanvas(app, { id: 'f', kind: 'markdown', text: 'one', title: 'From first' })
  await newCell(launched, 2)
  await putCanvas(app, { id: 'f', kind: 'markdown', text: 'two', title: 'From second' })
  await expect(titles(page)).toHaveText(['From second'])

  await viewButton(page).click()
  await viewMenu(page).locator('.all').click()
  await expect(titles(page)).toHaveText(['From second', 'From first'])
  await expect(card(page, 'f')).toHaveCount(2)
  await expect(markdown(page)).toHaveText(['two', 'one'])

  await titles(page).filter({ hasText: 'From first' }).click()
  await expect(markdown(page)).toHaveText(['two'])
  await (await removeButton(card(page, 'f').filter({ hasText: 'From second' }))).click()
  await expect(titles(page)).toHaveText(['From first'])
})

test('maru canvas rm 은 부른 cell 의 그 id 문서만 지우고, 없는 id 면 이유와 함께 실패한다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await putCanvas(app, { id: 'f', kind: 'markdown', text: 'one', title: 'From first' })
  await newCell(launched, 2)
  await putCanvas(app, { id: 'f', kind: 'markdown', text: 'two', title: 'From second' })
  await viewButton(page).click()
  await viewMenu(page).locator('.all').click()
  await leavePanel(page)
  await expect(titles(page)).toHaveText(['From second', 'From first'])

  await run(page, 'maru canvas rm f; echo rm-$?', 'rm-0')
  await expect(titles(page)).toHaveText(['From first'])
  await run(page, 'maru canvas rm f; echo again-$?', 'again-1')
  await expect(screen(page)).toShow(/no document f in cell c-[0-9a-f]+\n/)
  await expect(titles(page)).toHaveText(['From first'])
})

test('maru canvas put 은 다른 cell 을 보는 중에도, 접은 카드를 같은 id 로 바꿀 때도, 커서가 패널 안에 있을 때도 그리지 못한 블록을 알리고, maru canvas list·get 은 아직 끼우지 않은 문서도 읽는다', async ({
  launch,
  dataDir
}) => {
  const launched = await launch()
  const { app, page } = launched
  const first = await page.locator('.panes.selected').getAttribute('data-cell')
  await putCanvas(app, { id: 'seen', kind: 'markdown', text: 'first cell', title: 'Seen' })
  await newCell(launched, 2)
  writeFileSync(join(dataDir, 'bad.md'), '# Bad\n\n```mermaid\ngraph LR\n  A -->\n```\n')
  writeFileSync(join(dataDir, 'bad2.md'), '# Bad\n\nmore\n\n```mermaid\ngraph LR\n  A -->\n```\n')
  writeFileSync(join(dataDir, 'held.md'), '# Held\n\n```svg\n<svg></svg>\n```\n')
  await run(page, `cd '${dataDir}'; echo ready`, 'ready')

  await test.step('다른 cell 을 보는 중이면 문서는 보이지 않아도 오류가 id 다음에 오고 성공으로 끝난다', async () => {
    await expect(panel(page)).toBeVisible()
    await viewButton(page).click()
    await viewMenu(page).locator(`[data-cell="${first}"]`).click()
    await leavePanel(page)
    await expect(titles(page)).toHaveText(['Seen'])
    await run(page, 'maru canvas put --id bad < bad.md; echo put-$?', 'put-0')
    await expect(screen(page)).toShow(
      /bad\n그리지 못한 블록 1개:\n- 1번째 그림 블록\(mermaid, 문서 3번째 줄부터\):/
    )
    await expect(titles(page)).toHaveText(['Seen'])
  })

  await test.step('접은 카드를 같은 id 로 바꿔도 새 원문의 줄로 알린다', async () => {
    await viewButton(page).click()
    await viewMenu(page).locator('.current').click()
    await leavePanel(page)
    await expect(titles(page)).toHaveText(['Bad'])
    await titles(page).click()
    await leavePanel(page)
    await expect(card(page, 'bad').locator('.markdown')).toHaveCount(0)
    await run(page, 'maru canvas put --id bad < bad2.md; echo again-$?', 'again-0')
    await expect(screen(page)).toShow('- 1번째 그림 블록(mermaid, 문서 5번째 줄부터):')
  })

  await test.step('커서가 패널 안에 있어 끼우지 않은 문서도 검사해 알리고, list·get 이 읽는다', async () => {
    await card(page, 'bad').hover()
    await run(page, 'maru canvas put --id held < held.md; echo held-$?', 'held-0')
    await expect(screen(page)).toShow('- 1번째 그림 블록(svg, 문서 3번째 줄부터):')
    await expect(held(page)).toHaveText(/1 new/)
    await run(page, 'maru canvas list | cut -f2,3; echo listed', 'listed')
    await expect(screen(page)).toShow(/ID\s+TITLE\nheld\s+Held\nbad\s+Bad\n/)
    await run(page, 'maru canvas get held; echo got', 'got')
    await expect(screen(page)).toShow('<svg></svg>')
    await expect(titles(page)).toHaveText(['Bad'])
  })
})

test('입력이 16 MiB 아래여도 escape 한 요청 줄이 넘으면 앱의 이유와 함께 실패한다', async ({
  launch
}) => {
  const { page } = await launch()
  await page.keyboard.type(
    "head -c 9000000 /dev/zero | tr '\\0' '\"' | maru canvas put; echo code-$?\n"
  )
  await expect(screen(page)).toShow('code-1', { timeout: 20_000 })
  await expect(screen(page)).toShow('request line exceeds')
  await expect(panel(page)).toBeHidden()
})

test('Canvas 를 열고 닫는 동안에는 터미널 크기를 맞추지 않고 폭이 다 바뀐 뒤 한 번 맞추며, 닫다가 열고 다시 닫아도 닫힌 폭에 맞는다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await test.step('Canvas 를 열고 닫는 동안에는 터미널 크기를 맞추지 않고, 폭이 다 바뀐 뒤 한 번 맞춘다', async () => {
    const widths = await watchTerminalWidths(page)

    await putCanvas(app, { id: 'a', kind: 'markdown', text: 'first' })
    await expect(panel(page)).toBeVisible()
    await expect.poll(widths).toHaveLength(2)
    await page.waitForTimeout(300)
    expect(await widths()).toHaveLength(2)

    await clickMenu(app, 'toggle-canvas')
    await expect(panel(page)).toBeHidden()
    await expect.poll(widths).toHaveLength(3)
    await page.waitForTimeout(300)
    expect(await widths()).toHaveLength(3)
  })

  await test.step('Canvas 를 닫다가 열고 다시 닫아도, 끝난 뒤 터미널은 닫힌 폭에 맞는다', async () => {
    await openCanvas(launched)
    await clickMenu(app, 'toggle-canvas')
    await expect(panel(page)).toBeHidden()
    const closed = await shellSize(page)
    await clickMenu(app, 'toggle-canvas')
    await expect.poll(() => panel(page).evaluate((el) => el.getAnimations().length)).toBe(0)

    await clickMenu(app, 'toggle-canvas')
    // 폭의 transition(180ms, `App.vue` 의 `--panel-duration`)이 도는 도중에 되돌린다.
    await page.waitForTimeout(60)
    await clickMenu(app, 'toggle-canvas')
    await page.waitForTimeout(60)
    await clickMenu(app, 'toggle-canvas')

    await expect(panel(page)).toBeHidden()
    await expect.poll(async () => (await shellSize(page)).cols).toBe(closed.cols)
  })
})

async function stubSaveDialog(
  app: ElectronApplication,
  answers: (string | undefined)[]
): Promise<void> {
  await app.evaluate(({ dialog }, answers) => {
    const asked: string[] = []
    Object.assign(globalThis, { savePaths: asked })
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      asked.push((args.at(-1) as { defaultPath: string }).defaultPath)
      const filePath = answers.shift()
      return { canceled: filePath === undefined, filePath }
    }) as typeof dialog.showSaveDialog
  }, answers)
}

const savePaths = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { savePaths: string[] }).savePaths)

const cellCanvas = (page: Page, i: number) =>
  page.locator('.terminals .panes').nth(i).locator('.canvas')
const gridWidth = async (page: Page) =>
  (await page.locator('.panes.selected .grid').boundingBox())!.width
const left = async (el: Locator) => (await el.boundingBox())!.x
const right = async (el: Locator) => {
  const b = (await el.boundingBox())!
  return b.x + b.width
}

test('창 Canvas 의 경계를 터미널 영역 쪽 끝까지 끌면 터미널 영역 폭이 0 인 데서 멈추고, 그 뒤 사이드바를 접어도 창 Canvas 는 끈 폭 그대로다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await openWindowCanvas(launched)
  await grabHandle(page, windowCanvasResizer(page), -2000)
  await page.mouse.up()
  const terminals = page.locator('.terminals')
  await expect.poll(async () => (await terminals.boundingBox())!.width).toBeLessThan(1)
  const width = await windowCanvasWidth(page)
  await collapseSidebar(app, page)
  expect(await windowCanvasWidth(page)).toBeCloseTo(width, 0)
  expect((await terminals.boundingBox())!.width).toBeGreaterThan(100)
})

test('columns 에서 Canvas 는 문서를 보낸 cell 에만 붙어 카드를 넓히고, 끌개로 폭을·메뉴로 붙는 쪽을 바꾸며, 재시작 뒤 cell 마다 열림·폭·쪽이 이어진다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await toggleView(launched, 'columns')
  await newCell(launched, 2)
  const grid = await gridWidth(page)

  await test.step('문서를 보낸 cell 의 Canvas 만 열리고, 터미널 영역의 폭은 그대로 카드가 넓어진다', async () => {
    await openCanvas(launched)
    await expect(cellCanvas(page, 0)).toBeHidden()
    await expect(cellCanvas(page, 1)).toBeVisible()
    expect(await gridWidth(page)).toBe(grid)
    const card = (await page.locator('.panes.selected').boundingBox())!.width
    expect(card).toBeGreaterThanOrEqual(grid + (await canvasWidth(page)))
  })

  let width = 0
  await test.step('끌개를 끌면 Canvas 폭만 바뀌고 터미널 영역의 폭은 그대로다', async () => {
    // 끌개가 터미널 영역 오른쪽 끝에 있어, 넓히는 쪽으로 끌면 포인터가 영역 밖에 놓여 터미널 영역을 스크롤하며 더 넓어진다.
    width = await dragCanvas(page, -60)
    expect(await gridWidth(page)).toBe(grid)
  })

  await test.step('Canvas 메뉴의 Move Cell Canvas Left 로 cell 의 왼쪽 끝에 붙는다', async () => {
    await panel(page).getByRole('button', { name: 'Canvas menu' }).click()
    await panel(page).locator('.move').click()
    await expect
      .poll(
        async () => (await left(panel(page))) < (await left(page.locator('.panes.selected .grid')))
      )
      .toBe(true)
    await panel(page).getByRole('button', { name: 'Canvas menu' }).click()
    await expect(panel(page).locator('.move')).toHaveText('Move Cell Canvas Right')
    await panel(page).getByRole('button', { name: 'Canvas menu' }).click()
    await expect(panel(page).locator('.move')).toHaveCount(0)
  })

  await restartWith(app)
  const again = (await launch()).page
  await test.step('재시작 뒤 그 cell 의 Canvas 만 같은 폭으로 왼쪽에 열린다', async () => {
    await expect(cellCanvas(again, 0)).toBeHidden()
    await expect(cellCanvas(again, 1)).toBeVisible()
    await expect.poll(() => canvasWidth(again)).toBe(width)
    expect(await left(panel(again))).toBeLessThan(
      await left(again.locator('.panes.selected .grid'))
    )
  })
})

test('columns 에서 Canvas 가 오른쪽에 열린 cell 은 터미널과 Canvas 사이 경계가 터미널 폭을, cell 오른쪽 끝이 Canvas 폭을 바꾸고, Canvas 를 닫으면 cell 오른쪽 끝이 다시 터미널 폭을 바꾼다', async ({
  launch,
  dataDir
}) => {
  // pane 을 좁게 두어 cell 과 Canvas 가 화면 안에 들고 터미널을 넓힐 자리를 남긴다.
  writeConfig(dataDir, '[layout]\ncolumn-cols = 30\n')
  const launched = await launch()
  const { app, page } = launched
  await toggleView(launched, 'columns')
  await openCanvas(launched)
  const grid = page.locator('.panes.selected .grid')
  const cellEnd = () => right(page.locator('.panes.selected .cell-body'))
  const unit = (await cellSize(page)).width
  // 잡이 요소를 찾지 않고 경계의 좌표를 끈다. 사용자는 요소가 아니라 경계의 자리를 잡으므로, 그 자리에 놓인 잡이가 무엇을 바꾸는지 재야 하기 때문이다.
  const dragAt = async (x: number, dx: number) => {
    const box = (await grid.boundingBox())!
    const y = box.y + box.height / 2
    expect(await appRegionAt(page, x, y)).not.toBe('drag')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y, { steps: 4 })
    await page.mouse.up()
  }

  await test.step('cell 오른쪽 끝을 끌면 Canvas 폭만 바뀐다', async () => {
    const [g, w] = [await gridWidth(page), await canvasWidth(page)]
    await dragAt(await cellEnd(), 60)
    await expect.poll(() => canvasWidth(page)).toBe(w + 60)
    expect(await gridWidth(page)).toBe(g)
  })

  await test.step('터미널과 Canvas 사이 경계를 끌면 터미널이 넓어지고 Canvas 는 같은 폭으로 밀린다', async () => {
    const [g, w, end] = [await gridWidth(page), await canvasWidth(page), await cellEnd()]
    await dragAt(await right(grid), unit * 5)
    await expect.poll(() => gridWidth(page)).toBeCloseTo(g + unit * 5, 0)
    expect(await canvasWidth(page)).toBe(w)
    expect(await cellEnd()).toBeCloseTo(end + unit * 5, 0)
  })

  await test.step('Canvas 를 닫으면 cell 오른쪽 끝이 터미널 폭을 바꾼다', async () => {
    await clickMenu(app, 'toggle-cell-canvas')
    await expect(panel(page)).toBeHidden()
    await expect(page.locator('.panes.selected .cell-canvas-edge')).toHaveCount(0)
    const g = await gridWidth(page)
    await dragAt(await cellEnd(), -unit * 3)
    await expect.poll(() => gridWidth(page)).toBeCloseTo(g - unit * 3, 0)
  })
})

test('columns 에서 다른 cell 의 오른쪽 끝 Canvas 잡이를 누르면 그 cell 을 고른다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await toggleView(launched, 'columns')
  await openCanvas(launched)
  await newCell(launched, 2)
  const cells = page.locator('.terminals .panes')
  await expect(cells.nth(1)).toHaveClass(/selected/)
  await cells.nth(0).locator('.cell-canvas-edge').click()
  await expect(cells.nth(0)).toHaveClass(/selected/)
})

test('columns 에서 다른 cell 의 Canvas 를 누르거나 그 버튼을 누르면 그 cell 을 고르고 키 입력이 그 cell 의 터미널로 가며, 글을 끌어 고르면 포커스를 옮기지 않는다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await toggleView(launched, 'columns')
  await newCell(launched, 2)
  await openCanvas(launched)
  const cells = page.locator('.terminals .panes')
  const typesInto = async (i: number, word: string) => {
    await expect(cells.nth(i)).toHaveClass(/selected/)
    await page.keyboard.type(`echo ${word}-$((1+1))\n`)
    await expect(screen(page)).toShow(`${word}-2`)
  }

  await test.step('Canvas 의 글을 누르면 그 cell 을 고른다', async () => {
    await cells.nth(0).locator('.cell-band').click()
    await typesInto(0, 'first')
    await cellCanvas(page, 1).locator('.markdown').click()
    await typesInto(1, 'second')
  })

  await test.step('Canvas 의 버튼을 눌러도 그 cell 을 고른다', async () => {
    await cells.nth(0).locator('.cell-band').click()
    await typesInto(0, 'third')
    await cellCanvas(page, 1).locator('.collapse-all').click()
    await typesInto(1, 'fourth')
  })

  await test.step('Canvas 의 글을 끌어 고르면 포커스가 터미널로 가지 않고 고른 글이 남는다', async () => {
    await cellCanvas(page, 1).locator('.expand-all').click()
    const text = (await cellCanvas(page, 1).locator('.markdown p').first().boundingBox())!
    await page.mouse.move(text.x + 1, text.y + text.height / 2)
    await page.mouse.down()
    await page.mouse.move(text.x + text.width - 1, text.y + text.height / 2, { steps: 5 })
    await page.mouse.up()
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toContain('first')
    expect(await page.evaluate(() => document.activeElement?.closest('.xterm') === null)).toBe(true)
  })
})

const cellGrid = (page: Page, i: number) =>
  page.locator('.terminals .panes').nth(i).locator('.grid')

test('columns 에서 다른 cell 의 Canvas 가 열려도 고른 cell 은 화면의 같은 자리에 있다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await toggleView(launched, 'columns')
  await newCell(launched, 2)
  await newCell(launched, 3)
  await cellItems(page).nth(1).click()
  const before = await settled(() => left(cellGrid(page, 1)))

  await putCanvas(app, { id: 'a', kind: 'markdown', text: 'left' }, 0)
  await expect(cellCanvas(page, 0)).toBeVisible()
  await expect.poll(() => cellCanvas(page, 0).evaluate((el) => el.getAnimations().length)).toBe(0)
  expect(await settled(() => left(cellGrid(page, 1)))).toBe(before)
  await expect(page.locator('.terminals .panes').nth(1)).toHaveClass(/selected/)
})

test('columns 에서 Canvas 를 눌러 cell 을 고를 때는 그 cell 을 화면에 들이는 스크롤을 하지 않는다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await toggleView(launched, 'columns')
  await newCell(launched, 2)
  await openCanvas(launched)
  const area = page.locator('.terminals')
  const cells = page.locator('.terminals .panes')
  await cellItems(page).first().click()
  await expect(cells.nth(0)).toHaveClass(/selected/)
  await settled(() => area.evaluate((el) => el.scrollLeft))
  await cellCanvas(page, 1).evaluate((el) =>
    el.scrollIntoView({ block: 'nearest', inline: 'end', behavior: 'instant' })
  )
  const scrolled = await settled(() => area.evaluate((el) => el.scrollLeft))
  // cell 의 터미널 왼쪽 끝이 화면 밖에 있어야, 그 cell 을 고를 때 터미널을 화면에 들이는 스크롤(`revealFocused`)이 일어날 수 있다.
  expect(await left(cellGrid(page, 1))).toBeLessThan(await left(area))

  await cellCanvas(page, 1).locator('.collapse-all').click()
  await expect(cells.nth(1)).toHaveClass(/selected/)
  expect(await settled(() => area.evaluate((el) => el.scrollLeft))).toBe(scrolled)
  await page.keyboard.type('echo stay-$((1+1))\n')
  await expect(screen(page)).toShow('stay-2')
})

test('columns 에서 끝까지 스크롤한 채 맨 끝 cell 의 Canvas 끌개를 좁혔다 넓혀도 끌개가 포인터 밑에 남는다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await toggleView(launched, 'columns')
  await newCell(launched, 2)
  await newCell(launched, 3)
  await openCanvas(launched)
  const area = page.locator('.terminals')
  await panel(page).evaluate((el) =>
    el.scrollIntoView({ block: 'nearest', inline: 'end', behavior: 'instant' })
  )
  await settled(() => area.evaluate((el) => el.scrollLeft))
  expect(await area.evaluate((el) => el.scrollLeft + el.clientWidth)).toBe(
    await area.evaluate((el) => el.scrollWidth)
  )
  const grip = (await canvasGrip(page).boundingBox())!
  const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2]
  const gripX = async () => {
    await settled(() => area.evaluate((el) => el.scrollLeft))
    const b = (await canvasGrip(page).boundingBox())!
    return b.x + b.width / 2
  }
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (const dx of [-100, -40]) {
    await page.mouse.move(x + dx, y, { steps: 4 })
    expect(Math.abs((await gripX()) - (x + dx))).toBeLessThanOrEqual(1)
  }
  const a = (await area.boundingBox())!
  expect(await right(panel(page))).toBeLessThanOrEqual(a.x + a.width)
  await page.mouse.up()
})

const scrollToEnd = async (page: Page): Promise<void> => {
  const area = page.locator('.terminals')
  await area.evaluate((el) => (el.scrollLeft = el.scrollWidth))
  await settled(() => area.evaluate((el) => el.scrollLeft))
}

async function holdPastArea(page: Page, handle: Locator): Promise<{ x: number; y: number }> {
  const box = (await handle.boundingBox())!
  const y = box.y + box.height / 2
  const a = (await page.locator('.terminals').boundingBox())!
  const x = a.x + a.width + 20
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(x, y, { steps: 4 })
  return { x, y }
}

const centerX = async (el: Locator): Promise<number> => {
  const b = (await el.boundingBox())!
  return b.x + b.width / 2
}

test('columns 에서 맨 끝 cell 의 Canvas 끌개를 터미널 영역 오른쪽 끝 밖에 두고 있으면 터미널 영역을 스크롤하며 계속 넓히고, 끌개는 영역 안에 보이다가 되돌린 포인터 밑에 온다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await toggleView(launched, 'columns')
  await newCell(launched, 2)
  await openCanvas(launched)
  await scrollToEnd(page)
  const area = page.locator('.terminals')
  const before = await canvasWidth(page)
  const scrolled = await area.evaluate((el) => el.scrollLeft)

  const { x, y } = await holdPastArea(page, canvasGrip(page))
  // 포인터는 터미널 영역 끝에서 20px 밖까지만 옮겼으므로, Canvas 가 200px 넘게 넓어진 것은 터미널 영역을 스크롤하며 넓힌 폭이다.
  await expect.poll(() => canvasWidth(page)).toBeGreaterThan(before + 200)
  expect(await area.evaluate((el) => el.scrollLeft)).toBeGreaterThan(scrolled + 150)
  // 포인터가 영역 밖에 있는 동안 끌개는 영역 오른쪽 끝 안에 보인다.
  expect(await right(canvasGrip(page))).toBeLessThanOrEqual(await right(area))

  await page.mouse.move(x - 150, y, { steps: 4 })
  const grip = await settled(() => centerX(canvasGrip(page)))
  expect(Math.abs(grip - (x - 150))).toBeLessThanOrEqual(1)
  await page.mouse.up()
})

test('columns 에서 Canvas 가 열린 맨 끝 cell 도 터미널 경계를 영역 오른쪽 끝 밖에 두고 있으면 터미널 영역을 스크롤하며 화면 폭까지 넓어진다', async ({
  launch,
  dataDir
}) => {
  // pane 을 좁게 두어 넓힐 자리를 남긴다.
  writeConfig(dataDir, '[layout]\ncolumn-cols = 30\n')
  const launched = await launch()
  const { page } = launched
  await toggleView(launched, 'columns')
  await newCell(launched, 2)
  await openCanvas(launched)
  await scrollToEnd(page)
  const area = page.locator('.terminals')
  const inner = await area.evaluate((el) => {
    const s = getComputedStyle(el)
    return el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
  })
  const before = await gridWidth(page)
  const scrolled = await area.evaluate((el) => el.scrollLeft)

  await holdPastArea(page, page.locator('.panes.selected .cell-edge'))
  await expect.poll(() => gridWidth(page)).toBeGreaterThan(before + 200)
  const widest = await settled(() => gridWidth(page))
  expect(widest).toBeLessThanOrEqual(inner)
  expect(inner - widest).toBeLessThan((await cellSize(page)).width)
  expect(await area.evaluate((el) => el.scrollLeft)).toBeGreaterThan(scrolled + 150)
  expect(await right(page.locator('.panes.selected .cell-edge'))).toBeLessThanOrEqual(
    await right(area)
  )
  await page.mouse.up()
})

test('고전 스크롤바 설정의 columns 에서 끝까지 스크롤한 채 맨 끝 cell 의 Canvas 를 넓혔다가 끌개를 두 번 눌러 되돌리거나 Canvas 를 닫아도, 맨 끝 cell 오른쪽에 빈 자리가 남지 않는다', async ({
  launch
}) => {
  const launched = await launch({}, undefined, CLASSIC_SCROLLBARS)
  const { app, page } = launched
  await toggleView(launched, 'columns')
  await newCell(launched, 2)
  await openCanvas(launched)
  await scrollToEnd(page)
  const before = await canvasWidth(page)

  await holdPastArea(page, canvasGrip(page))
  await expect.poll(() => canvasWidth(page)).toBeGreaterThan(before + 300)
  await page.mouse.up()
  await canvasGrip(page).dblclick()
  await expect.poll(() => canvasWidth(page)).toBe(before)
  await canvasSettled(page)
  expect(await settled(() => gapAfterLastCell(page))).toBeLessThanOrEqual(1)

  await holdPastArea(page, canvasGrip(page))
  await expect.poll(() => canvasWidth(page)).toBeGreaterThan(before + 300)
  await page.mouse.up()
  await clickMenu(app, 'toggle-cell-canvas')
  await expect(panel(page)).toBeHidden()
  expect(await settled(() => gapAfterLastCell(page))).toBeLessThanOrEqual(1)
})
