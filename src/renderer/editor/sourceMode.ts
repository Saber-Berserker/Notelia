import { EditorState, Compartment, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, lineNumbers, highlightActiveLine, drawSelection, keymap, type DecorationSet } from '@codemirror/view'
import {
  defaultKeymap,
  deleteLine,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  indentWithTab,
  moveLineDown,
  moveLineUp,
  redo,
  selectLine,
  undo
} from '@codemirror/commands'
import { defaultHighlightStyle, syntaxHighlighting, bracketMatching } from '@codemirror/language'
import { markdown } from '@codemirror/lang-markdown'
import { oneDark } from '@codemirror/theme-one-dark'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import type { SourceCursorPos } from './markdown/sourceCursorSync'

export interface SourceSearchParams {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  useRegexp: boolean
  step?: number
  preserveIndex?: boolean
}

interface SourceSearchState {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  useRegexp: boolean
  activeIndex: number
  matches: Array<{ from: number; to: number }>
  decorations: DecorationSet
}

const setSourceSearchEffect = StateEffect.define<Partial<SourceSearchState> & { recompute?: boolean }>()

function findSourceMatches(
  text: string,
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
  let m: RegExpExecArray | null
  while ((m = regex.exec(text)) !== null) {
    if (m[0].length === 0) {
      regex.lastIndex += 1
      continue
    }
    matches.push({ from: m.index, to: m.index + m[0].length })
    if (matches.length >= 2000) break
  }
  return matches
}

function buildSourceSearchDecos(matches: Array<{ from: number; to: number }>, activeIndex: number): DecorationSet {
  if (matches.length === 0) return Decoration.none
  const builder = new RangeSetBuilder<Decoration>()
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]
    builder.add(
      m.from,
      m.to,
      Decoration.mark({
        class: i === activeIndex ? 'search-match-highlight search-match-active' : 'search-match-highlight'
      })
    )
  }
  return builder.finish()
}

const sourceSearchField = StateField.define<SourceSearchState>({
  create() {
    return {
      query: '',
      caseSensitive: false,
      wholeWord: false,
      useRegexp: false,
      activeIndex: 0,
      matches: [],
      decorations: Decoration.none
    }
  },
  update(prev, tr) {
    let next = prev
    let hasEffect = false
    for (const e of tr.effects) {
      if (e.is(setSourceSearchEffect)) {
        hasEffect = true
        const merged = { ...next, ...e.value }
        const matches = findSourceMatches(tr.state.doc.toString(), merged)
        const activeIndex = matches.length > 0 ? Math.max(0, Math.min(merged.activeIndex, matches.length - 1)) : 0
        next = {
          ...merged,
          matches,
          activeIndex,
          decorations: buildSourceSearchDecos(matches, activeIndex)
        }
      }
    }
    if (!hasEffect && tr.docChanged && prev.query) {
      const matches = findSourceMatches(tr.state.doc.toString(), prev)
      const activeIndex = matches.length > 0 ? Math.min(prev.activeIndex, matches.length - 1) : 0
      return {
        ...prev,
        matches,
        activeIndex,
        decorations: buildSourceSearchDecos(matches, activeIndex)
      }
    }
    return next
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations)
})

export interface SourceEditorHandle {
  view: EditorView
  setValue: (text: string) => void
  getValue: () => string
  getSelectedText: () => string
  getCursor: () => SourceCursorPos
  getCursorViewportOffsetY: () => number | null
  setCursor: (cursor: SourceCursorPos, viewportOffsetY?: number, smooth?: boolean) => void
  setDark: (isDark: boolean) => void
  setReadonly: (readonly: boolean) => void
  updateSearch: (params: SourceSearchParams) => { total: number; current: number }
  replaceSearchMatch: (replacement: string, all: boolean) => number
  clearSearch: () => void
  execAction: (
    action:
      | 'move-up'
      | 'move-down'
      | 'select-line'
      | 'select-word'
      | 'delete-block'
      | 'indent'
      | 'outdent'
      | 'link'
      | 'undo'
      | 'redo',
    payload?: string
  ) => boolean
  focus: () => void
  destroy: () => void
}

function clampSourceCursorToOffset(doc: EditorState['doc'], cursor: SourceCursorPos): number {
  const lineNum = Math.max(1, Math.min(cursor.line, doc.lines))
  const lineObj = doc.line(lineNum)
  const col = Math.max(0, Math.min(cursor.col, lineObj.length))
  return lineObj.from + col
}

const sourceModeBaseKeymap = defaultKeymap.filter((b) => b.key !== 'Mod-/')

export function mountSourceModeEditor(
  parent: HTMLElement,
  initialText: string,
  isDark: boolean,
  onChange: (nextText: string) => void,
  initialCursor?: SourceCursorPos,
  initialViewportOffsetY?: number,
  getLineWiseCopyCut: () => boolean = () => false,
  initialReadonly = false
): SourceEditorHandle {
  const themeCompartment = new Compartment()
  const readonlyCompartment = new Compartment()
  let suppress = false
  let lastKnownOffsetY: number | null =
    typeof initialViewportOffsetY === 'number' && Number.isFinite(initialViewportOffsetY)
      ? initialViewportOffsetY
      : null

  const refreshKnownOffsetY = (cmView: EditorView): void => {
    const scrollerRect = cmView.scrollDOM.getBoundingClientRect()
    if (scrollerRect.height <= 0) return
    const head = cmView.state.selection.main.head
    const coords = cmView.coordsAtPos(head)
    if (coords && coords.bottom > coords.top) {
      lastKnownOffsetY = coords.top - scrollerRect.top
    }
  }

  const initState = EditorState.create({
    doc: initialText,
    extensions: [
      lineNumbers(),
      highlightActiveLine(),
      drawSelection(),
      history(),
      bracketMatching(),
      highlightSelectionMatches(),
      sourceSearchField,
      readonlyCompartment.of(
        initialReadonly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []
      ),
      markdown(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      EditorView.lineWrapping,
      themeCompartment.of(isDark ? oneDark : []),
      EditorView.domEventHandlers({
        copy(evt, cmView) {
          if (cmView.state.selection.main.empty && !getLineWiseCopyCut()) {
            evt.preventDefault()
            return true
          }
          return false
        },
        cut(evt, cmView) {
          if (cmView.state.selection.main.empty && !getLineWiseCopyCut()) {
            evt.preventDefault()
            return true
          }
          return false
        }
      }),
      keymap.of([...sourceModeBaseKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !suppress) {
          onChange(update.state.doc.toString())
        }
        if (update.selectionSet || update.docChanged || update.geometryChanged) {
          refreshKnownOffsetY(update.view)
        }
      })
    ]
  })

  const view = new EditorView({
    parent,
    state: initState
  })

  const onScroll = (): void => {
    refreshKnownOffsetY(view)
  }
  view.scrollDOM.addEventListener('scroll', onScroll, { passive: true })

  const alignPosToViewportOffsetY = (pos: number, desiredOffsetY: number, smooth = false): void => {
    view.requestMeasure({
      read() {
        const coords = view.coordsAtPos(pos)
        const scrollerRect = view.scrollDOM.getBoundingClientRect()
        if (!coords || scrollerRect.height <= 0) return null
        const curOffsetY = coords.top - scrollerRect.top
        return Math.max(0, view.scrollDOM.scrollTop + (curOffsetY - desiredOffsetY))
      },
      write(targetScrollTop) {
        if (targetScrollTop !== null && Number.isFinite(targetScrollTop)) {
          if (smooth && typeof view.scrollDOM.scrollTo === 'function') {
            view.scrollDOM.scrollTo({ top: targetScrollTop, behavior: 'smooth' })
          } else {
            view.scrollDOM.scrollTop = targetScrollTop
          }
          refreshKnownOffsetY(view)
        }
      }
    })
  }

  const applyCursor = (cursor: SourceCursorPos, viewportOffsetY?: number, smooth = false): void => {
    const pos = clampSourceCursorToOffset(view.state.doc, cursor)
    if (typeof viewportOffsetY === 'number' && Number.isFinite(viewportOffsetY)) {
      // Jump selection without conflicting center scroll, then align cleanly to desiredOffsetY
      view.dispatch({
        selection: { anchor: pos }
      })
      lastKnownOffsetY = viewportOffsetY
      alignPosToViewportOffsetY(pos, viewportOffsetY, smooth)
    } else {
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'center' })
      })
      refreshKnownOffsetY(view)
    }
  }

  if (initialCursor) {
    applyCursor(initialCursor, initialViewportOffsetY)
  }

  return {
    view,
    setValue(text: string) {
      const cur = view.state.doc.toString()
      if (cur === text) return
      suppress = true
      try {
        view.dispatch({ changes: { from: 0, to: cur.length, insert: text } })
      } finally {
        suppress = false
      }
    },
    getValue() {
      return view.state.doc.toString()
    },
    getSelectedText() {
      const sel = view.state.selection.main
      return sel.empty ? '' : view.state.sliceDoc(sel.from, sel.to)
    },
    getCursor(): SourceCursorPos {
      const head = view.state.selection.main.head
      const lineObj = view.state.doc.lineAt(head)
      return {
        line: lineObj.number,
        col: head - lineObj.from
      }
    },
    getCursorViewportOffsetY(): number | null {
      refreshKnownOffsetY(view)
      return lastKnownOffsetY
    },
    setCursor(cursor: SourceCursorPos, viewportOffsetY?: number, smooth?: boolean) {
      applyCursor(cursor, viewportOffsetY, Boolean(smooth))
    },
    setDark(nextDark: boolean) {
      view.dispatch({
        effects: themeCompartment.reconfigure(nextDark ? oneDark : [])
      })
    },
    setReadonly(nextReadonly: boolean) {
      view.dispatch({
        effects: readonlyCompartment.reconfigure(
          nextReadonly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []
        )
      })
    },
    updateSearch(params: SourceSearchParams) {
      const cur = view.state.field(sourceSearchField)
      const prevLen = cur.matches.length
      const nextIdx =
        params.step !== undefined && prevLen > 0
          ? (cur.activeIndex + params.step + prevLen) % prevLen
          : params.preserveIndex
            ? cur.activeIndex
            : 0
      view.dispatch({
        effects: setSourceSearchEffect.of({
          query: params.query,
          caseSensitive: params.caseSensitive,
          wholeWord: params.wholeWord,
          useRegexp: params.useRegexp,
          activeIndex: nextIdx
        })
      })
      const updated = view.state.field(sourceSearchField)
      if (updated.matches.length > 0) {
        const active = updated.matches[updated.activeIndex]
        view.dispatch({
          selection: { anchor: active.from, head: active.to },
          effects: EditorView.scrollIntoView(active.from, { y: 'center' })
        })
        return { total: updated.matches.length, current: updated.activeIndex + 1 }
      }
      return { total: 0, current: 0 }
    },
    replaceSearchMatch(replacement: string, all: boolean) {
      if (view.state.readOnly) return 0
      const st = view.state.field(sourceSearchField)
      if (st.matches.length === 0) return 0
      if (all) {
        const changes = st.matches.map((m) => ({ from: m.from, to: m.to, insert: replacement }))
        view.dispatch({ changes })
        return st.matches.length
      }
      const m = st.matches[st.activeIndex]
      if (!m) return 0
      view.dispatch({
        changes: { from: m.from, to: m.to, insert: replacement },
        selection: { anchor: m.from + replacement.length }
      })
      return 1
    },
    clearSearch() {
      view.dispatch({ effects: setSourceSearchEffect.of({ query: '', activeIndex: 0 }) })
    },
    execAction(action, payload) {
      if (action === 'undo') return undo(view)
      if (action === 'redo') return redo(view)
      if (action === 'move-up') return moveLineUp(view)
      if (action === 'move-down') return moveLineDown(view)
      if (action === 'select-line') return selectLine(view)
      if (action === 'delete-block') return deleteLine(view)
      if (action === 'indent') return indentMore(view)
      if (action === 'outdent') return indentLess(view)
      if (action === 'select-word') {
        const head = view.state.selection.main.head
        const range = view.state.wordAt(head)
        if (!range) return false
        view.dispatch({ selection: { anchor: range.from, head: range.to } })
        return true
      }
      if (action === 'link') {
        const sel = view.state.selection.main
        const clip = (payload || '').trim()
        const validUrl = /^(?:https?:\/\/|mailto:|ftp:\/\/|file:\/\/|www\.)\S+$/i.test(clip)
          ? clip.startsWith('www.')
            ? `https://${clip}`
            : clip
          : ''
        const selected = view.state.sliceDoc(sel.from, sel.to)
        const insert = `[${selected}](${validUrl})`
        const caret = selected
          ? validUrl
            ? sel.from + insert.length
            : sel.from + selected.length + 3
          : sel.from + 1
        view.dispatch({
          changes: { from: sel.from, to: sel.to, insert },
          selection: { anchor: caret }
        })
        view.focus()
        return true
      }
      return false
    },
    focus() {
      view.focus()
    },
    destroy() {
      view.scrollDOM.removeEventListener('scroll', onScroll)
      view.destroy()
    }
  }
}
