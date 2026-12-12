import { Plugin, PluginKey, TextSelection, type Command, type EditorState } from 'prosemirror-state'
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view'
import type { Mark, Node as PMNode } from 'prosemirror-model'

export interface SearchQueryState {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  useRegexp: boolean
  activeIndex: number
  matches: Array<{ from: number; to: number }>
}

export const searchPluginKey = new PluginKey<SearchQueryState>('markora-search')

/** Transaction meta tag indicating an explicit mark-exit (e.g. InputRule completion or boundary escape). */
export const INLINE_MARK_EXIT_META = 'markora-inline-mark-exit'

/** Typora-style ephemeral (.unholdable) trailing empty paragraph plugin state & meta. */
export const trailingEmptyLinePluginKey = new PluginKey<{ active: boolean }>('markora-trailing-empty')
export const EPHEMERAL_NO_DIRTY_META = 'markora-ephemeral-no-dirty'

const MARK_SYNTAX: Record<string, (mark: Mark) => [string, string]> = {
  strong: () => ['**', '**'],
  em: () => ['*', '*'],
  strike: () => ['~~', '~~'],
  code: () => ['`', '`'],
  highlight: () => ['==', '=='],
  superscript: () => ['^', '^'],
  subscript: () => ['~', '~'],
  underline: () => ['<u>', '</u>'],
  link: (m) => ['[', `](${String(m.attrs.href || '')})`]
}

const SINGLE_CHAR_CLOSE_DELIM: Record<string, string> = {
  code: '`',
  em: '*',
  superscript: '^',
  subscript: '~'
}

const DOUBLE_CHAR_CLOSE_DELIM: Record<string, string> = {
  strong: '*',
  strike: '~',
  highlight: '='
}

const INLINE_MARK_TAG_SELECTOR = 'code, strong, b, em, i, del, s, mark, u, sup:not(.md-footnote), sub, a[href]'

function makeMetaWidget(text: string, extraClass = ''): HTMLElement {
  const span = document.createElement('span')
  span.className = extraClass ? `md-meta ${extraClass}` : 'md-meta'
  span.textContent = text
  span.setAttribute('aria-hidden', 'true')
  return span
}

function sameMarkSet(a: readonly Mark[], b: readonly Mark[]): boolean {
  if (a.length !== b.length) return false
  return a.every((ma) => b.some((mb) => ma.eq(mb)))
}

function getActiveInlineMarks(state: EditorState): readonly Mark[] {
  if (!state.selection.empty) return []
  return state.storedMarks !== null ? state.storedMarks : state.selection.$from.marks()
}

function getInlineMarksOfNode(node: PMNode | null): readonly Mark[] {
  if (!node || !node.isText) return []
  return node.marks.filter((m) => Boolean(MARK_SYNTAX[m.type.name]))
}

export function findMarkRange(doc: PMNode, pos: number, mark: Mark): { from: number; to: number } | null {
  const $pos = doc.resolve(pos)
  const parent = $pos.parent
  if (!parent.isTextblock) return null
  const parentStart = $pos.start()
  const targetOff = $pos.parentOffset

  let runStart = -1
  let runEnd = -1
  const ranges: Array<{ from: number; to: number }> = []

  parent.forEach((child, offset) => {
    const cFrom = offset
    const cTo = offset + child.nodeSize
    const hasMark = child.marks.some((m) => m.eq(mark))
    if (hasMark) {
      if (runStart === -1) runStart = cFrom
      runEnd = cTo
    } else if (runStart !== -1) {
      ranges.push({ from: runStart, to: runEnd })
      runStart = -1
      runEnd = -1
    }
  })
  if (runStart !== -1) {
    ranges.push({ from: runStart, to: runEnd })
  }

  for (const r of ranges) {
    if (targetOff >= r.from && targetOff <= r.to) {
      return { from: parentStart + r.from, to: parentStart + r.to }
    }
  }
  return null
}

/**
 * Typora-aligned ArrowRight boundary command:
 * 1) Outside left edge of a mark (|<code>abc</code>) -> step INSIDE left edge (`|abc`).
 * 2) Inside right edge of an active mark (`abc|`) -> step OUTSIDE right edge (<code>abc</code>|).
 * 3) Stepping from penultimate char inside a mark onto range.to (`ab|c` -> `abc|`) -> preserve active marks at range.to.
 */
export const handleInlineBoundaryArrowRight: Command = (state, dispatch) => {
  const { selection, doc } = state
  if (!selection.empty) return false
  const { from, $from } = selection
  if (!$from.parent.isTextblock) return false

  const active = getActiveInlineMarks(state).filter((m) => Boolean(MARK_SYNTAX[m.type.name]))
  const afterMarks = getInlineMarksOfNode($from.nodeAfter)

  // Case A: At the right edge of one or more active marks (not continuing onto nodeAfter) -> exit them
  const exiting = active.filter((m) => !afterMarks.some((am) => am.eq(m)))
  if (exiting.length > 0) {
    const remaining = active.filter((m) => afterMarks.some((am) => am.eq(m)))
    if (dispatch) {
      const tr = state.tr.setStoredMarks(remaining).setMeta(INLINE_MARK_EXIT_META, true)
      dispatch(tr)
    }
    return true
  }

  // Case B: Immediately before a mark not yet active -> step INSIDE its left edge (`|abc`)
  const entering = afterMarks.filter((m) => !active.some((am) => am.eq(m)))
  if (entering.length > 0) {
    if (dispatch) {
      dispatch(state.tr.setStoredMarks(afterMarks))
    }
    return true
  }

  // Case C: Moving 1 character forward inside an active mark lands on its right edge -> keep mark active at range.to (`abc|`)
  if (active.length > 0 && from < $from.end()) {
    const afterText = $from.nodeAfter?.isText ? $from.nodeAfter.text || '' : ''
    const firstCode = afterText.charCodeAt(0)
    const step = firstCode >= 0xd800 && firstCode <= 0xdbff && afterText.length >= 2 ? 2 : 1
    const nextPos = Math.min($from.end(), from + step)
    const $next = doc.resolve(nextPos)
    const nextAfterMarks = getInlineMarksOfNode($next.nodeAfter)
    const wouldDropMark = active.some((m) => !nextAfterMarks.some((am) => am.eq(m)))
    if (wouldDropMark) {
      if (dispatch) {
        const tr = state.tr
          .setSelection(TextSelection.create(doc, nextPos))
          .setStoredMarks(active)
          .scrollIntoView()
        dispatch(tr)
      }
      return true
    }
  }

  return false
}

/**
 * Typora-aligned ArrowLeft boundary command:
 * 1) Outside right edge of a mark (<code>abc</code>|) -> step INSIDE right edge (`abc|`).
 * 2) Inside left edge of an active mark (`|abc`) -> step OUTSIDE left edge (|<code>abc</code>).
 * 3) Stepping from second char inside a mark onto range.from (`a|bc` -> `|abc`) -> preserve active marks at range.from.
 */
export const handleInlineBoundaryArrowLeft: Command = (state, dispatch) => {
  const { selection, doc } = state
  if (!selection.empty) return false
  const { from, $from } = selection
  if (!$from.parent.isTextblock) return false

  const active = getActiveInlineMarks(state).filter((m) => Boolean(MARK_SYNTAX[m.type.name]))
  const beforeMarks = getInlineMarksOfNode($from.nodeBefore)

  // Case A: At the left edge of one or more active marks (not continuing onto nodeBefore) -> exit them
  const exiting = active.filter((m) => !beforeMarks.some((bm) => bm.eq(m)))
  if (exiting.length > 0) {
    const remaining = active.filter((m) => beforeMarks.some((bm) => bm.eq(m)))
    if (dispatch) {
      const tr = state.tr.setStoredMarks(remaining).setMeta(INLINE_MARK_EXIT_META, true)
      dispatch(tr)
    }
    return true
  }

  // Case B: Immediately after a mark not yet active -> step INSIDE its right edge (`abc|`)
  const entering = beforeMarks.filter((m) => !active.some((am) => am.eq(m)))
  if (entering.length > 0) {
    if (dispatch) {
      dispatch(state.tr.setStoredMarks(beforeMarks))
    }
    return true
  }

  // Case C: Moving 1 character backward inside an active mark lands on its left edge -> keep mark active at range.from (`|abc`)
  if (active.length > 0 && from > $from.start()) {
    const beforeText = $from.nodeBefore?.isText ? $from.nodeBefore.text || '' : ''
    const lastCode = beforeText.charCodeAt(beforeText.length - 1)
    const step = lastCode >= 0xdc00 && lastCode <= 0xdfff && beforeText.length >= 2 ? 2 : 1
    const prevPos = Math.max($from.start(), from - step)
    const $prev = doc.resolve(prevPos)
    const prevBeforeMarks = getInlineMarksOfNode($prev.nodeBefore)
    const wouldDropMark = active.some((m) => !prevBeforeMarks.some((bm) => bm.eq(m)))
    if (wouldDropMark) {
      if (dispatch) {
        const tr = state.tr
          .setSelection(TextSelection.create(doc, prevPos))
          .setStoredMarks(active)
          .scrollIntoView()
        dispatch(tr)
      }
      return true
    }
  }

  return false
}

/**
 * Typora signature plugin:
 * 1) Reveals raw Markdown syntax delimiters (.md-meta + .md-expand) whenever cursor is INSIDE an inline mark.
 * 2) Cleanly keeps cursor OUTSIDE marks after InputRule completion or boundary exit (`c`|`), while preserving
 *    mark continuity when typing or backspacing inside a mark (`c|``).
 * 3) Supports typing closing delimiter (` / * / ~ / ^ / = ) at right boundary to exit smoothly.
 * 4) Optionally reveals heading prefix (e.g. "## ") when cursor enters a heading (expandSimpleBlock).
 * 5) Marks the active top-level block with .md-focus for Focus Mode.
 */
export function createCursorRevealPlugin(getOptions: () => { expandSimpleBlock: boolean }): Plugin {
  return new Plugin({
    appendTransaction(transactions, oldState, newState) {
      if (!oldState.selection.empty || !newState.selection.empty) return null
      if (newState.storedMarks !== null) return null

      const anyDocChanged = transactions.some((tr) => tr.docChanged)
      if (!anyDocChanged) return null
      if (
        transactions.some(
          (tr) =>
            Boolean(tr.getMeta(INLINE_MARK_EXIT_META)) ||
            Boolean(tr.getMeta('history$')) ||
            tr.getMeta('uiEvent') === 'paste'
        )
      ) {
        return null
      }

      const oldPos = oldState.selection.from
      const newPos = newState.selection.from
      const $new = newState.selection.$from
      if (!$new.parent.isTextblock) return null

      const beforeMarks = getInlineMarksOfNode($new.nodeBefore)
      if (beforeMarks.length === 0) return null

      const currentMarks = $new.marks()
      if (sameMarkSet(beforeMarks, currentMarks)) return null

      // Typing forward inside an active mark (e.g. `abc|` -> `abcd|` or Ctrl+B then typing)
      if (newPos > oldPos) {
        const oldActive = getActiveInlineMarks(oldState)
        const persisted = beforeMarks.filter((m) => oldActive.some((om) => om.eq(m)))
        if (persisted.length > 0 && !sameMarkSet(persisted, currentMarks)) {
          return newState.tr.setStoredMarks(persisted)
        }
        return null
      }

      // Backspacing inside or right at the end of a mark (e.g. `abc|` -> `ab|`)
      if (newPos < oldPos) {
        const oldBeforeMarks = getInlineMarksOfNode(oldState.selection.$from.nodeBefore)
        const shared = beforeMarks.filter((m) => oldBeforeMarks.some((om) => om.eq(m)))
        if (shared.length > 0 && !sameMarkSet(shared, currentMarks)) {
          return newState.tr.setStoredMarks(shared)
        }
      }

      return null
    },

    props: {
      handleTextInput(view, from, to, text) {
        if (from !== to || text.length !== 1) return false
        const { state } = view
        const active = getActiveInlineMarks(state).filter((m) => Boolean(MARK_SYNTAX[m.type.name]))
        if (active.length === 0) return false

        const $from = state.doc.resolve(from)
        const afterMarks = getInlineMarksOfNode($from.nodeAfter)
        const endingHere = active.filter((m) => !afterMarks.some((am) => am.eq(m)))
        if (endingHere.length === 0) return false

        // 1. Single-char closing delimiter exit (e.g. typing ` at end of `abc|`, or * at end of *abc|*)
        for (const mark of endingHere) {
          const singleDelim = SINGLE_CHAR_CLOSE_DELIM[mark.type.name]
          if (singleDelim && text === singleDelim) {
            // Do not hijack * if strong is also ending here and em is not sole mark
            if (mark.type.name === 'em' && endingHere.some((m) => m.type.name === 'strong')) continue
            if (mark.type.name === 'subscript' && endingHere.some((m) => m.type.name === 'strike')) continue
            const range = findMarkRange(state.doc, from, mark)
            if (range && range.to === from) {
              const remaining = active.filter((m) => !m.eq(mark))
              view.dispatch(state.tr.setStoredMarks(remaining).setMeta(INLINE_MARK_EXIT_META, true))
              return true
            }
          }
        }

        // 2. Double-char closing delimiter exit (typing second * at end of **abc*|** -> exits strong cleanly)
        for (const mark of endingHere) {
          const doubleChar = DOUBLE_CHAR_CLOSE_DELIM[mark.type.name]
          if (doubleChar && text === doubleChar && from > $from.start()) {
            const prevChar = state.doc.textBetween(from - 1, from)
            const range = findMarkRange(state.doc, from, mark)
            if (prevChar === doubleChar && range && range.to === from && range.to - range.from >= 2) {
              const remaining = active.filter((m) => !m.eq(mark))
              const tr = state.tr
                .delete(from - 1, from)
                .setStoredMarks(remaining)
                .setMeta(INLINE_MARK_EXIT_META, true)
              view.dispatch(tr)
              return true
            }
          }
        }

        return false
      },

      handleClick(view, pos, event) {
        const target = event.target as HTMLElement | null
        if (!target) return false
        const markEl = target.closest(INLINE_MARK_TAG_SELECTOR) as HTMLElement | null
        if (!markEl || !view.dom.contains(markEl)) return false

        const rect = markEl.getBoundingClientRect()
        // Only pull caret inside the mark when clicking genuinely inside the element's box (not past its outer edges)
        if (event.clientX <= rect.left + 1 || event.clientX >= rect.right - 1) {
          return false
        }

        const { state } = view
        if (!state.selection.empty) return false
        const $pos = state.doc.resolve(pos)
        if (!$pos.parent.isTextblock) return false
        if (getActiveInlineMarks(state).some((m) => Boolean(MARK_SYNTAX[m.type.name]))) {
          return false
        }

        // If click on a short/boundary mark landed on its exact edge, enter the mark so syntax reveals
        const beforeMarks = getInlineMarksOfNode($pos.nodeBefore)
        const afterMarks = getInlineMarksOfNode($pos.nodeAfter)
        const targetMarks = beforeMarks.length > 0 ? beforeMarks : afterMarks
        if (targetMarks.length > 0) {
          view.dispatch(state.tr.setStoredMarks(targetMarks))
        }
        return false
      },

      decorations(state: EditorState) {
        const decorations: Decoration[] = []
        const { from, empty } = state.selection
        const $from = state.selection.$from

        // 1. Focus mode active top-level block (.md-focus)
        if ($from.depth >= 1) {
          const topStart = $from.before(1)
          const topNode = state.doc.nodeAt(topStart)
          if (topNode) {
            decorations.push(Decoration.node(topStart, topStart + topNode.nodeSize, { class: 'md-focus' }))
          }
        }

        // 2. Reveal heading `# ` syntax on focus when expandSimpleBlock is enabled
        if (getOptions().expandSimpleBlock && $from.parent.type.name === 'heading') {
          const level = Number($from.parent.attrs.level || 1)
          const startPos = $from.start()
          decorations.push(
            Decoration.widget(startPos, () => makeMetaWidget(`${'#'.repeat(level)} `, 'md-before'), { side: -1 })
          )
        }

        // 3. Cursor-inside reveal for inline Markdown marks (strictly active marks only!)
        if (empty) {
          const activeMarks = getActiveInlineMarks(state)
          const seenMarks = new Set<string>()
          for (const mark of activeMarks) {
            const formatter = MARK_SYNTAX[mark.type.name]
            if (!formatter) continue
            const range = findMarkRange(state.doc, from, mark)
            const [openTok, closeTok] = formatter(mark)
            if (range) {
              const key = `${mark.type.name}:${range.from}:${range.to}`
              if (seenMarks.has(key)) continue
              seenMarks.add(key)

              decorations.push(Decoration.inline(range.from, range.to, { class: 'md-expand' }))
              decorations.push(
                Decoration.widget(range.from, () => makeMetaWidget(openTok, 'md-before'), { side: -1 })
              )
              decorations.push(
                Decoration.widget(range.to, () => makeMetaWidget(closeTok, 'md-after'), { side: 1 })
              )
            } else {
              // Empty stored mark (e.g. right after pressing Ctrl+B / Ctrl+I before typing text)
              const key = `${mark.type.name}:empty:${from}`
              if (seenMarks.has(key)) continue
              seenMarks.add(key)
              decorations.push(Decoration.widget(from, () => makeMetaWidget(openTok, 'md-before'), { side: -1 }))
              decorations.push(Decoration.widget(from, () => makeMetaWidget(closeTok, 'md-after'), { side: 1 }))
            }
          }
        }

        // 4. Standalone image paragraphs (.md-image-paragraph) so centered/aligned layout stays rock-solid
        // Suppress side caret decorations whenever focus is actively inside an image's own top/bottom edit inputs
        const activeInsideImage =
          typeof document !== 'undefined' && Boolean(document.activeElement?.closest?.('.md-image'))
        const caretBeforeImage = !activeInsideImage && empty && $from.nodeAfter?.type.name === 'image'
        const caretAfterImage = !activeInsideImage && empty && $from.nodeBefore?.type.name === 'image'
        const showCustomLeftCaret = caretBeforeImage && !$from.nodeBefore?.isText
        const showCustomRightCaret = caretAfterImage && !$from.nodeAfter?.isText && !showCustomLeftCaret
        const hideNativeCaretBlockStart =
          (showCustomLeftCaret || showCustomRightCaret) && $from.parent.isTextblock ? $from.before() : -1

        state.doc.descendants((node, pos) => {
          if (node.type.name === 'paragraph' && node.childCount === 1 && node.firstChild?.type.name === 'image') {
            const align = String(node.firstChild.attrs.align || 'center')
            const cls =
              pos === hideNativeCaretBlockStart ? 'md-image-paragraph md-image-hide-native-caret' : 'md-image-paragraph'
            decorations.push(
              Decoration.node(pos, pos + node.nodeSize, {
                class: cls,
                'data-align': align
              })
            )
            return false
          }
          return true
        })

        // Also hide Chromium's stretched native caret on inline textblocks when cursor sits on a bare edge of an image
        if (
          hideNativeCaretBlockStart >= 0 &&
          !(
            $from.parent.type.name === 'paragraph' &&
            $from.parent.childCount === 1 &&
            $from.parent.firstChild?.type.name === 'image'
          )
        ) {
          decorations.push(
            Decoration.node($from.before(), $from.after(), { class: 'md-image-hide-native-caret' })
          )
        }

        // 5. Symmetric unobstructed caret guards when cursor sits immediately to the LEFT or RIGHT of an image
        // Uses pure node decorations (+ CSS ::before/::after normal-height caret & spacing) with ZERO widget DOM nodes
        // so typing directly before/after an image never jumps across the non-editable image boundary.
        if (caretBeforeImage) {
          const cls = showCustomLeftCaret
            ? 'md-image-caret-before md-image-caret-show-before'
            : 'md-image-caret-before'
          decorations.push(Decoration.node(from, from + 1, { class: cls }))
        }
        if (caretAfterImage) {
          const cls = showCustomRightCaret
            ? 'md-image-caret-after md-image-caret-show-after'
            : 'md-image-caret-after'
          decorations.push(Decoration.node(from - 1, from, { class: cls }))
        }

        return DecorationSet.create(state.doc, decorations)
      }
    }
  })
}

/**
 * Typora-faithful ephemeral trailing empty paragraph (.unholdable):
 * - Clicking below the last rendered block creates a temporary empty paragraph and focuses it
 *   without dirtying the document.
 * - Typing into it promotes it into a normal permanent paragraph.
 * - Moving cursor away while it is still empty automatically removes it so no stray blank lines remain.
 */
export function createTrailingEmptyLinePlugin(): Plugin<{ active: boolean }> {
  return new Plugin<{ active: boolean }>({
    key: trailingEmptyLinePluginKey,
    state: {
      init() {
        return { active: false }
      },
      apply(tr, prev, _oldState, newState) {
        const meta = tr.getMeta(trailingEmptyLinePluginKey) as { active: boolean } | undefined
        if (meta !== undefined) {
          return { active: Boolean(meta.active) }
        }
        if (!prev.active) return prev
        if (newState.doc.childCount <= 1) return { active: false }
        const last = newState.doc.lastChild
        if (!last || last.type.name !== 'paragraph' || last.content.size > 0) {
          // User typed content into the ephemeral line -> promote to permanent paragraph!
          return { active: false }
        }
        return prev
      }
    },
    appendTransaction(transactions, _oldState, newState) {
      const pluginState = trailingEmptyLinePluginKey.getState(newState)
      if (!pluginState?.active) return null
      if (transactions.some((tr) => tr.getMeta(trailingEmptyLinePluginKey) !== undefined)) {
        return null
      }
      if (newState.doc.childCount <= 1) return null
      const last = newState.doc.lastChild
      if (!last || last.type.name !== 'paragraph' || last.content.size > 0) return null

      const lastStart = newState.doc.content.size - last.nodeSize
      // If selection moved strictly outside the untouched trailing empty paragraph -> recycle it cleanly
      if (newState.selection.from < lastStart) {
        const tr = newState.tr
          .delete(lastStart, newState.doc.content.size)
          .setMeta(trailingEmptyLinePluginKey, { active: false })
          .setMeta(EPHEMERAL_NO_DIRTY_META, true)
          .setMeta('addToHistory', false)
        return tr
      }
      return null
    },
    props: {
      decorations(state) {
        const pluginState = trailingEmptyLinePluginKey.getState(state)
        if (!pluginState?.active || state.doc.childCount <= 1) return DecorationSet.empty
        const last = state.doc.lastChild
        if (!last || last.type.name !== 'paragraph' || last.content.size > 0) return DecorationSet.empty
        const lastStart = state.doc.content.size - last.nodeSize
        return DecorationSet.create(state.doc, [
          Decoration.node(lastStart, state.doc.content.size, { class: 'unholdable' })
        ])
      }
    }
  })
}

export function findMatchesInDoc(
  doc: PMNode,
  params: { query: string; caseSensitive: boolean; wholeWord: boolean; useRegexp: boolean }
): Array<{ from: number; to: number }> {
  if (!params.query) return []
  let regex: RegExp
  try {
    const raw = params.useRegexp ? params.query : params.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pat = params.wholeWord ? `\\b${raw}\\b` : raw
    regex = new RegExp(pat, params.caseSensitive ? 'g' : 'gi')
  } catch {
    return []
  }

  const matches: Array<{ from: number; to: number }> = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return
    const text = node.textBetween(0, node.content.size, '\n', '\ufffc')
    regex.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = regex.exec(text)) !== null) {
      if (m[0].length === 0) {
        regex.lastIndex += 1
        continue
      }
      matches.push({ from: pos + 1 + m.index, to: pos + 1 + m.index + m[0].length })
      if (matches.length >= 2000) break
    }
  })
  return matches
}

export function createSearchPlugin(): Plugin<SearchQueryState> {
  return new Plugin<SearchQueryState>({
    key: searchPluginKey,
    state: {
      init(): SearchQueryState {
        return { query: '', caseSensitive: false, wholeWord: false, useRegexp: false, activeIndex: 0, matches: [] }
      },
      apply(tr, prev, _oldState, newState): SearchQueryState {
        const meta = tr.getMeta(searchPluginKey) as Partial<SearchQueryState> | undefined
        if (meta) {
          const merged = { ...prev, ...meta }
          const matches = findMatchesInDoc(newState.doc, merged)
          const activeIndex = matches.length > 0 ? Math.max(0, Math.min(merged.activeIndex, matches.length - 1)) : 0
          return { ...merged, matches, activeIndex }
        }
        if (tr.docChanged && prev.query) {
          const matches = findMatchesInDoc(newState.doc, prev)
          const activeIndex = matches.length > 0 ? Math.min(prev.activeIndex, matches.length - 1) : 0
          return { ...prev, matches, activeIndex }
        }
        return prev
      }
    },
    props: {
      decorations(state) {
        const s = searchPluginKey.getState(state)
        if (!s || s.matches.length === 0) return DecorationSet.empty
        const decos = s.matches.map((m, idx) =>
          Decoration.inline(m.from, m.to, {
            class: idx === s.activeIndex ? 'search-match-highlight search-match-active' : 'search-match-highlight'
          })
        )
        return DecorationSet.create(state.doc, decos)
      }
    }
  })
}

const LINE_GAP_IGNORE_SELECTOR =
  'input, textarea, button, select, a[href], .cm-editor, .md-image, .md-image-paragraph, .md-fences, .md-math-block, .md-diagram-block, .md-html-block, .md-meta-block, .md-toc, .md-rawblock-panel, .table-floating-toolbar, .task-checkbox-wrap'

const LINE_GAP_NON_TEXT_BLOCK_SELECTOR =
  '.md-fences, .md-math-block, .md-diagram-block, .md-html-block, .md-meta-block, .md-toc, .md-image-paragraph, table, hr'

/**
 * Pure helper: given a click Y coordinate and candidate textblock rects, finds the vertically
 * closest textblock when the click falls inside an inter-block vertical margin gap.
 * Returns null if the click is already vertically inside a textblock or exceeds maxGapPx.
 */
export function findNearestTextblockRectForGapClick(
  clickX: number,
  clickY: number,
  rects: Array<{ left: number; right: number; top: number; bottom: number }>,
  maxGapPx = 40
): { index: number; rect: { left: number; right: number; top: number; bottom: number } } | null {
  let bestIdx = -1
  let bestVDist = Infinity
  let bestHDist = Infinity

  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]
    if (r.bottom <= r.top) continue
    if (clickY >= r.top && clickY <= r.bottom) {
      // Already vertically inside a textblock -> let ProseMirror handle natively
      return null
    }
    const vDist = clickY < r.top ? r.top - clickY : clickY - r.bottom
    if (vDist > maxGapPx) continue
    const hDist = clickX < r.left ? r.left - clickX : clickX > r.right ? clickX - r.right : 0
    if (vDist < bestVDist - 0.5 || (Math.abs(vDist - bestVDist) <= 0.5 && hDist < bestHDist)) {
      bestVDist = vDist
      bestHDist = hDist
      bestIdx = i
    }
  }

  return bestIdx >= 0 ? { index: bestIdx, rect: rects[bestIdx] } : null
}

export const LINE_GAP_DRAG_THRESHOLD_PX = 14

/**
 * Pure helper: requires deliberate pointer travel beyond the click-jitter deadzone
 * before a mousedown inside an inter-line gap transitions into drag-selection.
 */
export function shouldStartLineGapDrag(
  startX: number,
  startY: number,
  curX: number,
  curY: number,
  thresholdPx = LINE_GAP_DRAG_THRESHOLD_PX
): boolean {
  return Math.hypot(curX - startX, curY - startY) >= thresholdPx
}

function collectVisibleTextblockRects(view: EditorView): Array<{ left: number; right: number; top: number; bottom: number }> {
  const textblocks = Array.from(view.dom.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6')).filter((el) => {
    if (el.classList.contains('md-image-paragraph')) return false
    if (el.closest('.cm-editor, .md-rawblock, .md-meta-block, .md-image')) return false
    const r = el.getBoundingClientRect()
    return r.height > 0 && r.width > 0
  })
  return textblocks.map((el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
  })
}

function resolveProjectedGapPos(
  view: EditorView,
  clientX: number,
  clientY: number,
  rects: Array<{ left: number; right: number; top: number; bottom: number }>
): { pos: number; inside: number } | null {
  const nearest = findNearestTextblockRectForGapClick(clientX, clientY, rects)
  if (!nearest) {
    return view.posAtCoords({ left: clientX, top: clientY })
  }
  const r = nearest.rect
  const midY = (r.top + r.bottom) / 2
  const projectedY = clientY < r.top ? Math.min(r.top + 4, midY) : Math.max(r.bottom - 4, midY)
  const projectedX = Math.max(r.left + 1, Math.min(r.right - 1, clientX))
  return view.posAtCoords({ left: projectedX, top: projectedY })
}

/**
 * Fixes ProseMirror's vertical margin dead-zone jump-to-line-start behavior:
 * Clicking in the vertical CSS margin gap between two rendered lines projects cleanly onto
 * the nearest textblock at the EXACT same horizontal X coordinate (preserving column),
 * requires a deliberate drag deadzone (LINE_GAP_DRAG_THRESHOLD_PX) before starting drag-selection,
 * and projects gap coordinates during drag so micro-jitter never accidentally highlights a whole line.
 */
export function createLineGapClickPlugin(): Plugin {
  return new Plugin({
    props: {
      handleDOMEvents: {
        mousedown(view: EditorView, evt: MouseEvent) {
          if (evt.button !== 0 || evt.shiftKey || evt.ctrlKey || evt.metaKey || evt.altKey || evt.detail > 1) {
            return false
          }
          if (!view.editable) return false
          const target = evt.target as HTMLElement | null
          if (!target || target.closest(LINE_GAP_IGNORE_SELECTOR)) return false

          // Strictly below the last block belongs to the .unholdable trailing-empty-line canvas handler
          const lastChildEl = view.dom.lastElementChild as HTMLElement | null
          if (lastChildEl && evt.clientY > lastChildEl.getBoundingClientRect().bottom) {
            return false
          }

          // Do not project across atomic non-text blocks (code fences, tables, math, diagrams, images, hr)
          const nonTextBlocks = view.dom.querySelectorAll<HTMLElement>(LINE_GAP_NON_TEXT_BLOCK_SELECTOR)
          for (const el of Array.from(nonTextBlocks)) {
            const r = el.getBoundingClientRect()
            if (r.height > 0 && evt.clientY >= r.top && evt.clientY <= r.bottom) {
              return false
            }
          }

          const rects = collectVisibleTextblockRects(view)
          if (rects.length === 0) return false

          const nearest = findNearestTextblockRectForGapClick(evt.clientX, evt.clientY, rects)
          if (!nearest) return false

          const r = nearest.rect
          const midY = (r.top + r.bottom) / 2
          const projectedY = evt.clientY < r.top ? Math.min(r.top + 4, midY) : Math.max(r.bottom - 4, midY)
          const projectedX = Math.max(r.left + 1, Math.min(r.right - 1, evt.clientX))
          const hit = view.posAtCoords({ left: projectedX, top: projectedY })
          if (!hit) return false

          const $pos = view.state.doc.resolve(hit.pos)
          if (!$pos.parent.isTextblock) return false

          evt.preventDefault()
          const anchorPos = hit.pos
          const startX = evt.clientX
          const startY = evt.clientY
          let dragging = false

          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchorPos)).scrollIntoView())
          view.focus()

          // Require deliberate drag distance before starting selection & project gap coords during drag
          const onMouseMove = (moveEvt: MouseEvent): void => {
            if ((moveEvt.buttons & 1) === 0) {
              cleanup()
              return
            }
            if (!dragging) {
              if (!shouldStartLineGapDrag(startX, startY, moveEvt.clientX, moveEvt.clientY)) {
                return
              }
              dragging = true
            }
            const curRects = collectVisibleTextblockRects(view)
            const moveHit = resolveProjectedGapPos(view, moveEvt.clientX, moveEvt.clientY, curRects)
            if (!moveHit) return
            const safeAnchor = Math.min(anchorPos, view.state.doc.content.size)
            const safeHead = Math.min(moveHit.pos, view.state.doc.content.size)
            if (safeHead !== view.state.selection.head || safeAnchor !== view.state.selection.anchor) {
              view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, safeAnchor, safeHead)))
            }
          }
          const cleanup = (): void => {
            window.removeEventListener('mousemove', onMouseMove)
            window.removeEventListener('mouseup', cleanup)
            window.removeEventListener('blur', cleanup)
          }
          window.addEventListener('mousemove', onMouseMove)
          window.addEventListener('mouseup', cleanup)
          window.addEventListener('blur', cleanup)
          return true
        }
      }
    }
  })
}

/**
 * Custom WYSIWYG Caret Overlay Plugin:
 * Draws a crisp 2px rounded theme-primary-blue blinking bar caret across all rendered WYSIWYG text
 * (matching the image-edge caret style), while automatically yielding to the native caret during
 * IME composition, range selections, blur, or bare image-edge carets (handled by ::before/::after).
 */
export function createCustomCaretPlugin(): Plugin {
  return new Plugin({
    view(editorView: EditorView) {
      const host = (editorView.dom.closest('#write') as HTMLElement | null) || editorView.dom.parentElement
      if (!host) return {}

      const caretEl = document.createElement('div')
      caretEl.className = 'markora-wysiwyg-caret'
      caretEl.setAttribute('aria-hidden', 'true')
      caretEl.setAttribute('data-testid', 'wysiwyg-custom-caret')
      caretEl.style.display = 'none'
      host.appendChild(caretEl)

      let composing = false
      let destroyed = false
      let rafId = 0
      let lastPos = -1
      let blinkResetTimer = 0

      const hide = (): void => {
        editorView.dom.classList.remove('markora-custom-caret-active')
        caretEl.style.display = 'none'
      }

      const syncCaret = (): void => {
        if (destroyed) return
        if (!editorView.editable || !editorView.hasFocus() || composing || editorView.composing) {
          hide()
          return
        }
        const { selection } = editorView.state
        if (!selection.empty || !(selection instanceof TextSelection)) {
          hide()
          return
        }
        const { from, $from } = selection
        // Bare left/right edge of an image already renders the identical 2px rounded primary caret via ::before/::after
        const caretBeforeImage = $from.nodeAfter?.type.name === 'image'
        const caretAfterImage = $from.nodeBefore?.type.name === 'image'
        const isBareImageEdge =
          (caretBeforeImage && !$from.nodeBefore?.isText) || (caretAfterImage && !$from.nodeAfter?.isText)
        if (isBareImageEdge) {
          hide()
          return
        }

        let coords: { left: number; right: number; top: number; bottom: number }
        try {
          coords = editorView.coordsAtPos(from)
        } catch {
          hide()
          return
        }

        if (!Number.isFinite(coords.left) || !Number.isFinite(coords.top) || coords.bottom <= coords.top) {
          hide()
          return
        }

        const hostRect = host.getBoundingClientRect()
        const rawHeight = coords.bottom - coords.top
        const height = Math.max(15, Math.min(rawHeight > 60 ? 22 : rawHeight, 56))
        const left = Math.round(coords.left - hostRect.left)
        const top = Math.round(coords.top - hostRect.top + (rawHeight > 60 ? (rawHeight - height) / 2 : 0))

        editorView.dom.classList.add('markora-custom-caret-active')
        caretEl.style.display = 'block'
        caretEl.style.height = `${Math.round(height)}px`
        caretEl.style.transform = `translate3d(${left}px, ${top}px, 0)`

        if (from !== lastPos) {
          lastPos = from
          caretEl.classList.remove('is-blinking')
          window.clearTimeout(blinkResetTimer)
          blinkResetTimer = window.setTimeout(() => {
            if (!destroyed) caretEl.classList.add('is-blinking')
          }, 320)
        } else if (!caretEl.classList.contains('is-blinking') && !blinkResetTimer) {
          caretEl.classList.add('is-blinking')
        }
      }

      const scheduleSync = (): void => {
        if (destroyed) return
        if (rafId) window.cancelAnimationFrame(rafId)
        rafId = window.requestAnimationFrame(() => {
          rafId = 0
          syncCaret()
        })
      }

      const onFocus = (): void => {
        lastPos = -1
        scheduleSync()
      }
      const onBlur = (): void => {
        hide()
      }
      const onCompositionStart = (): void => {
        composing = true
        hide()
      }
      const onCompositionEnd = (): void => {
        composing = false
        lastPos = -1
        scheduleSync()
      }
      const onResize = (): void => {
        scheduleSync()
      }
      const onLayoutChange = (): void => {
        scheduleSync()
      }
      const resizeObserver =
        typeof ResizeObserver !== 'undefined'
          ? new ResizeObserver(() => {
              scheduleSync()
            })
          : null

      editorView.dom.addEventListener('focus', onFocus)
      editorView.dom.addEventListener('blur', onBlur)
      editorView.dom.addEventListener('compositionstart', onCompositionStart)
      editorView.dom.addEventListener('compositionend', onCompositionEnd)
      window.addEventListener('resize', onResize)
      window.addEventListener('markora-layout-change', onLayoutChange)
      resizeObserver?.observe(editorView.dom)
      scheduleSync()

      return {
        update() {
          scheduleSync()
        },
        destroy() {
          destroyed = true
          if (rafId) window.cancelAnimationFrame(rafId)
          window.clearTimeout(blinkResetTimer)
          resizeObserver?.disconnect()
          editorView.dom.removeEventListener('focus', onFocus)
          editorView.dom.removeEventListener('blur', onBlur)
          editorView.dom.removeEventListener('compositionstart', onCompositionStart)
          editorView.dom.removeEventListener('compositionend', onCompositionEnd)
          window.removeEventListener('resize', onResize)
          window.removeEventListener('markora-layout-change', onLayoutChange)
          editorView.dom.classList.remove('markora-custom-caret-active')
          caretEl.remove()
        }
      }
    }
  })
}
