import { describe, expect, it } from 'vitest'
import type { GitHead } from '../../../shared/git'
import type { ProgramStatusRecord, ProgramStatusState } from '../../../shared/program-status'
import { isPtyId } from '../../../shared/pty'
import type { PtyState } from '../../../shared/pty-state'
import { autoWorkspaceName, labelBase } from '../../../shared/names'
import { panes as leavesOf, type Layout } from '../../../shared/layout'
import {
  joinTables,
  parseCellsTable,
  parsePanesTable,
  parseScreen,
  parseWorkspacesTable,
  splitScreen
} from '../../../shared/screen'
import {
  createWorkspaces,
  focusedPane,
  findFavorite,
  workspaceDir,
  orderedPanes,
  type Cell,
  type WorkspacesScreen
} from './store'

type Workspaces = ReturnType<typeof createWorkspaces>

const EMPTY: PtyState = {
  cwd: null,
  cwdReports: 0,
  title: null,
  foregroundCwd: null,
  command: null,
  records: []
}

function record(state: ProgramStatusState, message = ''): ProgramStatusRecord {
  return { id: '', state, kind: null, progress: null, app: 'claude-code', title: '', message }
}

function source() {
  const states = new Map<string, PtyState>()
  return {
    get: (pty: string) => states.get(pty),
    rootState: (pty: string) => states.get(pty)?.records.find((r) => r.id === '')?.state,
    set(ws: Workspaces, pty: string, over: Partial<PtyState>): void {
      states.set(pty, { ...(states.get(pty) ?? EMPTY), ...over })
      ws.applyState(pty)
    },
    drop(ws: Workspaces, pty: string): void {
      states.delete(pty)
      ws.applyState(pty)
    }
  }
}

function opened(n: number) {
  const ws = createWorkspaces()
  for (let i = 0; i < n; i++) ws.open(`/d-${i}`)
  return ws
}

const keys = (ws: Workspaces) => ws.cells().map((c) => c.key)
const firstPanes = (ws: Workspaces) => ws.cells().map((c) => c.panes[0])
const wsKeys = (ws: Workspaces) => ws.list.value.map((w) => w.key)
const dirs = (ws: Workspaces) => ws.list.value.map((w) => w.cells[0].panes[0].startDir)
const selected = (ws: Workspaces) => ws.selected()!
/** cell 의 pane 을 모두 닫아 cell 을 닫는다. */
function shut(ws: Workspaces, key: number) {
  for (const p of [...ws.cells().find((c) => c.key === key)!.panes]) ws.closePane(p.key)
}

function full(saved: WorkspacesScreen): [WorkspacesScreen, Record<number, string>] {
  const ptys: Record<number, string> = {}
  for (const w of saved.workspaces)
    for (const c of w.cells) for (const p of c.panes) ptys[p.key] = p.ptyId
  return [saved, ptys]
}

/** 재시작 전 pane 은 모두 pty 를 띄운 것으로 둔다. */
function restarted(from: Workspaces): Workspaces {
  for (const c of from.cells()) for (const p of c.panes) from.setSpawnedDir(p.key, p.cwd ?? '/home')
  const to = createWorkspaces()
  to.restore(...full(from.snapshot()))
  return to
}

describe('snapshot·restore', () => {
  function arranged(): Workspaces {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open('/d-0')
    ws.open('/d-1')
    ws.split('down')
    const p = selected(ws).panes[1]
    src.set(ws, p.ptyId, { cwd: '/moved', cwdReports: 1, title: 'vim' })
    ws.setFontSize(selected(ws).key, 18)
    ws.setPaneCols(selected(ws).key, 110)
    ws.setCanvas(selected(ws).key, { open: true, width: 320, side: 'left' })
    ws.rename(ws.list.value[1].key, '리뷰')
    ws.toggleKeep(ws.list.value[0].key)
    const split = ws.list.value[1].cells[0]
    ws.toggleKeep(ws.list.value[1].key)
    ws.toggleFavorite(split.key, split.panes[0].key)
    ws.open('/d-2')
    ws.toggleKeep(ws.list.value[2].key)
    shut(ws, selected(ws).key)
    ws.select(ws.cells()[0].key)
    return ws
  }

  it('되살린 store 는 workspace·cell·pane·배치·포커스·선택이 같다', () => {
    const from = arranged()
    const to = restarted(from)
    expect(to.snapshot()).toEqual(from.snapshot())
    expect(to.selected()!.key).toBe(from.selected()!.key)
    const pane = to.cells()[1].panes[1]
    expect([pane.cwd, pane.title]).toEqual(['/moved', 'vim'])
    expect(to.cells().map((w) => w.fontSize)).toEqual([undefined, 18])
    expect(to.cells().map((w) => w.paneCols)).toEqual([undefined, 110])
    expect(to.list.value.map((w) => w.name)).toEqual(['d-0', '리뷰', 'd-2'])
    expect(to.list.value.map((w) => w.kept)).toEqual([true, true, true])
    expect(to.list.value.map((w) => w.favorites)).toEqual([undefined, ['/d-1'], undefined])
    expect(to.list.value.map((w) => w.dir)).toEqual(['/d-0', '/d-1', '/d-2'])
    expect(to.list.value[2].cells).toEqual([])
  })

  it('pty 없이 되살린 pane 은 새 pty id 로 저장한 cwd 에서 셸을 띄우고, 명령·keep·제목은 버린다', () => {
    const from = arranged()
    from.splitFrom(from.cells()[0].panes[0].key, 'right', {
      startDir: '/l',
      command: ['claude'],
      keep: true
    })
    const saved = from.snapshot()
    const to = createWorkspaces()
    to.restore(saved, null)
    expect(to.snapshot().workspaces.map((w) => w.cells.map((c) => c.layout))).toEqual(
      saved.workspaces.map((w) => w.cells.map((c) => c.layout))
    )
    expect(to.selected()!.key).toBe(from.selected()!.key)
    const before = saved.workspaces.flatMap((w) => w.cells.flatMap((c) => c.panes))
    const after = to.cells().flatMap((c) => c.panes)
    for (const [i, p] of after.entries()) {
      expect(p.ptyId).not.toBe(before[i].ptyId)
      expect(p.id).toBe(before[i].id)
      expect(p.attach).toBeUndefined()
      expect(p.command).toBeUndefined()
      expect(p.keep).toBeUndefined()
      expect(p.startDir).toBe(before[i].cwd)
      expect(p.cwd).toBe(before[i].cwd)
    }
    const vim = before.find((p) => p.title === 'vim')!
    expect(after.find((p) => p.key === vim.key)!.title).toBeUndefined()
    expect(before.some((p) => p.command)).toBe(true)
    expect(to.cells().map((w) => w.fontSize)).toEqual([undefined, 18])
  })

  it('pty 가 없어 새 셸을 띄운 pane 은 명령·keep·제목을 버리고 되살린 cwd 를 시작 디렉토리로 삼는다', () => {
    const from = createWorkspaces()
    from.open('/start', { command: ['claude'], keep: true })
    from.setSpawnedDir(selected(from).panes[0].key, '/saved')
    const to = createWorkspaces()
    to.restore(...full(from.snapshot()))
    const key = selected(to).panes[0].key
    to.respawned(key)
    expect(selected(to).panes[0]).toMatchObject({ startDir: '/saved', attach: true })
    expect(selected(to).panes[0].command).toBeUndefined()
    expect(selected(to).panes[0].keep).toBeUndefined()
    expect(selected(to).panes[0].restoredTitle).toBeUndefined()
  })

  it('reopen 은 새 pty id 를 주고 시작 디렉토리·명령·keep 을 그대로 두며 앞 id 를 돌려준다', () => {
    const ws = createWorkspaces()
    ws.open('/start', { command: ['claude'], keep: true })
    const before = { ...selected(ws).panes[0] }
    expect(ws.reopen(before.key)).toBe(before.ptyId)
    const after = selected(ws).panes[0]
    expect(after.ptyId).not.toBe(before.ptyId)
    expect(after).toMatchObject({
      key: before.key,
      startDir: '/start',
      command: ['claude'],
      keep: true
    })
    expect(ws.snapshot().workspaces[0].cells[0].panes[0].ptyId).toBe(after.ptyId)
    expect(ws.reopen(-1)).toBeUndefined()
  })

  it('붙지 못해 셸을 띄운 되살린 pane 을 reopen 하면 버린 명령 없이 셸을 띄운다', () => {
    const from = createWorkspaces()
    from.open('/start', { command: ['claude'], keep: true })
    const to = createWorkspaces()
    to.restore(...full(from.snapshot()))
    const key = selected(to).panes[0].key
    to.respawned(key)
    to.reopen(key)
    expect(selected(to).panes[0].command).toBeUndefined()
    expect(selected(to).panes[0].keep).toBeUndefined()
    expect(selected(to).panes[0].attach).toBeUndefined()
  })

  it('되살린 pane 을 reopen 하면 붙지 않고 새로 띄운다', () => {
    const from = createWorkspaces()
    from.open('/start')
    from.setSpawnedDir(selected(from).panes[0].key, '/saved')
    const to = createWorkspaces()
    to.restore(...full(from.snapshot()))
    const p = selected(to).panes[0]
    expect(p.attach).toBe(true)
    to.reopen(p.key)
    expect(selected(to).panes[0]).toMatchObject({ startDir: '/saved', restoredTitle: undefined })
    expect(selected(to).panes[0].attach).toBeUndefined()
  })

  it('되살린 pane 은 pty 에 붙고, 스냅샷에는 붙기와 화면 cwd 의 재료를 싣지 않는다', () => {
    const to = restarted(arranged())
    to.setSpawnedDir(to.cells()[0].panes[0].key, '/spawned')
    expect(to.cells().flatMap((w) => w.panes.map((p) => p.attach))).toEqual([true, true, true])
    for (const w of to.snapshot().workspaces)
      for (const c of w.cells)
        for (const p of c.panes)
          for (const k of ['attach', 'restoredTitle', 'startDir'])
            expect(Object.keys(p)).not.toContain(k)
    expect(to.snapshot().workspaces[0].cells[0].panes[0].cwd).toBe('/spawned')
  })

  it('스냅샷은 git 을 싣고, 되살린 store 는 저장한 cwd 의 git 을 다시 읽는다', async () => {
    const from = createWorkspaces(async () => ({ repo: 'r', branch: 'old' }))
    from.open('/r')
    from.setSpawnedDir(selected(from).panes[0].key, '/r')
    await new Promise((resolve) => setTimeout(resolve))
    const saved = from.snapshot()
    expect(saved.workspaces[0].cells[0].panes[0].git).toEqual({ repo: 'r', branch: 'old' })
    const read: string[] = []
    const to = createWorkspaces(async (cwd) => {
      read.push(cwd)
      return { repo: 'r', branch: 'new' }
    })
    to.restore(...full(saved))
    expect(selected(to).panes[0].git).toEqual({ repo: 'r', branch: 'old' })
    await new Promise((resolve) => setTimeout(resolve))
    expect(read).toEqual(['/r'])
    expect(selected(to).panes[0].git).toEqual({ repo: 'r', branch: 'new' })
  })

  it('되살리기 전에 main 의 상태가 왔으면 되살린 pane 에 그 상태를 쓴다', () => {
    const src = source()
    const from = arranged()
    const to = createWorkspaces(undefined, src)
    const pty = from.cells()[1].panes[1].ptyId
    src.set(to, pty, { cwd: '/now', cwdReports: 4, title: null })
    to.restore(...full(from.snapshot()))
    const pane = to.cells()[1].panes[1]
    expect([pane.cwd, pane.title]).toEqual(['/now', undefined])
  })

  it('되살린 뒤 새로 연 workspace·cell·pane 의 key 가 겹치지 않고 새 pane 은 pty 를 띄운다', () => {
    const to = restarted(arranged())
    to.open()
    to.openCell()
    to.split('right')
    const all = to.list.value.flatMap((w) => [
      w.key,
      ...w.cells.flatMap((c) => [c.key, ...c.panes.map((p) => p.key)])
    ])
    expect(new Set(all).size).toBe(all.length)
    expect(selected(to).panes.map((p) => p.attach)).toEqual([undefined, undefined])
  })

  it('cell 둘인 workspace 도 같은 모양으로 되살린다', () => {
    const from = opened(2)
    from.openCell('/x')
    const to = restarted(from)
    expect(to.snapshot()).toEqual(from.snapshot())
    expect(to.list.value.map((w) => w.cells.length)).toEqual([1, 2])
  })
})

describe('workspaces', () => {
  it('pane 을 만들 때마다 그 pty 의 id 를 새로 정한다', () => {
    let n = 0
    const ws = createWorkspaces(undefined, undefined, { ptyId: () => `p-${++n}` })
    ws.open()
    ws.split('right')
    ws.splitFrom(selected(ws).panes[0].key, 'down', {})
    ws.open()
    expect(ws.cells().flatMap((w) => w.panes.map((p) => p.ptyId))).toEqual([
      'p-1',
      'p-2',
      'p-3',
      'p-4'
    ])
  })

  it('기본 pty id 는 pty id 모양이고 pane 마다 다르다', () => {
    const ws = opened(2)
    const [a, b] = firstPanes(ws).map((p) => p.ptyId)
    expect(isPtyId(a) && isPtyId(b)).toBe(true)
    expect(a).not.toBe(b)
  })

  it('cell·workspace 를 열 때마다 id 를 새로 정하고, 나눈 pane 은 cell 의 id 를 바꾸지 않는다', () => {
    let c = 0
    let w = 0
    const ws = createWorkspaces(undefined, undefined, {
      cellId: () => `c-${++c}`,
      workspaceId: () => `w-${++w}`
    })
    ws.open()
    ws.split('right')
    ws.openCell()
    ws.open()
    expect(ws.cells().map((x) => x.id)).toEqual(['c-1', 'c-2', 'c-3'])
    expect(ws.list.value.map((x) => x.id)).toEqual(['w-1', 'w-2'])
  })

  it('기본 cell id 는 c- 뒤에 16진 8자리이고, workspace id 는 w- 뒤에 16진 8자리다', () => {
    const ws = opened(2)
    const [a, b] = ws.cells().map((c) => c.id)
    expect(a).toMatch(/^c-[0-9a-f]{8}$/)
    expect(b).toMatch(/^c-[0-9a-f]{8}$/)
    expect(a).not.toBe(b)
    const [x, y] = ws.list.value.map((w) => w.id)
    expect(x).toMatch(/^w-[0-9a-f]{8}$/)
    expect(y).toMatch(/^w-[0-9a-f]{8}$/)
    expect(x).not.toBe(y)
  })

  it('open 은 선택한 cell 의 workspace 바로 뒤에 새 workspace 를 만들어 그 cell 을 선택한다', () => {
    const ws = opened(3)
    ws.select(ws.list.value[0].cells[0].key)
    ws.openCell()
    ws.open('/n')
    expect(dirs(ws)).toEqual(['/d-0', '/n', '/d-1', '/d-2'])
    expect(ws.list.value[0].cells).toHaveLength(2)
    expect(ws.workspaceOf(selected(ws).key)?.key).toBe(wsKeys(ws)[1])
  })

  it('open 은 마지막 workspace 가 선택돼 있으면 끝에 만든다', () => {
    const ws = opened(2)
    ws.open('/n')
    expect(dirs(ws)).toEqual(['/d-0', '/d-1', '/n'])
  })

  it('open 은 선택한 cell 이 없으면 끝에 만든다', () => {
    const ws = opened(2)
    ws.select(-1)
    ws.open('/n')
    expect(dirs(ws)).toEqual(['/d-0', '/d-1', '/n'])
    expect(ws.workspaceOf(selected(ws).key)?.key).toBe(wsKeys(ws)[2])
  })

  it('openCell 은 선택한 cell 바로 뒤에 cell 을 더해 선택하고, 선택이 없으면 새 workspace 다', () => {
    const ws = opened(2)
    const [c0, c1] = keys(ws)
    ws.select(c0)
    ws.openCell('/a')
    const a = selected(ws)
    expect(a.panes[0].startDir).toBe('/a')
    ws.select(c0)
    ws.openCell()
    const b = ws.selectedKey.value
    expect(keys(ws)).toEqual([c0, b, a.key, c1])
    expect(ws.list.value.map((w) => w.cells.length)).toEqual([3, 1])

    const empty = createWorkspaces()
    empty.openCell('/e')
    expect(empty.list.value).toHaveLength(1)
    expect(selected(empty).panes[0].startDir).toBe('/e')
  })

  it('open·openCell 에 준 명령과 keep 은 새 pane 에 붙고, 선택이 없는 openCell 의 새 workspace 에도 붙는다', () => {
    const launch = { command: ['claude'], keep: true } as const
    const ws = opened(1)
    ws.open('/w', launch)
    expect(selected(ws).panes[0]).toMatchObject({ startDir: '/w', command: ['claude'], keep: true })
    ws.openCell('/c', launch)
    expect(selected(ws).panes[0]).toMatchObject({ startDir: '/c', command: ['claude'], keep: true })
    expect(ws.list.value.map((w) => w.cells.length)).toEqual([1, 2])

    const empty = createWorkspaces()
    empty.openCell('/e', launch)
    expect(selected(empty).panes[0]).toMatchObject({ command: ['claude'], keep: true })
    const screen = {
      sidebar: { open: true, width: 280, folded: [] },
      viewMode: 'single',
      ...empty.snapshot()
    }
    expect(parseScreen(screen)!.workspaces[0].cells[0].panes[0]).toMatchObject({ keep: true })
  })

  it('workspace 의 마지막 cell 이 닫히면 workspace 도 닫고 편 목록의 다음(없으면 앞) cell 을 선택한다', () => {
    const ws = opened(2)
    const [first, second] = keys(ws)
    ws.select(second)
    ws.openCell()
    const third = ws.selectedKey.value!
    ws.select(first)
    ws.closePane(firstPanes(ws)[0].key)
    expect(ws.list.value).toHaveLength(1)
    expect(ws.selectedKey.value).toBe(second)
    ws.select(third)
    ws.closePane(firstPanes(ws)[1].key)
    expect(ws.list.value).toHaveLength(1)
    expect(ws.selectedKey.value).toBe(second)
  })

  it('cell 이 닫혀도 같은 workspace 에 cell 이 남으면 workspace 는 남는다', () => {
    const ws = opened(1)
    ws.openCell()
    const w = ws.list.value[0].key
    ws.closePane(firstPanes(ws)[1].key)
    expect(wsKeys(ws)).toEqual([w])
    expect(keys(ws)).toHaveLength(1)
  })

  it('step 은 workspace 경계를 넘어 편 순서대로 돈다', () => {
    const ws = opened(2)
    const [c0, c1] = keys(ws)
    ws.select(c0)
    ws.openCell()
    const a = ws.selectedKey.value!
    expect(ws.step(1)).toBe(c1)
    ws.select(c1)
    expect(ws.step(1)).toBe(c0)
    expect(ws.step(-1)).toBe(a)
  })

  it('연 cell 은 pane 하나로 목록 끝에 붙고 선택된다', () => {
    const ws = opened(2)
    ws.open()
    expect(firstPanes(ws).map((p) => p.startDir)).toEqual(['/d-0', '/d-1', undefined])
    expect(ws.selectedKey.value).toBe(keys(ws)[2])
    expect(selected(ws).panes).toHaveLength(1)
    expect(selected(ws).focused).toBe(selected(ws).panes[0].key)
  })

  it('선택한 cell 의 마지막 pane 이 닫히면 cell 도 닫고 바로 아래 것을 선택한다', () => {
    const ws = opened(3)
    const [, middle, last] = keys(ws)
    ws.select(middle)
    ws.closePane(firstPanes(ws)[1].key)
    expect(keys(ws)).not.toContain(middle)
    expect(ws.selectedKey.value).toBe(last)
  })

  it('맨 아래의 선택한 cell 이 닫히면 바로 위 것을 선택한다', () => {
    const ws = opened(3)
    const [, middle] = keys(ws)
    ws.closePane(firstPanes(ws)[2].key)
    expect(ws.selectedKey.value).toBe(middle)
  })

  it('선택하지 않은 cell 이 닫히면 선택은 그대로다', () => {
    const ws = opened(3)
    const [, , last] = keys(ws)
    ws.closePane(firstPanes(ws)[0].key)
    expect(ws.selectedKey.value).toBe(last)
  })

  it('마지막 cell 이 닫히면 workspace 도 없어지고 아무것도 선택하지 않는다', () => {
    const ws = opened(1)
    ws.closePane(firstPanes(ws)[0].key)
    expect(ws.cells()).toEqual([])
    expect(ws.list.value).toEqual([])
    expect(ws.selectedKey.value).toBeNull()
    expect(ws.selected()).toBeUndefined()
  })

  it('화면 cwd 는 foreground cwd, 셸 cwd, 셸이 뜬 디렉토리 순서로 고르고, 만들 때부터 요청한 디렉토리다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open('/a')
    const pane = () => firstPanes(ws)[0]
    expect(pane().startDir).toBe('/a')
    expect(pane().cwd).toBe('/a')
    src.set(ws, pane().ptyId, {})
    expect(pane().cwd).toBe('/a')
    ws.setSpawnedDir(pane().key, '/home')
    expect([pane().startDir, pane().cwd]).toEqual(['/home', '/home'])
    src.set(ws, pane().ptyId, { cwd: '/shell', cwdReports: 1 })
    expect(pane().cwd).toBe('/shell')
    src.set(ws, pane().ptyId, { foregroundCwd: '/fg' })
    expect(pane().cwd).toBe('/fg')
    src.set(ws, pane().ptyId, { foregroundCwd: null, cwd: null })
    expect(pane().cwd).toBe('/home')
  })

  it('되살린 pane 은 상태가 오기 전과 셸 cwd 가 없을 때 저장한 cwd 를 쓰고, 새 셸을 띄우면 host 가 띄운 디렉토리를 쓴다', () => {
    const src = source()
    const from = createWorkspaces(undefined, src)
    from.open('~/work/start')
    src.set(from, selected(from).panes[0].ptyId, { cwd: '~/work/app', cwdReports: 1 })
    const to = createWorkspaces(undefined, src)
    const saved = from.snapshot()
    src.drop(from, selected(from).panes[0].ptyId)
    to.restore(...full(saved))
    const pane = () => selected(to).panes[0]
    expect([pane().startDir, pane().cwd]).toEqual(['~/work/app', '~/work/app'])
    src.set(to, pane().ptyId, { cwd: '/live', cwdReports: 1 })
    expect(pane().cwd).toBe('/live')
    src.set(to, pane().ptyId, { cwd: null })
    expect(pane().cwd).toBe('~/work/app')
    // 붙을 pty 가 없어(gone) host 가 새 셸을 띄운다. 저장한 디렉토리가 없어져 host 는 `$HOME` 에서 띄운다.
    src.drop(to, pane().ptyId)
    to.respawned(pane().key)
    expect(pane().cwd).toBe('~/work/app')
    to.setSpawnedDir(pane().key, '/home')
    expect([pane().startDir, pane().cwd]).toEqual(['/home', '/home'])
  })

  it('setFontSize 는 그 cell 의 글꼴 크기만 바꾸고, undefined 면 지운다', () => {
    const ws = opened(2)
    const [a] = keys(ws)
    ws.setFontSize(a, 16)
    expect(ws.cells().map((w) => w.fontSize)).toEqual([16, undefined])
    ws.setFontSize(a, undefined)
    ws.setFontSize(-1, 20)
    expect(ws.cells().map((w) => w.fontSize)).toEqual([undefined, undefined])
  })

  it('나눈 pane 과 새로 연 cell 은 글꼴 크기를 바꾸지 않는다', () => {
    const ws = opened(1)
    ws.setFontSize(selected(ws).key, 20)
    ws.split('right')
    expect(selected(ws).fontSize).toBe(20)
    ws.open()
    ws.openCellFrom(ws.cells()[0].id, {})
    expect(ws.cells().map((w) => w.fontSize)).toEqual([20, undefined, undefined])
  })

  it('setCanvas 는 그 cell 의 Canvas 만 바꾸고, 닫혀 있고 처음 폭으로 오른쪽에 붙으면 필드를 지운다', () => {
    const ws = opened(2)
    const key = selected(ws).key
    ws.setCanvas(key, { open: true })
    ws.setCanvas(key, { width: 300 })
    ws.setCanvas(key, { side: 'left' })
    expect(ws.cells().map((c) => c.canvas)).toEqual([
      undefined,
      { open: true, width: 300, side: 'left' }
    ])
    ws.setCanvas(key, { open: false, width: undefined })
    expect(selected(ws).canvas).toEqual({ side: 'left' })
    ws.setCanvas(key, { side: 'right' })
    expect(ws.cells().map((c) => 'canvas' in c)).toEqual([false, false])
    expect(
      ws
        .snapshot()
        .workspaces.flatMap((w) => w.cells)
        .some((c) => 'canvas' in c)
    ).toBe(false)
  })

  it('setPaneCols 는 그 cell 의 pane 폭만 바꾸고, undefined 면 지운다', () => {
    const ws = opened(2)
    ws.setPaneCols(selected(ws).key, 110)
    expect(ws.cells().map((w) => w.paneCols)).toEqual([undefined, 110])
    ws.setPaneCols(selected(ws).key, undefined)
    expect(ws.cells().map((w) => 'paneCols' in w)).toEqual([false, false])
  })

  it('setPaneCols 는 끌어서 바꾼 pane 의 열 수를 지운다', () => {
    const ws = opened(1)
    ws.split('right')
    const c = selected(ws)
    const [a, b] = c.panes.map((p) => p.key)
    ws.resize(c.key, { split: 'right', first: { pane: a, cols: 120 }, second: { pane: b } })
    ws.setPaneCols(c.key, 100)
    expect(selected(ws).layout).toEqual({ split: 'right', first: { pane: a }, second: { pane: b } })
  })

  it('나눈 pane 과 새로 연 cell 은 pane 폭을 바꾸거나 물려받지 않는다', () => {
    const ws = opened(1)
    ws.setPaneCols(selected(ws).key, 144)
    ws.split('right')
    expect(selected(ws).paneCols).toBe(144)
    ws.openCellFrom(selected(ws).id, {})
    ws.open()
    expect(ws.cells().map((w) => w.paneCols)).toEqual([144, undefined, undefined])
  })

  it('제목은 그 pane 의 상태를 따르고, null 이면 지운다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open()
    ws.split('right')
    const p = selected(ws).panes[1]
    src.set(ws, p.ptyId, { title: 'task' })
    expect(selected(ws).panes.map((x) => x.title)).toEqual([undefined, 'task'])
    src.set(ws, p.ptyId, { title: null })
    expect(selected(ws).panes.map((x) => x.title)).toEqual([undefined, undefined])
  })

  it('되살린 제목은 상태가 오기 전까지 둔다', () => {
    const src = source()
    const from = createWorkspaces(undefined, src)
    from.open()
    src.set(from, selected(from).panes[0].ptyId, { title: 'kept' })
    const to = createWorkspaces(undefined, src)
    const saved = from.snapshot()
    src.drop(from, selected(from).panes[0].ptyId)
    to.restore(...full(saved))
    expect(selected(to).panes[0].title).toBe('kept')
    src.set(to, selected(to).panes[0].ptyId, { title: null })
    expect(selected(to).panes[0].title).toBeUndefined()
  })
})

describe('git', () => {
  function reader() {
    const pending: { cwd: string; resolve: (g: GitHead | null) => void }[] = []
    const read = (cwd: string) =>
      new Promise<GitHead | null>((resolve) => pending.push({ cwd, resolve }))
    const answer = async (cwd: string, git: GitHead | null) => {
      for (const p of pending.filter((p) => p.cwd === cwd)) p.resolve(git)
      await Promise.resolve()
    }
    return { read, pending, answer }
  }

  function setup(read: (cwd: string) => Promise<GitHead | null>) {
    const src = source()
    const ws = createWorkspaces(read, src)
    ws.open()
    const p = selected(ws).panes[0]
    const report = (over: Partial<PtyState> = {}) => src.set(ws, p.ptyId, over)
    return { ws, src, p, report }
  }

  it('cwd 를 받으면 그 디렉토리의 저장소를 읽고, 늦게 온 이전 디렉토리의 답은 버린다', async () => {
    const r = reader()
    const { ws, report } = setup(r.read)
    report({ cwd: '/a', cwdReports: 1 })
    report({ cwd: '/b', cwdReports: 2 })
    await r.answer('/b', { repo: 'b', branch: 'main' })
    await r.answer('/a', { repo: 'a', branch: 'old' })
    expect(selected(ws).panes[0].git).toEqual({ repo: 'b', branch: 'main' })
    report({ cwd: '/c', cwdReports: 3 })
    await r.answer('/c', null)
    expect(selected(ws).panes[0].git).toBeUndefined()
  })

  it('디렉토리를 주고 연 pane 은 상태가 오기 전에 그 저장소를 읽고, 셸이 같은 디렉토리를 처음 보고하면 다시 읽지 않는다', async () => {
    const r = reader()
    const src = source()
    const ws = createWorkspaces(r.read, src)
    ws.open('~/work/app')
    const p = selected(ws).panes[0]
    expect(r.pending.map((q) => q.cwd)).toEqual(['~/work/app'])
    await r.answer('~/work/app', { repo: 'app', branch: 'main' })
    expect(selected(ws).panes[0].git).toEqual({ repo: 'app', branch: 'main' })
    ws.setSpawnedDir(p.key, '~/work/app')
    src.set(ws, p.ptyId, { cwd: '~/work/app', cwdReports: 1 })
    expect(r.pending).toHaveLength(1)
  })

  it('셸이 같은 디렉토리를 다시 보고하면 다시 읽고, 답이 거꾸로 와도 나중에 청한 답이 남는다', async () => {
    const r = reader()
    const { ws, report } = setup(r.read)
    report({ cwd: '/a', cwdReports: 1 })
    report({ cwd: '/a', cwdReports: 2 })
    const [older, newer] = r.pending
    expect(r.pending.map((p) => p.cwd)).toEqual(['/a', '/a'])
    newer.resolve({ repo: 'a', branch: 'feat' })
    await Promise.resolve()
    older.resolve({ repo: 'a', branch: 'main' })
    await Promise.resolve()
    expect(selected(ws).panes[0].git).toEqual({ repo: 'a', branch: 'feat' })
  })

  it('제목이나 레코드의 메시지만 바뀐 상태로는 읽지 않고, 루트 레코드의 상태가 바뀌면 읽는다', async () => {
    const r = reader()
    const { report } = setup(r.read)
    report({ cwd: '/a', cwdReports: 1 })
    r.pending.length = 0
    report({ title: 'vim' })
    report({ records: [record('working', 'a')] })
    expect(r.pending.map((p) => p.cwd)).toEqual(['/a'])
    report({ records: [record('working', 'b')] })
    expect(r.pending).toHaveLength(1)
    report({ records: [record('blocked', 'b')] })
    expect(r.pending).toHaveLength(2)
  })

  it('하위 레코드만 바뀌면 읽지 않고, 하위가 보이는 동안에도 루트 레코드의 상태가 바뀌면 읽는다', async () => {
    const r = reader()
    const { report } = setup(r.read)
    report({ cwd: '/a', cwdReports: 1 })
    r.pending.length = 0
    const child = (state: ProgramStatusState) => ({ ...record(state), id: 'ask' })
    report({ records: [record('idle'), child('working')] })
    expect(r.pending).toHaveLength(1)
    report({ records: [record('idle'), child('blocked')] })
    report({ records: [record('idle')] })
    expect(r.pending).toHaveLength(1)
    report({ records: [record('working'), child('working')] })
    expect(r.pending).toHaveLength(2)
  })

  it('저장소와 branch 가 그대로면 값을 바꾸지 않는다', async () => {
    const r = reader()
    const { ws, report } = setup(r.read)
    report({ cwd: '/a', cwdReports: 1 })
    await r.answer('/a', { repo: 'a', branch: 'main' })
    const before = selected(ws).panes[0].git
    report({ cwd: '/a', cwdReports: 2 })
    await r.answer('/a', { repo: 'a', branch: 'main' })
    expect(selected(ws).panes[0].git).toBe(before)
  })

  it('다른 디렉토리로 옮긴 뒤 읽지 못하면 이전 저장소를 남기지 않고, 읽는 사이 닫힌 pane 의 답은 버린다', async () => {
    const r = reader()
    let fail = false
    const { ws, src, p, report } = setup((cwd) =>
      fail ? Promise.reject(new Error('x')) : r.read(cwd)
    )
    report({ cwd: '/a', cwdReports: 1 })
    await r.answer('/a', { repo: 'a', branch: 'main' })
    fail = true
    report({ cwd: '/tmp', cwdReports: 2 })
    await new Promise((resolve) => setTimeout(resolve))
    expect(selected(ws).panes[0].git).toBeUndefined()

    fail = false
    ws.split('right')
    const other = selected(ws).panes[1]
    src.set(ws, other.ptyId, { cwd: '/b', cwdReports: 1 })
    ws.closePane(other.key)
    await r.answer('/b', { repo: 'b', branch: 'main' })
    expect(selected(ws).panes.map((x) => x.key)).toEqual([p.key])
  })

  it('foreground 의 cwd 가 있으면 그 디렉토리로 옮기고 그 저장소를 읽으며, 없어지면 셸의 cwd 로 돌아온다', async () => {
    const r = reader()
    const { ws, report } = setup(r.read)
    report({ cwd: '/a', cwdReports: 1, records: [record('working')] })
    r.pending.length = 0
    report({ foregroundCwd: '/wt' })
    expect(selected(ws).panes[0].cwd).toBe('/wt')
    expect(r.pending.map((p) => p.cwd)).toEqual(['/wt'])
    await r.answer('/wt', { repo: 'a', branch: 'wt' })
    expect(selected(ws).panes[0].git).toEqual({ repo: 'a', branch: 'wt' })
    report({ foregroundCwd: null, records: [] })
    expect(selected(ws).panes[0].cwd).toBe('/a')
    expect(r.pending.map((p) => p.cwd)).toEqual(['/wt', '/a'])
  })

  it('작업 트리 밖으로 옮기면 답이 오기 전에 이전 저장소를 지우고, 작업 트리 안으로 옮기면 답이 올 때까지 둔다', async () => {
    const r = reader()
    const { ws, report } = setup(r.read)
    const git = () => selected(ws).panes[0].git
    report({ cwd: '/a/x', cwdReports: 1 })
    await r.answer('/a/x', { repo: 'a', branch: 'main', sub: 'x' })
    for (const [cwd, n] of [
      ['/a', 2],
      ['/a/y/z', 3]
    ] as const) {
      report({ cwd, cwdReports: n })
      expect(git()).toEqual({ repo: 'a', branch: 'main', sub: 'x' })
    }
    await r.answer('/a/y/z', { repo: 'a', branch: 'main', sub: 'y/z' })
    // `/ab` 는 `/a` 로 시작하지만 `/a` 아래 디렉토리가 아니다.
    report({ cwd: '/ab', cwdReports: 4 })
    expect(git()).toBeUndefined()
    await r.answer('/ab', { repo: 'ab', branch: 'dev', sub: '' })
    expect(git()).toEqual({ repo: 'ab', branch: 'dev', sub: '' })
  })

  it('돌고 있는 프로그램이 다른 worktree 로 옮겨 가도 답이 오기 전에 이전 worktree 의 branch 를 지운다', async () => {
    const r = reader()
    const { ws, report } = setup(r.read)
    report({ cwd: '/a', cwdReports: 1, records: [record('working')] })
    await r.answer('/a', { repo: 'a', branch: 'main', common: '/a/.git', sub: '' })
    report({ foregroundCwd: '/a-wt' })
    expect(selected(ws).panes[0].git).toBeUndefined()
  })

  it('작업 트리 최상위를 구하지 못한 git 은 셸이 알린 cwd 가 바뀌면 지운다', async () => {
    const r = reader()
    const { ws, report } = setup(r.read)
    // 셸은 심링크 경로(`/link/x`)를 보고하고, git 은 실제 경로로 센 `sub` 를 준다.
    report({ cwd: '/link/x', cwdReports: 1 })
    await r.answer('/link/x', { repo: 'a', branch: 'main', sub: 'real/x' })
    report({ cwd: '/link/x/y', cwdReports: 2 })
    expect(selected(ws).panes[0].git).toBeUndefined()
  })

  it.each([
    ['심링크를 푼 경로', '/link/repo', { sub: '' }, '/real/repo'],
    ['끝의 / 를 뺀 경로', '/a/b/', { sub: 'b' }, '/a/b']
  ])(
    '셸이 띄운 경로를 %s 로 처음 보고하면 답이 올 때까지 git 을 둔다',
    async (_, spawned, at, first) => {
      const r = reader()
      const { ws, p, report } = setup(r.read)
      ws.setSpawnedDir(p.key, spawned)
      const git = { repo: 'repo', branch: 'main', ...at }
      await r.answer(spawned, git)
      report({ cwd: first, cwdReports: 1 })
      expect(selected(ws).panes[0].git).toEqual(git)
    }
  )

  it('되살린 pane 은 셸이 처음 보고한 cwd 로 저장한 git 을 지우지 않는다', async () => {
    const from = createWorkspaces(async () => ({ repo: 'r', branch: 'old' }))
    from.open('/r')
    from.setSpawnedDir(selected(from).panes[0].key, '/r')
    await new Promise((resolve) => setTimeout(resolve))
    const r = reader()
    const src = source()
    const to = createWorkspaces(r.read, src)
    to.restore(...full(from.snapshot()))
    src.set(to, selected(to).panes[0].ptyId, { cwd: '/private/r', cwdReports: 1 })
    expect(selected(to).panes[0].git).toEqual({ repo: 'r', branch: 'old' })
  })

  it('저장소가 / 이면 어느 디렉토리로 옮겨도 답이 올 때까지 git 을 둔다', async () => {
    const r = reader()
    const { ws, report } = setup(r.read)
    const git = () => selected(ws).panes[0].git
    report({ cwd: '/', cwdReports: 1 })
    await r.answer('/', { repo: 'root', branch: 'main', sub: '' })
    report({ cwd: '/x', cwdReports: 2 })
    expect(git()).toEqual({ repo: 'root', branch: 'main', sub: '' })
    await r.answer('/x', { repo: 'root', branch: 'main', sub: 'x' })
    report({ cwd: '/y', cwdReports: 3 })
    expect(git()).toEqual({ repo: 'root', branch: 'main', sub: 'x' })
  })

  it('셸이 같은 디렉토리를 다시 보고하면 답이 올 때까지 git 을 둔다', async () => {
    const r = reader()
    const { ws, report } = setup(r.read)
    report({ cwd: '/link', cwdReports: 1 })
    // 최상위를 구하지 못한 git 이어도 같은 디렉토리면 지우지 않는다.
    await r.answer('/link', { repo: 'a', branch: 'main', sub: 'real' })
    report({ cwd: '/link', cwdReports: 2 })
    expect(selected(ws).panes[0].git).toEqual({ repo: 'a', branch: 'main', sub: 'real' })
  })

  it('작업 트리 최상위는 snapshot 에 싣지 않는다', async () => {
    const r = reader()
    const { ws, report } = setup(r.read)
    report({ cwd: '/a', cwdReports: 1 })
    await r.answer('/a', { repo: 'a', branch: 'main', sub: '' })
    expect(selected(ws).panes[0].gitRoot).toBe('/a')
    expect(Object.keys(ws.snapshot().workspaces[0].cells[0].panes[0])).not.toContain('gitRoot')
  })

  it('작업 트리 안에서 cd 하면 git 을 다시 읽기 전에도 workspace 이름은 저장소 이름이다', async () => {
    const r = reader()
    const { ws, report } = setup(r.read)
    report({ cwd: '/wt/foo', cwdReports: 1 })
    await r.answer('/wt/foo', { repo: 'ai-maru', branch: 'main', sub: '' })
    expect(autoWorkspaceName(ws.list.value[0])).toBe('ai-maru')
    report({ cwd: '/wt/foo/app', cwdReports: 2 })
    expect(autoWorkspaceName(ws.list.value[0])).toBe('ai-maru')
  })
})

describe('panes', () => {
  it('나누면 새 pane 이 포커스가 있던 pane 의 cwd 에서 시작하고 포커스를 받는다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open()
    const first = selected(ws).panes[0].key
    src.set(ws, selected(ws).panes[0].ptyId, { cwd: '/work', cwdReports: 1 })
    ws.split('right')
    const w = selected(ws)
    expect(w.panes).toHaveLength(2)
    const added = w.panes[1]
    expect(added.startDir).toBe('/work')
    expect(added.ptyId).not.toBe(w.panes[0].ptyId)
    expect(w.focused).toBe(added.key)
    expect(w.layout).toEqual({
      split: 'right',
      first: { pane: first },
      second: { pane: added.key }
    })
  })

  it('pty 상태가 오기 전에 나누면 그 pane 을 연 디렉토리에서 시작한다', () => {
    const ws = createWorkspaces()
    ws.open('/start')
    ws.split('down')
    expect(selected(ws).panes[1].startDir).toBe('/start')
  })

  it('full 로 나누면 부른 pane 의 cell 전체를 나누고, 포커스와 선택은 그대로다', () => {
    const ws = opened(2)
    ws.select(keys(ws)[0])
    ws.split('down')
    const [first, second] = ws.cells()
    ws.select(second.key)
    const before = first.layout
    const focused = first.focused
    const pane = ws.splitFrom(first.panes[1].key, 'right', {}, true)
    expect(first.layout).toEqual({ split: 'right', first: before, second: { pane } })
    expect(first.focused).toBe(focused)
    expect(second.panes).toHaveLength(1)
    expect(ws.selectedKey.value).toBe(second.key)
  })

  it('선택된 cell 만 나눈다', () => {
    const ws = opened(2)
    ws.select(keys(ws)[0])
    ws.split('down')
    expect(ws.cells().map((w) => w.panes.length)).toEqual([2, 1])
  })

  it('포커스가 있는 pane 을 닫으면 형제 pane 이 자리와 포커스를 받는다', () => {
    const ws = opened(1)
    const a = selected(ws).panes[0].key
    ws.split('right')
    const b = selected(ws).focused
    ws.split('down')
    const c = selected(ws).focused
    ws.closePane(c)
    expect(selected(ws).focused).toBe(b)
    expect(selected(ws).layout).toEqual({ split: 'right', first: { pane: a }, second: { pane: b } })
    expect(selected(ws).panes.map((p) => p.key)).toEqual([a, b])
  })

  it('포커스가 없는 pane 이 닫히면 포커스는 그대로다', () => {
    const ws = opened(1)
    const a = selected(ws).panes[0].key
    ws.split('right')
    const b = selected(ws).focused
    ws.closePane(a)
    expect(selected(ws).focused).toBe(b)
    expect(selected(ws).layout).toEqual({ pane: b })
  })

  it('보이지 않는 cell 의 pane 이 닫혀도 선택은 그대로다', () => {
    const ws = opened(2)
    ws.select(keys(ws)[0])
    ws.split('right')
    const hidden = selected(ws).focused
    ws.select(keys(ws)[1])
    ws.closePane(hidden)
    expect(ws.selectedKey.value).toBe(keys(ws)[1])
    expect(ws.cells()[0].panes).toHaveLength(1)
  })

  it('없는 pane 을 닫거나 그 pane 에 값을 달아도 아무것도 바뀌지 않는다', () => {
    const ws = opened(1)
    const before = JSON.stringify(ws.cells())
    ws.closePane(999)
    ws.setSpawnedDir(999, '/x')
    ws.applyState('p-x')
    ws.focusPane(999)
    expect(JSON.stringify(ws.cells())).toBe(before)
  })

  it('focusPane 은 그 pane 의 cell 에서 포커스를 옮긴다', () => {
    const ws = opened(1)
    const a = selected(ws).panes[0].key
    ws.split('right')
    ws.focusPane(a)
    expect(selected(ws).focused).toBe(a)
  })

  it('moveFocus 는 그 방향에 pane 이 있으면 옮기고 없으면 그대로 둔다', () => {
    const ws = opened(1)
    const a = selected(ws).panes[0].key
    ws.split('right')
    const b = selected(ws).focused
    ws.moveFocus('right')
    expect(selected(ws).focused).toBe(b)
    ws.moveFocus('left')
    expect(selected(ws).focused).toBe(a)
    ws.moveFocus('up')
    expect(selected(ws).focused).toBe(a)
  })

  it('focusedPane 은 포커스가 있는 pane 이다', () => {
    const ws = opened(1)
    ws.split('down')
    expect(focusedPane(selected(ws)).key).toBe(selected(ws).focused)
  })

  it('splitFrom 은 선택되지 않은 cell 의 pane 도 나누고, 포커스와 선택은 그대로 둔다', () => {
    const ws = opened(2)
    const [first, second] = keys(ws)
    const from = ws.cells()[0].panes[0].key
    const pane = ws.splitFrom(from, 'down', { startDir: '/x', command: ['ls', '-l'] })
    const w = ws.cells().find((w) => w.key === first)!
    expect(w.layout).toEqual({ split: 'down', first: { pane: from }, second: { pane } })
    expect(w.panes.at(-1)).toEqual({
      key: pane,
      id: expect.stringMatching(/^n-/),
      ptyId: expect.any(String),
      startDir: '/x',
      cwd: '/x',
      command: ['ls', '-l']
    })
    expect(w.focused).toBe(from)
    expect(ws.selectedKey.value).toBe(second)
  })

  it('splitFrom 은 포커스가 없는 pane 을 나눈다', () => {
    const ws = opened(1)
    const a = selected(ws).focused
    ws.split('right')
    const b = selected(ws).focused
    ws.splitFrom(a, 'down', {})
    expect(selected(ws).layout).toEqual({
      split: 'right',
      first: { split: 'down', first: { pane: a }, second: { pane: expect.any(Number) } },
      second: { pane: b }
    })
    expect(selected(ws).focused).toBe(b)
  })

  it('pty id 로 어느 cell 의 pane 이든 찾는다', () => {
    const ws = opened(2)
    const hidden = ws.cells()[0].panes[0]
    expect(ws.paneByPty(hidden.ptyId)?.key).toBe(hidden.key)
    expect(ws.paneByPty('p-00000000')).toBeUndefined()
  })

  it('main 이 가리킨 pane 을 pane id 로도 pty id 로도 어느 cell 에서든 찾고, 가리킨 것을 서로 바꿔 보지 않는다', () => {
    const ws = opened(2)
    const hidden = ws.cells()[0].panes[0]
    expect(ws.paneOf({ pane: hidden.id })?.key).toBe(hidden.key)
    expect(ws.paneOf({ pty: hidden.ptyId })?.key).toBe(hidden.key)
    expect(ws.paneOf({ pane: hidden.ptyId })).toBeUndefined()
    expect(ws.paneOf({ pty: hidden.id })).toBeUndefined()
    expect(ws.paneOf({ pane: 'n-00000000' })).toBeUndefined()
    expect(ws.paneOf({ pty: 'p-00000000' })).toBeUndefined()
  })

  it('cell id 로 어느 workspace 의 cell 이든 찾는다', () => {
    const ws = opened(2)
    const [hidden, shown] = ws.cells()
    expect(ws.cellById(hidden.id)?.key).toBe(hidden.key)
    expect(ws.cellById(shown.id)?.key).toBe(shown.key)
    expect(ws.cellById('c-00000000')).toBeUndefined()
  })

  describe('locate', () => {
    it('pane 의 pty 면 그 pane 과 cell·workspace 를 찾는다', () => {
      const ws = opened(2)
      ws.split('right')
      const [w] = ws.list.value
      const c = w.cells[0]
      const p = c.panes[0]
      expect(ws.locate(p.ptyId)).toEqual({ workspace: w.key, cell: c.key, pane: p.key })
    })

    it('pane 의 pty 가 아니면 job 이 든 cell 을 찾고 pane 은 없다', () => {
      const ws = opened(2)
      const [w] = ws.list.value
      const c = w.cells[0]
      expect(ws.locate('p-00000000', c.id)).toEqual({
        workspace: w.key,
        cell: c.key,
        pane: undefined
      })
    })

    it('pane 도 job 의 cell 도 없으면 찾지 못한다', () => {
      const ws = opened(1)
      expect(ws.locate('p-00000000')).toBeUndefined()
      expect(ws.locate('p-00000000', 'c-00000000')).toBeUndefined()
    })
  })

  it('선택된 cell 이 없으면 split·moveFocus 는 아무것도 바꾸지 않는다', () => {
    const ws = createWorkspaces()
    ws.split('right')
    ws.moveFocus('left')
    expect(ws.cells()).toEqual([])
  })

  it('보이지 않는 cell 의 pane 에 포커스를 주어도 선택은 그대로다', () => {
    const ws = opened(2)
    const [first, second] = keys(ws)
    const hidden = ws.cells()[0].panes[0].key
    ws.focusPane(hidden)
    expect(ws.selectedKey.value).toBe(second)
    expect(ws.cells().find((w) => w.key === first)!.focused).toBe(hidden)
  })

  it('step 은 다음·이전 cell 을 주고, 끝에서는 반대쪽 끝으로 돈다', () => {
    const ws = opened(3)
    const [a, b, c] = keys(ws)
    ws.select(a)
    expect(ws.step(1)).toBe(b)
    expect(ws.step(-1)).toBe(c)
    ws.select(c)
    expect(ws.step(1)).toBe(a)
  })

  it('cell 이 하나면 step 은 그것을 준다', () => {
    const ws = opened(1)
    expect(ws.step(1)).toBe(keys(ws)[0])
    expect(ws.step(-1)).toBe(keys(ws)[0])
  })

  it('cell 이 없으면 step 은 아무것도 주지 않는다', () => {
    expect(createWorkspaces().step(1)).toBeUndefined()
  })

  it('orderedPanes 는 연 순서가 아니라 나눈 배치 순서로 pane 을 준다', () => {
    const ws = opened(1)
    const p1 = selected(ws).focused
    ws.split('right')
    const p2 = selected(ws).focused
    ws.focusPane(p1)
    ws.split('down')
    const p3 = selected(ws).focused
    // 왼쪽 column 에 p1 위 · p3 아래, 오른쪽 column 에 p2 다.
    expect(orderedPanes(selected(ws)).map((p) => p.key)).toEqual([p1, p3, p2])
  })

  it('stepPane 은 선택된 cell 안에서 나눈 배치 순서로 포커스를 옮기고 선택은 그대로 둔다', () => {
    const ws = opened(2)
    const cell = keys(ws)[1]
    const p1 = selected(ws).focused
    ws.split('right')
    const p2 = selected(ws).focused
    ws.focusPane(p1)
    ws.split('down')
    const p3 = selected(ws).focused
    ws.focusPane(p1)
    // 왼쪽 column 에 p1 위 · p3 아래, 오른쪽 column 에 p2 라 배치 순서는 p1 → p3 → p2 다.
    expect(ws.stepPane(1)).toBe(cell)
    expect(selected(ws).focused).toBe(p3)
    expect(ws.stepPane(1)).toBe(cell)
    expect(selected(ws).focused).toBe(p2)
    expect(ws.stepPane(-1)).toBe(cell)
    expect(selected(ws).focused).toBe(p3)
    expect(ws.selectedKey.value).toBe(cell)
  })

  it('stepPane 이 다른 cell 로 넘어가면 그 cell 의 배치 순서 처음·끝 pane 에 포커스를 준다', () => {
    const ws = createWorkspaces()
    // 왼쪽 column 에 1 위 · 3 아래, 오른쪽 column 에 2 인 cell 을 연다. 처음 pane 은 1 이다.
    const threePanes = (): [number, number, number] => {
      ws.openCell()
      const p1 = selected(ws).focused
      ws.split('right')
      const p2 = selected(ws).focused
      ws.focusPane(p1)
      ws.split('down')
      return [p1, p2, selected(ws).focused]
    }
    ws.open()
    const [b1, b2, b3] = threePanes()
    ws.closePane(b1)
    const [, c2] = threePanes()
    ws.openCell()
    const [a, b, c, d] = ws.cells()
    // b 는 b3 | b2 라 배치 순서는 b3 → b2, 연 순서는 b2 → b3 다.
    expect(b.panes.map((p) => p.key)).toEqual([b2, b3])

    ws.select(a.key)
    ws.select(ws.stepPane(1)!)
    expect([ws.selectedKey.value, selected(ws).focused]).toEqual([b.key, b3])
    // c 의 배치 순서는 1 → 3 → 2 라 마지막은 아래 pane 3 이 아니라 오른쪽 column 의 2 다.
    ws.select(d.key)
    ws.select(ws.stepPane(-1)!)
    expect([ws.selectedKey.value, selected(ws).focused]).toEqual([c.key, c2])
  })

  it('stepPane 은 cell 의 끝을 넘으면 다음 cell 의 첫 pane, 이전 cell 의 마지막 pane 으로 가고 끝에서는 반대쪽 끝으로 돈다', () => {
    const ws = createWorkspaces()
    ws.open()
    ws.openCell()
    ws.split('right')
    ws.open()
    ws.split('down')
    const [a, b, c] = ws.cells()
    const [b1, b2] = b.panes.map((p) => p.key)
    const [c1, c2] = c.panes.map((p) => p.key)
    const a1 = a.panes[0].key
    expect(ws.list.value).toHaveLength(2)

    expect(ws.stepPane(1)).toBe(a.key)
    expect(a.focused).toBe(a1)
    ws.select(a.key)
    ws.select(ws.stepPane(1)!)
    expect([ws.selectedKey.value, selected(ws).focused]).toEqual([b.key, b1])
    ws.select(ws.stepPane(1)!)
    expect([ws.selectedKey.value, selected(ws).focused]).toEqual([b.key, b2])
    ws.select(ws.stepPane(1)!)
    expect([ws.selectedKey.value, selected(ws).focused]).toEqual([c.key, c1])
    ws.select(ws.stepPane(-1)!)
    expect([ws.selectedKey.value, selected(ws).focused]).toEqual([b.key, b2])
    ws.select(a.key)
    ws.select(ws.stepPane(-1)!)
    expect([ws.selectedKey.value, selected(ws).focused]).toEqual([c.key, c2])
  })

  it('cell 이 하나면 stepPane 은 그 cell 안에서 끝에서 반대쪽 끝으로 돈다', () => {
    const ws = opened(1)
    const a = selected(ws).focused
    ws.split('right')
    const b = selected(ws).focused
    expect(ws.stepPane(1)).toBe(keys(ws)[0])
    expect(selected(ws).focused).toBe(a)
    expect(ws.stepPane(-1)).toBe(keys(ws)[0])
    expect(selected(ws).focused).toBe(b)
  })

  it('pane 이 하나인 cell 하나뿐이면 stepPane 은 포커스를 그대로 두고, cell 이 없으면 아무것도 주지 않는다', () => {
    const ws = opened(1)
    const a = selected(ws).focused
    expect(ws.stepPane(1)).toBe(keys(ws)[0])
    expect(selected(ws).focused).toBe(a)
    expect(createWorkspaces().stepPane(1)).toBeUndefined()
  })
})

describe('openCellFrom', () => {
  const idOf = (ws: Workspaces, key: number | undefined) =>
    ws.cells().find((c) => c.key === key)?.id

  function spawn(
    ws: Workspaces,
    from: number | undefined,
    init = {},
    place?: { cell: number; before: boolean }
  ): number | undefined {
    const pane = ws.openCellFrom(
      idOf(ws, from),
      init,
      place && { cell: idOf(ws, place.cell) ?? 'c-gone', before: place.before }
    )
    return ws.cells().find((w) => w.panes.some((p) => p.key === pane))?.key
  }

  it('부른 cell 바로 뒤에 pane 하나로 넣고, 선택과 포커스는 그대로다', () => {
    const ws = opened(3)
    const [w0, w1, w2] = keys(ws)
    ws.split('right')
    const before = { selected: ws.selectedKey.value, focused: selected(ws).focused }
    const a = spawn(ws, w0, { startDir: '/s', command: ['x'] })
    expect(keys(ws)).toEqual([w0, a, w1, w2])
    expect(ws.selectedKey.value).toBe(before.selected)
    expect(selected(ws).focused).toBe(before.focused)
    const added = ws.cells()[1]
    expect(added.panes).toHaveLength(1)
    expect(added.focused).toBe(added.panes[0].key)
    expect(added.panes[0]).toMatchObject({ startDir: '/s', command: ['x'] })
    expect(added.id).toMatch(/^c-[0-9a-f]{8}$/)
    expect(ws.list.value).toHaveLength(3)
    expect(ws.list.value[0].cells.map((c) => c.key)).toEqual([w0, a])
  })

  it('같은 cell 에서 여러 번 띄우면 늘 부른 cell 바로 뒤라, 나중에 띄운 것이 앞에 놓인다', () => {
    const ws = opened(2)
    const [d, e] = keys(ws)
    const a = spawn(ws, d)
    const b = spawn(ws, d)
    const c = spawn(ws, d)
    expect(keys(ws)).toEqual([d, c, b, a, e])
  })

  it('띄운 cell 이 다시 띄운 것은 그 cell 바로 뒤에 놓인다', () => {
    const ws = opened(1)
    const [d] = keys(ws)
    const a = spawn(ws, d)
    const b = spawn(ws, d)
    const a1 = spawn(ws, a)
    expect(keys(ws)).toEqual([d, b, a, a1])
  })

  describe('place', () => {
    function arranged() {
      const ws = opened(2)
      const [d, o] = keys(ws)
      const y = spawn(ws, d)!
      const x = spawn(ws, d)!
      return { ws, d, x, y, o }
    }
    const after = (cell: number) => ({ cell, before: false })
    const before = (cell: number) => ({ cell, before: true })

    it('가리킨 cell 바로 뒤나 바로 앞에 넣고, 선택은 그대로다', () => {
      const { ws, d, x, y, o } = arranged()
      ws.select(d)
      const a = spawn(ws, d, {}, after(x))
      expect(keys(ws)).toEqual([d, x, a, y, o])
      const b = spawn(ws, d, {}, before(x))
      expect(keys(ws)).toEqual([d, b, x, a, y, o])
      const first = spawn(ws, x, {}, before(d))
      expect(keys(ws)[0]).toBe(first)
      expect(ws.selectedKey.value).toBe(d)
    })

    it('background 여도 가리킨 자리에 넣는다', () => {
      const { ws, d, x, y, o } = arranged()
      const id = (key: number) => idOf(ws, key)!
      const pane = ws.openCellFrom(id(d), {}, { cell: id(x), before: true }, true) as number
      const added = ws.cells()[1]
      expect(keys(ws)).toEqual([d, added.key, x, y, o])
      expect(added.layout).toBeNull()
      expect(ws.pane(pane)?.background).toBe(true)
    })

    it('부른 cell 자신의 뒤를 가리키면 옵션이 없을 때와 같다', () => {
      const { ws, d, x } = arranged()
      const a = spawn(ws, d, {}, after(d))
      expect(keys(ws).slice(0, 3)).toEqual([d, a, x])
    })

    it('가리킨 cell 이 다른 workspace 에 있거나, 부른 cell 이나 가리킨 cell 을 모르면 넣지 않는다', () => {
      const { ws, d, o } = arranged()
      const was = keys(ws)
      expect(spawn(ws, d, {}, after(o))).toBeUndefined()
      expect(spawn(ws, o, {}, before(d))).toBeUndefined()
      expect(spawn(ws, undefined, {}, after(d))).toBeUndefined()
      expect(spawn(ws, -1, {}, after(d))).toBeUndefined()
      expect(spawn(ws, d, {}, after(-1))).toBeUndefined()
      expect(keys(ws)).toEqual(was)
    })

    it('넣지 않을 때는 부른 cell 을 모르는지, 가리킨 cell 이 없는지, 다른 workspace 에 있는지를 돌려준다', () => {
      const { ws, d, o } = arranged()
      const id = (key: number) => idOf(ws, key)!
      expect(ws.openCellFrom(undefined, {}, { cell: id(d), before: false })).toBe('no_caller')
      expect(ws.openCellFrom('c-gone', {}, { cell: 'c-gone2', before: false })).toBe('no_caller')
      expect(ws.openCellFrom(id(d), {}, { cell: 'c-gone', before: false })).toBe('no_cell')
      expect(ws.openCellFrom(id(d), {}, { cell: id(o), before: true })).toBe('other_workspace')
    })

    it('옮긴 뒤에는 옮긴 자리를 기준으로 넣는다', () => {
      const { ws, d, x, y, o } = arranged()
      ws.moveCell(y, { workspace: wsKeys(ws)[0], index: 0 })
      const a = spawn(ws, d, {}, after(y))
      expect(keys(ws)).toEqual([y, a, d, x, o])
    })
  })

  it('부른 cell 이 없거나 목록에 없으면 새 workspace 를 목록 끝에 만들고 선택은 그대로다', () => {
    const ws = opened(2)
    const [w0, w1] = keys(ws)
    ws.select(w0)
    const a = spawn(ws, undefined)
    const b = ws.openCellFrom('c-gone', {})
    expect(keys(ws).slice(0, 3)).toEqual([w0, w1, a])
    expect(ws.cells()[3].panes[0].key).toBe(b)
    expect(ws.list.value.map((w) => w.cells.length)).toEqual([1, 1, 1, 1])
    expect(ws.selectedKey.value).toBe(w0)
  })

  it('background 면 pane 이 background 인 cell 을 넣고, 선택·포커스는 그대로이며, 꺼내면 그 pane 하나가 배치가 된다', () => {
    const ws = opened(2)
    const [d, e] = keys(ws)
    ws.select(e)
    const before = selected(ws).focused
    const pane = ws.openCellFrom(idOf(ws, d), { startDir: '/s' }, undefined, true) as number
    const added = ws.cells()[1]
    expect(keys(ws)).toEqual([d, added.key, e])
    expect(added).toMatchObject({ layout: null, focused: pane })
    expect(added).not.toHaveProperty('home')
    expect(ws.pane(pane)).toMatchObject({ background: true, startDir: '/s' })
    expect(ws.selectedKey.value).toBe(e)
    expect(selected(ws).focused).toBe(before)

    expect(ws.bringBack(pane)).toBe(true)
    expect(ws.cells()[1]).toMatchObject({ layout: { pane }, focused: pane })
    expect(ws.pane(pane)).not.toHaveProperty('background')
    expect(ws.selectedKey.value).toBe(e)
  })

  it('background 로 넣은 cell 은 다시 띄워도 background 로 남고, 부른 cell 을 모르면 새 workspace 에 background 로 넣는다', () => {
    const ws = opened(1)
    const [d] = keys(ws)
    spawn(ws, d)
    ws.openCellFrom(idOf(ws, d), {}, undefined, true)
    ws.openCellFrom(undefined, {}, undefined, true)
    const to = restarted(ws)
    expect(to.list.value.map((w) => w.cells.length)).toEqual([3, 1])
    expect(to.cells().map((c) => c.layout === null)).toEqual([false, true, false, true])
    expect(to.cells().map((c) => c.panes.every((p) => p.background))).toEqual([
      false,
      true,
      false,
      true
    ])
    expect(to.selectedKey.value).toBe(to.cells()[0].key)
  })

  it('⌘N 으로 연 workspace 는 부른 cell 의 workspace 에 들지 않는다', () => {
    const ws = opened(1)
    const [d] = keys(ws)
    const a = spawn(ws, d)
    ws.open()
    const e = keys(ws).at(-1)!
    const b = spawn(ws, d)
    expect(keys(ws)).toEqual([d, b, a, e])
    expect(ws.list.value.map((w) => w.cells.length)).toEqual([3, 1])
  })

  it('옛 빌드가 openedBy 를 쓴 화면을 되살려도 부른 cell 바로 뒤에 넣고, 다음 snapshot 에 openedBy 가 없다', () => {
    const from = opened(1)
    const [d] = keys(from)
    const a = spawn(from, d)
    const old = {
      ...from.snapshot(),
      sidebar: { open: true, width: 282, folded: [] },
      viewMode: 'single'
    }
    Object.assign(old.workspaces[0].cells[1], { openedBy: d })
    const ws = createWorkspaces()
    ws.restore(...full(parseScreen(old)!))
    const b = spawn(ws, d)
    expect(keys(ws)).toEqual([d, b, a])
    expect(JSON.stringify(ws.snapshot())).not.toContain('openedBy')
  })
})

describe('moveCell·moveWorkspace', () => {
  /** workspace 셋에 cell 을 [2, 1, 2] 개씩 둔다. */
  function arranged() {
    const ws = opened(3)
    ws.select(ws.cells()[0].key)
    ws.openCell()
    ws.select(ws.cells()[3].key)
    ws.openCell()
    return ws
  }
  const shape = (ws: Workspaces) => ws.list.value.map((w) => w.cells.map((c) => c.key))

  it('같은 workspace 안에서 뒤로·앞으로 옮기고, 자리는 옮기기 전 목록의 틈으로 센다', () => {
    const ws = opened(1)
    for (let i = 0; i < 3; i++) ws.openCell()
    const [a, b, c, d] = keys(ws)
    const w = wsKeys(ws)[0]
    ws.moveCell(a, { workspace: w, index: 3 })
    expect(keys(ws)).toEqual([b, c, a, d])
    ws.moveCell(d, { workspace: w, index: 0 })
    expect(keys(ws)).toEqual([d, b, c, a])
    ws.moveCell(b, { workspace: w, index: 4 })
    expect(keys(ws)).toEqual([d, c, a, b])
  })

  it('제자리 앞뒤의 틈으로 옮기면 순서가 그대로다', () => {
    const ws = opened(1)
    ws.openCell()
    ws.openCell()
    const before = keys(ws)
    const w = wsKeys(ws)[0]
    ws.moveCell(before[1], { workspace: w, index: 1 })
    ws.moveCell(before[1], { workspace: w, index: 2 })
    expect(keys(ws)).toEqual(before)
  })

  it('다른 workspace 의 앞·가운데·끝으로 옮긴다', () => {
    const ws = arranged()
    const [[a, b], [c], [d, e]] = shape(ws)
    const [w0, , w2] = wsKeys(ws)
    ws.moveCell(c, { workspace: w2, index: 1 })
    expect(shape(ws)).toEqual([
      [a, b],
      [d, c, e]
    ])
    ws.moveCell(e, { workspace: w0, index: 0 })
    ws.moveCell(d, { workspace: w0, index: 3 })
    expect(shape(ws)).toEqual([[e, a, b, d], [c]])
  })

  it('마지막 cell 이 빠진 workspace 는 닫히고, 남은 workspace 의 id 는 그대로다', () => {
    const ws = arranged()
    const [[a, b], [c], [d, e]] = shape(ws)
    const ids = ws.list.value.map((w) => w.id)
    ws.moveCell(c, { workspace: wsKeys(ws)[2], index: 0 })
    expect(shape(ws)).toEqual([
      [a, b],
      [c, d, e]
    ])
    expect(ws.list.value.map((w) => w.id)).toEqual([ids[0], ids[2]])
  })

  it("'new' 는 선택한 cell 이 앞 workspace 에 있어도 그 cell 하나로 된 workspace 를 목록 끝에 새 id 로 만든다", () => {
    const ws = arranged()
    const [[a, b], [c], [d, e]] = shape(ws)
    const ids = ws.list.value.map((w) => w.id)
    ws.select(b)
    ws.moveCell(a, 'new')
    expect(shape(ws)).toEqual([[b], [c], [d, e], [a]])
    expect(ws.list.value.slice(0, 3).map((w) => w.id)).toEqual(ids)
    expect(ws.list.value[3].id).toMatch(/^w-[0-9a-f]{8}$/)
    expect(ids).not.toContain(ws.list.value[3].id)
  })

  it("혼자인 cell 을 'new' 로 옮기면 그 workspace 를 id 그대로 목록 끝으로 옮긴다", () => {
    const ws = arranged()
    const [[a, b], [c], [d, e]] = shape(ws)
    const id = ws.list.value[1].id
    ws.moveCell(c, 'new')
    expect(shape(ws)).toEqual([[a, b], [d, e], [c]])
    expect(ws.list.value[2].id).toBe(id)
  })

  it('옮겨도 선택·포커스는 그대로이고, step 은 옮긴 순서를 따른다', () => {
    const ws = arranged()
    const [[a, b], [c], [d, e]] = shape(ws)
    ws.select(b)
    ws.split('right')
    const focused = selected(ws).focused
    ws.moveCell(b, { workspace: wsKeys(ws)[2], index: 2 })
    expect(ws.selectedKey.value).toBe(b)
    expect(selected(ws).focused).toBe(focused)
    expect(keys(ws)).toEqual([a, c, d, e, b])
    expect(ws.step(1)).toBe(a)
    expect(ws.step(-1)).toBe(e)
  })

  it('옮긴 순서는 snapshot 에 실리고 되살려도 남는다', () => {
    const ws = arranged()
    const [[a]] = shape(ws)
    ws.moveCell(a, { workspace: wsKeys(ws)[2], index: 1 })
    ws.moveWorkspace(wsKeys(ws)[2], 0)
    expect(shape(restarted(ws))).toEqual(shape(ws))
    expect(shape(ws)[0]).toContain(a)
  })

  it('moveWorkspace 는 workspace 를 뒤로·앞으로·끝으로 옮기고, 제자리 앞뒤의 틈이면 그대로다', () => {
    const ws = opened(4)
    const [p, q, r, s] = wsKeys(ws)
    ws.moveWorkspace(p, 2)
    expect(wsKeys(ws)).toEqual([q, p, r, s])
    ws.moveWorkspace(s, 0)
    expect(wsKeys(ws)).toEqual([s, q, p, r])
    ws.moveWorkspace(s, 4)
    expect(wsKeys(ws)).toEqual([q, p, r, s])
    ws.moveWorkspace(p, 1)
    ws.moveWorkspace(p, 2)
    expect(wsKeys(ws)).toEqual([q, p, r, s])
  })

  it('없는 cell·workspace 를 옮기거나 없는 workspace 로 옮기면 아무것도 바뀌지 않는다', () => {
    const ws = arranged()
    const before = shape(ws)
    ws.moveCell(9999, 'new')
    ws.moveCell(9999, { workspace: wsKeys(ws)[0], index: 0 })
    ws.moveCell(before[0][0], { workspace: 9999, index: 0 })
    ws.moveWorkspace(9999, 0)
    expect(shape(ws)).toEqual(before)
  })

  it('혼자인 cell 을 제 workspace 의 어느 자리로 옮겨도 cell 과 workspace 가 그대로 남는다', () => {
    const ws = arranged()
    const before = shape(ws)
    const [, [c]] = before
    const w = wsKeys(ws)[1]
    for (const index of [0, 1, 2]) ws.moveCell(c, { workspace: w, index })
    expect(shape(ws)).toEqual(before)
    expect(ws.workspaceOf(c)?.key).toBe(w)
  })

  it('pane 이 여럿인 cell 을 다른 workspace 로 옮겨도 pane·배치·포커스된 pane 이 그대로다', () => {
    const ws = arranged()
    const [[a]] = shape(ws)
    ws.select(a)
    ws.split('right')
    ws.split('down')
    const before = JSON.parse(JSON.stringify(selected(ws)))
    ws.moveCell(a, { workspace: wsKeys(ws)[2], index: 2 })
    expect(JSON.parse(JSON.stringify(ws.cells().find((c) => c.key === a)))).toEqual(before)
  })
})

describe('rename', () => {
  it('앞뒤 공백을 잘라 이름으로 두고, 다른 workspace 는 건드리지 않는다', () => {
    const ws = opened(2)
    const [a, b] = wsKeys(ws)
    ws.rename(b, '  리뷰 ')
    expect(ws.list.value.map((w) => w.name)).toEqual([undefined, '리뷰'])
    ws.rename(a, 'd-0')
    expect(ws.list.value.map((w) => w.name)).toEqual(['d-0', '리뷰'])
  })

  it('비우거나 공백만 남기면 이름을 지운다', () => {
    const ws = opened(1)
    const [a] = wsKeys(ws)
    ws.rename(a, '리뷰')
    ws.rename(a, '   ')
    expect(ws.list.value[0]).not.toHaveProperty('name')
    ws.rename(a, '리뷰')
    ws.rename(a, '')
    expect(ws.list.value[0]).not.toHaveProperty('name')
  })

  it('cd 해도 바꾼 이름은 그대로다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open('/d-0')
    ws.rename(wsKeys(ws)[0], '리뷰')
    src.set(ws, selected(ws).panes[0].ptyId, { cwd: '/elsewhere', cwdReports: 1 })
    expect(selected(ws).panes[0].cwd).toBe('/elsewhere')
    expect(ws.list.value[0].name).toBe('리뷰')
  })

  it('cell 하나뿐인 workspace 를 새 workspace 로 옮겨도 이름은 그대로고, 떼어 낸 cell 의 새 workspace 는 이름이 없다', () => {
    const ws = opened(1)
    ws.openCell('/d-1')
    const [a] = wsKeys(ws)
    ws.rename(a, '리뷰')
    ws.moveCell(ws.cells()[1].key, 'new')
    expect(ws.list.value.map((w) => w.name)).toEqual(['리뷰', undefined])
  })

  it('없는 workspace 면 아무것도 하지 않는다', () => {
    const ws = opened(1)
    ws.rename(999, '리뷰')
    expect(ws.list.value[0]).not.toHaveProperty('name')
  })
})

describe('workspace keep', () => {
  const kept = (ws: Workspaces) => ws.list.value.map((w) => w.kept ?? false)

  it('toggleKeep 은 keep 을 켜거나 꺼도 workspace 를 제자리에 둔다', () => {
    const ws = opened(4)
    const [a, b, c, d] = wsKeys(ws)
    ws.toggleKeep(c)
    ws.toggleKeep(a)
    expect(wsKeys(ws)).toEqual([a, b, c, d])
    expect(kept(ws)).toEqual([true, false, true, false])
    ws.toggleKeep(c)
    expect(wsKeys(ws)).toEqual([a, b, c, d])
    expect(ws.list.value[2]).not.toHaveProperty('kept')
  })

  it('새 workspace 는 keep 과 상관없이 목록 끝에 온다', () => {
    const ws = opened(2)
    const [a, b] = wsKeys(ws)
    ws.toggleKeep(b)
    ws.open('/new')
    expect(wsKeys(ws).slice(0, 2)).toEqual([a, b])
    expect(ws.list.value[2].cells[0].panes[0].startDir).toBe('/new')
  })

  it('keep 을 켠 workspace 는 마지막 cell 을 닫아도 keep 을 켤 때의 dir 로 남고, 선택은 다른 workspace 로 간다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open('/d-0')
    ws.open('/d-1')
    const [a, b] = wsKeys(ws)
    ws.toggleKeep(b)
    const cell = selected(ws)
    src.set(ws, cell.panes[0].ptyId, { cwd: '/moved', cwdReports: 1 })
    shut(ws, cell.key)
    expect(wsKeys(ws)).toEqual([a, b])
    expect(ws.list.value[1]).toMatchObject({ kept: true, dir: '/d-1', cells: [] })
    expect(selected(ws).key).toBe(ws.list.value[0].cells[0].key)
  })

  it('keep 을 켜면 그때의 자동 이름과 dir 로 굳히고, 첫 pane 이 cd 하거나 cell 을 닫아도 바뀌지 않는다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open('/d-0')
    const [a] = wsKeys(ws)
    const cell = selected(ws)
    ws.setSpawnedDir(cell.panes[0].key, '/home')
    ws.toggleKeep(a)
    expect(ws.list.value[0]).toMatchObject({ name: 'home', dir: '/home' })
    src.set(ws, cell.panes[0].ptyId, { cwd: '/home/sub', cwdReports: 1 })
    src.drop(ws, cell.panes[0].ptyId)
    expect(cell.panes[0].cwd).toBe('/home/sub')
    expect(ws.list.value[0].dir).toBe('/home')
    shut(ws, cell.key)
    expect(ws.list.value[0]).toMatchObject({ kept: true, name: 'home', dir: '/home', cells: [] })
  })

  it('셸이 디렉토리를 알리기 전에 keep 을 켠 workspace 는 처음 알린 디렉토리를 dir 로 정하고, 그 뒤로는 따라가지 않는다', () => {
    const ws = createWorkspaces()
    ws.open()
    const p = selected(ws).panes[0]
    ws.toggleKeep(wsKeys(ws)[0])
    expect(ws.list.value[0].dir).toBeUndefined()
    ws.setSpawnedDir(p.key, '/first')
    ws.setSpawnedDir(p.key, '/second')
    expect(ws.list.value[0].dir).toBe('/first')
  })

  it('셸이 디렉토리를 알리기 전에 켠 keep 은 이름도 처음 알린 디렉토리로 굳힌다', () => {
    const ws = createWorkspaces(undefined, undefined, { home: '/h' })
    ws.open()
    const p = selected(ws).panes[0]
    ws.toggleKeep(wsKeys(ws)[0])
    expect(ws.list.value[0]).not.toHaveProperty('name')
    ws.setSpawnedDir(p.key, '/h/proj')
    ws.setSpawnedDir(p.key, '/h/other')
    expect(ws.list.value[0]).toMatchObject({ name: 'proj', dir: '/h/proj' })
  })

  it('keep 을 켜 이름을 굳혀도 pane 줄이 쓰는 labelBase 는 그대로다', async () => {
    const ws = createWorkspaces(async () => ({ repo: 'ai-maru', branch: 'main', sub: '' }))
    ws.open('/r/ai-maru')
    await new Promise((r) => setTimeout(r))
    const before = labelBase(ws.list.value[0])
    expect(before?.git?.repo).toBe('ai-maru')
    ws.toggleKeep(wsKeys(ws)[0])
    expect(ws.list.value[0].name).toBe('ai-maru')
    expect(labelBase(ws.list.value[0])).toBe(before)
  })

  it('이름 없이 keep 을 켜 저장한 workspace 는 되살릴 때 그 빌드가 보이던 이름으로 굳힌다', () => {
    const from = createWorkspaces()
    from.open('/mono')
    const saved = from.snapshot()
    Object.assign(saved.workspaces[0], { kept: true, dir: '/mono' })
    Object.assign(saved.workspaces[0].cells[0].panes[0], {
      cwd: '/mono/ai-maru',
      git: { repo: 'ai-maru', sub: '' }
    })
    const to = createWorkspaces()
    to.restore(...full(saved))
    expect(to.list.value[0]).toMatchObject({ name: 'mono', dir: '/mono' })
  })

  it('keep 을 켤 때 붙인 이름은 그대로 두고, keep 을 꺼도 굳힌 이름과 dir 은 남는다', () => {
    const ws = opened(1)
    const [a] = wsKeys(ws)
    ws.rename(a, 'atlas')
    ws.toggleKeep(a)
    expect(ws.list.value[0]).toMatchObject({ name: 'atlas', dir: '/d-0' })
    ws.toggleKeep(a)
    expect(ws.list.value[0]).toMatchObject({ name: 'atlas', dir: '/d-0' })
  })

  it('상태가 지워져 남긴 마지막 cwd 는 같은 pane 에 새 셸이 뜨면 셸이 뜬 디렉토리로 바뀐다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open('/d-0')
    const pane = () => firstPanes(ws)[0]
    ws.setSpawnedDir(pane().key, '/home')
    src.set(ws, pane().ptyId, { cwd: '/home/sub', cwdReports: 1 })
    src.drop(ws, pane().ptyId)
    expect(pane().cwd).toBe('/home/sub')
    ws.respawned(pane().key)
    expect(pane().cwd).toBe('/home')
  })

  it('keep 을 끈 workspace 는 마지막 cell 과 함께 닫히고 dir 을 적지 않는다', () => {
    const ws = opened(2)
    shut(ws, ws.cells()[1].key)
    expect(ws.list.value).toHaveLength(1)
    expect(ws.list.value[0]).not.toHaveProperty('dir')
  })

  it('keep 을 끄면 cell 이 없는 workspace 는 닫는다', () => {
    const ws = opened(2)
    const [a, b] = wsKeys(ws)
    ws.toggleKeep(a)
    shut(ws, ws.cells()[0].key)
    ws.toggleKeep(a)
    expect(wsKeys(ws)).toEqual([b])
  })

  it('cell 이 있는 workspace 의 keep 을 켜거나 끄면 되살릴 것을 돌려주지 않는다', () => {
    const ws = opened(2)
    const [a] = wsKeys(ws)
    expect(ws.toggleKeep(a)).toBeUndefined()
    expect(ws.toggleKeep(a)).toBeUndefined()
    expect(ws.toggleKeep(-1)).toBeUndefined()
  })

  it('cell 이 없는 keep 을 켠 workspace 의 keep 을 끄고 reinstate 하면 이름·dir 을 가진 채 원래 자리로 돌아온다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open('/d-0')
    ws.open('/d-1')
    ws.open('/d-2')
    const [a, b, c] = wsKeys(ws)
    ws.toggleKeep(a)
    ws.toggleKeep(b)
    ws.select(ws.list.value[1].cells[0].key)
    const cell = selected(ws)
    src.set(ws, cell.panes[0].ptyId, { cwd: '/d-1', cwdReports: 1 })
    ws.rename(b, 'atlas')
    shut(ws, cell.key)
    const before = JSON.parse(JSON.stringify(ws.list.value[1]))
    const removed = ws.toggleKeep(b)
    expect(removed?.at).toBe(1)
    expect(wsKeys(ws)).toEqual([a, c])
    ws.reinstate(removed!)
    expect(wsKeys(ws)).toEqual([a, b, c])
    expect(ws.list.value[1]).toEqual(before)
    expect(before).toMatchObject({ name: 'atlas', dir: '/d-1', kept: true })
  })

  it('cell 이 없는 workspace 의 keep 을 끄면 즐겨찾기와 함께 닫고, reinstate 하면 keep·즐겨찾기와 함께 돌아온다', () => {
    const ws = opened(2)
    const [a, b] = wsKeys(ws)
    const [x] = keys(ws)
    ws.toggleKeep(a)
    ws.toggleFavorite(x)
    shut(ws, x)
    const unkept = ws.toggleKeep(a)!
    expect(unkept).toMatchObject({ at: 0, favorites: ['/d-0'] })
    expect(wsKeys(ws)).toEqual([b])
    ws.reinstate(unkept)
    expect(wsKeys(ws)).toEqual([a, b])
    expect(ws.list.value[0]).toMatchObject({ kept: true, cells: [], favorites: ['/d-0'] })
  })

  it('cell 이 있는 workspace 의 keep 을 끄면 즐겨찾기만 지우고, reinstate 하면 제자리에서 keep·즐겨찾기를 되살린다', () => {
    const ws = opened(2)
    const [a, b] = wsKeys(ws)
    const [x] = keys(ws)
    ws.toggleKeep(a)
    ws.toggleFavorite(x)
    const unkept = ws.toggleKeep(a)!
    expect(unkept).toEqual({ workspace: expect.anything(), favorites: ['/d-0'] })
    expect(wsKeys(ws)).toEqual([a, b])
    expect(ws.list.value[0]).not.toHaveProperty('kept')
    expect(ws.list.value[0]).not.toHaveProperty('favorites')
    ws.reinstate(unkept)
    expect(wsKeys(ws)).toEqual([a, b])
    expect(ws.list.value[0]).toMatchObject({ kept: true, favorites: ['/d-0'] })
    expect(ws.list.value[0].cells.map((c) => c.key)).toEqual([x])
  })

  it('즐겨찾기만 지운 뒤 마지막 cell 을 닫아 workspace 가 닫혔으면 reinstate 가 목록 끝에 되살리고, keep 을 다시 켜 더한 즐겨찾기는 남긴다', () => {
    const ws = opened(2)
    const [a, b] = wsKeys(ws)
    const [x, y] = keys(ws)
    ws.toggleKeep(a)
    ws.toggleFavorite(x)
    const closed = ws.toggleKeep(a)!
    shut(ws, x)
    expect(wsKeys(ws)).toEqual([b])
    ws.reinstate(closed)
    expect(wsKeys(ws)).toEqual([b, a])
    expect(ws.list.value[1]).toMatchObject({ kept: true, favorites: ['/d-0'] })

    ws.toggleKeep(b)
    ws.toggleFavorite(y)
    const unkept = ws.toggleKeep(b)!
    ws.toggleKeep(b)
    ws.cells().find((c) => c.key === y)!.panes[0].cwd = '/new'
    ws.toggleFavorite(y)
    ws.reinstate(unkept)
    expect(ws.list.value[0]).toMatchObject({ kept: true, favorites: ['/d-1', '/new'] })
  })

  it('addCommand 는 keep 을 켠 workspace 에만 끝에 더하고 겹치면 그대로 두며, removeCommand 는 마지막 명령을 지우면 키를 없앤다', () => {
    const ws = opened(2)
    const [a, b] = wsKeys(ws)
    ws.addCommand(a, ',deploy')
    expect(ws.list.value[0]).not.toHaveProperty('commands')
    ws.toggleKeep(a)
    ws.addCommand(a, ',deploy')
    ws.addCommand(a, 'make dev')
    ws.addCommand(a, ',deploy')
    expect(ws.list.value[0].commands).toEqual([',deploy', 'make dev'])
    expect(ws.list.value[1]).not.toHaveProperty('commands')
    ws.removeCommand(b, ',deploy')
    ws.removeCommand(a, ',deploy')
    expect(ws.list.value[0].commands).toEqual(['make dev'])
    ws.removeCommand(a, 'make dev')
    expect(ws.list.value[0]).not.toHaveProperty('commands')
  })

  it('명령만 있는 workspace 의 keep 을 끄면 명령을 지워 돌려주고, keep 을 다시 켜 더한 명령과 합쳐 되살린다', () => {
    const ws = opened(1)
    const [a] = wsKeys(ws)
    ws.toggleKeep(a)
    ws.addCommand(a, ',deploy')
    const unkept = ws.toggleKeep(a)!
    expect(unkept).toEqual({ workspace: expect.anything(), commands: [',deploy'] })
    expect(ws.list.value[0]).not.toHaveProperty('commands')
    ws.toggleKeep(a)
    ws.addCommand(a, 'make dev')
    ws.addCommand(a, ',deploy')
    ws.reinstate(unkept)
    expect(ws.list.value[0].commands).toEqual([',deploy', 'make dev'])
  })

  it('cell 이 없는 workspace 의 keep 을 끄면 즐겨찾기·명령과 함께 닫고 reinstate 가 둘 다 되살린다', () => {
    const ws = opened(2)
    const [a, b] = wsKeys(ws)
    const [x] = keys(ws)
    ws.toggleKeep(a)
    ws.toggleFavorite(x)
    ws.addCommand(a, ',deploy')
    shut(ws, x)
    const unkept = ws.toggleKeep(a)!
    expect(unkept).toMatchObject({ at: 0, favorites: ['/d-0'], commands: [',deploy'] })
    expect(wsKeys(ws)).toEqual([b])
    ws.reinstate(unkept)
    expect(ws.list.value[0]).toMatchObject({ favorites: ['/d-0'], commands: [',deploy'] })
  })

  it('명령은 재시작 뒤에도 남는다', () => {
    const ws = opened(1)
    const [a] = wsKeys(ws)
    ws.toggleKeep(a)
    ws.addCommand(a, ',deploy')
    expect(restarted(ws).list.value[0].commands).toEqual([',deploy'])
  })

  it('openCell·split 은 cell 을 주면 선택한 cell 이 아니라 그 cell 에서 연다', () => {
    const ws = opened(2)
    const [x, y] = keys(ws)
    ws.select(y)
    ws.openCell('/w', { command: ['tool'], keep: true }, x)
    const w0 = ws.list.value[0]
    expect(w0.cells.map((c) => c.panes[0].startDir)).toEqual(['/d-0', '/w'])
    expect(w0.cells[1].panes[0]).toMatchObject({ command: ['tool'], keep: true })
    expect(ws.selected()!.key).toBe(w0.cells[1].key)
    ws.split('right', { startDir: '/s' }, x)
    expect(
      ws
        .cells()
        .find((c) => c.key === x)!
        .panes.map((p) => p.startDir)
    ).toEqual(['/d-0', '/s'])
    expect(ws.cells().find((c) => c.key === y)!.panes).toHaveLength(1)
  })

  it('reinstate 는 그 사이 목록이 줄었으면 끝에 두고, 이미 목록에 있으면 아무것도 하지 않는다', () => {
    const ws = opened(3)
    const [a, b, c] = wsKeys(ws)
    ws.toggleKeep(c)
    shut(ws, ws.list.value[2].cells[0].key)
    const removed = ws.toggleKeep(c)!
    expect(removed.at).toBe(2)
    shut(ws, ws.list.value[0].cells[0].key)
    expect(wsKeys(ws)).toEqual([b])
    ws.reinstate(removed)
    expect(wsKeys(ws)).toEqual([b, c])
    ws.reinstate(removed)
    expect(wsKeys(ws)).toEqual([b, c])
    expect(wsKeys(ws)).not.toContain(a)
  })

  it('step 은 cell 이 없는 workspace 를 건너뛴다', () => {
    const ws = opened(3)
    const [, b] = wsKeys(ws)
    const [x, , z] = keys(ws)
    ws.toggleKeep(b)
    shut(ws, ws.list.value[1].cells[0].key)
    ws.select(x)
    expect(ws.step(1)).toBe(z)
    expect(ws.step(-1)).toBe(z)
  })

  it('moveWorkspace 는 keep 과 상관없이 놓은 자리로 옮긴다', () => {
    const ws = opened(4)
    const [a, b, c, d] = wsKeys(ws)
    ws.toggleKeep(a)
    ws.toggleKeep(b)
    ws.moveWorkspace(a, 4)
    expect(wsKeys(ws)).toEqual([b, c, d, a])
    ws.moveWorkspace(d, 0)
    expect(wsKeys(ws)).toEqual([d, b, c, a])
  })

  it('discard 는 cell 이 없는 workspace 만 목록에서 뺀다', () => {
    const ws = opened(2)
    const [a, b] = wsKeys(ws)
    ws.toggleKeep(a)
    ws.discard(a)
    ws.discard(b)
    expect(wsKeys(ws)).toEqual([a, b])
    shut(ws, ws.list.value[0].cells[0].key)
    ws.discard(a)
    expect(wsKeys(ws)).toEqual([b])
  })

  it('keep 을 켠 workspace 의 하나뿐인 cell 을 새 workspace 로 옮기면 새 workspace 를 만들고 keep 을 켠 workspace 는 keep 을 켤 때의 dir 로 빈 채 남는다', () => {
    const ws = opened(2)
    const [a, b] = wsKeys(ws)
    const [x] = keys(ws)
    ws.toggleKeep(a)
    ws.moveCell(x, 'new')
    expect(wsKeys(ws).slice(0, 2)).toEqual([a, b])
    expect(ws.list.value[0]).toMatchObject({ cells: [], dir: '/d-0' })
    expect(ws.list.value[2].cells.map((c) => c.key)).toEqual([x])
    expect(ws.list.value[2]).not.toHaveProperty('kept')
  })

  it('cell 이 없는 keep 을 켠 workspace 로도 cell 을 옮길 수 있다', () => {
    const ws = opened(2)
    ws.openCell('/y')
    const [a] = wsKeys(ws)
    const [x, , y] = keys(ws)
    ws.toggleKeep(a)
    shut(ws, x)
    ws.moveCell(y, { workspace: a, index: 0 })
    expect(ws.list.value[0].cells.map((c) => c.key)).toEqual([y])
  })
})

describe('workspace dir', () => {
  it('첫 cell 의 첫 pane 의 셸이 뜬 디렉토리로 정하고, 요청한 디렉토리가 아니다', () => {
    const ws = createWorkspaces()
    ws.open('/gone')
    ws.setSpawnedDir(selected(ws).panes[0].key, '/home')
    expect(ws.list.value[0].dir).toBe('/home')
  })

  it('나눈 pane·다음 cell 의 셸은 dir 을 바꾸지 않고, 첫 pane 에 다시 뜬 셸은 바꾼다', () => {
    const ws = createWorkspaces()
    ws.open('/root')
    const first = selected(ws).panes[0].key
    ws.setSpawnedDir(first, '/root')
    ws.split('right')
    ws.setSpawnedDir(selected(ws).focused, '/other')
    ws.openCell('/next')
    ws.setSpawnedDir(selected(ws).panes[0].key, '/next')
    expect(ws.list.value[0].dir).toBe('/root')
    ws.setSpawnedDir(first, '/home')
    expect(ws.list.value[0].dir).toBe('/home')
  })

  it('keep 을 껐으면 첫 pane 이 cd 한 디렉토리를 dir 로 저장하고, keep 을 켠 뒤에는 따라가지 않는다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open('/root')
    const p = selected(ws).panes[0]
    ws.setSpawnedDir(p.key, '/root')
    src.set(ws, p.ptyId, { cwd: '/root/sub', cwdReports: 1 })
    src.set(ws, p.ptyId, { cwd: '/root/sub/app', cwdReports: 2 })
    expect(ws.snapshot().workspaces[0].dir).toBe('/root/sub/app')
    ws.toggleKeep(ws.list.value[0].key)
    src.set(ws, p.ptyId, { cwd: '/elsewhere', cwdReports: 3 })
    expect(ws.snapshot().workspaces[0].dir).toBe('/root/sub/app')
  })

  it('cell 을 새 workspace 로 옮기면 새 workspace 의 dir 은 그 cell 의 지금 cwd 다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open('/root')
    ws.openCell('/root')
    const c = selected(ws)
    src.set(ws, c.panes[0].ptyId, { cwd: '/elsewhere', cwdReports: 1 })
    ws.moveCell(c.key, 'new')
    expect(ws.list.value[1].dir).toBe('/elsewhere')
  })

  it('되살린 workspace 의 dir 도 첫 pane 이 옮긴 디렉토리를 따라간다', () => {
    const from = createWorkspaces()
    from.open('/h')
    const saved = from.snapshot()
    saved.workspaces[0].dir = '/h'
    const src = source()
    const to = createWorkspaces(undefined, src, { home: '/h' })
    to.restore(...full(saved))
    expect(to.list.value[0].dir).toBe('/h')
    src.set(to, selected(to).panes[0].ptyId, { cwd: '/h/proj', cwdReports: 1 })
    expect(to.list.value[0].dir).toBe('/h/proj')
  })

  it('cell 을 다 닫은 keep 을 켠 workspace 는 다시 열어 다른 디렉토리로 가도 dir 이 그대로다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src, { home: '/h' })
    ws.open()
    const p = selected(ws).panes[0]
    ws.setSpawnedDir(p.key, '/h')
    ws.toggleKeep(ws.list.value[0].key)
    ws.closePane(p.key)
    expect(ws.list.value[0]).toMatchObject({ dir: '/h', cells: [] })
    ws.openIn(ws.list.value[0].key, '/h')
    src.set(ws, selected(ws).panes[0].ptyId, { cwd: '/h/proj', cwdReports: 1 })
    expect(ws.list.value[0].dir).toBe('/h')
  })

  it('dir 이 없는 화면을 되살리면 첫 cell 의 첫 pane 의 cwd 로 채운다', () => {
    const from = createWorkspaces()
    from.open('/root')
    const saved = from.snapshot()
    saved.workspaces[0].cells[0].panes[0].cwd = '/root/sub'
    delete saved.workspaces[0].dir
    const to = createWorkspaces()
    to.restore(...full(saved))
    expect(to.list.value[0].dir).toBe('/root/sub')
  })

  it('workspaceDir 은 keep 을 껐으면 지금 첫 pane 의 cwd·셸을 띄운 디렉토리 순으로, keep 을 켰거나 cell 이 없으면 dir 이다', () => {
    const pane = (cwd?: string, startDir?: string) => ({ panes: [{ cwd, startDir }] })
    expect(workspaceDir({ dir: '/old', cells: [pane('/a', '/s'), pane('/b')] })).toBe('/a')
    expect(workspaceDir({ dir: '/old', cells: [pane(undefined, '/s')] })).toBe('/s')
    expect(workspaceDir({ dir: '/old', cells: [] })).toBe('/old')
    expect(workspaceDir({ kept: true, dir: '/old', cells: [pane('/a')] })).toBe('/old')
  })

  it('cell 순서를 바꾸면 workspaceDir 은 새 첫 cell 의 첫 pane 을 따른다', () => {
    const ws = opened(1)
    ws.openCell('/n-1')
    const [a, b] = keys(ws)
    ws.moveCell(b, { workspace: wsKeys(ws)[0], index: 0 })
    expect(keys(ws)).toEqual([b, a])
    expect(workspaceDir(ws.list.value[0])).toBe('/n-1')
  })
})

describe('즐겨찾기', () => {
  const stars = (ws: Workspaces, i = 0) =>
    ws.list.value[i].cells.map((c) => findFavorite(ws.list.value[i], c.panes[0].cwd) !== undefined)

  it('toggleFavorite 은 포커스된 pane 의 cwd 를 workspace 의 즐겨찾기에 넣고, cell·workspace 를 제자리에 둔다', () => {
    const ws = opened(1)
    ws.openCell('/n-1')
    ws.openCell('/n-2')
    ws.open('/other')
    const [w, other] = wsKeys(ws)
    const [a, b, c] = keys(ws)
    ws.toggleKeep(w)
    expect(ws.toggleFavorite(c)).toBe('ok')
    expect(ws.toggleFavorite(a)).toBe('ok')
    expect(wsKeys(ws)).toEqual([w, other])
    expect(keys(ws).slice(0, 3)).toEqual([a, b, c])
    expect(ws.list.value[0].favorites).toEqual(['/n-2', '/d-0'])
    expect(stars(ws)).toEqual([true, false, true])
  })

  it("keep 을 켜지 않은 workspace 에는 즐겨찾기를 넣지 않고 'not-kept' 다", () => {
    const ws = opened(1)
    expect(ws.toggleFavorite(keys(ws)[0])).toBe('not-kept')
    expect(ws.list.value[0]).not.toHaveProperty('favorites')
    expect(ws.list.value[0]).not.toHaveProperty('kept')
  })

  it('같은 디렉토리의 cell 은 함께 ★ 이고, 하나에서 빼면 함께 빠진다', () => {
    const ws = opened(1)
    ws.openCell('/p')
    ws.openCell('/p/')
    ws.openCell('/q')
    const [, b, c, d] = keys(ws)
    ws.toggleKeep(wsKeys(ws)[0])
    ws.toggleFavorite(b)
    ws.toggleFavorite(d)
    expect(stars(ws)).toEqual([false, true, true, true])
    ws.toggleFavorite(c)
    expect(ws.list.value[0].favorites).toEqual(['/q'])
    expect(stars(ws)).toEqual([false, false, false, true])
  })

  it('cd 한 cell 은 새 cwd 가 즐겨찾기에 있을 때 ★ 다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open('/d-0')
    ws.openCell('/p')
    const [a, p] = ws.list.value[0].cells
    ws.toggleKeep(ws.list.value[0].key)
    ws.toggleFavorite(p.key)
    expect(stars(ws)).toEqual([false, true])
    src.set(ws, a.panes[0].ptyId, { cwd: '/p', cwdReports: 1 })
    expect(stars(ws)).toEqual([true, true])
  })

  it("pane 의 cwd 를 모르면 'no-dir' 이고 아무것도 바꾸지 않는다", () => {
    const ws = createWorkspaces()
    ws.open()
    ws.toggleKeep(ws.list.value[0].key)
    expect(ws.toggleFavorite(ws.cells()[0].key)).toBe('no-dir')
    expect(ws.list.value[0]).not.toHaveProperty('favorites')
  })

  it('toggleFavorite 에 pane 을 주면 그 pane 의 cwd 를, 주지 않으면 포커스된 pane 의 cwd 를 넣거나 뺀다', () => {
    const src = source()
    const ws = createWorkspaces(undefined, src)
    ws.open('/d-0')
    ws.split('right')
    const c = selected(ws)
    const [first, second] = c.panes
    src.set(ws, second.ptyId, { cwd: '/right', cwdReports: 1 })
    expect(c.focused).toBe(second.key)
    ws.toggleKeep(ws.list.value[0].key)
    ws.toggleFavorite(c.key)
    expect(ws.list.value[0].favorites).toEqual(['/right'])
    ws.toggleFavorite(c.key, first.key)
    expect(ws.list.value[0].favorites).toEqual(['/right', '/d-0'])
    ws.toggleFavorite(c.key, second.key)
    expect(ws.list.value[0].favorites).toEqual(['/d-0'])
  })

  it('removeFavorite 는 같은 경로의 항목을 빼고, 마지막 즐겨찾기를 빼도 cell 이 없는 workspace 를 남긴다', () => {
    const ws = opened(2)
    const [, b] = wsKeys(ws)
    const [, y] = keys(ws)
    ws.toggleKeep(b)
    ws.toggleFavorite(y)
    shut(ws, y)
    ws.removeFavorite(b, '/d-1/')
    expect(ws.list.value[1]).toMatchObject({ key: b, kept: true, cells: [] })
    expect(ws.list.value[1]).not.toHaveProperty('favorites')
    ws.removeFavorite(999, '/d-0')
    expect(wsKeys(ws)).toHaveLength(2)
  })

  it('openIn 은 workspace 끝에 그 디렉토리의 셸 cell 을 열어 선택하고, 즐겨찾기 디렉토리면 ★ 다', () => {
    const ws = opened(2)
    const [w] = wsKeys(ws)
    const [a] = keys(ws)
    ws.toggleKeep(w)
    ws.toggleFavorite(a)
    ws.select(ws.list.value[1].cells[0].key)
    const key = ws.openIn(w, '/d-0/')!
    expect(ws.list.value[0].cells.map((c) => c.key)).toEqual([a, key])
    expect(ws.list.value[0].cells[1].panes[0]).toMatchObject({ startDir: '/d-0/' })
    expect(ws.list.value[0].cells[1].panes[0]).not.toHaveProperty('command')
    expect(selected(ws).key).toBe(key)
    expect(stars(ws)).toEqual([true, true])
    ws.openIn(w, '/other')
    expect(stars(ws)).toEqual([true, true, false])
    expect(ws.openIn(999, '/p')).toBeUndefined()
  })

  it('openIn 에 명령을 주면 그 명령의 pane 으로 연다', () => {
    const ws = opened(1)
    const key = ws.openIn(wsKeys(ws)[0], '/p', { command: ['claude'], keep: true })
    expect(ws.list.value[0].cells[1]).toMatchObject({ key })
    expect(ws.list.value[0].cells[1].panes[0]).toMatchObject({
      startDir: '/p',
      command: ['claude'],
      keep: true
    })
  })

  it('openIn 은 cell 이 없는 workspace 에도 cell 을 연다', () => {
    const ws = opened(2)
    const [a] = wsKeys(ws)
    const [x] = keys(ws)
    ws.toggleKeep(a)
    shut(ws, x)
    const key = ws.openIn(a, '/d-0')
    expect(ws.list.value[0].cells.map((c) => c.key)).toEqual([key])
  })

  it('다른 workspace 로 옮긴 cell 은 즐겨찾기를 가지고 가지 않고, 옮겨 간 workspace 의 즐겨찾기를 따른다', () => {
    const ws = opened(2)
    ws.openCell('/d-0')
    const [w1, w2] = wsKeys(ws)
    const [a, , y] = keys(ws)
    ws.toggleKeep(w1)
    ws.toggleFavorite(a)
    ws.moveCell(y, { workspace: w1, index: 1 })
    expect(ws.list.value[0].favorites).toEqual(['/d-0'])
    expect(stars(ws)).toEqual([true, true])
    ws.moveCell(a, { workspace: w2, index: 0 })
    expect(ws.list.value[1]).not.toHaveProperty('favorites')
    expect(stars(ws, 1)).toEqual([false, false])
  })

  it("keep 을 켠 workspace 의 하나뿐인 cell 을 'new' 로 옮기면 새 workspace 를 만들고 원래 workspace 는 빈 채로 남는다", () => {
    const ws = opened(2)
    const [a, b] = wsKeys(ws)
    const [x] = keys(ws)
    ws.toggleKeep(a)
    ws.toggleFavorite(x)
    ws.moveCell(x, 'new')
    expect(wsKeys(ws).slice(0, 2)).toEqual([a, b])
    expect(ws.list.value[0]).toMatchObject({ cells: [], favorites: ['/d-0'] })
    expect(ws.list.value[2].cells.map((c) => c.key)).toEqual([x])
    expect(ws.list.value[2]).not.toHaveProperty('favorites')
  })

  it('즐겨찾기는 저장한 화면을 되살려도 그대로다', () => {
    const ws = opened(1)
    ws.openCell('/n-1')
    ws.toggleKeep(wsKeys(ws)[0])
    ws.toggleFavorite(keys(ws)[1])
    const to = restarted(ws)
    expect(to.list.value[0].favorites).toEqual(['/n-1'])
    expect(stars(to)).toEqual([false, true])
  })
})

describe('background', () => {
  function three() {
    const ws = opened(1)
    ws.split('right')
    ws.split('right')
    const [a, b, c] = selected(ws).panes.map((p) => p.key)
    return { ws, a, b, c }
  }

  it('가운데 pane 을 돌리면 배치에서 빠지고 pane·pty 는 남으며, 포커스는 옆 pane 으로 간다', () => {
    const { ws, a, b, c } = three()
    ws.focusPane(b)
    const pty = ws.pane(b)!.ptyId
    ws.sendToBackground(b)
    const cell = selected(ws)
    expect(cell.layout).toEqual({ split: 'right', first: { pane: a }, second: { pane: c } })
    expect(cell.panes.map((p) => p.key)).toEqual([a, b, c])
    expect(ws.pane(b)).toMatchObject({ background: true, ptyId: pty })
    expect([a, c]).toContain(cell.focused)
    expect(orderedPanes(cell).map((p) => p.key)).toEqual([a, c, b])
  })

  it('돌린 뒤 보이는 pane 이 그대로면 꺼낼 때 원래 자리·크기로 돌아온다', () => {
    const { ws, a, b, c } = three()
    const sized: Layout = {
      split: 'right',
      first: { pane: a, weight: 2 },
      second: { split: 'right', first: { pane: b, weight: 3 }, second: { pane: c, cols: 90 } }
    }
    ws.resize(selected(ws).key, sized)
    ws.sendToBackground(b)
    ws.resize(selected(ws).key, {
      split: 'right',
      first: { pane: a, weight: 1 },
      second: { pane: c, weight: 5 }
    })
    expect(selected(ws).layout).toMatchObject({ second: { weight: 5 } })
    ws.open('/other')
    expect(ws.bringBack(b, () => false)).toBe(true)
    const cell = ws.cells()[0]
    expect(cell.layout).toEqual(sized)
    expect(ws.pane(b)).not.toHaveProperty('background')
    expect(cell).not.toHaveProperty('home')
  })

  it('돌린 뒤 pane 이 더해지거나 빠졌으면 cell 오른쪽 끝에 붙고, 끝에 자리가 없으면 꺼내지 않는다', () => {
    const { ws, a, b, c } = three()
    ws.sendToBackground(b)
    ws.focusPane(c)
    ws.split('down')
    const d = selected(ws).focused
    const before = JSON.stringify(ws.cells())
    expect(ws.bringBack(b, () => false)).toBe(false)
    expect(JSON.stringify(ws.cells())).toBe(before)
    expect(ws.bringBack(b)).toBe(true)
    expect(selected(ws).layout).toEqual({
      split: 'right',
      first: {
        split: 'right',
        first: { pane: a },
        second: { split: 'down', first: { pane: c }, second: { pane: d } }
      },
      second: { pane: b }
    })

    const two = three()
    two.ws.sendToBackground(two.b)
    two.ws.closePane(two.c)
    two.ws.bringBack(two.b)
    expect(selected(two.ws).layout).toEqual({
      split: 'right',
      first: { pane: two.a },
      second: { pane: two.b }
    })
  })

  it('원래 배치가 지금 자리에 들어가지 않으면 오른쪽 끝에 붙이고, 끝에도 자리가 없으면 꺼내지 않는다', () => {
    const { ws, a, b, c } = three()
    ws.sendToBackground(b)
    const before = JSON.stringify(ws.cells())
    const offered: Layout[] = []
    const noHome = (home: Layout) => (offered.push(home), false)
    expect(ws.bringBack(b, () => false, noHome)).toBe(false)
    expect(JSON.stringify(ws.cells())).toBe(before)
    expect(offered[0]).toEqual({
      split: 'right',
      first: { pane: a },
      second: { split: 'right', first: { pane: b }, second: { pane: c } }
    })
    expect(ws.bringBack(b, () => true, noHome)).toBe(true)
    expect(selected(ws).layout).toEqual({
      split: 'right',
      first: { split: 'right', first: { pane: a }, second: { pane: c } },
      second: { pane: b }
    })
  })

  it('꺼내도 선택한 cell 과 그 cell 의 포커스는 그대로다', () => {
    const { ws, a, b, c } = three()
    const original = selected(ws).layout
    ws.sendToBackground(b)
    ws.focusPane(a)
    ws.open('/other')
    const other = ws.selectedKey.value
    expect(ws.bringBack(b)).toBe(true)
    const cell = ws.cells()[0]
    expect(cell.layout).toEqual(original)
    expect(cell.focused).toBe(a)
    expect(ws.selectedKey.value).toBe(other)
    expect(ws.pane(b)).not.toHaveProperty('background')

    ws.focusPane(c)
    ws.sendToBackground(b)
    ws.select(cell.key)
    expect(ws.bringBack(b)).toBe(true)
    expect(cell.focused).toBe(c)
    expect(ws.selectedKey.value).toBe(cell.key)
  })

  it('꺼내면 모든 pane 이 숨었던 cell 은 꺼낸 pane 이 포커스되고 고른 cell 이 없었으면 그 cell 을 고른다', () => {
    const { ws, a, b, c } = three()
    ws.open('/other')
    const other = ws.selectedKey.value
    for (const p of [a, b, c]) ws.sendToBackground(p)
    expect(ws.cells()[0].layout).toBeNull()
    expect(ws.bringBack(a)).toBe(true)
    expect(ws.cells()[0].focused).toBe(a)
    expect(ws.selectedKey.value).toBe(other)

    const alone = three()
    for (const p of [alone.a, alone.b, alone.c]) alone.ws.sendToBackground(p)
    expect(alone.ws.selectedKey.value).toBeNull()
    expect(alone.ws.bringBack(alone.b)).toBe(true)
    expect(selected(alone.ws).focused).toBe(alone.b)
  })

  it('여럿을 차례로 돌렸으면 어느 순서로 꺼내도 원래 자리로 돌아온다', () => {
    const { ws, a, b, c } = three()
    const original = selected(ws).layout
    ws.sendToBackground(a)
    ws.sendToBackground(b)
    ws.bringBack(a)
    expect(selected(ws).layout).toEqual({ split: 'right', first: { pane: a }, second: { pane: c } })
    ws.bringBack(b)
    expect(selected(ws).layout).toEqual(original)
    expect(selected(ws)).not.toHaveProperty('home')

    ws.sendToBackground(a)
    ws.sendToBackground(b)
    ws.bringBack(b)
    expect(selected(ws).layout).toEqual({ split: 'right', first: { pane: b }, second: { pane: c } })
    ws.bringBack(a)
    expect(selected(ws).layout).toEqual(original)
  })

  it('돌린 동안 나누거나 보이는 pane 을 닫으면 원래 배치를 버리고, background pane 이 닫히면 그 잎만 뺀다', () => {
    const split = three()
    split.ws.sendToBackground(split.a)
    split.ws.focusPane(split.c)
    split.ws.split('right')
    const d = selected(split.ws).focused
    split.ws.closePane(d)
    expect(selected(split.ws)).not.toHaveProperty('home')
    split.ws.bringBack(split.a)
    expect(selected(split.ws).layout).toEqual({
      split: 'right',
      first: { split: 'right', first: { pane: split.b }, second: { pane: split.c } },
      second: { pane: split.a }
    })

    const { ws, a, b, c } = three()
    ws.sendToBackground(a)
    ws.sendToBackground(b)
    ws.closePane(a)
    ws.bringBack(b)
    expect(selected(ws).layout).toEqual({ split: 'right', first: { pane: b }, second: { pane: c } })
  })

  it('다시 띄워도 돌릴 때의 배치가 남아 원래 자리로 꺼낸다', () => {
    const { ws, a, b } = three()
    const original = selected(ws).layout
    ws.sendToBackground(a)
    ws.sendToBackground(b)
    const to = restarted(ws)
    expect(to.cells()[0].home).toEqual(original)
    to.bringBack(a)
    to.bringBack(b)
    expect(to.cells()[0].layout).toEqual(original)
    const fresh = createWorkspaces()
    fresh.restore(ws.snapshot(), null)
    fresh.bringBack(b)
    fresh.bringBack(a)
    expect(fresh.cells()[0].layout).toEqual(original)
  })

  it('background pane 은 연 순서가 아니라 원래 배치의 자리 순으로 놓이고, 다시 띄워도 그대로이며, 원래 배치를 버리면 연 순서다', () => {
    const ws = opened(1)
    const [a] = selected(ws).panes.map((p) => p.key)
    ws.split('right')
    ws.focusPane(a)
    ws.split('right')
    ws.split('right')
    const [, b, c, d] = selected(ws).panes.map((p) => p.key)
    // 배치는 a d c b, 연 순서는 a b c d 다.
    ws.sendToBackground(b)
    ws.sendToBackground(c)
    const order = (cell: Cell) =>
      orderedPanes(cell)
        .filter((p) => p.background)
        .map((p) => p.key)
    expect(order(selected(ws))).toEqual([c, b])
    expect(order(restarted(ws).cells()[0])).toEqual([c, b])
    ws.focusPane(d)
    ws.split('down')
    expect(order(selected(ws))).toEqual([b, c])
  })

  it('원래 배치에 없는, background 로 띄운 pane 은 background 줄의 끝에 놓인다', () => {
    const ws = opened(1)
    const [a] = selected(ws).panes.map((p) => p.key)
    ws.split('right')
    ws.focusPane(a)
    ws.split('right')
    const [, b, c] = selected(ws).panes.map((p) => p.key)
    const late = ws.splitFrom(a, 'right', {}, false, true)!
    // 배치는 a c b 다.
    ws.sendToBackground(c)
    ws.sendToBackground(b)
    expect(orderedPanes(selected(ws)).map((p) => p.key)).toEqual([a, c, b, late])
  })

  it('보이는 pane 을 다시 돌리거나 보이는 pane 을 꺼내면 아무것도 바뀌지 않는다', () => {
    const { ws, b } = three()
    ws.sendToBackground(b)
    const before = JSON.stringify(ws.cells())
    ws.sendToBackground(b)
    ws.bringBack(selected(ws).focused)
    ws.bringBack(999)
    expect(JSON.stringify(ws.cells())).toBe(before)
  })

  it('마지막 보이는 pane 을 돌리면 cell 은 남고, 선택은 보이는 이웃 cell 로, 모두 비면 null 이다', () => {
    const ws = opened(3)
    const [k0, k1, k2] = keys(ws)
    ws.select(k1)
    const p1 = selected(ws).panes[0].key
    ws.sendToBackground(p1)
    expect(ws.cells()[1]).toMatchObject({ layout: null, focused: p1 })
    expect(ws.selectedKey.value).toBe(k2)
    ws.sendToBackground(ws.cells()[2].panes[0].key)
    expect(ws.selectedKey.value).toBe(k0)
    ws.sendToBackground(ws.cells()[0].panes[0].key)
    expect(ws.selectedKey.value).toBeNull()
    expect(ws.cells()).toHaveLength(3)
  })

  it('⌘] / ⌘[ 와 pane 넘기기는 보이는 pane 이 없는 cell 을 건너뛴다', () => {
    const ws = opened(3)
    const [k0, , k2] = keys(ws)
    ws.sendToBackground(ws.cells()[1].panes[0].key)
    ws.select(k0)
    expect(ws.step(1)).toBe(k2)
    ws.select(k2)
    expect(ws.step(-1)).toBe(k0)
    ws.select(k0)
    expect(ws.stepPane(1)).toBe(k2)
    ws.sendToBackground(ws.cells()[0].panes[0].key)
    ws.sendToBackground(ws.cells()[2].panes[0].key)
    expect(ws.step(1)).toBeUndefined()
    expect(ws.stepPane(1)).toBeUndefined()
  })

  it('빈 cell 에서 꺼내면 그 pane 하나가 배치가 된다', () => {
    const ws = opened(1)
    const p = selected(ws).panes[0].key
    ws.sendToBackground(p)
    ws.bringBack(p)
    expect(selected(ws)).toMatchObject({ layout: { pane: p }, focused: p })
  })

  it('background 로 나누면 배치·포커스는 그대로이고, 빈 cell 에 보이는 pane 을 넣으면 그 pane 이 포커스를 받는다', () => {
    const ws = opened(1)
    const a = selected(ws).panes[0].key
    const bg = ws.splitFrom(a, 'right', {}, false, true)
    expect(selected(ws)).toMatchObject({ layout: { pane: a }, focused: a })
    expect(ws.pane(bg)!.background).toBe(true)
    ws.sendToBackground(a)
    const c = ws.cells()[0]
    const shown = ws.splitFrom(a, 'down', {})
    expect(c).toMatchObject({ layout: { pane: shown }, focused: shown })
    const root = ws.splitFrom(bg, 'down', {})
    expect(c.layout).toEqual({ split: 'down', first: { pane: shown }, second: { pane: root } })
  })

  it('모든 cell 이 비어 선택이 없을 때 빈 cell 에 보이는 pane 이 들어오면 그 cell 이 선택되고, 다른 cell 을 골라 두었으면 그대로다', () => {
    const ws = opened(2)
    const [, k1] = keys(ws)
    const [a, b] = ws.cells().map((c) => c.panes[0].key)
    ws.sendToBackground(a)
    ws.sendToBackground(b)
    expect(ws.selectedKey.value).toBeNull()
    ws.splitFrom(b, 'right', {})
    expect(ws.selectedKey.value).toBe(k1)
    ws.splitFrom(a, 'right', {})
    expect(ws.selectedKey.value).toBe(k1)
    expect(ws.cells()[0].layout).not.toBeNull()
  })

  it('background pane 이 닫히면 목록에서만 빠지고, 마지막 pane 이면 cell 이 닫힌다', () => {
    const { ws, a, b, c } = three()
    ws.sendToBackground(b)
    const layout = selected(ws).layout
    ws.closePane(b)
    expect(selected(ws).layout).toEqual(layout)
    expect(selected(ws).panes.map((p) => p.key)).toEqual([a, c])

    const one = opened(2)
    const [k0, k1] = keys(one)
    const only = one.cells()[0].panes[0].key
    one.select(k1)
    one.sendToBackground(only)
    one.closePane(only)
    expect(keys(one)).toEqual([k1])
    expect(one.selectedKey.value).toBe(k1)
    expect(k0).not.toBe(k1)
  })

  it('보이는 마지막 pane 이 닫혀 background pane 만 남으면 cell 이 비고 선택이 옮겨 간다', () => {
    const ws = opened(2)
    const [k0, k1] = keys(ws)
    ws.select(k0)
    const a = selected(ws).panes[0].key
    const bg = ws.splitFrom(a, 'right', {}, false, true)
    ws.closePane(a)
    expect(ws.cells()[0]).toMatchObject({ layout: null, focused: bg })
    expect(ws.selectedKey.value).toBe(k1)
  })

  it('background 인 pane 을 포커스하던 빈 cell 을 닫으면 선택은 보이는 cell 로 간다', () => {
    const ws = opened(3)
    const [k0, k1, k2] = keys(ws)
    ws.sendToBackground(ws.cells()[2].panes[0].key)
    ws.select(k1)
    shut(ws, k1)
    expect(ws.selectedKey.value).toBe(k0)
    expect(keys(ws)).toEqual([k0, k2])
  })

  it('저장하면 background pane 이 배치 오른쪽 끝에 붙고, 되살리면 빠진 채 크기·포커스가 그대로다', () => {
    const { ws, a, b, c } = three()
    ws.focusPane(c)
    ws.sendToBackground(b)
    ws.resize(selected(ws).key, {
      split: 'right',
      first: { pane: a, weight: 3 },
      second: { pane: c, weight: 1 }
    })
    ws.open('/e')
    const empty = selected(ws).panes[0].key
    ws.sendToBackground(empty)
    ws.select(ws.cells()[0].key)
    const saved = ws.snapshot()
    const [first, second] = saved.workspaces.map((w) => w.cells[0])
    expect(first.layout).toEqual({
      split: 'right',
      first: { split: 'right', first: { pane: a, weight: 3 }, second: { pane: c, weight: 1 } },
      second: { pane: b }
    })
    expect(second.layout).toEqual({ pane: empty })
    expect(first.panes.find((p) => p.key === b)!.background).toBe(true)
    const screen = { sidebar: { open: true, width: 280, folded: [] }, viewMode: 'single', ...saved }
    expect(parseScreen(screen)!.workspaces[0].cells[0].panes[1]).toMatchObject({ background: true })

    const to = restarted(ws)
    expect(to.snapshot()).toEqual(ws.snapshot())
    expect(to.cells()[0]).toMatchObject({
      layout: { split: 'right', first: { pane: a, weight: 3 }, second: { pane: c, weight: 1 } },
      focused: c
    })
    expect(to.cells()[1]).toMatchObject({ layout: null, focused: empty })
    expect(to.pane(b)).toMatchObject({ background: true, attach: true })
  })

  it('background 를 모르는 빌드가 표를 읽어도 모든 pane 이 열리고, background pane 은 배치 오른쪽 끝에 보인다', () => {
    const { ws, a, b, c } = three()
    ws.sendToBackground(b)
    ws.open('/e')
    const only = selected(ws).panes[0].key
    ws.sendToBackground(only)
    const id = (key: number) => ws.pane(key)!.id
    const screen = { sidebar: { open: true, width: 280, folded: [] }, viewMode: 'single' as const }
    const t = JSON.parse(JSON.stringify(splitScreen({ ...screen, ...ws.snapshot() })))
    // `background`·`home` 이 생기기 전의 빌드는 이 필드를 읽지 않는다.
    for (const row of t.panes.rows) delete row.background
    for (const row of t.cells.rows) delete row.home
    const old = createWorkspaces()
    old.restore(
      joinTables({
        workspaces: parseWorkspacesTable(t.workspaces),
        cells: parseCellsTable(t.cells),
        panes: parsePanesTable(t.panes)
      })!,
      null
    )
    const leaves = old.cells().map((cell) => {
      const ids = new Map(cell.panes.map((p) => [p.key, p.id]))
      return leavesOf(cell.layout!).map((k) => ids.get(k))
    })
    expect(leaves).toEqual([[id(a), id(c), id(b)], [id(only)]])
  })

  it('pty 없이 되살린 background pane 도 background 로 남는다', () => {
    const { ws, b } = three()
    ws.sendToBackground(b)
    const to = createWorkspaces()
    to.restore(ws.snapshot(), null)
    expect(to.pane(b)!.background).toBe(true)
    expect(JSON.stringify(to.cells()[0].layout)).not.toContain(`"pane":${b}}`)
  })

  it('저장한 선택이 빈 cell 이면 보이는 cell 을 고른다', () => {
    const ws = opened(2)
    const [, k1] = keys(ws)
    ws.sendToBackground(ws.cells()[0].panes[0].key)
    const saved = ws.snapshot()
    const to = createWorkspaces()
    to.restore({ ...saved, selected: ws.cells()[0].key }, null)
    expect(to.selectedKey.value).toBe(k1)
  })

  it('저장한 선택이 빈 cell 이면 돌릴 때처럼 그 다음 보이는 cell 을 고른다', () => {
    const ws = opened(3)
    const [, , k2] = keys(ws)
    ws.select(ws.cells()[1].key)
    ws.sendToBackground(ws.cells()[1].panes[0].key)
    expect(ws.selectedKey.value).toBe(k2)
    const saved = ws.snapshot()
    const to = createWorkspaces()
    to.restore({ ...saved, selected: ws.cells()[1].key }, null)
    expect(to.selectedKey.value).toBe(k2)
  })
})
