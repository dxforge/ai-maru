import { shallowRef } from 'vue'
import type { Layout } from './layout'

export const SIZE_FLASH_MS = 1000

/**
 * 명령으로 크기를 바꾼 cell 의 pane 에 `cols×rows` 를 `SIZE_FLASH_MS` 동안 띄운다. 그 사이 pane 을 나누거나 닫거나 경계를
 * 옮겨 `layout` 이 바뀌면 바로 지운다.
 */
export function createSizeFlash() {
  const flash = shallowRef<{ cell: number; layout: Layout | null } | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined

  function show(cell: number, layout: Layout | null): void {
    clearTimeout(timer)
    flash.value = { cell, layout }
    timer = setTimeout(() => (flash.value = null), SIZE_FLASH_MS)
  }

  function shows(cell: number, layout: Layout | null): boolean {
    return flash.value?.cell === cell && flash.value.layout === layout
  }

  return { show, shows }
}
