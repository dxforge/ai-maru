import { shallowRef } from 'vue'
import type { Layout } from './layout'

export const SIZE_FLASH_MS = 1000

/**
 * `show` 한 뒤 pane 을 나누거나 닫거나 경계를 옮겨 `layout` 이 새 객체가 되면, `SIZE_FLASH_MS` 가 지나기 전이라도 표시를
 * 바로 지운다.
 */
export function createSizeFlash() {
  const flash = shallowRef<Layout | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined

  function show(layout: Layout): void {
    clearTimeout(timer)
    flash.value = layout
    timer = setTimeout(() => (flash.value = null), SIZE_FLASH_MS)
  }

  function shows(layout: Layout | null): boolean {
    return layout !== null && flash.value === layout
  }

  return { show, shows }
}
