import { chmodSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import {
  cellFavorite,
  cellItems,
  clickMenu,
  expect,
  keepWorkspace,
  newWorkspace,
  panes,
  restartWith,
  run,
  screen,
  test,
  toast,
  workspaceHeads,
  writeConfig,
  zshHome
} from './app'

const launcher = (page: Page) => page.locator('.palette.launcher')
const ownItems = (page: Page) => launcher(page).locator('.item.own')
const addItem = (page: Page) => launcher(page).locator('.item.add')
const dirRows = (page: Page) => page.locator('.sidebar .dir-row')
const favoritesMenu = (page: Page) => page.locator('.favorites-menu')
const switcher = (page: Page) => page.locator('.palette.switcher')

function tool(dataDir: string, name: string): string {
  const bin = join(dataDir, name)
  writeFileSync(bin, `#!/bin/sh\necho "${name}-in-$(pwd -P)"\nexec sleep 60\n`)
  chmodSync(bin, 0o755)
  return bin
}

async function closeLauncher(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(launcher(page)).toHaveCount(0)
}

test('keep 을 켠 workspace 에 런처에서 친 명령을 더하면 바로 그 workspace 디렉토리에서 뜨고, 그 workspace 의 디렉토리 줄·⌘P·⌘J ⌘T 목록에만 보이며, 재시작 뒤에도 남고 × 와 ⇧⌘⌫ 로 지운다', async ({
  launch,
  dataDir
}) => {
  const home = zshHome(dataDir, 'alpha', 'other', 'beta')
  const common = tool(dataDir, 'common')
  const own = tool(dataDir, 'own')
  const extra = tool(dataDir, 'extra')
  writeConfig(dataDir, `[launcher]\ncommands = ["${common}"]\n`)
  const shell = { SHELL: '/bin/zsh', HOME: home }
  const launched = await launch(shell)
  const { app, page } = launched
  await run(page, 'cd alpha && echo in-$((1+1))', 'in-2')
  await keepWorkspace(page, 0)
  await run(page, 'cd ~/other && echo other-$((1+1))', 'other-2')

  await test.step('⌘J ⌘T 목록에서 친 명령은 Add 줄로 보이고, 고르면 workspace 디렉토리에서 새 cell 로 뜬다', async () => {
    await clickMenu(app, 'launch-cell')
    await expect(launcher(page)).toBeVisible()
    await expect(ownItems(page)).toHaveCount(0)
    await page.keyboard.type(own)
    await expect(addItem(page)).toHaveText(`Add '${own}' to this workspace`)
    await expect(addItem(page)).toHaveClass(/selected/)
    await expect(launcher(page).locator('.section')).toContainText('~/alpha')
    await page.keyboard.press('Enter')
    await expect(launcher(page)).toHaveCount(0)
    await expect(cellItems(page)).toHaveCount(2)
    await expect(screen(page)).toShow(`own-in-${home}/alpha`)
  })

  await test.step('⌘J ⌘T 목록은 workspace 의 명령을 공통 명령 위에 두고 사이에 줄을 긋는다', async () => {
    await clickMenu(app, 'launch-cell')
    const rows = launcher(page).locator('.item, .divider')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toHaveClass(/own/)
    await expect(rows.nth(1)).toHaveClass(/divider/)
    await expect(rows.nth(2)).toContainText(common)
    await page.keyboard.press('ArrowDown')
    await expect(rows.nth(2)).toHaveClass(/selected/)
    await page.keyboard.press('Shift+Meta+Backspace')
    await expect(rows).toHaveCount(3)
    await closeLauncher(page)
  })

  await test.step('디렉토리 줄·⌘P 의 workspace 디렉토리에는 보이고, ⌘O·⌘J ⌘N 에는 보이지 않는다', async () => {
    await dirRows(page).click()
    await expect(ownItems(page)).toHaveCount(1)
    await closeLauncher(page)

    await clickMenu(app, 'go-to-pane')
    await switcher(page).locator('.dir-item').filter({ hasText: '~/alpha' }).click()
    await expect(ownItems(page)).toHaveCount(1)
    await closeLauncher(page)

    await clickMenu(app, 'launcher')
    await page.keyboard.type('~/alpha')
    await page.keyboard.press('Enter')
    await expect(launcher(page).locator('.item')).toContainText([common])
    await expect(ownItems(page)).toHaveCount(0)
    await expect(launcher(page)).not.toContainText(own)
    // ⌘O 의 명령 단계에서 Esc 는 디렉토리 단계로 돌아간다.
    await page.keyboard.press('Escape')
    await closeLauncher(page)

    await clickMenu(app, 'launch-workspace')
    await expect(launcher(page).locator('.item').first()).toBeVisible()
    await expect(launcher(page)).not.toContainText(own)
    await closeLauncher(page)
  })

  await test.step('즐겨찾기 줄에는 보이지 않는다', async () => {
    await cellItems(page).nth(0).hover()
    await cellFavorite(page, 0).click()
    await expect(cellFavorite(page, 0)).toHaveAttribute('aria-pressed', 'true')
    await page.locator('.sidebar .workspace').nth(0).locator('.dir-card .more').click()
    await favoritesMenu(page)
      .locator('.favorite-item:not(.base-item) .favorite-open')
      .filter({ hasText: 'other' })
      .click()
    await expect(launcher(page)).toBeVisible()
    await expect(launcher(page)).not.toContainText(own)
    await closeLauncher(page)
  })

  await test.step('⌘J ⌘D 로 고른 workspace 의 명령은 pane 의 디렉토리가 아니라 workspace 디렉토리에서 나뉘어 뜬다', async () => {
    // 첫 cell 의 pane 은 ~/other 에 있다.
    await cellItems(page).nth(0).click()
    await clickMenu(app, 'launch-split-right')
    await expect(ownItems(page)).toHaveClass(/selected/)
    await page.keyboard.press('Enter')
    await expect(launcher(page)).toHaveCount(0)
    await expect(panes(page)).toHaveCount(2)
    await expect(screen(page)).toShow(`own-in-${home}/alpha`)
  })

  await test.step('다른 workspace 의 ⌘J ⌘T 목록에는 보이지 않는다', async () => {
    await newWorkspace(launched, 3)
    await run(page, 'cd ~/beta && echo beta-$((1+1))', 'beta-2')
    await keepWorkspace(page, 1)
    await clickMenu(app, 'launch-cell')
    await expect(launcher(page).locator('.item').first()).toBeVisible()
    await expect(launcher(page)).not.toContainText(own)
    await closeLauncher(page)
  })

  await test.step('다른 workspace 의 명령을 띄운 뒤 ⌘J ⌘T 는 이 workspace 의 명령이 아니라 첫 공통 명령을 고른다', async () => {
    const betaOwn = tool(dataDir, 'beta-own')
    await clickMenu(app, 'launch-cell')
    await page.keyboard.type(betaOwn)
    await page.keyboard.press('Enter')
    await expect(launcher(page)).toHaveCount(0)
    await expect(screen(page)).toShow(`beta-own-in-${home}/beta`)

    await cellItems(page).nth(0).click()
    await clickMenu(app, 'launch-cell')
    const rows = launcher(page).locator('.item, .divider')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(2)).toContainText(common)
    await expect(rows.nth(2)).toHaveClass(/selected/)
    await expect(ownItems(page)).not.toHaveClass(/selected/)
    await closeLauncher(page)
  })

  await restartWith(app)
  const again = await launch(shell)
  const p = again.page

  await test.step('재시작 뒤에도 남고, × 와 ⇧⌘⌫ 로 런처를 연 채 지운다', async () => {
    await expect(workspaceHeads(p)).toHaveCount(2)
    await clickMenu(again.app, 'go-to-pane')
    await switcher(p).locator('.dir-item').filter({ hasText: '~/alpha' }).click()
    await expect(ownItems(p)).toHaveCount(1)
    await expect(ownItems(p)).toContainText(own)
    await p.keyboard.type(extra)
    await p.keyboard.press('Enter')
    await expect(launcher(p)).toHaveCount(0)
    await expect(screen(p)).toShow(`extra-in-${home}/alpha`)

    await clickMenu(again.app, 'go-to-pane')
    await switcher(p).locator('.dir-item').filter({ hasText: '~/alpha' }).click()
    await expect(ownItems(p)).toHaveCount(2)
    await ownItems(p).filter({ hasText: extra }).hover()
    await ownItems(p).filter({ hasText: extra }).locator('.remove').click()
    await expect(ownItems(p)).toHaveCount(1)
    await expect(launcher(p)).toBeVisible()
    await ownItems(p).hover()
    await expect(ownItems(p)).toHaveClass(/selected/)
    await p.keyboard.press('Shift+Meta+Backspace')
    await expect(ownItems(p)).toHaveCount(0)
    await expect(launcher(p).locator('.divider')).toHaveCount(0)
    await expect(launcher(p)).toBeVisible()
    await closeLauncher(p)
  })

  await test.step('keep 을 끄면 즐겨찾기와 명령이 함께 지워지고 토스트의 Undo 로 되살아난다', async () => {
    await clickMenu(again.app, 'go-to-pane')
    await switcher(p).locator('.dir-item').filter({ hasText: '~/alpha' }).click()
    await p.keyboard.type(own)
    await p.keyboard.press('Enter')
    await expect(launcher(p)).toHaveCount(0)
    const keep = workspaceHeads(p).nth(0).locator('.keep')
    await workspaceHeads(p).nth(0).hover()
    await keep.click()
    await expect(toast(p)).toContainText(`Removed favorites and commands from`)
    await toast(p).getByRole('button', { name: 'Undo' }).click()
    await expect(keep).toHaveAttribute('aria-pressed', 'true')
    await clickMenu(again.app, 'go-to-pane')
    await switcher(p).locator('.dir-item').filter({ hasText: '~/alpha' }).click()
    await expect(ownItems(p)).toHaveCount(1)
    await closeLauncher(p)
  })

  await test.step('workspace 디렉토리가 없어졌으면 띄우지도 더하지도 않고 알린다', async () => {
    renameSync(join(home, 'alpha'), join(home, 'alpha-moved'))
    await clickMenu(again.app, 'launch-cell')
    await expect(ownItems(p)).toHaveCount(1)
    await p.keyboard.type(extra)
    await p.keyboard.press('Enter')
    await expect(launcher(p)).toHaveCount(0)
    await expect(toast(p)).toContainText("Couldn't open the directory")
    renameSync(join(home, 'alpha-moved'), join(home, 'alpha'))
    await clickMenu(again.app, 'launch-cell')
    await expect(ownItems(p)).toHaveCount(1)
    await expect(launcher(p)).not.toContainText(extra)
    await closeLauncher(p)
  })
})
