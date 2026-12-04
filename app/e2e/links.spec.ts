import type { ElectronApplication, Page } from '@playwright/test'
import { cellSize, DOM_RENDERER, expect, restartWith, rows, run, test } from './app'

// 링크를 누를 자리를 화면에 보이는 행(`.xterm-rows`)의 글자로 찾으므로 터미널을 DOM renderer 로 그린다.

type Opened = { opened?: string[]; paths?: string[] }

async function recordShell(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const g = globalThis as Opened
    g.opened = []
    g.paths = []
    shell.openExternal = async (url: string) => void g.opened!.push(url)
    shell.openPath = async (path: string) => {
      g.paths!.push(path)
      return ''
    }
  })
}

const opened = (app: ElectronApplication) => app.evaluate(() => (globalThis as Opened).opened)

/**
 * 화면에서 `text` 가 마지막으로 보이는 줄(친 명령이 아니라 출력)의 그 글자 둘째 글자 칸 가운데. 출력보다 먼저 기다림이
 * 끝나면 명령 줄에서 찾으므로, `run` 이 기다리는 글자는 친 명령에 없는 글자(`done-$((1+1))` → `done-2`)로 둔다.
 */
async function pointAt(page: Page, text: string): Promise<{ x: number; y: number }> {
  const screen = (await page.locator('.terminal-view.active .xterm-screen').boundingBox())!
  const cell = await cellSize(page)
  // `run` 은 `maru pty read` 로 읽은 글자를 보고 끝나므로, 그때 xterm 은 그 행을 아직 그리지 않았을 수 있다.
  let lines: string[] = []
  await expect
    .poll(async () => {
      lines = await rows(page).locator('> div').allInnerTexts()
      return lines.some((l) => l.includes(text))
    }, `${text} 가 화면에 없다`)
    .toBe(true)
  const row = lines.findLastIndex((l) => l.includes(text))
  const col = lines[row].indexOf(text) + 1
  return { x: screen.x + (col + 0.5) * cell.width, y: screen.y + (row + 0.5) * cell.height }
}

/**
 * xterm 은 mousedown 때 마우스 아래에 잡힌 링크가 있어야 클릭을 링크로 넘긴다. 줄을 이어 붙인 경로는 main 이 그 경로가
 * 있는지 답한 뒤에 링크가 되므로, ⌘ 를 누른 채 링크가 잡혀 포인터가 바뀐 뒤에 누른다.
 */
async function metaClick(page: Page, text: string): Promise<void> {
  const { x, y } = await pointAt(page, text)
  await page.mouse.move(x, y)
  await page.keyboard.down('Meta')
  await expect(page.locator('.terminal-view.active .xterm-screen')).toHaveClass(
    /xterm-cursor-pointer/
  )
  await page.mouse.click(x, y)
  await page.keyboard.up('Meta')
}

/** ⌘ 를 누른 채 `text` 링크 안에서 누르고, 끌어 뗀다. */
async function metaDrag(page: Page, text: string): Promise<void> {
  const { x, y } = await pointAt(page, text)
  await page.mouse.move(x, y)
  await page.keyboard.down('Meta')
  await expect(page.locator('.terminal-view.active .xterm-screen')).toHaveClass(
    /xterm-cursor-pointer/
  )
  await page.mouse.down()
  await page.mouse.move(x + 5 * (await cellSize(page)).width, y, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Meta')
}

const OSC8 = (url: string, label: string) => `printf '\\e]8;;${url}\\a${label}\\e]8;;\\a\\n'`

test('마우스를 받는 프로그램에 링크의 ⌘+클릭은 보내지 않고 그냥 클릭은 보낸다', async ({
  launch
}) => {
  const { app, page } = await launch(DOM_RENDERER)
  await recordShell(app)
  // 화면에 찍힌 마우스 보고를 센다. `1002;1006` 을 켜면 xterm 은 누름·끌기·뗌을 `ESC [ < 버튼 ; 열 ; 행 M/m` 으로 보낸다.
  await run(
    page,
    `${OSC8('https://example.com/mouse', 'repo#6')}; echo https://example.com/plain; printf '\\e[?1002;1006h'; echo done-$((1+1)); cat -v`,
    'done-2'
  )

  await metaClick(page, 'repo#6')
  await expect.poll(() => opened(app)).toEqual(['https://example.com/mouse'])
  await metaDrag(page, 'https://example.com/plain')
  await expect
    .poll(() => opened(app))
    .toEqual(['https://example.com/mouse', 'https://example.com/plain'])

  // ⌘+클릭이 갔다면 이 클릭보다 먼저 찍힌다.
  const { x, y } = await pointAt(page, 'repo#6')
  await page.mouse.click(x, y)
  await expect
    .poll(async () => (await rows(page).innerText()).match(/\^\[\[<[\d;]+[Mm]/g))
    .toHaveLength(2)
  expect(await opened(app)).toHaveLength(2)
})

const REPLAYED = [
  [
    'OSC 8 링크',
    OSC8('https://example.com/replayed', 'repo#9'),
    'repo#9',
    'https://example.com/replayed'
  ],
  [
    '글자로 찍힌 링크',
    'echo https://example.com/kept',
    'example.com/kept',
    'https://example.com/kept'
  ]
] as const

test('재시작해 pty 에 다시 붙어도 OSC 8 링크와 글자로 찍힌 링크는 열린다', async ({ launch }) => {
  const first = await launch(DOM_RENDERER)
  const print = REPLAYED.map(([, print]) => print).join('; ')
  await run(first.page, `${print}; echo done-$((1+1))`, 'done-2')

  await restartWith(first.app)
  const { app, page } = await launch(DOM_RENDERER)
  for (const [, , text] of REPLAYED) await expect(rows(page)).toContainText(text)
  await recordShell(app)

  const urls: string[] = []
  for (const [kind, , text, url] of REPLAYED)
    await test.step(`재시작해 pty 에 다시 붙어도 ${kind}는 열린다`, async () => {
      await metaClick(page, text)
      urls.push(url)
      await expect.poll(() => opened(app)).toEqual(urls)
    })
})
