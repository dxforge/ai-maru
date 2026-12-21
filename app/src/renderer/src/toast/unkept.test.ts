import { describe, expect, it } from 'vitest'
import type { Workspace } from '../workspace/store'
import { unkeptTitle } from './unkept'

const workspace = { key: 0, id: 'w-1', cells: [] } as Workspace

describe('unkeptTitle', () => {
  it.each([
    [{ favorites: ['/a'] }, "Removed favorites from 'app'"],
    [{ commands: [',deploy'] }, "Removed commands from 'app'"],
    [{ favorites: ['/a'], commands: [',deploy'] }, "Removed favorites and commands from 'app'"],
    [{ at: 0, favorites: ['/a'], commands: [',deploy'] }, "Removed 'app'"]
  ])('%j 이면 %s', (removed, title) => {
    expect(unkeptTitle({ workspace, ...removed }, 'app')).toBe(title)
  })
})
