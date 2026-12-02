<script setup lang="ts" generic="T extends { key: string; id: string; title: string }">
// `CardStream` 은 패널 하나의 목록과 내용을 한 스크롤에 그린다. 항목을 위에서부터 카드로 쌓고, 제목 줄을 누르면
// 펼치거나 접는다. 스크롤해서 화면 밖으로 나간 제목은 위쪽 것은 패널 위에, 아래쪽 것은 패널 아래에 붙고, 붙은 제목을
// 누르면 그 항목으로 간다. 항목이 무엇인지는 모른다 — 쓰는 쪽이 항목과 펼침 상태를 넘기고, 줄의 메타·버튼과 본문을
// slot 으로 채운다.
// 항목은 `key` 로 구별하고, 펼침 상태·`expand`·`remove` 도 `key` 로 가리킨다. `id` 는 카드·붙은 제목·팝오버 항목의 `data-id` 로만 단다.
// 새로 들어온 항목과 같은 key 로 새 객체가 온 항목을 잠깐 강조한다. 그래서 쓰는 쪽은 같은 key 의 항목을 내용이
// 바뀔 때만 새 객체로 넘긴다.
import { ArrowUp } from '@lucide/vue'
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  useTemplateRef,
  watch
} from 'vue'
import { keepReading } from '../canvas/keepReading'
import StreamRow from './StreamRow.vue'
import {
  ROW_H,
  anchorScroll,
  computePins,
  fitPins,
  goToScrollTop,
  pinBands,
  readingBands,
  type CardBox,
  type Layout,
  type Pins
} from './streamLayout'

const FLASH_MS = 1500

// `held` 는 쓰는 쪽이 아직 넣지 않고 쌓아 둔 항목 수다. 0 보다 크면 목록 위에 알약을 띄우고, 누르면 `flush` 를 낸다.
const {
  items,
  expanded,
  held = 0
} = defineProps<{
  items: readonly T[]
  expanded: ReadonlySet<string>
  held?: number
}>()
const emit = defineEmits<{ expand: [key: string, on: boolean]; remove: [key: string]; flush: [] }>()
defineSlots<{
  toolbar?(): unknown
  meta?(props: { item: T }): unknown
  actions?(props: { item: T }): unknown
  body(props: { item: T }): unknown
}>()

const stage = useTemplateRef<HTMLDivElement>('stage')
const scroller = useTemplateRef<HTMLDivElement>('scroller')
const list = useTemplateRef<HTMLDivElement>('list')

const pins = ref<Pins>({ above: 0, below: 0 })
const bands = computed(() => pinBands(items.length, pins.value))

// `--pinned-top`·`--pinned-bottom` 은 이 카드 안을 읽을 때 위아래에 붙는 제목 묶음의 높이다. `CanvasDoc` 이 문서 안
// 링크로 스크롤할 때와 그림을 fit 할 때, 대상이 그 묶음에 가리지 않도록 `scroll-margin` 에 쓴다.
function pinnedVars(i: number): Record<string, string> {
  const { above, below } = readingBands(i, items.length)
  return { '--pinned-top': `${above}px`, '--pinned-bottom': `${below}px` }
}
const pinned = (i: number): boolean => {
  const { above, below } = fitPins(items.length, pins.value)
  return i < above || i >= items.length - below
}

// `offsetTop` 은 정수로 잘린다. 그 값으로 소수 scrollTop 을 맞추면 읽던 내용이 1px 안에서 흔들리므로
// `getBoundingClientRect` 로 잰다.
function cards(): CardBox[] {
  const origin = list.value?.getBoundingClientRect().top ?? 0
  return [...(list.value?.children ?? [])].map((el) => {
    const r = el.getBoundingClientRect()
    return { id: (el as HTMLElement).dataset.key!, top: r.top - origin, height: r.height }
  })
}

// 카드 위치는 카드 크기나 항목이 바뀔 때만 바뀌므로, 스크롤마다 재지 않고 그때 잰 값을 쓴다. 스크롤해 Canvas 문서의
// 묶음이 처음 그려지며 카드 높이가 바뀌는 것도 `list` 의 ResizeObserver 가 알린다.
let tops: number[] = []

function measure(): CardBox[] {
  const now = cards()
  tops = now.map((c) => c.top)
  return now
}

function updatePins(): void {
  const el = scroller.value
  if (!el) return
  const next = computePins(tops, el.scrollTop, el.clientHeight)
  if (next.above !== pins.value.above || next.below !== pins.value.below) pins.value = next
}

// 항목이 들고 나거나 펼침이 바뀌면 바뀌기 전 자리를 재 두었다가, 그린 뒤 읽던 내용이 움직이지 않게 scrollTop 을 맞춘다.
// 누른 제목이 있으면 `place` 가 자리를 정한다.
let before: Layout | null = null
let place: ((before: Layout, after: CardBox[]) => number) | null = null
const shape = (): unknown[] => [items.slice(), [...expanded]]

watch(
  shape,
  () => {
    if (!before && scroller.value) before = { scrollTop: scroller.value.scrollTop, cards: cards() }
  },
  { flush: 'pre' }
)
watch(
  shape,
  () => {
    const el = scroller.value
    const after = measure()
    if (el && before) el.scrollTop = (place ?? anchorScroll)(before, after)
    before = null
    place = null
    updatePins()
  },
  { flush: 'post' }
)

// 쓰는 쪽이 항목 본문의 크기를 바꿀 때(글자 배율) `change` 로 감싸 부른다. 항목이 그대로라 위 watch 가 돌지 않으므로,
// 맨 윗줄에 보이던 내용을 따로 재서 그 자리에 남긴다. 브라우저의 scroll anchoring 은 크기가 바뀐 카드 안에서 읽던 자리를
// 지켜 주지 않는다. 보이는 맨 윗줄은 위에 붙은 제목 묶음의 아래 끝이다. 숨은 묶음은 아래 끝이 0 이라 스크롤 영역의 위
// 끝을 쓴다.
async function keep(change: () => void): Promise<void> {
  const el = scroller.value
  let restore: (() => void) | null = null
  if (el && list.value) {
    const pins = stage.value?.querySelector('.pins.top')?.getBoundingClientRect().bottom ?? 0
    restore = keepReading(el, list.value, Math.max(el.getBoundingClientRect().top, pins))
  }
  change()
  await nextTick()
  restore?.()
}
defineExpose({ keep })

function request(key: string, on: boolean, how: NonNullable<typeof place>): void {
  place = how
  emit('expand', key, on)
  // 쓰는 쪽이 펼침을 바꾸지 않으면 watch 가 돌지 않아 `place` 가 다음 변경에 쓰이므로, 다음 tick 에 지운다.
  void nextTick(() => (place = null))
}

function toggle(key: string): void {
  request(key, !expanded.has(key), (b, a) => anchorScroll(b, a, key))
}

// 알약을 누른 것은 쌓인 항목을 보겠다는 뜻이라, 가장 최근 항목이 보이게 맨 위로 간다.
function flush(): void {
  place = () => 0
  emit('flush')
  void nextTick(() => (place = null))
}

const heldTop = computed(() => {
  const { shown, more } = bands.value.top
  return (shown.length + (more.length ? 1 : 0)) * ROW_H
})

function goTo(key: string): void {
  popover.value = null
  const index = items.findIndex((it) => it.key === key)
  if (index === -1) return
  if (expanded.has(key)) {
    scroller.value!.scrollTop = goToScrollTop(index, tops[index])
    updatePins()
  } else {
    request(key, true, (_, after) => goToScrollTop(index, after[index].top))
  }
}

const flashing = reactive(new Set<string>())
const timers = new Map<string, ReturnType<typeof setTimeout>>()
let known = new Map(items.map((it) => [it.key, it]))

watch(
  () => items.slice(),
  (now) => {
    for (const it of now) if (known.get(it.key) !== it) flash(it.key)
    known = new Map(now.map((it) => [it.key, it]))
  }
)

function flash(key: string): void {
  clearTimeout(timers.get(key))
  flashing.add(key)
  timers.set(
    key,
    setTimeout(() => {
      flashing.delete(key)
      timers.delete(key)
    }, FLASH_MS)
  )
}

const popover = ref<'top' | 'bottom' | null>(null)
const popoverItems = computed(() =>
  popover.value ? bands.value[popover.value].more.map((i) => items[i]) : []
)
watch(popoverItems, (now) => {
  if (!now.length) popover.value = null
})

function onScroll(): void {
  popover.value = null
  updatePins()
}

function closeOutside(e: PointerEvent): void {
  const t = e.target as Element | null
  if (!(t && stage.value?.contains(t) && t.closest('.popover, .more'))) popover.value = null
}

let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(() => {
    measure()
    updatePins()
  })
  observer.observe(scroller.value!)
  observer.observe(list.value!)
  document.addEventListener('pointerdown', closeOutside, true)
  measure()
  updatePins()
})
onBeforeUnmount(() => {
  observer?.disconnect()
  document.removeEventListener('pointerdown', closeOutside, true)
  for (const t of timers.values()) clearTimeout(t)
})
</script>

<template>
  <div class="stream" :style="{ '--row-h': `${ROW_H}px` }">
    <slot name="toolbar" />
    <div ref="stage" class="stage">
      <div ref="scroller" v-overlay-scroll="'y'" class="scroll" @scroll="onScroll">
        <div ref="list" class="cards">
          <section
            v-for="(item, i) in items"
            :key="item.key"
            class="card"
            :data-key="item.key"
            :data-id="item.id"
            :style="pinnedVars(i)"
          >
            <StreamRow
              :title="item.title"
              :open="expanded.has(item.key)"
              :class="{ ghost: pinned(i), flash: flashing.has(item.key) }"
              @open="toggle(item.key)"
              @remove="emit('remove', item.key)"
            >
              <template #meta><slot name="meta" :item="item" /></template>
              <template #actions><slot name="actions" :item="item" /></template>
            </StreamRow>
            <div v-if="expanded.has(item.key)" class="body">
              <slot name="body" :item="item" />
            </div>
          </section>
        </div>
      </div>
      <div
        v-for="where in ['top', 'bottom'] as const"
        v-show="bands[where].more.length || bands[where].shown.length"
        :key="where"
        class="pins"
        :class="[where, { 'has-more': bands[where].more.length }]"
      >
        <button
          v-if="bands[where].more.length"
          class="more"
          :class="{ flash: bands[where].more.some((i) => flashing.has(items[i].key)) }"
          @mousedown.prevent
          @click="popover = popover === where ? null : where"
        >
          <span>{{ bands[where].more.length }} more</span>
        </button>
        <StreamRow
          v-for="i in bands[where].shown"
          :key="items[i].key"
          class="pinned"
          :class="{ flash: flashing.has(items[i].key) }"
          :data-id="items[i].id"
          :title="items[i].title"
          :open="expanded.has(items[i].key)"
          @open="goTo(items[i].key)"
          @remove="emit('remove', items[i].key)"
        >
          <template #meta><slot name="meta" :item="items[i]" /></template>
          <template #actions><slot name="actions" :item="items[i]" /></template>
        </StreamRow>
      </div>
      <Transition name="held">
        <button
          v-if="held"
          class="held"
          :style="{ top: `${heldTop + 8}px` }"
          @mousedown.prevent
          @click="flush"
        >
          <ArrowUp class="text-icon" />{{ held }} new
        </button>
      </Transition>
      <div v-if="popover" v-overlay-scroll="'y'" class="popover popup-menu" :class="popover">
        <button
          v-for="it in popoverItems"
          :key="it.key"
          :data-id="it.id"
          @mousedown.prevent
          @click="goTo(it.key)"
        >
          {{ it.title }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.stream {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.stage {
  position: relative;
  flex: 1;
  min-height: 0;
}

.scroll {
  position: absolute;
  inset: 0;
  overflow-y: auto;
}

.cards {
  padding: var(--space-3) var(--space-3) 0;
}

.card {
  margin-bottom: var(--space-3);
  overflow: hidden;
  background: var(--ground);
  border-radius: var(--radius-2);
  /* border 는 제목 줄을 1px 밀어, 카드 위치로 계산한 붙는 자리와 어긋난다. */
  outline: 1px solid var(--line);
  outline-offset: -1px;
}

.row.ghost {
  visibility: hidden;
}

.row.flash,
.more.flash {
  background: color-mix(in srgb, var(--hdr), var(--accent) 25%);
}

.body {
  padding: var(--space-5) var(--space-6) var(--space-6);
}

/* 접은 카드에도 투명한 선을 두어, 접고 펼 때 제목 줄의 글자가 0.5px 오르내리지 않게 한다. */
.card > .row {
  border-bottom-color: transparent;
}

.card > .row.open {
  border-bottom-color: var(--line);
}

.pins {
  position: absolute;
  left: 6px;
  right: 6px;
  z-index: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* 좌우 선을 border 로 두면 붙은 제목 줄이 카드 안에 있을 때보다 1px 안으로 들어가, 붙는 순간 글자가 흔들린다. */
.pins::after {
  content: '';
  position: absolute;
  inset: 0;
  border: solid var(--line);
  border-width: 0 1px;
  pointer-events: none;
}

.pins.top {
  top: 0;
  box-shadow: 0 2px 6px rgb(0 0 0 / 25%);
}

.pins.bottom {
  bottom: 0;
  box-shadow: 0 -2px 6px rgb(0 0 0 / 25%);
}

.pins.bottom .row,
.pins.bottom .more {
  border-top: 1px solid var(--line);
  border-bottom: none;
}

/* 넘친 제목 줄은 화면에서 먼 쪽 — 아래쪽 묶음에서는 맨 아래다. */
.pins.bottom .more {
  order: 1;
}

button {
  font: inherit;
  color: inherit;
  background: none;
  border: none;
  cursor: pointer;
}

.more {
  display: block;
  box-sizing: border-box;
  width: 100%;
  height: var(--row-h);
  background: var(--hdr);
  border-bottom: 1px solid var(--line);
  color: var(--faint);
  font-size: var(--text-2);
}

/* 넘친 제목들이 바로 옆의 붙은 제목 줄 뒤에 포개져 있는 것처럼 보이도록, 줄 안에 바깥쪽으로 갈수록 좁아지는 카드 두 장을 그린다.
   붙은 제목 묶음의 좌우 선이 이 줄까지 이어지면 카드가 상자 안에 든 것처럼 보이므로, 좌우 선은 이 줄을 빼고 긋는다. */
.more {
  position: relative;
  isolation: isolate;
  padding-top: 7px;
  background: var(--ground);
}

.more,
.pins.bottom .more {
  border: none;
}

.pins.top.has-more::after {
  top: var(--row-h);
  border-width: 1px 1px 0;
  border-radius: var(--radius-2) var(--radius-2) 0 0;
}

.pins.bottom.has-more::after {
  bottom: var(--row-h);
  border-width: 0 1px 1px;
  border-radius: 0 0 var(--radius-2) var(--radius-2);
}

.pins.top.has-more .row:first-of-type {
  border-radius: var(--radius-2) var(--radius-2) 0 0;
}

.pins.bottom.has-more .row:last-of-type {
  border-radius: 0 0 var(--radius-2) var(--radius-2);
}

.more::before,
.more::after {
  content: '';
  position: absolute;
  bottom: -1px;
  z-index: -1;
  border: 1px solid var(--line);
  border-radius: var(--radius-2) var(--radius-2) 0 0;
}

.more::before {
  top: 2px;
  left: 8px;
  right: 8px;
  background: color-mix(in srgb, var(--hdr), var(--ground) 50%);
}

.more::after {
  top: 6px;
  left: 4px;
  right: 4px;
  background: var(--hdr);
}

.more > span {
  position: relative;
}

.pins.bottom .more {
  padding: 0 0 7px;
}

.pins.bottom .more::before,
.pins.bottom .more::after {
  top: -1px;
  border-radius: 0 0 var(--radius-2) var(--radius-2);
}

.pins.bottom .more::before {
  bottom: 2px;
}

.pins.bottom .more::after {
  bottom: 6px;
}

.more:hover {
  color: var(--fg);
}

.held {
  position: absolute;
  left: 50%;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 12px;
  background: var(--accent);
  color: var(--ground);
  border-radius: 9999px;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  translate: -50% 0;
  box-shadow: 0 2px 8px rgb(0 0 0 / 30%);
  animation: held-bounce 1s ease-in-out infinite;
}

.held:hover {
  filter: brightness(1.1);
  animation-play-state: paused;
}

/* 가운데 맞춤을 `transform` 이 아니라 `translate` 로 하는 것은 `held-bounce` 의 `transform` 이 그 값을 덮지 않게 하기 위해서다. 나타날 때의 이동도 `translate` 를 바꾸므로 `-50%` 를 같이 적는다. */
.held-enter-active,
.held-leave-active {
  transition:
    opacity 0.15s,
    translate 0.15s;
}

.held-enter-from,
.held-leave-to {
  opacity: 0;
  translate: -50% -8px;
}

@keyframes held-bounce {
  50% {
    transform: translateY(4px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .held {
    animation: none;
  }

  .held-enter-active,
  .held-leave-active {
    transition: none;
  }
}

.popover {
  position: absolute;
  left: 10px;
  right: 10px;
  z-index: 2;
  max-height: 60%;
}

.popover.top {
  top: calc(var(--row-h) + 4px);
}

.popover.bottom {
  bottom: calc(var(--row-h) + 4px);
}

.popover button {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
