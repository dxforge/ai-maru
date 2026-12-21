<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  useTemplateRef,
  watch
} from 'vue'
import type { Position } from '../config/layout'
import { Play, Plus, SquareTerminal, X } from '@lucide/vue'
import { launcherIcon } from '../icons'
import AgentLogo from './AgentLogo.vue'
import {
  expandPath,
  filterRecent,
  isPathInput,
  joinDir,
  matchDirs,
  pathQuery,
  pickCommand,
  commandChoices,
  commandList,
  addable,
  type Row
} from '../launcher/query'
import { placeAnchored, type Anchor, type Placement } from '../launcher/anchor'
import { tildePath } from '../workspace/cwd'
import { arrowIndex, closeOnFocusLoss, revealSelected } from './palette'

export type LaunchWhere = 'workspace' | 'cell' | 'split-right' | 'split-down'

/**
 * `dir` 이 없으면 pane 을 여는 쪽이 정한 디렉토리(홈)에서 띄운다. `own` 은 workspace 의 명령 목록(`own` prop)에서 고른
 * 것이고 `dir` 은 그 workspace 의 디렉토리다. `add` 면 그 목록에 아직 없는 명령이라, 띄우면서 목록에 더한다.
 */
export type Launch = { dir?: string; command: string; where: LaunchWhere; own?: true; add?: true }

const WHERE_LABELS: Record<LaunchWhere, string> = {
  workspace: 'New Workspace',
  cell: 'New Cell',
  'split-right': 'Split Right',
  'split-down': 'Split Down'
}

/**
 * `at` 을 주면 디렉토리 단계 없이 그 디렉토리의 명령 단계로 열고, 고른 명령은 `at.where` 에 띄운다. 셸은 그 자리를 여는
 * 키로 열면 되므로 `at.shell` 이 아니면 목록에 두지 않는다. `at.anchor` 를 주면 창 아래 가운데(`position` 이 `top` 이면 위
 * 가운데)가 아니라 그 박스 바로 아래에 박스 폭으로 띄운다. 아래에 다 들어가지 않고 위가 더 넓으면 박스 위에 띄운다. 이때
 * 디렉토리와 자리를 적는 줄은 숨긴다. 박스가 이미 그 디렉토리를 보이기 때문이다.
 *
 * `own` 은 workspace 의 명령과 그 workspace 의 디렉토리다. `at` 과 함께 줄 때만 보인다. 목록의 앞에 두고, 친 명령을 더하는
 * 행과 지우는 버튼(`remove`)을 단다.
 */
const {
  position,
  commands,
  home = undefined,
  at = undefined,
  own = undefined
} = defineProps<{
  position: Position
  commands: readonly string[]
  home?: string
  at?: { dir?: string; where: LaunchWhere; shell?: boolean; anchor?: Anchor }
  own?: { dir: string; commands: readonly string[] }
}>()
const emit = defineEmits<{ launch: [launch: Launch]; remove: [command: string]; close: [] }>()

const input = useTemplateRef<HTMLInputElement>('input')
const query = ref('')
const recent = shallowRef<readonly string[]>([])
const ownCommands = computed(() => (at && own ? own.commands : []))
const list = computed(() => commandList(commands, !at || at.shell === true, ownCommands.value))
/** 마지막으로 띄운 명령. 명령 단계에서 처음 고르는 행이다. */
const command = ref(commands[0])
const problem = ref<string | null>(null)
let launching = false

const loaded = window.maru.launcherState().then((state) => {
  recent.value = state.recent
  command.value = pickCommand(list.value, state.command)
})
watch(list, (l) => (command.value = pickCommand(l, command.value)))

/** 디렉토리를 고른 뒤의 명령 단계. `query` 는 돌아갈 때 되살릴 디렉토리 단계의 입력이다. */
const chosen = shallowRef<{ dir?: string; label: string; query: string } | null>(
  at
    ? { dir: at.dir, label: at.dir === undefined ? '~' : tildePath(at.dir, home), query: '' }
    : null
)

const dirs = shallowRef<{ parent: string; names: string[] } | null>(null)
const path = computed(() => pathQuery(query.value, home))
let reads = 0
/** 마지막으로 요청한 하위 디렉토리 목록이다. Enter 는 이 목록이 온 뒤에 고른다. 목록이 오기 전에 누른 Enter 가 친 경로를 그대로 열면 안 되기 때문이다. */
let listing: Promise<void> = Promise.resolve()
watch(
  () => path.value?.parent,
  (parent) => {
    const read = ++reads
    if (parent === undefined) return
    // 입력이 바뀌는 동안 늦게 온 답이 새 답을 덮지 않게 마지막 요청의 답만 쓴다.
    listing = window.maru.listDirs(parent).then((names) => {
      if (read === reads) dirs.value = { parent, names }
    })
  },
  { immediate: true }
)

const pathMode = computed(() => !chosen.value && isPathInput(query.value))

const commandRows = computed(() =>
  commandChoices(list.value, query.value, ownCommands.value).map((r) => ({
    ...r,
    icon: launcherIcon(r.command)
  }))
)
/** 명령 행 뒤에 붙는, 친 명령을 workspace 에 더하는 행이다. */
const adding = computed(() => (at && own ? addable(query.value, list.value) : null))
/** workspace 의 명령과 공통 명령이 함께 보일 때 그 사이에 줄을 긋는 자리다. */
const divideAt = computed(() => {
  const i = commandRows.value.findIndex((r) => !r.own)
  return i > 0 ? i : -1
})

const rows = computed<Row[]>(() => {
  if (!pathMode.value) return filterRecent(recent.value, query.value, home)
  const q = path.value
  if (!q || dirs.value?.parent !== q.parent) return []
  return matchDirs(dirs.value.names, q.fragment).map((name) => ({
    path: joinDir(q.parent, name),
    label: q.prefix + name
  }))
})
// `/` 로 끝난 경로는 그 디렉토리를 다 친 것이므로 후보를 고르지 않고(-1) Enter 가 친 경로를 연다. 셸에서 `cd ~/a/` 를
// 치고 Enter 를 누르면 `~/a` 로 가는 것과 같다.
function initialIndex(): number {
  if (chosen.value)
    return query.value
      ? 0
      : Math.max(
          0,
          commandRows.value.findIndex((r) => r.command === command.value)
        )
  return path.value?.fragment === '' ? -1 : 0
}
const index = ref(initialIndex())
// 최근 목록과 기억한 명령은 런처를 연 뒤에 온다. 온 뒤에 첫 선택을 다시 두어, 디렉토리 단계에서는 최근 목록의 첫 행을,
// 명령 단계로 바로 뜨는 chord 목록에서는 기억한 명령을 고른다.
void loaded.then(() => {
  if (!query.value) index.value = initialIndex()
})
watch([query, chosen], () => {
  index.value = initialIndex()
  problem.value = null
})
revealSelected(useTemplateRef<HTMLUListElement>('list'), index)

const count = computed(() =>
  chosen.value ? commandRows.value.length + (adding.value ? 1 : 0) : rows.value.length
)
// 명령을 지워 행이 줄면 선택을 남은 행 안으로 옮긴다.
watch(count, (n) => {
  if (index.value >= n) index.value = Math.max(0, n - 1)
})

const empty = computed(() => {
  if (chosen.value) return 'No matching commands'
  if (pathMode.value) return 'Enter opens the typed path'
  return recent.value.length ? 'No matching directories' : 'No recent directories'
})

/** 고른 행이 workspace 의 명령이거나 더하는 행이면 workspace 의 디렉토리에서 뜬다. */
const ownSelected = computed(() => {
  if (!own || !at) return false
  const row = commandRows.value[index.value]
  return row ? row.own : index.value === commandRows.value.length && adding.value !== null
})

const section = computed(() => {
  if (chosen.value && ownSelected.value) return tildePath(own!.dir, home)
  if (chosen.value) return chosen.value.label
  return pathMode.value ? 'Open directory' : 'Recent'
})

const panel = useTemplateRef<HTMLElement>('panel')
/**
 * `at.anchor` 로 띄운 런처의 자리다. 줄지 않은 높이를 재야 정할 수 있어 DOM 에 넣은 뒤에 정한다. 정한 자리는 화면에 그리기
 * 전에 반영되므로 처음 자리를 숨기지 않는다. 숨기면 `onMounted` 의 `focus` 가 입력창에 들지 않는다.
 */
const placed = shallowRef<Placement | null>(null)
onMounted(() => {
  const el = panel.value
  const items = el?.querySelector('.list')
  if (!at?.anchor || !el || !items) return
  const natural = el.offsetHeight - items.clientHeight + items.scrollHeight
  placed.value = placeAnchored(at.anchor, { width: innerWidth, height: innerHeight }, natural)
})
/** 입력창이 놓인 쪽이다. 박스 아래에 뜨면 박스에 붙는 위쪽이고, 위로 뒤집히면 아래쪽이다. */
const side = computed<Position>(() => {
  if (!at?.anchor) return position
  return placed.value?.side === 'above' ? 'bottom' : 'top'
})
const panelStyle = computed(() => {
  const a = at?.anchor
  if (!a) return undefined
  const p = placed.value
  const box = { position: 'absolute', margin: 0 } as const
  if (!p) return { ...box, left: `${a.left}px`, top: `${a.bottom}px`, width: `${a.width}px` }
  return {
    ...box,
    left: `${p.left}px`,
    width: `${p.width}px`,
    maxHeight: `${p.maxHeight}px`,
    [p.side === 'below' ? 'top' : 'bottom']: `${p.offset}px`
  }
})

const focus = (): void => input.value?.focus()
defineExpose({ focus })
onMounted(focus)
const onBlur = closeOnFocusLoss(input, () => emit('close'))

function target(): Row | undefined {
  const row = rows.value[index.value]
  if (row) return row
  return pathMode.value ? { path: expandPath(query.value, home), label: query.value } : undefined
}

async function launch(
  dir: string | undefined,
  cmd: string,
  cell: boolean,
  mine: { own?: true; add?: true } = {}
): Promise<void> {
  if (launching) return
  launching = true
  try {
    if (at) {
      // 띄울 pane 은 기록이 끝나기를 기다릴 까닭이 없다. 실패는 main 이 로그로 남긴다.
      void window.maru.launchedCommand(cmd)
      const from = mine.own && own ? own.dir : dir
      emit('launch', { dir: from, command: cmd, where: at.where, ...mine })
      return
    }
    const r = await window.maru.launched(dir!, cmd)
    if (!r.ok) {
      problem.value = r.reason
      return
    }
    emit('launch', { dir, command: cmd, where: cell ? 'cell' : 'workspace' })
  } finally {
    launching = false
  }
}

/** `given` 을 주지 않으면 최근 목록과 하위 디렉토리 목록이 온 뒤의 선택으로 고른다. 그 전에 고르면 아직 오지 않은 후보를 빠뜨린다. */
async function choose(given?: Row): Promise<void> {
  await nextTick()
  await Promise.all([loaded, listing])
  // 기다리는 동안 누른 Enter·클릭이 먼저 명령 단계로 넘겼으면, 그 사이 바뀐 목록에서 다시 고르지 않는다.
  if (chosen.value) return
  const row = given ?? target()
  if (row === undefined) return
  chosen.value = { dir: row.path, label: row.label.replace(/(?<=.)\/+$/, ''), query: query.value }
  query.value = ''
}

function back(): void {
  const c = chosen.value
  if (!c || at) return
  chosen.value = null
  query.value = c.query
}

async function enter(cell: boolean): Promise<void> {
  const c = chosen.value
  if (!c) {
    void choose()
    return
  }
  // 기억한 명령이 오기 전에 누른 Enter 도 그 명령을 띄운다.
  await loaded
  launchAt(index.value, c.dir, cell)
}

function launchAt(i: number, dir: string | undefined, cell: boolean): void {
  const row = commandRows.value[i]
  if (row) void launch(dir, row.command, cell, row.own ? { own: true } : {})
  else if (i === commandRows.value.length && adding.value !== null)
    void launch(dir, adding.value, cell, { own: true, add: true })
}

const meta = ref(false)
const resetMeta = (): void => {
  meta.value = false
}
// ⌘ 를 쥔 채 창을 떠나면 keyup 이 오지 않는다.
onMounted(() => window.addEventListener('blur', resetMeta))
onUnmounted(() => window.removeEventListener('blur', resetMeta))

async function forget(row: Row): Promise<void> {
  recent.value = (await window.maru.forgetLaunch(row.path)).recent
  index.value = Math.min(index.value, Math.max(0, rows.value.length - 1))
}

function atEnd(el: HTMLInputElement): boolean {
  return el.selectionStart === el.value.length && el.selectionEnd === el.value.length
}

function onKeydown(e: KeyboardEvent): void {
  meta.value = e.metaKey
  if (e.isComposing) return
  const row = chosen.value ? undefined : rows.value[index.value]
  const ownRow = chosen.value ? commandRows.value[index.value] : undefined
  const n = count.value
  const moved = arrowIndex(e.key, index.value, n)
  if (moved !== undefined) index.value = moved
  else if (e.key === 'Enter') void enter(e.metaKey)
  // ⌘⌫ 는 입력창에서 커서 앞을 줄 처음까지 지우는 키라, 최근 목록의 행 지우기는 ⇧⌘⌫ 에 둔다.
  else if (e.key === 'Backspace' && e.metaKey && e.shiftKey && row && !pathMode.value)
    void forget(row)
  else if (e.key === 'Backspace' && e.metaKey && e.shiftKey && ownRow?.own)
    emit('remove', ownRow.command)
  else if (e.key === 'Backspace' && chosen.value && query.value === '') back()
  else if (e.key === 'Tab') {
    if (row) query.value = `${row.label}/`
  } else if (e.key === 'ArrowRight' && row && pathMode.value && atEnd(e.target as HTMLInputElement))
    query.value = `${row.label}/`
  else if (e.key === 'Escape') {
    if (chosen.value && !at) back()
    else emit('close')
  } else return
  e.preventDefault()
}
</script>

<template>
  <div class="palette-backdrop" :class="side" @mousedown.self.prevent="emit('close')">
    <div
      ref="panel"
      class="palette launcher"
      :style="panelStyle"
      @mousedown="(e) => e.target !== input && e.preventDefault()"
    >
      <input
        ref="input"
        v-model="query"
        class="query text-input"
        :placeholder="
          chosen ? 'Choose a command' : 'Filter recent directories, or type a path from ~ or /'
        "
        spellcheck="false"
        @keydown="onKeydown"
        @keyup="(e) => (meta = e.metaKey)"
        @blur="onBlur"
      />
      <ul v-if="chosen" ref="list" v-overlay-scroll="'y'" class="list">
        <li v-if="problem" class="problem">{{ problem }}</li>
        <template v-for="(r, i) in commandRows" :key="r.command">
          <li v-if="i === divideAt" class="divider" role="separator" />
          <li
            class="item"
            :class="{ selected: i === index, own: r.own }"
            @mousemove="index = i"
            @click="(e) => launchAt(i, chosen!.dir, e.metaKey)"
          >
            <span class="program"
              ><span class="program-icon"
                ><SquareTerminal
                  v-if="r.icon === 'terminal'"
                  class="text-icon"
                  data-icon="terminal" /><Play
                  v-else-if="r.icon === 'running'"
                  class="text-icon"
                  data-icon="running" /><AgentLogo v-else :agent="r.icon" /></span
              ><span class="path">{{ r.label }}</span></span
            >
            <button
              v-if="r.own"
              v-tooltip="{ text: 'Remove from this workspace', keys: '⇧⌘⌫' }"
              class="remove"
              aria-label="Remove from this workspace"
              @click.stop="emit('remove', r.command)"
            >
              <X class="text-icon" />
            </button>
          </li>
        </template>
        <li
          v-if="adding !== null"
          class="item add"
          :class="{ selected: index === commandRows.length }"
          @mousemove="index = commandRows.length"
          @click="(e) => launchAt(commandRows.length, chosen!.dir, e.metaKey)"
        >
          <span class="program"
            ><span class="program-icon"><Plus class="text-icon" /></span
            ><span class="path">Add '{{ adding }}' to this workspace</span></span
          >
        </li>
        <li v-if="!commandRows.length && adding === null" class="empty">{{ empty }}</li>
      </ul>
      <ul v-else ref="list" v-overlay-scroll="'y'" class="list">
        <li v-if="problem" class="problem">{{ problem }}</li>
        <li
          v-for="(r, i) in rows"
          :key="r.path"
          class="item"
          :class="{ selected: i === index }"
          @mousemove="index = i"
          @click="choose(r)"
        >
          <span class="path">{{ r.label }}</span>
          <button
            v-if="!pathMode"
            v-tooltip="{ text: 'Remove from recent', keys: '⇧⌘⌫' }"
            class="remove"
            aria-label="Remove from recent"
            @click.stop="forget(r)"
          >
            <X class="text-icon" />
          </button>
        </li>
        <li v-if="!rows.length" class="empty">{{ empty }}</li>
      </ul>
      <div v-if="!at?.anchor" class="section">
        <span class="path" :class="{ label: !chosen }">{{ section }}</span>
        <span v-if="chosen" class="where">{{
          WHERE_LABELS[at?.where ?? (meta ? 'cell' : 'workspace')]
        }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.program {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  min-width: 0;
}

.program-icon {
  display: flex;
  justify-content: center;
  flex: none;
  width: 16px;
  color: var(--muted);
  font-size: 14px;
}

.section {
  display: flex;
  justify-content: space-between;
  gap: var(--space-5);
  flex: none;
  padding: var(--space-3) var(--space-5);
  border-bottom: 1px solid var(--line);
  color: var(--muted);
  font-size: var(--text-1);
  font-weight: 600;
}

/* 아래 팔레트는 입력줄을 아래에 두려고 column-reverse 로 그리므로 DOM 의 역순으로 헤더가 목록 위에 놓인다. 위 팔레트는 입력줄과 목록 사이로 옮긴다. */
.top .section {
  order: 1;
  padding: 0 var(--space-5) var(--space-3);
}

.top .list {
  order: 2;
  padding: var(--space-2) 0 var(--space-3);
}

/* 명령 단계의 헤더는 디렉토리 경로라, 대소문자를 바꾸면 다른 경로로 읽힌다. */
.label {
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.where {
  flex: none;
  font-weight: normal;
}

.divider {
  margin: var(--space-2) 0;
  border-top: 1px solid var(--line);
}

.remove {
  flex: none;
  visibility: hidden;
  margin: 0 calc(-1 * var(--space-2)) 0 var(--space-4);
  padding: 0 var(--space-2);
  border: none;
  background: none;
  color: var(--muted);
  font-size: 10px;
  line-height: inherit;
  cursor: pointer;
}

.item:hover .remove {
  visibility: visible;
}

.remove:hover {
  color: var(--fg);
}

.path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.problem {
  padding: var(--space-2) var(--space-5);
  color: var(--error);
}
</style>
