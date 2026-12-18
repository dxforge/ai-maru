import { join } from 'node:path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  clickMenu,
  collapseSidebar,
  grabHandle,
  expect,
  foregroundNames,
  git,
  hoverCard,
  newWorkspace,
  openPalette,
  panes,
  resizeBy,
  restartWith,
  run,
  shellSize,
  sidebarResizer,
  sidebarWidth,
  test,
  watchTerminalWidths,
  cellGroups,
  cellItems,
  cellFavorite,
  CLASSIC_SCROLLBARS,
  appRegionAt,
  appRegionsAt,
  cellPlaces,
  dialogCalls,
  END_EVERYTHING,
  newCell,
  openCanvas,
  openWindowCanvas,
  sockets,
  stubDialog,
  workspaceHeads,
  workspaceNames,
  toast,
  keepWorkspace,
  zshHome
} from './app'

// 셸에서 친 git 은 `/usr/bin/git`(xcrun shim)을 거치므로, 부하가 걸리면 `git switch` 한 번에 최대 3.6초 걸렸다. 15초는 그 값에 여유를 둔 것이고 잰 근거는 없다.
const shellGit = { timeout: 15_000 }

const opacity = (el: Locator) => el.evaluate((e) => Number(getComputedStyle(e).opacity))

function repoHome(dataDir: string): string {
  const home = zshHome(dataDir, 'proj', 'notes')
  git(join(home, 'proj'), 'init', '-q', '-b', 'main', '--ref-format=files')
  git(join(home, 'proj'), 'commit', '-q', '--allow-empty', '-m', 'init')
  return home
}

const branch = (page: Page) =>
  cellGroups(page).and(page.locator('.selected')).locator('.pane-row.focused .place .branch')
const tip = (page: Page) =>
  cellGroups(page).and(page.locator('.selected')).locator('.pane-row.focused')

const pathOf = async (page: Page, row: Locator) => (await hoverCard(page, row)).locator('.path')

function win(app: ElectronApplication) {
  return app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    return { title: w.getTitle(), path: w.getRepresentedFilename() }
  })
}

test('카드와 타이틀바는 저장소 이름과 branch, 밖에서는 디렉토리 이름을 보이고, 마지막 cell 을 닫으면 창 제목과 폴더 아이콘이 앱의 것으로 돌아온다', async ({
  launch,
  dataDir
}) => {
  const home = repoHome(dataDir)
  const { app, page } = await launch({ SHELL: '/bin/zsh', HOME: home })

  await test.step('저장소 안에서는 저장소 이름과 branch 를, 밖에서는 디렉토리 이름만 카드와 타이틀바에 보인다', async () => {
    await expect(cellPlaces(page)).toHaveText(['~'])
    await expect(branch(page)).toHaveCount(0)
    await expect(await pathOf(page, tip(page))).toHaveText('~')

    await page.keyboard.type('cd proj/.git\n')
    await page.keyboard.type('cd ..; mkdir -p a/b; cd a/b\n')
    await expect(branch(page)).toHaveText(/main$/)
    await expect(await pathOf(page, tip(page))).toHaveText('~/proj/a/b')
    await expect
      .poll(() => win(app))
      .toEqual({ title: 'proj — main', path: join(home, 'proj/a/b') })

    await page.keyboard.type('cd ~/notes\n')
    await expect(cellPlaces(page)).toHaveText(['notes'])
    await expect(branch(page)).toHaveCount(0)
    await expect.poll(() => win(app)).toEqual({ title: 'notes', path: join(home, 'notes') })
  })

  await test.step('마지막 cell 을 닫으면 창 제목과 폴더 아이콘이 앱의 것으로 돌아온다', async () => {
    await page.keyboard.type('cd ~/proj\n')
    await expect.poll(async () => (await win(app)).title).toBe('proj — main')
    await page.keyboard.type('exit\n')
    await expect(cellItems(page)).toHaveCount(0)
    await expect.poll(() => win(app)).toEqual({ title: 'AI Maru', path: '' })
  })
})

test('셸로 branch 를 바꾸면 다음 프롬프트에 따라가고, worktree 는 원래 저장소 이름을 쓴다', async ({
  launch,
  dataDir
}) => {
  // `shellGit` 을 네 번 기다리므로 다 쓰면 기본 30초를 넘는다.
  test.slow()
  const home = repoHome(dataDir)
  const { app, page } = await launch({ SHELL: '/bin/zsh', HOME: home })
  await page.keyboard.type('cd proj\n')
  await expect(branch(page)).toHaveText(/main$/, shellGit)

  await page.keyboard.type('git switch -q -c feat/1-x\n')
  await expect(branch(page)).toHaveText(/feat\/1-x$/, shellGit)
  await expect.poll(async () => (await win(app)).title).toBe('proj — feat/1-x')

  await page.keyboard.type('git switch -q --detach\n')
  await expect(branch(page)).toHaveText(/[0-9a-f]{7}$/, shellGit)

  await page.keyboard.type('git worktree add -q -b wt ../proj-wt && cd ../proj-wt\n')
  // worktree 로 cd 하기 전에도 cell 이름이 `proj` 이므로, branch 가 `wt` 로 바뀐 뒤에 이름을 확인한다.
  await expect(branch(page)).toHaveText(/wt$/, shellGit)
  await expect(await pathOf(page, tip(page))).toHaveText('~/proj-wt')
})

test('고른 cell 을 바꾸면 창 제목과 폴더 아이콘이 따라가고, 경로는 cell 마다 카드에 있으며 키 입력이 터미널에 남는다', async ({
  launch,
  dataDir
}) => {
  const home = repoHome(dataDir)
  const launched = await launch({ SHELL: '/bin/zsh', HOME: home })
  const { app, page } = launched
  await page.keyboard.type('cd proj\n')
  await expect(branch(page)).toHaveText(/main$/)
  await newWorkspace(launched, 2)
  await page.keyboard.type('cd ~/notes\n')

  await test.step('고른 cell 을 바꾸면 창 제목과 폴더 아이콘이 그것을 따른다', async () => {
    await expect.poll(() => win(app)).toEqual({ title: 'notes', path: join(home, 'notes') })

    await cellItems(page).nth(0).click()
    await expect.poll(() => win(app)).toEqual({ title: 'proj — main', path: join(home, 'proj') })
    await cellItems(page).nth(1).click()
    await expect.poll(() => win(app)).toEqual({ title: 'notes', path: join(home, 'notes') })
  })

  await test.step('경로는 cell 마다 카드에 있고, 헤더를 눌러도 키 입력이 터미널에 남는다', async () => {
    await expect(await pathOf(page, cellItems(page).nth(1))).toHaveText('~/notes')
    await expect(await pathOf(page, cellItems(page).nth(0))).toHaveText('~/proj')

    await cellItems(page).nth(0).click()
    await expect(cellGroups(page).nth(0)).toHaveClass(/selected/)
    await run(page, 'echo path-$((1+1))', 'path-2')
  })
})

test('사이드바를 접고 펴는 동안이나 접히는 도중에 다시 펴도 터미널을 중간 폭으로 맞추지 않는다', async ({
  launch
}) => {
  const { app, page } = await launch()

  await test.step('사이드바를 접고 펴는 동안에는 터미널 크기를 맞추지 않고, 폭이 다 바뀐 뒤 한 번 맞춘다', async () => {
    const before = await shellSize(page)
    const width = await sidebarWidth(page)
    const widths = await watchTerminalWidths(page)

    await collapseSidebar(app, page)
    const collapsed = await shellSize(page)
    await clickMenu(app, 'toggle-sidebar')
    await expect.poll(() => sidebarWidth(page)).toBe(width)
    const expanded = await shellSize(page)

    expect(collapsed.cols).toBeGreaterThan(before.cols)
    expect(expanded.cols).toBe(before.cols)
    expect(await widths()).toHaveLength(3)
  })

  await test.step('접히는 도중에 다시 펴도 터미널을 중간 폭으로 맞추지 않는다', async () => {
    const width = await sidebarWidth(page)
    const widths = await watchTerminalWidths(page)

    await clickMenu(app, 'toggle-sidebar')
    // `.side` 의 width transition(180ms, `App.vue`)이 도는 도중에 되돌린다.
    await page.waitForTimeout(60)
    await clickMenu(app, 'toggle-sidebar')

    await expect.poll(() => sidebarWidth(page)).toBe(width)
    await expect
      .poll(() => page.locator('.side').evaluate((el) => el.getAnimations().length))
      .toBe(0)
    expect(await widths()).toHaveLength(1)
  })
})

test('끄는 도중 사이드바를 닫아도 끌기가 끝나고, 그 뒤에도 키 입력이 터미널에 가며 터미널이 창 크기를 따른다', async ({
  launch
}) => {
  const { app, page } = await launch()
  await grabHandle(page, sidebarResizer(page), 30)

  await clickMenu(app, 'toggle-sidebar')
  await page.mouse.up()

  await expect(page.locator('.side')).not.toHaveClass(/resizing/)
  await clickMenu(app, 'toggle-sidebar')
  await expect(page.locator('.side')).not.toHaveClass(/resizing/)
  const before = await shellSize(page)
  await resizeBy(app, -200, 0)
  await expect.poll(async () => (await shellSize(page)).cols).toBeLessThan(before.cols)
})

test('고전 스크롤바 설정에서도 cell 의 별은 눌리고, 사이드바는 titlebar 와 마지막 workspace 아래의 빈 곳으로만, 터미널 영역 둘레 여백은 위쪽으로만 창을 끈다', async ({
  launch,
  dataDir
}) => {
  const home = zshHome(dataDir, 'sub')
  const launched = await launch({ SHELL: '/bin/zsh', HOME: home }, undefined, CLASSIC_SCROLLBARS)
  const { app, page } = launched
  await run(page, 'cd sub && echo in-$((1+1))', 'in-2')
  await keepWorkspace(page, 0)

  await test.step('고전 스크롤바 설정에서도 cell 의 별 가운데는 창 끌기 영역이 아니어서 별이 보이고 눌리고, 목록 아래 끝은 창 끌기 영역으로 남는다', async () => {
    await expect(page.locator('.sidebar .list > .os-scrollbar-vertical')).toHaveCount(1)
    await cellItems(page).nth(0).hover()
    const star = cellFavorite(page, 0)
    const box = (await star.boundingBox())!
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await star.hover()
    await expect(star).toBeVisible()
    expect(await appRegionAt(page, center.x, center.y)).toBe('no-drag')
    await star.click()
    await expect(star).toHaveAttribute('aria-pressed', 'true')
    // 목록 아래 끝에는 쓰지 않는 가로 스크롤바가 보이지 않은 채 깔려 있다.
    const list = (await page.locator('.sidebar .list').boundingBox())!
    expect(await appRegionAt(page, list.x + list.width / 2, list.y + list.height - 4)).toBe('drag')
  })

  await test.step('사이드바는 titlebar 와 마지막 workspace 아래의 빈 곳으로만 창을 끌고, workspace 들의 구간은 고전 스크롤바 설정에서도 어디든 끌지 않는다. 터미널 영역 둘레 여백은 사이드바를 접거나 Canvas 를 열어도 위쪽으로만 창을 끈다', async () => {
    await run(page, 'maru job new --name web sleep 600 && echo job-$((1+1))', 'job-2')
    await expect(page.locator('.sidebar .job-row')).toHaveCount(1)
    await newCell(launched, 2)
    await newWorkspace(launched, 3)
    await expect(page.locator('.sidebar .dir-card .more')).toHaveCount(1)
    await expect(page.locator('.sidebar .list > .os-scrollbar-vertical')).toHaveCount(1)

    await panes(page).first().hover()
    await expectSidebarRegions(page, true, 'gap')
    await expectMainGapRegions(page)
    await collapseSidebar(app, page)
    await expectSidebarRegions(page, false, 'gap')
    await expectMainGapRegions(page)
    await openCanvas(launched)
    await expectMainGapRegions(page)
  })
})

test('목록이 넘쳐 스크롤해도 titlebar 로는 창을 끌고, workspace 들의 구간은 끌지 않는다', async ({
  launch
}) => {
  const launched = await launch({}, undefined, CLASSIC_SCROLLBARS)
  const { app, page } = launched
  await resizeBy(app, 0, -450)
  for (let n = 2; n <= 8; n++) await newWorkspace(launched, n)
  const list = page.locator('.sidebar .list')
  await list.evaluate((el) => el.scrollTo(0, 60))
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(60)

  await panes(page).first().hover()
  await expectSidebarRegions(page, true, 'overflow')
  await collapseSidebar(app, page)
  await list.evaluate((el) => el.scrollTo(0, 60))
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(60)
  await expectSidebarRegions(page, false, 'overflow')
})

async function expectSidebarRegions(
  page: Page,
  open: boolean,
  bottom: 'gap' | 'overflow'
): Promise<void> {
  const scrollbar = page.locator('.sidebar .list > .os-scrollbar-vertical')
  const nav = await box(page.locator('.sidebar'))
  const titlebar = await box(page.locator('.sidebar .titlebar'))
  const list = await box(page.locator('.sidebar .list'))
  const used = await box(page.locator('.sidebar .workspaces'))
  const bar = await box(scrollbar)
  // 사이드바 너비를 바꾸는 `.resizer` 는 no-drag 다. 터미널 영역 옆 여백이 `.resizer` 보다 좁으면 `.resizer` 가 사이드바 오른쪽 끝에 겹친다.
  const resizer = open ? await box(page.locator('.resizer').first()) : undefined
  const inside = (r: typeof nav, x: number, y: number): boolean =>
    x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height
  if (bottom === 'gap') expect(used.y + used.height).toBeLessThan(list.y + list.height - 20)
  else {
    expect(used.y).toBeLessThan(list.y)
    expect(used.y + used.height).toBeGreaterThan(list.y + list.height)
  }
  const points: { x: number; y: number }[] = []
  for (let y = nav.y + 1; y < nav.y + nav.height; y += 4)
    for (let x = nav.x + 1; x < nav.x + nav.width; x += 4) points.push({ x, y })
  const regions = await appRegionsAt(page, points)
  const wrong = points
    .map(({ x, y }, i) => {
      const drag =
        !(resizer && inside(resizer, x, y)) &&
        (inside(titlebar, x, y) ||
          (y >= used.y + used.height && inside(list, x, y) && !inside(bar, x, y)))
      return { x, y, region: regions[i], want: drag ? 'drag' : 'no-drag' }
    })
    .filter(({ region, want }) => region !== want)
  expect(wrong).toEqual([])
}

/** 터미널 영역 둘레의 여백 가운데 위쪽만 창 드래그 영역이다. 위쪽 양 끝과 양옆·아래는 `.resizer` 자리이거나 끌지 않는 곳이다. */
async function expectMainGapRegions(page: Page): Promise<void> {
  const main = await box(page.locator('.main'))
  const card = await box(page.locator('.terminals'))
  const inCard = (x: number): boolean => x >= card.x && x < card.x + card.width
  const points: { x: number; y: number }[] = []
  for (let y = main.y + 1; y < main.y + main.height; y += 2)
    for (let x = main.x + 1; x < main.x + main.width; x += 2)
      if (!(inCard(x) && y >= card.y && y < card.y + card.height)) points.push({ x, y })
  const regions = await appRegionsAt(page, points)
  const wrong = points
    .map(({ x, y }, i) => ({ x, y, drag: regions[i] === 'drag', want: y < card.y && inCard(x) }))
    .filter(({ drag, want }) => drag !== want)
  expect(wrong).toEqual([])
}

const jobRows = (page: Page) => page.locator('.sidebar .job-row')

test('명령이 긴 job 의 카드는 명령을 세 줄에서 자르고 그 아래에 돈 시간을 보인다', async ({
  launch
}) => {
  const { page } = await launch()
  await run(
    page,
    'maru job new --name long sh -c "sleep 600; : $(seq -s - 1 2000)" && echo started-$((1+1))',
    'started-2'
  )
  const card = await hoverCard(page, jobRows(page).first())
  const command = card.locator('.run')
  await expect(command).toContainText('sh -c sleep 600; : 1-2-3')
  const lines = await command.evaluate((el) => ({
    shown: Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)),
    cut: el.scrollHeight > el.clientHeight
  }))
  expect(lines).toEqual({ shown: 3, cut: true })
  await expect(card.locator('.time')).toHaveText(/^Running for /)
  await expect(card.locator('.time')).toBeInViewport({ ratio: 1 })
})

test('도는 job 의 ✕ 는 확인 창을 띄우고 키보드로도 닿으며, 접은 사이드바에서는 job 줄의 꼬리표를 숨긴다', async ({
  launch
}) => {
  const { app, page } = await launch()

  await test.step('도는 job 의 ✕ 는 확인 창을 띄우고, 취소하면 남기며 Stop 을 고르면 끈다', async () => {
    await run(page, 'maru job new --name dev sleep 600 && echo started-$((1+1))', 'started-2')
    const dev = jobRows(page).first()
    await expect(dev.locator('.kill')).toHaveCSS('opacity', '0')
    await dev.hover()
    await expect.poll(() => opacity(dev.locator('.kill'))).toBeGreaterThan(0)
    await expect(dev.locator('.time')).toBeHidden()

    await stubDialog(app, 1)
    await dev.locator('.kill').click()
    await expect
      .poll(() => dialogCalls(app))
      .toMatchObject([
        {
          message: 'Stop this job?',
          detail: '`dev` is still running.',
          buttons: ['Stop', 'Cancel']
        }
      ])
    await expect(jobRows(page)).toHaveCount(1)
    await run(page, 'maru job list', /dev\s+running/)

    await stubDialog(app, 0)
    await dev.hover()
    await dev.locator('.kill').click()
    await expect(jobRows(page)).toHaveCount(0)
    await run(page, 'maru job list', 'no jobs')
  })

  await test.step('job ✕ 는 키보드로도 닿고, 포커스를 받으면 보인다', async () => {
    await panes(page).first().hover()
    await run(page, 'maru job new --name dev sleep 600 && echo focus-$((1+1))', 'focus-2')
    const kill = jobRows(page).first().locator('.kill')
    await expect(kill).toHaveCSS('opacity', '0')
    await kill.focus()
    await expect(kill).toBeFocused()
    await expect.poll(() => opacity(kill)).toBeGreaterThan(0)
    await stubDialog(app, 0)
    await page.keyboard.press('Enter')
    await expect(jobRows(page)).toHaveCount(0)
  })

  await test.step('접은 사이드바에서는 job 줄의 꼬리표를 숨긴다', async () => {
    await panes(page).first().locator('.xterm-screen').click()
    await run(page, 'maru job new --name dev sleep 600 && echo collapse-$((1+1))', 'collapse-2')
    await expect(jobRows(page)).toHaveCount(1)

    await collapseSidebar(app, page)
    await expect(jobRows(page).locator('.title')).toBeVisible()
    await expect(jobRows(page).locator('.time')).toBeHidden()
    await jobRows(page).first().hover()
    await expect(jobRows(page).locator('.kill')).toBeHidden()
  })
})

const nameInput = (page: Page) => page.locator('.sidebar .workspace-name-input')
const workspaceMenu = (page: Page) => page.locator('.sidebar .workspace-menu')

// 메뉴는 ⋮ 아래에 오른쪽 끝을 맞춰 떠 그 아래 줄을 덮는다. ⋮ 오른쪽의 접기 화살표 아래인 줄의 오른쪽 끝만 덮지 않는다.
// 그 자리 안쪽에는 마우스를 올리면 즐겨찾기 별이 뜨므로 별 바깥의 끝을 누른다.
async function clickRightEnd(el: Locator, inset = 3): Promise<void> {
  const b = (await el.boundingBox())!
  await el.click({ position: { x: b.width - inset, y: b.height / 2 } })
}

async function openWorkspaceMenu(page: Page, i: number): Promise<void> {
  await workspaceHeads(page).nth(i).hover()
  await workspaceHeads(page).nth(i).locator('.workspace-menu-button').click()
  await expect(nameInput(page)).toBeFocused()
}

test('workspace 이름을 메뉴나 ⇧⌘R 의 메뉴 항목으로 고치고, Esc·빈 이름·정한 뒤에는 터미널이 입력을 받는다', async ({
  launch
}) => {
  const { app, page } = await launch()
  await run(page, 'echo up-$((1+1))', 'up-2')

  await test.step('메뉴에서 이름을 고치다 Esc 를 누르면 메뉴가 닫히고 이름이 그대로이며, 비우고 정하면 자동 이름으로 돌아가며, 두 경우 모두 터미널이 입력을 받는다', async () => {
    const auto = (await workspaceNames(page).textContent())!

    await openWorkspaceMenu(page, 0)
    await expect(nameInput(page)).toBeFocused()
    await page.keyboard.type('review')
    await page.keyboard.press('Enter')
    await expect(workspaceNames(page)).toHaveText(['review'])

    await openWorkspaceMenu(page, 0)
    await expect(nameInput(page)).toBeFocused()
    await page.keyboard.type('other')
    await page.keyboard.press('Escape')
    await expect(nameInput(page)).toHaveCount(0)
    await expect(workspaceNames(page)).toHaveText(['review'])
    await run(page, 'echo esc-$((1+1))', 'esc-2')

    await openWorkspaceMenu(page, 0)
    await expect(nameInput(page)).toBeFocused()
    await page.keyboard.type('   ')
    await page.keyboard.press('Enter')
    await expect(workspaceNames(page)).toHaveText([auto])
    await run(page, 'echo empty-$((1+1))', 'empty-2')
  })

  await test.step('터미널에 포커스가 있을 때 ⇧⌘R 이 거는 Rename Workspace… 메뉴 항목은 workspace 메뉴의 이름 칸을 열고, 정하면 터미널이 입력을 받는다', async () => {
    await clickMenu(app, 'rename-workspace')
    await expect(nameInput(page)).toBeFocused()
    await page.keyboard.type('menu')
    await page.keyboard.press('Enter')
    await expect(workspaceNames(page)).toHaveText(['menu'])
    await run(page, 'echo menu-$((1+1))', 'menu-2')
  })
})

test('이름을 고치다 다른 workspace 의 메뉴를 열면 고치던 이름을 정하고 그 workspace 의 메뉴가 뜨며, 오류를 남기지 않는다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await newWorkspace(launched, 2)
  // 새 workspace 의 이름은 셸이 디렉토리를 알린 뒤에 정해진다.
  const first = '~'
  await expect(workspaceNames(page).nth(1)).toHaveText(first)
  await expect(workspaceNames(page).nth(0)).toHaveText(first)

  // 메뉴는 ⋮ 아래로 떠 아래쪽 workspace 의 헤더를 덮으므로 위쪽 workspace 의 메뉴를 연다.
  await openWorkspaceMenu(page, 1)
  await expect(nameInput(page)).toBeFocused()
  await page.keyboard.type('second')
  await openWorkspaceMenu(page, 0)
  await expect(workspaceMenu(page)).toHaveCount(1)
  await expect(nameInput(page)).toHaveCount(1)
  await expect(nameInput(page)).toHaveValue(first)
  await expect(workspaceNames(page)).toHaveText([first, 'second'])

  await page.keyboard.type('first')
  await page.keyboard.press('Enter')
  await expect(nameInput(page)).toHaveCount(0)
  await expect(workspaceNames(page)).toHaveText(['first', 'second'])
  await run(page, 'echo switch-$((1+1))', 'switch-2')
  expect(errors).toEqual([])
})

test('명령 팔레트의 Rename Workspace… 는 고른 cell 의 workspace 메뉴를 이름 칸에 포커스를 두고 열며, 접은 사이드바도 펴지 않고 연다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await newWorkspace(launched, 2)
  await collapseSidebar(app, page)

  await openPalette(launched)
  await page.keyboard.type('rename')
  await page.keyboard.press('Enter')
  await expect(nameInput(page)).toBeFocused()
  await expect(page.locator('.sidebar')).toHaveClass(/collapsed/)
  await page.keyboard.type('second')
  await page.keyboard.press('Enter')
  await expect(workspaceNames(page).nth(1)).toHaveText('second')
  await expect(workspaceNames(page).nth(0)).not.toHaveText('second')
  await run(page, 'echo palette-$((1+1))', 'palette-2')
})

test('이름을 고치다 pane 줄이나 다른 workspace 줄을 누르면 친 이름으로 정하고 터미널이 입력을 받는다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await newWorkspace(launched, 2)

  await test.step('이름을 고치다 pane 줄을 누르면 이미 고른 줄이든 아니든 친 이름으로 정하고 그 pane 이 입력을 받는다', async () => {
    const first = workspaceNames(page).nth(0)

    await openWorkspaceMenu(page, 0)
    await expect(nameInput(page)).toBeFocused()
    await page.keyboard.type('review')
    await clickRightEnd(cellItems(page).nth(1))
    await expect(nameInput(page)).toHaveCount(0)
    await expect(first).toHaveText('review')
    await run(page, 'echo same-$((1+1))', 'same-2')
    await expect(first).toHaveText('review')

    await openWorkspaceMenu(page, 0)
    await expect(nameInput(page)).toBeFocused()
    await page.keyboard.type('again')
    await clickRightEnd(cellItems(page).nth(0))
    await expect(nameInput(page)).toHaveCount(0)
    await expect(first).toHaveText('again')
    await run(page, 'echo other-$((1+1))', 'other-2')
    await expect(first).toHaveText('again')
  })

  await test.step('이름을 고치다 다른 workspace 줄을 누르면 친 이름으로 정하고 그 workspace 를 접으며, 터미널이 입력을 받는다', async () => {
    await cellItems(page).nth(1).click()
    await expect(cellGroups(page).nth(1)).toHaveClass(/selected/)
    const heads = workspaceHeads(page)

    await openWorkspaceMenu(page, 0)
    await expect(nameInput(page)).toBeFocused()
    await page.keyboard.type('review')
    await clickRightEnd(heads.nth(1), 16)
    await expect(nameInput(page)).toHaveCount(0)
    await expect(workspaceNames(page).nth(0)).toHaveText('review')
    await expect(heads.nth(1)).toHaveAttribute('aria-expanded', 'false')
    await run(page, 'echo fold-$((1+1))', 'fold-2')
  })
})

test('이름을 고치다 New Cell·Next Cell 로 cell 을 고르거나 사이드바를 접으면 친 이름으로 정하고 터미널이 입력을 받는다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched

  await openWorkspaceMenu(page, 0)
  await expect(nameInput(page)).toBeFocused()
  await page.keyboard.type('new')
  await newCell(launched, 2)
  await expect(nameInput(page)).toHaveCount(0)
  await expect(workspaceNames(page)).toHaveText(['new'])
  await run(page, 'echo new-$((1+1))', 'new-2')

  await openWorkspaceMenu(page, 0)
  await expect(nameInput(page)).toBeFocused()
  await page.keyboard.type('next')
  await clickMenu(app, 'next-cell')
  await expect(nameInput(page)).toHaveCount(0)
  await expect(workspaceNames(page)).toHaveText(['next'])
  await run(page, 'echo next-$((1+1))', 'next-2')

  await openWorkspaceMenu(page, 0)
  await expect(nameInput(page)).toBeFocused()
  await page.keyboard.type('fold')
  await clickMenu(app, 'toggle-sidebar')
  await expect(page.locator('.sidebar')).toHaveClass(/collapsed/)
  await expect(nameInput(page)).toHaveCount(0)
  await expect(workspaceHeads(page).nth(0)).toHaveAttribute('aria-label', 'Collapse fold')
  await run(page, 'echo fold-$((1+1))', 'fold-2')
})

test('workspace 메뉴는 헤더를 가리킬 때 접기 화살표 바로 왼쪽에 보이는 ⋮ 를 누르면 그 버튼 아래에 오른쪽 끝을 맞춰 사이드바 안에 뜨고, Keep Workspace 는 keep 을 켜고 그 항목에 체크 표시를 하며 Close Workspace 는 고른 cell 이 아니라 그 workspace 를 확인 창을 거쳐 닫는다', async ({
  launch,
  dataDir
}) => {
  const launched = await launch()
  const { app, page } = launched
  await page.keyboard.type('cat\n')
  await expect.poll(() => foregroundNames(dataDir)).toContain('cat')
  await newWorkspace(launched, 2)
  const second = await workspaceNames(page).nth(1).textContent()
  const button = workspaceHeads(page).nth(0).locator('.workspace-menu-button')
  await expect(button).toBeHidden()

  await openWorkspaceMenu(page, 0)
  const b = await box(button)
  const c = await box(workspaceHeads(page).nth(0).locator('.chevron'))
  expect(c.x).toBeGreaterThanOrEqual(b.x + b.width)
  expect(c.x).toBeLessThan(b.x + b.width + 8)
  const m = await box(workspaceMenu(page))
  expect(m.x + m.width).toBeCloseTo(b.x + b.width, 0)
  expect(m.x + m.width).toBeLessThanOrEqual(await sidebarWidth(page))
  expect(m.y).toBeGreaterThanOrEqual(b.y + b.height)
  expect(m.y).toBeLessThan(b.y + b.height + 8)
  const keepItem = workspaceMenu(page).getByRole('menuitemcheckbox', { name: 'Keep Workspace' })
  await expect(keepItem).toHaveAttribute('aria-checked', 'false')
  await keepItem.click()
  await expect(workspaceMenu(page)).toHaveCount(0)
  await expect(workspaceHeads(page).nth(0).locator('.keep')).toHaveAttribute('aria-pressed', 'true')
  await run(page, 'echo keep-$((1+1))', 'keep-2')

  await openWorkspaceMenu(page, 0)
  await expect(keepItem).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await expect(workspaceMenu(page)).toHaveCount(0)

  await stubDialog(app, 1)
  await openWorkspaceMenu(page, 0)
  await workspaceMenu(page).getByRole('menuitem', { name: 'Close Workspace' }).click()
  await expect.poll(() => dialogCalls(app)).toMatchObject([{ message: 'Close this workspace?' }])
  await expect(workspaceNames(page)).toHaveCount(2)

  await stubDialog(app, 0)
  await openWorkspaceMenu(page, 0)
  await workspaceMenu(page).getByRole('menuitem', { name: 'Close Workspace' }).click()
  await expect(workspaceNames(page)).toHaveText([second!])
  await run(page, 'echo closed-$((1+1))', 'closed-2')
})

const dirRows = (page: Page) => page.locator('.sidebar .dir-row')
const favoritesMenu = (page: Page) => page.locator('.favorites-menu')
const favoriteItems = (page: Page) =>
  favoritesMenu(page).locator('.favorite-item:not(.base-item) .favorite-open')
const baseItem = (page: Page) => favoritesMenu(page).locator('.base-item .favorite-open')
const moreButton = (page: Page, i: number) =>
  page.locator('.sidebar .workspace').nth(i).locator('.dir-card .more')

async function openFavorites(page: Page, i: number): Promise<void> {
  await moreButton(page, i).click()
  await expect(favoritesMenu(page)).toBeVisible()
}

async function removeFavorite(page: Page, name: string): Promise<void> {
  await favoritesMenu(page).locator('.favorite-item', { hasText: name }).hover()
  await favoritesMenu(page)
    .getByRole('button', { name: `Remove ${name} from Favorites` })
    .click()
}
const launcher = (page: Page) => page.locator('.palette.launcher')

async function reopenShell(page: Page, row: Locator): Promise<void> {
  await row.click()
  await expect(launcher(page)).toBeVisible()
  await page.keyboard.type('shell')
  await page.keyboard.press('Enter')
  await expect(launcher(page)).toHaveCount(0)
}

test('keep 을 켠 workspace 는 마지막 cell 을 닫아도 이름과 함께 남아 그 디렉토리의 줄을 보이고, 누르면 뜬 런처에서 고른 셸을 그 디렉토리에 열며 줄은 cell 위에 남고, 재시작 뒤에도 남고 keep 을 끄면 닫힌다', async ({
  launch,
  dataDir
}) => {
  const home = zshHome(dataDir, 'sub')
  const shell = { SHELL: '/bin/zsh', HOME: home }
  const launched = await launch(shell)
  const { app, page } = launched
  await run(page, 'cd sub && echo in-$((1+1))', 'in-2')
  await clickMenu(app, 'rename-workspace')
  await expect(nameInput(page)).toBeFocused()
  await page.keyboard.type('atlas')
  await page.keyboard.press('Enter')
  await openPalette(launched)
  await page.keyboard.type('workspace keep')
  await page.keyboard.press('Enter')
  const keep = workspaceHeads(page).nth(0).locator('.keep')
  await expect(keep).toHaveAttribute('aria-pressed', 'true')
  await newWorkspace(launched, 2)

  await cellItems(page).nth(0).click()
  await page.keyboard.type('exit\n')
  await expect(cellItems(page)).toHaveCount(1)
  await expect(workspaceNames(page)).toHaveText(['atlas', 'sub'])
  await expect(dirRows(page)).toHaveCount(1)
  await expect(dirRows(page)).toContainText('sub')
  await expect(dirRows(page).locator('.state svg[data-icon="folder-root"]')).toBeVisible()

  await reopenShell(page, dirRows(page))
  await expect(cellItems(page)).toHaveCount(2)
  await expect(dirRows(page)).toHaveCount(1)
  await expect(dirRows(page)).toContainText('sub')
  await expect(page.locator('.sidebar .dir-card .more')).toHaveCount(0)
  await expect(workspaceNames(page)).toHaveText(['atlas', 'sub'])
  await run(page, 'pwd', `${home}/sub`)
  await page.keyboard.type('exit\n')
  // 디렉토리 줄은 cell 이 열려 있어도 보이므로 cell 이 닫힌 것을 따로 기다린다.
  await expect(cellItems(page)).toHaveCount(1)
  await expect(dirRows(page)).toHaveCount(1)
  await restartWith(app)

  const again = await launch(shell)
  await expect(workspaceNames(again.page)).toHaveText(['atlas', 'sub'])
  await expect(dirRows(again.page)).toHaveCount(1)
  await workspaceHeads(again.page).nth(0).locator('.keep').click()
  await expect(workspaceNames(again.page)).toHaveText(['sub'])
})

test('cell 이 있는 workspace 는 keep 을 꺼도 토스트가 뜨지 않고, cell 이 없는 keep 을 켠 workspace 는 keep 을 끄면 토스트가 뜨며, Undo 를 누르면 그 workspace 가 keep 을 켠 채 같은 자리로 돌아오고 키 입력은 터미널로 간다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await clickMenu(app, 'rename-workspace')
  await expect(nameInput(page)).toBeFocused()
  await page.keyboard.type('atlas')
  await page.keyboard.press('Enter')
  const keep = workspaceHeads(page).nth(0).locator('.keep')
  await openPalette(launched)
  await page.keyboard.type('workspace keep')
  await page.keyboard.press('Enter')
  await expect(keep).toHaveAttribute('aria-pressed', 'true')
  await run(page, 'echo in-$((1+1))', 'in-2')
  await keep.click()
  await expect(keep).toHaveAttribute('aria-pressed', 'false')
  await expect(toast(page)).toHaveCount(0)
  await keep.click()
  await expect(keep).toHaveAttribute('aria-pressed', 'true')
  await newWorkspace(launched, 2)
  await cellItems(page).nth(0).click()
  await page.keyboard.type('exit\n')
  await expect(cellItems(page)).toHaveCount(1)
  await expect(dirRows(page)).toHaveCount(1)
  const names = await workspaceNames(page).allTextContents()
  const dir = await dirRows(page).getAttribute('aria-label')

  await keep.click()
  await expect(workspaceNames(page)).toHaveCount(1)
  await expect(toast(page)).toContainText("Removed 'atlas'")
  await toast(page).getByRole('button', { name: 'Undo' }).click()
  await expect(toast(page)).toHaveCount(0)
  await expect(workspaceNames(page)).toHaveText(names)
  await expect(keep).toHaveAttribute('aria-pressed', 'true')
  await expect(dirRows(page)).toHaveAttribute('aria-label', dir!)
  await run(page, 'echo back-$((1+1))', 'back-2')
})

test('cell 이 없는 keep 을 켠 workspace 만 남기고 끝내도 다음 실행에 그 workspace 가 남고 터미널 하나가 열리며, Close Workspace 는 keep 을 켠 workspace 도 닫는다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await clickMenu(app, 'rename-workspace')
  await expect(nameInput(page)).toBeFocused()
  await page.keyboard.type('atlas')
  await page.keyboard.press('Enter')
  await openPalette(launched)
  await page.keyboard.type('workspace keep')
  await page.keyboard.press('Enter')
  await expect(workspaceHeads(page).nth(0).locator('.keep')).toHaveAttribute('aria-pressed', 'true')
  await run(page, 'echo in-$((1+1))', 'in-2')
  await page.keyboard.type('exit\n')
  await expect(cellItems(page)).toHaveCount(0)
  await expect(dirRows(page)).toHaveCount(1)
  const closed = app.waitForEvent('close')
  await app.evaluate(({ app }) => app.quit())
  await closed

  const again = await launch()
  await expect(workspaceNames(again.page)).toHaveCount(2)
  await expect(workspaceNames(again.page).nth(0)).toHaveText('atlas')
  await expect(dirRows(again.page)).toHaveCount(1)
  await expect(cellItems(again.page)).toHaveCount(1)
  await run(again.page, 'echo up-$((1+1))', 'up-2')

  await reopenShell(again.page, dirRows(again.page))
  await expect(cellItems(again.page)).toHaveCount(2)
  await clickMenu(again.app, 'close-workspace')
  await expect(workspaceNames(again.page)).toHaveCount(1)
  await expect(workspaceNames(again.page)).not.toHaveText(['atlas'])
})

test('End everything 으로 끄면 터미널을 끝내고, keep 을 켠 workspace 는 이름·즐겨찾기와 함께 cell 없이 남으며 keep 을 끈 workspace 는 남지 않는다', async ({
  launch,
  dataDir
}) => {
  const home = zshHome(dataDir, 'sub')
  const shell = { SHELL: '/bin/zsh', HOME: home }
  const launched = await launch(shell)
  const { app, page } = launched
  await clickMenu(app, 'rename-workspace')
  await expect(nameInput(page)).toBeFocused()
  await page.keyboard.type('atlas')
  await page.keyboard.press('Enter')
  await run(page, 'cd sub && echo in-$((1+1))', 'in-2')
  await keepWorkspace(page, 0)
  await cellItems(page).nth(0).hover()
  await cellFavorite(page, 0).click()
  await expect(cellFavorite(page, 0)).toHaveAttribute('aria-pressed', 'true')
  await newWorkspace(launched, 2)
  await stubDialog(app, END_EVERYTHING)
  const closed = app.waitForEvent('close')
  await app.evaluate(({ app }) => app.quit())
  await closed
  expect(sockets(dataDir)).toEqual([])

  const again = await launch(shell)
  await expect(workspaceNames(again.page)).toHaveCount(2)
  await expect(workspaceNames(again.page).nth(0)).toHaveText('atlas')
  await expect(dirRows(again.page)).toHaveText(['~/sub'])
  await expect(moreButton(again.page, 0)).toHaveText('+1')
  await expect(cellItems(again.page)).toHaveCount(1)
  await run(again.page, 'echo up-$((1+1))', 'up-2')
})

test('keep 을 켠 workspace 의 cell 을 즐겨찾기에 넣어도 줄이 옮겨지지 않으며 키는 그 터미널로 간다. 같은 디렉토리의 cell 은 함께 ★ 이고, 닫으면 cell 이 남은 workspace 는 디렉토리 줄 하나에 즐겨찾기 수를 달고, 그 수를 누르면 cell 을 밀지 않고 뜬 목록에서 고르면 뜬 런처에서 고른 셸을 workspace 끝에 그 디렉토리로 연다. 재시작 뒤에도 남는다', async ({
  launch,
  dataDir
}) => {
  const home = zshHome(dataDir, 'sub')
  const shell = { SHELL: '/bin/zsh', HOME: home }
  const launched = await launch(shell)
  const { app, page } = launched
  await run(page, 'echo up-$((1+1))', 'up-2')
  await newWorkspace(launched, 2)
  await run(page, 'echo two-$((1+1))', 'two-2')
  await newCell(launched, 3)
  await run(page, 'cd sub && echo in-$((1+1))', 'in-2')
  await newCell(launched, 4)
  await run(page, 'cd ~/sub && echo also-$((1+1))', 'also-2')

  await keepWorkspace(page, 1)
  const names = await workspaceNames(page).allTextContents()
  await cellItems(page).nth(2).hover()
  await expect(cellFavorite(page, 2)).toHaveAttribute('aria-pressed', 'false')
  await cellFavorite(page, 2).click()
  await expect(cellFavorite(page, 2)).toHaveAttribute('aria-pressed', 'true')
  await expect(cellFavorite(page, 2).locator('svg')).toHaveAttribute('fill', 'currentColor')
  await expect(cellFavorite(page, 3)).toHaveAttribute('aria-pressed', 'true')
  await expect(cellFavorite(page, 1)).toHaveAttribute('aria-pressed', 'false')
  await expect(workspaceNames(page)).toHaveText(names)
  await run(page, 'echo kept-$((1+1))', 'kept-2')

  await page.keyboard.type('exit\n')
  await cellItems(page).nth(2).click()
  await page.keyboard.type('exit\n')
  await expect(cellItems(page)).toHaveCount(2)
  await expect(page.locator('.sidebar .dir-row')).toHaveCount(1)
  await expect(moreButton(page, 1)).toHaveText('+1')

  const before = await box(cellGroups(page).nth(1))
  await openFavorites(page, 1)
  expect(await box(cellGroups(page).nth(1))).toEqual(before)
  await expect(favoriteItems(page)).toHaveCount(1)
  await expect(favoriteItems(page)).toContainText('sub')
  await favoriteItems(page).click()
  await expect(favoritesMenu(page)).toHaveCount(0)
  await expect(launcher(page)).toBeVisible()
  await page.keyboard.type('shell')
  await page.keyboard.press('Enter')
  await expect(launcher(page)).toHaveCount(0)
  await expect(cellItems(page)).toHaveCount(3)
  await expect(cellGroups(page).nth(2)).toHaveClass(/selected/)
  await expect(cellFavorite(page, 2)).toHaveAttribute('aria-pressed', 'true')
  await run(page, 'pwd', `${home}/sub`)
  await restartWith(app)

  const again = await launch(shell)
  await openFavorites(again.page, 1)
  await expect(favoriteItems(again.page)).toContainText('sub')
})

test('cell 이 없는 keep 을 켠 workspace 의 카드도 디렉토리 줄 하나에 즐겨찾기 수를 달고, 마지막 cell 이 닫혀도 열린 목록은 남으며, 목록에서 고르면 뜬 런처에서 고른 셸을 그 디렉토리로 열고, 목록에서 마지막 즐겨찾기를 빼면 수와 목록이 사라진다', async ({
  launch,
  dataDir
}) => {
  const home = zshHome(dataDir, 'sub', 'lib')
  const launched = await launch({ SHELL: '/bin/zsh', HOME: home })
  const { page } = launched
  await run(page, 'cd sub && echo in-$((1+1))', 'in-2')
  await newCell(launched, 2)
  await run(page, 'cd ~/lib && echo lib-$((1+1))', 'lib-2')
  await keepWorkspace(page, 0)
  await cellItems(page).nth(1).hover()
  await cellFavorite(page, 1).click()
  await expect(cellFavorite(page, 1)).toHaveAttribute('aria-pressed', 'true')
  await newWorkspace(launched, 3)
  await cellItems(page).nth(1).click()
  await page.keyboard.type('exit\n')
  await expect(cellItems(page)).toHaveCount(2)
  await expect(dirRows(page)).toHaveText(['~/sub'])
  await expect(moreButton(page, 0)).toHaveText('+1')

  await cellItems(page).nth(0).click()
  await openFavorites(page, 0)
  await page.keyboard.type('exit\n')
  await expect(cellItems(page)).toHaveCount(1)
  await expect(dirRows(page)).toHaveText(['~/sub'])
  await expect(moreButton(page, 0)).toHaveText('+1')
  await expect(favoriteItems(page)).toHaveText(['lib'])

  await favoriteItems(page).click()
  await expect(favoritesMenu(page)).toHaveCount(0)
  await expect(launcher(page)).toBeVisible()
  await page.keyboard.type('shell')
  await page.keyboard.press('Enter')
  await expect(launcher(page)).toHaveCount(0)
  await expect(cellItems(page)).toHaveCount(2)
  await run(page, 'pwd', `${home}/lib`)
  await page.keyboard.type('exit\n')
  await expect(cellItems(page)).toHaveCount(1)

  await openFavorites(page, 0)
  await removeFavorite(page, 'lib')
  await expect(favoritesMenu(page)).toHaveCount(0)
  await expect(moreButton(page, 0)).toHaveCount(0)
  await expect(dirRows(page)).toHaveText(['~/sub'])
})

test('keep 을 켜지 않은 workspace 에는 별로도 메뉴의 Toggle Favorite 로도 즐겨찾기를 넣지 못하고, keep 을 켜면 넣으며, 즐겨찾기 목록에서 빼면 그 디렉토리의 cell 도 ★ 가 빠지고, keep 을 끄면 즐겨찾기도 지우고 Undo 로 함께 되돌린다', async ({
  launch,
  dataDir
}) => {
  const home = zshHome(dataDir, 'sub', 'lib')
  const launched = await launch({ SHELL: '/bin/zsh', HOME: home })
  const { app, page } = launched
  await run(page, 'echo up-$((1+1))', 'up-2')
  await newCell(launched, 2)
  await run(page, 'cd sub && echo in-$((1+1))', 'in-2')
  await newCell(launched, 3)
  await run(page, 'cd ~/lib && echo lib-$((1+1))', 'lib-2')
  const keep = workspaceHeads(page).nth(0).locator('.keep')

  await cellItems(page).nth(1).hover()
  await expect(cellFavorite(page, 1)).toHaveAttribute('aria-disabled', 'true')
  // Playwright 는 aria-disabled 인 버튼을 누르지 않고 기다린다. 눌러도 바뀌지 않는지 보려고 그 검사를 건너뛴다.
  await cellFavorite(page, 1).click({ force: true })
  await expect(cellFavorite(page, 1)).toHaveAttribute('aria-pressed', 'false')
  await clickMenu(app, 'toggle-favorite-cell')
  await expect(toast(page)).toContainText('Keep Workspace to add favorites.')
  await expect(cellFavorite(page, 1)).toHaveAttribute('aria-pressed', 'false')

  await keepWorkspace(page, 0)
  await cellItems(page).nth(1).hover()
  await expect(cellFavorite(page, 1)).toHaveAttribute('aria-disabled', 'false')
  await cellFavorite(page, 1).click()
  await expect(cellFavorite(page, 1)).toHaveAttribute('aria-pressed', 'true')
  await cellFavorite(page, 1).click()
  await expect(cellFavorite(page, 1)).toHaveAttribute('aria-pressed', 'false')
  // 다른 cell 의 별을 눌러도 키는 고른 cell 의 터미널로 간다.
  await run(page, 'echo un-$((1+1))', 'un-2')
  await expect(toast(page)).toHaveCount(0)

  await cellItems(page).nth(2).hover()
  await cellFavorite(page, 2).click()
  await cellItems(page).nth(1).hover()
  await cellFavorite(page, 1).click()
  await openFavorites(page, 0)
  await expect(favoriteItems(page)).toHaveCount(2)
  await removeFavorite(page, 'lib')
  await expect(favoriteItems(page)).toHaveCount(1)
  await expect(cellFavorite(page, 2)).toHaveAttribute('aria-pressed', 'false')
  await expect(cellFavorite(page, 1)).toHaveAttribute('aria-pressed', 'true')
  await panes(page).first().click()
  await expect(favoritesMenu(page)).toHaveCount(0)

  await workspaceHeads(page).nth(0).hover()
  await keep.click()
  await expect(keep).toHaveAttribute('aria-pressed', 'false')
  await expect(cellFavorite(page, 1)).toHaveAttribute('aria-pressed', 'false')
  await expect(cellItems(page)).toHaveCount(3)
  await expect(toast(page)).toContainText('Removed favorites from')
  await toast(page).getByRole('button', { name: 'Undo' }).click()
  await expect(keep).toHaveAttribute('aria-pressed', 'true')
  await expect(cellFavorite(page, 1)).toHaveAttribute('aria-pressed', 'true')
  await openFavorites(page, 0)
  await expect(favoriteItems(page)).toHaveCount(1)
})

test('즐겨찾기 목록은 맨 위에 지울 수 없는 workspace 디렉토리 줄을 두고, 즐겨찾기 줄의 tooltip 은 그 디렉토리 아래면 상대 경로를, 아니면 홈을 ~ 로 쓴 경로를 달며, Esc 로 닫힌다', async ({
  launch,
  dataDir
}) => {
  const home = zshHome(dataDir, 'sub')
  const launched = await launch({ SHELL: '/bin/zsh', HOME: home })
  const { page } = launched
  await run(page, 'cd sub && echo in-$((1+1))', 'in-2')
  await newCell(launched, 2)
  await run(page, 'cd ~/sub && mkdir -p deep && cd deep && echo deep-$((1+1))', 'deep-2')
  await keepWorkspace(page, 0)
  for (const i of [0, 1]) {
    await cellItems(page).nth(i).hover()
    await cellFavorite(page, i).click()
  }

  await openFavorites(page, 0)
  await expect(baseItem(page)).toHaveText('sub')
  await expect(baseItem(page)).toHaveAttribute('data-tooltip', '~/sub')
  await expect(
    favoritesMenu(page).getByRole('button', { name: 'Remove sub from Favorites' })
  ).toHaveCount(1)
  await expect(favoriteItems(page)).toHaveText(['deep', 'sub'])
  await expect(favoriteItems(page).nth(1)).toHaveAttribute('data-tooltip', '~/sub')
  await expect(favoriteItems(page).nth(0)).toHaveAttribute('data-tooltip', 'deep')
  await page.keyboard.press('Escape')
  await expect(favoritesMenu(page)).toHaveCount(0)
  await run(page, 'echo esc-$((1+1))', 'esc-2')

  await openFavorites(page, 0)
  await baseItem(page).click()
  await expect(favoritesMenu(page)).toHaveCount(0)
  await expect(launcher(page)).toBeVisible()
  await page.keyboard.type('shell')
  await page.keyboard.press('Enter')
  await expect(launcher(page)).toHaveCount(0)
  await expect(cellItems(page)).toHaveCount(3)
  await run(page, 'pwd', `${home}/sub`)
})

const outsideSpots = async (page: Page) => {
  const center = async (el: Locator) => {
    const b = (await el.boundingBox())!
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  }
  const list = (await page.locator('.sidebar .list').boundingBox())!
  return [
    { x: list.x + list.width / 2, y: list.y + list.height - 8 },
    await center(page.locator('.sidebar .titlebar')),
    await center(page.locator('.canvas.window .title-row')),
    await center(page.locator('.panel-bar .titlebar')),
    await center(page.locator('.main-top'))
  ]
}

test('workspace 메뉴는 바깥 어디를 눌러도 닫히며 누른 자리의 동작도 하고, 열린 동안에는 창 드래그 영역을 꺼서 사이드바 빈 곳·제목 줄·터미널 영역 위 여백을 눌러도 닫힌다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await run(page, 'echo a-$((1+1))', 'a-2')
  await newWorkspace(launched, 2)
  await newCell(launched, 3)
  await openWindowCanvas(launched)
  await expect(cellGroups(page).nth(2)).toHaveClass(/selected/)

  await openWorkspaceMenu(page, 0)
  await clickRightEnd(cellItems(page).nth(1))
  await expect(workspaceMenu(page)).toHaveCount(0)
  await expect(cellGroups(page).nth(1)).toHaveClass(/selected/)

  await openWorkspaceMenu(page, 0)
  await panes(page).filter({ visible: true }).first().click()
  await expect(workspaceMenu(page)).toHaveCount(0)
  await run(page, 'echo t-$((1+1))', 't-2')

  for (const { x, y } of await outsideSpots(page)) {
    expect(await appRegionAt(page, x, y)).toBe('drag')
    await openWorkspaceMenu(page, 0)
    expect(await appRegionAt(page, x, y)).toBe('no-drag')
    await page.mouse.click(x, y)
    await expect(workspaceMenu(page)).toHaveCount(0)
    expect(await appRegionAt(page, x, y)).toBe('drag')
  }
})

test('workspace 메뉴 안의 버튼이 아닌 곳을 눌러도 메뉴가 남고 이름 칸이 입력을 받으며, 창 크기가 바뀌어 닫히거나 keep 을 꺼 workspace 와 함께 사라져도 터미널이 입력을 받는다', async ({
  launch,
  dataDir
}) => {
  const home = zshHome(dataDir, 'sub')
  const launched = await launch({ SHELL: '/bin/zsh', HOME: home })
  const { app, page } = launched
  await run(page, 'cd sub && echo in-$((1+1))', 'in-2')
  await keepWorkspace(page, 0)
  await newWorkspace(launched, 2)

  await openWorkspaceMenu(page, 0)
  for (const spot of [
    workspaceMenu(page).locator('hr').first(),
    workspaceMenu(page).locator('.name-field')
  ]) {
    const b = (await spot.boundingBox())!
    await page.mouse.click(b.x + 2, b.y + b.height / 2)
    await expect(workspaceMenu(page)).toHaveCount(1)
    await expect(nameInput(page)).toBeFocused()
  }
  await page.keyboard.press('Escape')
  await expect(workspaceMenu(page)).toHaveCount(0)

  await openWorkspaceMenu(page, 0)
  await resizeBy(app, -40, 0)
  await expect(workspaceMenu(page)).toHaveCount(0)
  await run(page, 'echo sized-$((1+1))', 'sized-2')

  await cellItems(page).nth(0).click()
  await page.keyboard.type('exit\n')
  await expect(cellItems(page)).toHaveCount(1)
  await expect(workspaceHeads(page)).toHaveCount(2)
  await openWorkspaceMenu(page, 0)
  await workspaceMenu(page).getByRole('menuitemcheckbox', { name: 'Keep Workspace' }).click()
  await expect(workspaceHeads(page)).toHaveCount(1)
  await expect(workspaceMenu(page)).toHaveCount(0)
  await run(page, 'echo gone-$((1+1))', 'gone-2')
})

const box = async (el: Locator) => (await el.boundingBox())!
