<script setup lang="ts">
import { ChevronsDownUp, ChevronsUpDown, EllipsisVertical, X } from '@lucide/vue'
import { onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { clockTime, type CanvasPanel } from '../canvas/store'
import CanvasDoc from './CanvasDoc.vue'
import CanvasMenu from './CanvasMenu.vue'
import CanvasViewMenu from './CanvasViewMenu.vue'
import CardStream from './CardStream.vue'
import CellName from './CellName.vue'
import DocActions from './DocActions.vue'

const {
  canvas,
  width,
  side = 'right',
  grip = undefined,
  resizing
} = defineProps<{
  canvas: CanvasPanel
  /** 창 Canvas 는 끌어서 폭을 정한 적이 없으면 없다. 그때는 `.canvas.window` 의 기본 `flex-basis` 를 쓴다. */
  width: number | undefined
  side?: 'left' | 'right'
  /** 폭 잡이가 Canvas 의 어느 끝에 있는가. 없으면 Canvas 안에 그리지 않는다(`App.vue` 가 cell 끝에 둔다). */
  grip?: 'left' | 'right'
  resizing: boolean
}>()

const inWindow = canvas.cell === undefined
const sizeProperty = inWindow ? 'flex-basis' : 'width'

const emit = defineEmits<{
  /** 폭 잡이를 눌렀다. 끄는 동안의 폭은 `App.vue` 가 정한다. */
  grip: [e: PointerEvent]
  resetWidth: []
  move: [side: 'left' | 'right']
  select: []
}>()

// 글을 끌어 골랐으면 `select` 를 내지 않는다. cell 을 고르면 포커스가 터미널로 가서 고른 글이 풀리기 때문이다. 버튼은
// mousedown 을 막아 앞서 고른 글이 그대로 남으므로, 버튼을 누른 것은 고른 글이 있어도 `select` 를 낸다.
function onClick(e: MouseEvent): void {
  if (inWindow) return
  if (!(e.target as Element).closest('button') && getSelection()?.toString()) return
  emit('select')
}

const panel = useTemplateRef<HTMLElement>('panel')

// 닫기 시작해서 다시 열려 폭 transition 이 끝날 때까지 카드 줄기는 닫기 시작할 때의 폭으로 그린다. 폭을 따라가면 닫힌
// 동안(폭 0) 들어온 문서의 자리를 0 폭에서 잰 카드 높이로 맞추게 되어, 다시 열면 읽던 곳과 다른 곳이 보이기 때문이다.
const frozen = ref<number>()

const moving = (): boolean =>
  !!panel.value
    ?.getAnimations()
    .some(
      (a) =>
        a.playState === 'running' &&
        a instanceof CSSTransition &&
        a.transitionProperty === sizeProperty
    )

function thaw(): void {
  if (canvas.open.value && !moving()) frozen.value = undefined
}

const menu = ref(false)
const menuButton = useTemplateRef<HTMLElement>('menuButton')

watch(
  () => canvas.open.value,
  (open) => {
    if (!open) menu.value = false
    if (!open) frozen.value ??= panel.value?.clientWidth || undefined
    // 폭이 그대로라 transition 이 생기지 않으면 `transitionend` 도 오지 않는다.
    else requestAnimationFrame(thaw)
  },
  { flush: 'pre' }
)

const style = (): Record<string, string> =>
  !canvas.open.value || width === undefined
    ? {}
    : { [inWindow ? 'flexBasis' : 'width']: `${width}px` }

defineExpose({ panel })

// 보기를 바꾸면 포인터가 올라간 채로 Canvas 가 빠진다. 그때는 `mouseleave` 가 오지 않아 붙잡은 채로 남는다.
onBeforeUnmount(() => canvas.hold(false))

const stream = useTemplateRef<{ keep(change: () => void): Promise<void> }>('stream')

function zoom(key: string, scale: number): void {
  if (stream.value) void stream.value.keep(() => canvas.setZoom(key, scale))
  else canvas.setZoom(key, scale)
}

function onTransition(e: TransitionEvent): void {
  if (e.target === panel.value && e.propertyName === sizeProperty) thaw()
}
</script>

<template>
  <!-- Canvas 의 버튼은 포커스를 가져가지 않는다 — 누른 뒤에도 키 입력은 터미널로 간다. -->
  <!-- 닫혀도 DOM 에 남겨 폭을 0 으로 줄인다 — display: none 이면 폭이 transition 하지 않는다. -->
  <aside
    ref="panel"
    class="canvas"
    :class="[inWindow ? 'window' : side, { closed: !canvas.open.value, resizing }]"
    :data-cell="canvas.cell"
    :style="style()"
    @transitionend="onTransition"
    @transitioncancel="onTransition"
    @mouseenter="canvas.hold(true)"
    @mouseleave="canvas.hold(false)"
    @click="onClick"
  >
    <header class="bar">
      <div v-if="inWindow" class="title-row window-drag">
        <span class="workspace-title">Canvas</span>
      </div>
      <!-- 카드를 모두 펴고 접는 버튼은 보기 메뉴 옆에 둔다. 이 버튼은 지금 보기에 든 카드에만 작용하기 때문이다. -->
      <div class="picker">
        <CanvasViewMenu :canvas="canvas" />
        <span class="actions">
          <button
            v-tooltip="'Expand all'"
            class="expand-all"
            aria-label="Expand all"
            @mousedown.prevent
            @click="canvas.expandAll()"
          >
            <ChevronsUpDown class="text-icon" />
          </button>
          <button
            v-tooltip="'Collapse all'"
            class="collapse-all"
            aria-label="Collapse all"
            @mousedown.prevent
            @click="canvas.collapseAll()"
          >
            <ChevronsDownUp class="text-icon" />
          </button>
          <span v-if="!inWindow" class="more">
            <button
              ref="menuButton"
              class="more-button"
              :class="{ opened: menu }"
              aria-label="Canvas menu"
              :aria-expanded="menu"
              @mousedown.prevent
              @click="menu = !menu"
            >
              <EllipsisVertical class="text-icon" />
            </button>
            <CanvasMenu
              v-if="menu && menuButton"
              :side="side"
              :toggle="menuButton"
              @close="menu = false"
              @move="emit('move', $event)"
            />
          </span>
          <button
            v-if="!inWindow"
            v-tooltip="'Close'"
            class="close"
            aria-label="Close Canvas"
            @mousedown.prevent
            @click="canvas.close()"
          >
            <X class="text-icon" />
          </button>
        </span>
      </div>
    </header>
    <!-- 보기를 바꾸면 다시 만든다. 그대로 두면 새로 보이는 문서를 모두 방금 온 문서로 강조하기 때문이다. -->
    <CardStream
      ref="stream"
      :key="canvas.shownKey.value"
      :items="canvas.shown.value"
      :expanded="canvas.expanded"
      :held="canvas.held.value"
      :style="frozen === undefined ? {} : { width: `${frozen}px` }"
      @expand="canvas.expand"
      @remove="canvas.remove"
      @flush="canvas.flush"
    >
      <template #meta="{ item }"
        ><CellName
          v-if="canvas.viewCell.value === null"
          class="owner"
          :workspace="canvas.view.value === 'all'"
          :name="canvas.nameOf(item.cell)"
        />{{ clockTime(item.at) }}</template
      >
      <template #actions="{ item }"
        ><DocActions :doc="item" :zoom="canvas.zoomOf(item.key)" @zoom="zoom(item.key, $event)"
      /></template>
      <template #body="{ item }"
        ><CanvasDoc :doc="item" :zoom="canvas.zoomOf(item.key)"
      /></template>
    </CardStream>
    <div
      v-if="grip && !inWindow"
      class="grip"
      :class="grip"
      @pointerdown.prevent="emit('grip', $event)"
      @dblclick="emit('resetWidth')"
    />
  </aside>
</template>

<style scoped>
.canvas {
  /* single 에서는 cell 이 좁아지면 정한 폭보다 줄어든다. 터미널 영역은 pane 의 최소 크기 아래로 줄지 않는다. */
  position: relative;
  box-sizing: border-box;
  flex: 0 1 auto;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  /* 터미널과 같은 바탕(--terminals-ground)을 깐다. 바탕이 없으면 cell 띠 색이 비쳐 Canvas 가 터미널보다
     눈에 띄기 때문이다. */
  background: var(--terminals-ground);
  color: var(--fg);
  font:
    var(--text-4)/1.6 var(--font-ui),
    sans-serif;
  transition: width var(--panel-duration) var(--panel-easing);
}

.canvas.right {
  border-left: 1px solid var(--line);
}

.canvas.left {
  border-right: 1px solid var(--line);
}

/* 다 접힌 뒤에 숨겨 패널 안 버튼이 포커스·클릭을 받지 않게 한다. 경계선도 지워 닫힌 Canvas 가 폭을 차지하지 않게 한다. */
.canvas.closed {
  width: 0;
  border-width: 0;
  visibility: hidden;
  transition:
    width var(--panel-duration) var(--panel-easing),
    visibility 0s var(--panel-duration);
}

/* 창 Canvas 는 창이 좁아지면 끌어서 정한 폭보다 줄어든다. 터미널 영역은 0 아래로 줄지 않는다. 바탕은 사이드바와 같은 창
   바탕이다. */
.canvas.window {
  flex: 0 1 45%;
  background: none;
  transition: flex-basis var(--panel-duration) var(--panel-easing);
}

.canvas.window.closed {
  flex-basis: 0;
  transition:
    flex-basis var(--panel-duration) var(--panel-easing),
    visibility 0s var(--panel-duration);
}

.canvas.resizing {
  transition: none;
}

.bar {
  position: relative;
  z-index: 4;
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid var(--line);
  font-size: var(--text-2);
  color: var(--muted);
}

.bar button {
  -webkit-app-region: no-drag;
}

button {
  font: inherit;
  color: inherit;
  background: none;
  border: none;
  cursor: pointer;
}

/* 제목 줄은 사이드바 맨 위 줄(`.titlebar`)과 같은 높이·아래 선이라, 제목이 신호등과 같은 높이에 서고 선이 사이드바와 이어진다.
   창 드래그 영역은 이 줄뿐이다. 드래그 영역을 누르면 페이지에 pointerdown 이 오지 않아, 드롭다운 줄까지 드래그 영역이면
   드롭다운 옆을 눌러도 드롭다운이 닫히지 않는다. */
.title-row {
  display: flex;
  align-items: center;
  height: var(--titlebar-height);
  padding: 0 var(--space-4) 0 calc(2 * var(--space-3));
  border-bottom: 1px solid var(--line);
}

/* 폭이 모자라면 왼쪽의 보기 버튼부터 잘려 ⋮·× 가 오른쪽 끝에 남는다. */
.picker {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  min-width: 0;
  padding: var(--space-2) var(--space-4) var(--space-2) var(--space-3);
}

.actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.expand-all,
.collapse-all {
  padding: var(--space-1) var(--space-3);
}

.expand-all:hover,
.collapse-all:hover {
  color: var(--fg);
}

/* 좁은 Canvas 에서는 Expand all·Collapse all 버튼을 숨겨 ⋮·× 와 보기 이름이 보일 자리를 남긴다. 200px 는 네 버튼과
   보기 버튼의 "This cell" 이 다 들어가는 폭이다. */
@container (width < 200px) {
  .expand-all,
  .collapse-all {
    display: none;
  }
}

.more {
  position: relative;
  display: flex;
}

.more-button,
.close {
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-1);
}

.close:hover,
.more-button:hover,
.more-button.opened {
  color: var(--fg);
  background: var(--hover);
}

.grip {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 5;
  width: var(--split-grab);
  cursor: col-resize;
}

.grip.left {
  left: 0;
}

.grip.right {
  right: 0;
}

.canvas.closed .grip {
  display: none;
}

.owner {
  max-width: 18em;
  overflow: hidden;
  margin-right: var(--space-3);
  vertical-align: bottom;
}
</style>
