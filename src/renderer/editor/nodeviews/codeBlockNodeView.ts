import { EditorView as PMView, type NodeView } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'
import { AllSelection, Selection, TextSelection } from 'prosemirror-state'
import type { AppSettings } from '@shared/types'
import type { MountedCodeMirrorBlock } from './codeBlockCmRuntime'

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

export class CodeBlockNodeView implements NodeView {
  dom: HTMLElement
  private node: PMNode
  private readonly view: PMView
  private readonly getPos: () => number | undefined
  private readonly getContext: () => { settings: AppSettings; isDark: boolean }
  private readonly cmHost: HTMLElement
  private readonly fallbackPre: HTMLPreElement
  private readonly langInput: HTMLInputElement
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

    this.langInput = document.createElement('input')
    this.langInput.type = 'text'
    this.langInput.className = 'md-fences-lang-input'
    this.langInput.placeholder = 'language'
    this.langInput.value = initLang

    const commitLang = (): void => {
      const pos = this.getPos()
      if (pos === undefined) return
      const nextLang = this.langInput.value.trim()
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

    this.langInput.addEventListener('input', () => {
      this.cmBlock?.applyLanguage(this.langInput.value.trim())
    })
    this.langInput.addEventListener('change', commitLang)
    this.langInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault()
        commitLang()
        if (this.cmBlock) this.cmBlock.focus()
        else this.pendingFocus = true
      }
    })

    footerBar.appendChild(copyBtn)
    footerBar.appendChild(this.langInput)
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
      settings: ctx.settings,
      onDocChange: (nextText) => {
        if (!this.updating) this.forwardChange(nextText)
      },
      onEscape: (unit, dir) => this.handleEscape(unit, dir),
      onExitAfter: () => this.exitToParagraphAfter(),
      onDeleteIfEmpty: () => this.deleteIfEmpty(),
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

  private deleteIfEmpty(): boolean {
    const pos = this.getPos()
    if (pos === undefined) return false
    const { state } = this.view
    const paragraph = state.schema.nodes.paragraph.create()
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
