import type { Node as PMNode } from 'prosemirror-model'
import {
  serializeDocWithBlockMap,
  serializeInlineWithTargetOffset,
  type MarkdownSerializeOptions
} from './serializer'
import type { ParsedBlockLineSpan } from './parser'

export interface SourceCursorPos {
  /** 1-based line number in Source Code Mode */
  line: number
  /** 0-based column offset within that line */
  col: number
}

function collectTextblocksInNode(
  node: PMNode,
  nodePos: number
): Array<{ node: PMNode; startPos: number; endPos: number }> {
  const list: Array<{ node: PMNode; startPos: number; endPos: number }> = []
  if (node.isTextblock) {
    list.push({ node, startPos: nodePos + 1, endPos: nodePos + 1 + node.content.size })
    return list
  }
  node.descendants((child, relPos) => {
    if (child.isTextblock) {
      const startPos = nodePos + 1 + relPos + 1
      list.push({ node: child, startPos, endPos: startPos + child.content.size })
      return false
    }
    return true
  })
  return list
}

function firstFocusablePosInDoc(doc: PMNode): number {
  let found: number | null = null
  doc.descendants((node, pos) => {
    if (found !== null) return false
    if (node.isTextblock) {
      found = pos + 1
      return false
    }
    return true
  })
  return found ?? Math.min(1, doc.content.size)
}

function endFocusablePosInBlock(doc: PMNode, blockPos: number, blockSize: number): number {
  const block = doc.nodeAt(blockPos)
  if (!block) return Math.max(1, Math.min(doc.content.size, blockPos))
  const textblocks = collectTextblocksInNode(block, blockPos)
  if (textblocks.length > 0) {
    return textblocks[textblocks.length - 1].endPos
  }
  // Atom block (e.g. horizontal_rule, toc_block, math_block, diagram_block, yaml_front_matter)
  return Math.max(0, Math.min(doc.content.size, blockPos))
}

function startFocusablePosInBlock(doc: PMNode, blockPos: number): number {
  const block = doc.nodeAt(blockPos)
  if (!block) return Math.max(1, Math.min(doc.content.size, blockPos))
  const textblocks = collectTextblocksInNode(block, blockPos)
  if (textblocks.length > 0) {
    return textblocks[0].startPos
  }
  return Math.max(0, Math.min(doc.content.size, blockPos))
}

/**
 * Maps a raw Markdown inline character column to the corresponding rendered ProseMirror offset
 * inside a textblock (skipping Markdown syntax markers like **, *, `, ~~, ==, [text](url), <u>).
 */
export function mapMarkdownInlineColToPlainOffset(rawInline: string, rawCol: number, maxPlainSize: number): number {
  const target = Math.max(0, Math.min(rawCol, rawInline.length))
  let i = 0
  let plain = 0

  while (i < target) {
    const ch = rawInline[i]

    // Escaped char: \x -> x
    if (ch === '\\' && i + 1 < rawInline.length) {
      if (i + 1 < target) plain += 1
      i += 2
      continue
    }

    // Image ![alt](src) -> 1 atom position
    if (ch === '!' && rawInline[i + 1] === '[') {
      const m = rawInline.slice(i).match(/^!\[[^\]]*\]\([^)]*\)/)
      if (m) {
        if (target >= i + m[0].length) plain += 1
        i += m[0].length
        continue
      }
    }

    // Inline link [text](url) -> count text characters, skip [ and ](url)
    if (ch === '[') {
      const m = rawInline.slice(i).match(/^\[([^\]]+)\]\([^)]*\)/)
      if (m) {
        const label = m[1]
        const labelStart = i + 1
        const labelEnd = labelStart + label.length
        if (target <= labelStart) break
        if (target <= labelEnd) {
          plain += mapMarkdownInlineColToPlainOffset(label, target - labelStart, maxPlainSize)
          break
        }
        plain += mapMarkdownInlineColToPlainOffset(label, label.length, maxPlainSize)
        i += m[0].length
        continue
      }
    }

    // Inline math $expr$ -> 1 atom position
    if (ch === '$' && rawInline[i + 1] !== '$') {
      const end = rawInline.indexOf('$', i + 1)
      if (end > i + 1) {
        if (target > end) plain += 1
        i = end + 1
        continue
      }
    }

    // Inline HTML tags like <u>, </u>, <br/>
    if (ch === '<') {
      const tagMatch = rawInline.slice(i).match(/^<\/?(?:u|br|img\b[^>]*)\s*\/?>/i)
      if (tagMatch) {
        if (/^<(?:br|img)/i.test(tagMatch[0]) && target >= i + tagMatch[0].length) {
          plain += 1
        }
        i += tagMatch[0].length
        continue
      }
    }

    // Double delimiters: **, __, ~~, ==
    if (
      (ch === '*' && rawInline[i + 1] === '*') ||
      (ch === '_' && rawInline[i + 1] === '_') ||
      (ch === '~' && rawInline[i + 1] === '~') ||
      (ch === '=' && rawInline[i + 1] === '=')
    ) {
      i += 2
      continue
    }

    // Single delimiters: *, `, ^, ~
    if (ch === '*' || ch === '`' || ch === '^' || ch === '~') {
      i += 1
      continue
    }

    plain += 1
    i += 1
  }

  return Math.max(0, Math.min(maxPlainSize, plain))
}

/**
 * Computes the exact 1-based line and 0-based column in the serialized Markdown source
 * corresponding to a ProseMirror document position `pmPos`.
 */
export function mapProseMirrorPosToSourceCursor(
  doc: PMNode,
  pmPos: number,
  opts: MarkdownSerializeOptions = {}
): SourceCursorPos {
  const { blocks } = serializeDocWithBlockMap(doc, opts)
  if (blocks.length === 0) return { line: 1, col: 0 }

  const clampedPos = Math.max(0, Math.min(pmPos, doc.content.size))

  // Locate owning top-level block
  let block = blocks[0]
  for (const b of blocks) {
    if (clampedPos >= b.nodePos && clampedPos <= b.nodePos + b.nodeSize) {
      block = b
      break
    }
    if (clampedPos > b.nodePos) block = b
  }

  const node = doc.nodeAt(block.nodePos)
  if (!node) return { line: block.startLine, col: 0 }

  const innerStart = block.nodePos + 1

  // 1. Paragraph
  if (node.type.name === 'paragraph') {
    const relOff = Math.max(0, Math.min(node.content.size, clampedPos - innerStart))
    const { markdown, cursorIndex } = serializeInlineWithTargetOffset(node, relOff)
    const before = markdown.slice(0, cursorIndex)
    const parts = before.split('\n')
    return {
      line: block.startLine + parts.length - 1,
      col: parts[parts.length - 1].length
    }
  }

  // 2. Heading
  if (node.type.name === 'heading') {
    const relOff = Math.max(0, Math.min(node.content.size, clampedPos - innerStart))
    const { markdown, cursorIndex } = serializeInlineWithTargetOffset(node, relOff)
    const before = markdown.slice(0, cursorIndex)
    const parts = before.split('\n')
    const level = Number(node.attrs.level || 1)
    const isSetext = opts.headingStyle === 'setext' && (level === 1 || level === 2)
    const prefixLen = !isSetext && parts.length === 1 ? level + 1 : 0
    return {
      line: block.startLine + parts.length - 1,
      col: prefixLen + parts[parts.length - 1].length
    }
  }

  // 3. Code block (opening fence is startLine; content starts on startLine + 1)
  if (node.type.name === 'code_block') {
    const relOff = Math.max(0, Math.min(node.content.size, clampedPos - innerStart))
    const before = node.textContent.slice(0, relOff)
    const parts = before.split('\n')
    return {
      line: Math.min(block.endLine, block.startLine + 1 + parts.length - 1),
      col: parts[parts.length - 1].length
    }
  }

  // 4. Footnote definition
  if (node.type.name === 'footnote_def') {
    const relOff = Math.max(0, Math.min(node.content.size, clampedPos - innerStart))
    const { markdown, cursorIndex } = serializeInlineWithTargetOffset(node, relOff)
    const prefix = `[^${String(node.attrs.label || '1')}]: `
    return {
      line: block.startLine,
      col: prefix.length + Math.min(cursorIndex, markdown.length)
    }
  }

  // 5. Table (row 0 = startLine, separator = startLine + 1, body row r = startLine + 1 + r)
  if (node.type.name === 'table') {
    let targetRow = 0
    let targetCol = 0
    let cellRelOff = 0
    let targetCellPara: PMNode | null = null

    let rowOff = innerStart
    node.forEach((row, _rOff, rIdx) => {
      const rowEnd = rowOff + row.nodeSize
      if (clampedPos >= rowOff && clampedPos <= rowEnd) {
        targetRow = rIdx
        let cellOff = rowOff + 1
        row.forEach((cell, _cOff, cIdx) => {
          const cellEnd = cellOff + cell.nodeSize
          if (clampedPos >= cellOff && clampedPos <= cellEnd) {
            targetCol = cIdx
            const firstPara = cell.firstChild
            if (firstPara) {
              targetCellPara = firstPara
              cellRelOff = Math.max(0, Math.min(firstPara.content.size, clampedPos - (cellOff + 2)))
            }
          }
          cellOff = cellEnd
        })
      }
      rowOff = rowEnd
    })

    const lineIdx = targetRow === 0 ? 0 : targetRow + 1
    const rawRowLine = block.lines[lineIdx] || ''
    // Find the start of targetCol cell after the (targetCol + 1)-th unescaped pipe
    let pipeCount = 0
    let cellStartCol = 0
    for (let i = 0; i < rawRowLine.length; i++) {
      if (rawRowLine[i] === '|' && rawRowLine[i - 1] !== '\\') {
        pipeCount += 1
        if (pipeCount === targetCol + 1) {
          cellStartCol = i + 1
          if (rawRowLine[cellStartCol] === ' ') cellStartCol += 1
          break
        }
      }
    }
    const inlineCol = targetCellPara ? serializeInlineWithTargetOffset(targetCellPara, cellRelOff).cursorIndex : 0
    return {
      line: block.startLine + lineIdx,
      col: Math.min(rawRowLine.length, cellStartCol + inlineCol)
    }
  }

  // 6. Lists, Blockquotes, Alerts -> match exact inner textblock line
  if (
    node.type.name === 'bullet_list' ||
    node.type.name === 'ordered_list' ||
    node.type.name === 'task_list' ||
    node.type.name === 'blockquote' ||
    node.type.name === 'alert_block'
  ) {
    const textblocks = collectTextblocksInNode(node, block.nodePos)
    let tbIdx = 0
    for (let i = 0; i < textblocks.length; i++) {
      if (clampedPos >= textblocks[i].startPos - 1 && clampedPos <= textblocks[i].endPos + 1) {
        tbIdx = i
        break
      }
      if (clampedPos > textblocks[i].endPos) tbIdx = i
    }
    const targetTb = textblocks[tbIdx]
    const relOff = targetTb ? Math.max(0, Math.min(targetTb.node.content.size, clampedPos - targetTb.startPos)) : 0
    const { markdown: tbMd, cursorIndex } = targetTb
      ? serializeInlineWithTargetOffset(targetTb.node, relOff)
      : { markdown: '', cursorIndex: 0 }

    // Locate the corresponding line in block.lines
    const firstNonEmptyLineIdx = node.type.name === 'alert_block' ? 1 : 0
    let matchedLineIdx = Math.min(block.lines.length - 1, firstNonEmptyLineIdx + tbIdx)
    const tbFirstLine = tbMd.split('\n')[0] || ''
    if (tbFirstLine) {
      let seen = 0
      for (let li = firstNonEmptyLineIdx; li < block.lines.length; li++) {
        if (block.lines[li].includes(tbFirstLine)) {
          if (seen === 0 || li >= firstNonEmptyLineIdx + tbIdx) {
            matchedLineIdx = li
            if (li >= firstNonEmptyLineIdx + tbIdx) break
          }
          seen += 1
        }
      }
    }

    const lineStr = block.lines[matchedLineIdx] || ''
    const prefixMatch = lineStr.match(/^(\s*(?:>\s*|(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)*)/)
    const prefixLen = prefixMatch ? prefixMatch[1].length : 0
    const beforeParts = tbMd.slice(0, cursorIndex).split('\n')
    const lineOffset = beforeParts.length - 1
    const finalLineIdx = Math.min(block.lines.length - 1, matchedLineIdx + lineOffset)
    const col = lineOffset === 0 ? prefixLen + beforeParts[0].length : beforeParts[lineOffset].length
    return {
      line: block.startLine + finalLineIdx,
      col: Math.min((block.lines[finalLineIdx] || '').length, col)
    }
  }

  // 7. Fenced/wrapped atom blocks (yaml_front_matter, math_block, diagram_block)
  if (
    node.type.name === 'yaml_front_matter' ||
    node.type.name === 'math_block' ||
    node.type.name === 'diagram_block'
  ) {
    return { line: Math.min(block.endLine, block.startLine + 1), col: 0 }
  }

  return { line: block.startLine, col: 0 }
}

/**
 * Maps a Source Code Mode cursor `{ line, col }` (1-based line, 0-based col) back to the exact
 * ProseMirror position inside the newly parsed `doc` using remark's exact block line spans.
 *
 * Empty-line rule (strictly enforced):
 * - If cursor is on an empty line outside fenced code/math/yaml blocks, walk STRICTLY UPWARD
 *   to the nearest preceding rendered block and land at the end of that block.
 * - If no rendered block exists above (cursor is at the top of the file), clamp strictly to the
 *   first rendered position at the top of the document (NEVER wrap around to the bottom).
 */
export function mapSourceCursorToProseMirrorPos(
  doc: PMNode,
  spans: ParsedBlockLineSpan[],
  rawMarkdown: string,
  cursor: SourceCursorPos
): number {
  if (spans.length === 0) return firstFocusablePosInDoc(doc)

  const rawLines = rawMarkdown.replace(/\r\n/g, '\n').split('\n')
  const totalLines = Math.max(1, rawLines.length)
  const targetLine = Math.max(1, Math.min(cursor.line, totalLines))
  const targetCol = Math.max(0, cursor.col)
  const currentLineText = rawLines[targetLine - 1] ?? ''
  const isBlankLine = currentLineText.trim().length === 0

  // Check if targetLine lies strictly inside any parsed block span
  const containing = spans.find((s) => targetLine >= s.startLine && targetLine <= s.endLine) || null

  // Blank line handling:
  // Inside a code_block / math_block / diagram_block / yaml_front_matter / html_block, blank lines are real content lines.
  const isFencedContentLine =
    containing !== null &&
    (containing.nodeType === 'code_block' ||
      containing.nodeType === 'math_block' ||
      containing.nodeType === 'diagram_block' ||
      containing.nodeType === 'yaml_front_matter' ||
      containing.nodeType === 'html_block') &&
    targetLine > containing.startLine &&
    targetLine < containing.endLine

  if (isBlankLine && !isFencedContentLine) {
    // Walk STRICTLY UPWARD to the nearest non-empty rendered block above targetLine
    let aboveBlock: ParsedBlockLineSpan | null = null
    for (let i = spans.length - 1; i >= 0; i--) {
      if (spans[i].startLine < targetLine) {
        aboveBlock = spans[i]
        break
      }
    }
    if (!aboveBlock) {
      // Hit top of file with nothing rendered above -> clamp strictly to first position (NEVER wrap to bottom!)
      return firstFocusablePosInDoc(doc)
    }
    return endFocusablePosInBlock(doc, aboveBlock.nodePos, aboveBlock.nodeSize)
  }

  if (!containing) {
    // Line is outside any span (e.g. blank separator or trailing whitespace) -> walk strictly upward
    let aboveBlock: ParsedBlockLineSpan | null = null
    for (let i = spans.length - 1; i >= 0; i--) {
      if (spans[i].endLine < targetLine) {
        aboveBlock = spans[i]
        break
      }
    }
    if (!aboveBlock) {
      return firstFocusablePosInDoc(doc)
    }
    return endFocusablePosInBlock(doc, aboveBlock.nodePos, aboveBlock.nodeSize)
  }

  const node = doc.nodeAt(containing.nodePos)
  if (!node) return firstFocusablePosInDoc(doc)

  const innerStart = containing.nodePos + 1

  // 1. Paragraph
  if (node.type.name === 'paragraph') {
    const relLine = targetLine - containing.startLine
    let plainBefore = 0
    for (let li = containing.startLine; li < targetLine; li++) {
      const prevRaw = (rawLines[li - 1] || '').replace(/ {2,}$/, '')
      plainBefore += mapMarkdownInlineColToPlainOffset(prevRaw, prevRaw.length, node.content.size) + 1
    }
    const lineOff = mapMarkdownInlineColToPlainOffset(currentLineText, targetCol, node.content.size)
    const finalOff = Math.max(0, Math.min(node.content.size, (relLine > 0 ? plainBefore : 0) + lineOff))
    return innerStart + finalOff
  }

  // 2. Heading
  if (node.type.name === 'heading') {
    // If on Setext underline (`===` / `---`), land at end of heading text
    if (targetLine > containing.startLine && /^\s*(?:=+|-+)\s*$/.test(currentLineText)) {
      return innerStart + node.content.size
    }
    const prefixMatch = currentLineText.match(/^(\s*#{1,6}\s+)/)
    const prefixLen = prefixMatch ? prefixMatch[1].length : 0
    const stripped = currentLineText.slice(prefixLen)
    const adjCol = Math.max(0, targetCol - prefixLen)
    const plainOff = mapMarkdownInlineColToPlainOffset(stripped, adjCol, node.content.size)
    return innerStart + plainOff
  }

  // 3. Code block (line 0 = opening fence ```lang, last line = closing fence ```)
  if (node.type.name === 'code_block') {
    const relLine = targetLine - containing.startLine
    if (relLine <= 0) return innerStart
    const codeLines = node.textContent.split('\n')
    const codeLineIdx = Math.min(codeLines.length - 1, relLine - 1)
    if (targetLine >= containing.endLine && /^\s*(?:`{3,}|~{3,})\s*$/.test(currentLineText)) {
      return innerStart + node.content.size
    }
    let off = 0
    for (let i = 0; i < codeLineIdx; i++) {
      off += codeLines[i].length + 1
    }
    off += Math.min(targetCol, (codeLines[codeLineIdx] || '').length)
    return innerStart + Math.max(0, Math.min(node.content.size, off))
  }

  // 4. Footnote definition
  if (node.type.name === 'footnote_def') {
    const prefixMatch = currentLineText.match(/^(\s*\[\^[^\]]+\]:\s*)/)
    const prefixLen = prefixMatch ? prefixMatch[1].length : 0
    const stripped = currentLineText.slice(prefixLen)
    const plainOff = mapMarkdownInlineColToPlainOffset(stripped, Math.max(0, targetCol - prefixLen), node.content.size)
    return innerStart + plainOff
  }

  // 5. Table
  if (node.type.name === 'table') {
    const relLine = targetLine - containing.startLine
    // Separator row (relLine === 1) snaps upward to header row (row 0)
    const rowIdx = relLine <= 1 ? 0 : Math.min(node.childCount - 1, relLine - 1)

    // Determine column index by counting unescaped pipes before targetCol
    let colIdx = 0
    let lastPipeIdx = -1
    const trimmedStart = currentLineText.search(/\S/)
    const hasLeadingPipe = trimmedStart >= 0 && currentLineText[trimmedStart] === '|'
    let pipesSeen = 0
    for (let i = 0; i < Math.min(targetCol, currentLineText.length); i++) {
      if (currentLineText[i] === '|' && currentLineText[i - 1] !== '\\') {
        pipesSeen += 1
        lastPipeIdx = i
      }
    }
    colIdx = hasLeadingPipe ? Math.max(0, pipesSeen - 1) : pipesSeen

    let rowPos = innerStart
    for (let r = 0; r < node.childCount; r++) {
      const rowNode = node.child(r)
      if (r === rowIdx) {
        const clampedColIdx = Math.max(0, Math.min(rowNode.childCount - 1, colIdx))
        let cellPos = rowPos + 1
        for (let c = 0; c < rowNode.childCount; c++) {
          const cellNode = rowNode.child(c)
          if (c === clampedColIdx) {
            const cellPara = cellNode.firstChild
            if (!cellPara) return cellPos + 1
            const rawAfterPipe = lastPipeIdx >= 0 ? currentLineText.slice(lastPipeIdx + 1) : currentLineText
            const nextPipe = rawAfterPipe.indexOf('|')
            const rawCell = (nextPipe >= 0 ? rawAfterPipe.slice(0, nextPipe) : rawAfterPipe).trimStart()
            const leadSpaces = (nextPipe >= 0 ? rawAfterPipe.slice(0, nextPipe) : rawAfterPipe).length - rawCell.length
            const relCellCol = Math.max(0, targetCol - (lastPipeIdx + 1) - leadSpaces)
            const plainOff = mapMarkdownInlineColToPlainOffset(rawCell, relCellCol, cellPara.content.size)
            return cellPos + 2 + plainOff
          }
          cellPos += cellNode.nodeSize
        }
      }
      rowPos += rowNode.nodeSize
    }
    return startFocusablePosInBlock(doc, containing.nodePos)
  }

  // 6. Lists / Blockquotes / Alerts
  if (
    node.type.name === 'bullet_list' ||
    node.type.name === 'ordered_list' ||
    node.type.name === 'task_list' ||
    node.type.name === 'blockquote' ||
    node.type.name === 'alert_block'
  ) {
    const textblocks = collectTextblocksInNode(node, containing.nodePos)
    if (textblocks.length === 0) return startFocusablePosInBlock(doc, containing.nodePos)

    // Count non-empty content lines from containing.startLine up to targetLine
    const firstContentLine = node.type.name === 'alert_block' ? containing.startLine + 1 : containing.startLine
    if (targetLine < firstContentLine) {
      return textblocks[0].startPos
    }

    let tbIdx = 0
    for (let li = firstContentLine; li < targetLine; li++) {
      const lineStr = rawLines[li - 1] || ''
      const stripped = lineStr.replace(/^\s*(?:>\s*)+/, '').trim()
      if (stripped.length > 0) tbIdx += 1
    }
    const targetTb = textblocks[Math.max(0, Math.min(textblocks.length - 1, tbIdx))]
    const prefixMatch = currentLineText.match(/^(\s*(?:>\s*|(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)*)/)
    const prefixLen = prefixMatch ? prefixMatch[1].length : 0
    const stripped = currentLineText.slice(prefixLen)
    const plainOff = mapMarkdownInlineColToPlainOffset(
      stripped,
      Math.max(0, targetCol - prefixLen),
      targetTb.node.content.size
    )
    return targetTb.startPos + plainOff
  }

  // 7. Atom / raw blocks -> land cleanly at block pos
  return startFocusablePosInBlock(doc, containing.nodePos)
}

/**
 * Normalizes a captured cursor vertical offset (pixels from scroll viewport top) when switching
 * between WYSIWYG and Source Mode:
 * - If the cursor was comfortably inside the visible viewport, preserves that EXACT screen Y height
 *   for smooth visual continuity.
 * - If the cursor was scrolled off-screen or jammed against the very top/bottom edge, pulls it
 *   cleanly into the visual center (~42% of viewport height).
 */
export function normalizeCursorViewportOffsetY(
  rawOffsetY: number | null,
  viewportHeight: number,
  topMargin = 40,
  bottomMargin = 56
): number {
  const safeHeight = Math.max(120, viewportHeight)
  const fallback = Math.round(safeHeight * 0.42)
  if (rawOffsetY === null || !Number.isFinite(rawOffsetY)) {
    return fallback
  }
  if (rawOffsetY < topMargin || rawOffsetY > safeHeight - bottomMargin) {
    return fallback
  }
  return Math.round(rawOffsetY)
}
