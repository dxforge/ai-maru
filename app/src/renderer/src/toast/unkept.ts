import type { Unkept } from '../workspace/store'

export function unkeptTitle(unkept: Unkept, name: string): string {
  if (unkept.at !== undefined) return `Removed '${name}'`
  const removed = [unkept.favorites && 'favorites', unkept.commands && 'commands']
    .filter(Boolean)
    .join(' and ')
  return `Removed ${removed} from '${name}'`
}
