<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { ArrowLeftToLine, ArrowRightToLine } from '@lucide/vue'
import { usePopupDismiss } from '../popupDismiss'

const { side, toggle } = defineProps<{
  side: 'left' | 'right'
  /** 메뉴를 여닫는 ⋮ 버튼이다. */
  toggle: HTMLElement
}>()

const emit = defineEmits<{
  close: []
  move: [side: 'left' | 'right']
}>()

const menu = useTemplateRef<HTMLElement>('menu')

usePopupDismiss(
  (t) => !!menu.value?.contains(t) || toggle.contains(t),
  () => emit('close')
)

function move(): void {
  emit('close')
  emit('move', side === 'right' ? 'left' : 'right')
}
</script>

<template>
  <div ref="menu" class="canvas-menu popup-menu" role="menu">
    <button class="move" role="menuitem" @mousedown.prevent @click="move">
      <component :is="side === 'right' ? ArrowLeftToLine : ArrowRightToLine" class="icon" />{{
        side === 'right' ? 'Move Cell Canvas Left' : 'Move Cell Canvas Right'
      }}
    </button>
  </div>
</template>

<style scoped>
.canvas-menu {
  position: absolute;
  top: calc(100% + var(--space-1));
  right: 0;
  z-index: 4;
}

button {
  font: inherit;
  color: inherit;
  background: none;
  border: none;
  cursor: pointer;
}

.popup-menu .move {
  display: flex;
  align-items: center;
  gap: var(--space-4);
}

.icon {
  flex: none;
  width: 12px;
  height: 12px;
  color: var(--muted);
}
</style>
