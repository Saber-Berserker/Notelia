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
  setCellAttr,
  isInTable,
  TableMap
} from 'prosemirror-tables'
import type { EditorState, Transaction } from 'prosemirror-state'
import { TextSelection } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { markoraSchema, type AlertKind, type DiagramKind } from './schema'

export type CommandFn = (state: EditorState, dispatch?: (tr: Transaction) => void, view?: EditorView) => boolean

export function setHeading(level: number): CommandFn {
  return setBlockType(markoraSchema.nodes.heading, { level: Math.max(1, Math.min(6, level)) })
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
      const tr = state.tr.replaceSelectionWith(table).scrollIntoView()
      dispatch(tr)
    }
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

    const rows = []
    for (let i = 0; i < table.childCount; i++) rows.push(table.child(i))
    const tmp = rows[rowIdx]
    rows[rowIdx] = rows[targetIdx]
    rows[targetIdx] = tmp

    const newTable = markoraSchema.nodes.table.create(table.attrs, rows)
    const tableStart = $pos.before(tableDepth)
    dispatch(state.tr.replaceWith(tableStart, tableStart + table.nodeSize, newTable))
    return true
  }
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
    const colIdx = $pos.index(rowDepth)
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
    dispatch(state.tr.replaceWith(tableStart, tableStart + table.nodeSize, newTable))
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
  return (state, dispatch) => {
    const item = markoraSchema.nodes.task_item.create({ checked: false }, [markoraSchema.nodes.paragraph.create()])
    const list = markoraSchema.nodes.task_list.create(null, [item])
    if (dispatch) {
      dispatch(state.tr.replaceSelectionWith(list).scrollIntoView())
    }
    return true
  }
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

export function toggleLink(href: string): CommandFn {
  return (state, dispatch) => {
    if (!href) {
      return toggleMark(markoraSchema.marks.link)(state, dispatch)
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

export function clearAllInlineFormat(): CommandFn {
  return (state, dispatch) => {
    const { from, to } = state.selection
    if (!dispatch) return true
    let tr = state.tr
    for (const mark of Object.values(markoraSchema.marks)) {
      tr = tr.removeMark(from, to, mark)
    }
    tr = tr.setStoredMarks([])
    dispatch(tr)
    return true
  }
}

export function toggleBlockquote(): CommandFn {
  return (state, dispatch) => {
    if (wrapIn(markoraSchema.nodes.blockquote)(state, dispatch)) return true
    return lift(state, dispatch)
  }
}

export function toggleBulletList(): CommandFn {
  return wrapInList(markoraSchema.nodes.bullet_list)
}

export function toggleOrderedList(): CommandFn {
  return wrapInList(markoraSchema.nodes.ordered_list)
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

export function jumpToDocPos(view: EditorView, pos: number): void {
  const safePos = Math.max(1, Math.min(pos + 1, view.state.doc.content.size - 1))
  const tr = view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(safePos))).scrollIntoView()
  view.dispatch(tr)
  view.focus()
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
  setTableColumnAlign
}

export const inlineMarkCommands = {
  strong: toggleMark(markoraSchema.marks.strong),
  em: toggleMark(markoraSchema.marks.em),
  underline: toggleMark(markoraSchema.marks.underline),
  code: toggleMark(markoraSchema.marks.code),
  strike: toggleMark(markoraSchema.marks.strike),
  highlight: toggleMark(markoraSchema.marks.highlight),
  sup: toggleMark(markoraSchema.marks.superscript),
  sub: toggleMark(markoraSchema.marks.subscript)
}
