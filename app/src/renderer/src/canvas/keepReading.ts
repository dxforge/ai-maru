type Span = { top: number; height: number }

/**
 * 화면 좌표 `line` 에 걸친 요소가 `before` 에서 `after` 로 바뀌었을 때, 그 줄에 있던 내용을 다시 `line` 에 두려면 옮겨야 할
 * 스크롤 양을 돌려준다. 요소 안의 자리는 높이에 대한 비율로 잇는다. 글자 크기를 바꾸면 요소 안의 줄이 다시 감겨, 같은
 * 글자의 자리를 따라갈 수 없기 때문이다.
 */
export function readingShift(before: Span, after: Span, line: number): number {
  const at = before.height > 0 ? (line - before.top) / before.height : 0
  return after.top - before.top + at * (after.height - before.height)
}

/**
 * `content` 의 크기가 바뀌기 전에 불러, 화면 좌표 `line` 에 보이던 내용을 잰다. 돌려준 함수를 바뀐 뒤 부르면 그 내용이
 * 다시 `line` 에 오게 `scroller` 를 스크롤한다. 기준은 `content` 안에서 `line` 에 걸친 가장 안쪽 블록이다. `line` 이 블록
 * 사이 여백에 있으면 그 아래 첫 블록의 위 끝을 기준으로 삼는다. px 로 정한 여백(카드 사이 간격, 코드 블록의 padding 등)은
 * 글자 배율을 따라 커지지 않는다. 그래서 여백을 품은 바깥 요소의 높이 비율로 이으면 자리가 어긋난다.
 */
export function keepReading(scroller: HTMLElement, content: HTMLElement, line: number): () => void {
  let anchor: Element = content
  let inside = true
  while (inside) {
    const next = blocks(anchor)?.find((c) => c.getBoundingClientRect().bottom > line)
    if (!next) break
    anchor = next
    inside = next.getBoundingClientRect().top <= line
  }
  const span = (): Span => {
    const r = anchor.getBoundingClientRect()
    return { top: r.top, height: inside ? r.height : 0 }
  }
  const before = span()
  return () => {
    if (anchor.isConnected) scroller.scrollTop += readingShift(before, span(), line)
  }
}

// `el` 의 자식 가운데 흐름을 따라 위아래로 놓인 블록. 글이나 인라인 요소를 직접 품은 요소면 `null` 이다. 그런 요소는
// 안으로 내려가지 않고 요소 전체의 높이 비율로 잇는다. 인라인 요소의 위 끝을 기준으로 삼으면 그 앞의 글이 다시 감기며
// 늘어난 만큼 자리가 어긋나기 때문이다. absolute 로 놓인 요소(코드 뷰의 줄 강조 띠)는 흐름 밖이라 고르지 않는다.
function blocks(el: Element): Element[] | null {
  const out: Element[] = []
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) return null
    if (!(node instanceof Element)) continue
    const { display, position } = getComputedStyle(node)
    if (display === 'none' || position === 'absolute' || position === 'fixed') continue
    if (display.startsWith('inline')) return null
    out.push(node)
  }
  return out
}
