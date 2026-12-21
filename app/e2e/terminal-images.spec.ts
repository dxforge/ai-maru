import type { ElectronApplication, Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import {
  activeTerminal,
  cellSize,
  clickMenu,
  DOM_RENDERER,
  expect,
  rows,
  screen,
  test
} from './app'

// Claude Code 의 이미지 썸네일(kitty graphics 의 Unicode placeholder)을 합성 시퀀스로 재현한다.
// 계약은 `docs/contracts/claude-integration.md` 의 "이미지 썸네일".

const PLACEHOLDER = 0x10eeee
// kitty 의 `gen/rowcolumn-diacritics.txt` 의 앞 여섯 글자. n 째 글자가 행·열 번호 n 이다.
const DIACRITICS = [0x0305, 0x030d, 0x030e, 0x0310, 0x0312, 0x033d]

function crc32(bytes: Buffer): number {
  let c = ~0
  for (const b of bytes) {
    c ^= b
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
  }
  return ~c >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}

/** 왼쪽 절반은 빨강, 오른쪽 절반은 파랑인 `width`×`height` PNG. */
function redBluePng(width: number, height: number): Buffer {
  const stride = width * 4 + 1
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      raw.set(x < width / 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], y * stride + 1 + x * 4)
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

const IMAGE_ID = 0x887af3
const COLS = 6

/** 이미지 id 의 색으로 placeholder 한 행(행 번호 0, 열 0..COLS-1)을 찍는다. 앞뒤에 글자 둘씩을 붙인다. */
function placeholderRow(label: string, id: number): string {
  const rgb = [id >> 16, (id >> 8) & 0xff, id & 0xff].join(';')
  let row = `${label.slice(0, 2)}\x1b[38;2;${rgb}m`
  for (let col = 0; col < COLS; col++)
    row += String.fromCodePoint(PLACEHOLDER, DIACRITICS[0], DIACRITICS[col])
  return `${row}\x1b[39m${label.slice(2)}\r\n`
}

// 1행: 이미지를 받은 placeholder. 2행: 받지 못한 이미지(노란 id)의 placeholder — 두부 글자가 그려지면 노랗게 보인다.
const IMAGE_ROW = 1
const MISSING_ROW = 2
// 이미지 첫 열이 놓이는 터미널 열.
const LEFT = 2

function writeImageFile(dataDir: string): string {
  const image = redBluePng(60, 30).toString('base64')
  const file = join(dataDir, 'image.bin')
  writeFileSync(
    file,
    `\x1b_Ga=T,U=1,q=2,f=100,i=${IMAGE_ID},c=${COLS},r=1;${image}\x1b\\` +
      'before\r\n' +
      placeholderRow('IMGE', IMAGE_ID) +
      placeholderRow('NONE', 0xffff00) +
      'after\r\n'
  )
  return file
}

async function showImage(page: Page, dataDir: string, before = ''): Promise<void> {
  await activeTerminal(page)
  await page.keyboard.type(`clear; ${before}cat '${writeImageFile(dataDir)}'; read x\n`)
  await expect(screen(page)).toShow('after')
}

type Rgb = [number, number, number]

/** 포커스된 pane 의 글자 칸(`col`, `row`) 안쪽 픽셀을 창에 그려진 그대로 읽는다. 칸 경계 1px 은 뺀다. */
async function cellPixels(
  app: ElectronApplication,
  page: Page,
  col: number,
  row: number
): Promise<Rgb[]> {
  const cell = await cellSize(page)
  const origin = await page
    .locator('.terminal-view.active .xterm-screen')
    .evaluate((el) => el.getBoundingClientRect().toJSON())
  const rect = {
    x: Math.round(origin.x + col * cell.width + 1),
    y: Math.round(origin.y + row * cell.height + 1),
    width: Math.floor(cell.width - 2),
    height: Math.floor(cell.height - 2)
  }
  const bgra = await app.evaluate(async ({ BrowserWindow }, rect) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(rect)
    return [...image.toBitmap()]
  }, rect)
  const out: Rgb[] = []
  for (let i = 0; i < bgra.length; i += 4) out.push([bgra[i + 2], bgra[i + 1], bgra[i]])
  return out
}

const reddish = ([r, g, b]: Rgb) => r > 180 && g < 120 && b < 120
const bluish = ([r, g, b]: Rgb) => b > 180 && r < 120 && g < 120
const share = (pixels: Rgb[], test: (p: Rgb) => boolean) =>
  pixels.filter(test).length / pixels.length
const same = (a: Rgb, b: Rgb) => a.every((v, i) => Math.abs(v - b[i]) <= 2)

/** 이미지의 빨강·파랑 절반이 `row` 의 placeholder 칸에 그려졌는지. 60×30 이미지는 6×1 칸 상자의 높이에 맞춰 가운데에 놓인다. */
async function imageAt(app: ElectronApplication, page: Page, row: number) {
  return {
    red: share(await cellPixels(app, page, LEFT + 1, row), reddish),
    blue: share(await cellPixels(app, page, LEFT + COLS - 2, row), bluish)
  }
}

async function expectImageAt(app: ElectronApplication, page: Page, row: number) {
  await expect
    .poll(async () => {
      const { red, blue } = await imageAt(app, page, row)
      return red > 0.8 && blue > 0.8
    })
    .toBe(true)
}

for (const [name, env] of [
  ['WebGL', {}],
  ['DOM', DOM_RENDERER]
] as const) {
  test(`${name} renderer: 이미지를 받은 placeholder 칸에는 이미지를, 받지 못한 칸에는 배경만 그린다`, async ({
    launch,
    dataDir
  }) => {
    const { app, page } = await launch(env)
    await showImage(page, dataDir)
    await expectImageAt(app, page, IMAGE_ROW)
    const background = (await cellPixels(app, page, 40, 0))[0]
    for (let col = LEFT; col < LEFT + COLS; col++) {
      const pixels = await cellPixels(app, page, col, MISSING_ROW)
      expect(pixels.every((p) => same(p, background))).toBe(true)
    }
    // placeholder 옆 글자는 그대로 보인다.
    const label = await cellPixels(app, page, 0, IMAGE_ROW)
    expect(label.some((p) => !same(p, background))).toBe(true)
  })
}

test('출력으로 화면이 올라가도 이미지는 placeholder 칸을 따라간다', async ({ launch, dataDir }) => {
  const { app, page } = await launch(DOM_RENDERER)
  // 화면을 거의 채워 뒤의 출력이 화면을 올리게 한다.
  await showImage(page, dataDir, 'seq 1 $((LINES - 6)); ')
  const imageRow = async () =>
    (await rows(page).locator(':scope > div').allInnerTexts()).findIndex((t) => t.startsWith('IM'))
  const first = await imageRow()
  await expectImageAt(app, page, first)
  await page.keyboard.type('\nseq 1 3; read y\n')
  await expect.poll(imageRow).toBeLessThan(first)
  const moved = await imageRow()
  await expectImageAt(app, page, moved)
  expect((await imageAt(app, page, first)).red).toBeLessThan(0.1)
})

test('글꼴 크기를 바꿔도 이미지는 placeholder 칸에 맞춰 그린다', async ({ launch, dataDir }) => {
  const { app, page } = await launch()
  await showImage(page, dataDir)
  await expectImageAt(app, page, IMAGE_ROW)
  const before = await cellSize(page)
  await clickMenu(app, 'increase-font-size')
  await clickMenu(app, 'increase-font-size')
  await expect.poll(async () => (await cellSize(page)).height).toBeGreaterThan(before.height)
  await expectImageAt(app, page, IMAGE_ROW)
})

for (const [name, opts] of [
  ['WebGL', {}],
  ['DOM', DOM_RENDERER]
] as const)
  test(`${name} renderer: 선택한 placeholder 칸에는 이미지 위에 선택 색을 겹치고, 복사한 글에는 placeholder 가 없다`, async ({
    launch,
    dataDir
  }) => {
    const { app, page } = await launch(opts)
    await showImage(page, dataDir)
    await expectImageAt(app, page, IMAGE_ROW)
    const average = async (col: number) => {
      const pixels = await cellPixels(app, page, col, IMAGE_ROW)
      return [0, 1, 2].map((i) => Math.round(pixels.reduce((s, p) => s + p[i], 0) / pixels.length))
    }
    // 열 LEFT+2 는 이미지의 빨간 쪽 끝, LEFT+3 은 파란 쪽 시작이다.
    const lastSelected = LEFT + 2
    const [redBefore, blueBefore] = [await average(lastSelected), await average(lastSelected + 1)]

    const cell = await cellSize(page)
    const origin = await page
      .locator('.terminal-view.active .xterm-screen')
      .evaluate((el) => el.getBoundingClientRect().toJSON())
    const y = origin.y + (IMAGE_ROW + 0.5) * cell.height
    await page.mouse.move(origin.x + 0.1 * cell.width, y)
    await page.mouse.down()
    await page.mouse.move(origin.x + (lastSelected + 0.9) * cell.width, y, { steps: 5 })
    await page.mouse.up()

    await expect.poll(() => average(lastSelected)).not.toEqual(redBefore)
    expect(await average(lastSelected + 1)).toEqual(blueBefore)
    // 선택한 칸에도 이미지가 보인다. DOM renderer 는 선택한 글자를 선택 layer 위로 다시 그린다.
    const tinted = ([r, g, b]: Rgb) => r > 180 && r - Math.max(g, b) > 60
    expect(share(await cellPixels(app, page, LEFT + 1, IMAGE_ROW), tinted)).toBeGreaterThan(0.8)

    await app.evaluate(({ clipboard }) => clipboard.writeText(''))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.copy())
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('IM')
  })

// 큰 썸네일의 오른쪽 열(40~49 째)에 쓰는 diacritic. kitty 의 표에서 히브리 accent 로, 글꼴이 글자 칸 밖까지 그린다.
const WIDE_COLUMN_DIACRITICS = [
  0x0598, 0x0599, 0x059c, 0x059d, 0x059e, 0x059f, 0x05a0, 0x05a1, 0x05a8, 0x05a9
]

for (const [name, opts] of [
  ['WebGL', {}],
  ['DOM', DOM_RENDERER]
] as const)
  test(`${name} renderer: placeholder 의 diacritic 은 옆 글자 칸에 그려지지 않는다`, async ({
    launch,
    dataDir
  }) => {
    const { app, page } = await launch(opts)
    const rgb = [IMAGE_ID >> 16, (IMAGE_ID >> 8) & 0xff, IMAGE_ID & 0xff].join(';')
    let row = `  \x1b[38;2;${rgb}m`
    for (const col of WIDE_COLUMN_DIACRITICS)
      row += String.fromCodePoint(PLACEHOLDER, DIACRITICS[0], col)
    const file = join(dataDir, 'wide.bin')
    writeFileSync(file, `before\r\n${row}\x1b[39m  \r\nafter\r\n`)
    await activeTerminal(page)
    await page.keyboard.type(`clear; cat '${file}'; read x\n`)
    await expect(screen(page)).toShow('after')
    const background = (await cellPixels(app, page, 40, 0))[0]
    const last = LEFT + WIDE_COLUMN_DIACRITICS.length - 1
    for (const col of [LEFT - 1, ...Array.from({ length: last - LEFT + 3 }, (_, i) => LEFT + i)]) {
      const pixels = await cellPixels(app, page, col, IMAGE_ROW)
      expect(pixels.filter((p) => !same(p, background)).length, `col ${col}`).toBe(0)
    }
  })
