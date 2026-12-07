<script setup lang="ts">
import { computed, onBeforeUnmount, useTemplateRef, watch } from 'vue'
import { BlockHighlighter, hasCodeBlock } from '../canvas/codeBlocks'
import { drawDiagrams, hasDiagram } from '../canvas/diagrams'
import { fillBody } from '../canvas/fill'
import { drawSvgBlocks, hasSvgBlock } from '../canvas/svgBlocks'
import { isFootnoteId } from '../canvas/footnotes'
import { zoomImage } from '../canvas/zoomBox'
import { loadMermaid } from '../canvas/mermaid'
import { bodyOf, codeBodyOf, type CanvasEntry } from '../canvas/store'
import { onUserScroll } from '../canvas/userScroll'
import { prefersDark } from '../colorScheme'
import { HoverScrollbars } from '../overlayScroll'
import CodeView from './CodeView.vue'

const { doc, zoom } = defineProps<{ doc: CanvasEntry; zoom: number }>()
const root = useTemplateRef<HTMLElement>('root')

// 첫 묶음은 렌더할 때 넣는다. 카드를 펼치거나 넣은 뒤 `CardStream` 이 카드 자리를 재는 post watcher 가 이 컴포넌트의
// watcher 보다 먼저 돌아, 그때 본문이 비어 있으면 잘못 잰 자리로 스크롤하기 때문이다.
// 같은 id 로 다시 온 문서는 `body.id` 를 key 로 새 요소에 그린다. `v-html` 은 첫 묶음을 감싼 요소의 내용만 바꾸므로,
// 같은 요소에 그리면 앞 문서의 나머지 묶음이 남는다.
const body = computed(() => bodyOf(doc))
const first = computed(() => body.value?.html(0) ?? '')
const code = computed(() => codeBodyOf(doc))
// 요소가 바뀌거나 사라지면(같은 id 로 이미지가 오면 이 컴포넌트는 남고 요소가 이미지 요소로 바뀐다) 앞 요소에 붙이던 것을 멈춘다.
let fill: ReturnType<typeof fillBody> | undefined
let blocks: BlockHighlighter | undefined
function reset(): void {
  fill?.stop()
  fill = undefined
  blocks?.stop()
  blocks = undefined
  waiting = undefined
  unwatch?.()
  unwatch = undefined
  scrollbars.release()
}
watch(
  root,
  (el) => {
    reset()
    if (!el || !body.value) return
    blocks = new BlockHighlighter(el, body.value.highlights)
    added(first.value)
    fill = fillBody(el, body.value, added)
  },
  { flush: 'post' }
)
// 글자 배율이 바뀌면 그린 직후에 화면 밖 묶음의 어림 높이를 다시 잰다. `CardStream` 은 그 뒤에 읽던 자리로 스크롤을 맞춘다.
watch(
  () => zoom,
  () => fill?.measure(),
  { flush: 'post' }
)

function added(html: string): void {
  if (hasDiagram(html)) draw()
  if (hasSvgBlock(html) && root.value) drawSvgBlocks(root.value)
  if (hasCodeBlock(html)) blocks?.scan()
  if (waiting) jumpTo(waiting)
}

// 각주 번호·↩ 를 누르면 이 문서 안에서 대상을 찾아 스크롤하고, 기본 해시 이동은 막는다. 해시 이동은 창의 주소를
// 바꾸고, 아직 붙지 않은 묶음 안의 대상으로는 가지 못하기 때문이다. 정의는 마지막 묶음에 있으므로, 그 묶음이 아직 붙지
// 않았으면 붙은 뒤에 간다.
let waiting: string | undefined
function follow(e: MouseEvent): void {
  const href = (e.target as Element).closest('a')?.getAttribute('href')
  if (!href?.startsWith('#') || !isFootnoteId(href.slice(1))) return
  e.preventDefault()
  waiting = href.slice(1)
  watchUser()
  jumpTo(waiting)
}

// 각주 점프가 마지막 묶음을 기다리거나 `scrollTo` 가 scrollTop 을 맞추는 동안 사용자가 스크롤을 옮기면(`onUserScroll`) 그
// 점프를 버린다. 묶음이 붙은 뒤 다른 곳을 읽던 화면이 정의로 끌려가지 않게 하기 위해서다.
let unwatch: (() => void) | undefined
function watchUser(): void {
  const doc = root.value
  const scroller = doc && scrollParent(doc)
  if (unwatch || !scroller) return
  unwatch = onUserScroll(doc, scroller, () => {
    waiting = undefined
    jumps++
  })
}

let jumps = 0
function jumpTo(id: string): void {
  const target = root.value?.querySelector<HTMLElement>(`#${id}`)
  if (!target) return
  waiting = undefined
  void scrollTo(target, ++jumps)
}

// 화면 밖 묶음의 높이는 어림값이라, 스크롤해 대상 위의 묶음이 그려지면 대상이 움직인다. 그래서 대상이 제자리에 설 때까지
// 프레임마다 다시 맞춘다. 맞출 수 없는 자리(문서 끝)면 scrollTop 이 바뀌지 않아 멈춘다. 대상이 문서에서 떨어졌거나
// 그려지지 않으면(닫힌 `<details>` 안) 자리가 없으므로 멈춘다.
async function scrollTo(target: HTMLElement, jump: number): Promise<void> {
  const scroller = scrollParent(target)
  if (!scroller) return
  const margin = parseFloat(getComputedStyle(target).scrollMarginTop) || 0
  for (let i = 0; i < 10 && jump === jumps; i++) {
    if (!target.isConnected || !target.getClientRects().length) return
    const from = scroller.scrollTop
    scroller.scrollTop =
      from + target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - margin
    if (Math.abs(scroller.scrollTop - from) < 1) return
    await new Promise(requestAnimationFrame)
  }
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement)
    if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p
  return null
}

function draw(): void {
  if (root.value && body.value)
    void drawDiagrams(root.value, body.value.diagrams, prefersDark.value, loadMermaid)
}
// 다이어그램을 그린 적 없는 본문은 다시 그릴 것이 없다. `drawDiagrams` 는 블록을 찾으면 바로 캐시를 채운다.
watch(prefersDark, () => {
  if (body.value?.diagrams.size) draw()
})

const scrollbars = new HoverScrollbars()
const classic = scrollbars.classic
function hover(e: PointerEvent): void {
  if (!classic) return
  const target = e.target as Element
  for (const [selector, axis] of [
    ['pre', 'x'],
    ['.table-view', 'x'],
    ['.zoom-view', 'both']
  ] as const) {
    const block = target.closest<HTMLElement>(selector)
    if (block) scrollbars.attach(block, axis)
  }
}
onBeforeUnmount(reset)
</script>

<template>
  <!-- 첫 묶음은 따로 감싼다. `fillBody` 가 그 높이로 나머지 묶음의 높이를 어림한다. -->
  <div
    v-if="doc.kind === 'markdown'"
    :key="body?.id"
    ref="root"
    class="markdown zoomable"
    :class="{ classic }"
    :style="{ fontSize: `${zoom}em` }"
    @pointerover="hover"
    @click="follow"
  >
    <!-- eslint-disable-next-line vue/no-v-html -- MarkdownBody 가 낸 HTML 이다. lexing 한 묶음은 DOMPurify 로 걸렀고, 글자 묶음은 escape 했다 -->
    <div v-html="first" />
  </div>
  <CodeView v-else-if="code" :key="code.id" :body="code" :style="{ '--text-zoom': zoom }" />
  <!-- 같은 id 로 다른 이미지가 오면 `doc.url` 을 key 로 새 요소에 그린다. 앞 이미지에 붙인 확대·축소를 남기지 않기 위해서다.
       이미지 요소에도 `ref="root"` 를 다는 것은, `root` 가 바뀌면 `watch(root)` 의 `reset()` 이 앞 이미지에 씌운 스크롤바를
       해제하기 때문이다. -->
  <div
    v-else-if="doc.kind === 'image'"
    :key="doc.url"
    ref="root"
    class="image-doc zoomable"
    :class="{ classic }"
    @pointerover="hover"
  >
    <div class="zoom">
      <div class="zoom-view">
        <img
          class="image"
          :src="doc.url"
          :alt="doc.title"
          @load="zoomImage($event.target as HTMLImageElement)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.image {
  max-width: 100%;
}

.markdown :deep(a) {
  color: var(--accent);
}

.markdown :deep(code) {
  font-family: var(--font-mono), monospace;
  font-size: 0.9em;
  background: var(--raised);
  padding: 0.1em 0.3em;
  border-radius: var(--radius-1);
}

.markdown :deep(pre) {
  overflow-x: auto;
  padding: var(--space-4) var(--space-5);
  background: var(--raised);
  border-radius: var(--radius-1);
}

/* 고전 스크롤바 설정에서 스크롤바를 씌우기 전의 블록이 시스템 스크롤바로 높이를 바꾸지 않게 한다. */
.markdown.classic :deep(pre),
.markdown.classic :deep(.table-view),
.zoomable.classic :deep(.zoom-view) {
  scrollbar-width: none;
}

.markdown :deep(.plain) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.markdown :deep(pre code) {
  padding: 0;
  background: none;
}

/* 강조한 코드 블록의 색은 `CodeView` 의 `.text` 처럼 `prefers-color-scheme` 으로 고른다. sanitize 가 `span` 을 남기지
   않으므로, 코드 블록 안의 `span` 은 `BlockHighlighter` 가 넣은 것뿐이다. */
.markdown :deep(pre code span) {
  color: var(--shiki-light);
}

@media (prefers-color-scheme: dark) {
  .markdown :deep(pre code span) {
    color: var(--shiki-dark);
  }
}

.markdown :deep(blockquote) {
  margin: 0;
  padding-left: var(--space-5);
  border-left: 3px solid var(--faint);
  color: var(--muted);
}

/* `overflow-y` 를 `hidden` 으로 두는 것은, 비우면 `auto` 로 계산되어 `scrollParent` 가 표 안의 각주 번호에서 이 요소를
   스크롤러로 고르기 때문이다. */
.markdown :deep(.table-view) {
  overflow: auto hidden;
}

/* `min-content` 가 카드보다 넓어 스크롤하는 표는 글이 긴 열이 가장 긴 낱말 폭까지 줄지 않게 `min-content` 보다 넓힌다. 자동 표
   레이아웃은 넓힌 폭을 열마다 (`max-content` - `min-content`) 비율로 나누므로 두 폭이 같은 열은 넓어지지 않는다. 16em 은
   폭 406px 카드에서 표 둘의 높이를 재어 골랐다. 0em 에서 319px·467px, 16em 과 20em 에서 140px·131px, 24em 에서
   140px·109px 이었다. */
.markdown :deep(table) {
  border-collapse: collapse;
  /* `align` 속성의 float 는 카드보다 넓은 표를 스크롤할 수 없는 왼쪽으로 넘긴다. */
  float: none;
  width: calc-size(fit-content, size + clamp(0px, (size - 100%) * 999, 16em));
  max-width: max-content;
}

/* cell 안의 표는 카드에 들어가도 위의 폭을 주면 넓어져 옆 열을 좁힌다. */
.markdown :deep(table table) {
  width: auto;
}

.markdown :deep(table[align='right']) {
  margin-left: auto;
}

.markdown :deep(th),
.markdown :deep(td) {
  padding: var(--space-2) var(--space-4);
  border: 1px solid var(--line);
  /* 기본값에서는 한국어를 글자마다 끊을 수 있으므로, 한국어 열이 끊을 곳 없는 인라인 코드 열에 폭을 내주고 한 글자
     폭까지 줄어든다. */
  word-break: keep-all;
}

.zoomable :deep(.zoom) {
  position: relative;
  /* `attachZoom`(`zoomBox.ts`)의 fit 은 Canvas 에 보이는 높이에서 이 값을 위아래로 뺀 높이에 맞춘다. 블록이 가려졌으면
     이만큼 띄워 보이게 스크롤한다. 위아래에 붙는 카드 제목 묶음에 블록이 가리지 않게 하기 위해서다. `--pinned-top`·
     `--pinned-bottom` 은 `CardStream` 이 카드마다 둔다. */
  scroll-margin: calc(var(--pinned-top) + var(--space-3)) 0
    calc(var(--pinned-bottom) + var(--space-3));
}

/* 블록보다 작은 그림(다이어그램·이미지)은 가로·세로 가운데에 두고, 크면 블록 안에서 스크롤한다. flex 의 auto margin 은 넘칠 때 0 이
   되어 왼쪽·위 끝까지 스크롤할 수 있다. */
.zoomable :deep(.zoom-view) {
  display: flex;
  overflow: auto;
}

.zoomable :deep(.zoom-view.pannable) {
  cursor: grab;
}

.zoomable :deep(.zoom-view.dragging) {
  cursor: grabbing;
}

.zoomable :deep(.zoom-view > *) {
  flex: none;
  margin: auto;
}

.zoomable :deep(.zoom-bar) {
  position: absolute;
  top: var(--space-2);
  right: var(--space-2);
  display: flex;
  gap: var(--space-1);
  padding: var(--space-1);
  background: var(--raised);
  border: 1px solid var(--line);
  border-radius: var(--radius-2);
  font-size: var(--text-1);
  color: var(--fg);
  visibility: hidden;
}

.zoomable :deep(.zoom:hover .zoom-bar) {
  visibility: visible;
}

.zoomable :deep(.zoom-bar button) {
  font: inherit;
  color: inherit;
  background: none;
  border: none;
  cursor: pointer;
}

/* 위의 `background: none` 이 `.icon-button:hover` 보다 앞서므로 hover 색을 다시 둔다. */
.zoomable :deep(.zoom-bar button:hover) {
  background: var(--hover);
}

.zoomable :deep(.zoom-controls) {
  display: contents;
}

/* 원문을 보이는 동안(`attachZoom` 의 원문 버튼)은 그림과 확대·축소 버튼을 숨긴다. */
.zoomable :deep(.zoom.source > .zoom-view),
.zoomable :deep(.zoom.source .zoom-controls) {
  display: none;
}

.zoomable :deep(.zoom-bar button[aria-pressed='true']) {
  color: var(--accent);
}

.zoomable :deep(.zoom-sep) {
  width: 1px;
  background: var(--line);
}

.zoomable :deep(.zoom-reset) {
  width: auto;
  min-width: 36px;
  padding: 0 var(--space-2);
}

/* `svg` 블록(`svgBlocks.ts`) 안 `<style>` 이 루트 `svg` 에 `position: fixed` 를 주어도 블록 밖 앱 화면을 덮지 않게 한다.
   `contain: layout paint` 로 이 요소가 containing block 이 되고, 밖으로 나간 부분은 그리지 않는다. 블록 안 스타일은 shadow
   root 밖인 이 요소를 바꾸지 못한다. */
.markdown :deep(.svg-block .zoom-view) {
  contain: layout paint;
}

.markdown :deep(.diagram-error) {
  color: var(--error);
  font-size: var(--text-1);
}

.markdown :deep([id]) {
  scroll-margin-top: calc(var(--pinned-top, 0px) + var(--space-4));
}

.markdown :deep(sup:has(> a[id*='-fnref-'])),
.markdown :deep(sup[id*='-fnref-']) {
  margin-left: var(--space-1);
}

.markdown :deep(.footnotes) {
  padding-left: var(--space-6);
  color: var(--muted);
}

.markdown :deep(.footnotes li > *) {
  margin-block: var(--space-2);
}

.markdown :deep(.footnotes li + li) {
  margin-top: var(--space-4);
}

.markdown :deep(hr) {
  border: none;
  border-top: 1px solid var(--line);
}
</style>
