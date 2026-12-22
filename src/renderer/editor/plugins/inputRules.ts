import {
  inputRules,
  InputRule,
  textblockTypeInputRule,
  wrappingInputRule
} from 'prosemirror-inputrules'
import type { MarkType, Node as PMNode } from 'prosemirror-model'
import { TextSelection, type Command, type EditorState, type Plugin, type Transaction } from 'prosemirror-state'
import { isInTable } from 'prosemirror-tables'
import type { AppSettings } from '@shared/types'
import { markoraSchema, type AlertKind, type DiagramKind } from '../schema'
import { parseMarkdownToDoc } from '../markdown/parser'
import { EMOJI_MAP } from '../emojiMap'
import { INLINE_MARK_EXIT_META } from './cursorRevealPlugin'

function markInputRule(regexp: RegExp, markType: MarkType, enabled: () => boolean): InputRule {
  return new InputRule(regexp, (state, match, start, end) => {
    if (!enabled()) return null
    const content = match[1]
    if (!content) return null
    const $start = state.doc.resolve(start)
    if ($start.parent.type.spec.code) return null
    const outerMarks = $start.marks()
    const appliedMarks = markType.create().addToSet(outerMarks)
    const tr = state.tr
    tr.replaceWith(start, end, markoraSchema.text(content, appliedMarks))
    tr.setStoredMarks(outerMarks)
    tr.setMeta(INLINE_MARK_EXIT_META, true)
    return tr
  })
}

/**
 * Safely replaces ONLY the current standalone paragraph node ($from.before() .. $from.after()),
 * guaranteeing that surrounding paragraphs or trailing text on other lines are NEVER swallowed.
 */
function replaceWholeParagraphWith(
  state: EditorState,
  start: number,
  end: number,
  replacement: PMNode | PMNode[]
): Transaction | null {
  const $start = state.doc.resolve(start)
  if ($start.parent.type !== markoraSchema.nodes.paragraph) return null
  // Ensure the matched rule covers the entire paragraph content up to the cursor (nothing else after it)
  if (start !== $start.start() || end !== $start.end()) return null
  const paraFrom = $start.before()
  const paraTo = $start.after()
  const nodes = Array.isArray(replacement) ? replacement : [replacement]
  const tr = state.tr.replaceWith(paraFrom, paraTo, nodes)
  return tr
}

/**
 * Strictly Typora-style single-line pipe table header parser:
 * - Must start AND end with `|` (trailing `|` must not be escaped as `\|`).
 * - Masks escaped `\\`, `\|`, inline code `` `...` ``, and optional inline math `$...$` before splitting.
 * - Requires at least 2 columns; empty cells (e.g. `| | |`) are allowed.
 * - Rejects pure GFM delimiter/separator rows (e.g. `| --- | :---: |`).
 */
export function parsePipeTableHeaderLine(rawLine: string, enableInlineMath = true): string[] | null {
  const m = rawLine.match(/^\s*\|([\s\S]*)\|\s*$/)
  if (!m) return null
  const inner = m[1]
  // Reject escaped trailing pipe `\|`
  let trailingBackslashes = 0
  for (let i = inner.length - 1; i >= 0 && inner[i] === '\\'; i--) {
    trailingBackslashes += 1
  }
  if (trailingBackslashes % 2 === 1) return null

  const codeSpans: string[] = []
  const mathSpans: string[] = []
  let masked = inner.replace(/(`+)([\s\S]*?)\1/g, (full) => {
    const idx = codeSpans.length
    codeSpans.push(full)
    return `\uE07A${idx}\uE07B`
  })
  if (enableInlineMath) {
    masked = masked.replace(/\\\$/g, '\uE07D').replace(/(\$+)([^\n$]*?)\1/g, (full) => {
      const idx = mathSpans.length
      mathSpans.push(full.replace(/\uE07D/g, '\\$'))
      return `\uE071${idx}\uE072`
    })
  }
  masked = masked.replace(/\\\\/g, '\uE07E').replace(/\\\|/g, '\uE07F')

  const rawCells = masked.split('|')
  if (rawCells.length < 2) return null

  const cells = rawCells.map((cell) =>
    cell
      .replace(/\uE07F/g, '|')
      .replace(/\uE07E/g, '\\\\')
      .replace(/\uE071(\d+)\uE072/g, (_f, idx) => mathSpans[Number(idx)] ?? '')
      .replace(/\uE07D/g, '\\$')
      .replace(/\uE07A(\d+)\uE07B/g, (_f, idx) => codeSpans[Number(idx)] ?? '')
      .trim()
  )

  const nonEmptyCells = cells.filter((c) => c.length > 0)
  if (nonEmptyCells.length > 0 && nonEmptyCells.every((c) => /^:?-{2,}:?$/.test(c))) {
    return null
  }
  return cells
}

/**
 * Splits a paragraph's inline content (preserving existing ProseMirror marks like bold/code/link
 * and inline atomic nodes like `inline_math`, while NOT splitting on `|` inside `code` marks or `\|`)
 * into table header cell node arrays. Returns `null` if the paragraph isn't a valid `|...|` line.
 */
function splitParagraphInlineCells(para: PMNode, enableInlineMath: boolean): PMNode[][] | null {
  const rawText = para.textBetween(0, para.content.size, '\uFFFC', '\uFFFC')
  const trimmed = rawText.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null

  // Reject escaped trailing pipe `\|`
  const innerRaw = trimmed.slice(1, -1)
  let trailingBs = 0
  for (let i = innerRaw.length - 1; i >= 0 && innerRaw[i] === '\\'; i--) trailingBs += 1
  if (trailingBs % 2 === 1) return null

  // Mask raw inline code / math spans ONLY inside plain unmarked text segments
  const rawCells: PMNode[][] = [[]]
  let inCodeSpan = false
  let inMathSpan = false

  para.forEach((child) => {
    if (!child.isText) {
      rawCells[rawCells.length - 1].push(child)
      return
    }
    const text = child.text || ''
    const hasCodeMark = child.marks.some((m) => m.type === markoraSchema.marks.code)
    if (hasCodeMark) {
      rawCells[rawCells.length - 1].push(child)
      return
    }

    let buf = ''
    const flushBuf = (): void => {
      if (buf) {
        rawCells[rawCells.length - 1].push(markoraSchema.text(buf, child.marks))
        buf = ''
      }
    }

    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (ch === '\\' && i + 1 < text.length && (text[i + 1] === '|' || text[i + 1] === '\\' || text[i + 1] === '$')) {
        buf += text[i + 1] === '|' ? '|' : text[i + 1] === '\\' ? '\\' : '$'
        i += 1
        continue
      }
      if (!inMathSpan && ch === '`') {
        inCodeSpan = !inCodeSpan
        buf += ch
        continue
      }
      if (enableInlineMath && !inCodeSpan && ch === '$') {
        inMathSpan = !inMathSpan
        buf += ch
        continue
      }
      if (!inCodeSpan && !inMathSpan && ch === '|') {
        flushBuf()
        rawCells.push([])
        continue
      }
      buf += ch
    }
    flushBuf()
  })

  // Trim whitespace-only nodes before opening `|` and after closing `|`
  const cellText = (nodes: PMNode[]): string => nodes.map((n) => (n.isText ? n.text || '' : '\uFFFC')).join('')
  if (rawCells.length >= 2 && cellText(rawCells[0]).trim() === '') rawCells.shift()
  if (rawCells.length >= 2 && cellText(rawCells[rawCells.length - 1]).trim() === '') rawCells.pop()

  if (rawCells.length < 2) return null

  // Reject pure GFM separator rows like `| --- | :---: |`
  const plainTexts = rawCells.map((nodes) => cellText(nodes).trim())
  const nonEmpty = plainTexts.filter((t) => t.length > 0)
  if (nonEmpty.length > 0 && nonEmpty.every((t) => /^:?-{2,}:?$/.test(t))) {
    return null
  }

  // Trim leading/trailing whitespace of each cell's edge text nodes
  return rawCells.map((nodes) => {
    const out = nodes.map((n) => n)
    while (out.length > 0 && out[0].isText) {
      const next = (out[0].text || '').replace(/^\s+/, '')
      if (!next) out.shift()
      else {
        out[0] = markoraSchema.text(next, out[0].marks)
        break
      }
    }
    while (out.length > 0 && out[out.length - 1].isText) {
      const last = out[out.length - 1]
      const next = (last.text || '').replace(/\s+$/, '')
      if (!next) out.pop()
      else {
        out[out.length - 1] = markoraSchema.text(next, last.marks)
        break
      }
    }
    return out
  })
}

/**
 * Typora-aligned Enter handler for standalone block Markdown triggers:
 * - ```lang or ~~~lang + Enter -> Code Block / Diagram Block / Math Block (strictly current line only, never swallows other lines)
 * - $$ + Enter -> Math Block
 * - [toc] + Enter -> Table of Contents Block
 * - --- / *** / ___ + Enter -> YAML Front Matter (at doc start) or Horizontal Rule + new paragraph
 */
export function createMarkdownBlockEnterCommand(getSettings: () => AppSettings): Command {
  return (state, dispatch) => {
    const { selection } = state
    if (!selection.empty) return false
    const { $from } = selection
    if ($from.parent.type !== markoraSchema.nodes.paragraph) return false
    // Only trigger when cursor is at the end of the paragraph so mid-line Enter splits normally
    if ($from.parentOffset !== $from.parent.content.size) return false

    const rawText = $from.parent.textContent
    const paraFrom = $from.before()
    const paraTo = $from.after()
    const s = getSettings()

    // 0a. GitHub Style Alert live Enter conversion:
    // Case 1: User already typed `> ` (creating a blockquote), then typed `[!NOTE]`..`[!CAUTION]` + Enter
    if (
      s.enableAlert &&
      $from.depth >= 2 &&
      $from.node($from.depth - 1).type === markoraSchema.nodes.blockquote &&
      $from.index($from.depth - 1) === 0
    ) {
      const bqAlertMatch = rawText.match(/^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i)
      if (bqAlertMatch) {
        if (!dispatch) return true
        const alertType = bqAlertMatch[1].toLowerCase() as AlertKind
        const bqDepth = $from.depth - 1
        const bqNode = $from.node(bqDepth)
        const bqFrom = $from.before(bqDepth)
        const bqTo = $from.after(bqDepth)
        const restChildren: PMNode[] = []
        for (let i = 1; i < bqNode.childCount; i++) {
          restChildren.push(bqNode.child(i))
        }
        const bodyBlocks = restChildren.length > 0 ? restChildren : [markoraSchema.nodes.paragraph.create()]
        const alertNode = markoraSchema.nodes.alert_block.create({ alertType }, bodyBlocks)
        const tr = state.tr.replaceWith(bqFrom, bqTo, alertNode)
        tr.setSelection(TextSelection.create(tr.doc, bqFrom + 2))
        dispatch(tr.scrollIntoView())
        return true
      }
    }

    // Case 2: User typed `> [!NOTE]` (or pasted `>[!NOTE]`) on a plain paragraph + Enter
    if (s.enableAlert && $from.depth === 1) {
      const plainAlertMatch = rawText.match(/^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i)
      if (plainAlertMatch) {
        if (!dispatch) return true
        const alertType = plainAlertMatch[1].toLowerCase() as AlertKind
        const alertNode = markoraSchema.nodes.alert_block.create(
          { alertType },
          [markoraSchema.nodes.paragraph.create()]
        )
        const tr = state.tr.replaceWith(paraFrom, paraTo, alertNode)
        tr.setSelection(TextSelection.create(tr.doc, paraFrom + 2))
        dispatch(tr.scrollIntoView())
        return true
      }
    }

    // 0b. Exit GitHub Alert cleanly when pressing Enter on an empty trailing paragraph inside alert_block
    if ($from.depth >= 2 && $from.parent.content.size === 0) {
      for (let d = $from.depth - 1; d >= 1; d--) {
        const ancestor = $from.node(d)
        if (ancestor.type === markoraSchema.nodes.alert_block) {
          const isLastChild = $from.index(d) === ancestor.childCount - 1
          if (isLastChild) {
            if (!dispatch) return true
            const alertFrom = $from.before(d)
            const alertTo = $from.after(d)
            if (ancestor.childCount <= 1) {
              // Empty single-paragraph alert -> unwrap cleanly to a plain paragraph
              const plain = markoraSchema.nodes.paragraph.create()
              const tr = state.tr.replaceWith(alertFrom, alertTo, plain)
              tr.setSelection(TextSelection.create(tr.doc, alertFrom + 1))
              dispatch(tr.scrollIntoView())
              return true
            }
            // Remove trailing empty paragraph inside alert and insert a fresh normal paragraph right after alert
            const keptChildren: PMNode[] = []
            for (let i = 0; i < ancestor.childCount - 1; i++) {
              keptChildren.push(ancestor.child(i))
            }
            const nextAlert = markoraSchema.nodes.alert_block.create(ancestor.attrs, keptChildren)
            const afterPara = markoraSchema.nodes.paragraph.create()
            const tr = state.tr.replaceWith(alertFrom, alertTo, [nextAlert, afterPara])
            tr.setSelection(TextSelection.create(tr.doc, alertFrom + nextAlert.nodeSize + 1))
            dispatch(tr.scrollIntoView())
            return true
          }
          break
        }
      }
    }

    // 1. Code Fence / Diagram / Code-Block Math: ```lang or ~~~lang
    const fenceMatch = rawText.match(/^\s*(`{3,}|~{3,})\s*([a-zA-Z0-9_+#.-]*)\s*$/)
    if (fenceMatch) {
      const rawLang = (fenceMatch[2] || '').trim()
      const lower = rawLang.toLowerCase()
      if (!dispatch) return true

      if (s.enableCodeBlockMath && (lower === 'math' || lower === 'tex' || lower === 'latex')) {
        const node = markoraSchema.nodes.math_block.create({ content: '' })
        const tr = state.tr.replaceWith(paraFrom, paraTo, node).scrollIntoView()
        dispatch(tr)
        return true
      }

      if (s.enableDiagram && (lower === 'mermaid' || lower === 'flow' || lower === 'flowchart' || lower === 'sequence')) {
        const kind: DiagramKind = lower === 'flowchart' ? 'flow' : (lower as DiagramKind)
        const node = markoraSchema.nodes.diagram_block.create({ kind, content: '' })
        const tr = state.tr.replaceWith(paraFrom, paraTo, node).scrollIntoView()
        dispatch(tr)
        return true
      }

      const lang =
        !rawLang && (s.defaultCodeLangApplyMode === 'markdown' || s.defaultCodeLangApplyMode === 'both')
          ? s.defaultCodeLang
          : rawLang
      const codeNode = markoraSchema.nodes.code_block.create({ language: lang })
      const tr = state.tr.replaceWith(paraFrom, paraTo, codeNode)
      // Focus directly inside the newly created code_block (CodeBlockNodeView.setSelection focuses CodeMirror)
      tr.setSelection(TextSelection.create(tr.doc, paraFrom + 1))
      dispatch(tr.scrollIntoView())
      return true
    }

    // 2. Display Math Block: $$
    if (/^\s*\$\$\s*$/.test(rawText)) {
      if (!dispatch) return true
      const mathNode = markoraSchema.nodes.math_block.create({ content: '' })
      dispatch(state.tr.replaceWith(paraFrom, paraTo, mathNode).scrollIntoView())
      return true
    }

    // 3. TOC Block: [toc]
    if (/^\s*\[toc\]\s*$/i.test(rawText)) {
      if (!dispatch) return true
      const tocNode = markoraSchema.nodes.toc_block.create()
      const nextPara = markoraSchema.nodes.paragraph.create()
      const tr = state.tr.replaceWith(paraFrom, paraTo, [tocNode, nextPara])
      tr.setSelection(TextSelection.create(tr.doc, paraFrom + tocNode.nodeSize + 1))
      dispatch(tr.scrollIntoView())
      return true
    }

    // 4. YAML Front Matter (only on line 1 when `---` + Enter and no existing YAML front matter)
    if (
      paraFrom === 0 &&
      $from.depth === 1 &&
      rawText.trim() === '---' &&
      state.doc.firstChild?.type !== markoraSchema.nodes.yaml_front_matter
    ) {
      if (!dispatch) return true
      const yamlNode = markoraSchema.nodes.yaml_front_matter.create({ content: '' })
      const trailing = state.doc.childCount === 1 ? [yamlNode, markoraSchema.nodes.paragraph.create()] : [yamlNode]
      dispatch(state.tr.replaceWith(paraFrom, paraTo, trailing).scrollIntoView())
      return true
    }

    // 5. Horizontal Rule: --- / *** / ___
    if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(rawText)) {
      if (!dispatch) return true
      const hr = markoraSchema.nodes.horizontal_rule.create()
      const nextPara = markoraSchema.nodes.paragraph.create()
      const tr = state.tr.replaceWith(paraFrom, paraTo, [hr, nextPara])
      tr.setSelection(TextSelection.create(tr.doc, paraFrom + hr.nodeSize + 1))
      dispatch(tr.scrollIntoView())
      return true
    }

    // 6. Typora-style single-line pipe table auto-complete: `| Col1 | Col2 |` + Enter
    if (!isInTable(state)) {
      const inlineCells = splitParagraphInlineCells($from.parent, s.enableInlineMath)
      if (inlineCells && inlineCells.length >= 2) {
        if (!dispatch) return true
        const parseOpts = {
          enableInlineMath: s.enableInlineMath,
          legacyInlineMathParse: s.legacyInlineMathParse,
          enableSubscript: s.enableSubscript,
          enableSuperscript: s.enableSuperscript,
          enableHighlight: s.enableHighlight,
          enableEmoji: s.enableEmojiAutoComplete,
          remapUnicodePunctuation: s.remapUnicodePunctuation
        }
        const headerCells = inlineCells.map((nodes) => {
          // If cell contains only a single unmarked text node that looks like raw inline Markdown, parse it cleanly
          let finalNodes: PMNode[] = nodes
          if (
            nodes.length === 1 &&
            nodes[0].isText &&
            nodes[0].marks.length === 0 &&
            nodes[0].text &&
            /[*`~$=[\]]/.test(nodes[0].text)
          ) {
            const parsed = parseMarkdownToDoc(nodes[0].text, parseOpts)
            if (parsed.firstChild && parsed.firstChild.isTextblock && parsed.firstChild.content.size > 0) {
              const extracted: PMNode[] = []
              parsed.firstChild.forEach((c) => extracted.push(c))
              finalNodes = extracted
            }
          }
          return markoraSchema.nodes.table_header.create(null, [
            markoraSchema.nodes.paragraph.create(null, finalNodes.length > 0 ? finalNodes : undefined)
          ])
        })
        const headerRow = markoraSchema.nodes.table_row.create(null, headerCells)
        const bodyRow = markoraSchema.nodes.table_row.create(
          null,
          inlineCells.map(() =>
            markoraSchema.nodes.table_cell.create(null, [markoraSchema.nodes.paragraph.create()])
          )
        )
        const tableNode = markoraSchema.nodes.table.create(null, [headerRow, bodyRow])
        const tr = state.tr.replaceWith(paraFrom, paraTo, tableNode)
        const allHeadersEmpty = inlineCells.every((nodes) => nodes.length === 0)
        // Smart caret placement matching Typora: Row 0 Col 0 if all empty, else Row 1 Col 0
        const targetCaret = allHeadersEmpty ? paraFrom + 3 : paraFrom + 1 + headerRow.nodeSize + 3
        tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(targetCaret, tr.doc.content.size - 1))))
        dispatch(tr.scrollIntoView())
        return true
      }
    }

    return false
  }
}

/**
 * Unwraps an alert_block back into normal paragraphs when pressing Backspace at the very start
 * of its first paragraph (so cursor never gets trapped inside a GitHub Alert card).
 */
export function createAlertBlockBackspaceCommand(): Command {
  return (state, dispatch) => {
    const { selection } = state
    if (!selection.empty) return false
    const { $from } = selection
    if ($from.parentOffset !== 0 || $from.depth < 2) return false
    const parent = $from.node($from.depth - 1)
    if (parent.type !== markoraSchema.nodes.alert_block || $from.index($from.depth - 1) !== 0) {
      return false
    }
    if (!dispatch) return true
    const alertFrom = $from.before($from.depth - 1)
    const alertTo = $from.after($from.depth - 1)
    const unwrapped: PMNode[] = []
    parent.forEach((child) => unwrapped.push(child))
    const tr = state.tr.replaceWith(alertFrom, alertTo, unwrapped)
    tr.setSelection(TextSelection.create(tr.doc, alertFrom + 1))
    dispatch(tr.scrollIntoView())
    return true
  }
}

/**
 * Exits an alert_block to a paragraph directly below it on Ctrl+Enter (Mod+Enter).
 */
export function createAlertBlockExitAfterCommand(): Command {
  return (state, dispatch) => {
    const { $from } = state.selection
    for (let d = $from.depth - 1; d >= 1; d--) {
      if ($from.node(d).type === markoraSchema.nodes.alert_block) {
        if (!dispatch) return true
        const alertTo = $from.after(d)
        const nextPara = markoraSchema.nodes.paragraph.create()
        const tr = state.tr.insert(alertTo, nextPara)
        tr.setSelection(TextSelection.create(tr.doc, alertTo + 1))
        dispatch(tr.scrollIntoView())
        return true
      }
    }
    return false
  }
}

export function buildMarkoraInputRules(getSettings: () => AppSettings): Plugin {
  const rules: InputRule[] = []

  // Headings: # .. ###### + space
  rules.push(
    textblockTypeInputRule(/^(#{1,6})\s$/, markoraSchema.nodes.heading, (match) => ({
      level: match[1].length
    }))
  )

  // T6: Unicode punctuation remapping while typing (when `remapUnicodePunctuation` is enabled)
  // Full-width `＃ ` .. `＃＃＃＃＃＃ ` -> Heading 1..6
  rules.push(
    new InputRule(/^(＃{1,6})\s$/, (state, match, start, end) => {
      if (!getSettings().remapUnicodePunctuation) return null
      const $start = state.doc.resolve(start)
      if ($start.parent.type !== markoraSchema.nodes.paragraph || start !== $start.start()) return null
      const tr = state.tr.delete(start, end)
      tr.setBlockType(tr.mapping.map(start), tr.mapping.map(start), markoraSchema.nodes.heading, {
        level: match[1].length
      })
      return tr
    })
  )

  // Full-width `》 ` -> Blockquote
  rules.push(
    new InputRule(/^\s*》\s$/, (state, _match, start, end) => {
      if (!getSettings().remapUnicodePunctuation) return null
      const $start = state.doc.resolve(start)
      if ($start.parent.type !== markoraSchema.nodes.paragraph || start !== $start.start()) return null
      const bq = markoraSchema.nodes.blockquote.create(null, [markoraSchema.nodes.paragraph.create()])
      const tr = replaceWholeParagraphWith(state, start, end, bq)
      if (!tr) return null
      const paraFrom = $start.before()
      tr.setSelection(TextSelection.create(tr.doc, paraFrom + 2))
      return tr
    })
  )

  // Full-width `· ` / `• ` / `、 ` -> Bullet list
  rules.push(
    new InputRule(/^\s*[·•、]\s$/, (state, _match, start, end) => {
      if (!getSettings().remapUnicodePunctuation) return null
      const $start = state.doc.resolve(start)
      if ($start.parent.type !== markoraSchema.nodes.paragraph || start !== $start.start()) return null
      const list = markoraSchema.nodes.bullet_list.create(null, [
        markoraSchema.nodes.list_item.create(null, [markoraSchema.nodes.paragraph.create()])
      ])
      const tr = replaceWholeParagraphWith(state, start, end, list)
      if (!tr) return null
      const paraFrom = $start.before()
      tr.setSelection(TextSelection.create(tr.doc, paraFrom + 3))
      return tr
    })
  )

  // Blockquote: > + space
  rules.push(wrappingInputRule(/^\s*>\s$/, markoraSchema.nodes.blockquote))

  // GitHub Style Alerts:
  // 1) Inside a blockquote's first paragraph (after typing `> `): `[!NOTE] ` -> convert blockquote into alert_block
  rules.push(
    new InputRule(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s$/i, (state, match, start, end) => {
      if (!getSettings().enableAlert) return null
      const $start = state.doc.resolve(start)
      if (
        $start.parent.type !== markoraSchema.nodes.paragraph ||
        $start.depth < 2 ||
        $start.node($start.depth - 1).type !== markoraSchema.nodes.blockquote ||
        $start.index($start.depth - 1) !== 0 ||
        start !== $start.start() ||
        end !== $start.end()
      ) {
        return null
      }
      const alertType = match[1].toLowerCase() as AlertKind
      const bqDepth = $start.depth - 1
      const bqFrom = $start.before(bqDepth)
      const bqTo = $start.after(bqDepth)
      const alertNode = markoraSchema.nodes.alert_block.create(
        { alertType },
        [markoraSchema.nodes.paragraph.create()]
      )
      const tr = state.tr.replaceWith(bqFrom, bqTo, alertNode)
      tr.setSelection(TextSelection.create(tr.doc, bqFrom + 2))
      return tr
    })
  )

  // 2) On a plain paragraph: `> [!NOTE] ` -> alert_block
  rules.push(
    new InputRule(/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s$/i, (state, match, start, end) => {
      if (!getSettings().enableAlert) return null
      const alertType = match[1].toLowerCase() as AlertKind
      const alertNode = markoraSchema.nodes.alert_block.create(
        { alertType },
        [markoraSchema.nodes.paragraph.create()]
      )
      const tr = replaceWholeParagraphWith(state, start, end, alertNode)
      if (!tr) return null
      const paraFrom = state.doc.resolve(start).before()
      tr.setSelection(TextSelection.create(tr.doc, paraFrom + 2))
      return tr
    })
  )

  // Task list: - [ ]  or - [x]
  rules.push(
    new InputRule(/^[-*+]\s+\[([ xX])\]\s$/, (state, match, start, end) => {
      const checked = match[1].toLowerCase() === 'x'
      const taskItem = markoraSchema.nodes.task_item.create({ checked }, [markoraSchema.nodes.paragraph.create()])
      const taskList = markoraSchema.nodes.task_list.create(null, [taskItem])
      const tr = replaceWholeParagraphWith(state, start, end, taskList)
      if (!tr) return null
      const paraFrom = state.doc.resolve(start).before()
      tr.setSelection(TextSelection.create(tr.doc, paraFrom + 3))
      return tr
    })
  )

  // Bullet list: -, *, +
  rules.push(wrappingInputRule(/^\s*([-+*])\s$/, markoraSchema.nodes.bullet_list))

  // Ordered list: 1.
  rules.push(
    wrappingInputRule(
      /^(\d+)\.\s$/,
      markoraSchema.nodes.ordered_list,
      (match) => ({ order: Number(match[1]) || 1 }),
      (match, node) => node.childCount + Number(node.attrs.order || 1) === Number(match[1])
    )
  )

  // Inline Markdown live conversions (all exit cleanly outside mark on closing delimiter)
  rules.push(markInputRule(/\*\*([^*]+)\*\*$/, markoraSchema.marks.strong, () => true))
  rules.push(markInputRule(/(?<!\*)\*([^*]+)\*$/, markoraSchema.marks.em, () => true))
  rules.push(markInputRule(/~~([^~]+)~~$/, markoraSchema.marks.strike, () => true))
  rules.push(markInputRule(/`([^`]+)`$/, markoraSchema.marks.code, () => true))
  rules.push(markInputRule(/==([^=]+)==$/, markoraSchema.marks.highlight, () => getSettings().enableHighlight))
  rules.push(markInputRule(/<mark>([^<]+)<\/mark>$/i, markoraSchema.marks.highlight, () => getSettings().enableHighlight))
  rules.push(markInputRule(/\^([^\s^]+)\^$/, markoraSchema.marks.superscript, () => getSettings().enableSuperscript))
  rules.push(markInputRule(/(?<!~)~([^\s~]+)~$/, markoraSchema.marks.subscript, () => getSettings().enableSubscript))

  // Inline Math: $expr$
  rules.push(
    new InputRule(/(?<!\$)\$([^$\n]+)\$$/, (state, match, start, end) => {
      const s = getSettings()
      if (!s.enableInlineMath) return null
      const expr = match[1]
      if (!s.legacyInlineMathParse && (/^\s/.test(expr) || /\s$/.test(expr))) return null
      return state.tr.replaceWith(start, end, markoraSchema.nodes.inline_math.create({ content: expr }))
    })
  )

  // Inline Image: ![alt](src)
  rules.push(
    new InputRule(/!\[([^\]]*)\]\(([^)\s]+)\)$/, (state, match, start, end) => {
      return state.tr.replaceWith(
        start,
        end,
        markoraSchema.nodes.image.create({ alt: match[1] || '', src: match[2], syntax: 'markdown' })
      )
    })
  )

  // Inline Link: [text](url)
  rules.push(
    new InputRule(/(?<!!)\[([^\]]+)\]\(([^)\s]+)\)$/, (state, match, start, end) => {
      const outerMarks = state.doc.resolve(start).marks()
      const linkMark = markoraSchema.marks.link.create({ href: match[2] })
      const tr = state.tr.replaceWith(start, end, markoraSchema.text(match[1], linkMark.addToSet(outerMarks)))
      tr.setStoredMarks(outerMarks)
      tr.setMeta(INLINE_MARK_EXIT_META, true)
      return tr
    })
  )

  // T6: Live Autolink (`https://...` / `http://...` / `www....` + Space -> clickable link + trailing space)
  rules.push(
    new InputRule(/(?:^|\s)((?:https?:\/\/|www\.)[^\s<>()]+)\s$/, (state, match, start, end) => {
      if (!getSettings().enableAutoLink) return null
      const $start = state.doc.resolve(start)
      if ($start.parent.type.spec.code) return null
      const rawUrl = match[1]
      const trimmedUrl = rawUrl.replace(/[.,;:!?。，；：！？]+$/, '')
      if (!trimmedUrl) return null
      const trailingPunct = rawUrl.slice(trimmedUrl.length)
      const urlStart = start + (match[0].length - rawUrl.length - 1)
      const outerMarks = state.doc.resolve(urlStart).marks()
      if (outerMarks.some((m) => m.type === markoraSchema.marks.link || m.type === markoraSchema.marks.code)) {
        return null
      }
      const href = trimmedUrl.startsWith('www.') ? `https://${trimmedUrl}` : trimmedUrl
      const linkMark = markoraSchema.marks.link.create({ href })
      const tr = state.tr.replaceWith(urlStart, end, [
        markoraSchema.text(trimmedUrl, linkMark.addToSet(outerMarks)),
        markoraSchema.text(`${trailingPunct} `, outerMarks)
      ])
      tr.setStoredMarks(outerMarks)
      tr.setMeta(INLINE_MARK_EXIT_META, true)
      return tr
    })
  )

  // Emoji shortcode: :smile:
  rules.push(
    new InputRule(/:([a-z0-9_+-]+):$/i, (state, match, start, end) => {
      if (!getSettings().enableEmojiAutoComplete) return null
      const emoji = EMOJI_MAP[match[1].toLowerCase()]
      if (!emoji) return null
      return state.tr.replaceWith(start, end, markoraSchema.text(emoji))
    })
  )

  // Smart dashes (skip when line starts with `---` alone so horizontal rule / YAML on Enter works cleanly!)
  rules.push(
    new InputRule(/---$/, (state, _match, start, end) => {
      if (!getSettings().smartDash) return null
      const $start = state.doc.resolve(start)
      if (start === $start.start()) return null
      return state.tr.replaceWith(start, end, markoraSchema.text('—'))
    })
  )
  rules.push(
    new InputRule(/(?<!-)--$/, (state, _match, start, end) => {
      const s = getSettings()
      if (!s.smartDash) return null
      const $start = state.doc.resolve(start)
      if (start === $start.start()) return null
      return state.tr.replaceWith(start, end, markoraSchema.text(s.twoHyphensToEm ? '—' : '–'))
    })
  )

  return inputRules({ rules })
}
