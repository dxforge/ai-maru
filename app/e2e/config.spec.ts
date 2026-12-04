import type { Page } from '@playwright/test'
import { LINE_HEIGHT } from '../src/renderer/src/font'
import {
  activeTerminal,
  clickMenu,
  DOM_RENDERER,
  expect,
  newWorkspace,
  shellSize,
  test,
  toast,
  toggleView,
  writeConfig
} from './app'

/** 포커스된 터미널의 글꼴과 행 높이. DOM renderer 가 그린 행(`.xterm-rows`)에서 읽으므로 `launch(DOM_RENDERER)` 에서만 쓴다. */
async function terminalFont(page: Page) {
  return page.evaluate(() => {
    const rows = document.querySelector('.terminal-view.active .xterm-rows')!
    const style = getComputedStyle(rows)
    return {
      family: style.fontFamily,
      size: style.fontSize,
      row: rows.firstElementChild!.getBoundingClientRect().height
    }
  })
}

const fontSize = async (page: Page): Promise<string> => (await terminalFont(page)).size

test('띄울 때 설정 파일의 글꼴·크기·줄 높이를 쓴다', async ({ launch, dataDir }) => {
  writeConfig(dataDir, '[terminal]\nfont-family = "Menlo"\nfont-size = 18\nline-height = 1.5\n')
  const { page } = await launch(DOM_RENDERER)
  const font = await terminalFont(page)
  expect(font.family).toMatch(/^Menlo, D2Coding/)
  expect(font.size).toBe('18px')
  await expect(toast(page)).toHaveCount(0)

  // 행 높이는 글꼴의 글자 높이에 줄 높이를 곱한 값이다. 글자 높이는 글꼴마다 다르므로, 같은 글꼴·크기에서
  // 줄 높이만 기본값(LINE_HEIGHT)으로 돌린 행 높이와 비교한다. 1px 안팎은 반올림 차이다.
  writeConfig(dataDir, '[terminal]\nfont-family = "Menlo"\nfont-size = 18\n')
  await expect.poll(async () => (await terminalFont(page)).row).not.toBe(font.row)
  const byDefault = (await terminalFont(page)).row
  expect(Math.abs(font.row - (byDefault * 1.5) / LINE_HEIGHT)).toBeLessThanOrEqual(1.5)
})

test('폴더가 없는 채로 띄운 뒤 폴더와 파일을 만들면 터미널·셸이 본 크기·pane 헤더에 적용한다', async ({
  launch,
  dataDir
}) => {
  const { page } = await launch(DOM_RENDERER)

  await test.step('폴더가 없는 채로 띄운 뒤 폴더와 파일을 만들면 적용하고 셸이 본 크기도 바뀐다', async () => {
    const before = await shellSize(page)
    writeConfig(dataDir, '[terminal]\nfont-size = 20\n')
    await expect.poll(() => fontSize(page)).toBe('20px')
    await expect
      .poll(async () => {
        const after = await shellSize(page)
        return after.cols < before.cols && after.rows < before.rows
      })
      .toBe(true)
  })

  await test.step('pane 헤더도 설정 글꼴을 따른다', async () => {
    writeConfig(dataDir, '[terminal]\nfont-family = "Menlo"\nfont-size = 20\n')
    await expect.poll(async () => (await terminalFont(page)).family).toMatch(/^Menlo/)
    expect(await fontSize(page)).toBe('20px')
    const header = await page.evaluate(() => {
      const s = getComputedStyle(document.querySelector('.pane-header .title')!)
      return [s.fontFamily, s.fontSize]
    })
    const font = await terminalFont(page)
    expect(header).toEqual([font.family, font.size])
  })
})

test('줄 높이만 바꿔도 셸이 본 행 수가 바뀐다', async ({ launch, dataDir }) => {
  const { page } = await launch(DOM_RENDERER)
  const before = await shellSize(page)
  const row = (await terminalFont(page)).row
  writeConfig(dataDir, '[terminal]\nline-height = 2\n')
  await expect.poll(async () => (await terminalFont(page)).row).toBeGreaterThan(row)
  await expect
    .poll(async () => {
      const after = await shellSize(page)
      return after.cols === before.cols && after.rows < before.rows
    })
    .toBe(true)
})

test('single 보기의 숨은 cell 도 새 크기로 맞춘다', async ({ launch, dataDir }) => {
  const launched = await launch(DOM_RENDERER)
  const { app, page } = launched
  await newWorkspace(launched, 2)
  writeConfig(dataDir, '[terminal]\nfont-size = 20\n')
  await expect.poll(() => fontSize(page)).toBe('20px')
  const shown = await shellSize(page)
  await clickMenu(app, 'previous-cell')
  await activeTerminal(page)
  expect(await fontSize(page)).toBe('20px')
  await expect.poll(() => shellSize(page)).toEqual(shown)
})

test('columns 보기에서 화면 밖에 있던 cell 도 줄 높이에 맞춘다', async ({ launch, dataDir }) => {
  const launched = await launch(DOM_RENDERER)
  const { app, page } = launched
  await toggleView(launched, 'columns')
  await newWorkspace(launched, 2)
  await newWorkspace(launched, 3)
  const first = page.locator('.panes').first()
  await expect.poll(async () => (await first.boundingBox())!.x + 1 < 0).toBe(true)
  const { row } = await terminalFont(page)
  writeConfig(dataDir, '[terminal]\nline-height = 2\n')
  await expect.poll(async () => (await terminalFont(page)).row).toBeGreaterThan(row)
  const shown = await shellSize(page)
  await clickMenu(app, 'previous-cell')
  await clickMenu(app, 'previous-cell')
  await activeTerminal(page)
  await expect.poll(() => shellSize(page)).toEqual(shown)
})
