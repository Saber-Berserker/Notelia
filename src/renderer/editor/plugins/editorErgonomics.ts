import { Slice, type MarkType } from 'prosemirror-model'
import { Plugin, TextSelection, type Command, type EditorState, type Transaction } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import type { AppSettings } from '@shared/types'
import { markoraSchema } from '../schema'
import { parseMarkdownToDoc, type MarkdownParseOptions } from '../markdown/parser'
import {
  INLINE_BOUNDARY_META,
  INLINE_MARK_EXIT_META,
  isCursorStrictlyInsideInlineDelimiter
} from './cursorRevealPlugin'

/**
 * H1 (Typora habit): Pressing Backspace at offset 0 of a heading downgrades it to a normal
 * paragraph first (removing `#`), instead of immediately merging its text into the previous block.
 */
export function handleHeadingStartBackspaceCommand(
  state: EditorState,
  dispatch?: (tr: Transaction) => void
): boolean {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.parentOffset !== 0) return false
  if ($from.parent.type !== markoraSchema.nodes.heading) return false

  if (!dispatch) return true
  const from = $from.before()
  const to = $from.after()
  const tr = state.tr.setBlockType(from, to, markoraSchema.nodes.paragraph)
  tr.setSelection(TextSelection.create(tr.doc, from + 1))
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * H2 (Typora habit): Detects whether pasted plain text contains Markdown syntax that should be
 * parsed and rendered into rich WYSIWYG nodes (when pasted via standard Ctrl+V outside code blocks).
 */
export function looksLikeMarkdownText(raw: string): boolean {
  const text = (raw || '').replace(/\r\n/g, '\n')
  if (!text.trim()) return false

  // Block-level Markdown cues
  if (/^#{1,6}\s+\S/m.test(text)) return true
  if (/^(`{3,}|~{3,})/m.test(text)) return true
  if (/^>\s+\S/m.test(text)) return true
  if (/^\s*[-*+]\s+\[[ xX]\]\s+\S/m.test(text)) return true
  if (/^\s*[-*+]\s+\S/m.test(text)) return true
  if (/^\s*\d+\.\s+\S/m.test(text)) return true
  if (/^\|.+\|\s*\n\|[\s:|-]+\|/m.test(text)) return true
  if (/^\s*(?:---+|\*\*\*+|___+)\s*$/m.test(text)) return true
  if (/^\s*\$\$\s*$/m.test(text)) return true

  // Inline Markdown cues
  if (/\*\*[^*\n]+\*\*/.test(text)) return true
  if (/(?<!\*)\*[^*\s\n](?:[^*\n]*[^*\s\n])?\*(?!\*)/.test(text)) return true
  if (/`[^`\n]+`/.test(text)) return true
  if (/~~[^~\n]+~~/.test(text)) return true
  if (/==[^=\n]+==/.test(text)) return true
  if (/!?\[[^\]]+\]\([^)\s]+\)/.test(text)) return true

  return false
}

/**
 * Parses Markdown plain text and inserts it cleanly into the ProseMirror document
 * (inline when it parses to a single paragraph, or as block nodes when multi-block/non-paragraph).
 */
export function pasteMarkdownPlainText(
  view: EditorView,
  plainText: string,
  parseOpts: MarkdownParseOptions
): boolean {
  const { state } = view
  const { $from } = state.selection
  if ($from.parent.type.spec.code) return false
  if (!looksLikeMarkdownText(plainText)) return false

  const parsed = parseMarkdownToDoc(plainText, parseOpts)
  if (parsed.childCount === 0) return false

  // Single-paragraph inline Markdown (e.g. `**bold** and \`code\``) -> insert inline smoothly
  if (parsed.childCount === 1 && parsed.firstChild?.type === markoraSchema.nodes.paragraph) {
    const inlineSlice = new Slice(parsed.firstChild.content, 0, 0)
    const tr = state.tr.replaceSelection(inlineSlice).scrollIntoView()
    view.dispatch(tr)
    return true
  }

  // Multi-block or block-level Markdown (headings, lists, code blocks, tables, alerts, etc.)
  if (
    state.selection.empty &&
    $from.depth === 1 &&
    $from.parent.type === markoraSchema.nodes.paragraph &&
    $from.parent.content.size === 0
  ) {
    const paraFrom = $from.before()
    const paraTo = $from.after()
    const tr = state.tr.replaceWith(paraFrom, paraTo, parsed.content).scrollIntoView()
    view.dispatch(tr)
    return true
  }

  const blockSlice = new Slice(parsed.content, 0, 0)
  const tr = state.tr.replaceSelection(blockSlice).scrollIntoView()
  view.dispatch(tr)
  return true
}

const BRACKET_PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '"': '"',
  "'": "'"
}

const CLOSING_BRACKETS = new Set([')', ']', '}', '"', "'"])

const WORD_CHAR_RE = /[\w\u00C0-\u024F\u0400-\u04FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/
const ALLOW_AFTER_RE = /^$|[\s)\]}"'.,;:!?，。；：！？）》】]/

interface InlineDelimRule {
  delim: string
  markType: MarkType
  allowSpaces?: boolean
  enabled: (s: AppSettings) => boolean
}

function getInlineDelimRules(): InlineDelimRule[] {
  return [
    { delim: '`', markType: markoraSchema.marks.code, allowSpaces: true, enabled: () => true },
    { delim: '**', markType: markoraSchema.marks.strong, allowSpaces: true, enabled: () => true },
    { delim: '*', markType: markoraSchema.marks.em, allowSpaces: true, enabled: () => true },
    { delim: '~~', markType: markoraSchema.marks.strike, allowSpaces: true, enabled: () => true },
    { delim: '==', markType: markoraSchema.marks.highlight, allowSpaces: true, enabled: (s) => s.enableHighlight },
    { delim: '~', markType: markoraSchema.marks.subscript, allowSpaces: false, enabled: (s) => s.enableSubscript }
  ]
}

/**
 * Attempts to convert a completed inline Markdown span ending at `from` when the user types
 * the final closing delimiter character over an auto-paired closing delimiter.
 */
function tryConvertPairedInlineMark(
  state: EditorState,
  from: number,
  typedChar: string,
  settings: AppSettings,
  consumeNextChar = true
): Transaction | null {
  const $from = state.doc.resolve(from)
  const parentStart = $from.start()
  const beforeText = $from.parent.textBetween(0, $from.parentOffset, '\uFFFC', '\uFFFC')
  const candidate = beforeText + typedChar

  for (const rule of getInlineDelimRules()) {
    if (!rule.enabled(settings)) continue
    if (!rule.delim.endsWith(typedChar)) continue
    if (!candidate.endsWith(rule.delim)) continue

    const d = rule.delim
    const dLen = d.length
    const bodyEnd = candidate.length - dLen
    // Find matching opening delimiter before bodyEnd
    const openIdx = candidate.lastIndexOf(d, bodyEnd - 1)
    if (openIdx < 0) continue

    // Prevent single `*` matching inside `**...`
    if (d === '*' && openIdx > 0 && candidate[openIdx - 1] === '*') continue
    if (d === '~' && openIdx > 0 && candidate[openIdx - 1] === '~') continue

    const inner = candidate.slice(openIdx + dLen, bodyEnd)
    if (!inner) continue
    if (inner.includes('\uFFFC')) continue
    if (!rule.allowSpaces && /\s/.test(inner)) continue
    if (d === '*' && inner.includes('*')) continue
    if (d === '**' && inner.includes('*')) continue
    if (d === '`' && inner.includes('`')) continue

    const replaceFrom = parentStart + openIdx
    const replaceTo = consumeNextChar ? from + 1 : from
    const outerMarks = state.doc.resolve(replaceFrom).marks()
    const appliedMarks = rule.markType.create().addToSet(outerMarks)
    const tr = state.tr
      .replaceWith(replaceFrom, replaceTo, markoraSchema.text(inner, appliedMarks))
      .setStoredMarks(outerMarks)
      .setMeta(INLINE_MARK_EXIT_META, true)
    return tr
  }
  return null
}

/**
 * H5 (Typora `handlePair` habit):
 * - Auto-pairs ASCII brackets & quotes (`()`, `[]`, `{}`, `""`, `''`) when `autoPairBrackets` is ON.
 * - Auto-pairs Markdown inline symbols (`` ` ``, `*`, `**`, `~~`, `==`, `~`) when `autoPairMarkdown` is ON,
 *   while preserving ```bash / ~~~ fences, `* ` bullet lists, English contractions (`don't`), `a = b` spacing,
 *   and seamless inline-mark conversion + clean cursor exit!
 * - Surrounds non-empty selection when typing an opening pair character (`surroundPair`).
 */
export function createAutoPairPlugin(getSettings: () => AppSettings): Plugin {
  return new Plugin({
    props: {
      handleTextInput(view, from, to, text) {
        if (view.composing || text.length !== 1) return false
        const { state } = view
        if (from === to && isCursorStrictlyInsideInlineDelimiter(state)) return false
        const $from = state.doc.resolve(from)
        if ($from.parent.type.spec.code) return false

        const s = getSettings()
        const parentText = $from.parent.textBetween(0, $from.parent.content.size, '\uFFFC', '\uFFFC')
        const rel = $from.parentOffset
        const prevChar = rel > 0 ? parentText[rel - 1] : ''
        const nextChar = rel < parentText.length ? parentText[rel] : ''

        // 1. Surround non-empty selection (`surroundPair`)
        if (from < to) {
          let closeChar: string | null = null
          if (s.autoPairBrackets && BRACKET_PAIRS[text]) {
            closeChar = BRACKET_PAIRS[text]
          } else if (s.autoPairMarkdown && (text === '`' || text === '*' || text === '~' || text === '=')) {
            closeChar = text
          }
          if (closeChar) {
            const tr = state.tr
            tr.insertText(closeChar, to, to)
            tr.insertText(text, from, from)
            tr.setSelection(TextSelection.create(tr.doc, from + 1, to + 1))
            view.dispatch(tr)
            return true
          }
          return false
        }

        // Escape guard: `\*`, `\(`, etc. never auto-pair
        if (prevChar === '\\') return false

        // Special guard: typing Space inside empty `*|*` at the start of a paragraph converts to bullet list!
        if (
          text === ' ' &&
          s.autoPairMarkdown &&
          $from.parent.type === markoraSchema.nodes.paragraph &&
          parentText === '**' &&
          rel === 1
        ) {
          const paraFrom = $from.before()
          const paraTo = $from.after()
          const bullet = markoraSchema.nodes.bullet_list.create(null, [
            markoraSchema.nodes.list_item.create(null, [markoraSchema.nodes.paragraph.create()])
          ])
          const tr = state.tr.replaceWith(paraFrom, paraTo, bullet)
          tr.setSelection(TextSelection.create(tr.doc, paraFrom + 3))
          view.dispatch(tr)
          return true
        }

        // 2. Markdown inline auto-pairing & overtype/conversion (`autoPairMarkdown`)
        if (s.autoPairMarkdown && (text === '`' || text === '*' || text === '~' || text === '=')) {
          // 2a. Double-equals `==` -> `==|==` (single `=` never pairs so `x = 1` stays clean!)
          if (text === '=') {
            if (!s.enableHighlight) return false
            if (nextChar === '=') {
              // Completing `==text==` over auto-paired closing `=`?
              const converted = tryConvertPairedInlineMark(state, from, '=', s)
              if (converted) {
                view.dispatch(converted)
                return true
              }
              // Skip first `=` of `==text|==` -> `==text=|=`
              view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from + 1)))
              return true
            }
            // Completing an unclosed `==text=` (e.g. after Backspacing a closing `=`) -> re-render immediately!
            const closingExisting = tryConvertPairedInlineMark(state, from, '=', s, false)
            if (closingExisting) {
              view.dispatch(closingExisting)
              return true
            }
            // User typed 2nd `=` right after a single `=` (not preceded by `==`) -> `==|==`
            if (prevChar === '=' && (rel < 2 || parentText[rel - 2] !== '=') && ALLOW_AFTER_RE.test(nextChar)) {
              const tr = state.tr.insertText('===', from, from)
              tr.setSelection(TextSelection.create(tr.doc, from + 1))
              view.dispatch(tr)
              return true
            }
            return false
          }

          // 2b. Backtick `` ` ``: supports `` `code` `` AND ```` ```lang ```` fences cleanly!
          if (text === '`') {
            if (nextChar === '`') {
              // Empty `` `|` `` + `` ` `` -> skip to `` ``| `` (heading toward ``` code fence)
              if (prevChar === '`') {
                view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from + 1)))
                return true
              }
              // Completed `` `abc` `` -> convert immediately to inline code mark & exit cleanly!
              const converted = tryConvertPairedInlineMark(state, from, '`', s)
              if (converted) {
                view.dispatch(converted)
                return true
              }
              view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from + 1)))
              return true
            }
            // Completing an unclosed `` `中文 `` (e.g. after Backspacing closing `` ` ``) -> convert immediately!
            const closingExisting = tryConvertPairedInlineMark(state, from, '`', s, false)
            if (closingExisting) {
              view.dispatch(closingExisting)
              return true
            }
            // Do not auto-pair a 3rd backtick in ```` ``` ```` or right after a word char
            if (prevChar === '`' || WORD_CHAR_RE.test(prevChar) || !ALLOW_AFTER_RE.test(nextChar)) {
              return false
            }
            const tr = state.tr.insertText('``', from, from)
            tr.setSelection(TextSelection.create(tr.doc, from + 1))
            view.dispatch(tr)
            return true
          }

          // 2c. Asterisk `*`: supports `*em*`, `**strong**`, and bullet lists
          if (text === '*') {
            if (nextChar === '*') {
              // Check live inline conversion FIRST (e.g. closing 2nd `*` of `**bold*|*` or `*ital|*`)
              const converted = tryConvertPairedInlineMark(state, from, '*', s)
              if (converted) {
                view.dispatch(converted)
                return true
              }
              // Empty `*|*` + `*` -> expand to `**|**`
              if (prevChar === '*' && (rel < 2 || parentText[rel - 2] !== '*')) {
                const tr = state.tr.insertText('**', from, from)
                tr.setSelection(TextSelection.create(tr.doc, from + 1))
                view.dispatch(tr)
                return true
              }
              // Skip 1st closing `*` of `**bold|**` -> `**bold*|*`
              view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from + 1)))
              return true
            }
            // Completing an unclosed `**text*` or `*text` -> convert immediately instead of opening a new pair!
            const closingExisting = tryConvertPairedInlineMark(state, from, '*', s, false)
            if (closingExisting) {
              view.dispatch(closingExisting)
              return true
            }
            if (prevChar === '*' || WORD_CHAR_RE.test(prevChar) || !ALLOW_AFTER_RE.test(nextChar)) {
              return false
            }
            const tr = state.tr.insertText('**', from, from)
            tr.setSelection(TextSelection.create(tr.doc, from + 1))
            view.dispatch(tr)
            return true
          }

          // 2d. Tilde `~`: supports `~~strike~~`, `~sub~` (when enabled), AND `~~~` code fences!
          if (text === '~') {
            // Empty `~~|~~` + `~` at start of line -> convert to `~~~|` for tilde code fence!
            if (parentText === '~~~~' && rel === 2) {
              const tr = state.tr.replaceWith(from, from + 2, markoraSchema.text('~'))
              tr.setSelection(TextSelection.create(tr.doc, from + 1))
              view.dispatch(tr)
              return true
            }
            if (nextChar === '~') {
              // Check live inline conversion FIRST (e.g. closing 2nd `~` of `~~del~|~` or `~sub|~`)
              const converted = tryConvertPairedInlineMark(state, from, '~', s)
              if (converted) {
                view.dispatch(converted)
                return true
              }
              // Empty `~|~` + `~` -> expand to `~~|~~`
              if (prevChar === '~' && (rel < 2 || parentText[rel - 2] !== '~')) {
                const tr = state.tr.insertText('~~', from, from)
                tr.setSelection(TextSelection.create(tr.doc, from + 1))
                view.dispatch(tr)
                return true
              }
              view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from + 1)))
              return true
            }
            // Completing an unclosed `~~text~` or `~sub` -> convert immediately instead of opening a new pair!
            const closingExisting = tryConvertPairedInlineMark(state, from, '~', s, false)
            if (closingExisting) {
              view.dispatch(closingExisting)
              return true
            }
            // If enableSubscript is OFF, auto-pair only on 2nd `~` (`~~` -> `~~|~~`)
            if (!s.enableSubscript) {
              if (prevChar === '~' && (rel < 2 || parentText[rel - 2] !== '~') && ALLOW_AFTER_RE.test(nextChar)) {
                const tr = state.tr.insertText('~~~', from, from)
                tr.setSelection(TextSelection.create(tr.doc, from + 1))
                view.dispatch(tr)
                return true
              }
              return false
            }
            if (prevChar === '~' || WORD_CHAR_RE.test(prevChar) || !ALLOW_AFTER_RE.test(nextChar)) {
              return false
            }
            const tr = state.tr.insertText('~~', from, from)
            tr.setSelection(TextSelection.create(tr.doc, from + 1))
            view.dispatch(tr)
            return true
          }
        }

        // 2.5. T6 Smart Quotes (`smartQuote` setting: straight " / ' -> typographic “” / ‘’ live)
        if (s.smartQuote && (text === '"' || text === "'")) {
          const isOpen = rel === 0 || /[\s([{「『【（—–-]/.test(prevChar)
          const openQ = text === '"' ? '“' : '‘'
          const closeQ = text === '"' ? '”' : '’'

          if (s.autoPairBrackets && nextChar === closeQ) {
            view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from + 1)))
            return true
          }
          if (
            s.autoPairBrackets &&
            isOpen &&
            !WORD_CHAR_RE.test(prevChar) &&
            ALLOW_AFTER_RE.test(nextChar)
          ) {
            const tr = state.tr.insertText(`${openQ}${closeQ}`, from, from)
            tr.setSelection(TextSelection.create(tr.doc, from + 1))
            view.dispatch(tr)
            return true
          }
          const smartChar = isOpen && !WORD_CHAR_RE.test(prevChar) ? openQ : closeQ
          const tr = state.tr.insertText(smartChar, from, from)
          view.dispatch(tr)
          return true
        }

        // 3. Bracket & Quote auto-pairing (`autoPairBrackets`)
        if (s.autoPairBrackets) {
          // Skip over existing closing bracket/quote
          if (CLOSING_BRACKETS.has(text) && nextChar === text) {
            // If closing `)` completes a Markdown image `![alt](src)` or link `[text](url)`,
            // convert immediately while consuming the auto-inserted closing `)` cleanly!
            if (text === ')') {
              const parentStart = $from.start()
              const beforeText = $from.parent.textBetween(0, rel, '\uFFFC', '\uFFFC')
              const candidate = beforeText + ')'
              const imgMatch = /!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(candidate)
              if (imgMatch) {
                const replaceFrom = parentStart + imgMatch.index
                const replaceTo = from + 1
                const tr = state.tr.replaceWith(
                  replaceFrom,
                  replaceTo,
                  markoraSchema.nodes.image.create({
                    alt: imgMatch[1] || '',
                    src: imgMatch[2],
                    syntax: 'markdown'
                  })
                )
                view.dispatch(tr)
                return true
              }
              const linkMatch = /(?<!!)\[([^\]]+)\]\(([^)\s]+)\)$/.exec(candidate)
              if (linkMatch) {
                const replaceFrom = parentStart + linkMatch.index
                const replaceTo = from + 1
                const outerMarks = state.doc.resolve(replaceFrom).marks()
                const linkMark = markoraSchema.marks.link.create({ href: linkMatch[2] })
                const tr = state.tr
                  .replaceWith(replaceFrom, replaceTo, markoraSchema.text(linkMatch[1], linkMark.addToSet(outerMarks)))
                  .setStoredMarks(outerMarks)
                  .setMeta(INLINE_MARK_EXIT_META, true)
                view.dispatch(tr)
                return true
              }
            }
            // For symmetric quotes `"` / `'`, only skip (do not re-pair)
            view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from + 1)))
            return true
          }

          const close = BRACKET_PAIRS[text]
          if (close) {
            // Never pair `'` or `"` right after a word char (e.g. `don't`, `it's`)
            if ((text === "'" || text === '"') && WORD_CHAR_RE.test(prevChar)) {
              return false
            }
            if (!ALLOW_AFTER_RE.test(nextChar)) {
              return false
            }
            const tr = state.tr.insertText(`${text}${close}`, from, from)
            tr.setSelection(TextSelection.create(tr.doc, from + 1))
            view.dispatch(tr)
            return true
          }
        }

        return false
      }
    }
  })
}

/**
 * H5 pair-Backspace: When cursor sits directly inside an empty auto-pair
 * (`(|)`, `[|]`, `{|}`, `"|"`, `'|'`, `` `|` ``, `*|*`, `~|~`, `**|**`, `~~|~~`, `==|==`),
 * pressing Backspace removes both characters cleanly in one keystroke.
 */
export function createAutoPairBackspaceCommand(getSettings: () => AppSettings): Command {
  return (state, dispatch) => {
    const { selection } = state
    if (!selection.empty) return false
    const { $from } = selection
    if ($from.parent.type.spec.code) return false

    const s = getSettings()
    if (!s.autoPairBrackets && !s.autoPairMarkdown) return false

    const rel = $from.parentOffset
    const parentText = $from.parent.textBetween(0, $from.parent.content.size, '\uFFFC', '\uFFFC')
    if (rel === 0 || rel >= parentText.length) return false

    const prev = parentText[rel - 1]
    const next = parentText[rel]

    // Double Markdown pair (`**|**`, `~~|~~`, `==|==`)
    if (
      s.autoPairMarkdown &&
      rel >= 2 &&
      rel + 1 < parentText.length &&
      (prev === '*' || prev === '~' || prev === '=') &&
      parentText[rel - 2] === prev &&
      next === prev &&
      parentText[rel + 1] === prev
    ) {
      if (!dispatch) return true
      const tr = state.tr.delete(selection.from - 2, selection.from + 2)
      dispatch(tr)
      return true
    }

    const isBracketPair =
      s.autoPairBrackets &&
      (BRACKET_PAIRS[prev] === next || (prev === '“' && next === '”') || (prev === '‘' && next === '’'))
    const isMdPair = s.autoPairMarkdown && (prev === '`' || prev === '*' || prev === '~') && prev === next

    if (isBracketPair || isMdPair) {
      if (!dispatch) return true
      const tr = state.tr.delete(selection.from - 1, selection.from + 1)
      dispatch(tr)
      return true
    }
    return false
  }
}

const AUTO_REPARSE_META = 'markora-auto-reparse'

interface AutoReparsePattern {
  re: RegExp
  delimLen: number
  markType: MarkType
  enabled: (s: AppSettings) => boolean
}

function getAutoReparsePatterns(): AutoReparsePattern[] {
  return [
    { re: /\*\*([^*\uFFFC]+)\*\*/g, delimLen: 2, markType: markoraSchema.marks.strong, enabled: () => true },
    { re: /(?<!\*)\*([^*\uFFFC]+)\*(?!\*)/g, delimLen: 1, markType: markoraSchema.marks.em, enabled: () => true },
    { re: /~~([^~\uFFFC]+)~~/g, delimLen: 2, markType: markoraSchema.marks.strike, enabled: () => true },
    {
      re: /==([^=\uFFFC]+)==/g,
      delimLen: 2,
      markType: markoraSchema.marks.highlight,
      enabled: (s) => s.enableHighlight
    },
    { re: /`([^`\uFFFC]+)`/g, delimLen: 1, markType: markoraSchema.marks.code, enabled: () => true },
    {
      re: /\^([^\s^\uFFFC]+)\^/g,
      delimLen: 1,
      markType: markoraSchema.marks.superscript,
      enabled: (s) => s.enableSuperscript
    },
    {
      re: /(?<!~)~([^\s~\uFFFC]+)~(?!~)/g,
      delimLen: 1,
      markType: markoraSchema.marks.subscript,
      enabled: (s) => s.enableSubscript
    }
  ]
}

const RAW_LINK_RE = /(?<!!)\[([^\]\uFFFC]+)\]\(([^)\s\uFFFC]+)\)/g

/**
 * T4 helper: Pressing Enter while the caret sits inside a complete raw `[text](url)`
 * commits it into a clickable link mark right in place instead of splitting the raw syntax.
 */
export const handleRawLinkCommitOnEnterCommand: Command = (state, dispatch) => {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if (!$from.parent.isTextblock || $from.parent.type.spec.code) return false

  const parentStart = $from.start()
  const rel = $from.parentOffset
  const text = $from.parent.textBetween(0, $from.parent.content.size, '\uFFFC', '\uFFFC')

  RAW_LINK_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = RAW_LINK_RE.exec(text)) !== null) {
    const mStart = m.index
    const mEnd = m.index + m[0].length
    if (rel > mStart && rel < mEnd) {
      const replaceFrom = parentStart + mStart
      const replaceTo = parentStart + mEnd
      const outerMarks = state.doc.resolve(replaceFrom).marks()
      if (outerMarks.some((mk) => mk.type === markoraSchema.marks.code || mk.type === markoraSchema.marks.link)) {
        continue
      }
      if (!dispatch) return true
      const linkMark = markoraSchema.marks.link.create({ href: m[2] })
      const tr = state.tr
        .replaceWith(replaceFrom, replaceTo, markoraSchema.text(m[1], linkMark.addToSet(outerMarks)))
        .setStoredMarks(outerMarks)
        .setMeta(INLINE_MARK_EXIT_META, true)
        .setMeta(AUTO_REPARSE_META, true)
      const afterPos = replaceFrom + m[1].length
      tr.setSelection(TextSelection.create(tr.doc, afterPos))
      dispatch(tr.scrollIntoView())
      return true
    }
  }
  return false
}

/**
 * T3 + T4 Auto-Reparse Plugin:
 * 1) T3: When deleting or editing a delimiter turns an unbalanced raw inline span back into
 *    balanced Markdown (e.g. `**xyz*` -> delete left `*` -> `*xyz*`), immediately renders it
 *    as the live inline mark (`<em>xyz</em>`) without disturbing normal auto-pair typing!
 * 2) T4: When the caret leaves a completed raw `[text](url)` span (e.g. after `Ctrl+K` inline link
 *    editing), converts it automatically into a live clickable link mark!
 */
export function createInlineAutoReparsePlugin(getSettings: () => AppSettings): Plugin {
  return new Plugin({
    appendTransaction(transactions, oldState, newState) {
      if (
        transactions.some(
          (tr) =>
            Boolean(tr.getMeta(AUTO_REPARSE_META)) ||
            Boolean(tr.getMeta('history$')) ||
            Boolean(tr.getMeta('composition')) ||
            Boolean(tr.getMeta('markora-ephemeral-no-dirty')) ||
            tr.getMeta('uiEvent') === 'paste'
        )
      ) {
        return null
      }

      const anyDocChanged = transactions.some((tr) => tr.docChanged)
      const s = getSettings()

      // 1. T3: Re-parse balanced inline marks after deletions OR delimiter insertions at opening edge
      if (anyDocChanged && newState.selection.empty) {
        const $from = newState.selection.$from
        if ($from.parent.isTextblock && !$from.parent.type.spec.code) {
          const isDeletion = newState.doc.content.size < oldState.doc.content.size
          const parentStart = $from.start()
          const rel = $from.parentOffset
          const text = $from.parent.textBetween(0, $from.parent.content.size, '\uFFFC', '\uFFFC')

          for (const pat of getAutoReparsePatterns()) {
            if (!pat.enabled(s)) continue
            pat.re.lastIndex = 0
            let m: RegExpExecArray | null
            while ((m = pat.re.exec(text)) !== null) {
              const mStart = m.index
              const mEnd = m.index + m[0].length
              const inner = m[1]
              if (!inner) continue
              // Only reparse the span the user is actively editing
              if (rel < mStart || rel > mEnd) continue
              // On insertion (not deletion), NEVER trigger while typing body text before an auto-paired closing delim;
              // only trigger when user typed the opening delimiter at `mStart + delimLen` or closing delimiter at `mEnd`!
              if (!isDeletion && rel !== mStart + pat.delimLen && rel !== mEnd) {
                continue
              }

              const replaceFrom = parentStart + mStart
              const replaceTo = parentStart + mEnd
              const outerMarks = newState.doc.resolve(replaceFrom).marks()
              if (outerMarks.some((mk) => mk.type === markoraSchema.marks.code || mk.type === pat.markType)) {
                continue
              }

              const newMark = pat.markType.create()
              const applied = newMark.addToSet(outerMarks)
              const tr = newState.tr
                .replaceWith(replaceFrom, replaceTo, markoraSchema.text(inner, applied))
                .setMeta(AUTO_REPARSE_META, true)

              const openEnd = mStart + pat.delimLen
              const closeStart = mEnd - pat.delimLen
              if (rel <= mStart) {
                tr.setSelection(TextSelection.create(tr.doc, replaceFrom))
                tr.setStoredMarks(outerMarks)
                tr.setMeta(INLINE_BOUNDARY_META, { pos: replaceFrom, offset: 0 })
              } else if (rel < openEnd) {
                tr.setSelection(TextSelection.create(tr.doc, replaceFrom))
                tr.setStoredMarks(outerMarks)
                tr.setMeta(INLINE_BOUNDARY_META, { pos: replaceFrom, offset: rel - mStart })
              } else if (rel === openEnd) {
                tr.setSelection(TextSelection.create(tr.doc, replaceFrom))
                tr.setStoredMarks(applied)
                tr.setMeta(INLINE_BOUNDARY_META, { pos: replaceFrom, offset: pat.delimLen })
              } else if (rel < closeStart) {
                const insidePos = replaceFrom + (rel - openEnd)
                tr.setSelection(TextSelection.create(tr.doc, insidePos))
                tr.setStoredMarks(applied)
              } else if (rel === closeStart) {
                const endPos = replaceFrom + inner.length
                tr.setSelection(TextSelection.create(tr.doc, endPos))
                tr.setStoredMarks(applied)
                tr.setMeta(INLINE_BOUNDARY_META, { pos: endPos, offset: 0 })
              } else if (rel < mEnd) {
                const endPos = replaceFrom + inner.length
                tr.setSelection(TextSelection.create(tr.doc, endPos))
                tr.setStoredMarks(outerMarks)
                tr.setMeta(INLINE_BOUNDARY_META, { pos: endPos, offset: rel - closeStart })
              } else {
                const endPos = replaceFrom + inner.length
                tr.setSelection(TextSelection.create(tr.doc, endPos))
                tr.setStoredMarks(outerMarks)
                tr.setMeta(INLINE_MARK_EXIT_META, true)
              }
              return tr
            }
          }
        }
      }

      // 2. T4: Convert raw `[text](url)` once the caret moves outside the span
      if (oldState.selection.empty && newState.selection.empty && oldState.selection.from !== newState.selection.from) {
        let mappedOldPos = oldState.selection.from
        for (const t of transactions) {
          mappedOldPos = t.mapping.map(mappedOldPos)
        }
        mappedOldPos = Math.max(0, Math.min(mappedOldPos, newState.doc.content.size))
        const $old = newState.doc.resolve(mappedOldPos)
        if ($old.parent.isTextblock && !$old.parent.type.spec.code) {
          const parentStart = $old.start()
          const oldRel = $old.parentOffset
          const text = $old.parent.textBetween(0, $old.parent.content.size, '\uFFFC', '\uFFFC')
          RAW_LINK_RE.lastIndex = 0
          let m: RegExpExecArray | null
          while ((m = RAW_LINK_RE.exec(text)) !== null) {
            const mStart = m.index
            const mEnd = m.index + m[0].length
            const absStart = parentStart + mStart
            const absEnd = parentStart + mEnd
            const wasInside = oldRel >= mStart && oldRel <= mEnd
            const nowPos = newState.selection.from
            const stillInside = nowPos > absStart && nowPos < absEnd
            if (wasInside && !stillInside) {
              const outerMarks = newState.doc.resolve(absStart).marks()
              if (
                outerMarks.some(
                  (mk) => mk.type === markoraSchema.marks.code || mk.type === markoraSchema.marks.link
                )
              ) {
                continue
              }
              const linkMark = markoraSchema.marks.link.create({ href: m[2] })
              const tr = newState.tr
                .replaceWith(absStart, absEnd, markoraSchema.text(m[1], linkMark.addToSet(outerMarks)))
                .setMeta(AUTO_REPARSE_META, true)
              const mappedNow = tr.mapping.map(nowPos)
              tr.setSelection(TextSelection.create(tr.doc, Math.max(0, Math.min(mappedNow, tr.doc.content.size))))
              if (nowPos >= absEnd) {
                tr.setStoredMarks(outerMarks)
                tr.setMeta(INLINE_MARK_EXIT_META, true)
              }
              return tr
            }
          }
        }
      }

      return null
    }
  })
}

/**
 * Parses Excel / WPS / spreadsheet TSV (tab-separated values) clipboard plain text into a 2D cell grid.
 * When pasting OUTSIDE a table, requires at least 2 lines containing tabs to avoid hijacking indented prose.
 * When pasting INSIDE a table, allows a single multi-column tab-separated row as well.
 */
export function parseTsvTableData(plainText: string, insideTable = false): string[][] | null {
  if (!plainText || !plainText.includes('\t')) return null
  const normalized = plainText.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const rawLines = normalized.split('\n')
  // Strip single trailing newline emitted by Excel/WPS copy
  while (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop()
  }
  if (rawLines.length === 0) return null
  if (!insideTable && rawLines.length < 2) return null

  const tabLines = rawLines.filter((l) => l.includes('\t'))
  if (insideTable) {
    if (tabLines.length === 0) return null
  } else {
    // Require majority of lines (and at least 2) to have real tab columns, not leading tab indentation only
    const realColLines = rawLines.filter((l) => l.trimStart().includes('\t'))
    if (realColLines.length < 2 || realColLines.length < rawLines.length * 0.7) return null
  }

  const rows = rawLines.map((line) => line.split('\t').map((c) => c.trim()))
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0)
  if (maxCols < 2) return null
  return rows.map((r) => {
    const padded = [...r]
    while (padded.length < maxCols) padded.push('')
    return padded
  })
}

/**
 * Pastes a 2D grid of TSV cells into ProseMirror:
 * - Inside a table: fills cells starting from the current (row, col), automatically adding rows/cols if needed.
 * - Outside a table (and not in a code block): creates a new Markdown table node.
 */
export function pasteTsvIntoEditor(view: EditorView, tsvRows: string[][]): boolean {
  if (tsvRows.length === 0 || tsvRows[0].length === 0) return false
  const { state } = view
  const $from = state.selection.$from
  if ($from.parent.type.spec.code) return false

  let tableDepth = -1
  let rowDepth = -1
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type === markoraSchema.nodes.table_row && rowDepth < 0) rowDepth = d
    if ($from.node(d).type === markoraSchema.nodes.table) {
      tableDepth = d
      break
    }
  }

  const makeCellNode = (isHeader: boolean, text: string) => {
    const type = isHeader ? markoraSchema.nodes.table_header : markoraSchema.nodes.table_cell
    const para = markoraSchema.nodes.paragraph.create(null, text ? [markoraSchema.text(text)] : [])
    return type.create(null, [para])
  }

  if (tableDepth >= 0 && rowDepth >= 0) {
    const table = $from.node(tableDepth)
    const startRow = $from.index(tableDepth)
    const startCol = $from.index(rowDepth)
    const existingCols = table.child(0).childCount
    const totalRows = Math.max(table.childCount, startRow + tsvRows.length)
    const totalCols = Math.max(existingCols, startCol + tsvRows[0].length)

    const newRows = []
    for (let r = 0; r < totalRows; r++) {
      const srcRow = r < table.childCount ? table.child(r) : null
      const isHeader = r === 0
      const cells = []
      for (let c = 0; c < totalCols; c++) {
        const trRowIdx = r - startRow
        const trColIdx = c - startCol
        if (trRowIdx >= 0 && trRowIdx < tsvRows.length && trColIdx >= 0 && trColIdx < tsvRows[0].length) {
          const val = tsvRows[trRowIdx][trColIdx]
          const existingAttrs = srcRow && c < srcRow.childCount ? srcRow.child(c).attrs : null
          const type = isHeader ? markoraSchema.nodes.table_header : markoraSchema.nodes.table_cell
          const para = markoraSchema.nodes.paragraph.create(null, val ? [markoraSchema.text(val)] : [])
          cells.push(type.create(existingAttrs, [para]))
        } else if (srcRow && c < srcRow.childCount) {
          cells.push(srcRow.child(c))
        } else {
          cells.push(makeCellNode(isHeader, ''))
        }
      }
      newRows.push(markoraSchema.nodes.table_row.create(srcRow?.attrs, cells))
    }

    const newTable = markoraSchema.nodes.table.create(table.attrs, newRows)
    const tablePos = $from.before(tableDepth)
    const tr = state.tr.replaceWith(tablePos, tablePos + table.nodeSize, newTable)
    view.dispatch(tr.scrollIntoView())
    return true
  }

  const rowNodes = tsvRows.map((row, rIdx) =>
    markoraSchema.nodes.table_row.create(
      null,
      row.map((val) => makeCellNode(rIdx === 0, val))
    )
  )
  const tableNode = markoraSchema.nodes.table.create(null, rowNodes)
  const tr = state.tr.replaceSelectionWith(tableNode).scrollIntoView()
  view.dispatch(tr)
  return true
}
