import { Schema, type MarkSpec, type NodeSpec } from 'prosemirror-model'
import { tableNodes } from 'prosemirror-tables'

export type AlertKind = 'note' | 'tip' | 'important' | 'warning' | 'caution'
export type DiagramKind = 'mermaid' | 'flow' | 'sequence'

const pmTableNodes = tableNodes({
  tableGroup: 'block',
  cellContent: 'paragraph+',
  cellAttributes: {
    align: {
      default: null,
      getFromDOM(dom) {
        return (dom as HTMLElement).style.textAlign || (dom as HTMLElement).getAttribute('align') || null
      },
      setDOMAttr(value, attrs) {
        if (value) {
          attrs.style = `${attrs.style ? `${attrs.style};` : ''}text-align: ${value}`
        }
      }
    }
  }
})

const nodes: Record<string, NodeSpec> = {
  doc: {
    content: 'yaml_front_matter? block+'
  },
  yaml_front_matter: {
    attrs: { content: { default: '' } },
    atom: true,
    isolating: true,
    selectable: true,
    parseDOM: [
      {
        tag: 'pre.md-meta-block',
        getAttrs(dom) {
          return { content: (dom as HTMLElement).textContent || '' }
        }
      }
    ],
    toDOM(node) {
      return ['pre', { class: 'md-meta-block' }, String(node.attrs.content || '')]
    }
  },
  paragraph: {
    content: 'inline*',
    group: 'block',
    parseDOM: [{ tag: 'p' }],
    toDOM() {
      return ['p', 0]
    }
  },
  heading: {
    attrs: { level: { default: 1 }, id: { default: '' } },
    content: 'inline*',
    group: 'block',
    defining: true,
    parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({
      tag: `h${level}`,
      getAttrs: (dom: HTMLElement | string) => ({
        level,
        id: typeof dom === 'string' ? '' : dom.getAttribute('id') || ''
      })
    })),
    toDOM(node) {
      const attrs: Record<string, string> = {}
      if (node.attrs.id) attrs.id = String(node.attrs.id)
      return [`h${node.attrs.level}`, attrs, 0]
    }
  },
  blockquote: {
    content: 'block+',
    group: 'block',
    defining: true,
    parseDOM: [{ tag: 'blockquote:not(.md-alert)' }],
    toDOM() {
      return ['blockquote', 0]
    }
  },
  alert_block: {
    attrs: { alertType: { default: 'note' } },
    content: 'block+',
    group: 'block',
    defining: true,
    parseDOM: [
      {
        tag: 'div.md-alert',
        getAttrs(dom) {
          const el = dom as HTMLElement
          return { alertType: el.getAttribute('data-alert-type') || 'note' }
        }
      }
    ],
    toDOM(node) {
      const alertType = String(node.attrs.alertType || 'note')
      const titleMap: Record<string, string> = {
        note: 'Note',
        tip: 'Tip',
        important: 'Important',
        warning: 'Warning',
        caution: 'Caution'
      }
      return [
        'div',
        { class: `md-alert md-alert-${alertType}`, 'data-alert-type': alertType },
        ['div', { class: `md-alert-header md-alert-text-${alertType}`, contenteditable: 'false' }, titleMap[alertType] || 'Note'],
        ['div', { class: 'md-alert-body' }, 0]
      ]
    }
  },
  bullet_list: {
    content: 'list_item+',
    group: 'block',
    parseDOM: [{ tag: 'ul:not([data-task-list="true"])' }],
    toDOM() {
      return ['ul', 0]
    }
  },
  ordered_list: {
    attrs: { order: { default: 1 } },
    content: 'list_item+',
    group: 'block',
    parseDOM: [
      {
        tag: 'ol',
        getAttrs(dom) {
          const start = (dom as HTMLElement).getAttribute('start')
          return { order: start ? Number(start) || 1 : 1 }
        }
      }
    ],
    toDOM(node) {
      return node.attrs.order === 1 ? ['ol', 0] : ['ol', { start: String(node.attrs.order) }, 0]
    }
  },
  list_item: {
    content: 'paragraph block*',
    defining: true,
    parseDOM: [{ tag: 'li:not(.md-task-list-item)' }],
    toDOM() {
      return ['li', 0]
    }
  },
  task_list: {
    content: 'task_item+',
    group: 'block',
    parseDOM: [{ tag: 'ul[data-task-list="true"]' }],
    toDOM() {
      return ['ul', { class: 'task-list', 'data-task-list': 'true' }, 0]
    }
  },
  task_item: {
    attrs: { checked: { default: false } },
    content: 'paragraph block*',
    defining: true,
    parseDOM: [
      {
        tag: 'li.md-task-list-item',
        getAttrs(dom) {
          const el = dom as HTMLElement
          return { checked: el.getAttribute('data-checked') === 'true' }
        }
      }
    ],
    toDOM(node) {
      const checked = Boolean(node.attrs.checked)
      return [
        'li',
        {
          class: `md-task-list-item${checked ? ' task-list-done' : ''}`,
          'data-checked': checked ? 'true' : 'false'
        },
        0
      ]
    }
  },
  code_block: {
    attrs: { language: { default: '' } },
    content: 'text*',
    marks: '',
    group: 'block',
    code: true,
    defining: true,
    parseDOM: [
      {
        tag: 'pre.md-fences',
        preserveWhitespace: 'full',
        getAttrs(dom) {
          return { language: (dom as HTMLElement).getAttribute('data-lang') || '' }
        }
      },
      {
        tag: 'pre',
        preserveWhitespace: 'full',
        getAttrs(dom) {
          const code = (dom as HTMLElement).querySelector('code')
          const cls = code?.className || ''
          const m = cls.match(/language-([^\s]+)/)
          return { language: m ? m[1] : '' }
        }
      }
    ],
    toDOM(node) {
      const lang = String(node.attrs.language || '')
      return ['pre', { class: 'md-fences', 'data-lang': lang }, ['code', { class: lang ? `language-${lang}` : '' }, 0]]
    }
  },
  math_block: {
    attrs: { content: { default: '' } },
    group: 'block',
    atom: true,
    selectable: true,
    parseDOM: [
      {
        tag: 'div.md-math-block',
        getAttrs(dom) {
          return { content: (dom as HTMLElement).getAttribute('data-tex') || (dom as HTMLElement).textContent || '' }
        }
      }
    ],
    toDOM(node) {
      return ['div', { class: 'md-math-block md-rawblock', 'data-tex': String(node.attrs.content || '') }, String(node.attrs.content || '')]
    }
  },
  diagram_block: {
    attrs: {
      kind: { default: 'mermaid' },
      content: { default: '' }
    },
    group: 'block',
    atom: true,
    selectable: true,
    parseDOM: [
      {
        tag: 'div.md-diagram-block',
        getAttrs(dom) {
          const el = dom as HTMLElement
          return {
            kind: el.getAttribute('data-diagram-kind') || 'mermaid',
            content: el.getAttribute('data-diagram-code') || ''
          }
        }
      }
    ],
    toDOM(node) {
      return [
        'div',
        {
          class: 'md-diagram-block md-fences-advanced md-rawblock',
          'data-diagram-kind': String(node.attrs.kind || 'mermaid'),
          'data-diagram-code': String(node.attrs.content || '')
        },
        String(node.attrs.content || '')
      ]
    }
  },
  html_block: {
    attrs: { content: { default: '' } },
    group: 'block',
    atom: true,
    selectable: true,
    parseDOM: [
      {
        tag: 'div.md-html-block',
        getAttrs(dom) {
          return { content: (dom as HTMLElement).getAttribute('data-html') || '' }
        }
      }
    ],
    toDOM(node) {
      return ['div', { class: 'md-html-block md-rawblock', 'data-html': String(node.attrs.content || '') }]
    }
  },
  toc_block: {
    group: 'block',
    atom: true,
    selectable: true,
    parseDOM: [{ tag: 'div.md-toc' }],
    toDOM() {
      return ['div', { class: 'md-toc' }, '[toc]']
    }
  },
  footnote_def: {
    attrs: { label: { default: '1' } },
    content: 'inline*',
    group: 'block',
    defining: true,
    parseDOM: [
      {
        tag: 'div.md-footnote-def',
        getAttrs(dom) {
          return { label: (dom as HTMLElement).getAttribute('data-label') || '1' }
        }
      }
    ],
    toDOM(node) {
      const label = String(node.attrs.label || '1')
      return [
        'div',
        { class: 'md-footnote-def', 'data-label': label },
        ['span', { class: 'md-footnote-def-label', contenteditable: 'false' }, `[^${label}]:`],
        ['span', { class: 'md-footnote-def-content' }, 0]
      ]
    }
  },
  horizontal_rule: {
    group: 'block',
    parseDOM: [{ tag: 'hr' }],
    toDOM() {
      return ['hr']
    }
  },
  ...pmTableNodes,

  // Inline nodes
  text: {
    group: 'inline'
  },
  hard_break: {
    inline: true,
    group: 'inline',
    selectable: false,
    parseDOM: [{ tag: 'br' }],
    toDOM() {
      return ['br']
    }
  },
  inline_math: {
    attrs: { content: { default: '' } },
    inline: true,
    group: 'inline',
    atom: true,
    selectable: true,
    parseDOM: [
      {
        tag: 'span.md-inline-math',
        getAttrs(dom) {
          return { content: (dom as HTMLElement).getAttribute('data-tex') || '' }
        }
      }
    ],
    toDOM(node) {
      return ['span', { class: 'md-inline-math', 'data-tex': String(node.attrs.content || '') }, `$${node.attrs.content}$`]
    }
  },
  image: {
    attrs: {
      src: { default: '' },
      alt: { default: '' },
      title: { default: '' },
      zoom: { default: null },
      align: { default: null },
      syntax: { default: 'markdown' }
    },
    inline: true,
    group: 'inline',
    draggable: false,
    atom: true,
    parseDOM: [
      {
        tag: 'img[src]',
        getAttrs(dom) {
          const el = dom as HTMLElement
          const zoomStr = el.style.zoom || el.getAttribute('data-zoom') || ''
          const zoom = zoomStr ? parseInt(zoomStr, 10) || null : null
          const rawAlign =
            el.getAttribute('data-align') ||
            el.getAttribute('align') ||
            el.parentElement?.getAttribute('align') ||
            ''
          const align = ['left', 'center', 'right'].includes(rawAlign.toLowerCase())
            ? rawAlign.toLowerCase()
            : null
          return {
            src: el.getAttribute('src') || '',
            alt: el.getAttribute('alt') || '',
            title: el.getAttribute('title') || '',
            zoom,
            align,
            syntax: el.getAttribute('data-syntax') || (zoom || align ? 'html' : 'markdown')
          }
        }
      }
    ],
    toDOM(node) {
      const attrs: Record<string, string> = {
        src: String(node.attrs.src || ''),
        alt: String(node.attrs.alt || '')
      }
      if (node.attrs.title) attrs.title = String(node.attrs.title)
      if (node.attrs.zoom) attrs.style = `zoom: ${node.attrs.zoom}%;`
      if (node.attrs.align) attrs['data-align'] = String(node.attrs.align)
      return ['img', attrs]
    }
  },
  footnote_ref: {
    attrs: { label: { default: '1' } },
    inline: true,
    group: 'inline',
    atom: true,
    parseDOM: [
      {
        tag: 'sup.md-footnote',
        getAttrs(dom) {
          return { label: (dom as HTMLElement).getAttribute('data-label') || '1' }
        }
      }
    ],
    toDOM(node) {
      const label = String(node.attrs.label || '1')
      return ['sup', { class: 'md-footnote', 'data-label': label }, `[${label}]`]
    }
  }
}

const marks: Record<string, MarkSpec> = {
  link: {
    attrs: {
      href: { default: '' },
      title: { default: '' }
    },
    inclusive: false,
    parseDOM: [
      {
        tag: 'a[href]',
        getAttrs(dom) {
          const el = dom as HTMLElement
          return {
            href: el.getAttribute('href') || '',
            title: el.getAttribute('title') || ''
          }
        }
      }
    ],
    toDOM(node) {
      const attrs: Record<string, string> = { href: String(node.attrs.href || '') }
      if (node.attrs.title) attrs.title = String(node.attrs.title)
      return ['a', attrs, 0]
    }
  },
  strong: {
    inclusive: false,
    parseDOM: [
      { tag: 'strong' },
      { tag: 'b' },
      {
        style: 'font-weight',
        getAttrs: (value) => (/^(bold(er)?|[5-9]\d{2})$/i.test(String(value).trim()) ? null : false)
      }
    ],
    toDOM() {
      return ['strong', 0]
    }
  },
  em: {
    inclusive: false,
    parseDOM: [
      { tag: 'em' },
      { tag: 'i' },
      {
        style: 'font-style',
        getAttrs: (value) => (String(value).trim().toLowerCase() === 'italic' ? null : false)
      }
    ],
    toDOM() {
      return ['em', 0]
    }
  },
  strike: {
    inclusive: false,
    parseDOM: [
      { tag: 'del' },
      { tag: 's' },
      { tag: 'strike' },
      {
        style: 'text-decoration',
        getAttrs: (value) => (/\bline-through\b/i.test(String(value)) ? null : false)
      },
      {
        style: 'text-decoration-line',
        getAttrs: (value) => (/\bline-through\b/i.test(String(value)) ? null : false)
      }
    ],
    toDOM() {
      return ['del', 0]
    }
  },
  underline: {
    inclusive: false,
    parseDOM: [
      { tag: 'u' },
      {
        style: 'text-decoration',
        getAttrs: (value) => (/\bunderline\b/i.test(String(value)) ? null : false)
      },
      {
        style: 'text-decoration-line',
        getAttrs: (value) => (/\bunderline\b/i.test(String(value)) ? null : false)
      }
    ],
    toDOM() {
      return ['u', 0]
    }
  },
  highlight: {
    inclusive: false,
    parseDOM: [{ tag: 'mark' }],
    toDOM() {
      return ['mark', 0]
    }
  },
  superscript: {
    inclusive: false,
    parseDOM: [{ tag: 'sup:not(.md-footnote)' }],
    toDOM() {
      return ['sup', 0]
    }
  },
  subscript: {
    inclusive: false,
    parseDOM: [{ tag: 'sub' }],
    toDOM() {
      return ['sub', 0]
    }
  },
  code: {
    inclusive: false,
    excludes: '_',
    parseDOM: [{ tag: 'code' }],
    toDOM() {
      return ['code', 0]
    }
  }
}

export const markoraSchema = new Schema({ nodes, marks })
