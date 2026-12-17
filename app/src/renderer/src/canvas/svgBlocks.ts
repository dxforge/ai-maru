import DOMPurify, { type Config } from 'dompurify'
import { backgroundOf, diagramPng } from './copyImage'
import { diagramError, naturalSize, zoomFrame } from './diagrams'
import { attachZoom } from './zoomBox'

// `marked` 는 펜스 블록을 `<code class="language-*">` 로 내고, sanitize 의 `uponSanitizeAttribute` hook(`markdown.ts`)이
// 이 `class` 를 남긴다. 마크다운에 직접 쓴 `<code>` 는 `class` 앞에 다른 속성이 올 수 있다(`codeBlocks.ts` 의 `BLOCK`).
const BLOCK = /<code\b[^>]*\bclass="language-svg"/

export function hasSvgBlock(html: string): boolean {
  return BLOCK.test(html)
}

/**
 * 블록 안에서 쓰는 테마 색 변수다. `canvas-markdown` skill 이 이 이름들을 claude 에게 알린다(`docs/contracts/claude-integration.md`).
 * 앱 루트의 색 변수(`App.vue` 가 `uiColors` 로 넣는다)는 shadow root 안에도 상속된다. `--bg`·`--surface` 는 `SVG_BASE` 가
 * 앱 변수 `--ground`·`--raised` 에 붙인 이름이다.
 */
export const THEME_VARS = [
  '--fg',
  '--bg',
  '--surface',
  '--muted',
  '--faint',
  '--line',
  '--accent',
  '--red',
  '--green',
  '--yellow',
  '--blue',
  '--magenta',
  '--cyan'
] as const

// `SVG_BASE` 는 이 class 를 단 루트 `svg` 에만 기본 `fill` 을 건다. 안에 둔 `svg` 에도 걸면 그 `svg` 가 바깥 `<g>` 의 `fill` 을 상속하지 못하기 때문이다.
const ROOT = 'svg-block-root'

// `fill` 을 적지 않은 도형과 글자는 기본값 검정 대신 글자색으로 칠한다. 검정은 어두운 테마에서 보이지 않기 때문이다.
// `:where` 로 specificity 를 0 으로 두어, 블록 안 `<style>` 의 `svg { fill: … }` 이 이 규칙을 이긴다.
const SVG_BASE = `:host { --bg: var(--ground); --surface: var(--raised); }
:where(svg.${ROOT}) { display: block; flex: none; margin: auto; max-width: 100%; height: auto; color: var(--fg); }
:where(svg.${ROOT}:not([fill])) { fill: currentColor; }`

// SVG 요소·속성과 `<style>` 만 남긴다. 스크립트, `foreignObject` 와 그 안의 HTML, 앱 창 맨 위(top layer)에 뜨는 `dialog`·
// popover, 이벤트 속성(`on*`), `javascript:` 주소는 이 profile 에 없어 지워진다.
const CONFIG = {
  USE_PROFILES: { svg: true, svgFilters: true },
  // 맨 앞의 `<style>` 을 남긴다. 없으면 DOMPurify 가 문서로 파싱할 때 `<head>` 로 옮겨져 지워진다.
  FORCE_BODY: true,
  // `head`·`title` 처럼 `document` 의 속성과 같은 `id`·`name` 도 남긴다. 블록은 shadow tree 에 들어가 `document`·`window` 의
  // 이름 속성이 되지 않으므로 DOM clobbering 이 생기지 않는다. 지우면 그 `id` 를 `url(#…)` 로 가리키는 marker·그라데이션이 빠진다.
  SANITIZE_DOM: false,
  RETURN_DOM_FRAGMENT: true as const
} satisfies Config

let purify: typeof DOMPurify | undefined
// 본문 sanitize(`markdown.ts`)의 hook 이 걸리지 않게 따로 만든다.
const sanitizer = (): typeof DOMPurify => (purify ??= DOMPurify())

// DOMPurify 는 파서가 `<body>` 없는 문서를 돌려주면 null 을 낸다. 3.5.0 의 타입은 이 null 을 드러내지 않으므로 넓혀서 받는다.
export function sanitizeSvg(source: string): DocumentFragment {
  const clean = sanitizer().sanitize(source, CONFIG) as DocumentFragment | null
  if (!clean) throw new Error(NOT_PARSED)
  return clean
}

const drawn = new WeakSet<Element>()

/**
 * `el` 안의 `svg` 블록을 그린다. 블록마다 shadow root 를 둔 요소를 블록 바로 뒤에 넣고 블록은 숨긴다. 블록 안 `<style>` 이
 * 앱 화면에 새지 않고, 앱 CSS 가 블록 안에 걸리지 않게 하기 위해서다. 그리지 못한 블록은 코드를 그대로 두고 뒤에 오류
 * 한 줄을 넣는다. 이미 그린 블록은 건너뛰므로 묶음을 붙일 때마다 다시 불러도 된다.
 */
export function drawSvgBlocks(el: Element): void {
  for (const code of el.querySelectorAll('pre > code.language-svg')) {
    const pre = code.parentElement!
    if (drawn.has(pre)) continue
    drawn.add(pre)
    const out = svgBlock(code.textContent ?? '')
    pre.hidden = !out.classList.contains('diagram-error')
    pre.after(out)
  }
}

const NO_SVG = 'No <svg> element in the svg block'
const NO_SIZE = 'The <svg> element needs a viewBox or a numeric width and height'
const NOT_PARSED = 'The svg block could not be parsed'

type Prepared =
  | { clean: DocumentFragment; svg: SVGSVGElement; size: { width: number; height: number } }
  | { error: string }

function prepareSvg(source: string): Prepared {
  let clean: DocumentFragment
  try {
    clean = sanitizeSvg(source)
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
  const svg = clean.querySelector('svg')
  if (!svg) return { error: NO_SVG }
  const size = naturalSize(svg)
  return size ? { clean, svg, size } : { error: NO_SIZE }
}

export function svgError(source: string): string | undefined {
  const prepared = prepareSvg(source)
  return 'error' in prepared ? prepared.error : undefined
}

function svgBlock(source: string): HTMLElement {
  const prepared = prepareSvg(source)
  if ('error' in prepared) return diagramError(prepared.error)
  const { clean, svg, size } = prepared
  // `<svg>` 밖에 둔 `<style>` 은 SVG 의 `<style>` 로 바꿔 루트 `svg` 맨 앞에 넣는다. shadow root 에는 `svg` 만 넣고, 복사할 PNG 도
  // `svg` 만 직렬화하므로 밖에 두면 화면과 PNG 모두에서 빠지기 때문이다.
  const outside = [...clean.querySelectorAll('style')].filter((s) => !s.closest('svg'))
  svg.prepend(
    ...outside.map((s) => {
      const style = document.createElementNS('http://www.w3.org/2000/svg', 'style')
      style.textContent = s.textContent
      return style
    })
  )
  svg.classList.add(ROOT)
  // 맞춤에서 줄이면 viewBox 비율대로 줄게 한다. 크기는 `naturalSize` 가 읽은 값을 숫자로 다시 적는다. `100%` 같은 값은
  // 블록 너비를 따라가 100% 배율의 크기가 정해지지 않기 때문이다.
  if (!svg.hasAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`)
  svg.setAttribute('width', String(size.width))
  svg.setAttribute('height', String(size.height))

  const { out, view } = zoomFrame()
  out.classList.add('svg-block')
  // host 는 상자를 만들지 않아, shadow root 안의 `svg` 가 `.zoom-view` 의 flex item 이 된다.
  const host = document.createElement('div')
  host.style.display = 'contents'
  const root = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = SVG_BASE
  root.append(style, svg)
  view.append(host)
  attachZoom(out, view, svg, size, {
    scale: null,
    source,
    png: () => diagramPng(svg, size, backgroundOf(out), devicePixelRatio, resolvedStyle(svg))
  })
  return out
}

/**
 * 복사할 PNG 에 넣을 스타일. 그림으로 읽는 SVG 는 shadow root 의 스타일과 앱의 변수를 받지 못하므로, 화면에서 계산한 값을
 * 루트 `svg` 에 적는다.
 */
function resolvedStyle(svg: SVGSVGElement): Record<string, string> {
  const computed = getComputedStyle(svg)
  const style: Record<string, string> = {}
  for (const name of [...THEME_VARS, 'color', 'font-family', 'font-size'])
    style[name] = computed.getPropertyValue(name).trim()
  if (!svg.hasAttribute('fill')) style.fill = computed.getPropertyValue('fill')
  return style
}
