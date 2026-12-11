<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { viewKey, type CanvasPanel, type CanvasView } from '../canvas/store'
import { Check } from '@lucide/vue'
import CellName from './CellName.vue'
import FoldChevron from './FoldChevron.vue'

const { canvas } = defineProps<{ canvas: CanvasPanel }>()

const root = useTemplateRef<HTMLElement>('root')
const opened = ref(false)

const checked = (v: CanvasView): boolean => viewKey(v) === viewKey(canvas.view.value)

const fixed = computed((): { key: string; view: CanvasView; text: string }[] => [
  canvas.cell === undefined
    ? { key: 'current', view: 'current', text: 'Current cell' }
    : { key: 'self', view: { cell: canvas.cell }, text: 'This cell' },
  { key: 'workspace', view: 'workspace', text: 'Current workspace' },
  { key: 'all', view: 'all', text: 'All documents' }
])

function choose(v: CanvasView): void {
  canvas.choose(v)
  opened.value = false
}

watch(
  () => canvas.open.value,
  (open) => {
    if (!open) opened.value = false
  }
)

function closeOutside(e: PointerEvent): void {
  const t = e.target as Node | null
  if (!(t && root.value?.contains(t))) opened.value = false
}

onMounted(() => document.addEventListener('pointerdown', closeOutside, true))
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeOutside, true))
</script>

<template>
  <div ref="root" class="views">
    <button
      class="view"
      :class="{ opened }"
      :aria-expanded="opened"
      @mousedown.prevent
      @click="opened = !opened"
    >
      <span v-if="canvas.self.value" class="label">This cell</span>
      <span v-else-if="canvas.view.value === 'all'" class="label">All documents</span>
      <span v-else-if="canvas.viewWorkspace.value !== null" class="label">{{
        canvas.workspaceName.value ?? 'Current workspace'
      }}</span>
      <template v-else-if="canvas.viewCell.value"
        ><CellName class="label" :name="canvas.nameOf(canvas.viewCell.value)" /><span
          v-if="canvas.isClosed(canvas.viewCell.value)"
          class="closed"
          >closed</span
        ></template
      >
      <span v-else class="label">Current cell</span>
      <FoldChevron class="chev" :open="true" />
    </button>
    <div v-if="opened" v-overlay-scroll="'y'" class="menu popup-menu" role="menu">
      <button
        v-for="it in fixed"
        :key="it.key"
        :class="it.key"
        role="menuitemradio"
        :aria-checked="checked(it.view)"
        @mousedown.prevent
        @click="choose(it.view)"
      >
        <span class="check"><Check v-if="checked(it.view)" class="text-icon" /></span>{{ it.text }}
      </button>
      <hr v-if="canvas.choices.value.length" />
      <div v-for="g in canvas.choices.value" :key="g.id" class="group" role="group">
        <button
          class="group-name"
          :data-workspace="g.id"
          role="menuitemradio"
          :aria-checked="checked({ workspace: g.id })"
          @mousedown.prevent
          @click="choose({ workspace: g.id })"
        >
          <span class="check"><Check v-if="checked({ workspace: g.id })" class="text-icon" /></span
          ><span class="label workspace-title">{{ g.workspace }}</span>
        </button>
        <button
          v-for="c in g.cells"
          :key="c.id"
          :data-cell="c.id"
          role="menuitemradio"
          :aria-checked="checked({ cell: c.id })"
          @mousedown.prevent
          @click="choose({ cell: c.id })"
        >
          <span class="check"><Check v-if="checked({ cell: c.id })" class="text-icon" /></span
          ><CellName class="label" :name="c.name" /><span v-if="c.closed" class="closed"
            >closed</span
          >
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 좁은 Canvas 에서 보기 버튼이 줄어든 폭을 넘어 옆의 ⋮ 를 덮지 않게 자른다. 목록(`.menu`)은 위치 기준이 `.bar` 이므로 여기서
   잘리지 않는다. */
.views {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  -webkit-app-region: no-drag;
}

button {
  font: inherit;
  color: inherit;
  background: none;
  border: none;
  cursor: pointer;
}

.view {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: var(--space-1) var(--space-2) var(--space-1) var(--space-3);
  text-align: left;
  border-radius: var(--radius-1);
  color: var(--fg);
}

.view:hover,
.view.opened {
  background: var(--hover);
}

.label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chev,
.closed {
  flex: none;
  color: var(--faint);
}

/* `FoldChevron` 은 열리면 아래를 가리키므로, 목록이 열린 동안 반 바퀴 더 돌려 위를 가리킨다. 회전 트랜지션은 `FoldChevron` 의 것을 쓴다. */
.view.opened .chev {
  transform: rotate(-90deg);
}

.closed {
  margin-left: var(--space-2);
}

.menu {
  position: absolute;
  top: calc(100% + var(--space-1));
  left: var(--space-3);
  right: var(--space-3);
  z-index: 4;
  max-height: 60vh;
}

.menu button {
  display: flex;
  align-items: center;
  padding-left: var(--space-3);
}

.group-name {
  margin-top: var(--space-2);
}

.group-name .label {
  color: var(--faint);
}

.check {
  display: flex;
  flex: none;
  width: 1.5em;
  color: var(--accent);
}
</style>
