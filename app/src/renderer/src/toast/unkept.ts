import type { Unkept } from '../workspace/store'

/** keep 을 끈 뒤 Undo 토스트의 제목이다. workspace 가 닫혔으면 그것을, 아니면 지운 것을 말한다. */
export function unkeptTitle(unkept: Unkept, name: string): string {
  if (unkept.at !== undefined) return `Removed '${name}'`
  const removed = [unkept.favorites && 'favorites', unkept.commands && 'commands']
    .filter(Boolean)
    .join(' and ')
  return `Removed ${removed} from '${name}'`
}
