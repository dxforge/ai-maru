import type { Page } from '@playwright/test'
import {
  cellGroups,
  cellItems,
  clickMenu,
  expect,
  newWorkspace,
  openPalette,
  newCell,
  resizeBy,
  run,
  test,
  workspaceHeads,
  zshHome,
  type Launched
} from './app'

const switcher = (page: Page) => page.locator('.palette.switcher')
const paneItems = (page: Page) => switcher(page).locator('.pane-item')
const dirItems = (page: Page) => switcher(page).locator('.dir-item')

async function openSwitcher({ app, page }: Launched): Promise<void> {
  await clickMenu(app, 'go-to-pane')
  await expect(switcher(page).locator('.query')).toBeFocused()
}

/** 홈 아래 `alpha`·`beta` 에서 workspace 를 하나씩 연다. 두 번째 workspace 가 선택된 채로 돌려준다. */
async function twoWorkspaces(
  launch: (env?: Record<string, string>) => Promise<Launched>,
  dataDir: string
): Promise<Launched & { home: string }> {
  const home = zshHome(dataDir, 'alpha', 'beta')
  const launched = await launch({ SHELL: '/bin/zsh', HOME: home })
  const { page } = launched
  await run(page, 'cd alpha && echo in-$((1+1))', 'in-2')
  await newWorkspace(launched, 2)
  await run(page, 'cd ~/beta && echo in-$((2+1))', 'in-3')
  await expect(workspaceHeads(page)).toHaveCount(2)
  return { ...launched, home }
}

test('⌘P 전환기는 모든 workspace 의 pane 을 지금 pane 을 표시해 묶음 제목 아래에 위에서 아래로 보이며 지금 pane 줄을 먼저 고르고, 검색어를 치면 첫 결과를, 다 지우면 다시 지금 pane 줄을 고르며, 접은 workspace 의 pane 을 Enter 로 고르면 그 workspace 를 펴고 그 터미널로 키가 간다', async ({
  launch,
  dataDir
}) => {
  const launched = await twoWorkspaces(launch, dataDir)
  const { page, home } = launched
  await workspaceHeads(page).nth(0).click()
  await expect(workspaceHeads(page).nth(0)).toHaveAttribute('aria-label', 'Expand alpha')

  await openSwitcher(launched)
  await expect(paneItems(page).locator('.title')).toHaveText(['zsh', 'zsh'])
  await expect(paneItems(page).locator('.place')).toHaveText(['alpha', 'beta'])
  await expect(paneItems(page).nth(1)).toHaveAttribute('aria-current', 'true')
  await expect(paneItems(page).nth(0)).not.toHaveAttribute('aria-current')
  await expect(paneItems(page).nth(1)).toHaveClass(/selected/)
  await expect(dirItems(page).locator('.title')).toHaveText(['alpha', 'beta'])
  const rows = await switcher(page)
    .locator('.list > li')
    .evaluateAll((els) =>
      els
        .map((el) => ({
          y: el.getBoundingClientRect().y,
          text: el.classList.contains('head') ? el.textContent : el.className.split(' ')[1]
        }))
        .sort((x, y) => x.y - y.y)
        .map((r) => r.text)
    )
  expect(rows).toEqual(['Panes', 'pane-item', 'pane-item', 'Favorites', 'dir-item', 'dir-item'])

  await switcher(page).locator('.head').first().hover()
  await expect(paneItems(page).nth(1)).toHaveClass(/selected/)

  await page.keyboard.type('alpha')
  await expect(paneItems(page)).toHaveCount(1)
  await expect(paneItems(page).nth(0)).toHaveClass(/selected/)
  await page.locator('.palette.switcher .query').fill('')
  await expect(paneItems(page).nth(1)).toHaveClass(/selected/)
  await page.keyboard.type('alpha')
  await page.keyboard.press('Enter')
  await expect(switcher(page)).toHaveCount(0)
  await expect(workspaceHeads(page).nth(0)).toHaveAttribute('aria-label', 'Collapse alpha')
  await expect(cellGroups(page).nth(0)).toHaveClass(/selected/)
  await run(page, 'pwd', `${home}/alpha`)
})

test('창이 낮아 지금 pane 줄이 목록 아래로 넘쳐도 ⌘P 전환기는 띄우자마자 그 줄이 보이게 스크롤한다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  for (let n = 2; n <= 8; n++) await newCell(launched, n)
  await resizeBy(app, 0, -400)
  await expect.poll(() => page.evaluate(() => innerHeight)).toBeLessThan(400)

  await openSwitcher(launched)
  const current = switcher(page).locator('.pane-item[aria-current="true"]')
  await expect(current).toHaveClass(/selected/)
  await expect(paneItems(page).last()).toHaveAttribute('aria-current', 'true')
  await expect
    .poll(() =>
      switcher(page)
        .locator('.list')
        .evaluate((el) => el.scrollTop)
    )
    .toBeGreaterThan(0)
  const list = (await switcher(page).locator('.list').boundingBox())!
  const box = (await current.boundingBox())!
  expect(box.y).toBeGreaterThanOrEqual(list.y)
  expect(box.y + box.height).toBeLessThanOrEqual(list.y + list.height)
})

test('⌘P 전환기는 팔레트에서도 뜨고, Esc 로 닫으면 열기 전의 pane 으로 키가 가며, workspace 디렉토리를 고르면 그 디렉토리의 런처 명령 단계가 뜨고, 고른 명령을 그 workspace 의 새 cell 로 연다', async ({
  launch,
  dataDir
}) => {
  const launched = await twoWorkspaces(launch, dataDir)
  const { page, home } = launched

  await test.step('⇧⌘P 팔레트에서 Go to Pane or Favorite… 를 고르면 팔레트 대신 전환기가 뜨고 키가 전환기로 간다', async () => {
    await openPalette(launched)
    await page.keyboard.type('go to pane')
    await page.keyboard.press('Enter')
    await expect(page.locator('.palette:not(.switcher)')).toHaveCount(0)
    await expect(switcher(page).locator('.query')).toBeFocused()
    await page.keyboard.type('alpha')
    await expect(paneItems(page)).toHaveCount(1)
    await expect(switcher(page).locator('.query')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(switcher(page)).toHaveCount(0)
  })

  await test.step('⌘P 전환기를 Esc 로 닫으면 열기 전의 pane 으로 키가 간다', async () => {
    await openSwitcher(launched)
    await page.keyboard.type('alpha')
    await page.keyboard.press('Escape')
    await expect(switcher(page)).toHaveCount(0)
    await expect(cellGroups(page).nth(1)).toHaveClass(/selected/)
    await run(page, 'pwd', `${home}/beta`)
  })

  await test.step('⌘P 전환기에서 workspace 디렉토리를 고르면 그 디렉토리의 런처 명령 단계가 뜨고, 고른 명령을 그 workspace 의 새 cell 로 연다', async () => {
    await openSwitcher(launched)
    await dirItems(page).filter({ hasText: 'alpha' }).click()
    const launcher = page.locator('.palette.launcher')
    await expect(launcher).toBeVisible()
    await expect(switcher(page)).toHaveCount(0)
    await expect(launcher.locator('.section')).toContainText('~/alpha')
    await expect(launcher.locator('.section .where')).toHaveText('New Cell')
    await page.keyboard.type('shell')
    await page.keyboard.press('Enter')
    await expect(launcher).toHaveCount(0)
    await expect(cellItems(page)).toHaveCount(3)
    await expect(cellGroups(page).nth(1)).toHaveClass(/selected/)
    await run(page, 'pwd', `${home}/alpha`)
  })
})
