import { EditorView as PMView, type NodeView } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'
import { AllSelection, Selection, TextSelection } from 'prosemirror-state'
import type { AppSettings } from '@shared/types'
import type { CodeBlockSearchParams, CodeLangSuggestion, MountedCodeMirrorBlock } from './codeBlockCmRuntime'

type CodeBlockRuntimeModule = typeof import('./codeBlockCmRuntime')

let runtimeModule: CodeBlockRuntimeModule | null = null
let runtimePromise: Promise<CodeBlockRuntimeModule> | null = null

function loadCodeBlockRuntime(): Promise<CodeBlockRuntimeModule> {
  if (runtimeModule) return Promise.resolve(runtimeModule)
  if (!runtimePromise) {
    runtimePromise = import('./codeBlockCmRuntime').then((mod) => {
      runtimeModule = mod
      return mod
    })
  }
  return runtimePromise
}

/** Politely prefetches the CodeMirror 6 runtime after first paint so creating a code block feels instantaneous. */
export function prefetchCodeBlockRuntime(): void {
  void loadCodeBlockRuntime()
}

const activeCodeViews = new Set<CodeBlockNodeView>()

/** Live-reconfigures all mounted CodeMirror 6 code blocks when user switches light/dark theme or fence settings. */
export function refreshAllCodeBlockThemes(isDark: boolean, settings?: AppSettings): void {
  for (const view of activeCodeViews) {
    view.syncAppearance(isDark, settings)
  }
}

/** Live-reconfigures read-only state across all mounted CodeMirror 6 code blocks. */
export function refreshAllCodeBlockReadonly(readonly: boolean): void {
  for (const view of activeCodeViews) {
    view.setReadonly(readonly)
  }
}

/** Syncs WYSIWYG Find highlights into all mounted CodeMirror 6 code blocks. */
export function setAllCodeBlockSearchHighlights(params: CodeBlockSearchParams | null): void {
  for (const view of activeCodeViews) {
    view.setSearchHighlight(params)
  }
}

/** Returns the exact ProseMirror doc position if focus is currently inside any CodeMirror 6 code block. */
export function getFocusedCodeBlockPmPos(): number | null {
  for (const view of activeCodeViews) {
    const pos = view.getFocusedPmPos()
    if (pos !== null) return pos
  }
  return null
}

/** Returns the viewport clientY top of the active cursor inside a focused WYSIWYG code block, if any. */
export function getFocusedCodeBlockCursorViewportTop(): number | null {
  for (const view of activeCodeViews) {
    const top = view.getFocusedCursorViewportTop()
    if (top !== null) return top
  }
  return null
}

/**
 * Handles 2-stage Ctrl+A when focus is inside a WYSIWYG CodeMirror fenced code block:
 * - 1st Ctrl+A selects all lines inside that code block
 * - 2nd Ctrl+A (when all lines are already selected) escalates to full-document AllSelection in ProseMirror.
 */
export function handleFocusedCodeBlockSelectAll(): boolean {
  for (const view of activeCodeViews) {
    if (view.handleSelectAllCommand()) return true
  }
  return false
}

/**
 * Routes editor line/block actions (`move-up`, `move-down`, `select-line`, `select-word`, `delete-block`, `indent`, `outdent`)
 * into whichever WYSIWYG CodeMirror 6 code block currently owns keyboard focus.
 */
export function handleFocusedCodeBlockAction(
  action: 'move-up' | 'move-down' | 'select-line' | 'select-word' | 'delete-block' | 'indent' | 'outdent' | 'undo' | 'redo'
): boolean {
  for (const view of activeCodeViews) {
    if (view.handleCodeAction(action)) return true
  }
  return false
}

const FALLBACK_LANG_SUGGESTIONS: CodeLangSuggestion[] = [
  { id: 'javascript', label: 'JavaScript' },
  { id: 'typescript', label: 'TypeScript' },
  { id: 'python', label: 'Python' },
  { id: 'bash', label: 'Bash / Shell' },
  { id: 'json', label: 'JSON' },
  { id: 'html', label: 'HTML' },
  { id: 'css', label: 'CSS' },
  { id: 'sql', label: 'SQL' },
  { id: 'java', label: 'Java' },
  { id: 'cpp', label: 'C++' },
  { id: 'go', label: 'Go' },
  { id: 'rust', label: 'Rust' },
  { id: 'yaml', label: 'YAML' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'mermaid', label: 'Mermaid Diagram' }
]

export class CodeBlockNodeView implements NodeView {
  dom: HTMLElement
  private node: PMNode
  private readonly view: PMView
  private readonly getPos: () => number | undefined
  private readonly getContext: () => { settings: AppSettings; isDark: boolean }
  private readonly cmHost: HTMLElement
  private readonly fallbackPre: HTMLPreElement
  private readonly langInput: HTMLInputElement
  private readonly langSuggestEl: HTMLElement
  private suggestions: CodeLangSuggestion[] = []
  private activeSuggestIdx = -1
  private cmBlock: MountedCodeMirrorBlock | null = null
  private pendingSelection: { anchor: number; head: number } | null = null
  private pendingFocus = false
  private updating = false
  private destroyed = false

  constructor(
    node: PMNode,
    view: PMView,
    getPos: () => number | undefined,
    getContext: () => { settings: AppSettings; isDark: boolean }
  ) {
    this.node = node
    this.view = view
    this.getPos = getPos
    this.getContext = getContext

    const ctx = getContext()
    const initLang = String(node.attrs.language || '')
    this.dom = document.createElement('div')
    this.dom.className = `md-fences${ctx.settings.showLineNumbersForFence ? ' md-fences-with-lineno' : ''}`
    this.dom.setAttribute('data-lang', initLang)

    this.cmHost = document.createElement('div')
    this.fallbackPre = document.createElement('pre')
    this.fallbackPre.style.margin = '0'
    this.fallbackPre.style.padding = '10px 12px'
    this.fallbackPre.style.fontFamily = 'var(--monospace)'
    this.fallbackPre.style.fontSize = '14px'
    this.fallbackPre.style.lineHeight = '1.55'
    this.fallbackPre.style.whiteSpace = 'pre-wrap'
    this.fallbackPre.textContent = node.textContent || ' '
    this.cmHost.appendChild(this.fallbackPre)
    this.dom.appendChild(this.cmHost)

    const footerBar = document.createElement('div')
    footerBar.className = 'md-fences-lang-bar'

    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.className = 'md-fences-copy-btn'
    copyBtn.textContent = 'Copy'
    copyBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      navigator.clipboard?.writeText(this.node.textContent).catch(() => undefined)
      copyBtn.textContent = 'Copied'
      setTimeout(() => {
        copyBtn.textContent = 'Copy'
      }, 1200)
    })

    const langWrap = document.createElement('div')
    langWrap.className = 'md-fences-lang-wrap'

    this.langInput = document.createElement('input')
    this.langInput.type = 'text'
    this.langInput.className = 'md-fences-lang-input'
    this.langInput.placeholder = 'language'
    this.langInput.autocomplete = 'off'
    this.langInput.spellcheck = false
    this.langInput.value = initLang

    this.langSuggestEl = document.createElement('div')
    this.langSuggestEl.className = 'md-fences-lang-suggest'
    this.langSuggestEl.setAttribute('data-testid', 'code-lang-suggest')
    this.langSuggestEl.style.display = 'none'

    const commitLang = (forcedLang?: string): void => {
      const pos = this.getPos()
      if (pos === undefined) return
      const nextLang = (forcedLang !== undefined ? forcedLang : this.langInput.value).trim()
      this.langInput.value = nextLang
      if (String(this.node.attrs.language || '') !== nextLang) {
        const tr = this.view.state.tr.setNodeMarkup(pos, undefined, {
          ...this.node.attrs,
          language: nextLang
        })
        this.view.dispatch(tr)
      }
      this.dom.setAttribute('data-lang', nextLang)
      this.cmBlock?.applyLanguage(nextLang)
    }

    const hideSuggestions = (): void => {
      this.suggestions = []
      this.activeSuggestIdx = -1
      this.langSuggestEl.style.display = 'none'
      this.langSuggestEl.innerHTML = ''
    }

    const renderSuggestions = (query: string): void => {
      const list = runtimeModule
        ? runtimeModule.suggestCodeMirrorLanguages(query, 10)
        : FALLBACK_LANG_SUGGESTIONS.filter(
            (s) =>
              !query.trim() ||
              s.id.includes(query.trim().toLowerCase()) ||
              s.label.toLowerCase().includes(query.trim().toLowerCase())
          ).slice(0, 10)
      this.suggestions = list
      if (list.length === 0) {
        hideSuggestions()
        return
      }
      this.activeSuggestIdx = Math.max(0, Math.min(this.activeSuggestIdx, list.length - 1))
      this.langSuggestEl.innerHTML = ''
      list.forEach((item, idx) => {
        const opt = document.createElement('div')
        opt.className = `md-fences-lang-option${idx === this.activeSuggestIdx ? ' active' : ''}`
        opt.setAttribute('data-lang-id', item.id)

        const idSpan = document.createElement('span')
        idSpan.className = 'md-fences-lang-option-id'
        idSpan.textContent = item.id
        const labelSpan = document.createElement('span')
        labelSpan.className = 'md-fences-lang-option-label'
        labelSpan.textContent = item.label

        opt.appendChild(idSpan)
        opt.appendChild(labelSpan)
        opt.addEventListener('mousedown', (ev) => {
          ev.preventDefault()
          ev.stopPropagation()
          commitLang(item.id)
          hideSuggestions()
          if (this.cmBlock) this.cmBlock.focus()
          else this.pendingFocus = true
        })
        this.langSuggestEl.appendChild(opt)
      })
      this.langSuggestEl.style.display = 'block'
    }

    const updateActiveOptionDom = (): void => {
      const children = this.langSuggestEl.querySelectorAll('.md-fences-lang-option')
      children.forEach((el, i) => {
        el.classList.toggle('active', i === this.activeSuggestIdx)
        if (i === this.activeSuggestIdx) {
          el.scrollIntoView({ block: 'nearest' })
        }
      })
    }

    this.langInput.addEventListener('focus', () => {
      this.activeSuggestIdx = 0
      renderSuggestions(this.langInput.value)
      if (!runtimeModule) {
        void loadCodeBlockRuntime().then(() => {
          if (!this.destroyed && document.activeElement === this.langInput) {
            renderSuggestions(this.langInput.value)
          }
        })
      }
    })
    this.langInput.addEventListener('input', () => {
      this.activeSuggestIdx = 0
      renderSuggestions(this.langInput.value)
      this.cmBlock?.applyLanguage(this.langInput.value.trim())
    })
    this.langInput.addEventListener('change', () => commitLang())
    this.langInput.addEventListener('blur', () => {
      commitLang()
      hideSuggestions()
    })
    this.langInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && this.suggestions.length > 0) {
        e.preventDefault()
        this.activeSuggestIdx = (this.activeSuggestIdx + 1) % this.suggestions.length
        updateActiveOptionDom()
        return
      }
      if (e.key === 'ArrowUp' && this.suggestions.length > 0) {
        e.preventDefault()
        this.activeSuggestIdx = (this.activeSuggestIdx - 1 + this.suggestions.length) % this.suggestions.length
        updateActiveOptionDom()
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && this.suggestions.length > 0 && this.activeSuggestIdx >= 0) {
        e.preventDefault()
        const picked = this.suggestions[this.activeSuggestIdx]
        commitLang(picked ? picked.id : undefined)
        hideSuggestions()
        if (this.cmBlock) this.cmBlock.focus()
        else this.pendingFocus = true
        return
      }
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault()
        if (e.key === 'Enter') commitLang()
        hideSuggestions()
        if (this.cmBlock) this.cmBlock.focus()
        else this.pendingFocus = true
      }
    })

    langWrap.appendChild(this.langInput)
    langWrap.appendChild(this.langSuggestEl)
    footerBar.appendChild(copyBtn)
    footerBar.appendChild(langWrap)
    this.dom.appendChild(footerBar)

    activeCodeViews.add(this)

    if (runtimeModule) {
      this.mountWithRuntime(runtimeModule)
    } else {
      void loadCodeBlockRuntime().then((mod) => {
        if (!this.destroyed) {
          this.mountWithRuntime(mod)
        }
      })
    }
  }

  private mountWithRuntime(mod: CodeBlockRuntimeModule): void {
    if (this.destroyed || this.cmBlock) return
    const ctx = this.getContext()
    this.fallbackPre.remove()
    this.cmBlock = mod.mountCodeMirrorBlock({
      parent: this.cmHost,
      initialText: this.node.textContent,
      initialLang: String(this.node.attrs.language || ''),
      isDark: ctx.isDark,
      readonly: !this.view.editable,
      settings: ctx.settings,
      onDocChange: (nextText) => {
        if (!this.updating) this.forwardChange(nextText)
      },
      onEscape: (unit, dir) => this.handleEscape(unit, dir),
      onExitAfter: () => this.exitToParagraphAfter(),
      onUnwrapToParagraph: (preservedText) => this.unwrapToParagraph(preservedText),
      onSelectAllDocument: () => this.escalateSelectAllToDocument()
    })
    if (this.pendingSelection) {
      const { anchor, head } = this.pendingSelection
      this.pendingSelection = null
      this.pendingFocus = false
      this.cmBlock.setSelection(anchor, head)
    } else if (this.pendingFocus) {
      this.pendingFocus = false
      this.cmBlock.focus()
    }
  }

  syncAppearance(isDark: boolean, settings?: AppSettings): void {
    if (this.destroyed) return
    if (settings) {
      this.dom.className = `md-fences${settings.showLineNumbersForFence ? ' md-fences-with-lineno' : ''}`
    }
    this.cmBlock?.syncAppearance(isDark, settings)
  }

  setReadonly(readonly: boolean): void {
    if (this.destroyed) return
    this.langInput.readOnly = readonly
    this.cmBlock?.setReadonly(readonly)
  }

  setSearchHighlight(params: CodeBlockSearchParams | null): void {
    if (this.destroyed) return
    this.cmBlock?.setSearchHighlight(params)
  }

  getFocusedPmPos(): number | null {
    if (this.destroyed || !this.cmBlock || !this.cmBlock.isFocused()) return null
    const pos = this.getPos()
    if (pos === undefined) return null
    return pos + 1 + this.cmBlock.getSelectionHead()
  }

  getFocusedCursorViewportTop(): number | null {
    if (this.destroyed || !this.cmBlock || !this.cmBlock.isFocused()) return null
    const head = this.cmBlock.getSelectionHead()
    const coords = this.cmBlock.view.coordsAtPos(head)
    return coords ? coords.top : null
  }

  handleSelectAllCommand(): boolean {
    if (this.destroyed || !this.cmBlock || !this.cmBlock.isFocused()) return false
    const cmView = this.cmBlock.view
    const sel = cmView.state.selection.main
    const len = cmView.state.doc.length
    if (len === 0 || (sel.from === 0 && sel.to === len)) {
      return this.escalateSelectAllToDocument()
    }
    cmView.dispatch({ selection: { anchor: 0, head: len } })
    return true
  }

  handleCodeAction(
    action: 'move-up' | 'move-down' | 'select-line' | 'select-word' | 'delete-block' | 'indent' | 'outdent' | 'undo' | 'redo'
  ): boolean {
    if (this.destroyed || !this.cmBlock || !this.cmBlock.isFocused()) return false
    return this.cmBlock.execAction(action)
  }

  private escalateSelectAllToDocument(): boolean {
    if (this.destroyed) return false
    if (this.cmBlock) {
      this.cmBlock.view.contentDOM.blur()
    }
    const tr = this.view.state.tr.setSelection(new AllSelection(this.view.state.doc))
    this.view.dispatch(tr)
    this.view.focus()
    return true
  }

  /**
   * T14 (Typora `Fences.onKeyDown`): Backspace at (line 1, col 0) of a 1-line code block
   * unwraps the code fence into a normal paragraph while preserving its text content!
   */
  private unwrapToParagraph(preservedText: string): boolean {
    const pos = this.getPos()
    if (pos === undefined) return false
    const { state } = this.view
    const paragraph = preservedText
      ? state.schema.nodes.paragraph.create(null, [state.schema.text(preservedText)])
      : state.schema.nodes.paragraph.create()
    const tr = state.tr.replaceWith(pos, pos + this.node.nodeSize, paragraph)
    tr.setSelection(TextSelection.create(tr.doc, pos + 1))
    this.view.dispatch(tr.scrollIntoView())
    this.view.focus()
    return true
  }

  private exitToParagraphAfter(): boolean {
    const pos = this.getPos()
    if (pos === undefined) return false
    const afterPos = pos + this.node.nodeSize
    const { state } = this.view
    const paragraphType = state.schema.nodes.paragraph

    if (afterPos >= state.doc.content.size) {
      const tr = state.tr.insert(afterPos, paragraphType.create())
      tr.setSelection(TextSelection.create(tr.doc, afterPos + 1))
      this.view.dispatch(tr.scrollIntoView())
      this.view.focus()
      return true
    }

    const nextNode = state.doc.nodeAt(afterPos)
    if (nextNode && nextNode.isTextblock) {
      const tr = state.tr.setSelection(TextSelection.create(state.doc, afterPos + 1))
      this.view.dispatch(tr.scrollIntoView())
      this.view.focus()
      return true
    }

    const tr = state.tr.insert(afterPos, paragraphType.create())
    tr.setSelection(TextSelection.create(tr.doc, afterPos + 1))
    this.view.dispatch(tr.scrollIntoView())
    this.view.focus()
    return true
  }

  private handleEscape(_unit: 'line' | 'char', dir: -1 | 1): boolean {
    const pos = this.getPos()
    if (pos === undefined) return false
    const { state } = this.view
    const targetPos = dir < 0 ? pos : pos + this.node.nodeSize

    if (dir > 0 && targetPos >= state.doc.content.size) {
      return this.exitToParagraphAfter()
    }

    if (dir < 0 && targetPos === 0) {
      const paragraphType = state.schema.nodes.paragraph
      const tr = state.tr.insert(0, paragraphType.create())
      tr.setSelection(TextSelection.create(tr.doc, 1))
      this.view.dispatch(tr.scrollIntoView())
      this.view.focus()
      return true
    }

    const selection = Selection.near(state.doc.resolve(targetPos), dir)
    this.view.dispatch(state.tr.setSelection(selection).scrollIntoView())
    this.view.focus()
    return true
  }

  private forwardChange(nextText: string): void {
    const pos = this.getPos()
    if (pos === undefined) return
    const curText = this.node.textContent
    if (curText === nextText) return
    this.updating = true
    try {
      const start = pos + 1
      const end = pos + 1 + curText.length
      const tr = this.view.state.tr
      if (nextText) {
        tr.replaceWith(start, end, this.view.state.schema.text(nextText))
      } else {
        tr.delete(start, end)
      }
      this.view.dispatch(tr)
    } finally {
      this.updating = false
    }
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    const nextLang = String(node.attrs.language || '')
    if (this.dom.getAttribute('data-lang') !== nextLang) {
      this.dom.setAttribute('data-lang', nextLang)
      if (document.activeElement !== this.langInput) {
        this.langInput.value = nextLang
      }
      this.cmBlock?.applyLanguage(nextLang)
    }
    const nextText = node.textContent
    if (this.cmBlock) {
      this.updating = true
      try {
        this.cmBlock.setDocText(nextText)
      } finally {
        this.updating = false
      }
    } else {
      this.fallbackPre.textContent = nextText || ' '
    }
    return true
  }

  setSelection(anchor: number, head: number): void {
    if (this.destroyed) return
    if (this.cmBlock) {
      this.cmBlock.setSelection(anchor, head)
    } else {
      this.pendingSelection = { anchor, head }
    }
  }

  selectNode(): void {
    if (this.destroyed) return
    if (this.cmBlock) this.cmBlock.focus()
    else this.pendingFocus = true
  }

  stopEvent(event: Event): boolean {
    const target = event.target as HTMLElement | null
    if (target && (target === this.langInput || target.closest('.cm-editor') || target.closest('.md-fences-lang-bar'))) {
      return true
    }
    return false
  }

  ignoreMutation(): boolean {
    return true
  }

  destroy(): void {
    this.destroyed = true
    activeCodeViews.delete(this)
    this.cmBlock?.destroy()
    this.cmBlock = null
  }
}
