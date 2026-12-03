import type { Page } from '@playwright/test'
import {
  activeTerminal,
  clickMenu,
  DOM_RENDERER,
  DRAG_LOG_ENV,
  dragRegion,
  expect,
  openPalette,
  resizeBy,
  rows,
  run,
  screen,
  shellSize,
  test,
  cellGroups,
  cellItems,
  windowLosesFocus,
  windowRegainsFocus,
  writeConfig
} from './app'

function palette(page: Page) {
  return page.locator('.palette')
}

function items(page: Page) {
  return palette(page).locator('.item')
}

async function typesIntoTerminal(page: Page, marker: string): Promise<void> {
  await run(page, `echo ${marker}-$((1+1))`, `${marker}-2`)
}

/**
 * kitty 키보드 플래그를 켜거나 끈 뒤에 출력된 `marker` 를 renderer 가 그릴 때까지 기다린다. 키를 kitty 시퀀스로 바꿀지는
 * renderer 의 xterm 이 가진 플래그로 정한다. `toShow` 가 읽는 host 의 화면에 찍힌 뒤에도 xterm 은 그 출력을 아직 파싱하지
 * 않았을 수 있고, 그 사이에 보낸 키는 플래그를 바꾸기 전의 시퀀스로 보내진다. `launch(DOM_RENDERER)` 로 띄운 테스트만 쓴다.
 */
async function drawn(page: Page, marker: string): Promise<void> {
  await expect(rows(page)).toContainText(marker)
}

async function armKitty(page: Page, flags: number, read: string): Promise<void> {
  await page.keyboard.type(
    `printf '\\033[>${flags}u'; echo armed-${flags}-$((1+1)); IFS= read -rs ${read} k; printf '\\033[<u'; printf 'got=%q\\n' "$k"\n`
  )
  await drawn(page, `armed-${flags}-2`)
}

test('명령은 File·View 메뉴 맨 위에 단축키와 함께 팔레트의 묶음 순서로 있고 묶음 사이에 구분선이 있으며, ⌘W 는 Close Window 가 아니며, 새로 고침과 창 zoom 은 메뉴에 없다. Restart 는 앱 메뉴의 Quit 바로 위에 있다', async ({
  launch
}) => {
  const { app } = await launch()
  const menus = await app.evaluate(({ Menu }) => {
    const items = (role: string) =>
      Menu.getApplicationMenu()!
        .items.find((i) => i.role?.toLowerCase() === role)!
        .submenu!.items.map((i) => [
          i.type === 'separator' ? '-' : i.id,
          i.label,
          i.accelerator ?? null
        ])
    const roles = Menu.getApplicationMenu()!.items.flatMap(
      (top) => top.submenu?.items.map((i) => i.role?.toLowerCase() ?? null) ?? []
    )
    const lastTypes = Menu.getApplicationMenu()!.items.map((top) => top.submenu?.items.at(-1)?.type)
    return { file: items('filemenu'), view: items('viewmenu'), roles, lastTypes }
  })
  expect(menus.file).toEqual([
    ['new-workspace', 'New Workspace', 'Command+N'],
    ['rename-workspace', 'Rename Workspace…', 'Shift+Command+R'],
    ['toggle-keep-workspace', 'Keep Workspace', 'Alt+Command+P'],
    ['toggle-favorite-cell', 'Toggle Favorite', 'Control+Command+T'],
    ['close-workspace', 'Close Workspace', 'Shift+Command+W'],
    ['-', '', null],
    ['new-cell', 'New Cell', 'Command+T'],
    ['-', '', null],
    ['split-right', 'Split Right', 'Command+D'],
    ['split-down', 'Split Down', 'Shift+Command+D'],
    ['close-pane', 'Close Pane', 'Command+W'],
    ['background-pane', 'Send Pane to Background', 'Shift+Command+H'],
    ['-', '', null],
    ['launcher', 'Open Launcher', 'Command+O'],
    ['launch-workspace', 'Launch in New Workspace…', null],
    ['launch-cell', 'Launch in New Cell…', null],
    ['launch-split-right', 'Launch Split Right…', null],
    ['launch-split-down', 'Launch Split Down…', null]
  ])
  expect(menus.view.slice(0, 31)).toEqual([
    ['next-cell', 'Next Cell', 'Shift+Command+]'],
    ['previous-cell', 'Previous Cell', 'Shift+Command+['],
    ['widen-cell', 'Widen Cell', 'Shift+Command+.'],
    ['narrow-cell', 'Narrow Cell', 'Shift+Command+,'],
    ['reset-cell-width', 'Reset Cell Width', 'Shift+Command+/'],
    ['-', '', null],
    ['next-pane', 'Next Pane', 'Command+]'],
    ['previous-pane', 'Previous Pane', 'Command+['],
    ['focus-pane-left', 'Focus Pane Left', 'Alt+Command+Left'],
    ['focus-pane-right', 'Focus Pane Right', 'Alt+Command+Right'],
    ['focus-pane-up', 'Focus Pane Up', 'Alt+Command+Up'],
    ['focus-pane-down', 'Focus Pane Down', 'Alt+Command+Down'],
    ['-', '', null],
    ['resize-pane-left', 'Resize Pane Left', 'Control+Command+Left'],
    ['resize-pane-right', 'Resize Pane Right', 'Control+Command+Right'],
    ['resize-pane-up', 'Resize Pane Up', 'Control+Command+Up'],
    ['resize-pane-down', 'Resize Pane Down', 'Control+Command+Down'],
    ['equalize-panes', 'Equalize Panes', 'Control+Command+='],
    ['-', '', null],
    ['command-palette', 'Command Palette…', 'Shift+Command+P'],
    ['go-to-pane', 'Go to Pane or Favorite…', 'Command+P'],
    ['-', '', null],
    ['toggle-sidebar', 'Toggle Sidebar', 'Command+B'],
    ['toggle-canvas', 'Toggle Canvas', 'Alt+Command+B'],
    ['toggle-view-mode', 'Toggle View Mode', 'Command+\\'],
    ['-', '', null],
    ['increase-font-size', 'Increase Font Size', 'Command+Plus'],
    ['decrease-font-size', 'Decrease Font Size', 'Command+-'],
    ['reset-font-size', 'Reset Font Size', 'Command+0'],
    ['clear-scrollback', 'Clear Scrollback', 'Command+K'],
    ['-', '', null]
  ])
  expect(menus.lastTypes).not.toContain('separator')
  expect(menus.roles).not.toContain('close')
  expect(menus.roles).not.toContain('reload')
  expect(menus.roles).not.toContain('forcereload')
  expect(menus.roles).toContain('toggledevtools')
  expect(menus.roles).not.toContain('zoomin')
  expect(menus.roles).not.toContain('zoomout')
  expect(menus.roles).not.toContain('resetzoom')

  await test.step('Restart 는 앱 메뉴의 Quit 바로 위에 있다', async () => {
    const appItems = await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()!.items[0].submenu!.items.map((i) => i.id ?? i.role ?? '')
    )
    expect(appItems.slice(-2)).toEqual(['restart', 'quit'])
  })
})

test('터미널에 포커스가 있어도 명령의 키는 셸로 보내지 않고 메뉴나 창으로 흘려보낸다', async ({
  launch
}) => {
  const { page } = await launch()
  await page.evaluate(() => {
    const seen: { code: string; prevented: boolean }[] = []
    Object.assign(window, { seen })
    document.addEventListener('keydown', (e) => {
      if (e.metaKey && e.key !== 'Meta') seen.push({ code: e.code, prevented: e.defaultPrevented })
    })
  })
  await page.keyboard.type('echo pass-$((1+1))')

  await page.keyboard.press('Meta+Backslash')
  await page.keyboard.press('Alt+Meta+ArrowLeft')
  await page.keyboard.press('Alt+Meta+KeyB')
  await page.keyboard.press('Meta+KeyB')
  await page.keyboard.press('Shift+Meta+BracketRight')
  await page.keyboard.press('Meta+BracketRight')
  await page.keyboard.press('Meta+BracketLeft')
  await page.keyboard.press('Meta+Equal')
  await page.keyboard.press('Meta+Minus')
  await page.keyboard.press('Meta+Digit0')
  await page.keyboard.press('Shift+Meta+Period')
  await page.keyboard.press('Shift+Meta+Comma')
  await page.keyboard.press('Shift+Meta+KeyR')

  expect(await page.evaluate(() => (window as unknown as { seen: unknown[] }).seen)).toEqual([
    { code: 'Backslash', prevented: false },
    { code: 'ArrowLeft', prevented: false },
    { code: 'KeyB', prevented: false },
    { code: 'KeyB', prevented: false },
    { code: 'BracketRight', prevented: false },
    { code: 'BracketRight', prevented: false },
    { code: 'BracketLeft', prevented: false },
    { code: 'Equal', prevented: false },
    { code: 'Minus', prevented: false },
    { code: 'Digit0', prevented: false },
    { code: 'Period', prevented: false },
    { code: 'Comma', prevented: false },
    { code: 'KeyR', prevented: false }
  ])
  // 키가 글자로 새면 줄 끝에 붙는다. 새어 나온 \ 는 뒤의 $ 를 이스케이프하므로 pass-24 가 찍히지 않는다.
  await run(page, '$((2+2))', 'pass-24')
})

test('터미널에서 ⇧↩ 은 kitty 키보드 프로토콜을 켠 프로그램에만 CSI u 로 가고, 셸에는 ↩ 으로 간다', async ({
  launch
}) => {
  const { page } = await launch(DOM_RENDERER)
  await page.keyboard.type('echo plain-$((1+1))')
  await page.keyboard.press('Shift+Enter')
  await expect(screen(page)).toShow('plain-2')

  await armKitty(page, 1, '-n7')
  await page.keyboard.press('Shift+Enter')

  await expect(screen(page)).toShow("got=$'\\E[13;2u'")
})

// Playwright 의 `keyboard.press` 는 key 와 code 가 다른 키를 만들지 못하므로 CDP 로 보낸다.
async function pressHangulCtrlR(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const key = { modifiers: 2, windowsVirtualKeyCode: 82, code: 'KeyR', key: 'ㄱ' }
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
  await cdp.detach()
}

test('한글 배열의 ⌃R 은 kitty 프로그램이 켠 플래그에 따라 base layout key 와 뗀 키를 붙여 간다', async ({
  launch
}) => {
  const { page } = await launch(DOM_RENDERER)

  await test.step('한글 배열의 ⌃R 은 플래그 4 를 켠 kitty 프로그램에 물리 키의 r 을 base layout key 로 붙여 간다', async () => {
    await armKitty(page, 5, '-t 2 -n15')
    await pressHangulCtrlR(page)
    await expect(screen(page)).toShow("got=$'\\E[12593::114;5u'")

    await armKitty(page, 1, '-t 2 -n10')
    await pressHangulCtrlR(page)
    await expect(screen(page)).toShow("got=$'\\E[12593;5u'")

    await page.keyboard.type(
      'echo legacy-$((1+1)); IFS= read -rs -t 2 -n1 k; printf \'got=%q\\n\' "$k"\n'
    )
    await drawn(page, 'legacy-2')
    await pressHangulCtrlR(page)
    await expect(screen(page)).toShow("got=$'\\022'")
  })

  await test.step('플래그 2 를 함께 켠 kitty 프로그램에는 한글 배열의 ⌃R 을 뗄 때도 누를 때와 같은 키 번호와 base layout key 로 간다', async () => {
    await armKitty(page, 7, '-t 2 -n32')
    await pressHangulCtrlR(page)
    await expect(screen(page)).toShow("got=$'\\E[12593::114;5u\\E[12593::114;5:3u'")
  })
})

test('한글을 조합하는 중에 누른 한글 배열의 ⌃R 은 조합한 글자 뒤에 base layout key 를 붙여 kitty 프로그램에 간다', async ({
  launch
}) => {
  const { page } = await launch(DOM_RENDERER)
  // 하(ed 95 98) 뒤에 ESC [12593::114;5 가 와야 한다. `read -d u` 는 시퀀스 끝의 u 앞까지 읽는다.
  await page.keyboard.type(
    `printf '\\033[>5u'; echo armed-$((1+1)); IFS= read -rs -t 2 -d u k; printf '\\033[<u'; printf '%s' "$k" | xxd -p | sed 's/^/got=/'\n`
  )
  await drawn(page, 'armed-2')

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: '하', selectionStart: 1, selectionEnd: 1 })
  const key = { modifiers: 2, windowsVirtualKeyCode: 82, code: 'KeyR', key: 'ㄱ' }
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
  await cdp.send('Input.insertText', { text: '하' })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
  await cdp.detach()

  await expect(screen(page)).toShow('got=ed95981b5b31323539333a3a3131343b35')
})

async function composeThenMetaKey(page: Page, code: string, keyCode: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: '하', selectionStart: 1, selectionEnd: 1 })
  const key = { modifiers: 4, windowsVirtualKeyCode: keyCode, code, key: code }
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
  await cdp.send('Input.insertText', { text: '하' })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
  await cdp.detach()
}

test('터미널에서 ⌘⌫ 은 커서 앞의 입력을 지우고, 한글을 조합하는 중의 ⌘⌫ 은 조합하던 글자까지 지우며 ⌘← 는 글자를 넣은 뒤 줄 처음으로 가고, ⌥P 는 ESC p 를 보내며, ⌘↩ 은 kitty 가 아닌 프로그램에도 가지 않는다', async ({
  launch
}) => {
  const { page } = await launch()

  await test.step('터미널에서 ⌘⌫ 은 커서 앞의 입력을 지운다', async () => {
    await page.keyboard.type('echo gone')

    await page.keyboard.press('Meta+Backspace')
    await page.keyboard.type('echo kept-$((1+1))\n')

    await expect(screen(page)).toShow('kept-2')
    await expect(screen(page)).not.toShow('gone')
  })

  await test.step('터미널에서 한글을 조합하는 중에 ⌘⌫ 을 누르면 조합하던 글자까지 지운다', async () => {
    await page.keyboard.insertText('안녕')

    await composeThenMetaKey(page, 'Backspace', 8)
    await page.keyboard.type('echo composed-$((1+1))\n')

    await expect(screen(page)).toShow('composed-2')
  })

  await test.step('터미널에서 한글을 조합하는 중에 ⌘← 를 누르면 조합하던 글자를 넣은 뒤 줄 처음으로 간다', async () => {
    await page.keyboard.insertText('안녕')

    await composeThenMetaKey(page, 'ArrowLeft', 37)
    await page.keyboard.type('echo ')
    await page.keyboard.press('Meta+ArrowRight')
    await page.keyboard.type('-$((1+1))\n')

    await expect(screen(page)).toShow('안녕하-2')
  })

  await test.step('터미널에서 ⌥ 는 Meta 로 가서 ⌥P 는 ESC p 를 보낸다', async () => {
    await page.keyboard.type('IFS= read -rsn2 k; printf \'got=%q\\n\' "$k"\n')

    await page.keyboard.press('Alt+KeyP')

    await expect(screen(page)).toShow("got=$'\\Ep'")
  })

  await test.step('kitty 키보드 모드가 아닌 프로그램에도 표에 없는 ⌘↩ 은 가지 않는다', async () => {
    await page.keyboard.type('IFS= read -rs -t 2 -n1 k; printf \'got=%q\\n\' "$k"\n')

    await page.keyboard.press('Meta+Enter')
    await page.keyboard.press('KeyX')

    await expect(screen(page)).toShow('got=x')
  })
})

test('kitty 키보드 모드인 프로그램이 떠 있어도 ⌘ 조합은 프로그램으로 가지 않고 메뉴나 창으로 흘려보낸다', async ({
  launch
}) => {
  const { page } = await launch(DOM_RENDERER)
  // ⌘ 조합의 누름이나 뗌(flag 2)이 하나라도 새면 그 ESC 가 먼저 읽힌다. 새지 않으면 뒤에 누르는 x 를 읽고 바로 끝난다.
  await armKitty(page, 3, '-t 2 -n1')
  await page.evaluate(() => {
    const seen: { code: string; prevented: boolean }[] = []
    Object.assign(window, { seen })
    document.addEventListener('keydown', (e) => {
      if (e.metaKey && !['Meta', 'Shift', 'Alt'].includes(e.key))
        seen.push({ code: e.code, prevented: e.defaultPrevented })
    })
  })

  // KeyC 부터 Shift+Digit0 까지는 단축키 표(shortcuts.ts)에 있는 키, KeyE 부터는 표에 없는 키다.
  const keys = [
    'KeyC',
    'KeyQ',
    'KeyZ',
    'Equal',
    'Shift+Equal',
    'Minus',
    'Shift+Minus',
    'Digit0',
    'Shift+Digit0',
    'KeyE',
    'Slash',
    'Digit1',
    'ArrowUp',
    'Enter',
    'Shift+KeyK',
    'Alt+KeyE'
  ]
  for (const key of keys) await page.keyboard.press(`Meta+${key}`)
  await page.keyboard.press('KeyX')

  expect(await page.evaluate(() => (window as unknown as { seen: unknown[] }).seen)).toEqual(
    keys.map((key) => ({ code: key.split('+').at(-1), prevented: false }))
  )
  await expect(screen(page)).toShow('got=x')
})

test('kitty 키보드 모드인 프로그램은 ⌘ 와, ⌘ 를 쥔 채 누른 ⇧·⌥·⌃ 같은 modifier 단독 누름은 받는다', async ({
  launch
}) => {
  const { page } = await launch(DOM_RENDERER)
  await armKitty(page, 8, '-t 2 -n43')

  await page.keyboard.down('Meta')
  await page.keyboard.press('Shift')
  await page.keyboard.press('Alt')
  await page.keyboard.press('Control')
  await page.keyboard.up('Meta')

  await expect(screen(page)).toShow("got=$'\\E[57444;9u\\E[57441;10u\\E[57443;11u\\E[57442;13u'")
})

// 고른 영역은 DOM renderer 만 `.xterm-selection` 으로 그린다.
const selection = (page: Page) => page.locator('.terminal-view.active .xterm-selection div')

test('터미널에서 ⌘A 는 터미널의 내용을 모두 고르고, ⇧⌘A 는 고르지 않는다', async ({ launch }) => {
  const { page } = await launch(DOM_RENDERER)
  await run(page, 'echo all-$((1+1))', 'all-2')
  await expect(selection(page)).toHaveCount(0)

  await page.keyboard.press('Shift+Meta+KeyA')
  await expect(selection(page)).toHaveCount(0)

  await page.keyboard.press('Meta+KeyA')
  await expect(selection(page)).not.toHaveCount(0)
})

test('팔레트는 자신을 뺀 명령을 단축키와 함께 보이고, 입력한 단어로 거른다. 입력창에서 ⇧⌘← 는 pane 을 옮기지 않고 입력한 글자를 고른다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched

  await test.step('팔레트는 자신을 뺀 명령을 단축키와 함께 보이고, 입력한 단어로 거른다', async () => {
    await openPalette(launched)
    await expect(items(page).first()).toHaveText('New Workspace⌘N')
    await expect(items(page).first()).toHaveClass(/selected/)

    await page.keyboard.type('canv')
    await expect(items(page)).toHaveText(['Toggle Canvas⌥⌘B'])
    await palette(page)
      .locator('.query')
      .dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await page.keyboard.type('xyz')
    await expect(items(page)).toHaveCount(0)
    await expect(page.locator('aside.canvas')).toBeHidden()
    await expect(palette(page)).toContainText('No matching commands')
    await page.keyboard.press('Enter')
    await expect(palette(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(palette(page)).toHaveCount(0)
  })

  await test.step('팔레트 입력창에서 ⇧⌘← 는 pane 을 옮기지 않고 입력한 글자를 고른다', async () => {
    await openPalette(launched)
    await page.keyboard.type('canv')
    await page.keyboard.press('Shift+Meta+ArrowLeft')
    await expect(palette(page)).toBeVisible()
    const query = palette(page).locator('.query')
    await expect(query).toBeFocused()
    expect(
      await query.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])
    ).toEqual([0, 4])
  })
})

test('팔레트에서 Enter 로 New Workspace 를 실행하면 팔레트가 닫히고 새 터미널이 키를 받는다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await openPalette(launched)
  await page.keyboard.type('new')
  await page.keyboard.press('Enter')
  await expect(palette(page)).toHaveCount(0)
  await expect(cellItems(page)).toHaveCount(2)
  await expect(cellGroups(page).nth(1)).toHaveClass(/selected/)
  await activeTerminal(page)
  await typesIntoTerminal(page, 'new')
})

test('팔레트가 아래일 때도 목록은 묶음 제목 아래에 위에서 아래로 놓이고, ↓·↑ 로 고른 Toggle Canvas 는 Canvas 를 열고 닫으며, 실행 뒤 키는 터미널로 간다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  const canvas = page.locator('aside.canvas')
  await expect(canvas).toBeHidden()

  await openPalette(launched)
  await page.keyboard.type('toggle')
  await expect(items(page)).toHaveText([
    'Toggle Favorite⌃⌘T',
    'Toggle Sidebar⌘B',
    'Toggle Canvas⌥⌘B',
    'Toggle View Mode⌘\\'
  ])
  const heads = palette(page).locator('.head')
  await expect(heads).toHaveText(['Workspace', 'View'])
  const ys = await palette(page)
    .locator('.head, .item')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().y))
  expect(ys).toEqual([...ys].sort((a, b) => a - b))
  expect(ys).toHaveLength(6)
  for (const i of [1, 2, 3, 0, 1, 2]) {
    await page.keyboard.press('ArrowDown')
    await expect(items(page).nth(i)).toHaveClass(/selected/)
  }
  await page.keyboard.press('Enter')
  await expect(palette(page)).toHaveCount(0)
  await expect(canvas).toBeVisible()
  await typesIntoTerminal(page, 'shown')

  await openPalette(launched)
  await page.keyboard.type('toggle')
  for (const i of [3, 2]) {
    await page.keyboard.press('ArrowUp')
    await expect(items(page).nth(i)).toHaveClass(/selected/)
  }
  await page.keyboard.press('Enter')
  await expect(canvas).toBeHidden()
  await typesIntoTerminal(page, 'hidden')
})

function paletteLayout(page: Page) {
  return page.evaluate(() => {
    const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect()
    const box = rect('.palette')
    const query = rect('.palette .query')
    const first = rect('.palette .item, .palette .empty')
    const header = rect('.pane.focused .pane-header')
    return {
      top: box.top,
      bottom: innerHeight - box.bottom,
      gap: query.top - first.bottom,
      clearsHeader: box.bottom <= header.top
    }
  })
}

type PaletteLayout = Awaited<ReturnType<typeof paletteLayout>>

// 목록이 줄었을 때 그대로인 가장자리가 팔레트를 붙인 쪽이다.
// 위아래 여백끼리 견주면 팔레트 높이에 따라 결과가 바뀌므로, 두 상태의 가장자리를 견준다.
const fixedEdge = (full: PaletteLayout, shrunk: PaletteLayout) =>
  shrunk.bottom === full.bottom && shrunk.top > full.top
    ? 'bottom'
    : shrunk.top === full.top && shrunk.bottom > full.bottom
      ? 'top'
      : 'none'

async function shrinkList(page: Page) {
  await page.keyboard.type('xyz')
  await expect(palette(page)).toContainText('No matching commands')
}

test('팔레트는 기본으로 창 아래쪽에 pane 헤더를 가리지 않게 뜨고, 입력줄이 맨 아래, 목록과 빈 줄은 그 위에 놓인다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched
  await openPalette(launched)
  await expect(items(page).first()).toHaveClass(/selected/)
  const full = await paletteLayout(page)
  expect(full.bottom).toBeGreaterThanOrEqual(0)
  expect(full.gap).toBeGreaterThanOrEqual(0)
  expect(full.clearsHeader).toBe(true)
  await shrinkList(page)
  const shrunk = await paletteLayout(page)
  expect(fixedEdge(full, shrunk), JSON.stringify({ full, shrunk })).toBe('bottom')
})

test('layout.palette = "top" 이면 런처와 팔레트는 창 위쪽에 뜨고 입력줄이 맨 위에 놓이며, 팔레트가 열린 채로 고쳐도 옮긴다', async ({
  launch,
  dataDir
}) => {
  writeConfig(dataDir, '[layout]\npalette = "top"\n')
  const launched = await launch()
  const { app, page } = launched

  await test.step('layout.palette = "top" 이면 런처도 창 위에 뜬다', async () => {
    await clickMenu(app, 'launcher')
    const launcher = page.locator('.palette.launcher')
    await expect(launcher.locator('.query')).toBeFocused()
    const box = (await launcher.boundingBox())!
    const height = await page.evaluate(() => window.innerHeight)
    expect(box.y).toBeLessThan(height / 2)
    await page.keyboard.press('Escape')
    await expect(launcher).toHaveCount(0)
  })

  await openPalette(launched)
  const above = await paletteLayout(page)
  expect(above.top).toBeGreaterThanOrEqual(0)
  expect(above.gap).toBeLessThan(0)
  await shrinkList(page)
  const aboveShrunk = await paletteLayout(page)
  expect(fixedEdge(above, aboveShrunk), JSON.stringify({ above, aboveShrunk })).toBe('top')

  writeConfig(dataDir, '[layout]\npalette = "bottom"\n')
  await expect.poll(async () => (await paletteLayout(page)).gap).toBeGreaterThanOrEqual(0)
  await expect(palette(page).locator('.query')).toBeFocused()
  const belowShrunk = await paletteLayout(page)
  await palette(page).locator('.query').fill('')
  await expect(items(page).first()).toHaveClass(/selected/)
  const below = await paletteLayout(page)
  expect(below.bottom).toBeGreaterThanOrEqual(0)
  expect(fixedEdge(below, belowShrunk), JSON.stringify({ below, belowShrunk })).toBe('bottom')
})

test('팔레트가 아래든 위든 창이 낮아도 팔레트는 창 안에 남고, 처음에는 목록 맨 위가 보이며, 화살표로 고른 후보가 보이도록 목록이 스크롤되고, 묶음의 첫 후보를 고르면 그 묶음 제목도 보인다', async ({
  launch,
  dataDir
}) => {
  writeConfig(dataDir, '[layout]\npalette = "bottom"\n')
  const launched = await launch()
  const { app, page } = launched
  await resizeBy(app, 0, -400)
  await expect.poll(() => page.evaluate(() => innerHeight)).toBeLessThan(400)

  const inLowWindow = async () => {
    await openPalette(launched)
    const inside = await paletteLayout(page)
    expect(inside.top).toBeGreaterThanOrEqual(0)
    expect(inside.bottom).toBeGreaterThanOrEqual(0)
    const list = (await palette(page).locator('.list').boundingBox())!
    const shown = async (el: ReturnType<typeof items>) => {
      const box = (await el.boundingBox())!
      return box.y >= list.y && box.y + box.height <= list.y + list.height
    }
    const first = items(page).first()
    await expect(first).toHaveClass(/selected/)
    await expect.poll(() => shown(palette(page).locator('.head').first())).toBe(true)
    expect(await shown(first)).toBe(true)
    expect(
      await palette(page)
        .locator('.list')
        .evaluate((el) => el.scrollTop)
    ).toBe(0)
    expect(await shown(items(page).last())).toBe(false)

    await page.keyboard.press('ArrowUp')
    const last = items(page).last()
    await expect(last).toHaveClass(/selected/)
    await expect.poll(() => shown(last)).toBe(true)
    await page.keyboard.press('ArrowDown')
    await expect(first).toHaveClass(/selected/)
    await expect.poll(() => shown(first)).toBe(true)
    await expect.poll(() => shown(palette(page).locator('.head').first())).toBe(true)

    const pick = async (title: RegExp, key: string) => {
      const item = items(page).filter({ hasText: title })
      while (!(await item.evaluate((el) => el.classList.contains('selected'))))
        await page.keyboard.press(key)
      await expect.poll(() => shown(item)).toBe(true)
    }
    const cell = palette(page).locator('.head', { hasText: /^Cell$/ })
    await pick(/^Close Pane/, 'ArrowDown')
    expect(await shown(cell)).toBe(false)
    await pick(/^New Cell/, 'ArrowUp')
    await expect.poll(() => shown(cell)).toBe(true)

    await page.keyboard.press('Escape')
    await expect(palette(page)).toHaveCount(0)
  }
  await test.step('팔레트가 아래일 때', inLowWindow)

  await test.step('팔레트가 위일 때', async () => {
    await openPalette(launched)
    writeConfig(dataDir, '[layout]\npalette = "top"\n')
    await expect.poll(async () => (await paletteLayout(page)).gap).toBeLessThan(0)
    await page.keyboard.press('Escape')
    await expect(palette(page)).toHaveCount(0)
    await inLowWindow()
  })
})

test('항목을 누르거나, 마우스를 올린 항목에서 Enter 를 누르면 그 명령을 실행한다. View 메뉴의 Toggle Canvas 는 팔레트 없이 Canvas 를 열고 닫는다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  const canvas = page.locator('aside.canvas')

  await test.step('항목을 누르거나, 마우스를 올린 항목에서 Enter 를 누르면 그 명령을 실행한다', async () => {
    await openPalette(launched)
    await items(page).filter({ hasText: 'Toggle Canvas' }).click()
    await expect(palette(page)).toHaveCount(0)
    await expect(canvas).toBeVisible()
    await typesIntoTerminal(page, 'clicked')

    await openPalette(launched)
    await items(page).filter({ hasText: 'Toggle Canvas' }).hover()
    await expect(items(page).filter({ hasText: 'Toggle Canvas' })).toHaveClass(/selected/)
    await page.keyboard.press('Enter')
    await expect(canvas).toBeHidden()
  })

  await test.step('View 메뉴의 Toggle Canvas 는 팔레트 없이 Canvas 를 열고 닫는다', async () => {
    await clickMenu(app, 'toggle-canvas')
    await expect(canvas).toBeVisible()
    await clickMenu(app, 'toggle-canvas')
    await expect(canvas).toBeHidden()
    await typesIntoTerminal(page, 'menu-toggle')
  })
})

test('Next·Previous Cell 는 사이드바의 다음·이전 cell 을 선택하고 끝에서는 반대쪽 끝으로 돌며, 키는 그 터미널로 간다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await clickMenu(app, 'new-workspace')
  await expect(cellItems(page)).toHaveCount(2)
  await clickMenu(app, 'new-workspace')
  await expect(cellItems(page)).toHaveCount(3)
  await activeTerminal(page)

  for (const [id, i] of [
    ['next-cell', 0],
    ['previous-cell', 2]
  ] as const) {
    await clickMenu(app, id)
    await expect(cellGroups(page).nth(i)).toHaveClass(/selected/)
    await typesIntoTerminal(page, `at-${i}-${id}`)
  }
})

test('View 메뉴의 Toggle Sidebar 는 사이드바를 접고 다시 펴며, 터미널이 그 폭을 쓴다', async ({
  launch
}) => {
  const { app, page } = await launch()
  const sidebar = page.locator('.sidebar')
  const before = await shellSize(page)

  await clickMenu(app, 'toggle-sidebar')

  await expect(sidebar).toHaveClass(/collapsed/)
  await expect.poll(async () => (await shellSize(page)).cols).toBeGreaterThan(before.cols)
  await typesIntoTerminal(page, 'hidden')

  await clickMenu(app, 'toggle-sidebar')

  await expect(sidebar).not.toHaveClass(/collapsed/)
  await expect.poll(async () => (await shellSize(page)).cols).toBe(before.cols)
  await typesIntoTerminal(page, 'shown')
})

test('팔레트가 열린 동안 선택된 cell 의 셸이 끝나면 팔레트가 닫히고 키는 남은 터미널로 간다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await clickMenu(app, 'new-workspace')
  await expect(cellItems(page)).toHaveCount(2)
  await activeTerminal(page)
  await run(page, 'echo ready-$((1+1))', 'ready-2')
  await page.keyboard.type('sleep 1; exit\n')
  await openPalette(launched)
  await expect(cellItems(page)).toHaveCount(1)
  await expect(palette(page)).toHaveCount(0)
  await typesIntoTerminal(page, 'survivor')
})

test('창이 포커스를 잃었다 돌아와도 팔레트는 입력을 지닌 채 키를 받는다', async ({ launch }) => {
  const launched = await launch()
  const { page } = launched
  await openPalette(launched)
  await page.keyboard.type('can')
  await windowLosesFocus(page)
  await windowRegainsFocus(page)
  await expect(palette(page).locator('.query')).toHaveValue('can')
  await expect(palette(page).locator('.query')).toBeFocused()
  await page.keyboard.type('v')
  await expect(items(page)).toHaveText(['Toggle Canvas⌥⌘B'])
  await page.keyboard.press('Enter')
  await expect(page.locator('aside.canvas')).toBeVisible()
})

test('창이 포커스를 잃은 동안 셸이 끝나 터미널이 포커스를 가져가면, 창이 돌아올 때 팔레트가 닫힌다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await clickMenu(app, 'new-workspace')
  await expect(cellItems(page)).toHaveCount(2)
  await activeTerminal(page)
  await run(page, 'echo ready-$((1+1))', 'ready-2')
  await page.keyboard.type('sleep 2; exit\n')
  await openPalette(launched)
  await windowLosesFocus(page)
  await expect(cellItems(page)).toHaveCount(1)
  await expect(page.locator('.xterm-helper-textarea:focus')).toHaveCount(1)
  await windowRegainsFocus(page)
  await expect(palette(page)).toHaveCount(0)
  await typesIntoTerminal(page, 'returned')
})

test('Esc·바깥 누르기·Tab 은 실행하지 않고 팔레트를 닫아 키가 터미널로 가고, 팔레트 안의 항목이 아닌 곳을 누르면 입력창이 키를 받는다', async ({
  launch
}) => {
  const launched = await launch()
  const { page } = launched

  await test.step('Esc 나 바깥을 누르면 실행하지 않고 닫히며 키는 터미널로 간다', async () => {
    await openPalette(launched)
    await page.keyboard.type('new')
    await page.keyboard.press('Escape')
    await expect(palette(page)).toHaveCount(0)
    await typesIntoTerminal(page, 'escaped')

    await openPalette(launched)
    await page.mouse.click(5, 300)
    await expect(palette(page)).toHaveCount(0)
    await expect(cellItems(page)).toHaveCount(1)
    await typesIntoTerminal(page, 'outside')
  })

  await test.step('팔레트 안의 항목이 아닌 곳을 눌러도 입력창이 키를 받는다', async () => {
    await openPalette(launched)
    await page.keyboard.type('zzz')
    await palette(page).locator('.empty').click()
    await palette(page).click({ position: { x: 2, y: 2 } })
    await expect(palette(page).locator('.query')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(palette(page)).toHaveCount(0)
    await typesIntoTerminal(page, 'inside')
  })

  await test.step('Tab 으로 입력창을 떠나면 팔레트가 닫히고 키는 터미널로 간다', async () => {
    await openPalette(launched)
    await page.keyboard.press('Tab')
    await expect(palette(page)).toHaveCount(0)
    // 글자를 치기 전에 본다. 사이드바의 버튼이 포커스를 받으면 친 공백이 그 버튼을 눌러 터미널로 포커스를 되돌리기 때문이다.
    await expect(page.locator('.terminal-view.active .xterm-helper-textarea')).toBeFocused()
    await typesIntoTerminal(page, 'tabbed')
  })
})

test('팔레트가 열린 동안에는 사이드바·Canvas 헤더 위를 눌러도 창을 끌지 않는다', async ({
  launch
}) => {
  const launched = await launch(DRAG_LOG_ENV)
  const { app, page } = launched
  const region = dragRegion(app)
  await clickMenu(app, 'toggle-canvas')
  await expect.poll(region).toBe('0,0 1000x700')

  await openPalette(launched)
  await expect.poll(region).toBe('0,0 0x0')
  await page.keyboard.press('Escape')
  await expect.poll(region).toBe('0,0 1000x700')
})

test('팔레트가 열린 채 메뉴로 명령을 부르면 팔레트가 닫히고, 팔레트를 다시 부르면 입력이 그대로다', async ({
  launch
}) => {
  const launched = await launch()
  const { app, page } = launched
  await openPalette(launched)
  await page.keyboard.type('can')
  await openPalette(launched)
  await expect(palette(page).locator('.query')).toHaveValue('can')

  await clickMenu(app, 'new-workspace')
  await expect(palette(page)).toHaveCount(0)
  await expect(cellItems(page)).toHaveCount(2)
  await activeTerminal(page)
  await typesIntoTerminal(page, 'menu')
})
