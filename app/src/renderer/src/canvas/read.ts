import {
  NO_CELL,
  type CanvasDocText,
  type CanvasGetQuery,
  type CanvasGetReply,
  type CanvasListQuery,
  type CanvasListReply,
  type CanvasReadError,
  type CanvasRemoveQuery,
  type CanvasRemoveReply,
  type CanvasRow
} from '../../../shared/canvas'
import { docKey, sourceOf, type CanvasEntry } from './store'

export type Known = (cell: string) => boolean

const cellOf = (entry: CanvasEntry): string | null => entry.cell ?? null

function row(entry: CanvasEntry): CanvasRow {
  return {
    cell: cellOf(entry),
    id: entry.id,
    title: entry.title,
    kind: entry.kind,
    ...(entry.path === undefined ? {} : { path: entry.path }),
    ...(entry.pty === undefined ? {} : { pty: entry.pty }),
    at: new Date(entry.at).toISOString()
  }
}

function unknownCell(
  entries: readonly CanvasEntry[],
  knows: Known,
  cell: string | null | undefined
): CanvasReadError | undefined {
  if (typeof cell !== 'string' || knows(cell) || entries.some((e) => e.cell === cell)) return
  return { error: 'no_cell', message: `no cell ${cell}` }
}

export function listRows(
  entries: readonly CanvasEntry[],
  knows: Known,
  query: CanvasListQuery
): CanvasListReply {
  if ('all' in query) return { docs: entries.map(row) }
  return (
    unknownCell(entries, knows, query.cell) ?? {
      docs: entries.filter((e) => cellOf(e) === query.cell).map(row)
    }
  )
}

/** 원문은 `sourceOf` 가 주는, 문서를 넣을 때 받은 글이다. mermaid 파일은 감싼 펜스를 뺀 원문이다. */
export function getDoc(
  entries: readonly CanvasEntry[],
  knows: Known,
  query: CanvasGetQuery
): CanvasGetReply {
  const { id, cell } = query
  const bad = unknownCell(entries, knows, cell)
  if (bad) return bad
  const found = entries.filter((e) => e.id === id && (cell === undefined || cellOf(e) === cell))
  if (!found.length) return noDoc(id, cell)
  if (found.length > 1) {
    const cells = found.map((e) => cellOf(e) ?? NO_CELL).join(', ')
    return {
      error: 'ambiguous',
      message: `document ${id} is in more than one cell (${cells}); give the cell`
    }
  }
  return { doc: docText(found[0]!) }
}

export function removeDoc(
  discard: (key: string) => boolean,
  query: CanvasRemoveQuery
): CanvasRemoveReply {
  const { id, cell } = query
  return discard(docKey(id, cell ?? undefined)) ? { removed: true } : noDoc(id, cell)
}

function noDoc(id: string, cell: string | null | undefined): CanvasReadError {
  const where = cell === undefined ? '' : cell === null ? ' without a cell' : ` in cell ${cell}`
  return { error: 'no_doc', message: `no document ${id}${where}` }
}

function docText(entry: CanvasEntry): CanvasDocText {
  const doc: CanvasDocText = row(entry)
  if (entry.kind === 'image') return { ...doc, name: entry.name }
  const source = sourceOf(entry)
  if (source && 'text' in source) doc.text = source.text
  if (entry.kind === 'code' && entry.line !== undefined) doc.line = entry.line
  return doc
}
