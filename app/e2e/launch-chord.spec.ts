import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import {
  clickMenu,
  cellPlaces,
  expect,
  focusPane,
  type Launched,
  panes,
  run,
  screen,
  test,
  writeConfig,
  zshHome
} from './app'

function launcher(page: Page) {
  return page.locator('.palette.launcher')
}

function useTool(dataDir: string): string {
  const bin = join(dataDir, 'tool')
  writeFileSync(bin, '#!/bin/sh\necho "ran-in-$(pwd -P)"\nexec sleep 60\n')
  chmodSync(bin, 0o755)
  writeConfig(dataDir, `[launcher]\ncommands = ["${bin}"]\n`)
  return bin
}

async function startIn(
  launch: (env: Record<string, string>) => Promise<Launched>,
  dataDir: string
) {
  const home = zshHome(dataDir, 'proj')
  const launched = await launch({ SHELL: '/bin/zsh', HOME: home })
  await launched.page.keyboard.type('cd proj\n')
  await expect(cellPlaces(launched.page)).toHaveText(['proj'])
  return { ...launched, home }
}

test('⌘J ⌘D 는 고른 명령을 오른쪽으로 나눈 pane 에 띄우고 그 pane 에 포커스를 준다. File 메뉴의 Launch Split Down… 은 아래로 나눈 pane 에 띄우고, 기다리는 중의 다른 키와 Esc 는 터미널에 가지 않는다', async ({
  launch,
  dataDir
}) => {
  useTool(dataDir)
  const { app, page, home } = await startIn(launch, dataDir)

  await test.step('⌘J 뒤 ⌘ 를 떼고 누른 키와 Esc 는 기다리기를 끝내고 터미널에 가지 않는다', async () => {
    await page.keyboard.press('Meta+KeyJ')
    await page.keyboard.press('KeyT')
    await page.keyboard.press('Meta+KeyJ')
    await page.keyboard.press('Escape')
    await expect(launcher(page)).toHaveCount(0)
    // 삼키지 못한 T 나 Esc 가 셸에 갔으면 친 줄의 앞이 바뀐다.
    await run(page, 'echo chord-$((1+1))', /^% echo chord-\$\(\(1\+1\)\)\nchord-2$/m)
  })

  await test.step('⌘J ⌘D 는 고른 명령을 오른쪽으로 나눈 pane 에 띄우고 그 pane 에 포커스를 준다', async () => {
    await page.keyboard.press('Meta+KeyJ')
    await page.keyboard.press('Meta+KeyD')
    await expect(launcher(page).locator('.where')).toHaveText('Split Right')
    await page.keyboard.press('Enter')
    await expect(panes(page)).toHaveCount(2)
    await expect(panes(page).nth(1).locator('.terminal-view')).toHaveClass(/active/)
    await expect(screen(page)).toShow(`ran-in-${home}/proj`)
  })

  await test.step('File 메뉴의 Launch Split Down… 도 같은 목록을 띄우고, 고른 명령을 아래로 나눈 pane 에 띄운다', async () => {
    await focusPane(app, page, 'focus-pane-left', 0)
    await clickMenu(app, 'launch-split-down')
    await expect(launcher(page).locator('.where')).toHaveText('Split Down')
    await page.keyboard.press('Enter')
    await expect(panes(page)).toHaveCount(3)
    const [top, bottom] = [
      await panes(page).nth(0).boundingBox(),
      await panes(page).nth(2).boundingBox()
    ]
    expect(bottom!.y).toBeGreaterThan(top!.y)
    await expect(panes(page).nth(2).locator('.terminal-view')).toHaveClass(/active/)
    await expect(screen(page)).toShow(`ran-in-${home}/proj`)
  })
})
