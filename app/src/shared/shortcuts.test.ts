import { describe, expect, it } from 'vitest'
import { commands } from './commands'
import {
  chordCommand,
  chords,
  commandChord,
  commandKeys,
  commandLabel,
  formatKeys,
  isSelectAll,
  keyCode,
  matchesKeys,
  menuCommandKeys,
  shortcuts,
  secondaryCommand,
  terminalInput,
  toAccelerator,
  type KeyEventLike
} from './shortcuts'

function press(code: string, mods: Partial<KeyEventLike> = {}): KeyEventLike {
  return { code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods }
}

describe('shortcuts', () => {
  it('한 키 조합은 한 곳에서만 받는다. 켜지는 보기가 서로 다른 명령끼리만 함께 쓴다', () => {
    // accelerator 문자열이 달라도(Plus 와 Shift+=) 같은 키 조합일 수 있으므로 자판 위치와 modifier 로 견준다.
    const byCombo = new Map<string, (typeof shortcuts)[number][]>()
    for (const s of shortcuts) {
      const combo = [keyCode(s.key), !!s.ctrl, !!s.alt, !!s.shift || s.key === 'Plus', !!s.meta]
      byCombo.set(combo.join(), [...(byCombo.get(combo.join()) ?? []), s])
    }
    for (const [combo, shared] of byCombo) {
      if (shared.length === 1) continue
      const views = shared.map((s) =>
        s.target === 'command' ? commands.find((c) => c.id === s.action)?.view : undefined
      )
      expect(views.includes(undefined), combo).toBe(false)
      expect(new Set(views).size, combo).toBe(views.length)
    }
  })

  it('표의 키는 모두 자판 위치로 맞출 수 있다', () => {
    for (const s of shortcuts) expect(keyCode(s.key), s.key).toBeDefined()
  })
})

describe('commandKeys', () => {
  it('⌥⌘B 는 single 에서 창 Canvas 를, columns 에서 선택된 cell 의 Canvas 를 여닫는다', () => {
    expect(formatKeys(commandKeys('toggle-canvas')!)).toBe('⌥⌘B')
    expect(formatKeys(commandKeys('toggle-cell-canvas')!)).toBe('⌥⌘B')
    expect(secondaryCommand(press('KeyB', { altKey: true, metaKey: true }))).toBeUndefined()
  })

  it('pane 이동은 메뉴·팔레트에 ⌥⌘방향키를 보인다', () => {
    expect(formatKeys(commandKeys('focus-pane-left')!)).toBe('⌥⌘←')
    expect(formatKeys(commandKeys('focus-pane-right')!)).toBe('⌥⌘→')
    expect(formatKeys(commandKeys('focus-pane-up')!)).toBe('⌥⌘↑')
    expect(formatKeys(commandKeys('focus-pane-down')!)).toBe('⌥⌘↓')
  })

  it('다음·이전 pane 은 ⌘] / ⌘[ 이고 메뉴에 건다', () => {
    expect(toAccelerator(commandKeys('next-pane')!)).toBe('Command+]')
    expect(toAccelerator(commandKeys('previous-pane')!)).toBe('Command+[')
    expect(formatKeys(commandKeys('next-pane')!)).toBe('⌘]')
    expect(formatKeys(commandKeys('previous-pane')!)).toBe('⌘[')
    expect(secondaryCommand(press('BracketRight', { metaKey: true }))).toBeUndefined()
    expect(secondaryCommand(press('BracketLeft', { metaKey: true }))).toBeUndefined()
  })

  it('보기 모드 전환은 ⌘\\ 다', () => {
    expect(formatKeys(commandKeys('toggle-view-mode')!)).toBe('⌘\\')
    expect(toAccelerator(commandKeys('toggle-view-mode')!)).toBe('Command+\\')
  })

  it('새 cell 은 ⌘T 다', () => {
    expect(formatKeys(commandKeys('new-cell')!)).toBe('⌘T')
    expect(toAccelerator(commandKeys('new-cell')!)).toBe('Command+T')
  })

  it('cell 폭은 ⇧⌘. 와 ⇧⌘, 로 바꾸고 ⇧⌘; 로 되돌린다', () => {
    expect(toAccelerator(commandKeys('widen-cell')!)).toBe('Shift+Command+.')
    expect(toAccelerator(commandKeys('narrow-cell')!)).toBe('Shift+Command+,')
    expect(toAccelerator(commandKeys('reset-cell-width')!)).toBe('Shift+Command+;')
    expect(formatKeys(commandKeys('widen-cell')!)).toBe('⇧⌘.')
    expect(formatKeys(commandKeys('narrow-cell')!)).toBe('⇧⌘,')
    expect(formatKeys(commandKeys('reset-cell-width')!)).toBe('⇧⌘;')
  })

  it('pane 크기 조정은 ⌃⌘방향키, 균등분할은 ⌃⌘= 다', () => {
    expect(formatKeys(commandKeys('resize-pane-left')!)).toBe('⌃⌘←')
    expect(formatKeys(commandKeys('resize-pane-right')!)).toBe('⌃⌘→')
    expect(formatKeys(commandKeys('resize-pane-up')!)).toBe('⌃⌘↑')
    expect(formatKeys(commandKeys('resize-pane-down')!)).toBe('⌃⌘↓')
    expect(toAccelerator(commandKeys('equalize-panes')!)).toBe('Control+Command+=')
  })

  it('workspace 이름 바꾸기는 ⇧⌘R 이고 메뉴에 건다', () => {
    expect(toAccelerator(commandKeys('rename-workspace')!)).toBe('Shift+Command+R')
    expect(commandLabel('rename-workspace')).toBe('⇧⌘R')
    expect(secondaryCommand(press('KeyR', { shiftKey: true, metaKey: true }))).toBeUndefined()
  })

  it('런처는 ⌘O 이고 메뉴에 건다', () => {
    expect(toAccelerator(commandKeys('launcher')!)).toBe('Command+O')
    expect(commandLabel('launcher')).toBe('⌘O')
  })

  it('pane 전환기는 ⌘P 이고 메뉴에 걸며, ⌘P 에는 그 명령 하나만 건다', () => {
    expect(toAccelerator(commandKeys('go-to-pane')!)).toBe('Command+P')
    expect(commandLabel('go-to-pane')).toBe('⌘P')
    const hit = shortcuts.filter((s) => matchesKeys(press('KeyP', { metaKey: true }), s))
    expect(hit).toEqual([{ target: 'command', action: 'go-to-pane', key: 'P', meta: true }])
  })

  it('스크롤백 지우기는 ⌘K 다', () => {
    expect(toAccelerator(commandKeys('clear-scrollback')!)).toBe('Command+K')
    expect(formatKeys(commandKeys('clear-scrollback')!)).toBe('⌘K')
  })
})

describe('menuCommandKeys', () => {
  const command = (id: string) => commands.find((c) => c.id === id)!

  it('⌥⌘B 는 single 에서 Toggle Canvas 에, columns 에서 Toggle Cell Canvas 에만 걸린다', () => {
    const keysIn = (mode: 'single' | 'columns') =>
      ['toggle-canvas', 'toggle-cell-canvas'].map((id) => {
        const keys = menuCommandKeys(command(id), mode)
        return keys && formatKeys(keys)
      })
    expect(keysIn('single')).toEqual(['⌥⌘B', undefined])
    expect(keysIn('columns')).toEqual([undefined, '⌥⌘B'])
  })

  it('보기마다 메뉴의 한 키는 한 항목에만 걸린다', () => {
    for (const mode of ['single', 'columns'] as const) {
      const combos = commands.flatMap((c) => {
        const keys = menuCommandKeys(c, mode)
        return keys ? [formatKeys(keys)] : []
      })
      expect(new Set(combos).size, mode).toBe(combos.length)
    }
  })
})

describe('chords', () => {
  it('launch 명령은 메뉴에 걸 키가 없고, 팔레트에는 ⌘J 뒤에 그 자리를 여는 키를 보인다', () => {
    expect(commandKeys('launch-cell')).toBeUndefined()
    expect(commandLabel('launch-cell')).toBe('⌘J ⌘T')
    expect(commandLabel('launch-workspace')).toBe('⌘J ⌘N')
    expect(commandLabel('launch-split-right')).toBe('⌘J ⌘D')
    expect(commandLabel('launch-split-down')).toBe('⌘J ⇧⌘D')
    expect(commandLabel('new-cell')).toBe('⌘T')
  })

  it('두 번째 키는 그 자리를 여는 명령의 키다', () => {
    for (const [id, second] of Object.entries(chords))
      expect(commandChord(id as keyof typeof chords)![1]).toBe(commandKeys(second))
  })

  it('⌘ 를 쥐지 않은 두 번째 키는 chord 가 아니다', () => {
    expect(chordCommand(press('KeyT', { metaKey: true }))).toBe('launch-cell')
    expect(chordCommand(press('KeyD', { shiftKey: true, metaKey: true }))).toBe('launch-split-down')
    expect(chordCommand(press('KeyT'))).toBeUndefined()
    expect(chordCommand(press('KeyD', { shiftKey: true }))).toBeUndefined()
  })

  it('앞 키 ⌘J 는 창이 받는 키라 명령의 두 번째 키로 돌지 않는다', () => {
    expect(secondaryCommand(press('KeyJ', { metaKey: true }))).toBeUndefined()
    expect(chordCommand(press('KeyJ', { metaKey: true }))).toBeUndefined()
  })
})

describe('toAccelerator', () => {
  it('modifier 를 Control·Alt·Shift·Command 순서로 잇는다', () => {
    expect(toAccelerator({ key: 'N', meta: true })).toBe('Command+N')
    expect(toAccelerator({ key: 'D', shift: true, meta: true })).toBe('Shift+Command+D')
    expect(toAccelerator({ key: 'K', ctrl: true, alt: true, shift: true, meta: true })).toBe(
      'Control+Alt+Shift+Command+K'
    )
  })
})

describe('formatKeys', () => {
  it('modifier 를 ⌃⌥⇧⌘ 순서의 기호로 적는다', () => {
    expect(formatKeys({ key: 'P', shift: true, meta: true })).toBe('⇧⌘P')
    expect(formatKeys({ key: 'K', ctrl: true, alt: true, shift: true, meta: true })).toBe('⌃⌥⇧⌘K')
  })

  it('방향키·Enter·Plus 는 메뉴처럼 기호로 적는다', () => {
    expect(formatKeys({ key: 'Left', alt: true, meta: true })).toBe('⌥⌘←')
    expect(formatKeys({ key: 'Right', meta: true })).toBe('⌘→')
    expect(formatKeys({ key: 'Up', meta: true })).toBe('⌘↑')
    expect(formatKeys({ key: 'Down', meta: true })).toBe('⌘↓')
    expect(formatKeys({ key: 'Enter', ctrl: true, meta: true })).toBe('⌃⌘↩')
    expect(formatKeys({ key: 'Plus', meta: true })).toBe('⌘+')
  })
})

describe('isSelectAll', () => {
  const meta = (code: string, key: string, mods: Partial<KeyEventLike> = {}) => ({
    ...press(code, { metaKey: true, ...mods }),
    key
  })

  it('⌘A 는 모두 고르기다', () => {
    expect(isSelectAll(meta('KeyA', 'a'))).toBe(true)
    expect(isSelectAll(meta('KeyA', 'A'))).toBe(true)
  })

  it('⌘ 말고 다른 modifier 가 붙거나 ⌘ 가 없으면 아니다', () => {
    expect(isSelectAll(meta('KeyA', 'A', { shiftKey: true }))).toBe(false)
    expect(isSelectAll(meta('KeyA', 'a', { ctrlKey: true }))).toBe(false)
    expect(isSelectAll(meta('KeyA', 'å', { altKey: true }))).toBe(false)
    expect(isSelectAll({ ...press('KeyA'), key: 'a' })).toBe(false)
  })

  it('라틴 글자는 자판 위치가 아니라 글자로 맞춘다', () => {
    // AZERTY 는 A 가 KeyQ 자리에, Turkish-F 는 KeyA 자리에 U 가 있다.
    expect(isSelectAll(meta('KeyQ', 'a'))).toBe(true)
    expect(isSelectAll(meta('KeyA', 'u'))).toBe(false)
  })

  it('글자가 라틴 글자가 아니면 자판 위치로 맞춘다', () => {
    expect(isSelectAll(meta('KeyA', 'ф'))).toBe(true)
    expect(isSelectAll(meta('KeyQ', 'й'))).toBe(false)
  })
})

describe('matchesKeys', () => {
  it('글자·숫자·방향키·Enter 를 자판 위치로 맞춘다', () => {
    expect(matchesKeys(press('KeyB', { metaKey: true }), { key: 'B', meta: true })).toBe(true)
    expect(matchesKeys(press('Digit1', { metaKey: true }), { key: '1', meta: true })).toBe(true)
    expect(matchesKeys(press('ArrowLeft', { metaKey: true }), { key: 'Left', meta: true })).toBe(
      true
    )
    expect(matchesKeys(press('Enter', { metaKey: true }), { key: 'Enter', meta: true })).toBe(true)
  })

  it('modifier 가 하나라도 다르면 맞지 않는다', () => {
    const keys = { key: 'D', meta: true } as const
    expect(matchesKeys(press('KeyD', { metaKey: true, shiftKey: true }), keys)).toBe(false)
    expect(matchesKeys(press('KeyD'), keys)).toBe(false)
    expect(matchesKeys(press('KeyD', { metaKey: true, altKey: true }), keys)).toBe(false)
    expect(matchesKeys(press('KeyD', { metaKey: true, ctrlKey: true }), keys)).toBe(false)
  })

  it('Plus 는 ⇧ 를 누른 = 이고, = 은 ⇧ 를 누르지 않은 = 이다', () => {
    const plus = { key: 'Plus', meta: true } as const
    const equal = { key: '=', meta: true } as const
    expect(matchesKeys(press('Equal', { metaKey: true, shiftKey: true }), plus)).toBe(true)
    expect(matchesKeys(press('Equal', { metaKey: true }), plus)).toBe(false)
    expect(matchesKeys(press('Equal', { metaKey: true }), equal)).toBe(true)
    expect(matchesKeys(press('Equal', { metaKey: true, shiftKey: true }), equal)).toBe(false)
  })
})

describe('secondaryCommand', () => {
  it('⇧⌘방향키는 pane 이동이다', () => {
    expect(secondaryCommand(press('ArrowLeft', { shiftKey: true, metaKey: true }))).toBe(
      'focus-pane-left'
    )
    expect(secondaryCommand(press('ArrowRight', { shiftKey: true, metaKey: true }))).toBe(
      'focus-pane-right'
    )
    expect(secondaryCommand(press('ArrowUp', { shiftKey: true, metaKey: true }))).toBe(
      'focus-pane-up'
    )
    expect(secondaryCommand(press('ArrowDown', { shiftKey: true, metaKey: true }))).toBe(
      'focus-pane-down'
    )
  })

  it('⌘= 과 ⇧ 를 쥔 채 누른 ⇧⌘- / ⇧⌘0 은 글꼴 크기 명령이다', () => {
    expect(secondaryCommand(press('Equal', { metaKey: true }))).toBe('increase-font-size')
    expect(secondaryCommand(press('Minus', { shiftKey: true, metaKey: true }))).toBe(
      'decrease-font-size'
    )
    expect(secondaryCommand(press('Digit0', { shiftKey: true, metaKey: true }))).toBe(
      'reset-font-size'
    )
  })

  it('메뉴에 건 키는 돌려주지 않는다', () => {
    expect(secondaryCommand(press('ArrowLeft', { altKey: true, metaKey: true }))).toBeUndefined()
    expect(
      secondaryCommand(press('BracketRight', { shiftKey: true, metaKey: true }))
    ).toBeUndefined()
    expect(secondaryCommand(press('ArrowLeft', { metaKey: true }))).toBeUndefined()
    expect(secondaryCommand(press('Equal', { shiftKey: true, metaKey: true }))).toBeUndefined()
    expect(secondaryCommand(press('Minus', { metaKey: true }))).toBeUndefined()
    expect(secondaryCommand(press('Digit0', { metaKey: true }))).toBeUndefined()
  })
})

describe('terminalInput', () => {
  it('⌘← / ⌘→ 는 ⌃A / ⌃E 로 보낸다', () => {
    expect(terminalInput(press('ArrowLeft', { metaKey: true }))).toBe('\x01')
    expect(terminalInput(press('ArrowRight', { metaKey: true }))).toBe('\x05')
    expect(terminalInput(press('ArrowLeft', { metaKey: true, altKey: true }))).toBeUndefined()
    expect(terminalInput(press('ArrowLeft', { metaKey: true, shiftKey: true }))).toBeUndefined()
  })

  it('⌘⌫ 은 ⌃U 로 보낸다', () => {
    expect(terminalInput(press('Backspace', { metaKey: true }))).toBe('\x15')
    expect(terminalInput(press('Backspace'))).toBeUndefined()
  })

  it('표에 없는 키는 xterm 에 맡긴다', () => {
    expect(terminalInput(press('Enter', { shiftKey: true }))).toBeUndefined()
    expect(terminalInput(press('Backspace'))).toBeUndefined()
  })
})
