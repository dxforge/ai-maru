import { SHELL } from '../../../shared/launcher'
import { foldCase, matchesWords } from '../../../shared/commands'
import { tildePath } from '../workspace/cwd'

export function expandPath(input: string, home: string | undefined): string {
  const h = home?.replace(/\/+$/, '')
  const expanded = h && (input === '~' || input.startsWith('~/')) ? h + input.slice(1) : input
  return expanded.replace(/(?<=.)\/+$/, '')
}

export type PathQuery = { prefix: string; fragment: string; parent: string }

export function isPathInput(input: string): boolean {
  return input.startsWith('~') || input.startsWith('/')
}

export function pathQuery(input: string, home: string | undefined): PathQuery | null {
  const slash = input.lastIndexOf('/')
  if (!isPathInput(input) || slash < 0) return null
  const prefix = input.slice(0, slash + 1)
  return { prefix, fragment: input.slice(slash + 1), parent: expandPath(prefix, home) }
}

export type Row = { path: string; label: string }

export function filterRecent(
  recent: readonly string[],
  query: string,
  home: string | undefined
): Row[] {
  return recent
    .map((path) => ({ path, label: tildePath(path, home) }))
    .filter((r) => matchesWords(r.label, query))
}

/**
 * `fragment` 로 시작하는 이름을 남긴다(대소문자와 유니코드 정규화 무시). `.` 으로 시작하는 이름은 `fragment` 도 `.` 으로 시작할 때만 남긴다.
 * `fragment` 와 같은 이름은 맨 앞에 둔다. `~/proj` 를 치고 Enter 를 누르면 `~/projects` 가 아니라 `~/proj` 가 열려야
 * 하기 때문이다.
 */
export function matchDirs(names: readonly string[], fragment: string): string[] {
  const f = foldCase(fragment)
  const hidden = f.startsWith('.')
  const found = names.filter((n) => {
    const l = foldCase(n)
    return l.startsWith(f) && (hidden || !l.startsWith('.'))
  })
  const exact = found.filter((n) => foldCase(n) === f)
  return [...exact, ...found.filter((n) => foldCase(n) !== f)]
}

export function joinDir(parent: string, name: string): string {
  return parent.endsWith('/') ? parent + name : `${parent}/${name}`
}

export function commandList(
  commands: readonly string[],
  shell: boolean,
  own: readonly string[] = []
): readonly string[] {
  const common = commands.filter((c) => !own.includes(c))
  return shell ? [...own, ...common, SHELL] : [...own, ...common]
}

/**
 * 기억한 명령이 `list` 에 없으면 `list[0]` 이 아니라 `commands` 의 첫 명령을 고른다. `list[0]` 은 이 workspace 의
 * 명령일 수 있어, 다른 workspace 의 명령을 띄운 뒤 누른 Enter 가 이 workspace 의 명령을 뜻하지 않게 띄우기
 * 때문이다. `commands` 가 비었으면 `list[0]` 을 고른다.
 */
export function pickCommand(
  list: readonly string[],
  remembered: string | null,
  commands: readonly string[] = []
): string {
  if (remembered !== null && list.includes(remembered)) return remembered
  return commands.find((c) => list.includes(c)) ?? list[0]
}

export type CommandChoice = { command: string; label: string; own: boolean; add?: true }

/** `adding` 이면 친 명령을 workspace 에 더하는 행(`add`)을 끝에 붙인다. */
export function commandChoices(
  list: readonly string[],
  query: string,
  own: readonly string[] = [],
  adding = false
): CommandChoice[] {
  const rows: CommandChoice[] = list
    .map((c) => ({ command: c, label: c === SHELL ? 'shell' : c, own: own.includes(c) }))
    .filter((r) => matchesWords(r.label, query))
  const add = adding ? addable(query, list) : null
  if (add !== null) rows.push({ command: add, label: add, own: true, add: true })
  return rows
}

/** workspace 의 명령 뒤에 공통 명령이 이어지는 자리이고, 둘이 함께 보이지 않으면 -1 이다. */
export function divideAt(rows: readonly CommandChoice[]): number {
  const i = rows.findIndex((r) => !r.own)
  return i > 0 ? i : -1
}

export function addable(query: string, list: readonly string[]): string | null {
  const command = query.trim()
  return command && command !== 'shell' && !list.includes(command) ? command : null
}
