import { EditorState, Compartment } from '@codemirror/state'
import { EditorView, lineNumbers, highlightActiveLine, drawSelection, keymap } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { defaultHighlightStyle, syntaxHighlighting, bracketMatching } from '@codemirror/language'
import { markdown } from '@codemirror/lang-markdown'
import { oneDark } from '@codemirror/theme-one-dark'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import type { SourceCursorPos } from './markdown/sourceCursorSync'

export interface SourceEditorHandle {
  view: EditorView
  setValue: (text: string) => void
  getValue: () => string
  getCursor: () => SourceCursorPos
  getCursorViewportOffsetY: () => number | null
  setCursor: (cursor: SourceCursorPos, viewportOffsetY?: number) => void
  setDark: (isDark: boolean) => void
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
  getLineWiseCopyCut: () => boolean = () => false
): SourceEditorHandle {
  const themeCompartment = new Compartment()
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

  const alignPosToViewportOffsetY = (pos: number, desiredOffsetY: number): void => {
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
          view.scrollDOM.scrollTop = targetScrollTop
          refreshKnownOffsetY(view)
        }
      }
    })
  }

  const applyCursor = (cursor: SourceCursorPos, viewportOffsetY?: number): void => {
    const pos = clampSourceCursorToOffset(view.state.doc, cursor)
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' })
    })
    if (typeof viewportOffsetY === 'number' && Number.isFinite(viewportOffsetY)) {
      lastKnownOffsetY = viewportOffsetY
      alignPosToViewportOffsetY(pos, viewportOffsetY)
    } else {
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
    setCursor(cursor: SourceCursorPos, viewportOffsetY?: number) {
      applyCursor(cursor, viewportOffsetY)
    },
    setDark(nextDark: boolean) {
      view.dispatch({
        effects: themeCompartment.reconfigure(nextDark ? oneDark : [])
      })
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
