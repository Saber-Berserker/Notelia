import DOMPurify from 'dompurify'
import { NodeSelection, TextSelection } from 'prosemirror-state'
import type { EditorView as PMView, NodeView } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'
import type { AppSettings } from '@shared/types'
import { renderTexToHtml, renderTexToHtmlSync } from '../math/mathRenderer'
import { renderDiagramToSvg } from '../diagrams/diagramRenderer'
import { extractOutline } from '../utils'
import type { DiagramKind } from '../schema'

export interface NodeViewContext {
  settings: AppSettings
  isDark: boolean
  documentPath: string | null
  yamlRootUrl: string | null
  onJumpToPos: (pos: number) => void
  onUploadImage?: (localPath: string, onDone: (url: string) => void) => void
}

/**
 * Math Block NodeView ($$ ... $$) — renders MathJax 4 SVG live and toggles raw TeX edit panel on click.
 */
export class MathBlockNodeView implements NodeView {
  dom: HTMLElement
  private node: PMNode
  private readonly view: PMView
  private readonly getPos: () => number | undefined
  private editing = false
  private readonly previewEl: HTMLElement
  private readonly panelEl: HTMLElement
  private readonly textarea: HTMLTextAreaElement
  private readonly errorEl: HTMLElement

  constructor(node: PMNode, view: PMView, getPos: () => number | undefined) {
    this.node = node
    this.view = view
    this.getPos = getPos

    this.dom = document.createElement('div')
    this.dom.className = 'md-math-block md-rawblock'
    this.dom.contentEditable = 'false'

    this.panelEl = document.createElement('div')
    this.panelEl.className = 'md-rawblock-panel'
    this.panelEl.style.display = 'none'

    const topCtrl = document.createElement('div')
    topCtrl.className = 'md-rawblock-control'
    topCtrl.innerHTML = '<span>$$</span><span>Ctrl+Enter / Esc</span>'

    this.textarea = document.createElement('textarea')
    this.textarea.className = 'md-rawblock-editor'
    this.textarea.placeholder = 'Input Math TeX here...'
    this.textarea.value = String(node.attrs.content || '')
    this.textarea.addEventListener('input', () => {
      this.commitContent(this.textarea.value)
      void this.renderPreview(this.textarea.value)
    })
    this.textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault()
        this.setEditing(false)
        this.view.focus()
      }
    })
    this.textarea.addEventListener('blur', () => {
      setTimeout(() => {
        if (!this.dom.contains(document.activeElement)) {
          this.setEditing(false)
        }
      }, 80)
    })

    const botCtrl = document.createElement('div')
    botCtrl.className = 'md-rawblock-control'
    botCtrl.textContent = '$$'

    this.panelEl.appendChild(topCtrl)
    this.panelEl.appendChild(this.textarea)
    this.panelEl.appendChild(botCtrl)

    this.previewEl = document.createElement('div')
    this.previewEl.className = 'md-mathjax-preview'
    this.previewEl.addEventListener('click', (e) => {
      if (!this.view.editable) return
      e.preventDefault()
      e.stopPropagation()
      this.setEditing(true)
    })

    this.errorEl = document.createElement('div')
    this.errorEl.className = 'md-diagram-panel-error'
    this.errorEl.style.display = 'none'

    this.dom.appendChild(this.panelEl)
    this.dom.appendChild(this.previewEl)
    this.dom.appendChild(this.errorEl)

    if (!String(node.attrs.content || '').trim()) {
      this.setEditing(true)
    }
    void this.renderPreview(String(node.attrs.content || ''))
  }

  private setEditing(flag: boolean): void {
    if (flag && !this.view.editable) return
    this.editing = flag
    this.panelEl.style.display = flag ? 'block' : 'none'
    if (flag) {
      this.textarea.value = String(this.node.attrs.content || '')
      setTimeout(() => this.textarea.focus(), 0)
    }
  }

  private commitContent(content: string): void {
    const pos = this.getPos()
    if (pos === undefined) return
    if (String(this.node.attrs.content || '') === content) return
    this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, content }))
  }

  private async renderPreview(tex: string): Promise<void> {
    const sync = renderTexToHtmlSync(tex, true)
    this.previewEl.innerHTML = sync.html
    this.errorEl.style.display = sync.ok ? 'none' : 'block'
    if (!sync.ok) this.errorEl.textContent = sync.error || 'Math error'

    const asyncRes = await renderTexToHtml(tex, true)
    this.previewEl.innerHTML = asyncRes.html
    this.errorEl.style.display = asyncRes.ok ? 'none' : 'block'
    if (!asyncRes.ok) this.errorEl.textContent = asyncRes.error || 'Math error'
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false
    const changed = node.attrs.content !== this.node.attrs.content
    this.node = node
    if (changed) {
      if (!this.editing) this.textarea.value = String(node.attrs.content || '')
      void this.renderPreview(String(node.attrs.content || ''))
    }
    return true
  }

  selectNode(): void {
    this.setEditing(true)
  }

  deselectNode(): void {
    this.setEditing(false)
  }

  stopEvent(event: Event): boolean {
    return (event.target as HTMLElement | null)?.closest('.md-rawblock-panel') !== null
  }

  ignoreMutation(): boolean {
    return true
  }
}

let pendingInlineMathEntryEdge: 'start' | 'end' | 'select' = 'select'

export function setPendingInlineMathEntryEdge(edge: 'start' | 'end' | 'select'): void {
  pendingInlineMathEntryEdge = edge
}

/**
 * Inline Math NodeView ($...$) — click OR ArrowLeft/ArrowRight to edit inline with live MathJax preview popover.
 */
export class InlineMathNodeView implements NodeView {
  dom: HTMLElement
  private node: PMNode
  private readonly view: PMView
  private readonly getPos: () => number | undefined
  private editing = false
  private exiting = false
  private readonly renderSpan: HTMLElement
  private readonly editBox: HTMLElement
  private readonly input: HTMLInputElement
  private readonly popover: HTMLElement

  constructor(node: PMNode, view: PMView, getPos: () => number | undefined) {
    this.node = node
    this.view = view
    this.getPos = getPos

    this.dom = document.createElement('span')
    this.dom.className = 'md-inline-math'
    this.dom.contentEditable = 'false'

    this.renderSpan = document.createElement('span')
    this.renderSpan.addEventListener('click', (e) => {
      if (!this.view.editable) return
      e.preventDefault()
      e.stopPropagation()
      setPendingInlineMathEntryEdge('select')
      this.setEditing(true)
    })

    this.editBox = document.createElement('span')
    this.editBox.className = 'md-inline-math-edit-box'
    this.editBox.style.display = 'none'

    const open$ = document.createElement('span')
    open$.className = 'md-meta'
    open$.textContent = '$'

    this.input = document.createElement('input')
    this.input.type = 'text'
    this.input.value = String(node.attrs.content || '')
    this.input.addEventListener('input', () => {
      this.commit(this.input.value)
      void this.refreshPopover(this.input.value)
    })
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        this.exitToDoc('after')
        return
      }
      if (e.key === 'ArrowLeft' && !e.shiftKey && this.input.selectionStart === 0 && this.input.selectionEnd === 0) {
        e.preventDefault()
        e.stopPropagation()
        this.exitToDoc('before')
        return
      }
      if (
        e.key === 'ArrowRight' &&
        !e.shiftKey &&
        this.input.selectionStart === this.input.value.length &&
        this.input.selectionEnd === this.input.value.length
      ) {
        e.preventDefault()
        e.stopPropagation()
        this.exitToDoc('after')
        return
      }
      if (e.key === 'Backspace' && this.input.value.length === 0) {
        e.preventDefault()
        e.stopPropagation()
        this.deleteEmptyNode()
      }
    })
    this.input.addEventListener('blur', () => {
      if (!this.exiting) {
        this.setEditing(false)
      }
    })

    const close$ = document.createElement('span')
    close$.className = 'md-meta'
    close$.textContent = '$'

    this.popover = document.createElement('span')
    this.popover.className = 'md-inline-math-popover'

    this.editBox.appendChild(open$)
    this.editBox.appendChild(this.input)
    this.editBox.appendChild(close$)
    this.editBox.appendChild(this.popover)

    this.dom.appendChild(this.renderSpan)
    this.dom.appendChild(this.editBox)

    void this.renderInline(String(node.attrs.content || ''))
  }

  private exitToDoc(side: 'before' | 'after'): void {
    this.exiting = true
    this.setEditing(false)
    const pos = this.getPos()
    if (pos !== undefined) {
      const targetPos = side === 'before' ? pos : pos + this.node.nodeSize
      const clamped = Math.max(0, Math.min(targetPos, this.view.state.doc.content.size))
      this.view.dispatch(this.view.state.tr.setSelection(TextSelection.create(this.view.state.doc, clamped)))
    }
    this.view.focus()
    setTimeout(() => {
      this.exiting = false
    }, 0)
  }

  private deleteEmptyNode(): void {
    this.exiting = true
    this.setEditing(false)
    const pos = this.getPos()
    if (pos !== undefined) {
      const tr = this.view.state.tr.delete(pos, pos + this.node.nodeSize)
      tr.setSelection(TextSelection.create(tr.doc, Math.min(pos, tr.doc.content.size)))
      this.view.dispatch(tr)
    }
    this.view.focus()
    setTimeout(() => {
      this.exiting = false
    }, 0)
  }

  private setEditing(flag: boolean): void {
    if (flag && !this.view.editable) return
    this.editing = flag
    this.renderSpan.style.display = flag ? 'none' : 'inline'
    this.editBox.style.display = flag ? 'inline-flex' : 'none'
    if (flag) {
      const edge = pendingInlineMathEntryEdge
      pendingInlineMathEntryEdge = 'select'
      this.input.value = String(this.node.attrs.content || '')
      void this.refreshPopover(this.input.value)
      setTimeout(() => {
        this.input.focus()
        const len = this.input.value.length
        if (edge === 'start') {
          this.input.setSelectionRange(0, 0)
        } else if (edge === 'end') {
          this.input.setSelectionRange(len, len)
        } else {
          this.input.select()
        }
      }, 0)
    } else {
      void this.renderInline(String(this.node.attrs.content || ''))
    }
  }

  private commit(content: string): void {
    const pos = this.getPos()
    if (pos === undefined) return
    if (String(this.node.attrs.content || '') === content) return
    this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, { content }))
  }

  private async renderInline(tex: string): Promise<void> {
    this.renderSpan.innerHTML = renderTexToHtmlSync(tex, false).html
    const res = await renderTexToHtml(tex, false)
    this.renderSpan.innerHTML = res.html
  }

  private async refreshPopover(tex: string): Promise<void> {
    const res = await renderTexToHtml(tex, false)
    this.popover.innerHTML = res.html
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false
    const changed = node.attrs.content !== this.node.attrs.content
    this.node = node
    if (changed && !this.editing) {
      void this.renderInline(String(node.attrs.content || ''))
    }
    return true
  }

  selectNode(): void {
    this.setEditing(true)
  }

  deselectNode(): void {
    if (!this.exiting) {
      this.setEditing(false)
    }
  }

  stopEvent(event: Event): boolean {
    const target = event.target as HTMLElement | null
    return target === this.input || (this.editing && Boolean(target?.closest('.md-inline-math-edit-box')))
  }

  ignoreMutation(): boolean {
    return true
  }
}

/**
 * Diagram Block NodeView (Mermaid / Flowchart / Sequence)
 */
export class DiagramBlockNodeView implements NodeView {
  dom: HTMLElement
  private node: PMNode
  private readonly view: PMView
  private readonly getPos: () => number | undefined
  private readonly getContext: () => NodeViewContext
  private editing = false
  private readonly panelEl: HTMLElement
  private readonly textarea: HTMLTextAreaElement
  private readonly kindSelect: HTMLSelectElement
  private readonly previewEl: HTMLElement
  private readonly errorEl: HTMLElement
  private renderTimer: number | null = null

  constructor(node: PMNode, view: PMView, getPos: () => number | undefined, getContext: () => NodeViewContext) {
    this.node = node
    this.view = view
    this.getPos = getPos
    this.getContext = getContext

    this.dom = document.createElement('div')
    this.dom.className = 'md-diagram-block md-fences-advanced md-rawblock'
    this.dom.contentEditable = 'false'

    this.panelEl = document.createElement('div')
    this.panelEl.className = 'md-rawblock-panel'
    this.panelEl.style.display = 'none'

    const header = document.createElement('div')
    header.className = 'md-rawblock-control'

    this.kindSelect = document.createElement('select')
    for (const k of ['mermaid', 'flow', 'sequence'] as const) {
      const opt = document.createElement('option')
      opt.value = k
      opt.textContent = k
      this.kindSelect.appendChild(opt)
    }
    this.kindSelect.value = String(node.attrs.kind || 'mermaid')
    this.kindSelect.addEventListener('change', () => {
      const pos = this.getPos()
      if (pos === undefined) return
      this.view.dispatch(
        this.view.state.tr.setNodeMarkup(pos, undefined, {
          ...this.node.attrs,
          kind: this.kindSelect.value
        })
      )
      this.scheduleRender()
    })

    const doneBtn = document.createElement('button')
    doneBtn.type = 'button'
    doneBtn.className = 'md-fences-copy-btn'
    doneBtn.textContent = 'Done (Esc)'
    doneBtn.addEventListener('click', () => {
      this.setEditing(false)
      this.view.focus()
    })

    header.appendChild(this.kindSelect)
    header.appendChild(doneBtn)

    this.textarea = document.createElement('textarea')
    this.textarea.className = 'md-rawblock-editor'
    this.textarea.rows = 5
    this.textarea.value = String(node.attrs.content || '')
    this.textarea.addEventListener('input', () => {
      const pos = this.getPos()
      if (pos !== undefined) {
        this.view.dispatch(
          this.view.state.tr.setNodeMarkup(pos, undefined, {
            ...this.node.attrs,
            content: this.textarea.value
          })
        )
      }
      this.scheduleRender()
    })
    this.textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault()
        this.setEditing(false)
        this.view.focus()
      }
    })

    this.panelEl.appendChild(header)
    this.panelEl.appendChild(this.textarea)

    this.previewEl = document.createElement('div')
    this.previewEl.className = 'md-diagram-panel-preview'
    this.previewEl.addEventListener('click', (e) => {
      if (!this.view.editable) return
      e.preventDefault()
      e.stopPropagation()
      const next = !this.editing
      this.setEditing(next)
      if (next) {
        const pos = this.getPos()
        if (pos !== undefined) {
          this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, pos)))
        }
      }
    })

    this.dom.addEventListener('focusout', () => {
      window.setTimeout(() => {
        if (!this.dom.contains(document.activeElement)) {
          this.setEditing(false)
        }
      }, 0)
    })

    this.errorEl = document.createElement('div')
    this.errorEl.className = 'md-diagram-panel-error'
    this.errorEl.style.display = 'none'

    this.dom.appendChild(this.panelEl)
    this.dom.appendChild(this.previewEl)
    this.dom.appendChild(this.errorEl)

    if (!String(node.attrs.content || '').trim()) {
      this.setEditing(true)
    }
    void this.renderNow()
  }

  private setEditing(flag: boolean): void {
    if (flag && !this.view.editable) return
    this.editing = flag
    this.panelEl.style.display = flag ? 'block' : 'none'
    if (flag) {
      this.textarea.value = String(this.node.attrs.content || '')
      setTimeout(() => this.textarea.focus(), 0)
    }
  }

  private scheduleRender(): void {
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer)
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null
      void this.renderNow()
    }, 180)
  }

  private async renderNow(): Promise<void> {
    const kind = (this.node.attrs.kind || 'mermaid') as DiagramKind
    const code = String(this.node.attrs.content || '')
    const res = await renderDiagramToSvg(kind, code, this.getContext().isDark)
    if (res.ok && res.svg) {
      this.previewEl.innerHTML = res.svg
      this.errorEl.style.display = 'none'
    } else {
      this.errorEl.textContent = res.error || 'Diagram render failed'
      this.errorEl.style.display = 'block'
    }
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false
    const changed = node.attrs.content !== this.node.attrs.content || node.attrs.kind !== this.node.attrs.kind
    this.node = node
    if (changed) {
      this.kindSelect.value = String(node.attrs.kind || 'mermaid')
      if (!this.editing) this.textarea.value = String(node.attrs.content || '')
      this.scheduleRender()
    }
    return true
  }

  selectNode(): void {
    this.setEditing(true)
  }

  deselectNode(): void {
    this.setEditing(false)
  }

  stopEvent(event: Event): boolean {
    return (event.target as HTMLElement | null)?.closest('.md-rawblock-panel') !== null
  }

  ignoreMutation(): boolean {
    return true
  }

  destroy(): void {
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer)
  }
}

/**
 * YAML Front Matter NodeView (.md-meta-block)
 */
export class YamlFrontMatterNodeView implements NodeView {
  dom: HTMLElement
  private node: PMNode
  private readonly view: PMView
  private readonly getPos: () => number | undefined
  private readonly textarea: HTMLTextAreaElement

  constructor(node: PMNode, view: PMView, getPos: () => number | undefined) {
    this.node = node
    this.view = view
    this.getPos = getPos

    this.dom = document.createElement('div')
    this.dom.className = 'md-meta-block'
    this.dom.contentEditable = 'false'

    this.textarea = document.createElement('textarea')
    this.textarea.value = String(node.attrs.content || '')
    this.textarea.placeholder = 'title: My Document\ntypora-copy-images-to: ./assets'
    this.textarea.readOnly = !view.editable
    this.autoResize()

    this.textarea.addEventListener('input', () => {
      if (!this.view.editable) return
      this.autoResize()
      const pos = this.getPos()
      if (pos !== undefined) {
        this.view.dispatch(
          this.view.state.tr.setNodeMarkup(pos, undefined, { content: this.textarea.value })
        )
      }
    })

    this.dom.appendChild(this.textarea)
  }

  private autoResize(): void {
    const lines = Math.max(2, this.textarea.value.split('\n').length)
    this.textarea.rows = lines
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    this.textarea.readOnly = !this.view.editable
    const val = String(node.attrs.content || '')
    if (this.textarea.value !== val) {
      this.textarea.value = val
      this.autoResize()
    }
    return true
  }

  stopEvent(): boolean {
    return true
  }

  ignoreMutation(): boolean {
    return true
  }
}

/**
 * HTML Block NodeView (.md-html-block)
 */
export class HtmlBlockNodeView implements NodeView {
  dom: HTMLElement
  private node: PMNode
  private readonly view: PMView
  private readonly getPos: () => number | undefined
  private editing = false
  private readonly previewEl: HTMLElement
  private readonly panelEl: HTMLElement
  private readonly textarea: HTMLTextAreaElement

  constructor(node: PMNode, view: PMView, getPos: () => number | undefined) {
    this.node = node
    this.view = view
    this.getPos = getPos

    this.dom = document.createElement('div')
    this.dom.className = 'md-html-block md-rawblock'
    this.dom.contentEditable = 'false'

    this.panelEl = document.createElement('div')
    this.panelEl.className = 'md-rawblock-panel'
    this.panelEl.style.display = 'none'

    const ctrl = document.createElement('div')
    ctrl.className = 'md-rawblock-control'
    ctrl.innerHTML = '<span>HTML Block</span><span>Esc to preview</span>'

    this.textarea = document.createElement('textarea')
    this.textarea.className = 'md-rawblock-editor'
    this.textarea.value = String(node.attrs.content || '')
    this.textarea.addEventListener('input', () => {
      const pos = this.getPos()
      if (pos !== undefined) {
        this.view.dispatch(
          this.view.state.tr.setNodeMarkup(pos, undefined, { content: this.textarea.value })
        )
      }
      this.renderHtml(this.textarea.value)
    })
    this.textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        this.setEditing(false)
        this.view.focus()
      }
    })

    this.panelEl.appendChild(ctrl)
    this.panelEl.appendChild(this.textarea)

    this.previewEl = document.createElement('div')
    this.previewEl.style.cursor = 'pointer'
    this.previewEl.addEventListener('dblclick', () => {
      if (!this.view.editable) return
      this.setEditing(true)
      const pos = this.getPos()
      if (pos !== undefined) {
        this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, pos)))
      }
    })
    this.previewEl.addEventListener('click', (e) => {
      if (!this.view.editable) return
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        this.setEditing(true)
        const pos = this.getPos()
        if (pos !== undefined) {
          this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, pos)))
        }
      }
    })

    this.dom.addEventListener('focusout', () => {
      window.setTimeout(() => {
        if (!this.dom.contains(document.activeElement)) {
          this.setEditing(false)
        }
      }, 0)
    })

    this.dom.appendChild(this.panelEl)
    this.dom.appendChild(this.previewEl)
    this.renderHtml(String(node.attrs.content || ''))
  }

  private setEditing(flag: boolean): void {
    if (flag && !this.view.editable) return
    this.editing = flag
    this.panelEl.style.display = flag ? 'block' : 'none'
    if (flag) setTimeout(() => this.textarea.focus(), 0)
  }

  private renderHtml(raw: string): void {
    const clean = DOMPurify.sanitize(raw, {
      ADD_TAGS: ['iframe', 'video', 'audio', 'source', 'details', 'summary', 'kbd', 'mark'],
      ADD_ATTR: ['controls', 'src', 'width', 'height', 'style', 'open', 'frameborder', 'allowfullscreen']
    })
    this.previewEl.innerHTML = clean || '<div style="opacity:0.5;font-size:12px">Empty HTML Block (double-click to edit)</div>'
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    const val = String(node.attrs.content || '')
    if (!this.editing) this.textarea.value = val
    this.renderHtml(val)
    return true
  }

  selectNode(): void {
    this.setEditing(true)
  }

  deselectNode(): void {
    this.setEditing(false)
  }

  stopEvent(event: Event): boolean {
    return (event.target as HTMLElement | null)?.closest('.md-rawblock-panel') !== null
  }

  ignoreMutation(): boolean {
    return true
  }
}

/**
 * Live Table of Contents NodeView (.md-toc)
 */
export class TocBlockNodeView implements NodeView {
  dom: HTMLElement
  private readonly view: PMView
  private readonly getContext: () => NodeViewContext

  constructor(_node: PMNode, view: PMView, getContext: () => NodeViewContext) {
    this.view = view
    this.getContext = getContext
    this.dom = document.createElement('div')
    this.dom.className = 'md-toc'
    this.dom.contentEditable = 'false'
    this.refresh()
  }

  refresh(): void {
    const items = extractOutline(this.view.state.doc, this.getContext().settings.outlineMaxLevel || 6)
    this.dom.innerHTML = ''
    const title = document.createElement('div')
    title.className = 'md-toc-title'
    title.textContent = 'Table of Contents'
    this.dom.appendChild(title)

    const content = document.createElement('div')
    content.className = 'md-toc-content'
    if (items.length === 0) {
      const empty = document.createElement('div')
      empty.style.opacity = '0.55'
      empty.style.fontSize = '13px'
      empty.textContent = 'Outline is Empty.'
      content.appendChild(empty)
    } else {
      for (const item of items) {
        const a = document.createElement('a')
        a.className = `md-toc-item md-toc-h${item.level}`
        a.textContent = item.text
        a.addEventListener('click', (e) => {
          e.preventDefault()
          this.getContext().onJumpToPos(item.pos)
        })
        content.appendChild(a)
      }
    }
    this.dom.appendChild(content)
  }

  update(node: PMNode): boolean {
    if (node.type.name !== 'toc_block') return false
    this.refresh()
    return true
  }

  ignoreMutation(): boolean {
    return true
  }
}

/**
 * Interactive Task List Item NodeView (.md-task-list-item)
 */
export class TaskItemNodeView implements NodeView {
  dom: HTMLLIElement
  contentDOM: HTMLElement
  private node: PMNode
  private readonly view: PMView
  private readonly getPos: () => number | undefined
  private readonly checkbox: HTMLInputElement

  constructor(node: PMNode, view: PMView, getPos: () => number | undefined) {
    this.node = node
    this.view = view
    this.getPos = getPos

    this.dom = document.createElement('li')
    this.dom.className = `md-task-list-item${node.attrs.checked ? ' task-list-done' : ''}`
    this.dom.setAttribute('data-checked', node.attrs.checked ? 'true' : 'false')

    const wrap = document.createElement('span')
    wrap.className = 'task-checkbox-wrap'
    wrap.contentEditable = 'false'

    this.checkbox = document.createElement('input')
    this.checkbox.type = 'checkbox'
    this.checkbox.checked = Boolean(node.attrs.checked)
    this.checkbox.disabled = !view.editable
    this.checkbox.addEventListener('change', () => {
      if (!this.view.editable) {
        this.checkbox.checked = Boolean(this.node.attrs.checked)
        return
      }
      const pos = this.getPos()
      if (pos === undefined) return
      const checked = this.checkbox.checked
      this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, { checked }))
    })
    wrap.appendChild(this.checkbox)

    this.contentDOM = document.createElement('div')
    this.dom.appendChild(wrap)
    this.dom.appendChild(this.contentDOM)
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    const checked = Boolean(node.attrs.checked)
    this.checkbox.checked = checked
    this.checkbox.disabled = !this.view.editable
    this.dom.className = `md-task-list-item${checked ? ' task-list-done' : ''}`
    this.dom.setAttribute('data-checked', checked ? 'true' : 'false')
    return true
  }
}

export interface ParsedMarkdownImageSyntax {
  alt: string
  src: string
  title: string
}

export interface ParsedHtmlImageSyntax {
  alt: string
  src: string
  title: string
  align: 'left' | 'center' | 'right' | null
  zoom: number | null
}

export function formatMarkdownImageSyntax(alt: string, src: string, title = ''): string {
  const safeSrc = /\s/.test(src) && !(src.startsWith('<') && src.endsWith('>')) ? `<${src}>` : src
  const titlePart = title ? ` "${title.replace(/"/g, '\\"')}"` : ''
  return `![${alt}](${safeSrc}${titlePart})`
}

export function parseMarkdownImageSyntax(raw: string): ParsedMarkdownImageSyntax | null {
  const s = raw.trim()
  if (!s.startsWith('![') || !s.endsWith(')')) return null
  const sep = s.indexOf('](', 2)
  if (sep < 0) return null
  const alt = s.slice(2, sep)
  const inside = s.slice(sep + 2, -1).trim()
  let rawSrc = inside
  let title = ''
  const titleMatch = inside.match(/^(.*?)\s+(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')$/)
  if (titleMatch) {
    rawSrc = titleMatch[1].trim()
    title = (titleMatch[2] ?? titleMatch[3] ?? '').replace(/\\(["'])/g, '$1')
  }
  const src = rawSrc.startsWith('<') && rawSrc.endsWith('>') ? rawSrc.slice(1, -1) : rawSrc
  return { alt, src, title }
}

export function formatHtmlImageSyntax(attrs: {
  src: string
  alt?: string
  title?: string
  align?: string | null
  zoom?: number | null
}): string {
  const escAttr = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const parts = [`src="${escAttr(attrs.src)}"`]
  if (attrs.alt) parts.push(`alt="${escAttr(attrs.alt)}"`)
  if (attrs.title) parts.push(`title="${escAttr(attrs.title)}"`)
  if (attrs.zoom && Number(attrs.zoom) > 0) parts.push(`style="zoom: ${Number(attrs.zoom)}%;"`)
  const imgTag = `<img ${parts.join(' ')} />`
  const align = attrs.align ? String(attrs.align).toLowerCase() : ''
  if (align === 'left' || align === 'center' || align === 'right') {
    return `<p align="${align}">${imgTag}</p>`
  }
  return imgTag
}

export function parseHtmlImageSyntax(raw: string): ParsedHtmlImageSyntax | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  let inner = trimmed
  let wrapperAlign: 'left' | 'center' | 'right' | null = null

  const wrapMatch = trimmed.match(/^<(?:p|div)\s+([^>]*?)>\s*(<img\s+[^>]*?\/?>)\s*<\/(?:p|div)>$/i)
  if (wrapMatch) {
    const wrapAttrs = wrapMatch[1]
    const alignAttr = wrapAttrs.match(/align\s*=\s*(?:"(left|center|right)"|'(left|center|right)'|(left|center|right))/i)
    const textAlignStyle = wrapAttrs.match(/text-align\s*:\s*(left|center|right)/i)
    const rawAlign = (alignAttr?.[1] || alignAttr?.[2] || alignAttr?.[3] || textAlignStyle?.[1] || '').toLowerCase()
    if (rawAlign === 'left' || rawAlign === 'center' || rawAlign === 'right') {
      wrapperAlign = rawAlign
    }
    inner = wrapMatch[2]
  }

  const imgMatch = inner.match(/^<img\s+([^>]*?)\/?>$/i)
  if (!imgMatch) return null
  const attrStr = imgMatch[1]
  if (!/(?:^|\s)src\s*=/i.test(attrStr)) return null

  const getAttr = (name: string): string => {
    const am = attrStr.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
    const val = am ? am[1] ?? am[2] ?? am[3] ?? '' : ''
    return val.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  }

  const src = getAttr('src')
  const alt = getAttr('alt')
  const title = getAttr('title')
  const style = getAttr('style')
  const imgAlign = getAttr('align').toLowerCase()
  let align: 'left' | 'center' | 'right' | null = wrapperAlign
  if (!align && (imgAlign === 'left' || imgAlign === 'center' || imgAlign === 'right')) {
    align = imgAlign
  }
  const zoomMatch = style.match(/zoom\s*:\s*(\d+)%?/i)
  const zoom = zoomMatch ? parseInt(zoomMatch[1], 10) : null
  return { src, alt, title, align, zoom }
}

const activeImageViews = new Set<ImageNodeView>()

/**
 * Synchronously collapses any open image top/bottom edit panels and notifies layout observers.
 * Prevents stale layout offsets (e.g., ~160px panel height) when clicking the bottom canvas to add a line.
 */
export function collapseAllOpenImagePanels(): boolean {
  let closedAny = false
  for (const imgView of activeImageViews) {
    if (imgView.collapseIfOpen()) {
      closedAny = true
    }
  }
  return closedAny
}

/**
 * Pure helper classifying horizontal pointer position relative to an image's visual box.
 * Uses a generous left/right edge hit zone (~18-28px or 16% of width, while preserving a safe center target)
 * so clicking near either side of an image reliably places the text caret instead of opening the edit panel.
 */
export function classifyImageHorizontalClick(
  clientX: number,
  rect: { left: number; right: number; width: number }
): 'before' | 'after' | 'center' {
  if (rect.width <= 0) return 'center'
  if (clientX < rect.left) return 'before'
  if (clientX > rect.right) return 'after'
  let edge = rect.width >= 48 ? Math.min(28, Math.max(18, Math.floor(rect.width * 0.16))) : Math.floor(rect.width * 0.2)
  if (rect.width > 24) {
    edge = Math.min(edge, Math.floor((rect.width - Math.max(20, Math.floor(rect.width * 0.35))) / 2))
  } else {
    edge = 0
  }
  if (edge > 0 && clientX <= rect.left + edge) return 'before'
  if (edge > 0 && clientX >= rect.right - edge) return 'after'
  return 'center'
}

/**
 * Image NodeView (.md-image) — resolves relative / typora-root-url paths, alignment (left/center/right),
 * top directly-editable Markdown `![alt](src)` ribbon, bottom unit-divided graphical inspector panel
 * (alignment, zoom, storage syntax, upload, alt fallback text, image path + file browser),
 * focus-safe live editing, and symmetric left/right edge click-to-caret placement.
 */
export class ImageNodeView implements NodeView {
  dom: HTMLElement
  private node: PMNode
  private readonly view: PMView
  private readonly getPos: () => number | undefined
  private readonly getContext: () => NodeViewContext
  private readonly imgEl: HTMLImageElement
  private readonly errorEl: HTMLElement
  private readonly mdBar: HTMLElement
  private readonly mdBadge: HTMLSpanElement
  private readonly mdInput: HTMLInputElement
  private readonly guiPanel: HTMLElement
  private readonly altInput: HTMLInputElement
  private readonly srcInput: HTMLInputElement
  private readonly syntaxBtn: HTMLButtonElement
  private readonly alignButtons = new Map<'left' | 'center' | 'right', HTMLButtonElement>()
  private readonly zoomButtons = new Map<number, HTMLButtonElement>()
  private selected = false
  private panelVisible = false
  private browsing = false
  private broken = false
  private resolvedLocalPath: string | null = null
  private resolveSeq = 0
  private lastSyntaxMode: 'markdown' | 'html' = 'markdown'

  constructor(node: PMNode, view: PMView, getPos: () => number | undefined, getContext: () => NodeViewContext) {
    this.node = node
    this.view = view
    this.getPos = getPos
    this.getContext = getContext

    this.dom = document.createElement('span')
    this.dom.className = 'md-image'
    this.dom.contentEditable = 'false'
    this.dom.draggable = false
    this.applyAlignAttr(node.attrs.align)
    activeImageViews.add(this)

    // Block accidental internal image drag-copy while preserving text dragging inside inputs
    this.dom.addEventListener('dragstart', (e) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      e.preventDefault()
      e.stopPropagation()
    })

    // Close edit panels cleanly only once BOTH ProseMirror NodeSelection and internal input focus have left
    this.dom.addEventListener('focusout', () => {
      if (this.browsing) return
      window.setTimeout(() => {
        if (!this.selected && !this.browsing && !this.hasInternalFocus()) {
          this.setPanelVisible(false)
        }
      }, 0)
    })

    // Hover cursor cue: show I-beam text cursor across generous left/right edge strips and pointer on center
    this.dom.addEventListener('mousemove', (e) => {
      const target = e.target as HTMLElement | null
      if (target && (target.closest('.md-image-md-bar') || target.closest('.md-image-gui-panel'))) {
        this.dom.classList.remove('md-image-edge-hover')
        return
      }
      const visualEl = this.broken ? this.errorEl : this.imgEl
      const rect = visualEl.getBoundingClientRect()
      const side = classifyImageHorizontalClick(e.clientX, rect)
      this.dom.classList.toggle('md-image-edge-hover', side !== 'center')
    })
    this.dom.addEventListener('mouseleave', () => {
      this.dom.classList.remove('md-image-edge-hover')
    })

    // Symmetric generous left & right edge clicking places unobstructed text caret BEFORE or AFTER the image
    this.dom.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !this.view.editable) return
      const target = e.target as HTMLElement | null
      if (target && (target.closest('.md-image-md-bar') || target.closest('.md-image-gui-panel'))) {
        return
      }
      const pos = this.getPos()
      if (pos === undefined) return
      const visualEl = this.broken ? this.errorEl : this.imgEl
      const rect = visualEl.getBoundingClientRect()
      const side = classifyImageHorizontalClick(e.clientX, rect)
      if (side === 'before' || side === 'after') {
        e.preventDefault()
        e.stopPropagation()
        collapseAllOpenImagePanels()
        this.view.focus()
        const targetPos = side === 'before' ? pos : Math.min(this.view.state.doc.content.size, pos + 1)
        this.view.dispatch(
          this.view.state.tr.setSelection(TextSelection.create(this.view.state.doc, targetPos)).scrollIntoView()
        )
      }
    })

    // 1. Top Zone: Directly editable source syntax ribbon (auto-switches Markdown ![alt](src) <-> HTML <img>)
    this.mdBar = document.createElement('div')
    this.mdBar.className = 'md-image-md-bar'
    this.mdBar.style.display = 'none'
    this.mdBar.addEventListener('mousedown', (e) => {
      const target = e.target as HTMLElement | null
      if (target !== this.mdInput) {
        e.preventDefault()
        e.stopPropagation()
        this.mdInput.focus()
      }
    })

    this.mdBadge = document.createElement('span')
    this.mdBadge.className = 'md-image-md-badge'
    this.mdBadge.setAttribute('data-testid', 'img-md-badge')
    this.mdBadge.textContent = 'Markdown'

    this.mdInput = document.createElement('input')
    this.mdInput.type = 'text'
    this.mdInput.className = 'md-image-md-input'
    this.mdInput.spellcheck = false
    this.mdInput.setAttribute('data-testid', 'img-md-input')
    this.mdInput.placeholder = '![替代文本](图片路径) 或 <img src="..." />'
    this.mdInput.addEventListener('input', () => {
      this.applySyntaxInputLive()
    })
    this.mdInput.addEventListener('blur', () => {
      this.mdInput.classList.remove('is-invalid')
      this.syncMdInput(true)
    })
    this.mdInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        if (!this.applySyntaxInputLive()) {
          this.syncMdInput(true)
        }
        this.mdInput.classList.remove('is-invalid')
        this.commitAndExitToAfterImage()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        this.mdInput.classList.remove('is-invalid')
        this.syncMdInput(true)
        this.commitAndExitToAfterImage()
      }
    })

    this.mdBar.appendChild(this.mdBadge)
    this.mdBar.appendChild(this.mdInput)

    // 2. Middle Zone: Rendered Image + Broken Fallback Box
    const mediaWrap = document.createElement('span')
    mediaWrap.className = 'md-image-media'

    this.imgEl = document.createElement('img')
    this.imgEl.draggable = false
    this.imgEl.alt = String(node.attrs.alt || '')
    this.imgEl.title = String(node.attrs.title || '')
    this.applyZoom(node.attrs.zoom)

    this.errorEl = document.createElement('div')
    this.errorEl.className = 'md-img-error'
    this.errorEl.style.display = 'none'

    this.imgEl.addEventListener('error', () => {
      this.broken = true
      this.imgEl.style.display = 'none'
      this.renderBrokenFallback()
      this.errorEl.style.display = 'inline-block'
    })
    this.imgEl.addEventListener('load', () => {
      this.broken = false
      this.imgEl.style.display = ''
      this.errorEl.style.display = 'none'
    })

    mediaWrap.appendChild(this.imgEl)
    mediaWrap.appendChild(this.errorEl)

    // 3. Bottom Zone: Unit-divided Graphical Inspector Panel (distinct from top Markdown)
    this.guiPanel = document.createElement('div')
    this.guiPanel.className = 'md-image-gui-panel'
    this.guiPanel.style.display = 'none'
    // Clicking panel chrome or buttons must NOT blur active inputs or steal ProseMirror NodeSelection
    this.guiPanel.addEventListener('mousedown', (e) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.closest('label.md-image-gui-field'))) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
    })

    // --- Unit A: Alignment + Zoom + Storage Syntax & Upload ---
    const layoutUnit = document.createElement('div')
    layoutUnit.className = 'md-image-gui-unit md-image-gui-unit-controls'

    const alignGroup = document.createElement('div')
    alignGroup.className = 'md-image-gui-group'
    const alignHeading = document.createElement('span')
    alignHeading.className = 'md-image-gui-unit-tag'
    alignHeading.textContent = '对齐'
    const alignSeg = document.createElement('div')
    alignSeg.className = 'md-image-gui-seg'
    const alignDefs: Array<{ id: 'left' | 'center' | 'right'; label: string; title: string }> = [
      { id: 'left', label: '居左', title: '居左对齐' },
      { id: 'center', label: '居中', title: '居中对齐' },
      { id: 'right', label: '居右', title: '居右对齐' }
    ]
    for (const def of alignDefs) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = def.label
      btn.title = def.title
      btn.setAttribute('data-testid', `img-align-${def.id}`)
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        const cur = this.node.attrs.align ? String(this.node.attrs.align) : null
        const nextAlign = cur === def.id ? null : def.id
        const nextSyntax = nextAlign || this.node.attrs.zoom ? 'html' : 'markdown'
        this.updateAttrs({ align: nextAlign, syntax: nextSyntax }, !this.hasInternalFocus())
        this.syncMdInput(true)
      })
      this.alignButtons.set(def.id, btn)
      alignSeg.appendChild(btn)
    }
    alignGroup.appendChild(alignHeading)
    alignGroup.appendChild(alignSeg)

    const zoomGroup = document.createElement('div')
    zoomGroup.className = 'md-image-gui-group'
    const zoomHeading = document.createElement('span')
    zoomHeading.className = 'md-image-gui-unit-tag'
    zoomHeading.textContent = '缩放'
    const zoomSeg = document.createElement('div')
    zoomSeg.className = 'md-image-gui-seg'
    for (const z of [25, 50, 75, 100, 150]) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = `${z}%`
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        const nextZoom = z === 100 ? null : z
        const nextSyntax = nextZoom || this.node.attrs.align ? 'html' : this.node.attrs.syntax
        this.updateAttrs({ zoom: nextZoom, syntax: nextSyntax }, !this.hasInternalFocus())
        this.syncMdInput(true)
      })
      this.zoomButtons.set(z, btn)
      zoomSeg.appendChild(btn)
    }
    zoomGroup.appendChild(zoomHeading)
    zoomGroup.appendChild(zoomSeg)

    const actionGroup = document.createElement('div')
    actionGroup.className = 'md-image-gui-group md-image-gui-actions'
    this.syntaxBtn = document.createElement('button')
    this.syntaxBtn.type = 'button'
    this.syntaxBtn.className = 'md-image-gui-pill-btn'
    this.syntaxBtn.setAttribute('data-testid', 'img-syntax-toggle')
    this.syntaxBtn.textContent = node.attrs.syntax === 'html' ? 'HTML' : 'MD'
    this.syntaxBtn.title = '切换文件保存格式 (Markdown / HTML <img>)'
    this.syntaxBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      const isCurrentlyHtml = this.isHtmlSyntax()
      const next = isCurrentlyHtml ? 'markdown' : 'html'
      this.updateAttrs(
        {
          syntax: next,
          zoom: next === 'markdown' ? null : this.node.attrs.zoom,
          align: next === 'markdown' ? null : this.node.attrs.align
        },
        !this.hasInternalFocus()
      )
      this.syncMdInput(true)
    })

    const uploadBtn = document.createElement('button')
    uploadBtn.type = 'button'
    uploadBtn.className = 'md-image-gui-pill-btn'
    uploadBtn.setAttribute('data-testid', 'img-upload-btn')
    uploadBtn.textContent = '上传'
    uploadBtn.title = '上传图片到图床'
    uploadBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (this.resolvedLocalPath && this.getContext().onUploadImage) {
        this.getContext().onUploadImage!(this.resolvedLocalPath, (url) => {
          this.updateAttrs({ src: url }, !this.hasInternalFocus())
        })
      }
    })
    actionGroup.appendChild(this.syntaxBtn)
    actionGroup.appendChild(uploadBtn)

    layoutUnit.appendChild(alignGroup)
    layoutUnit.appendChild(zoomGroup)
    layoutUnit.appendChild(actionGroup)

    // --- Unit B: Fallback Alt Text Input ---
    const altUnit = document.createElement('div')
    altUnit.className = 'md-image-gui-unit md-image-gui-unit-field'
    const altField = document.createElement('label')
    altField.className = 'md-image-gui-field'
    const altLabel = document.createElement('span')
    altLabel.className = 'md-image-gui-label'
    altLabel.textContent = '替代文本'
    this.altInput = document.createElement('input')
    this.altInput.type = 'text'
    this.altInput.className = 'md-image-alt-input'
    this.altInput.setAttribute('data-testid', 'img-alt-input')
    this.altInput.placeholder = '图片无法显示时的提示文本'
    this.altInput.value = String(node.attrs.alt || '')
    this.altInput.addEventListener('input', () => {
      this.updateAttrs({ alt: this.altInput.value }, false)
    })
    this.altInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault()
        if (e.key === 'Enter') {
          this.updateAttrs({ alt: this.altInput.value }, false)
        }
        this.commitAndExitToAfterImage()
      }
    })
    altField.appendChild(altLabel)
    altField.appendChild(this.altInput)
    altUnit.appendChild(altField)

    // --- Unit C: Image Path Input + Local File Browser ---
    const srcUnit = document.createElement('div')
    srcUnit.className = 'md-image-gui-unit md-image-gui-unit-field'
    const srcField = document.createElement('label')
    srcField.className = 'md-image-gui-field'
    const srcLabel = document.createElement('span')
    srcLabel.className = 'md-image-gui-label'
    srcLabel.textContent = '图片路径'
    this.srcInput = document.createElement('input')
    this.srcInput.type = 'text'
    this.srcInput.className = 'md-image-src-input'
    this.srcInput.spellcheck = false
    this.srcInput.setAttribute('data-testid', 'img-src-input')
    this.srcInput.placeholder = '本地路径或图片 URL'
    this.srcInput.value = String(node.attrs.src || '')
    this.srcInput.addEventListener('input', () => {
      this.updateAttrs({ src: this.srcInput.value }, false)
    })
    this.srcInput.addEventListener('change', () => {
      const trimmed = this.srcInput.value.trim()
      if (trimmed !== this.srcInput.value) {
        this.srcInput.value = trimmed
        this.updateAttrs({ src: trimmed }, false)
      }
    })
    this.srcInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault()
        if (e.key === 'Enter') {
          this.updateAttrs({ src: this.srcInput.value.trim() }, false)
        }
        this.commitAndExitToAfterImage()
      }
    })

    const browseBtn = document.createElement('button')
    browseBtn.type = 'button'
    browseBtn.className = 'md-image-browse-btn'
    browseBtn.setAttribute('data-testid', 'img-browse-btn')
    browseBtn.textContent = '浏览…'
    browseBtn.title = '选择本地图片文件'
    browseBtn.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })
    browseBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      void this.pickLocalImage()
    })

    srcField.appendChild(srcLabel)
    srcField.appendChild(this.srcInput)
    srcUnit.appendChild(srcField)
    srcUnit.appendChild(browseBtn)

    this.guiPanel.appendChild(layoutUnit)
    this.guiPanel.appendChild(altUnit)
    this.guiPanel.appendChild(srcUnit)

    this.dom.appendChild(this.mdBar)
    this.dom.appendChild(mediaWrap)
    this.dom.appendChild(this.guiPanel)

    this.syncUiState()
    const initPos = this.getPos()
    if (
      initPos !== undefined &&
      this.view.state.selection instanceof NodeSelection &&
      this.view.state.selection.from === initPos
    ) {
      this.selectNode()
    }
    void this.resolveSrc(String(node.attrs.src || ''))
  }

  private hasInternalFocus(): boolean {
    const active = document.activeElement
    return Boolean(active && this.dom.contains(active))
  }

  collapseIfOpen(): boolean {
    if (!this.panelVisible && !this.selected) return false
    this.selected = false
    this.setPanelVisible(false)
    return true
  }

  private setPanelVisible(visible: boolean): void {
    if (visible && !this.view.editable) visible = false
    const changed = this.panelVisible !== visible
    this.panelVisible = visible
    this.dom.classList.toggle('md-image-selected', visible)
    this.dom.classList.toggle('md-expand', visible)
    this.mdBar.style.display = visible ? 'flex' : 'none'
    this.guiPanel.style.display = visible ? 'flex' : 'none'
    if (visible) {
      this.syncMdInput(false)
    }
    if (changed && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('markora-layout-change'))
    }
  }

  private commitAndExitToAfterImage(): void {
    this.selected = false
    this.setPanelVisible(false)
    const pos = this.getPos()
    if (pos !== undefined) {
      const nextPos = Math.min(pos + 1, this.view.state.doc.content.size)
      this.view.dispatch(
        this.view.state.tr.setSelection(TextSelection.create(this.view.state.doc, nextPos)).scrollIntoView()
      )
    }
    this.view.focus()
  }

  private async pickLocalImage(): Promise<void> {
    if (!window.markoraApi?.images?.selectImageDialog) return
    this.browsing = true
    try {
      const selectedPath = await window.markoraApi.images.selectImageDialog()
      if (selectedPath) {
        let nextSrc = selectedPath
        if (window.markoraApi.images.handleInsertedImage) {
          const ctx = this.getContext()
          const inserted = await window.markoraApi.images.handleInsertedImage({
            sourcePath: selectedPath,
            documentPath: ctx.documentPath,
            yamlRootUrl: ctx.yamlRootUrl
          })
          if (inserted.ok && inserted.markdownSrc) {
            nextSrc = inserted.markdownSrc
          }
        }
        this.srcInput.value = nextSrc
        this.updateAttrs({ src: nextSrc }, false)
      }
    } finally {
      this.browsing = false
      if (this.panelVisible) {
        this.srcInput.focus()
      }
    }
  }

  private applyAlignAttr(align: unknown): void {
    const a = align ? String(align).toLowerCase() : ''
    if (a === 'left' || a === 'center' || a === 'right') {
      this.dom.setAttribute('data-align', a)
    } else {
      this.dom.removeAttribute('data-align')
    }
  }

  private applyZoom(zoom: unknown): void {
    if (zoom && Number(zoom) > 0) {
      this.imgEl.style.zoom = `${Number(zoom)}%`
    } else {
      this.imgEl.style.zoom = ''
    }
  }

  private renderBrokenFallback(): void {
    const alt = String(this.node.attrs.alt || '').trim()
    const src = String(this.node.attrs.src || '').trim()
    this.errorEl.innerHTML = ''
    if (alt) {
      const altSpan = document.createElement('span')
      altSpan.className = 'md-img-error-alt'
      altSpan.textContent = alt
      this.errorEl.appendChild(altSpan)
      if (src) {
        const srcSpan = document.createElement('span')
        srcSpan.className = 'md-img-error-src'
        srcSpan.textContent = ` (${src})`
        this.errorEl.appendChild(srcSpan)
      }
    } else {
      this.errorEl.textContent = `Image not found: ${src}`
    }
  }

  private isHtmlSyntax(): boolean {
    const align = this.node.attrs.align ? String(this.node.attrs.align) : ''
    return this.node.attrs.syntax === 'html' || Boolean(this.node.attrs.zoom) || Boolean(align)
  }

  private applySyntaxInputLive(): boolean {
    const raw = this.mdInput.value
    const mdParsed = parseMarkdownImageSyntax(raw)
    if (mdParsed) {
      this.mdInput.classList.remove('is-invalid')
      const curAlt = String(this.node.attrs.alt || '')
      const curSrc = String(this.node.attrs.src || '')
      const curTitle = String(this.node.attrs.title || '')
      const modeChanged = this.isHtmlSyntax()
      if (modeChanged || mdParsed.alt !== curAlt || mdParsed.src !== curSrc || mdParsed.title !== curTitle) {
        this.lastSyntaxMode = 'markdown'
        this.updateAttrs(
          {
            alt: mdParsed.alt,
            src: mdParsed.src,
            title: mdParsed.title,
            syntax: 'markdown',
            align: null,
            zoom: null
          },
          false
        )
      }
      return true
    }

    const htmlParsed = parseHtmlImageSyntax(raw)
    if (htmlParsed) {
      this.mdInput.classList.remove('is-invalid')
      const curAlt = String(this.node.attrs.alt || '')
      const curSrc = String(this.node.attrs.src || '')
      const curTitle = String(this.node.attrs.title || '')
      const curAlign = this.node.attrs.align ? String(this.node.attrs.align) : null
      const curZoom = this.node.attrs.zoom ? Number(this.node.attrs.zoom) : null
      const modeChanged = !this.isHtmlSyntax()
      if (
        modeChanged ||
        htmlParsed.alt !== curAlt ||
        htmlParsed.src !== curSrc ||
        htmlParsed.title !== curTitle ||
        htmlParsed.align !== curAlign ||
        htmlParsed.zoom !== curZoom
      ) {
        this.lastSyntaxMode = 'html'
        this.updateAttrs(
          {
            alt: htmlParsed.alt,
            src: htmlParsed.src,
            title: htmlParsed.title,
            align: htmlParsed.align,
            zoom: htmlParsed.zoom,
            syntax: 'html'
          },
          false
        )
      }
      return true
    }

    this.mdInput.classList.add('is-invalid')
    return false
  }

  private syncMdInput(force: boolean): void {
    const isHtml = this.isHtmlSyntax()
    const nextMode: 'markdown' | 'html' = isHtml ? 'html' : 'markdown'
    const modeChanged = nextMode !== this.lastSyntaxMode
    this.lastSyntaxMode = nextMode

    this.mdBadge.textContent = isHtml ? 'HTML' : 'Markdown'
    this.mdBadge.classList.toggle('is-html', isHtml)
    this.mdInput.setAttribute('data-syntax-mode', nextMode)

    if (!force && !modeChanged && document.activeElement === this.mdInput) return
    this.mdInput.value = isHtml
      ? formatHtmlImageSyntax({
          src: String(this.node.attrs.src || ''),
          alt: String(this.node.attrs.alt || ''),
          title: String(this.node.attrs.title || ''),
          align: this.node.attrs.align ? String(this.node.attrs.align) : null,
          zoom: this.node.attrs.zoom ? Number(this.node.attrs.zoom) : null
        })
      : formatMarkdownImageSyntax(
          String(this.node.attrs.alt || ''),
          String(this.node.attrs.src || ''),
          String(this.node.attrs.title || '')
        )
    this.mdInput.classList.remove('is-invalid')
  }

  private syncUiState(): void {
    const align = this.node.attrs.align ? String(this.node.attrs.align) : ''
    const zoom = this.node.attrs.zoom ? Number(this.node.attrs.zoom) : 100
    const isHtml = this.isHtmlSyntax()

    this.applyAlignAttr(align)
    this.syntaxBtn.textContent = isHtml ? 'HTML' : 'MD'
    this.syntaxBtn.classList.toggle('active', isHtml)

    for (const [id, btn] of this.alignButtons) {
      btn.classList.toggle('active', align === id)
    }
    for (const [z, btn] of this.zoomButtons) {
      btn.classList.toggle('active', zoom === z)
    }
    this.syncMdInput(false)
    if (this.broken) this.renderBrokenFallback()
  }

  private updateAttrs(patch: Record<string, unknown>, preserveNodeSelection = true): void {
    if (!this.view.editable) return
    const pos = this.getPos()
    if (pos === undefined) return
    const tr = this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, ...patch })
    if (preserveNodeSelection && this.selected && !this.hasInternalFocus()) {
      tr.setSelection(NodeSelection.create(tr.doc, pos))
    }
    this.view.dispatch(tr)
  }

  private async resolveSrc(src: string): Promise<void> {
    const seq = ++this.resolveSeq
    if (!src) {
      this.broken = true
      this.imgEl.removeAttribute('src')
      this.imgEl.style.display = 'none'
      this.renderBrokenFallback()
      this.errorEl.style.display = 'inline-block'
      return
    }
    if (window.markoraApi?.images?.resolveImageUrl) {
      const ctx = this.getContext()
      const res = await window.markoraApi.images.resolveImageUrl({
        src,
        documentPath: ctx.documentPath,
        yamlRootUrl: ctx.yamlRootUrl
      })
      if (seq !== this.resolveSeq) return
      this.resolvedLocalPath = res.localPath
      this.imgEl.src = res.resolvedUrl || src
    } else {
      this.imgEl.src = src
    }
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false
    const srcChanged = node.attrs.src !== this.node.attrs.src
    this.node = node
    this.imgEl.alt = String(node.attrs.alt || '')
    this.imgEl.title = String(node.attrs.title || '')
    this.applyZoom(node.attrs.zoom)
    if (document.activeElement !== this.altInput) {
      this.altInput.value = String(node.attrs.alt || '')
    }
    if (srcChanged) {
      if (document.activeElement !== this.srcInput) {
        this.srcInput.value = String(node.attrs.src || '')
      }
      void this.resolveSrc(String(node.attrs.src || ''))
    }
    this.syncUiState()
    return true
  }

  selectNode(): void {
    if (!this.view.editable) return
    this.selected = true
    this.setPanelVisible(true)
  }

  deselectNode(): void {
    this.selected = false
    if (this.browsing || this.hasInternalFocus()) return
    this.setPanelVisible(false)
  }

  stopEvent(event: Event): boolean {
    const target = event.target as HTMLElement | null
    if (
      target &&
      (target === this.mdInput ||
        target === this.srcInput ||
        target === this.altInput ||
        target.closest('.md-image-md-bar') ||
        target.closest('.md-image-gui-panel'))
    ) {
      return true
    }
    return false
  }

  ignoreMutation(): boolean {
    return true
  }

  destroy(): void {
    activeImageViews.delete(this)
  }
}
