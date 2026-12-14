<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue'
import {
  available,
  enabledIn,
  filterCommands,
  paletteItems,
  type CommandId
} from '../../../shared/commands'
import type { ScreenState } from '../../../shared/screen'
import { commandLabel } from '../../../shared/shortcuts'
import type { Position } from '../config/layout'
import { arrowIndex, closeOnFocusLoss, revealSelected } from './palette'

const { position, viewMode } = defineProps<{
  position: Position
  viewMode: ScreenState['viewMode']
}>()
const emit = defineEmits<{ run: [id: CommandId]; close: [] }>()

const input = useTemplateRef<HTMLInputElement>('input')
const query = ref('')
const index = ref(0)
const matches = computed(() =>
  filterCommands(query.value)
    .filter((c) => available(c, window.maru) && enabledIn(c, viewMode))
    .map((c) => ({ ...c, keys: commandLabel(c.id) }))
)
const items = computed(() => paletteItems(matches.value))
watch(query, () => (index.value = 0))
revealSelected(useTemplateRef<HTMLUListElement>('list'), index)

const focus = (): void => input.value?.focus()
defineExpose({ focus })
onMounted(focus)
const onBlur = closeOnFocusLoss(input, () => emit('close'))

function onKeydown(e: KeyboardEvent): void {
  if (e.isComposing) return
  const n = matches.value.length
  const moved = arrowIndex(e.key, index.value, n)
  if (moved !== undefined) index.value = moved
  else if (e.key === 'Enter' && n) emit('run', matches.value[index.value].id)
  // Tab 을 브라우저에 맡기면 포커스가 사이드바의 버튼으로 옮겨 가, 닫으며 돌려준 터미널의 포커스를 빼앗는다.
  else if (e.key === 'Escape' || e.key === 'Tab') emit('close')
  else return
  e.preventDefault()
}
</script>

<template>
  <div class="palette-backdrop" :class="position" @mousedown.self.prevent="emit('close')">
    <div class="palette" @mousedown="(e) => e.target !== input && e.preventDefault()">
      <input
        ref="input"
        v-model="query"
        class="query text-input"
        placeholder="Type a command"
        spellcheck="false"
        @keydown="onKeydown"
        @blur="onBlur"
      />
      <ul ref="list" v-overlay-scroll="'y'" class="list">
        <template v-for="it in items" :key="it.key">
          <li v-if="it.kind === 'head'" class="head workspace-title">{{ it.title }}</li>
          <li
            v-else
            class="item"
            :class="{ selected: it.i === index }"
            @mousemove="index = it.i"
            @click="emit('run', it.command.id)"
          >
            <span>{{ it.command.title }}</span>
            <kbd v-if="it.command.keys">{{ it.command.keys }}</kbd>
          </li>
        </template>
        <li v-if="!matches.length" class="empty">No matching commands</li>
      </ul>
    </div>
  </div>
</template>
