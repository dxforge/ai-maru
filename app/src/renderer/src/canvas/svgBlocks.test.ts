// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { uiColors } from '../../../shared/theme'
import { diagramPng } from './copyImage'
import { prepareMarkdown, renderPart } from './markdown'
import { drawSvgBlocks, hasSvgBlock, sanitizeSvg, svgError, THEME_VARS } from './svgBlocks'

// jsdom 의 canvas 는 그리지 못하므로 PNG 를 만드는 함수는 mock 한다.
vi.mock('./copyImage', async (original) => ({
  ...(await original<typeof import('./copyImage')>()),
  diagramPng: vi.fn(),
  copyPng: vi.fn()
}))

const html = (text: string): string => prepareMarkdown(text).parts.map(renderPart).join('')
const doc = (text: string): HTMLElement => {
  const el = document.createElement('div')
  el.innerHTML = html(text)
  document.body.append(el)
  return el
}
const fence = (lang: string, source: string): string => '```' + lang + '\n' + source + '\n```'
const serialize = (f: DocumentFragment): string => {
  const box = document.createElement('div')
  box.append(f)
  return box.innerHTML
}
const roots = (el: Element): ShadowRoot[] =>
  [...el.querySelectorAll('.svg-block .zoom-view > div')].map((h) => h.shadowRoot!)

afterEach(() => document.body.replaceChildren())

describe('hasSvgBlock', () => {
  it('svg 펜스 블록이 있을 때만 true 다', () => {
    expect(hasSvgBlock(html(fence('svg', '<svg></svg>')))).toBe(true)
    expect(hasSvgBlock(html(fence('mermaid', 'graph TD')))).toBe(false)
    expect(hasSvgBlock(html(fence('ts', 'const svg = 1')))).toBe(false)
    expect(hasSvgBlock(html('`<svg>` 와 `<code class="language-svg">`'))).toBe(false)
    expect(hasSvgBlock(html('<pre><code title="x" class="language-svg">x</code></pre>'))).toBe(true)
  })
})

describe('drawSvgBlocks', () => {
  it('svg 블록을 shadow root 안의 SVG 로 확대·축소 상자에 그리고 코드는 숨긴다', () => {
    const el = doc(
      fence(
        'svg',
        '<svg viewBox="0 0 300 120"><style>.a { fill: var(--accent) }</style><rect class="a" width="10" height="10"/></svg>'
      )
    )
    drawSvgBlocks(el)
    expect(el.querySelector('pre')!.hidden).toBe(true)
    const box = el.querySelector('pre + .diagram.zoom.svg-block')!
    expect(box.querySelector('.zoom-bar')).not.toBeNull()
    const [root] = roots(el)
    const svg = root.querySelector('svg')!
    expect([svg.getAttribute('width'), svg.getAttribute('height')]).toEqual(['300', '120'])
    expect(root.querySelector('rect.a')).not.toBeNull()
    expect(root.querySelectorAll('style')).toHaveLength(2)
    expect(box.querySelector('.zoom-view svg')).toBeNull()
    expect(el.querySelector('style')).toBeNull()
  })

  it('viewBox 가 없는 SVG 는 width·height 로 viewBox 를 채우고, 100% 같은 크기는 viewBox 의 크기로 바꾼다', () => {
    const el = doc(
      [
        fence('svg', '<svg width="200" height="80"><rect width="5" height="5"/></svg>'),
        fence('svg', '<svg viewBox="0 0 400 100" width="100%"><rect width="5" height="5"/></svg>')
      ].join('\n\n')
    )
    drawSvgBlocks(el)
    const [a, b] = roots(el).map((r) => r.querySelector('svg')!)
    expect([a.getAttribute('viewBox'), a.getAttribute('width')]).toEqual(['0 0 200 80', '200'])
    expect([b.getAttribute('width'), b.getAttribute('height')]).toEqual(['400', '100'])
  })

  it('그리지 못한 svg 블록은 코드를 그대로 두고 아래에 오류 한 줄을 보인다', () => {
    const el = doc(
      [
        fence('svg', '<rect width="5" height="5"/>'),
        fence('svg', '<svg><rect width="5" height="5"/></svg>')
      ].join('\n\n')
    )
    drawSvgBlocks(el)
    for (const pre of el.querySelectorAll('pre')) {
      expect(pre.hidden).toBe(false)
      expect(pre.nextElementSibling!.className).toBe('diagram-error')
    }
    expect(el.querySelector('.svg-block')).toBeNull()
  })

  it('DOMPurify 가 null 을 내면(파서가 <body> 없는 문서를 돌려주면) 코드를 그대로 두고 오류 한 줄을 보인다', () => {
    const source = '<svg viewBox="0 0 5 5"><rect width="5" height="5"/></svg>'
    const el = doc(fence('svg', source))
    const parse = vi
      .spyOn(DOMParser.prototype, 'parseFromString')
      .mockImplementation(() => document.implementation.createDocument(null, 'x'))
    try {
      expect(() => sanitizeSvg(source)).toThrow('could not be parsed')
      expect(svgError(source)).toBe('The svg block could not be parsed')
      drawSvgBlocks(el)
    } finally {
      parse.mockRestore()
    }
    expect(el.querySelector('pre')!.hidden).toBe(false)
    expect(el.querySelector('.diagram-error')!.textContent).toContain('could not be parsed')
    expect(el.querySelector('.svg-block')).toBeNull()
  })

  it('svg 블록을 블록마다 따로 shadow root 에 담고, 블록 안 스타일은 본문에 두지 않는다', () => {
    const el = doc(
      [
        '# 제목',
        fence(
          'svg',
          '<svg viewBox="0 0 10 10"><style>h1, text { fill: red }</style><text>하나</text></svg>'
        ),
        fence('svg', '<svg viewBox="0 0 10 10"><text class="b">둘</text></svg>')
      ].join('\n\n')
    )
    drawSvgBlocks(el)
    const [a, b] = roots(el)
    expect(a.querySelector('svg style')!.textContent).toContain('fill: red')
    expect(b.querySelector('text.b')!.textContent).toBe('둘')
    expect(b.querySelectorAll('style')).toHaveLength(1)
    expect(el.querySelectorAll('style')).toHaveLength(0)
    expect(document.head.querySelectorAll('style')).toHaveLength(0)
  })

  it('<svg> 밖에 둔 <style> 은 루트 svg 맨 앞의 SVG <style> 로 옮겨 블록과 복사할 PNG 에 남긴다', () => {
    const el = doc(
      fence(
        'svg',
        '<style>.a { fill: red }</style><svg viewBox="0 0 10 10"><style>.b { fill: blue }</style>' +
          '<rect class="a"/></svg><style>.c { fill: green }</style>'
      )
    )
    drawSvgBlocks(el)
    const svg = roots(el)[0].querySelector('svg')!
    const styles = [...svg.children].filter((e) => e.localName === 'style')
    expect(styles.map((s) => s.textContent)).toEqual([
      '.a { fill: red }',
      '.c { fill: green }',
      '.b { fill: blue }'
    ])
    expect(svg.firstElementChild).toBe(styles[0])
    for (const s of styles) expect(s.namespaceURI).toBe('http://www.w3.org/2000/svg')
  })

  it('다시 불러도 이미 그린 블록은 다시 그리지 않고, 새로 붙은 블록만 그린다', () => {
    const block = fence('svg', '<svg viewBox="0 0 10 10"></svg>')
    const el = doc(block)
    drawSvgBlocks(el)
    const first = el.querySelector('.svg-block')
    el.insertAdjacentHTML('beforeend', html(block))
    drawSvgBlocks(el)
    drawSvgBlocks(el)
    expect(el.querySelectorAll('.svg-block')).toHaveLength(2)
    expect(el.querySelector('.svg-block')).toBe(first)
  })

  it('블록 안에 테마 색 변수를 준다', () => {
    const ui = uiColors({ background: '#1e1e2e', foreground: '#cdd6f4', ansi: ANSI })
    const kebab = (name: string): string =>
      '--' + name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
    const app = new Set(Object.keys(ui).map(kebab))
    const el = doc(fence('svg', '<svg viewBox="0 0 10 10"></svg>'))
    drawSvgBlocks(el)
    const base = roots(el)[0].querySelector('style')!.textContent!
    // 앱 루트에 있는 변수는 그대로 상속되고, 없는 이름은 블록의 기본 스타일이 앱 변수로 정한다.
    for (const v of THEME_VARS) expect(app.has(v) || base.includes(`${v}: var(--`)).toBe(true)
  })

  it('원문 버튼을 누르면 그림 대신 펜스의 원문을 코드로 보이고, 다시 누르면 그림으로 돌아간다', () => {
    const source = '<svg viewBox="0 0 10 10"><script>x()</script><rect/></svg>'
    const el = doc(fence('svg', source))
    drawSvgBlocks(el)
    const box = el.querySelector<HTMLElement>('.svg-block')!
    const toggle = box.querySelector<HTMLButtonElement>('[aria-label="Show source"]')!
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    toggle.click()
    expect(box.classList.contains('source')).toBe(true)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    // 거르기 전의 원문이다.
    expect(box.querySelector('pre.zoom-source > code')!.textContent).toBe(source + '\n')
    expect(box.querySelector('pre.zoom-source code[class]')).toBeNull()
    toggle.click()
    expect(box.classList.contains('source')).toBe(false)
    expect(box.querySelector('pre')).toBeNull()
  })

  it('맞춘 그림의 배율 표시는 원문을 보이는 동안 포인터가 들어와도 그대로이고, 그림으로 돌아오면 그때 너비로 다시 쓴다', () => {
    const el = doc(fence('svg', '<svg viewBox="0 0 1000 100"></svg>'))
    drawSvgBlocks(el)
    const box = el.querySelector<HTMLElement>('.svg-block')!
    const svg = roots(el)[0].querySelector('svg')!
    // jsdom 은 레이아웃이 없으므로 그려진 너비를 정해 준다. 원문을 보이는 동안 그림은 숨어 너비가 0 이다.
    let width = 250
    svg.getBoundingClientRect = () => new DOMRect(0, 0, width, 0)
    const reset = box.querySelector('.zoom-reset')!
    box.dispatchEvent(new Event('pointerenter'))
    expect(reset.textContent).toBe('25%')
    const toggle = box.querySelector<HTMLButtonElement>('[aria-label="Show source"]')!
    toggle.click()
    width = 0
    box.dispatchEvent(new Event('pointerenter'))
    expect(reset.textContent).toBe('25%')
    width = 400
    toggle.click()
    expect(reset.textContent).toBe('40%')
  })

  it('복사할 PNG 에는 화면에서 계산한 테마 색 변수와 글자색·글꼴·채움색을 루트 svg 의 스타일로 넘긴다', () => {
    const el = doc(fence('svg', '<svg viewBox="0 0 10 10"></svg>'))
    drawSvgBlocks(el)
    el.querySelector<HTMLButtonElement>('[aria-label="Copy image"]')!.click()
    const style = vi.mocked(diagramPng).mock.calls[0]![4]!
    expect(Object.keys(style).sort()).toEqual(
      [...THEME_VARS, 'color', 'font-family', 'font-size', 'fill'].sort()
    )
  })
})

describe('sanitizeSvg', () => {
  it('스크립트·다른 문서·폼·top layer 에 뜨는 것과 이벤트 속성, javascript: 주소를 지운다', () => {
    const out = serialize(
      sanitizeSvg(
        '<svg viewBox="0 0 10 10"><text style="fill: red" class="c">ok</text><script>x()</script>' +
          '<a popover command="show-modal" commandfor="d" popovertarget="p">p</a><image href="x" onerror="x()"/>' +
          '<a href="javascript:x()">a</a></svg><iframe src="a"></iframe><embed src="a"><object data="a"></object>' +
          '<form><input></form><dialog open>d</dialog>'
      )
    )
    for (const s of [
      'script',
      'iframe',
      'embed',
      'object',
      'form',
      'dialog',
      'popover',
      'command',
      'onerror',
      'javascript'
    ])
      expect(out).not.toContain(s)
    expect(out).toContain('<text style="fill: red" class="c">ok</text>')
  })

  it('SVG 에서는 foreignObject·use·스크립트를 지우고, 그라데이션·marker 를 가리키는 id 와 스타일은 남긴다', () => {
    const out = serialize(
      sanitizeSvg(
        '<svg viewBox="0 0 10 10"><style>.k { fill: red }</style><defs><linearGradient id="g"><stop offset="0"/></linearGradient>' +
          '<marker id="m"><path d="M0 0"/></marker></defs><script>x()</script><foreignObject><div>x</div></foreignObject>' +
          '<use href="#g"/><rect class="k" style="fill: url(#g)" marker-end="url(#m)" onclick="x()"/><text>글</text></svg>'
      )
    )
    for (const s of ['script', 'foreignObject', 'foreignobject', '<use', 'onclick'])
      expect(out).not.toContain(s)
    for (const s of [
      '<style>',
      'id="g"',
      'id="m"',
      'class="k"',
      'style="fill: url(#g)"',
      'marker-end="url(#m)"',
      '<text>글</text>'
    ])
      expect(out).toContain(s)
  })

  it('document 의 속성과 같은 id 도 남긴다', () => {
    const svg = serialize(sanitizeSvg('<svg><marker id="head"></marker><rect id="body"/></svg>'))
    for (const s of ['id="head"', 'id="body"']) expect(svg).toContain(s)
  })

  it('거른 결과를 다시 걸러도 같고, 지울 태그·속성이 남지 않는다', () => {
    const tag = fc.constantFrom(
      'div',
      'p',
      'style',
      'script',
      'iframe',
      'dialog',
      'form',
      'svg',
      'rect',
      'a',
      'b'
    )
    const attr = fc.constantFrom(
      ' class="c"',
      ' style="color: red"',
      ' onclick="x()"',
      ' popover',
      ' href="javascript:x()"',
      ' href="https://example.com"',
      ' id="i"'
    )
    const node: fc.Arbitrary<string> = fc.letrec<{ node: string }>((tie) => ({
      node: fc.oneof(
        { depthSize: 'small', withCrossShrink: true },
        fc.constantFrom('text', '글', '<', '&amp;', 'a { color: red }'),
        fc
          .tuple(tag, fc.array(attr, { maxLength: 3 }), fc.array(tie('node'), { maxLength: 3 }))
          .map(([t, as, kids]) => `<${t}${as.join('')}>${kids.join('')}</${t}>`)
      )
    })).node
    fc.assert(
      fc.property(fc.array(node, { maxLength: 4 }), (nodes) => {
        const once = serialize(sanitizeSvg(nodes.join('')))
        expect(serialize(sanitizeSvg(once))).toBe(once)
        expect(once).not.toMatch(/<(script|iframe|dialog|form)\b|onclick|popover|javascript:/)
      })
    )
  })
})

describe('canvas-markdown skill', () => {
  it('블록에 주는 테마 색 변수를 모두 적는다', () => {
    const skill = readFileSync(
      join(__dirname, '../../../../resources/claude-plugin/skills/canvas-markdown/SKILL.md'),
      'utf8'
    )
    for (const v of THEME_VARS) expect(skill).toContain('`' + v + '`')
  })
})

const ANSI = [
  '#45475a',
  '#f38ba8',
  '#a6e3a1',
  '#f9e2af',
  '#89b4fa',
  '#f5c2e7',
  '#94e2d5',
  '#bac2de',
  '#585b70',
  '#f38ba8',
  '#a6e3a1',
  '#f9e2af',
  '#89b4fa',
  '#f5c2e7',
  '#94e2d5',
  '#a6adc8'
]
