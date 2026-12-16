import { randomUUID } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import type { BrowserWindow } from 'electron'
import {
  IMAGE_TYPES,
  isMermaidPath,
  mermaidDoc,
  NO_CELL,
  type BlockError,
  type CanvasDoc,
  type CanvasDocText,
  type CanvasGetQuery,
  type CanvasGetReply,
  type CanvasImage,
  type CanvasListQuery,
  type CanvasListReply,
  type CanvasOwner,
  type CanvasPutReply,
  type CanvasReadError,
  type CanvasRemoveQuery,
  type CanvasRemoveReply,
  type CanvasRow
} from '../shared/canvas'
import { isCellId } from '../shared/pty'
import { InvalidParams, optionalBoolean, type Handlers } from './cli-server'
import { WINDOW_WAIT_MS, type WindowReady } from './window-ready'

const imageType = (path: string): string | undefined => IMAGE_TYPES[extname(path).toLowerCase()]

const MARKDOWN_EXTS = new Set(['.md', '.markdown'])

/** 이미지 파일을 부른 때의 내용으로 읽는다. id 는 경로라, 같은 cell 에서 같은 파일을 다시 넣으면 그 문서를 바꾼다. */
async function imageFile(path: string, mime: string): Promise<CanvasImage> {
  const bytes = await readFile(path)
  return { id: path, kind: 'image', name: basename(path), mime, bytes, path }
}

export const CODE_MAX_BYTES = 5 * 1024 * 1024
// git 이 바이너리를 가를 때 보는 길이다(`buffer_is_binary` 의 FIRST_FEW_BYTES).
const BINARY_PROBE_BYTES = 8000

/** UTF-8 로 디코드하지 못하면 null 이다. 깨진 글자를 Canvas 에 보이지 않기 위해서다. */
function codeText(bytes: Uint8Array): string | null {
  if (bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

// marked 는 BOM 뒤의 `#` 을 제목으로 읽지 않는다.
const withoutBom = (text: string): string => text.replace(/^\uFEFF/, '')

/**
 * Canvas 가 그릴 수 있는 파일이면 그 문서, 아니면 그 이유. 문서의 id 와 `path` 는 받은 경로라, 같은 cell 에서 같은 파일을
 * 다시 열면 그 문서를 바꾼다.
 */
export async function fileDoc(path: string, line?: number): Promise<CanvasDoc | string> {
  const ext = extname(path).toLowerCase()
  if (MARKDOWN_EXTS.has(ext)) {
    const text = withoutBom(await readFile(path, 'utf8'))
    return { id: path, kind: 'markdown', text, path }
  }
  if (isMermaidPath(path)) {
    const text = mermaidDoc(withoutBom(await readFile(path, 'utf8')))
    return { id: path, kind: 'markdown', text, path }
  }
  const mime = imageType(path)
  if (mime) return imageFile(path, mime)
  if ((await stat(path)).size > CODE_MAX_BYTES) return `${path} is larger than 5 MiB`
  const text = codeText(await readFile(path))
  if (text === null) return `${path} is not a UTF-8 text file`
  const name = basename(path)
  return { id: path, kind: 'code', name, text, path, ...(line ? { line } : {}) }
}

/**
 * 링크로 여는 문서다. `fileDoc` 이 만든 문서가 마크다운이면 파일 이름을 제목으로 붙이고, 그릴 수 없는 파일이면 null 을
 * 돌려준다. 링크로 연 마크다운은 첫 제목보다 파일 이름을 보이고, 그릴 수 없는 파일은 링크가 다른 앱으로 열기 때문이다.
 */
export async function canvasDocFor(path: string, line?: number): Promise<CanvasDoc | null> {
  const doc = await fileDoc(path, line)
  if (typeof doc === 'string') return null
  return doc.kind === 'markdown' ? { ...doc, title: basename(path) } : doc
}

/** Electron `clipboard.read()` 의 항목 가운데 쓰는 것. */
export type ClipboardEntry = {
  types: readonly string[]
  getType(type: 'image/png'): Promise<unknown>
}

// macOS 클립보드에 TIFF 만 있어도 Electron 은 `image/png` 로 바꿔 준다(Electron 45.1 에서 확인했다).
async function clipboardPng(
  read: () => Promise<readonly ClipboardEntry[]>
): Promise<Uint8Array | null> {
  const entry = (await read()).find((e) => e.types.includes('image/png'))
  const blob = await entry?.getType('image/png')
  return blob instanceof Blob ? Buffer.from(await blob.arrayBuffer()) : null
}

/** 터미널에 붙이거나 끌어다 놓은 이미지를 Canvas 에 넣는다. 터미널에 가는 내용은 renderer 가 따로 정한다. */
export function canvasPaste(
  window: () => BrowserWindow | undefined,
  windowReady: WindowReady,
  cellOf: CellOf,
  readClipboard: () => Promise<readonly ClipboardEntry[]>
) {
  const put = (doc: CanvasDoc, pty: string): Promise<void> =>
    putCanvas(window, windowReady, doc, ownerOf(pty, cellOf))
  return {
    /** 못 읽는 경로가 있어도 나머지 이미지는 넣는다. 못 넣은 것은 끝에 모아 throw 한다. */
    async files(pty: string, paths: readonly string[]): Promise<void> {
      const failed: unknown[] = []
      for (const path of paths) {
        const mime = imageType(path)
        if (!mime) continue
        await imageFile(path, mime)
          .then((doc) => put(doc, pty))
          .catch((e: unknown) => failed.push(e))
      }
      if (failed.length) throw new AggregateError(failed, 'some pasted images were not put')
    },
    async clipboard(pty: string): Promise<void> {
      const bytes = await clipboardPng(readClipboard)
      if (!bytes) return
      const id = `clipboard:${randomUUID()}`
      await put({ id, kind: 'image', name: 'Pasted image', mime: 'image/png', bytes }, pty)
    }
  }
}

export function copyFormats(text: unknown, html: unknown): Record<string, string> {
  if (typeof text !== 'string') throw new Error('the copied text must be a string')
  if (html === undefined) return { 'text/plain': text }
  if (typeof html !== 'string') throw new Error('the copied HTML must be a string')
  return { 'text/plain': text, 'text/html': html }
}

export type AskSavePath = (defaultPath: string) => Promise<string | undefined>

export function docSaver(
  firstDir: () => string,
  ask: AskSavePath,
  write: (path: string, data: string | Uint8Array) => Promise<void> = writeFile
) {
  let dir: string | undefined
  let saving = false
  return async (name: unknown, data: unknown): Promise<boolean> => {
    if (typeof name !== 'string' || name === '') throw new Error('the file name must be a string')
    if (typeof data !== 'string' && !(data instanceof Uint8Array)) {
      throw new Error('the saved data must be a string or bytes')
    }
    // 저장하는 동안 다시 누르면 대화상자를 하나 더 띄우지 않는다.
    if (saving) return false
    saving = true
    try {
      const path = await ask(join(dir ?? firstDir(), basename(name)))
      if (path === undefined) return false
      await write(path, data)
      dir = dirname(path)
      return true
    } finally {
      saving = false
    }
  }
}

export type CellOf = (pty: string) => string | undefined

export function ownerOf(pty: string, cellOf: CellOf): () => CanvasOwner {
  return () => {
    const cell = cellOf(pty)
    return cell === undefined ? { pty } : { pty, cell }
  }
}

/**
 * `owner` 는 창이 준비된 뒤 문서를 보낼 때 부른다. 재시작 직후에는 renderer 가 pane 의 pty 를 다시 열어야 main 이
 * 그 pty 의 cell 을 알기 때문이다.
 */
export function putCanvas(
  window: () => BrowserWindow | undefined,
  windowReady: WindowReady,
  doc: CanvasDoc,
  owner: () => CanvasOwner
): Promise<void> {
  return sendWhenReady(window, windowReady, WINDOW_WAIT_MS, (win) =>
    win.webContents.send('canvas:put', { ...doc, ...owner() })
  )
}

async function sendWhenReady(
  window: () => BrowserWindow | undefined,
  windowReady: WindowReady,
  ms: number,
  send: (win: BrowserWindow) => void
): Promise<void> {
  let unqueue = (): void => {}
  let timer: NodeJS.Timeout | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`the window was not ready within ${ms / 1000}s`)),
        ms
      )
      unqueue = windowReady.whenReady(() => {
        const win = window()
        if (!win || win.isDestroyed()) return reject(new Error('no window to show the document in'))
        try {
          send(win)
          resolve()
        } catch (e) {
          reject(e)
        }
      })
    })
  } finally {
    clearTimeout(timer)
    unqueue()
  }
}

export type CanvasChannel = 'canvas:put' | 'canvas:list' | 'canvas:get' | 'canvas:remove'

export type CanvasPutResult = { id: string; blocks?: BlockError[]; unchecked?: true }

function optionalCell(v: unknown): string | null | undefined {
  if (v === undefined) return undefined
  if (v === NO_CELL) return null
  if (!isCellId(v)) {
    throw new InvalidParams(`params.cell must be a cell id, e.g. c-1a2b3c4d, or "${NO_CELL}"`)
  }
  return v
}

function readReply<T>(reply: T | CanvasReadError): T {
  if (reply && typeof reply === 'object' && 'error' in reply) throw new InvalidParams(reply.message)
  return reply as T
}

/**
 * 마감은 요청 시작부터 `replyMs` 하나로, 창이 준비되기를 기다리는 시간도 여기에 든다. 계약은 `core/crates/maru` 의 모듈
 * doc 과 `docs/contracts/cell-and-window-requests.md` 에 있다.
 */
export function createCanvasRequests(
  window: () => BrowserWindow | undefined,
  windowReady: WindowReady,
  cellOf: CellOf,
  replyMs = WINDOW_WAIT_MS
) {
  let nextId = 0
  const pending = new Map<number, (reply: unknown) => void>()

  async function ask<T>(channel: CanvasChannel, arg: () => unknown): Promise<T | undefined> {
    const id = nextId++
    let timer: NodeJS.Timeout | undefined
    try {
      const reply = new Promise<T | undefined>((resolve) => {
        pending.set(id, (r) => resolve(r as T))
        timer = setTimeout(() => resolve(undefined), replyMs)
      })
      await sendWhenReady(window, windowReady, replyMs, (win) =>
        win.webContents.send(channel, arg(), id)
      )
      return await reply
    } finally {
      clearTimeout(timer)
      pending.delete(id)
    }
  }

  const noAnswer = (): never => {
    throw new Error(`the window did not answer within ${replyMs / 1000}s`)
  }

  async function put(params: Record<string, unknown>, pty: string): Promise<CanvasPutResult> {
    const doc = await putDoc(params)
    const owner = ownerOf(pty, cellOf)
    const reply = await ask<CanvasPutReply>('canvas:put', () => ({ ...doc, ...owner() }))
    if (!reply || !('blocks' in reply)) return { id: doc.id, unchecked: true }
    return reply.blocks.length ? { id: doc.id, blocks: reply.blocks } : { id: doc.id }
  }

  async function list(
    params: Record<string, unknown>,
    pty: string
  ): Promise<{ docs: CanvasRow[] }> {
    const cell = optionalCell(params.cell)
    const all = optionalBoolean(params.all, 'all')
    if (all && cell !== undefined) {
      throw new InvalidParams('params.all cannot be used when params.cell is given')
    }
    const query = (): CanvasListQuery => {
      if (all) return { all: true }
      if (cell !== undefined) return { cell }
      const caller = cellOf(pty)
      return caller === undefined ? { all: true } : { cell: caller }
    }
    return readReply((await ask<CanvasListReply>('canvas:list', query)) ?? noAnswer())
  }

  async function get(params: Record<string, unknown>, pty: string): Promise<CanvasDocText> {
    const id = docId(params)
    const cell = optionalCell(params.cell)
    const query = (): CanvasGetQuery => {
      const at = cell !== undefined ? cell : cellOf(pty)
      return at === undefined ? { id } : { id, cell: at }
    }
    return readReply((await ask<CanvasGetReply>('canvas:get', query)) ?? noAnswer()).doc
  }

  async function remove(params: Record<string, unknown>, pty: string): Promise<null> {
    const id = docId(params)
    const owner = ownerOf(pty, cellOf)
    const query = (): CanvasRemoveQuery => ({ id, cell: owner().cell ?? null })
    readReply((await ask<CanvasRemoveReply>('canvas:remove', query)) ?? noAnswer())
    return null
  }

  return {
    put,
    list,
    get,
    remove,
    handlers: {
      'canvas.put': put,
      'canvas.list': list,
      'canvas.get': get,
      'canvas.remove': remove
    } satisfies Handlers,
    reply: (id: number, reply: unknown): void => pending.get(id)?.(reply)
  }
}

function docId(params: Record<string, unknown>): string {
  const { id } = params
  if (typeof id !== 'string' || id === '') {
    throw new InvalidParams('params.id must be a non-empty string')
  }
  return id
}

async function putDoc(params: Record<string, unknown>): Promise<CanvasDoc> {
  const { text, path, id, title } = params
  if ((text === undefined) === (path === undefined)) {
    throw new InvalidParams('params must have exactly one of text and path')
  }
  if (text !== undefined && typeof text !== 'string') {
    throw new InvalidParams('params.text must be a string')
  }
  if (path !== undefined && (typeof path !== 'string' || !isAbsolute(path))) {
    throw new InvalidParams('params.path must be an absolute path')
  }
  if (id !== undefined && (typeof id !== 'string' || id === '')) {
    throw new InvalidParams('params.id must be a non-empty string')
  }
  if (title !== undefined && typeof title !== 'string') {
    throw new InvalidParams('params.title must be a string')
  }
  const titled = title === undefined ? {} : { title }
  return typeof path === 'string'
    ? { ...(await putFileDoc(resolve(path))), ...(id === undefined ? {} : { id }), ...titled }
    : { id: id ?? randomUUID(), kind: 'markdown', text: text as string, ...titled }
}

/**
 * `canvas.put` 이 `path` 로 넣는 문서다. 링크와 같은 `fileDoc` 으로 만들고, 그릴 수 없으면 `InvalidParams` 로 그 이유를
 * 알린다. 제목은 붙이지 않는다 — `title` 이 없으면 renderer 가 마크다운의 첫 제목을 보이고, 첫 제목이 없으면 `path` 의
 * 파일 이름을 보인다.
 */
async function putFileDoc(path: string): Promise<CanvasDoc> {
  const info = await stat(path).catch(() => null)
  if (!info) throw new InvalidParams(`cannot read ${path}`)
  if (!info.isFile()) throw new InvalidParams(`${path} is not a file`)
  const doc = await fileDoc(path).catch(() => `cannot read ${path}`)
  if (typeof doc === 'string') throw new InvalidParams(doc)
  // `.mmd`·`.mermaid` 는 `mermaidDoc` 이 펜스로 감싸 비지 않으므로, 이 검사는 `.md`·`.markdown` 만 거른다.
  if (doc.kind === 'markdown' && !/\S/.test(doc.text)) throw new InvalidParams(`${path} is empty`)
  return doc
}
