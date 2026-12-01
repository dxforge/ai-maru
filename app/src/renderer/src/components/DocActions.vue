<script setup lang="ts">
import { Check, Copy, Download } from '@lucide/vue'
import { onBeforeUnmount, ref } from 'vue'
import { canCopy, canZoomText, copyOf, fileOf, type CanvasEntry } from '../canvas/store'
import { stepZoom, zoomLabel } from '../canvas/zoom'
import { COPIED_MS } from '../canvas/zoomBox'

const { doc, zoom } = defineProps<{ doc: CanvasEntry; zoom: number }>()
const emit = defineEmits<{ zoom: [scale: number] }>()

const done = ref<'copy' | 'save'>()
let timer: ReturnType<typeof setTimeout> | undefined

function show(what: 'copy' | 'save'): void {
  clearTimeout(timer)
  done.value = what
  timer = setTimeout(() => (done.value = undefined), COPIED_MS)
}

async function act(what: 'copy' | 'save', run: () => Promise<boolean>): Promise<void> {
  try {
    if (await run()) show(what)
  } catch (e) {
    console.error(`maru: cannot ${what} the document:`, e)
  }
}

const copy = () =>
  act('copy', async () => {
    const content = await copyOf(doc)
    if (!content) return false
    await window.maru.copyDoc(content.text, content.html)
    return true
  })

const save = () =>
  act('save', async () => {
    const file = await fileOf(doc)
    return file !== undefined && (await window.maru.saveDoc(file.name, file.data))
  })

onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <span v-if="canZoomText(doc)" class="zoom">
    <button
      v-tooltip="'Zoom out'"
      class="zoom-out"
      aria-label="Zoom out"
      @mousedown.prevent
      @click="emit('zoom', stepZoom(zoom, -1))"
    >
      −
    </button>
    <button
      v-tooltip="'Reset zoom'"
      class="zoom-reset"
      aria-label="Reset zoom"
      @mousedown.prevent
      @click="emit('zoom', 1)"
    >
      {{ zoomLabel(zoom) }}
    </button>
    <button
      v-tooltip="'Zoom in'"
      class="zoom-in"
      aria-label="Zoom in"
      @mousedown.prevent
      @click="emit('zoom', stepZoom(zoom, 1))"
    >
      +
    </button>
  </span>
  <button
    v-if="canCopy(doc)"
    v-tooltip="'Copy'"
    class="copy"
    :class="{ done: done === 'copy' }"
    aria-label="Copy"
    @mousedown.prevent
    @click="copy"
  >
    <Check v-if="done === 'copy'" class="text-icon" />
    <Copy v-else class="text-icon" />
  </button>
  <button
    v-tooltip="'Save…'"
    class="save"
    :class="{ done: done === 'save' }"
    aria-label="Save…"
    @mousedown.prevent
    @click="save"
  >
    <Check v-if="done === 'save'" class="text-icon" />
    <Download v-else class="text-icon" />
  </button>
</template>

<style scoped>
button {
  flex: none;
  width: 22px;
  height: 100%;
  padding: 0;
  font: inherit;
  color: var(--faint);
  background: none;
  border: none;
  cursor: pointer;
}

button:hover {
  color: var(--fg);
}

.zoom {
  flex: none;
  display: flex;
  align-items: center;
  height: 100%;
  font-size: var(--text-1);
  font-variant-numeric: tabular-nums;
}

.zoom-reset {
  width: auto;
  min-width: 36px;
}
</style>
