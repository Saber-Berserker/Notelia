import { EditorState as CMState, Compartment, type ChangeSpec, type Extension } from '@codemirror/state'
import { EditorView as CMView, keymap as cmKeymap, lineNumbers, drawSelection } from '@codemirror/view'
import { defaultKeymap, indentWithTab, toggleComment } from '@codemirror/commands'
import {
  HighlightStyle,
  LanguageDescription,
  syntaxHighlighting,
  bracketMatching
} from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { tags as t } from '@lezer/highlight'
import { oneDark } from '@codemirror/theme-one-dark'
import type { AppSettings } from '@shared/types'

/**
 * High-contrast GitHub Light syntax palette for fenced code blocks:
 * vivid crimson keywords, purple functions/defs, bright royal-blue numbers/operators/attrs,
 * rich emerald strings/tags, warm amber types, and crisp slate italic comments.
 */
export const githubLightHighlightStyle = HighlightStyle.define([
  {
    tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.definitionKeyword, t.operatorKeyword, t.modifier],
    color: '#cf222e',
    fontWeight: '600'
  },
  {
    tag: [
      t.function(t.variableName),
      t.function(t.propertyName),
      t.definition(t.variableName),
      t.definition(t.propertyName),
      t.labelName
    ],
    color: '#8250df'
  },
  { tag: [t.standard(t.variableName)], color: '#0550ae', fontWeight: '500' },
  { tag: [t.typeName, t.className, t.namespace, t.macroName], color: '#953800', fontWeight: '500' },
  {
    tag: [
      t.atom,
      t.bool,
      t.null,
      t.self,
      t.number,
      t.integer,
      t.float,
      t.constant(t.variableName),
      t.constant(t.propertyName)
    ],
    color: '#0550ae'
  },
  { tag: [t.propertyName, t.attributeName], color: '#0550ae' },
  { tag: [t.special(t.variableName), t.local(t.variableName)], color: '#953800' },
  { tag: [t.variableName], color: '#24292f' },
  { tag: [t.string, t.character, t.attributeValue], color: '#116329' },
  { tag: [t.special(t.string), t.regexp, t.escape], color: '#b35900' },
  {
    tag: [
      t.operator,
      t.definitionOperator,
      t.compareOperator,
      t.arithmeticOperator,
      t.logicOperator,
      t.bitwiseOperator,
      t.updateOperator,
      t.derefOperator
    ],
    color: '#0550ae'
  },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#6e7781', fontStyle: 'italic' },
  { tag: [t.meta, t.processingInstruction, t.annotation], color: '#8250df' },
  { tag: [t.tagName], color: '#116329', fontWeight: '600' },
  {
    tag: [t.bracket, t.squareBracket, t.paren, t.brace, t.angleBracket, t.punctuation, t.separator],
    color: '#57606a'
  },
  { tag: [t.heading], color: '#0550ae', fontWeight: '700' },
  { tag: [t.quote], color: '#116329' },
  { tag: [t.link, t.url], color: '#0969da', textDecoration: 'underline' },
  { tag: [t.strong], fontWeight: '700' },
  { tag: [t.emphasis], fontStyle: 'italic' },
  { tag: [t.strikethrough], textDecoration: 'line-through' },
  { tag: [t.inserted], color: '#116329', backgroundColor: 'rgba(46, 160, 67, 0.14)' },
  { tag: [t.deleted], color: '#82071e', backgroundColor: 'rgba(255, 129, 130, 0.2)' },
  { tag: [t.invalid], color: '#cf222e', textDecoration: 'underline wavy' }
])

export const typoraLightHighlightStyle = githubLightHighlightStyle

const githubLightCodeTheme = CMView.theme({
  '&': { color: '#24292f' },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'rgba(9, 105, 218, 0.16)',
    outline: '1px solid rgba(9, 105, 218, 0.38)',
    borderRadius: '2px'
  }
})

/**
 * Fallback `# ` line-comment toggle when a code block has no language specified (or a language
 * without built-in commentTokens such as plaintext / JSON).
 */
export function toggleFallbackHashComment(view: CMView): boolean {
  const { state } = view
  const lineNumbersSet = new Set<number>()
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from).number
    const endPos = range.to > range.from && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to
    const endLine = state.doc.lineAt(endPos).number
    for (let ln = startLine; ln <= endLine; ln++) {
      lineNumbersSet.add(ln)
    }
  }
  const lines = Array.from(lineNumbersSet)
    .sort((a, b) => a - b)
    .map((ln) => state.doc.line(ln))
  if (lines.length === 0) return false

  const nonEmpty = lines.filter((l) => l.text.trim().length > 0)
  const targetLines = nonEmpty.length > 0 ? nonEmpty : lines
  const allCommented = targetLines.every((l) => /^\s*#/.test(l.text))

  const changes: ChangeSpec[] = []
  if (allCommented) {
    for (const l of targetLines) {
      const m = l.text.match(/^(\s*)# ?/)
      if (m) {
        const prefixStart = l.from + m[1].length
        const removeLen = m[0].length - m[1].length
        changes.push({ from: prefixStart, to: prefixStart + removeLen, insert: '' })
      }
    }
  } else {
    let minIndent = Infinity
    for (const l of targetLines) {
      if (l.text.trim().length === 0) continue
      const indent = l.text.match(/^(\s*)/)?.[1].length ?? 0
      if (indent < minIndent) minIndent = indent
    }
    if (!Number.isFinite(minIndent)) minIndent = 0
    for (const l of targetLines) {
      const pos = l.from + Math.min(minIndent, l.text.length)
      changes.push({ from: pos, to: pos, insert: '# ' })
    }
  }

  if (changes.length === 0) return false
  view.dispatch(state.update({ changes, userEvent: 'input' }))
  return true
}

/**
 * Language-aware Ctrl+/ commenting inside WYSIWYG fenced code blocks:
 * - Uses the active language's native comment syntax automatically (//, #, --, /* * /, <!-- -->, etc.)
 * - Falls back cleanly to `# ` line comments when no language is specified or language has no commentTokens.
 */
export function toggleCodeBlockComment(view: CMView): boolean {
  const head = view.state.selection.main.head
  const tokens = view.state.languageDataAt<{ line?: string; block?: { open: string; close: string } }>(
    'commentTokens',
    head
  )
  const hasNativeComment = tokens.some(
    (entry) => Boolean(entry && (entry.line || (entry.block && entry.block.open && entry.block.close)))
  )
  if (hasNativeComment) {
    return toggleComment(view)
  }
  return toggleFallbackHashComment(view)
}

const LANGUAGE_ALIAS_MAP: Record<string, string> = {
  sh: 'bash',
  shell: 'bash',
  shellscript: 'bash',
  zsh: 'bash',
  console: 'bash',
  terminal: 'bash',
  bat: 'bash',
  cmd: 'bash',
  dos: 'bash',
  ps: 'powershell',
  ps1: 'powershell',
  pwsh: 'powershell',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  py: 'python',
  py3: 'python',
  rb: 'ruby',
  rs: 'rust',
  golang: 'go',
  yml: 'yaml',
  md: 'markdown',
  cs: 'c#',
  csharp: 'c#',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  h: 'c',
  hpp: 'cpp',
  kt: 'kotlin',
  docker: 'dockerfile',
  conf: 'ini',
  cfg: 'ini',
  env: 'ini',
  dotenv: 'ini',
  jsonc: 'json',
  svg: 'xml',
  htm: 'html',
  postgres: 'postgresql',
  pgsql: 'postgresql',
  mysql: 'mysql',
  sqlite: 'sql',
  tex: 'stex',
  latex: 'stex'
}

const languageCache = new Map<string, Promise<Extension>>()

export function matchCodeMirrorLanguageDescription(lang: string): LanguageDescription | null {
  const raw = (lang || '').trim().toLowerCase()
  if (!raw) return null
  const mapped = LANGUAGE_ALIAS_MAP[raw] || raw
  return (
    LanguageDescription.matchLanguageName(languages, mapped, true) ||
    LanguageDescription.matchLanguageName(languages, raw, true) ||
    LanguageDescription.matchFilename(languages, `file.${mapped}`) ||
    LanguageDescription.matchFilename(languages, `file.${raw}`) ||
    null
  )
}

export function loadCodeMirrorLanguage(lang: string): Promise<Extension> {
  const raw = (lang || '').trim().toLowerCase()
  if (!raw) return Promise.resolve([])
  const desc = matchCodeMirrorLanguageDescription(raw)
  if (!desc) return Promise.resolve([])
  const cacheKey = desc.name.toLowerCase()
  const existing = languageCache.get(cacheKey)
  if (existing) return existing
  const promise = desc
    .load()
    .then((support) => support as Extension)
    .catch(() => [] as Extension)
  languageCache.set(cacheKey, promise)
  return promise
}

export interface MountedCodeMirrorBlock {
  view: CMView
  applyLanguage: (lang: string) => void
  syncAppearance: (isDark: boolean, settings?: AppSettings) => void
  setDocText: (text: string) => void
  setSelection: (anchor: number, head: number) => void
  focus: () => void
  isFocused: () => boolean
  getSelectionHead: () => number
  getText: () => string
  destroy: () => void
}

export interface MountCodeMirrorBlockOptions {
  parent: HTMLElement
  initialText: string
  initialLang: string
  isDark: boolean
  settings: AppSettings
  onDocChange: (nextText: string) => void
  onEscape: (unit: 'line' | 'char', dir: -1 | 1) => boolean
  onExitAfter: () => boolean
  onDeleteIfEmpty: () => boolean
  onSelectAllDocument: () => boolean
}

export function mountCodeMirrorBlock(opts: MountCodeMirrorBlockOptions): MountedCodeMirrorBlock {
  const langCompartment = new Compartment()
  const lineNumCompartment = new Compartment()
  const wrapCompartment = new Compartment()
  const themeCompartment = new Compartment()

  let updating = false
  let destroyed = false
  let langLoadSeq = 0
  let currentSettings = opts.settings

  const view = new CMView({
    parent: opts.parent,
    state: CMState.create({
      doc: opts.initialText,
      extensions: [
        drawSelection(),
        bracketMatching(),
        langCompartment.of([]),
        lineNumCompartment.of(opts.settings.showLineNumbersForFence ? lineNumbers() : []),
        wrapCompartment.of(opts.settings.noLineWrapping ? [] : CMView.lineWrapping),
        themeCompartment.of(
          opts.isDark ? oneDark : [githubLightCodeTheme, syntaxHighlighting(githubLightHighlightStyle)]
        ),
        CMView.domEventHandlers({
          copy(evt, cmView) {
            if (cmView.state.selection.main.empty && !currentSettings.lineWiseCopyCut) {
              evt.preventDefault()
              return true
            }
            return false
          },
          cut(evt, cmView) {
            if (cmView.state.selection.main.empty && !currentSettings.lineWiseCopyCut) {
              evt.preventDefault()
              return true
            }
            return false
          }
        }),
        cmKeymap.of([
          { key: 'Mod-/', run: toggleCodeBlockComment },
          {
            key: 'Mod-a',
            run: () => {
              const sel = view.state.selection.main
              const len = view.state.doc.length
              if (len === 0 || (sel.from === 0 && sel.to === len)) {
                return opts.onSelectAllDocument()
              }
              view.dispatch({ selection: { anchor: 0, head: len } })
              return true
            }
          },
          {
            key: 'ArrowUp',
            run: () => {
              const sel = view.state.selection.main
              if (!sel.empty) return false
              if (view.state.doc.lineAt(sel.head).number !== 1) return false
              return opts.onEscape('line', -1)
            }
          },
          {
            key: 'ArrowLeft',
            run: () => {
              const sel = view.state.selection.main
              if (!sel.empty || sel.head !== 0) return false
              return opts.onEscape('char', -1)
            }
          },
          {
            key: 'ArrowDown',
            run: () => {
              const sel = view.state.selection.main
              if (!sel.empty) return false
              if (view.state.doc.lineAt(sel.head).number !== view.state.doc.lines) return false
              return opts.onEscape('line', 1)
            }
          },
          {
            key: 'ArrowRight',
            run: () => {
              const sel = view.state.selection.main
              if (!sel.empty || sel.head !== view.state.doc.length) return false
              return opts.onEscape('char', 1)
            }
          },
          { key: 'Ctrl-Enter', run: () => opts.onExitAfter() },
          { key: 'Mod-Enter', run: () => opts.onExitAfter() },
          {
            key: 'Backspace',
            run: () => {
              if (view.state.doc.length > 0) return false
              return opts.onDeleteIfEmpty()
            }
          },
          indentWithTab,
          ...defaultKeymap
        ]),
        CMView.updateListener.of((update) => {
          if (update.docChanged && !updating) {
            opts.onDocChange(update.state.doc.toString())
          }
        })
      ]
    })
  })

  const applyLanguage = (lang: string): void => {
    const seq = ++langLoadSeq
    if (!lang.trim()) {
      if (!destroyed) {
        view.dispatch({ effects: langCompartment.reconfigure([]) })
      }
      return
    }
    void loadCodeMirrorLanguage(lang).then((ext) => {
      if (destroyed || seq !== langLoadSeq) return
      view.dispatch({ effects: langCompartment.reconfigure(ext) })
    })
  }

  if (opts.initialLang) {
    applyLanguage(opts.initialLang)
  }

  return {
    view,
    applyLanguage,
    syncAppearance(isDark: boolean, settings?: AppSettings) {
      if (destroyed) return
      const effects = [
        themeCompartment.reconfigure(
          isDark ? oneDark : [githubLightCodeTheme, syntaxHighlighting(githubLightHighlightStyle)]
        )
      ]
      if (settings) {
        currentSettings = settings
        effects.push(lineNumCompartment.reconfigure(settings.showLineNumbersForFence ? lineNumbers() : []))
        effects.push(wrapCompartment.reconfigure(settings.noLineWrapping ? [] : CMView.lineWrapping))
      }
      view.dispatch({ effects })
    },
    setDocText(nextText: string) {
      if (destroyed) return
      const curText = view.state.doc.toString()
      if (curText === nextText) return
      updating = true
      try {
        view.dispatch({ changes: { from: 0, to: curText.length, insert: nextText } })
      } finally {
        updating = false
      }
    },
    setSelection(anchor: number, head: number) {
      if (destroyed) return
      view.focus()
      updating = true
      try {
        const maxLen = view.state.doc.length
        const a = Math.max(0, Math.min(anchor, maxLen))
        const h = Math.max(0, Math.min(head, maxLen))
        view.dispatch({ selection: { anchor: a, head: h } })
      } finally {
        updating = false
      }
      if (document.activeElement !== view.contentDOM) {
        requestAnimationFrame(() => {
          if (!destroyed) view.focus()
        })
      }
    },
    focus() {
      if (!destroyed) view.focus()
    },
    isFocused() {
      return !destroyed && document.activeElement === view.contentDOM
    },
    getSelectionHead() {
      return view.state.selection.main.head
    },
    getText() {
      return view.state.doc.toString()
    },
    destroy() {
      destroyed = true
      view.destroy()
    }
  }
}
