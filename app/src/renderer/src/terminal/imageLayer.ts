import type { IBufferCell, IBufferRange, IDisposable, ITheme, Terminal } from '@xterm/xterm'
import { ANSI_NAMES } from '../../../shared/theme'
import type { OutputFilter } from '../pty/attach'
import {
  cellsFor,
  fitInBox,
  KittyImages,
  PLACEHOLDER,
  placeholderCells,
  runs,
  stripPlaceholders,
  type CellRead,
  type Size
} from './kittyGraphics'
import { PlaceholderRewriter } from './placeholderBytes'

const PLACEHOLDER_CHAR = String.fromCodePoint(PLACEHOLDER)
// 이미지 위에 겹쳐 칠하는 선택 색의 불투명도. 선택 색을 그대로 칠하면 선택한 동안 이미지가 가려진다.
const SELECTION_ALPHA = 0.5

/** 256색 팔레트의 16번 이후. xterm 과 같은 값이다. */
export function paletteColor(index: number, theme: ITheme): string | undefined {
  if (index < 16) return theme[ANSI_NAMES[index]]
  const extended = theme.extendedAnsi?.[index - 16]
  if (extended) return extended
  if (index < 232) {
    const v = index - 16
    const level = (n: number): number => (n === 0 ? 0 : 55 + n * 40)
    return rgb(
      (level(Math.floor(v / 36)) << 16) | (level(Math.floor(v / 6) % 6) << 8) | level(v % 6)
    )
  }
  const g = 8 + (index - 232) * 10
  return rgb((g << 16) | (g << 8) | g)
}

function rgb(value: number): string {
  return `#${value.toString(16).padStart(6, '0')}`
}

/** 글자 칸의 배경색. placeholder 글자를 가릴 때 이 색으로 먼저 칠한다. */
function cellBackground(cell: IBufferCell, theme: ITheme): string {
  const inverse = cell.isInverse()
  const mode = inverse ? 'Fg' : 'Bg'
  const fallback = (inverse ? theme.foreground : theme.background) ?? '#000000'
  if (cell[`is${mode}RGB`]()) return rgb(cell[`get${mode}Color`]())
  if (cell[`is${mode}Palette`]()) return paletteColor(cell[`get${mode}Color`](), theme) ?? fallback
  return fallback
}

function readCell(cell: IBufferCell, x: number): CellRead {
  const fg = cell.isFgRGB() || cell.isFgPalette() ? cell.getFgColor() : undefined
  return { x, chars: cell.getChars(), fg }
}

/** 버퍼 좌표(0부터)가 선택(`term.getSelectionPosition()`) 안에 있는지. */
function selected(s: IBufferRange | undefined, x: number, y: number): boolean {
  if (!s) return false
  // typings 는 1부터라고 적었지만 xterm 은 selection service 의 값(0부터, 끝 열은 빼고)을 그대로 돌려준다.
  if (y < s.start.y || y > s.end.y) return false
  if (y === s.start.y && x < s.start.x) return false
  if (y === s.end.y && x >= s.end.x) return false
  return true
}

async function decodePng(png: Uint8Array): Promise<{ image: ImageBitmap; size: Size }> {
  const image = await createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' }))
  return { image, size: { width: image.width, height: image.height } }
}

/** pty 출력을 `attach` 의 `output` 으로 받는다. */
export type ImageLayer = IDisposable & OutputFilter

/**
 * APC `G` 를 `images` 에 넘기고, 프로그램이 보낸 RIS 에 `images` 를 비운다. resync 뒤에 maru-pty 가 보내는 RIS 로는 비우지
 * 않아, 재생한 placeholder 에 같은 이미지가 다시 그려진다. 출력의 placeholder 는 `PlaceholderRewriter` 로 바꿔 쓴다.
 */
export function handleKittyGraphics(
  term: Terminal,
  images: Pick<KittyImages<unknown>, 'handle' | 'reset'>,
  placeholders = new PlaceholderRewriter()
): ImageLayer {
  let keepNextReset = false
  const disposables = [
    term.parser.registerApcHandler({ final: 'G' }, (data) => {
      images.handle(data)
      return true
    }),
    // RIS 는 xterm 도 처리해야 하므로 false 를 돌려 xterm 의 handler 로 넘긴다.
    term.parser.registerEscHandler({ final: 'c' }, () => {
      if (keepNextReset) keepNextReset = false
      else images.reset()
      return false
    })
  ]
  return {
    rewrite: (chunk) => placeholders.rewrite(chunk),
    resync: () => {
      placeholders.reset()
      // resync 헤더 앞의 출력을 xterm 이 다 처리한 뒤에 켠다. 그 출력에 프로그램이 보낸 RIS 가 있으면 그것으로는 지운다.
      term.write('', () => (keepNextReset = true))
    },
    dispose: () => disposables.forEach((d) => d.dispose())
  }
}

/**
 * Claude Code 의 이미지 썸네일(kitty graphics 의 Unicode placeholder)을 그린다. xterm 위에 canvas 하나를 얹어 placeholder
 * 글자 칸을 배경색으로 덮고 그 칸에 해당하는 이미지 조각을 그린다. 이미지를 받지 못한 placeholder 칸은 빈칸으로 남는다.
 * 계약은 `docs/contracts/claude-integration.md` 의 "이미지 썸네일". `term.open` 뒤에 부른다.
 */
export function attachImageLayer(term: Terminal): ImageLayer {
  const canvas = document.createElement('canvas')
  canvas.className = 'maru-image-layer'
  // xterm 이 글자·선택·링크 밑줄을 그리는 layer 위, helpers(5)·decoration(6) 아래. DOM renderer 는 선택한 글자를 z-index 2
  // 인 span 으로 다시 그리므로 그보다 위여야 placeholder 글자를 가린다. 클릭은 아래의 xterm 이 받아 프로그램에 마우스 보고로
  // 보내야 한다.
  canvas.style.zIndex = '3'
  canvas.style.pointerEvents = 'none'
  term.element!.querySelector('.xterm-screen')!.appendChild(canvas)
  const ctx = canvas.getContext('2d')!
  const images = new KittyImages<ImageBitmap>(
    decodePng,
    () => refresh(),
    (image) => image.close()
  )
  const placeholders = new PlaceholderRewriter()
  const graphics = handleKittyGraphics(term, images, placeholders)
  // 그린 placeholder 가 있는 화면 행. 다시 그릴 때 이 행만 지운다.
  let drawnRows = new Set<number>()

  const refresh = (): void => term.refresh(0, term.rows - 1)

  // 크기를 바꿨으면(canvas 가 지워졌으면) true.
  const fitCanvas = (): boolean => {
    const d = term.dimensions!
    if (canvas.width !== d.device.canvas.width || canvas.height !== d.device.canvas.height) {
      canvas.width = d.device.canvas.width
      canvas.height = d.device.canvas.height
      canvas.style.width = `${d.css.canvas.width}px`
      canvas.style.height = `${d.css.canvas.height}px`
      drawnRows = new Set()
      return true
    }
    return false
  }

  const draw = (from: number, to: number): void => {
    const d = term.dimensions
    if (!placeholders.seen || !d?.device.canvas.width) return
    const [start, end] = fitCanvas() ? [0, term.rows - 1] : [from, to]
    const cell = { width: d.device.cell.width, height: d.device.cell.height }
    const buffer = term.buffer.active
    const theme = term.options.theme ?? {}
    const scratch = buffer.getNullCell()
    const selection = term.hasSelection() ? term.getSelectionPosition() : undefined
    for (let y = start; y <= end; y++) {
      const top = y * cell.height
      if (drawnRows.delete(y)) ctx.clearRect(0, top, canvas.width, cell.height)
      const line = buffer.getLine(buffer.viewportY + y)
      if (!line || !line.translateToString(false).includes(PLACEHOLDER_CHAR)) continue
      const reads: CellRead[] = []
      for (let x = 0; x < term.cols; x++) {
        const c = line.getCell(x, scratch)
        if (!c || c.getChars().codePointAt(0) !== PLACEHOLDER) continue
        reads.push(readCell(c, x))
        ctx.fillStyle = cellBackground(c, theme)
        ctx.fillRect(x * cell.width, top, cell.width, cell.height)
      }
      if (!reads.length) continue
      drawnRows.add(y)
      const cells = placeholderCells(reads)
      for (const run of runs(cells)) {
        const stored = images.get(run.id)
        if (!stored) continue
        const auto = cellsFor(stored.size, cell)
        const fit = fitInBox(stored.size, stored.cols ?? auto.cols, stored.rows ?? auto.rows, cell)
        const left = run.x * cell.width
        ctx.save()
        ctx.beginPath()
        ctx.rect(left, top, run.width * cell.width, cell.height)
        ctx.clip()
        ctx.drawImage(
          stored.image,
          left - run.col * cell.width + fit.x,
          top - run.row * cell.height + fit.y,
          fit.width,
          fit.height
        )
        ctx.restore()
      }
      if (selection) {
        ctx.save()
        ctx.globalAlpha = SELECTION_ALPHA
        ctx.fillStyle = theme.selectionBackground ?? '#ffffff'
        for (const { x } of cells)
          if (selected(selection, x, buffer.viewportY + y))
            ctx.fillRect(x * cell.width, top, cell.width, cell.height)
        ctx.restore()
      }
    }
  }

  // 복사한 글에서 placeholder 를 뺀다. xterm 이 textarea 에서 clipboard 에 선택한 글을 넣은 뒤 이 listener 가 덮어쓴다.
  const onCopy = (e: ClipboardEvent): void => {
    if (!term.hasSelection() || !e.clipboardData) return
    const text = term.getSelection()
    const clean = stripPlaceholders(text)
    if (clean === text) return
    e.clipboardData.setData('text/plain', clean)
    e.preventDefault()
  }
  term.element!.addEventListener('copy', onCopy)

  const disposables: IDisposable[] = [
    graphics,
    term.onRender(({ start, end }) => draw(start, end)),
    // 선택이 바뀌면 placeholder 를 그린 행만 다시 그린다. 선택 색을 이미지 위에 겹쳐 칠하기 때문이다.
    term.onSelectionChange(() => {
      if (drawnRows.size) term.refresh(Math.min(...drawnRows), Math.max(...drawnRows))
    }),
    term.onDimensionsChange(refresh)
  ]

  return {
    rewrite: graphics.rewrite,
    resync: graphics.resync,
    dispose: () => {
      for (const d of disposables) d.dispose()
      term.element?.removeEventListener('copy', onCopy)
      images.reset()
      canvas.remove()
    }
  }
}
