import type { Mark, Node as PMNode } from 'prosemirror-model'
import type { HeadingStyle, OrderedListMarker, UnorderedListMarker } from '@shared/types'

export interface MarkdownSerializeOptions {
  headingStyle?: HeadingStyle
  ulStyle?: UnorderedListMarker
  olStyle?: OrderedListMarker
  indentSize?: number
}

const MARK_ORDER = ['link', 'strong', 'em', 'strike', 'underline', 'highlight', 'superscript', 'subscript', 'code']

function openMarkToken(mark: Mark): string {
  switch (mark.type.name) {
    case 'strong': return '**'
    case 'em': return '*'
    case 'strike': return '~~'
    case 'underline': return '<u>'
    case 'highlight': return '=='
    case 'superscript': return '^'
    case 'subscript': return '~'
    case 'link': return '['
    default: return ''
  }
}

function closeMarkToken(mark: Mark): string {
  switch (mark.type.name) {
    case 'strong': return '**'
    case 'em': return '*'
    case 'strike': return '~~'
    case 'underline': return '</u>'
    case 'highlight': return '=='
    case 'superscript': return '^'
    case 'subscript': return '~'
    case 'link': {
      const href = String(mark.attrs.href || '')
      const title = mark.attrs.title ? ` "${String(mark.attrs.title).replace(/"/g, '\\"')}"` : ''
      return `](${href}${title})`
    }
    default: return ''
  }
}

function sortMarksOuterToInner(marks: readonly Mark[]): Mark[] {
  return [...marks]
    .filter((m) => m.type.name !== 'code')
    .sort((a, b) => MARK_ORDER.indexOf(a.type.name) - MARK_ORDER.indexOf(b.type.name))
}

export function serializeInlineWithTargetOffset(
  parent: PMNode,
  targetPmOffset?: number
): { markdown: string; cursorIndex: number } {
  let out = ''
  let activeStack: Mark[] = []
  let pmOff = 0
  let cursorIndex = -1

  const closeTo = (targetDepth: number): void => {
    while (activeStack.length > targetDepth) {
      const popped = activeStack.pop()!
      out += closeMarkToken(popped)
    }
  }

  parent.forEach((child) => {
    if (targetPmOffset !== undefined && cursorIndex < 0 && pmOff >= targetPmOffset) {
      cursorIndex = out.length
    }

    if (child.type.name === 'text') {
      const desired = sortMarksOuterToInner(child.marks)
      let common = 0
      while (common < activeStack.length && common < desired.length && activeStack[common].eq(desired[common])) {
        common += 1
      }
      closeTo(common)
      for (let i = common; i < desired.length; i++) {
        out += openMarkToken(desired[i])
        activeStack.push(desired[i])
      }
      const rawText = child.text || ''
      const hasCode = child.marks.some((m) => m.type.name === 'code')
      const contentStart = out.length
      if (hasCode) {
        const ticks = rawText.includes('`') ? '``' : '`'
        const pad = ticks === '``' && (rawText.startsWith('`') || rawText.endsWith('`')) ? ' ' : ''
        out += `${ticks}${pad}${rawText}${pad}${ticks}`
        if (targetPmOffset !== undefined && cursorIndex < 0 && targetPmOffset >= pmOff && targetPmOffset <= pmOff + rawText.length) {
          cursorIndex = contentStart + ticks.length + pad.length + (targetPmOffset - pmOff)
        }
      } else {
        out += rawText
        if (targetPmOffset !== undefined && cursorIndex < 0 && targetPmOffset >= pmOff && targetPmOffset <= pmOff + rawText.length) {
          cursorIndex = contentStart + (targetPmOffset - pmOff)
        }
      }
      pmOff += child.nodeSize
      return
    }

    // Close open marks before non-text atomic inline nodes
    closeTo(0)

    if (targetPmOffset !== undefined && cursorIndex < 0 && targetPmOffset === pmOff) {
      cursorIndex = out.length
    }

    switch (child.type.name) {
      case 'hard_break':
        out += '  \n'
        break
      case 'inline_math':
        out += `$${String(child.attrs.content || '')}$`
        break
      case 'footnote_ref':
        out += `[^${String(child.attrs.label || '1')}]`
        break
      case 'image': {
        const src = String(child.attrs.src || '')
        const alt = String(child.attrs.alt || '')
        const title = String(child.attrs.title || '')
        const zoom = child.attrs.zoom
        const align = child.attrs.align ? String(child.attrs.align) : ''
        const escAttr = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
        if (child.attrs.syntax === 'html' || zoom || align) {
          const attrs = [`src="${escAttr(src)}"`]
          if (alt) attrs.push(`alt="${escAttr(alt)}"`)
          if (title) attrs.push(`title="${escAttr(title)}"`)
          if (zoom) attrs.push(`style="zoom: ${zoom}%;"`)
          const imgTag = `<img ${attrs.join(' ')} />`
          out += align && parent.childCount === 1 ? `<p align="${align}">${imgTag}</p>` : imgTag
        } else {
          const safeSrc = /[\s()]/.test(src) && !(src.startsWith('<') && src.endsWith('>')) ? `<${src}>` : src
          const titlePart = title ? ` "${title.replace(/"/g, '\\"')}"` : ''
          out += `![${alt}](${safeSrc}${titlePart})`
        }
        break
      }
      default:
        out += child.textContent
        break
    }
    pmOff += child.nodeSize
    if (targetPmOffset !== undefined && cursorIndex < 0 && targetPmOffset <= pmOff) {
      cursorIndex = out.length
    }
  })

  closeTo(0)
  if (cursorIndex < 0) cursorIndex = out.length
  return { markdown: out, cursorIndex }
}

function serializeInline(parent: PMNode): string {
  return serializeInlineWithTargetOffset(parent).markdown
}

function serializeTable(tableNode: PMNode): string {
  const rows: string[][] = []
  const aligns: Array<'left' | 'center' | 'right' | null> = []

  tableNode.forEach((row, _off, rowIdx) => {
    const cells: string[] = []
    row.forEach((cell, _cOff, colIdx) => {
      if (rowIdx === 0) {
        aligns[colIdx] = (cell.attrs.align as 'left' | 'center' | 'right' | null) || null
      }
      const parts: string[] = []
      cell.forEach((p) => parts.push(serializeInline(p).replace(/\|/g, '\\|').replace(/  \n|\n/g, '<br/>')))
      cells.push(parts.join('<br/>').trim())
    })
    rows.push(cells)
  })

  if (rows.length === 0) return ''
  const colCount = Math.max(...rows.map((r) => r.length))
  const widths = Array.from({ length: colCount }, (_, c) =>
    Math.max(3, ...rows.map((r) => (r[c] || '').length))
  )

  const padRow = (cells: string[]): string =>
    `| ${Array.from({ length: colCount }, (_, c) => (cells[c] || '').padEnd(widths[c], ' ')).join(' | ')} |`

  const sepRow = `| ${Array.from({ length: colCount }, (_, c) => {
    const a = aligns[c]
    const w = widths[c]
    if (a === 'center') return `:${'-'.repeat(Math.max(1, w - 2))}:`
    if (a === 'right') return `${'-'.repeat(Math.max(2, w - 1))}:`
    if (a === 'left') return `:${'-'.repeat(Math.max(2, w - 1))}`
    return '-'.repeat(w)
  }).join(' | ')} |`

  const lines = [padRow(rows[0]), sepRow, ...rows.slice(1).map(padRow)]
  return lines.join('\n')
}

function serializeBlock(node: PMNode, opts: MarkdownSerializeOptions, listIndent = ''): string {
  const ulMarker = opts.ulStyle || '-'
  const olMarker = opts.olStyle || '.'
  const indentUnit = ' '.repeat(opts.indentSize || 2)

  switch (node.type.name) {
    case 'yaml_front_matter':
      return `---\n${String(node.attrs.content || '').replace(/\n$/, '')}\n---`

    case 'paragraph':
      return serializeInline(node)

    case 'heading': {
      const level = Number(node.attrs.level || 1)
      const content = serializeInline(node)
      if (opts.headingStyle === 'setext' && (level === 1 || level === 2)) {
        const underline = (level === 1 ? '=' : '-').repeat(Math.max(3, content.length))
        return `${content}\n${underline}`
      }
      return `${'#'.repeat(level)} ${content}`
    }

    case 'blockquote': {
      const inner = serializeBlocks(node, opts)
      return inner
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n')
    }

    case 'alert_block': {
      const kind = String(node.attrs.alertType || 'note').toUpperCase()
      const inner = serializeBlocks(node, opts)
      const bodyLines = inner.split('\n').map((line) => (line ? `> ${line}` : '>'))
      return [`> [!${kind}]`, ...bodyLines].join('\n')
    }

    case 'bullet_list': {
      const lines: string[] = []
      node.forEach((item) => {
        lines.push(serializeListItem(item, `${ulMarker} `, opts, listIndent, indentUnit))
      })
      return lines.join('\n')
    }

    case 'ordered_list': {
      const start = Number(node.attrs.order || 1)
      const lines: string[] = []
      node.forEach((item, _off, idx) => {
        lines.push(serializeListItem(item, `${start + idx}${olMarker} `, opts, listIndent, indentUnit))
      })
      return lines.join('\n')
    }

    case 'task_list': {
      const lines: string[] = []
      node.forEach((item) => {
        const mark = item.attrs.checked ? `${ulMarker} [x] ` : `${ulMarker} [ ] `
        lines.push(serializeListItem(item, mark, opts, listIndent, indentUnit))
      })
      return lines.join('\n')
    }

    case 'code_block': {
      const lang = String(node.attrs.language || '')
      const code = node.textContent
      const fence = code.includes('```') ? '~~~~' : '```'
      return `${fence}${lang}\n${code}\n${fence}`
    }

    case 'math_block': {
      const tex = String(node.attrs.content || '').replace(/^\n|\n$/g, '')
      return `$$\n${tex}\n$$`
    }

    case 'diagram_block': {
      const kind = String(node.attrs.kind || 'mermaid')
      const code = String(node.attrs.content || '').replace(/\n$/, '')
      return `\`\`\`${kind}\n${code}\n\`\`\``
    }

    case 'html_block':
      return String(node.attrs.content || '')

    case 'toc_block':
      return '[toc]'

    case 'footnote_def':
      return `[^${String(node.attrs.label || '1')}]: ${serializeInline(node)}`

    case 'horizontal_rule':
      return '---'

    case 'table':
      return serializeTable(node)

    default:
      return node.textContent
  }
}

function serializeListItem(
  item: PMNode,
  prefix: string,
  opts: MarkdownSerializeOptions,
  listIndent: string,
  indentUnit: string
): string {
  const chunks: Array<{ text: string; isNestedList: boolean }> = []
  item.forEach((child, _off, idx) => {
    if (idx === 0) {
      const firstText = serializeBlock(child, opts, listIndent + indentUnit)
      const indentedFirst = firstText
        .split('\n')
        .map((line, lIdx) => (lIdx === 0 ? `${listIndent}${prefix}${line}` : `${listIndent}${' '.repeat(prefix.length)}${line}`))
        .join('\n')
      chunks.push({ text: indentedFirst, isNestedList: false })
    } else if (
      child.type.name === 'bullet_list' ||
      child.type.name === 'ordered_list' ||
      child.type.name === 'task_list'
    ) {
      chunks.push({ text: serializeBlock(child, opts, listIndent + indentUnit), isNestedList: true })
    } else {
      const nested = serializeBlock(child, opts, listIndent + indentUnit)
      const indented = nested
        .split('\n')
        .map((l) => (l ? `${listIndent}${' '.repeat(prefix.length)}${l}` : ''))
        .join('\n')
      chunks.push({ text: indented, isNestedList: false })
    }
  })

  if (chunks.length === 0) return `${listIndent}${prefix}`
  let out = chunks[0].text
  for (let i = 1; i < chunks.length; i++) {
    // Keep nested sublists tight with single newline; separate continuation paragraphs/blocks with a blank line
    // so CommonMark round-trips multi-paragraph list items losslessly!
    out += (chunks[i].isNestedList ? '\n' : '\n\n') + chunks[i].text
  }
  return out
}

function serializeBlocks(container: PMNode, opts: MarkdownSerializeOptions): string {
  const blocks: string[] = []
  container.forEach((child) => {
    blocks.push(serializeBlock(child, opts))
  })
  return blocks.join('\n\n')
}

export interface SerializedBlockMap {
  blockIndex: number
  nodePos: number
  nodeSize: number
  nodeType: string
  startLine: number
  endLine: number
  markdown: string
  lines: string[]
}

export function serializeDocWithBlockMap(
  doc: PMNode,
  opts: MarkdownSerializeOptions = {}
): { markdown: string; blocks: SerializedBlockMap[] } {
  const blocks: SerializedBlockMap[] = []
  let nodePos = 0
  let curLine = 1

  doc.forEach((child, _offset, idx) => {
    const md = serializeBlock(child, opts)
    const lines = md.split('\n')
    const startLine = curLine
    const endLine = curLine + lines.length - 1
    blocks.push({
      blockIndex: idx,
      nodePos,
      nodeSize: child.nodeSize,
      nodeType: child.type.name,
      startLine,
      endLine,
      markdown: md,
      lines
    })
    nodePos += child.nodeSize
    // Blocks are separated by '\n\n' (one blank line between blocks)
    curLine = endLine + 2
  })

  return {
    markdown: blocks.map((b) => b.markdown).join('\n\n'),
    blocks
  }
}

export function serializeDocToMarkdown(doc: PMNode, opts: MarkdownSerializeOptions = {}): string {
  return serializeBlocks(doc, opts)
}
