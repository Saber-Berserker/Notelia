import { DOMSerializer, Fragment, Slice, type Node as PMNode } from 'prosemirror-model'
import { AllSelection, TextSelection, type EditorState, type Transaction } from 'prosemirror-state'
import type { AppSettings } from '@shared/types'
import { markoraSchema } from './schema'
import { serializeDocToMarkdown, type MarkdownSerializeOptions } from './markdown/serializer'

function inlineToPlainText(parent: PMNode): string {
  let out = ''
  parent.forEach((child) => {
    if (child.isText) {
      out += child.text || ''
      return
    }
    switch (child.type.name) {
      case 'hard_break':
        out += '\n'
        break
      case 'inline_math':
        out += `$${String(child.attrs.content || '')}$`
        break
      case 'footnote_ref':
        out += `[^${String(child.attrs.label || '1')}]`
        break
      case 'image':
        out += String(child.attrs.alt || child.attrs.src || '')
        break
      default:
        out += child.textContent
        break
    }
  })
  return out
}

const BULLET_PLAIN_MARKERS = ['• ', '◦ ', '▪ ']

function formatListItemPlainText(item: PMNode, marker: string, indent: string, listDepth: number): string {
  const contIndent = `${indent}${' '.repeat(marker.length)}`
  const parts: Array<{ text: string; isNestedList: boolean }> = []

  item.forEach((child, _off, idx) => {
    const isNestedList =
      child.type.name === 'bullet_list' || child.type.name === 'ordered_list' || child.type.name === 'task_list'
    if (idx === 0) {
      const raw = blockToPlainText(child, '', listDepth)
      const lines = raw.split('\n')
      const formatted = lines.map((line, li) => (li === 0 ? `${indent}${marker}${line}` : `${contIndent}${line}`)).join('\n')
      parts.push({ text: formatted, isNestedList: false })
    } else if (isNestedList) {
      parts.push({ text: blockToPlainText(child, `${indent}  `, listDepth + 1), isNestedList: true })
    } else {
      const raw = blockToPlainText(child, '', listDepth)
      const formatted = raw
        .split('\n')
        .map((line) => (line ? `${contIndent}${line}` : ''))
        .join('\n')
      parts.push({ text: formatted, isNestedList: false })
    }
  })

  if (parts.length === 0) return `${indent}${marker}`.trimEnd()
  let out = parts[0].text
  for (let i = 1; i < parts.length; i++) {
    out += (parts[i].isNestedList ? '\n' : '\n\n') + parts[i].text
  }
  return out
}

function isLoosePlainList(listNode: PMNode): boolean {
  let loose = false
  listNode.forEach((item) => {
    for (let i = 1; i < item.childCount; i++) {
      const t = item.child(i).type.name
      if (t !== 'bullet_list' && t !== 'ordered_list' && t !== 'task_list') {
        loose = true
      }
    }
  })
  return loose
}

function blockToPlainText(node: PMNode, indent = '', listDepth = 0): string {
  switch (node.type.name) {
    case 'paragraph':
    case 'heading':
    case 'footnote_def':
      return inlineToPlainText(node)
    case 'code_block':
      return node.textContent
    case 'math_block':
    case 'diagram_block':
    case 'yaml_front_matter':
    case 'html_block':
      return String(node.attrs.content || '')
    case 'toc_block':
      return '[toc]'
    case 'horizontal_rule':
      return '---'
    case 'bullet_list': {
      const marker = BULLET_PLAIN_MARKERS[Math.min(listDepth, BULLET_PLAIN_MARKERS.length - 1)]
      const items: string[] = []
      node.forEach((item) => items.push(formatListItemPlainText(item, marker, indent, listDepth)))
      return items.join(isLoosePlainList(node) ? '\n\n' : '\n')
    }
    case 'ordered_list': {
      const start = Number(node.attrs.order || 1)
      const items: string[] = []
      node.forEach((item, _off, idx) =>
        items.push(formatListItemPlainText(item, `${start + idx}. `, indent, listDepth))
      )
      return items.join(isLoosePlainList(node) ? '\n\n' : '\n')
    }
    case 'task_list': {
      const items: string[] = []
      node.forEach((item) => {
        const marker = item.attrs.checked ? '☑ ' : '☐ '
        items.push(formatListItemPlainText(item, marker, indent, listDepth))
      })
      return items.join(isLoosePlainList(node) ? '\n\n' : '\n')
    }
    case 'list_item':
      return formatListItemPlainText(node, BULLET_PLAIN_MARKERS[Math.min(listDepth, BULLET_PLAIN_MARKERS.length - 1)], indent, listDepth)
    case 'task_item':
      return formatListItemPlainText(node, node.attrs.checked ? '☑ ' : '☐ ', indent, listDepth)
    case 'blockquote':
    case 'alert_block': {
      const children: string[] = []
      node.forEach((child) => children.push(blockToPlainText(child, indent, listDepth)))
      return children.join('\n')
    }
    case 'table': {
      const rows: string[] = []
      node.forEach((row) => {
        const cells: string[] = []
        row.forEach((cell) => {
          const parts: string[] = []
          cell.forEach((p) => parts.push(blockToPlainText(p)))
          cells.push(parts.join(' '))
        })
        rows.push(cells.join('\t'))
      })
      return rows.join('\n')
    }
    default:
      return node.textContent
  }
}

/**
 * Converts a ProseMirror Slice into clean, human-readable plain text directly from the
 * document model — guaranteeing fenced code blocks emit 100% pure code content with
 * ZERO CodeMirror line numbers, Copy button labels, or language input noise.
 */
export function sliceToPlainText(slice: Slice): string {
  const parts: string[] = []
  let hasTableRow = false
  let hasTableCell = false
  slice.content.forEach((child) => {
    if (child.type === markoraSchema.nodes.table_row) {
      hasTableRow = true
      const cells: string[] = []
      child.forEach((cell) => cells.push(cell.textContent.replace(/\r?\n/g, ' ')))
      parts.push(cells.join('\t'))
    } else if (
      child.type === markoraSchema.nodes.table_cell ||
      child.type === markoraSchema.nodes.table_header
    ) {
      hasTableCell = true
      parts.push(child.textContent.replace(/\r?\n/g, ' '))
    } else if (child.isText || child.isInline) {
      parts.push(child.isText ? child.text || '' : inlineToPlainText(markoraSchema.nodes.paragraph.create(null, child)))
    } else {
      parts.push(blockToPlainText(child))
    }
  })
  if (hasTableRow) return parts.join('\n')
  if (hasTableCell) return parts.join('\t')
  // Single inline run (e.g., partial selection inside one paragraph)
  if (slice.content.childCount > 0 && slice.content.firstChild?.isInline) {
    return parts.join('')
  }
  return parts.join('\n\n')
}

function getEffectiveDoc(state: EditorState, stripTrailingEphemeral: boolean): PMNode {
  const doc = state.doc
  if (
    stripTrailingEphemeral &&
    doc.childCount > 1 &&
    doc.lastChild?.type === markoraSchema.nodes.paragraph &&
    doc.lastChild.content.size === 0
  ) {
    return doc.cut(0, doc.content.size - doc.lastChild.nodeSize)
  }
  return doc
}

function coerceFragmentToDoc(fragment: Fragment): PMNode {
  const blocks: PMNode[] = []
  let pendingInline: PMNode[] = []
  let pendingCells: PMNode[] = []
  let pendingRows: PMNode[] = []

  const flushInline = (): void => {
    if (pendingInline.length > 0) {
      blocks.push(markoraSchema.nodes.paragraph.create(null, pendingInline))
      pendingInline = []
    }
  }

  const flushCells = (): void => {
    if (pendingCells.length > 0) {
      const text = pendingCells.map((c) => c.textContent.replace(/\r?\n/g, ' ')).join('\t')
      blocks.push(markoraSchema.nodes.paragraph.create(null, text ? [markoraSchema.text(text)] : []))
      pendingCells = []
    }
  }

  const flushRows = (): void => {
    if (pendingRows.length > 0) {
      blocks.push(markoraSchema.nodes.table.create(null, pendingRows))
      pendingRows = []
    }
  }

  fragment.forEach((child) => {
    if (child.type === markoraSchema.nodes.table_row) {
      flushInline()
      flushCells()
      pendingRows.push(child)
    } else if (
      child.type === markoraSchema.nodes.table_cell ||
      child.type === markoraSchema.nodes.table_header
    ) {
      flushInline()
      flushRows()
      pendingCells.push(child)
    } else if (child.isInline) {
      flushCells()
      flushRows()
      pendingInline.push(child)
    } else if (child.type === markoraSchema.nodes.list_item) {
      flushInline()
      flushCells()
      flushRows()
      blocks.push(markoraSchema.nodes.bullet_list.create(null, [child]))
    } else if (child.type === markoraSchema.nodes.task_item) {
      flushInline()
      flushCells()
      flushRows()
      blocks.push(markoraSchema.nodes.task_list.create(null, [child]))
    } else {
      flushInline()
      flushCells()
      flushRows()
      blocks.push(child)
    }
  })
  flushInline()
  flushCells()
  flushRows()

  if (blocks.length === 0) {
    blocks.push(markoraSchema.nodes.paragraph.create())
  }
  // Ensure yaml_front_matter only appears at index 0 per schema `yaml_front_matter? block+`
  const sanitized = blocks.map((b, idx) =>
    idx > 0 && b.type === markoraSchema.nodes.yaml_front_matter
      ? markoraSchema.nodes.code_block.create({ language: 'yaml' }, b.attrs.content ? [markoraSchema.text(String(b.attrs.content))] : [])
      : b
  )
  if (sanitized.length === 1 && sanitized[0].type === markoraSchema.nodes.yaml_front_matter) {
    sanitized.push(markoraSchema.nodes.paragraph.create())
  }
  return markoraSchema.nodes.doc.create(null, sanitized)
}

/**
 * Serializes the active ProseMirror selection cleanly into Markdown source.
 */
export function serializeSelectionToMarkdown(
  state: EditorState,
  opts: MarkdownSerializeOptions = {},
  stripTrailingEphemeral = false
): string {
  const { selection } = state
  const fullDocSelected =
    selection instanceof AllSelection || (selection.from === 0 && selection.to === state.doc.content.size)

  if (selection.empty || fullDocSelected) {
    return serializeDocToMarkdown(getEffectiveDoc(state, stripTrailingEphemeral), opts)
  }

  // Partial selection inside a single code block -> return raw selected code without extra fences
  if (
    selection.$from.sameParent(selection.$to) &&
    selection.$from.parent.type === markoraSchema.nodes.code_block
  ) {
    return state.doc.textBetween(selection.from, selection.to)
  }

  const slice = selection.content()
  const tempDoc = coerceFragmentToDoc(slice.content)
  return serializeDocToMarkdown(tempDoc, opts)
}

/**
 * Serializes a ProseMirror Slice into clean semantic HTML via schema DOMSerializer
 * (producing `<pre class="md-fences"><code>...</code></pre>` without any CodeMirror chrome).
 */
export function sliceToCleanHtml(slice: Slice): string {
  if (typeof document === 'undefined') return ''
  const serializer = DOMSerializer.fromSchema(markoraSchema)
  const container = document.createElement('div')
  container.appendChild(serializer.serializeFragment(slice.content))
  return container.innerHTML
}

export interface ClipboardPayload {
  text: string
  html: string
  markdown: string
  plainText: string
}

export function buildClipboardPayload(
  state: EditorState,
  settings: Pick<AppSettings, 'copyMarkdownByDefault'>,
  serializeOpts: MarkdownSerializeOptions = {},
  stripTrailingEphemeral = false
): ClipboardPayload {
  const { selection } = state
  const fullDocSelected =
    selection instanceof AllSelection || (selection.from === 0 && selection.to === state.doc.content.size)

  const effectiveDoc = getEffectiveDoc(state, stripTrailingEphemeral)
  const effectiveSlice = fullDocSelected ? new Slice(effectiveDoc.content, 0, 0) : selection.content()

  const markdown = serializeSelectionToMarkdown(state, serializeOpts, stripTrailingEphemeral)
  const plainText = sliceToPlainText(effectiveSlice)
  const html = sliceToCleanHtml(effectiveSlice)

  return {
    text: settings.copyMarkdownByDefault ? markdown : plainText,
    html,
    markdown,
    plainText
  }
}

interface CurrentBlockTarget {
  node: PMNode
  deleteFrom: number
  deleteTo: number
  replaceWithEmptyParagraph: boolean
  clearInlineOnly: boolean
  orderedListOrder?: number
}

function resolveCurrentBlockTarget(state: EditorState): CurrentBlockTarget | null {
  const { $from } = state.selection
  if (!$from.parent.isTextblock) return null
  if ($from.parent.content.size === 0) return null

  // Inside a table cell/header -> copy/cut only the cell's textblock content without breaking table structure
  if ($from.depth >= 2) {
    const parentType = $from.node($from.depth - 1).type
    if (parentType === markoraSchema.nodes.table_cell || parentType === markoraSchema.nodes.table_header) {
      return {
        node: $from.parent,
        deleteFrom: $from.start($from.depth),
        deleteTo: $from.end($from.depth),
        replaceWithEmptyParagraph: false,
        clearInlineOnly: true
      }
    }
  }

  // Inside a single-paragraph list_item / task_item -> copy/cut the whole item cleanly
  if ($from.depth >= 3) {
    const itemDepth = $from.depth - 1
    const listDepth = itemDepth - 1
    const itemNode = $from.node(itemDepth)
    const listNode = $from.node(listDepth)
    if (
      (itemNode.type === markoraSchema.nodes.list_item || itemNode.type === markoraSchema.nodes.task_item) &&
      itemNode.childCount === 1
    ) {
      const onlyItemInList = listNode.childCount === 1
      const container = $from.node(listDepth - 1)
      const replaceWithEmptyParagraph = onlyItemInList && container.childCount === 1
      return {
        node: itemNode,
        deleteFrom: onlyItemInList ? $from.before(listDepth) : $from.before(itemDepth),
        deleteTo: onlyItemInList ? $from.after(listDepth) : $from.after(itemDepth),
        replaceWithEmptyParagraph,
        clearInlineOnly: false,
        orderedListOrder:
          listNode.type === markoraSchema.nodes.ordered_list
            ? Number(listNode.attrs.order || 1) + $from.index(listDepth)
            : undefined
      }
    }
  }

  const blockDepth = $from.depth
  const container = $from.node(blockDepth - 1)
  return {
    node: $from.parent,
    deleteFrom: $from.before(blockDepth),
    deleteTo: $from.after(blockDepth),
    replaceWithEmptyParagraph: container.childCount === 1,
    clearInlineOnly: false
  }
}

/**
 * H4 (`lineWiseCopyCut === true` opt-in): builds a clipboard payload for the current
 * block/line when the selection is empty. Returns null on an empty paragraph so clipboard
 * contents are not wiped with an empty string.
 */
export function buildCurrentBlockClipboardPayload(
  state: EditorState,
  settings: Pick<AppSettings, 'copyMarkdownByDefault'>,
  serializeOpts: MarkdownSerializeOptions = {}
): ClipboardPayload | null {
  const target = resolveCurrentBlockTarget(state)
  if (!target) return null

  const plainRoot =
    target.node.type === markoraSchema.nodes.list_item && typeof target.orderedListOrder === 'number'
      ? markoraSchema.nodes.ordered_list.create({ order: target.orderedListOrder }, [target.node])
      : target.node
  const slice = new Slice(Fragment.from(plainRoot), 0, 0)
  const plainText = sliceToPlainText(slice)
  const html = sliceToCleanHtml(new Slice(Fragment.from(target.node), 0, 0))
  let tempDoc: PMNode
  if (target.node.type === markoraSchema.nodes.list_item && typeof target.orderedListOrder === 'number') {
    tempDoc = markoraSchema.nodes.doc.create(null, [plainRoot])
  } else {
    tempDoc = coerceFragmentToDoc(Fragment.from(target.node))
  }
  const markdown = serializeDocToMarkdown(tempDoc, serializeOpts)

  return {
    text: settings.copyMarkdownByDefault ? markdown : plainText,
    html,
    markdown,
    plainText
  }
}

/**
 * H4 (`lineWiseCopyCut === true` opt-in): deletes/clears the current block/line after
 * cutting with an empty selection while preserving a valid ProseMirror document structure.
 */
export function deleteCurrentBlockForCut(
  state: EditorState,
  dispatch?: (tr: Transaction) => void
): boolean {
  const target = resolveCurrentBlockTarget(state)
  if (!target) return false
  if (!dispatch) return true

  const tr = state.tr
  if (target.clearInlineOnly) {
    tr.delete(target.deleteFrom, target.deleteTo)
    tr.setSelection(TextSelection.create(tr.doc, target.deleteFrom))
  } else if (target.replaceWithEmptyParagraph) {
    tr.replaceWith(target.deleteFrom, target.deleteTo, markoraSchema.nodes.paragraph.create())
    tr.setSelection(TextSelection.create(tr.doc, Math.min(target.deleteFrom + 1, tr.doc.content.size)))
  } else {
    tr.delete(target.deleteFrom, target.deleteTo)
    const nextPos = Math.max(1, Math.min(target.deleteFrom, tr.doc.content.size))
    tr.setSelection(TextSelection.near(tr.doc.resolve(nextPos)))
  }
  dispatch(tr.scrollIntoView())
  return true
}
