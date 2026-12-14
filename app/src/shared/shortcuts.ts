/**
 * 앱이 받는 키 조합은 명령·메뉴 role·터미널 입력 가운데 어디에 쓰든 이 표에 한 번씩 적는다 — 두 곳에 걸린 키는 한쪽에서만
 * 불린다. 켜지는 보기(`Command.view`)가 서로 다른 명령끼리만 한 키를 함께 쓴다.
 */
import { enabledIn, type Command, type CommandId } from './commands'
import type { ScreenState } from './screen'

export type MenuRole =
  | 'about'
  | 'services'
  | 'hide'
  | 'hideOthers'
  | 'unhide'
  | 'quit'
  | 'undo'
  | 'redo'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'pasteAndMatchStyle'
  | 'delete'
  | 'selectAll'
  | 'startSpeaking'
  | 'stopSpeaking'
  | 'toggleDevTools'
  | 'minimize'
  | 'zoom'
  | 'front'

export type MenuAction = MenuRole | 'toggle-full-screen'

export type Keys = { key: string; ctrl?: true; alt?: true; shift?: true; meta?: true }

export type Shortcut = Keys &
  (
    | { target: 'command'; action: CommandId }
    | { target: 'menu'; action: MenuAction }
    | { target: 'terminal'; input: string }
    | { target: 'chord' }
  )

export const shortcuts: readonly Shortcut[] = [
  { target: 'command', action: 'new-workspace', key: 'N', meta: true },
  { target: 'command', action: 'new-cell', key: 'T', meta: true },
  { target: 'command', action: 'launcher', key: 'O', meta: true },
  { target: 'command', action: 'split-right', key: 'D', meta: true },
  { target: 'command', action: 'split-down', key: 'D', shift: true, meta: true },
  { target: 'command', action: 'close-pane', key: 'W', meta: true },
  { target: 'command', action: 'background-pane', key: 'H', shift: true, meta: true },
  { target: 'command', action: 'close-workspace', key: 'W', shift: true, meta: true },
  { target: 'command', action: 'rename-workspace', key: 'R', shift: true, meta: true },
  { target: 'command', action: 'toggle-keep-workspace', key: 'P', alt: true, meta: true },
  // Finder 가 고른 항목을 사이드바에 넣는 키(Add to Sidebar)와 같다.
  { target: 'command', action: 'toggle-favorite-cell', key: 'T', ctrl: true, meta: true },
  { target: 'command', action: 'command-palette', key: 'P', shift: true, meta: true },
  { target: 'command', action: 'go-to-pane', key: 'P', meta: true },
  { target: 'command', action: 'next-cell', key: ']', shift: true, meta: true },
  { target: 'command', action: 'previous-cell', key: '[', shift: true, meta: true },
  { target: 'command', action: 'next-pane', key: ']', meta: true },
  { target: 'command', action: 'previous-pane', key: '[', meta: true },
  { target: 'command', action: 'toggle-sidebar', key: 'B', meta: true },
  { target: 'command', action: 'toggle-canvas', key: 'B', alt: true, meta: true },
  // 창 Canvas 는 single 에서만, cell Canvas 는 columns 에서만 켜지므로 한 키를 둘에 건다. 메뉴는 켜진 쪽에만 키를 건다.
  { target: 'command', action: 'toggle-cell-canvas', key: 'B', alt: true, meta: true },
  { target: 'command', action: 'toggle-view-mode', key: '\\', meta: true },
  { target: 'command', action: 'focus-pane-left', key: 'Left', alt: true, meta: true },
  { target: 'command', action: 'focus-pane-right', key: 'Right', alt: true, meta: true },
  { target: 'command', action: 'focus-pane-up', key: 'Up', alt: true, meta: true },
  { target: 'command', action: 'focus-pane-down', key: 'Down', alt: true, meta: true },
  // cell 이동(⇧⌘[ / ⇧⌘])과 modifier 를 맞춰 ⇧⌘방향키로도 받는다.
  // ⌥⌘ 줄 뒤에 두어 메뉴와 명령 팔레트에는 ⌥⌘방향키가 보이게 한다.
  { target: 'command', action: 'focus-pane-left', key: 'Left', shift: true, meta: true },
  { target: 'command', action: 'focus-pane-right', key: 'Right', shift: true, meta: true },
  { target: 'command', action: 'focus-pane-up', key: 'Up', shift: true, meta: true },
  { target: 'command', action: 'focus-pane-down', key: 'Down', shift: true, meta: true },
  { target: 'command', action: 'resize-pane-left', key: 'Left', ctrl: true, meta: true },
  { target: 'command', action: 'resize-pane-right', key: 'Right', ctrl: true, meta: true },
  { target: 'command', action: 'resize-pane-up', key: 'Up', ctrl: true, meta: true },
  { target: 'command', action: 'resize-pane-down', key: 'Down', ctrl: true, meta: true },
  { target: 'command', action: 'equalize-panes', key: '=', ctrl: true, meta: true },
  { target: 'command', action: 'increase-font-size', key: 'Plus', meta: true },
  { target: 'command', action: 'decrease-font-size', key: '-', meta: true },
  { target: 'command', action: 'reset-font-size', key: '0', meta: true },
  // ⌘+ 는 ⇧⌘= 로 치므로, 그 ⇧ 를 쥔 채 이어 누른 ⇧⌘- / ⇧⌘0 과 ⇧ 없이 누른 ⌘= 도 받는다.
  // 메뉴는 위 줄의 키만 받고, 이 줄의 키는 창이 keydown 으로 받는다(`secondaryCommand`).
  { target: 'command', action: 'increase-font-size', key: '=', meta: true },
  { target: 'command', action: 'decrease-font-size', key: '-', shift: true, meta: true },
  { target: 'command', action: 'reset-font-size', key: '0', shift: true, meta: true },
  { target: 'command', action: 'widen-cell', key: '.', shift: true, meta: true },
  { target: 'command', action: 'narrow-cell', key: ',', shift: true, meta: true },
  { target: 'command', action: 'reset-cell-width', key: ';', shift: true, meta: true },
  { target: 'command', action: 'clear-scrollback', key: 'K', meta: true },
  // `chords` 의 앞 키. 메뉴 항목에는 키를 하나만 걸 수 있어 창이 keydown 으로 받는다.
  { target: 'chord', key: 'J', meta: true },

  // Electron 이 role 에 거는 기본 키와 같다.
  { target: 'menu', action: 'hide', key: 'H', meta: true },
  { target: 'menu', action: 'hideOthers', key: 'H', alt: true, meta: true },
  { target: 'menu', action: 'quit', key: 'Q', meta: true },
  { target: 'menu', action: 'undo', key: 'Z', meta: true },
  { target: 'menu', action: 'redo', key: 'Z', shift: true, meta: true },
  { target: 'menu', action: 'cut', key: 'X', meta: true },
  { target: 'menu', action: 'copy', key: 'C', meta: true },
  { target: 'menu', action: 'paste', key: 'V', meta: true },
  { target: 'menu', action: 'pasteAndMatchStyle', key: 'V', alt: true, shift: true, meta: true },
  { target: 'menu', action: 'selectAll', key: 'A', meta: true },
  { target: 'menu', action: 'toggleDevTools', key: 'I', alt: true, meta: true },
  { target: 'menu', action: 'toggle-full-screen', key: 'F', ctrl: true, meta: true },
  { target: 'menu', action: 'minimize', key: 'M', meta: true },

  // xterm 은 ⌘⌫ 의 ⌘ 을 무시해 한 글자만 지운다. iTerm2·Terminal.app 처럼 ⌃U 를 보낸다.
  { target: 'terminal', input: '\x15', key: 'Backspace', meta: true },
  // xterm 은 ⌘← / ⌘→ 에 아무것도 보내지 않는다. 줄 처음·끝으로 가는 ⌃A / ⌃E 를 보낸다.
  { target: 'terminal', input: '\x01', key: 'Left', meta: true },
  { target: 'terminal', input: '\x05', key: 'Right', meta: true }
]

export function commandKeys(id: CommandId): Keys | undefined {
  return shortcuts.find((s) => s.target === 'command' && s.action === id)
}

/**
 * 보기(`mode`)의 메뉴 항목에 걸 키. 그 보기에서 꺼진 명령에는 걸지 않는다. 켜지는 보기가 다른 명령끼리 한 키를 함께 쓰는데,
 * 꺼진 항목이 키를 쥐면 그 키가 켜진 항목으로 가지 않기 때문이다.
 */
export function menuCommandKeys(c: Command, mode: ScreenState['viewMode']): Keys | undefined {
  return enabledIn(c, mode) ? commandKeys(c.id) : undefined
}

/** chord 명령마다, 두 번째 키를 빌려 올 명령이다. 그 자리를 여는 명령의 키를 그대로 쓰므로, 그 명령의 키를 바꾸면 chord 도 따라간다. */
export const chords: Readonly<Partial<Record<CommandId, CommandId>>> = {
  'launch-cell': 'new-cell',
  'launch-workspace': 'new-workspace',
  'launch-split-right': 'split-right',
  'launch-split-down': 'split-down'
}

export const chordPrefix: Keys = shortcuts.find((s) => s.target === 'chord')!

export function commandChord(id: CommandId): readonly [Keys, Keys] | undefined {
  const second = chords[id]
  const keys = second && commandKeys(second)
  return keys && [chordPrefix, keys]
}

export function commandLabel(id: CommandId): string | undefined {
  const keys = commandKeys(id)
  if (keys) return formatKeys(keys)
  return commandChord(id)?.map(formatKeys).join(' ')
}

export function chordCommand(e: KeyEventLike): CommandId | undefined {
  return (Object.keys(chords) as CommandId[]).find((id) => {
    const keys = commandChord(id)
    return keys && matchesKeys(e, keys[1])
  })
}

export function menuKeys(action: MenuAction): Keys | undefined {
  return shortcuts.find((s) => s.target === 'menu' && s.action === action)
}

export function toAccelerator(k: Keys): string {
  const mods = [k.ctrl && 'Control', k.alt && 'Alt', k.shift && 'Shift', k.meta && 'Command']
  return [...mods.filter(Boolean), k.key].join('+')
}

const LABELS: Record<string, string> = {
  Left: '←',
  Right: '→',
  Up: '↑',
  Down: '↓',
  Enter: '↩',
  Backspace: '⌫',
  Plus: '+'
}

export function formatKeys(k: Keys): string {
  const mods = `${k.ctrl ? '⌃' : ''}${k.alt ? '⌥' : ''}${k.shift ? '⇧' : ''}${k.meta ? '⌘' : ''}`
  return mods + (LABELS[k.key] ?? k.key)
}

const CODES: Record<string, string> = {
  Enter: 'Enter',
  Backspace: 'Backspace',
  Plus: 'Equal',
  '=': 'Equal',
  '-': 'Minus',
  ']': 'BracketRight',
  '[': 'BracketLeft',
  '\\': 'Backslash',
  '.': 'Period',
  ',': 'Comma',
  ';': 'Semicolon',
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
  Up: 'ArrowUp',
  Down: 'ArrowDown'
}

// ⌥ 를 누르면 KeyboardEvent.key 가 다른 글자로 바뀌므로(⌥⌘B 는 `∫`) 자판 위치인 code 로 맞춘다.
export function keyCode(key: string): string | undefined {
  if (/^[A-Z]$/.test(key)) return `Key${key}`
  if (/^[0-9]$/.test(key)) return `Digit${key}`
  return CODES[key]
}

/** KeyboardEvent 대신 쓴다 — shared 는 DOM 타입이 없는 main 쪽 tsconfig 로도 빌드된다. */
export type KeyEventLike = {
  code: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

export function matchesKeys(e: KeyEventLike, k: Keys): boolean {
  return (
    e.code === keyCode(k.key) &&
    e.ctrlKey === !!k.ctrl &&
    e.altKey === !!k.alt &&
    // `+` 는 `=` 자리에 ⇧ 를 눌러 친다. accelerator 에는 Plus 로 걸고, keydown 에는 ⇧ 가 눌린 `=` 로 맞춘다.
    e.shiftKey === (!!k.shift || k.key === 'Plus') &&
    e.metaKey === !!k.meta
  )
}

const selectAllKeys = menuKeys('selectAll')!

// 메뉴는 자판 위치가 아니라 글자로 맞추므로(AZERTY 의 A 는 KeyQ 자리) 글자로 맞춘다. 라틴 글자가 없는 자판에서
// ⌘ 를 쥐었을 때 `e.key` 가 무엇으로 오는지는 확인하지 않아, 글자가 라틴 글자가 아닐 때만 자판 위치(`KeyA`)로 맞춘다.
export function isSelectAll(
  e: KeyEventLike & { key: string },
  keys: Keys = selectAllKeys
): boolean {
  if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false
  if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase() === keys.key
  return matchesKeys(e, keys)
}

// 메뉴 항목 하나에는 accelerator 를 하나만 걸 수 있으므로, 메뉴에 걸지 못한 키는 창이 keydown 으로 받는다.
export function secondaryCommand(e: KeyEventLike): CommandId | undefined {
  for (const s of shortcuts)
    if (s.target === 'command' && matchesKeys(e, s) && s !== commandKeys(s.action)) return s.action
  return undefined
}

export function terminalInput(e: KeyEventLike): string | undefined {
  for (const s of shortcuts) if (s.target === 'terminal' && matchesKeys(e, s)) return s.input
  return undefined
}
