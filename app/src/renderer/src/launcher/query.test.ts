import { describe, expect, it } from 'vitest'
import {
  expandPath,
  filterRecent,
  joinDir,
  matchDirs,
  pathQuery,
  pickCommand,
  commandChoices,
  commandList,
  addable,
  divideAt
} from './query'
import fc from 'fast-check'
import { SHELL } from '../../../shared/launcher'

const HOME = '/Users/me'

describe('expandPath', () => {
  it('~ 와 ~/ 를 홈으로 풀고 끝의 / 를 뗀다', () => {
    expect(expandPath('~', HOME)).toBe(HOME)
    expect(expandPath('~/', HOME)).toBe(HOME)
    expect(expandPath('~/work/', HOME)).toBe(`${HOME}/work`)
    expect(expandPath('/tmp//', HOME)).toBe('/tmp')
    expect(expandPath('/', HOME)).toBe('/')
  })

  it('~user 와 홈을 모를 때의 ~ 는 풀지 않는다', () => {
    expect(expandPath('~other/x', HOME)).toBe('~other/x')
    expect(expandPath('~/x', undefined)).toBe('~/x')
  })
})

describe('pathQuery', () => {
  it('마지막 / 까지를 부모로, 그 뒤를 조각으로 읽는다', () => {
    expect(pathQuery('~/wor', HOME)).toEqual({ prefix: '~/', fragment: 'wor', parent: HOME })
    expect(pathQuery('/', HOME)).toEqual({ prefix: '/', fragment: '', parent: '/' })
    expect(pathQuery('~/a/b/', HOME)).toEqual({
      prefix: '~/a/b/',
      fragment: '',
      parent: `${HOME}/a/b`
    })
  })

  it('~·/ 로 시작하지 않거나 / 가 없으면 경로 모드가 아니다', () => {
    expect(pathQuery('ai-maru', HOME)).toBeNull()
    expect(pathQuery('a/b', HOME)).toBeNull()
    expect(pathQuery('~', HOME)).toBeNull()
  })
})

describe('filterRecent', () => {
  const recent = [`${HOME}/work/ai-maru`, '/opt/Tools', `${HOME}/notes`]
  const paths = (query: string) => filterRecent(recent, query, HOME).map((r) => r.path)

  it('빈 입력이면 전부를 순서대로, 홈 아래는 ~ 로 줄인 이름으로 준다', () => {
    expect(filterRecent(recent, '  ', HOME)).toEqual([
      { path: `${HOME}/work/ai-maru`, label: '~/work/ai-maru' },
      { path: '/opt/Tools', label: '/opt/Tools' },
      { path: `${HOME}/notes`, label: '~/notes' }
    ])
  })

  it('단어마다 ~ 로 줄인 경로에 들어 있는 것만 대소문자 없이 남긴다', () => {
    expect(paths('MARU')).toEqual([`${HOME}/work/ai-maru`])
    expect(paths('work ai')).toEqual([`${HOME}/work/ai-maru`])
    expect(paths('tools')).toEqual(['/opt/Tools'])
    // 홈 경로 자체(`Users`)는 보이는 경로에 없으므로 걸리지 않는다.
    expect(paths('users')).toEqual([])
    expect(paths('work notes')).toEqual([])
  })

  it('NFD 로 저장된 한글 경로도 NFC 로 친 단어로 거른다', () => {
    const nfd = `${HOME}/${'프로젝트'.normalize('NFD')}`
    expect(filterRecent([nfd], '프로젝트', HOME).map((r) => r.path)).toEqual([nfd])
  })
})

describe('matchDirs', () => {
  const names = ['.config', 'Work', 'work', 'workspace', 'notes']

  it('조각으로 시작하는 이름을 대소문자 없이 남기고, 같은 이름을 앞에 둔다', () => {
    expect(matchDirs(names, 'wor')).toEqual(['Work', 'work', 'workspace'])
    expect(matchDirs(['workspace', 'work'], 'work')).toEqual(['work', 'workspace'])
  })

  it('NFD 로 저장된 한글 이름도 입력기로 친 NFC 조각과 맞고, 이름은 저장된 그대로 준다', () => {
    const nfd = '프로젝트'.normalize('NFD')
    expect(matchDirs([nfd, '문서'], '프로')).toEqual([nfd])
    expect(matchDirs([nfd], '프로젝트')).toEqual([nfd])
  })

  it('숨은 디렉토리는 조각이 . 으로 시작할 때만 남긴다', () => {
    expect(matchDirs(names, '')).toEqual(['Work', 'work', 'workspace', 'notes'])
    expect(matchDirs(names, '.')).toEqual(['.config'])
  })
})

describe('joinDir', () => {
  it('루트 아래에 / 를 겹치지 않는다', () => {
    expect(joinDir('/', 'tmp')).toBe('/tmp')
    expect(joinDir(HOME, 'work')).toBe(`${HOME}/work`)
  })
})

describe('pickCommand', () => {
  const commands = ['claude', 'codex', 'aider']

  it('기억한 명령이 목록에 있으면 그것을, 없으면 첫 명령을 고른다', () => {
    expect(pickCommand(commands, 'codex')).toBe('codex')
    expect(pickCommand(commands, 'gone')).toBe('claude')
    expect(pickCommand(commands, null)).toBe('claude')
  })

  it('기억한 것이 셸이면 셸을 붙인 목록에서는 셸을, 뺀 목록에서는 첫 명령을 고른다', () => {
    expect(pickCommand(commandList(commands, true), SHELL)).toBe(SHELL)
    expect(pickCommand(commandList(commands, false), SHELL)).toBe('claude')
  })
})

describe('commandList', () => {
  it('셸은 shell 일 때만 끝에 붙는다', () => {
    expect(commandList(['claude', 'codex'], true)).toEqual(['claude', 'codex', SHELL])
    expect(commandList(['claude', 'codex'], false)).toEqual(['claude', 'codex'])
  })
})

describe('commandChoices', () => {
  it('셸 행은 shell 로 보이고, 입력한 낱말로 거른다', () => {
    const list = commandList(['claude', 'codex'], true)
    expect(commandChoices(list, '').map((r) => r.label)).toEqual(['claude', 'codex', 'shell'])
    expect(commandChoices(list, 'sh')).toEqual([{ command: SHELL, label: 'shell', own: false }])
  })

  it('workspace 의 명령은 own 으로 표시한다', () => {
    const own = [',deploy']
    const list = commandList(['claude'], false, own)
    expect(commandChoices(list, '', own)).toEqual([
      { command: ',deploy', label: ',deploy', own: true },
      { command: 'claude', label: 'claude', own: false }
    ])
    expect(commandChoices(list, 'dep', own).map((r) => r.command)).toEqual([',deploy'])
  })

  it('adding 이면 더할 수 있는 친 명령을 끝에 add 행으로 붙인다', () => {
    const own = [',deploy']
    const list = commandList(['claude'], false, own)
    expect(commandChoices(list, ' ,standup ', own, true)).toEqual([
      { command: ',standup', label: ',standup', own: true, add: true }
    ])
    expect(commandChoices(list, ',standup', own)).toEqual([])
    expect(commandChoices(list, 'claude', own, true)).toEqual([
      { command: 'claude', label: 'claude', own: false }
    ])
  })
})

describe('divideAt', () => {
  const row = (own: boolean, add?: true) => ({ command: 'c', label: 'c', own, ...(add && { add }) })

  it('workspace 의 명령 뒤에 공통 명령이 이어지는 자리다', () => {
    expect(divideAt([row(true), row(true), row(false), row(false)])).toBe(2)
  })

  it.each([
    ['공통 명령만', [row(false), row(false)]],
    ['workspace 명령만', [row(true), row(true, true)]],
    ['행이 없음', []]
  ])('%s 이면 -1 이다', (_, rows) => {
    expect(divideAt(rows)).toBe(-1)
  })
})

describe('commandList 의 workspace 명령', () => {
  it('workspace 명령을 더한 순서로 앞에 두고, launcher.commands 와 겹치는 것은 workspace 쪽에만 둔다', () => {
    expect(commandList(['claude', 'codex'], true, ['make', 'codex'])).toEqual([
      'make',
      'codex',
      'claude',
      SHELL
    ])
  })

  it('결과에 겹치는 명령이 없고 workspace 명령의 순서를 지킨다', () => {
    const cmd = fc.string({ minLength: 1, maxLength: 4 })
    fc.assert(
      fc.property(
        fc.array(cmd, { maxLength: 6 }),
        fc.uniqueArray(cmd, { maxLength: 6 }),
        fc.boolean(),
        (commands, own, shell) => {
          const list = commandList(
            commands.filter((c) => c !== SHELL),
            shell,
            own
          )
          expect(list.slice(0, own.length)).toEqual(own)
          for (const c of own) expect(list.filter((x) => x === c)).toHaveLength(1)
        }
      )
    )
  })

  it('기억한 명령이 목록에 없으면 workspace 명령이 앞에 있어도 첫 공통 명령을 고른다', () => {
    const common = ['claude', 'codex']
    expect(pickCommand(commandList(common, false, [',deploy']), ',other', common)).toBe('claude')
    expect(pickCommand(commandList(common, false, [',deploy']), ',deploy', common)).toBe(',deploy')
    expect(pickCommand(commandList(common, false, ['claude', ',deploy']), null, common)).toBe(
      'claude'
    )
  })

  it('공통 명령이 없으면 첫 줄을 고른다', () => {
    expect(pickCommand(commandList([], true, [',deploy']), 'gone', [])).toBe(',deploy')
  })
})

describe('addable', () => {
  const list = commandList(['claude', 'codex'], true, [',deploy'])

  it('친 글의 앞뒤 공백을 뺀 명령을 돌려준다', () => {
    expect(addable('  ,standup ', list)).toBe(',standup')
    expect(addable('claude --model opus', list)).toBe('claude --model opus')
  })

  it.each(['', '   ', 'claude', ' ,deploy', 'shell'])('%j 이면 null 이다', (q) => {
    expect(addable(q, list)).toBeNull()
  })

  it('목록에 셸 행이 없어도 shell 은 더하지 않는다', () => {
    expect(addable('shell', commandList(['claude'], false))).toBeNull()
  })
})
