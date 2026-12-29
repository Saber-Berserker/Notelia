import { setBlockType, toggleMark, wrapIn, lift } from 'prosemirror-commands'
import { wrapInList, liftListItem, sinkListItem } from 'prosemirror-schema-list'
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  goToNextCell,
  setCellAttr,
  isInTable,
  TableMap
} from 'prosemirror-tables'
import type { Mark, MarkType, Node as PMNode } from 'prosemirror-model'
import type { EditorState, Transaction } from 'prosemirror-state'
import { TextSelection } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { markoraSchema, type AlertKind, type DiagramKind } from './schema'
import { findMarkRange, INLINE_MARK_EXIT_META } from './plugins/cursorRevealPlugin'

export type CommandFn = (state: EditorState, dispatch?: (tr: Transaction) => void, view?: EditorView) => boolean

/**
 * T9 (Typora): Ctrl+1..6 sets heading level, OR toggles back to normal `paragraph`
 * if the current block is ALREADY a heading of that exact level.
 */
export function setHeading(level: number): CommandFn {
  const clamped = Math.max(1, Math.min(6, level))
  return (state, dispatch) => {
    const { $from } = state.selection
    if ($from.parent.type === markoraSchema.nodes.heading && Number($from.parent.attrs.level) === clamped) {
      return setBlockType(markoraSchema.nodes.paragraph)(state, dispatch)
    }
    return setBlockType(markoraSchema.nodes.heading, { level: clamped })(state, dispatch)
  }
}

export function setParagraph(): CommandFn {
  return setBlockType(markoraSchema.nodes.paragraph)
}

export function changeHeadingLevel(delta: -1 | 1): CommandFn {
  return (state, dispatch) => {
    const parent = state.selection.$from.parent
    if (parent.type === markoraSchema.nodes.heading) {
      const next = Number(parent.attrs.level || 1) + delta
      if (next < 1 || next > 6) return setParagraph()(state, dispatch)
      return setHeading(next)(state, dispatch)
    }
    return setHeading(delta > 0 ? 1 : 6)(state, dispatch)
  }
}

export interface ActiveTableInfo {
  tablePos: number
  tableSize: number
  rows: number
  cols: number
  rowIdx: number
  colIdx: number
  align: 'left' | 'center' | 'right' | null
}

/**
 * Returns metadata about the table currently holding the editor selection, or `null`.
 */
export function getActiveTableInfo(state: EditorState): ActiveTableInfo | null {
  if (!isInTable(state)) return null
  const $pos = state.selection.$from
  let tableDepth = -1
  let rowDepth = -1
  let cellDepth = -1
  for (let d = $pos.depth; d > 0; d--) {
    const t = $pos.node(d).type
    if (cellDepth < 0 && (t === markoraSchema.nodes.table_cell || t === markoraSchema.nodes.table_header)) {
      cellDepth = d
    }
    if (rowDepth < 0 && t === markoraSchema.nodes.table_row) {
      rowDepth = d
    }
    if (t === markoraSchema.nodes.table) {
      tableDepth = d
      break
    }
  }
  if (tableDepth < 0 || rowDepth < 0 || cellDepth < 0) return null
  const tableNode = $pos.node(tableDepth)
  const cellNode = $pos.node(cellDepth)
  const tablePos = $pos.before(tableDepth)
  const firstRow = tableNode.firstChild
  const cols = firstRow ? firstRow.childCount : 0
  const rawAlign = String(cellNode.attrs.align || '').toLowerCase()
  const align =
    rawAlign === 'left' || rawAlign === 'center' || rawAlign === 'right'
      ? (rawAlign as 'left' | 'center' | 'right')
      : null
  return {
    tablePos,
    tableSize: tableNode.nodeSize,
    rows: tableNode.childCount,
    cols,
    rowIdx: $pos.index(tableDepth),
    colIdx: $pos.index(rowDepth),
    align
  }
}

export function insertTable(rows: number, cols: number): CommandFn {
  return (state, dispatch) => {
    const safeRows = Math.max(2, Math.min(30, rows))
    const safeCols = Math.max(1, Math.min(16, cols))
    const headerCells = Array.from({ length: safeCols }, (_, idx) =>
      markoraSchema.nodes.table_header.create(null, [
        markoraSchema.nodes.paragraph.create(null, [markoraSchema.text(`Column ${idx + 1}`)])
      ])
    )
    const bodyRows = Array.from({ length: safeRows - 1 }, () =>
      markoraSchema.nodes.table_row.create(
        null,
        Array.from({ length: safeCols }, () =>
          markoraSchema.nodes.table_cell.create(null, [markoraSchema.nodes.paragraph.create()])
        )
      )
    )
    const table = markoraSchema.nodes.table.create(null, [
      markoraSchema.nodes.table_row.create(null, headerCells),
      ...bodyRows
    ])
    if (dispatch) {
      const { $from, empty } = state.selection
      let tr: Transaction
      let tablePos = $from.pos
      if (
        empty &&
        $from.depth === 1 &&
        $from.parent.type === markoraSchema.nodes.paragraph &&
        $from.parent.content.size === 0
      ) {
        tablePos = $from.before()
        tr = state.tr.replaceWith(tablePos, $from.after(), table)
      } else {
        tr = state.tr.replaceSelectionWith(table)
        const probe = Math.max(0, tr.selection.from - 1)
        let foundPos = -1
        tr.doc.nodesBetween(Math.max(0, probe - table.nodeSize), Math.min(tr.doc.content.size, probe + 2), (n, pos) => {
          if (n.type === markoraSchema.nodes.table) {
            foundPos = pos
          }
        })
        if (foundPos >= 0) tablePos = foundPos
      }
      // Place caret inside Row 0 Col 0 so the anchored table toolbar appears immediately
      const caretPos = Math.min(tablePos + 3, tr.doc.content.size - 1)
      if (tr.doc.nodeAt(tablePos)?.type === markoraSchema.nodes.table) {
        tr.setSelection(TextSelection.near(tr.doc.resolve(caretPos)))
      }
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

export function setTableColumnAlignToggle(align: 'left' | 'center' | 'right'): CommandFn {
  return (state, dispatch) => {
    const info = getActiveTableInfo(state)
    if (!info) return false
    const nextAlign = info.align === align ? null : align
    return setTableColumnAlign(nextAlign)(state, dispatch)
  }
}

function cloneCellAsType(cell: PMNode, targetType: typeof markoraSchema.nodes.table_cell, align: string | null): PMNode {
  const content = cell.content.size > 0 ? cell.content : [markoraSchema.nodes.paragraph.create()]
  return targetType.create({ ...cell.attrs, align }, content)
}

/**
 * Resizes the active table to `[targetRows, targetCols]`, preserving existing cell contents
 * and column alignments while keeping row 0 as `table_header` and body rows as `table_cell`.
 */
export function resizeTable(targetRows: number, targetCols: number): CommandFn {
  return (state, dispatch) => {
    const info = getActiveTableInfo(state)
    if (!info) return false
    const tableNode = state.doc.nodeAt(info.tablePos)
    if (!tableNode || tableNode.type !== markoraSchema.nodes.table) return false

    const nextRows = Math.max(1, Math.min(50, Math.round(targetRows) || 1))
    const nextCols = Math.max(1, Math.min(20, Math.round(targetCols) || 1))
    if (nextRows === info.rows && nextCols === info.cols) return true
    if (!dispatch) return true

    const colAligns: Array<string | null> = []
    const firstRow = tableNode.firstChild
    for (let c = 0; c < nextCols; c++) {
      const existing = firstRow && c < firstRow.childCount ? firstRow.child(c) : null
      colAligns.push(existing ? (existing.attrs.align as string | null) ?? null : null)
    }

    const newRows: PMNode[] = []
    for (let r = 0; r < nextRows; r++) {
      const cellType = r === 0 ? markoraSchema.nodes.table_header : markoraSchema.nodes.table_cell
      const existingRow = r < tableNode.childCount ? tableNode.child(r) : null
      const cells: PMNode[] = []
      for (let c = 0; c < nextCols; c++) {
        if (existingRow && c < existingRow.childCount) {
          cells.push(cloneCellAsType(existingRow.child(c), cellType, colAligns[c]))
        } else {
          cells.push(cellType.create({ align: colAligns[c] }, [markoraSchema.nodes.paragraph.create()]))
        }
      }
      newRows.push(markoraSchema.nodes.table_row.create(null, cells))
    }

    const nextTable = markoraSchema.nodes.table.create(tableNode.attrs, newRows)
    const tr = state.tr.replaceWith(info.tablePos, info.tablePos + tableNode.nodeSize, nextTable)

    const safeRow = Math.min(info.rowIdx, nextRows - 1)
    const safeCol = Math.min(info.colIdx, nextCols - 1)
    let pos = info.tablePos + 1
    for (let r = 0; r < safeRow; r++) pos += newRows[r].nodeSize
    pos += 1 // enter row
    for (let c = 0; c < safeCol; c++) pos += newRows[safeRow].child(c).nodeSize
    pos += 2 // enter cell + paragraph
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size - 1))))
    dispatch(tr.scrollIntoView())
    return true
  }
}

/**
 * Moves a row inside any table at `tablePos` from `fromRowIdx` to `toRowIdx`.
 * Ensures row 0 always uses `table_header` and rows >= 1 use `table_cell`.
 */
export function reorderTableRow(tablePos: number, fromRowIdx: number, toRowIdx: number): CommandFn {
  return (state, dispatch) => {
    const tableNode = state.doc.nodeAt(tablePos)
    if (!tableNode || tableNode.type !== markoraSchema.nodes.table) return false
    const rowCount = tableNode.childCount
    if (
      fromRowIdx < 0 ||
      fromRowIdx >= rowCount ||
      toRowIdx < 0 ||
      toRowIdx >= rowCount ||
      fromRowIdx === toRowIdx
    ) {
      return false
    }
    if (!dispatch) return true

    const headerRow = tableNode.firstChild
    const colAligns: Array<string | null> = []
    if (headerRow) {
      for (let c = 0; c < headerRow.childCount; c++) {
        colAligns.push((headerRow.child(c).attrs.align as string | null) ?? null)
      }
    }

    const rows: PMNode[] = []
    for (let r = 0; r < rowCount; r++) rows.push(tableNode.child(r))
    const [moved] = rows.splice(fromRowIdx, 1)
    rows.splice(toRowIdx, 0, moved)

    const normalizedRows = rows.map((row, rIdx) => {
      const targetCellType = rIdx === 0 ? markoraSchema.nodes.table_header : markoraSchema.nodes.table_cell
      const cells: PMNode[] = []
      row.forEach((cell, _off, cIdx) => {
        cells.push(cloneCellAsType(cell, targetCellType, colAligns[cIdx] ?? null))
      })
      return markoraSchema.nodes.table_row.create(row.attrs, cells)
    })

    const nextTable = markoraSchema.nodes.table.create(tableNode.attrs, normalizedRows)
    const tr = state.tr.replaceWith(tablePos, tablePos + tableNode.nodeSize, nextTable)

    let targetRowStart = tablePos + 1
    for (let r = 0; r < toRowIdx; r++) targetRowStart += normalizedRows[r].nodeSize
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(targetRowStart + 3, tr.doc.content.size - 1))))
    dispatch(tr.scrollIntoView())
    return true
  }
}

/**
 * Moves a column inside any table at `tablePos` from `fromColIdx` to `toColIdx`.
 */
export function reorderTableCol(tablePos: number, fromColIdx: number, toColIdx: number): CommandFn {
  return (state, dispatch) => {
    const tableNode = state.doc.nodeAt(tablePos)
    if (!tableNode || tableNode.type !== markoraSchema.nodes.table) return false
    const firstRow = tableNode.firstChild
    if (!firstRow) return false
    const colCount = firstRow.childCount
    if (
      fromColIdx < 0 ||
      fromColIdx >= colCount ||
      toColIdx < 0 ||
      toColIdx >= colCount ||
      fromColIdx === toColIdx
    ) {
      return false
    }
    if (!dispatch) return true

    const newRows: PMNode[] = []
    for (let r = 0; r < tableNode.childCount; r++) {
      const row = tableNode.child(r)
      const cells: PMNode[] = []
      for (let c = 0; c < row.childCount; c++) cells.push(row.child(c))
      if (fromColIdx < cells.length) {
        const [movedCell] = cells.splice(fromColIdx, 1)
        cells.splice(Math.min(toColIdx, cells.length), 0, movedCell)
      }
      newRows.push(markoraSchema.nodes.table_row.create(row.attrs, cells))
    }

    const nextTable = markoraSchema.nodes.table.create(tableNode.attrs, newRows)
    const tr = state.tr.replaceWith(tablePos, tablePos + tableNode.nodeSize, nextTable)

    let targetPos = tablePos + 2 // enter table + row 0
    for (let c = 0; c < toColIdx; c++) targetPos += newRows[0].child(c).nodeSize
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(targetPos + 2, tr.doc.content.size - 1))))
    dispatch(tr.scrollIntoView())
    return true
  }
}

export function setTableColumnAlign(align: 'left' | 'center' | 'right' | null): CommandFn {
  return (state, dispatch) => {
    if (!isInTable(state)) return false
    const $pos = state.selection.$from
    let tablePos = -1
    let tableNode = null
    for (let d = $pos.depth; d > 0; d--) {
      if ($pos.node(d).type === markoraSchema.nodes.table) {
        tablePos = $pos.before(d)
        tableNode = $pos.node(d)
        break
      }
    }
    if (!tableNode || tablePos < 0) return setCellAttr('align', align)(state, dispatch)

    // Find current column index via TableMap
    const map = TableMap.get(tableNode)
    let cellPos = -1
    for (let d = $pos.depth; d > 0; d--) {
      const n = $pos.node(d)
      if (n.type === markoraSchema.nodes.table_cell || n.type === markoraSchema.nodes.table_header) {
        cellPos = $pos.before(d) - tablePos - 1
        break
      }
    }
    if (cellPos < 0) return false
    const rect = map.findCell(cellPos)
    if (!dispatch) return true
    const tr = state.tr
    for (let r = 0; r < map.height; r++) {
      const cOffset = map.map[r * map.width + rect.left]
      const absPos = tablePos + 1 + cOffset
      const cell = state.doc.nodeAt(absPos)
      if (cell) {
        tr.setNodeMarkup(absPos, undefined, { ...cell.attrs, align })
      }
    }
    dispatch(tr)
    return true
  }
}

export function moveTableRow(dir: -1 | 1): CommandFn {
  return (state, dispatch) => {
    if (!isInTable(state)) return false
    const $pos = state.selection.$from
    let tableDepth = -1
    let rowDepth = -1
    for (let d = $pos.depth; d > 0; d--) {
      if ($pos.node(d).type === markoraSchema.nodes.table_row) rowDepth = d
      if ($pos.node(d).type === markoraSchema.nodes.table) {
        tableDepth = d
        break
      }
    }
    if (tableDepth < 0 || rowDepth < 0) return false
    const table = $pos.node(tableDepth)
    const rowIdx = $pos.index(tableDepth)
    const targetIdx = rowIdx + dir
    if (rowIdx === 0 || targetIdx <= 0 || targetIdx >= table.childCount) return false
    if (!dispatch) return true

    const relInRow = $pos.pos - $pos.before(rowDepth)
    const rows: PMNode[] = []
    for (let i = 0; i < table.childCount; i++) rows.push(table.child(i))
    const tmp = rows[rowIdx]
    rows[rowIdx] = rows[targetIdx]
    rows[targetIdx] = tmp

    const newTable = markoraSchema.nodes.table.create(table.attrs, rows)
    const tableStart = $pos.before(tableDepth)
    const tr = state.tr.replaceWith(tableStart, tableStart + table.nodeSize, newTable)
    let targetRowStart = tableStart + 1
    for (let i = 0; i < targetIdx; i++) targetRowStart += rows[i].nodeSize
    const nextCursor = Math.max(targetRowStart + 1, Math.min(targetRowStart + relInRow, tr.doc.content.size - 1))
    tr.setSelection(TextSelection.near(tr.doc.resolve(nextCursor)))
    dispatch(tr.scrollIntoView())
    return true
  }
}

/**
 * T7 (Typora `TableEdit.moveToBelowCell`):
 * Pressing Enter inside a table moves the caret directly into the same-column cell in the row below
 * (or right below the table when on the last row, inserting a trailing paragraph if needed).
 */
export function handleTableEnterMoveBelowCommand(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  if (!isInTable(state)) return false
  const $pos = state.selection.$from
  let tablePos = -1
  let tableNode: PMNode | null = null
  let cellPos = -1
  for (let d = $pos.depth; d > 0; d--) {
    const n = $pos.node(d)
    if (cellPos < 0 && (n.type === markoraSchema.nodes.table_cell || n.type === markoraSchema.nodes.table_header)) {
      cellPos = $pos.before(d)
    }
    if (n.type === markoraSchema.nodes.table) {
      tablePos = $pos.before(d)
      tableNode = n
      break
    }
  }
  if (!tableNode || tablePos < 0 || cellPos < 0) return false

  const map = TableMap.get(tableNode)
  const relCellPos = cellPos - tablePos - 1
  const rect = map.findCell(relCellPos)

  if (!dispatch) return true

  // Row exists below -> jump to same column in next row!
  if (rect.bottom < map.height) {
    const nextCellRel = map.map[rect.bottom * map.width + rect.left]
    const nextCellAbs = tablePos + 1 + nextCellRel
    const nextCell = state.doc.nodeAt(nextCellAbs)
    if (nextCell) {
      const firstPara = nextCell.firstChild
      const targetPos = firstPara ? nextCellAbs + 2 + firstPara.content.size : nextCellAbs + 1
      const tr = state.tr.setSelection(TextSelection.near(state.doc.resolve(targetPos)))
      dispatch(tr.scrollIntoView())
      return true
    }
  }

  // Last row -> jump directly below the table (create a fresh paragraph if table is last block)
  const afterTable = tablePos + tableNode.nodeSize
  if (afterTable < state.doc.content.size) {
    const tr = state.tr.setSelection(TextSelection.near(state.doc.resolve(afterTable)))
    dispatch(tr.scrollIntoView())
    return true
  }
  const tr = state.tr.insert(afterTable, markoraSchema.nodes.paragraph.create())
  tr.setSelection(TextSelection.create(tr.doc, afterTable + 1))
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * T7 (Excel-style custom shortcut `Alt+Enter`):
 * Inserts an explicit in-cell line break (`<br/>`) inside the current table cell.
 */
export function handleTableCellLineBreakCommand(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  if (!isInTable(state)) return false
  if (!dispatch) return true
  const tr = state.tr.replaceSelectionWith(markoraSchema.nodes.hard_break.create()).scrollIntoView()
  dispatch(tr)
  return true
}

/**
 * T8 (Typora `TableEdit.moveToNextCell`):
 * Pressing Tab inside a table moves to the next cell; on the very last cell of the table,
 * automatically inserts a new row below and places the caret into its first cell!
 */
export function handleTableTabNextOrAddRowCommand(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  if (!isInTable(state)) return false
  if (goToNextCell(1)(state, dispatch)) return true

  // At the very last cell of the table -> append a new row and focus its first cell!
  let addedTr: Transaction | null = null
  const ok = addRowAfter(state, (tr) => {
    addedTr = tr
  })
  if (!ok || !addedTr) return false
  if (!dispatch) return true

  const tr: Transaction = addedTr
  // Locate the newly added row (last row of the enclosing table) and move caret to its 1st cell
  const $sel = tr.selection.$from
  for (let d = $sel.depth; d > 0; d--) {
    const n = $sel.node(d)
    if (n.type === markoraSchema.nodes.table && n.childCount > 0) {
      const tableStart = $sel.before(d)
      let rowOffset = tableStart + 1
      for (let i = 0; i < n.childCount - 1; i++) {
        rowOffset += n.child(i).nodeSize
      }
      // row(+1) -> firstCell(+1) -> paragraph(+1) = +3
      const firstCellCaret = Math.min(rowOffset + 3, tr.doc.content.size - 1)
      tr.setSelection(TextSelection.near(tr.doc.resolve(firstCellCaret)))
      break
    }
  }
  dispatch(tr.scrollIntoView())
  return true
}

export function moveTableCol(dir: -1 | 1): CommandFn {
  return (state, dispatch) => {
    if (!isInTable(state)) return false
    const $pos = state.selection.$from
    let tableDepth = -1
    let rowDepth = -1
    for (let d = $pos.depth; d > 0; d--) {
      if ($pos.node(d).type === markoraSchema.nodes.table_row) rowDepth = d
      if ($pos.node(d).type === markoraSchema.nodes.table) {
        tableDepth = d
        break
      }
    }
    if (tableDepth < 0 || rowDepth < 0) return false
    const table = $pos.node(tableDepth)
    const rowIdx = $pos.index(tableDepth)
    const colIdx = $pos.index(rowDepth)
    const cellInnerOffset = $pos.parentOffset
    const firstRow = table.child(0)
    const targetIdx = colIdx + dir
    if (targetIdx < 0 || targetIdx >= firstRow.childCount) return false
    if (!dispatch) return true

    const newRows = []
    for (let r = 0; r < table.childCount; r++) {
      const row = table.child(r)
      const cells = []
      for (let c = 0; c < row.childCount; c++) cells.push(row.child(c))
      const tmp = cells[colIdx]
      cells[colIdx] = cells[targetIdx]
      cells[targetIdx] = tmp
      newRows.push(markoraSchema.nodes.table_row.create(row.attrs, cells))
    }
    const newTable = markoraSchema.nodes.table.create(table.attrs, newRows)
    const tableStart = $pos.before(tableDepth)
    const tr = state.tr.replaceWith(tableStart, tableStart + table.nodeSize, newTable)
    // Retain caret inside the moved column & row
    let targetPos = tableStart + 1
    for (let r = 0; r < rowIdx && r < newTable.childCount; r++) {
      targetPos += newTable.child(r).nodeSize
    }
    targetPos += 1 // enter table_row
    const movedRow = newTable.child(Math.min(rowIdx, newTable.childCount - 1))
    for (let c = 0; c < targetIdx && c < movedRow.childCount; c++) {
      targetPos += movedRow.child(c).nodeSize
    }
    const movedCell = movedRow.child(Math.min(targetIdx, movedRow.childCount - 1))
    const maxOffset = Math.max(0, movedCell.textContent.length)
    const caretPos = Math.min(targetPos + 2 + Math.min(cellInnerOffset, maxOffset), tr.doc.content.size - 1)
    tr.setSelection(TextSelection.near(tr.doc.resolve(caretPos)))
    dispatch(tr.scrollIntoView())
    return true
  }
}

export function insertCodeBlock(language = ''): CommandFn {
  return (state, dispatch) => {
    const node = markoraSchema.nodes.code_block.create({ language })
    if (dispatch) {
      const { $from } = state.selection
      if (state.selection.empty && $from.parent.type === markoraSchema.nodes.paragraph && $from.parent.content.size === 0) {
        const paraFrom = $from.before()
        const paraTo = $from.after()
        const tr = state.tr.replaceWith(paraFrom, paraTo, node)
        tr.setSelection(TextSelection.create(tr.doc, paraFrom + 1))
        dispatch(tr.scrollIntoView())
      } else {
        const tr = state.tr.replaceSelectionWith(node)
        const probe = Math.max(1, tr.selection.from - 1)
        const $p = tr.doc.resolve(probe)
        if ($p.parent.type === markoraSchema.nodes.code_block) {
          tr.setSelection(TextSelection.create(tr.doc, $p.start()))
        }
        dispatch(tr.scrollIntoView())
      }
    }
    return true
  }
}

export function insertMathBlock(content = ''): CommandFn {
  return (state, dispatch) => {
    const node = markoraSchema.nodes.math_block.create({ content })
    if (dispatch) {
      dispatch(state.tr.replaceSelectionWith(node).scrollIntoView())
    }
    return true
  }
}

export function insertDiagramBlock(kind: DiagramKind, content?: string): CommandFn {
  const templates: Record<DiagramKind, string> = {
    mermaid: 'graph TD\n  A[Start] --> B{Decision}\n  B -->|Yes| C[Done]\n  B -->|No| A',
    flow: 'st=>start: Start\nop=>operation: Process\ncond=>condition: Valid?\ne=>end: End\nst->op->cond\ncond(yes)->e\ncond(no)->op',
    sequence: 'Title: Interaction\nAlice->Bob: Hello Bob\nNote right of Bob: Bob thinks\nBob-->Alice: Hi Alice!'
  }
  return (state, dispatch) => {
    const node = markoraSchema.nodes.diagram_block.create({ kind, content: content ?? templates[kind] })
    if (dispatch) {
      dispatch(state.tr.replaceSelectionWith(node).scrollIntoView())
    }
    return true
  }
}

export function insertAlertBlock(alertType: AlertKind): CommandFn {
  return (state, dispatch) => {
    const node = markoraSchema.nodes.alert_block.create({ alertType }, [markoraSchema.nodes.paragraph.create()])
    if (dispatch) {
      dispatch(state.tr.replaceSelectionWith(node).scrollIntoView())
    }
    return true
  }
}

export function insertTaskList(): CommandFn {
  return toggleListType('task')
}

export function insertYamlFrontMatter(): CommandFn {
  return (state, dispatch) => {
    if (state.doc.firstChild?.type === markoraSchema.nodes.yaml_front_matter) return false
    const node = markoraSchema.nodes.yaml_front_matter.create({ content: 'title: \n' })
    if (dispatch) {
      dispatch(state.tr.insert(0, node).scrollIntoView())
    }
    return true
  }
}

export function insertTocBlock(): CommandFn {
  return (state, dispatch) => {
    if (dispatch) {
      dispatch(state.tr.replaceSelectionWith(markoraSchema.nodes.toc_block.create()).scrollIntoView())
    }
    return true
  }
}

export function insertHorizontalRule(): CommandFn {
  return (state, dispatch) => {
    if (dispatch) {
      dispatch(state.tr.replaceSelectionWith(markoraSchema.nodes.horizontal_rule.create()).scrollIntoView())
    }
    return true
  }
}

export function insertHtmlBlock(): CommandFn {
  return (state, dispatch) => {
    const node = markoraSchema.nodes.html_block.create({ content: '<div style="padding: 8px 12px; border: 1px solid #ccc; border-radius: 6px;">\n  Custom HTML Block\n</div>' })
    if (dispatch) {
      dispatch(state.tr.replaceSelectionWith(node).scrollIntoView())
    }
    return true
  }
}

export function insertFootnote(): CommandFn {
  return (state, dispatch) => {
    let maxNum = 0
    state.doc.descendants((n) => {
      if (n.type === markoraSchema.nodes.footnote_ref || n.type === markoraSchema.nodes.footnote_def) {
        const num = parseInt(String(n.attrs.label || '0'), 10)
        if (!Number.isNaN(num) && num > maxNum) maxNum = num
      }
    })
    const label = String(maxNum + 1)
    if (dispatch) {
      const tr = state.tr.replaceSelectionWith(markoraSchema.nodes.footnote_ref.create({ label }))
      const defNode = markoraSchema.nodes.footnote_def.create({ label }, [markoraSchema.text('Footnote text')])
      tr.insert(tr.doc.content.size, defNode)
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

export function insertInlineMath(content = 'E = mc^2'): CommandFn {
  return (state, dispatch) => {
    const selected = state.doc.textBetween(state.selection.from, state.selection.to)
    const node = markoraSchema.nodes.inline_math.create({ content: selected || content })
    if (dispatch) {
      dispatch(state.tr.replaceSelectionWith(node).scrollIntoView())
    }
    return true
  }
}

export function insertImageNode(src: string, alt = ''): CommandFn {
  return (state, dispatch) => {
    const node = markoraSchema.nodes.image.create({ src, alt, syntax: 'markdown' })
    if (dispatch) {
      dispatch(state.tr.replaceSelectionWith(node).scrollIntoView())
    }
    return true
  }
}

/**
 * Finds the word span touching `pos` using `Intl.Segmenter` (handles both English/Latin words
 * and Chinese/Japanese/Korean word segmentation accurately, matching Typora's `selectWord`).
 */
export function findWordRangeAtPos(
  doc: PMNode,
  pos: number,
  locale = 'zh-CN'
): { from: number; to: number } | null {
  const $pos = doc.resolve(pos)
  if (!$pos.parent.isTextblock) return null
  const parentStart = $pos.start()
  const rel = $pos.parentOffset
  const text = $pos.parent.textBetween(0, $pos.parent.content.size, '\uFFFC', '\uFFFC')
  if (!text) return null

  const wordSegments: Array<{ start: number; end: number }> = []
  const IntlWithSeg = Intl as unknown as {
    Segmenter?: new (
      locales?: string,
      options?: { granularity: 'word' }
    ) => { segment: (input: string) => Iterable<{ segment: string; index: number; isWordLike?: boolean }> }
  }

  if (typeof IntlWithSeg.Segmenter === 'function') {
    const segmenter = new IntlWithSeg.Segmenter(locale || 'zh-CN', { granularity: 'word' })
    for (const seg of segmenter.segment(text)) {
      if (seg.isWordLike && seg.segment.length > 0 && !seg.segment.includes('\uFFFC')) {
        wordSegments.push({ start: seg.index, end: seg.index + seg.segment.length })
      }
    }
  } else {
    const re = /[\w\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]+/g
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      wordSegments.push({ start: m.index, end: m.index + m[0].length })
    }
  }

  // 1. Caret strictly inside a word (e.g. `hel|lo`)
  for (const w of wordSegments) {
    if (rel > w.start && rel < w.end) {
      return { from: parentStart + w.start, to: parentStart + w.end }
    }
  }
  // 2. Caret at end of a word (e.g. `hello| `) or start of a word (e.g. ` |hello`)
  const endingHere = wordSegments.find((w) => w.end === rel)
  const startingHere = wordSegments.find((w) => w.start === rel)
  if (endingHere && !startingHere) {
    return { from: parentStart + endingHere.start, to: parentStart + endingHere.end }
  }
  if (startingHere) {
    return { from: parentStart + startingHere.start, to: parentStart + startingHere.end }
  }
  return null
}

/**
 * T1 (Typora `Stylize.toggleStyle`):
 * - Non-empty selection -> standard `toggleMark`.
 * - Empty caret inside an existing mark of `markType` -> removes that mark from the entire contiguous span.
 * - Empty caret touching a word -> applies `markType` to the entire word (keeping caret in place!).
 * - Empty caret on empty line / whitespace -> toggles `storedMarks` so subsequent typing is formatted.
 */
export function smartToggleInlineMark(markType: MarkType, getLocale?: () => string): CommandFn {
  return (state, dispatch) => {
    const { selection, doc } = state
    if (!selection.empty) {
      return toggleMark(markType)(state, dispatch)
    }

    const { from, $from } = selection
    if (!$from.parent.isTextblock || $from.parent.type.spec.code) return false

    // 1. Check if cursor sits inside or directly touches an existing mark of `markType`
    const beforeMark: Mark | undefined = $from.nodeBefore?.marks.find((m) => m.type === markType)
    const afterMark: Mark | undefined = $from.nodeAfter?.marks.find((m) => m.type === markType)
    const storedHas = state.storedMarks?.some((m) => m.type === markType) ?? false

    // Strictly inside existing mark (`**hel|lo**`), OR inside stored mark on existing span (`**hello|**`),
    // OR touching a word that already carries `markType` (`**hello**|` or `|**hello**`)
    const wordRange = findWordRangeAtPos(doc, from, getLocale?.())
    const wordHasMark =
      wordRange !== null && doc.rangeHasMark(wordRange.from, wordRange.to, markType)

    const existingMark =
      beforeMark && afterMark
        ? beforeMark
        : storedHas && (beforeMark || afterMark)
          ? beforeMark || afterMark
          : wordHasMark
            ? beforeMark || afterMark
            : undefined

    if (existingMark) {
      const span = findMarkRange(doc, from, existingMark)
      if (span) {
        if (!dispatch) return true
        const tr = state.tr.removeMark(span.from, span.to, markType)
        const remaining = (state.storedMarks ?? $from.marks()).filter((m) => m.type !== markType)
        tr.setStoredMarks(remaining)
        tr.setMeta(INLINE_MARK_EXIT_META, true)
        dispatch(tr.scrollIntoView())
        return true
      }
    }

    // 2. Empty caret touching an unformatted word -> format the whole word in place!
    if (wordRange && !storedHas) {
      if (!dispatch) return true
      const newMark = markType.create()
      const tr = state.tr.addMark(wordRange.from, wordRange.to, newMark)
      tr.setSelection(TextSelection.create(tr.doc, from))
      const nextMarks = newMark.addToSet($from.marks())
      tr.setStoredMarks(nextMarks)
      dispatch(tr.scrollIntoView())
      return true
    }

    // 3. Empty line or whitespace -> toggle storedMarks
    return toggleMark(markType)(state, dispatch)
  }
}

export function isLikelyUrl(raw: string): boolean {
  const s = (raw || '').trim()
  if (!s || /\s/.test(s)) return false
  return /^(?:https?:\/\/|mailto:|ftp:\/\/|file:\/\/|www\.)\S+$/i.test(s)
}

/**
 * T4 (Pure Typora `Ctrl+K` inline link):
 * - If cursor is already inside a `link` mark -> toggles link OFF across the entire link span.
 * - If selection is non-empty & clipboard is a URL -> applies clickable link mark immediately.
 * - If selection is non-empty & clipboard is NOT a URL -> replaces with raw `[selected](|)` (caret inside `()`).
 * - If selection is empty & clipboard is a URL -> inserts raw `[|](clipUrl)` (caret inside `[]`).
 * - If selection is empty & clipboard is NOT a URL -> inserts raw `[|]()` (caret inside `[]`).
 */
export function insertSmartLinkInline(clipText?: string): CommandFn {
  return (state, dispatch) => {
    const { selection, doc } = state
    const { from, to, empty, $from } = selection
    if (!$from.parent.isTextblock || $from.parent.type.spec.code) return false

    const linkType = markoraSchema.marks.link

    // 1. Toggle OFF if cursor/selection is already inside a link
    if (empty) {
      const existing =
        $from.marks().find((m) => m.type === linkType) ||
        $from.nodeBefore?.marks.find((m) => m.type === linkType) ||
        $from.nodeAfter?.marks.find((m) => m.type === linkType)
      if (existing) {
        const span = findMarkRange(doc, from, existing)
        if (span) {
          if (!dispatch) return true
          const tr = state.tr
            .removeMark(span.from, span.to, linkType)
            .setStoredMarks(($from.marks() || []).filter((m) => m.type !== linkType))
            .setMeta(INLINE_MARK_EXIT_META, true)
          dispatch(tr.scrollIntoView())
          return true
        }
      }
    } else if (doc.rangeHasMark(from, to, linkType)) {
      if (!dispatch) return true
      dispatch(state.tr.removeMark(from, to, linkType).scrollIntoView())
      return true
    }

    const trimmedClip = (clipText || '').trim()
    const validUrl = isLikelyUrl(trimmedClip)
      ? trimmedClip.startsWith('www.')
        ? `https://${trimmedClip}`
        : trimmedClip
      : ''

    if (!dispatch) return true
    const outerMarks = $from.marks().filter((m) => m.type !== linkType)

    if (!empty) {
      if (validUrl) {
        // Apply live clickable link mark immediately!
        const tr = state.tr.addMark(from, to, linkType.create({ href: validUrl }))
        tr.setSelection(TextSelection.create(tr.doc, to))
          .setStoredMarks(outerMarks)
          .setMeta(INLINE_MARK_EXIT_META, true)
        dispatch(tr.scrollIntoView())
        return true
      }
      // Inline raw syntax `[selected](|)` with caret inside `()`
      const selectedText = doc.textBetween(from, to, ' ', ' ')
      const raw = `[${selectedText}]()`
      const tr = state.tr.replaceWith(from, to, markoraSchema.text(raw, outerMarks))
      const caretPos = from + raw.length - 1
      tr.setSelection(TextSelection.create(tr.doc, caretPos))
      tr.setStoredMarks(outerMarks)
      dispatch(tr.scrollIntoView())
      return true
    }

    // Empty selection -> `[|](validUrl)` or `[|]()` with caret inside `[]`
    const raw = `[](${validUrl})`
    const tr = state.tr.insert(from, markoraSchema.text(raw, outerMarks))
    tr.setSelection(TextSelection.create(tr.doc, from + 1))
    tr.setStoredMarks(outerMarks)
    dispatch(tr.scrollIntoView())
    return true
  }
}

export function toggleLink(href: string): CommandFn {
  return (state, dispatch) => {
    if (!href) {
      return insertSmartLinkInline()(state, dispatch)
    }
    const { from, to, empty } = state.selection
    if (empty) {
      if (dispatch) {
        const linkMark = markoraSchema.marks.link.create({ href })
        const tr = state.tr.insert(from, markoraSchema.text(href, [linkMark]))
        dispatch(tr)
      }
      return true
    }
    if (dispatch) {
      dispatch(state.tr.addMark(from, to, markoraSchema.marks.link.create({ href })))
    }
    return true
  }
}

/**
 * T2 (Typora `Ctrl+\` Clear Format):
 * - Non-empty selection -> removes all inline marks across `[from, to]`.
 * - Empty selection -> removes all inline marks across the entire current textblock + clears storedMarks.
 */
export function clearAllInlineFormat(): CommandFn {
  return (state, dispatch) => {
    const { from, to, empty, $from } = state.selection
    if (!dispatch) return true
    let tr = state.tr
    const rangeFrom = empty && $from.parent.isTextblock ? $from.start() : from
    const rangeTo = empty && $from.parent.isTextblock ? $from.end() : to
    for (const mark of Object.values(markoraSchema.marks)) {
      tr = tr.removeMark(rangeFrom, rangeTo, mark)
    }
    tr = tr.setStoredMarks([]).setMeta(INLINE_MARK_EXIT_META, true)
    dispatch(tr.scrollIntoView())
    return true
  }
}

export function toggleBlockquote(): CommandFn {
  return (state, dispatch) => {
    if (wrapIn(markoraSchema.nodes.blockquote)(state, dispatch)) return true
    return lift(state, dispatch)
  }
}

/**
 * T9 (Typora `Stylize.toggleIndent`):
 * - Not in a list -> wraps current block into the requested list type (`bullet` | `ordered` | `task`).
 * - Already inside the SAME list type -> toggles list OFF (unwraps cleanly back to normal paragraph).
 * - Inside a DIFFERENT list type -> converts the enclosing list IN-PLACE (`ul` <-> `ol` <-> `task`)
 *   while preserving every item, nested sublist, and exact cursor offset!
 */
export function toggleListType(target: 'bullet' | 'ordered' | 'task'): CommandFn {
  const targetListNode =
    target === 'bullet'
      ? markoraSchema.nodes.bullet_list
      : target === 'ordered'
        ? markoraSchema.nodes.ordered_list
        : markoraSchema.nodes.task_list
  const targetItemNode =
    target === 'task' ? markoraSchema.nodes.task_item : markoraSchema.nodes.list_item

  return (state, dispatch) => {
    const { $from } = state.selection
    let listDepth = -1
    let itemDepth = -1
    for (let d = $from.depth; d > 0; d--) {
      const t = $from.node(d).type
      if (itemDepth < 0 && (t === markoraSchema.nodes.list_item || t === markoraSchema.nodes.task_item)) {
        itemDepth = d
      }
      if (
        t === markoraSchema.nodes.bullet_list ||
        t === markoraSchema.nodes.ordered_list ||
        t === markoraSchema.nodes.task_list
      ) {
        listDepth = d
        break
      }
    }

    // Case 1: Not inside any list -> wrap current block
    if (listDepth < 0) {
      if (target === 'bullet' || target === 'ordered') {
        return wrapInList(targetListNode)(state, dispatch)
      }
      // Wrap current block into task_list > task_item preserving its text & cursor offset!
      if ($from.depth < 1) return false
      const blockFrom = $from.before($from.depth)
      const blockTo = $from.after($from.depth)
      const blockNode = $from.parent
      const relOffset = $from.parentOffset
      const para =
        blockNode.type === markoraSchema.nodes.paragraph
          ? blockNode
          : markoraSchema.nodes.paragraph.create(null, blockNode.isTextblock ? blockNode.content : undefined)
      const taskItem = markoraSchema.nodes.task_item.create({ checked: false }, [para])
      const taskList = markoraSchema.nodes.task_list.create(null, [taskItem])
      if (!dispatch) return true
      const tr = state.tr.replaceWith(blockFrom, blockTo, taskList)
      tr.setSelection(TextSelection.create(tr.doc, Math.min(blockFrom + 3 + relOffset, tr.doc.content.size)))
      dispatch(tr.scrollIntoView())
      return true
    }

    const currentList = $from.node(listDepth)

    // Case 2: Already inside the SAME list type -> toggle OFF (unwrap!)
    if (currentList.type === targetListNode) {
      if (itemDepth > 0) {
        const itemType = $from.node(itemDepth).type
        if (liftListItem(itemType)(state, dispatch)) {
          return true
        }
      }
      return lift(state, dispatch)
    }

    // Case 3: Inside a DIFFERENT list type -> convert enclosing list IN-PLACE preserving content & cursor!
    if (!dispatch) return true
    const listFrom = $from.before(listDepth)
    const listTo = $from.after(listDepth)
    const relFromList = $from.pos - listFrom
    const convertedItems: PMNode[] = []
    currentList.forEach((child) => {
      const attrs = target === 'task' ? { checked: Boolean(child.attrs.checked) } : null
      convertedItems.push(targetItemNode.create(attrs, child.content))
    })
    const nextListAttrs = target === 'ordered' ? { order: 1 } : null
    const nextList = targetListNode.create(nextListAttrs, convertedItems)
    const tr = state.tr.replaceWith(listFrom, listTo, nextList)
    const nextCursor = Math.max(listFrom + 1, Math.min(listFrom + relFromList, tr.doc.content.size - 1))
    tr.setSelection(TextSelection.near(tr.doc.resolve(nextCursor)))
    dispatch(tr.scrollIntoView())
    return true
  }
}

export function toggleBulletList(): CommandFn {
  return toggleListType('bullet')
}

export function toggleOrderedList(): CommandFn {
  return toggleListType('ordered')
}

/**
 * T10 (Typora `UserOp.lessIndent`):
 * Pressing Shift+Tab on a standalone indented paragraph or heading strips one leading
 * indent level (`\t` or up to `indentSize` leading spaces).
 */
export function handleStandaloneParagraphOutdentCommand(getIndentSize: () => number): CommandFn {
  return (state, dispatch) => {
    const { selection } = state
    if (!selection.empty) return false
    const { $from } = selection
    if (
      $from.parent.type !== markoraSchema.nodes.paragraph &&
      $from.parent.type !== markoraSchema.nodes.heading
    ) {
      return false
    }
    const text = $from.parent.textBetween(0, $from.parent.content.size, '\uFFFC', '\uFFFC')
    if (!text) return false

    let removeCount = 0
    if (text.startsWith('\t')) {
      removeCount = 1
    } else {
      const m = text.match(/^( +)/)
      if (m) {
        const step = Math.max(2, getIndentSize() || 2)
        removeCount = Math.min(m[1].length, step)
      }
    }
    if (removeCount <= 0) return false
    if (!dispatch) return true

    const startPos = $from.start()
    const tr = state.tr.delete(startPos, startPos + removeCount)
    dispatch(tr.scrollIntoView())
    return true
  }
}

/**
 * T11 (Typora): Pressing Backspace at offset 0 of a `blockquote`'s first paragraph
 * unwraps the blockquote cleanly back into normal paragraphs — even when the blockquote
 * is the very first block of the document (`pos === 0`)!
 */
export function handleBlockquoteStartBackspaceCommand(
  state: EditorState,
  dispatch?: (tr: Transaction) => void
): boolean {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.parentOffset !== 0 || $from.depth < 2) return false
  const bqDepth = $from.depth - 1
  const bqNode = $from.node(bqDepth)
  if (bqNode.type !== markoraSchema.nodes.blockquote || $from.index(bqDepth) !== 0) {
    return false
  }
  if (!dispatch) return true
  const bqFrom = $from.before(bqDepth)
  const bqTo = $from.after(bqDepth)
  const children: PMNode[] = []
  bqNode.forEach((child) => children.push(child))
  const tr = state.tr.replaceWith(bqFrom, bqTo, children)
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(bqFrom + 1, tr.doc.content.size))))
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * T12 (Typora `UserOp.moveRowUpOrDown`):
 * `Alt+Up` / `Alt+Down` moves ANY current table row, list item (with its nested sub-blocks),
 * or top-level/container block up or down while preserving exact cursor position!
 */
export function moveCurrentBlockCommand(dir: -1 | 1): CommandFn {
  return (state, dispatch) => {
    // 1. Inside a table -> swap table rows
    if (isInTable(state)) {
      return moveTableRow(dir)(state, dispatch)
    }

    const { $from } = state.selection
    if ($from.depth < 1) return false

    // 2. Inside a list_item / task_item -> swap with sibling item inside enclosing list
    let targetDepth = -1
    for (let d = $from.depth; d >= 1; d--) {
      const t = $from.node(d).type
      if (t === markoraSchema.nodes.list_item || t === markoraSchema.nodes.task_item) {
        targetDepth = d
        break
      }
    }

    // 3. Otherwise move the enclosing direct block (inside doc, blockquote, or alert_block)
    if (targetDepth < 0) {
      targetDepth = $from.depth >= 2 &&
        ($from.node($from.depth - 1).type === markoraSchema.nodes.blockquote ||
          $from.node($from.depth - 1).type === markoraSchema.nodes.alert_block)
        ? $from.depth
        : 1
    }

    const parentDepth = targetDepth - 1
    const parent = $from.node(parentDepth)
    const idx = $from.index(parentDepth)
    const swapIdx = idx + dir
    if (swapIdx < 0 || swapIdx >= parent.childCount) return false

    if (!dispatch) return true

    const curNode = parent.child(idx)
    const siblingNode = parent.child(swapIdx)
    const curStart = $from.before(targetDepth)
    const relCursor = $from.pos - curStart

    const rangeFrom = dir < 0 ? curStart - siblingNode.nodeSize : curStart
    const rangeTo = dir < 0 ? curStart + curNode.nodeSize : curStart + curNode.nodeSize + siblingNode.nodeSize
    const replacement = dir < 0 ? [curNode, siblingNode] : [siblingNode, curNode]
    const newCurStart = dir < 0 ? rangeFrom : rangeFrom + siblingNode.nodeSize

    const tr = state.tr.replaceWith(rangeFrom, rangeTo, replacement)
    const nextCursor = Math.max(newCurStart + 1, Math.min(newCurStart + relCursor, tr.doc.content.size - 1))
    tr.setSelection(TextSelection.near(tr.doc.resolve(nextCursor)))
    dispatch(tr.scrollIntoView())
    return true
  }
}

/**
 * T16 (`Ctrl+L`): Selects the entire content of the current line / textblock.
 */
export function selectCurrentLineCommand(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  const { $from } = state.selection
  if (!$from.parent.isTextblock) return false
  if (!dispatch) return true
  const tr = state.tr.setSelection(TextSelection.create(state.doc, $from.start(), $from.end()))
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * T16 (`Ctrl+D`): Selects the current word at the caret (Latin & CJK via `Intl.Segmenter`).
 */
export function selectCurrentWordCommand(getLocale?: () => string): CommandFn {
  return (state, dispatch) => {
    const word = findWordRangeAtPos(state.doc, state.selection.from, getLocale?.())
    if (!word) return false
    if (!dispatch) return true
    const tr = state.tr.setSelection(TextSelection.create(state.doc, word.from, word.to))
    dispatch(tr.scrollIntoView())
    return true
  }
}

/**
 * T16 (`Ctrl+Shift+Backspace`): Deletes the current line / block / list item / table row cleanly,
 * guaranteeing the document always remains valid and editable.
 */
export function deleteCurrentBlockCommand(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  // 1. Table row
  if (isInTable(state)) {
    const $from = state.selection.$from
    let tableNode: PMNode | null = null
    let rowIdx = -1
    for (let d = $from.depth; d > 0; d--) {
      if ($from.node(d).type === markoraSchema.nodes.table) {
        tableNode = $from.node(d)
        rowIdx = $from.index(d)
        break
      }
    }
    if (tableNode && tableNode.childCount > 1 && rowIdx > 0) {
      return deleteRow(state, dispatch)
    }
    if ($from.parent.isTextblock) {
      if (!dispatch) return true
      dispatch(state.tr.delete($from.start(), $from.end()).scrollIntoView())
      return true
    }
  }

  const { $from } = state.selection
  if ($from.depth < 1) return false

  // 2. List item / task item
  for (let d = $from.depth; d >= 2; d--) {
    const t = $from.node(d).type
    if (t === markoraSchema.nodes.list_item || t === markoraSchema.nodes.task_item) {
      const listDepth = d - 1
      const listNode = $from.node(listDepth)
      if (!dispatch) return true
      if (listNode.childCount <= 1) {
        const listFrom = $from.before(listDepth)
        const listTo = $from.after(listDepth)
        if (listDepth === 1 && state.doc.childCount <= 1) {
          const tr = state.tr.replaceWith(listFrom, listTo, markoraSchema.nodes.paragraph.create())
          tr.setSelection(TextSelection.create(tr.doc, 1))
          dispatch(tr.scrollIntoView())
          return true
        }
        const tr = state.tr.delete(listFrom, listTo)
        const pos = Math.max(1, Math.min(listFrom, tr.doc.content.size - 1))
        tr.setSelection(TextSelection.near(tr.doc.resolve(pos)))
        dispatch(tr.scrollIntoView())
        return true
      }
      const itemFrom = $from.before(d)
      const itemTo = $from.after(d)
      const tr = state.tr.delete(itemFrom, itemTo)
      const pos = Math.max(1, Math.min(itemFrom, tr.doc.content.size - 1))
      tr.setSelection(TextSelection.near(tr.doc.resolve(pos)))
      dispatch(tr.scrollIntoView())
      return true
    }
  }

  // 3. Regular block (paragraph, heading, code block, etc.)
  const blockDepth = $from.depth
  const blockFrom = $from.before(blockDepth)
  const blockTo = $from.after(blockDepth)
  const container = $from.node(blockDepth - 1)
  if (!dispatch) return true
  if (container.childCount <= 1) {
    if (blockDepth === 1) {
      const tr = state.tr.replaceWith(blockFrom, blockTo, markoraSchema.nodes.paragraph.create())
      tr.setSelection(TextSelection.create(tr.doc, 1))
      dispatch(tr.scrollIntoView())
      return true
    }
    // Single child inside blockquote / alert_block -> delete enclosing wrapper or reset to empty paragraph
    const parentFrom = $from.before(blockDepth - 1)
    const parentTo = $from.after(blockDepth - 1)
    const tr =
      blockDepth - 1 === 1 && state.doc.childCount <= 1
        ? state.tr.replaceWith(parentFrom, parentTo, markoraSchema.nodes.paragraph.create())
        : state.tr.delete(parentFrom, parentTo)
    const pos = Math.max(1, Math.min(parentFrom, tr.doc.content.size - 1))
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos)))
    dispatch(tr.scrollIntoView())
    return true
  }
  const tr = state.tr.delete(blockFrom, blockTo)
  const pos = Math.max(1, Math.min(blockFrom, tr.doc.content.size - 1))
  tr.setSelection(TextSelection.near(tr.doc.resolve(pos)))
  dispatch(tr.scrollIntoView())
  return true
}

export function indentList(): CommandFn {
  return (state, dispatch) =>
    sinkListItem(markoraSchema.nodes.list_item)(state, dispatch) ||
    sinkListItem(markoraSchema.nodes.task_item)(state, dispatch)
}

export function outdentList(): CommandFn {
  return (state, dispatch) =>
    liftListItem(markoraSchema.nodes.list_item)(state, dispatch) ||
    liftListItem(markoraSchema.nodes.task_item)(state, dispatch)
}

export interface JumpToDocPosOptions {
  container?: HTMLElement | null
  smooth?: boolean
  highlight?: boolean
  topOffset?: number
}

const jumpHighlightTimers = new WeakMap<HTMLElement, number>()

/**
 * Pure helper computing the clamped scrollTop needed to position a target block
 * `topOffset` pixels below the top of the scrollable editor viewport.
 */
export function computeOutlineScrollTop(
  currentScrollTop: number,
  containerTop: number,
  targetTop: number,
  topOffset = 28
): number {
  return Math.max(0, currentScrollTop + (targetTop - containerTop) - topOffset)
}

function resolveJumpTargetElement(view: EditorView, blockPos: number, caretPos: number): HTMLElement | null {
  try {
    const directDom = view.nodeDOM(blockPos)
    if (directDom instanceof HTMLElement) return directDom
  } catch {
    // fall through to domAtPos lookup
  }
  try {
    const domInfo = view.domAtPos(caretPos)
    const startEl = domInfo.node instanceof HTMLElement ? domInfo.node : domInfo.node.parentElement
    const blockEl = startEl?.closest('h1, h2, h3, h4, h5, h6, p, li, pre, table, blockquote') as HTMLElement | null
    if (blockEl && view.dom.contains(blockEl)) return blockEl
  } catch {
    // ignore DOM lookup errors
  }
  return null
}

function triggerJumpHighlight(el: HTMLElement): void {
  const prevTimer = jumpHighlightTimers.get(el)
  if (prevTimer !== undefined) {
    window.clearTimeout(prevTimer)
  }
  el.classList.remove('md-jump-highlight')
  // Force reflow so rapid repeated clicks on the same heading replay the soft flash cleanly
  void el.offsetWidth
  el.classList.add('md-jump-highlight')
  const timer = window.setTimeout(() => {
    el.classList.remove('md-jump-highlight')
    jumpHighlightTimers.delete(el)
  }, 1200)
  jumpHighlightTimers.set(el, timer)
}

export function jumpToDocPos(view: EditorView, pos: number, opts?: JumpToDocPosOptions): void {
  const docSize = view.state.doc.content.size
  if (docSize <= 0) return
  const clampedPos = Math.max(0, Math.min(pos, docSize))
  const nodeAtPos = view.state.doc.nodeAt(clampedPos)
  const caretPos =
    nodeAtPos && nodeAtPos.isTextblock
      ? Math.max(1, Math.min(clampedPos + 1, docSize))
      : Math.max(1, Math.min(clampedPos + (nodeAtPos ? 1 : 0), Math.max(1, docSize - 1)))

  const scrollContainer = opts?.container ?? (view.dom.closest('content') as HTMLElement | null)
  const targetSel = TextSelection.near(view.state.doc.resolve(Math.min(caretPos, docSize)))
  // Focus WITHOUT native browser scroll jump so our smooth top-aligned scroll isn't overridden
  try {
    ;(view.dom as HTMLElement).focus({ preventScroll: true })
  } catch {
    view.focus()
  }
  view.dispatch(view.state.tr.setSelection(targetSel))

  const headPos = view.state.selection.head
  const targetEl = resolveJumpTargetElement(view, clampedPos, headPos)
  if (scrollContainer) {
    const cRect = scrollContainer.getBoundingClientRect()
    let targetTop: number | null = null
    if (targetEl) {
      targetTop = targetEl.getBoundingClientRect().top
    } else {
      try {
        targetTop = view.coordsAtPos(headPos).top
      } catch {
        targetTop = null
      }
    }
    if (targetTop !== null && Number.isFinite(targetTop)) {
      const nextTop = computeOutlineScrollTop(
        scrollContainer.scrollTop,
        cRect.top,
        targetTop,
        opts?.topOffset ?? 28
      )
      if (typeof scrollContainer.scrollTo === 'function') {
        scrollContainer.scrollTo({ top: nextTop, behavior: opts?.smooth ? 'smooth' : 'auto' })
      } else {
        scrollContainer.scrollTop = nextTop
      }
    }
  } else {
    view.dispatch(view.state.tr.scrollIntoView())
  }

  if (opts?.highlight && targetEl) {
    triggerJumpHighlight(targetEl)
  }
}

export const tableCommands = {
  addRowBefore,
  addRowAfter,
  addColumnBefore,
  addColumnAfter,
  deleteRow,
  deleteColumn,
  deleteTable,
  moveTableRow,
  moveTableCol,
  reorderTableRow,
  reorderTableCol,
  resizeTable,
  setTableColumnAlign,
  setTableColumnAlignToggle,
  lineBreak: handleTableCellLineBreakCommand
}

export const inlineMarkCommands = {
  strong: smartToggleInlineMark(markoraSchema.marks.strong),
  em: smartToggleInlineMark(markoraSchema.marks.em),
  underline: smartToggleInlineMark(markoraSchema.marks.underline),
  code: smartToggleInlineMark(markoraSchema.marks.code),
  strike: smartToggleInlineMark(markoraSchema.marks.strike),
  highlight: smartToggleInlineMark(markoraSchema.marks.highlight),
  sup: smartToggleInlineMark(markoraSchema.marks.superscript),
  sub: smartToggleInlineMark(markoraSchema.marks.subscript)
}
