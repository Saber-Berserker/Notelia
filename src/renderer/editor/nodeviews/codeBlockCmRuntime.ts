import { EditorState as CMState, Compartment, RangeSetBuilder, StateEffect, StateField, type ChangeSpec, type Extension } from '@codemirror/state'
import { Decoration, EditorView as CMView, keymap as cmKeymap, lineNumbers, drawSelection, type DecorationSet } from '@codemirror/view'
import {
  defaultKeymap,
  deleteLine,
  history,
  historyKeymap,
  indentMore,
  indentLess,
  indentWithTab,
  moveLineDown,
  moveLineUp,
  redo as cmRedo,
  selectLine,
  toggleComment,
  undo as cmUndo
} from '@codemirror/commands'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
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

export interface CodeLangSuggestion {
  id: string
  label: string
}

const POPULAR_LANG_IDS = [
  'javascript',
  'typescript',
  'python',
  'bash',
  'json',
  'html',
  'css',
  'sql',
  'java',
  'c',
  'cpp',
  'csharp',
  'go',
  'rust',
  'yaml',
  'markdown',
  'powershell',
  'dockerfile',
  'xml',
  'php',
  'ruby',
  'swift',
  'kotlin',
  'mermaid',
  'flow',
  'sequence',
  'math',
  'plaintext'
]

let cachedLangCatalog: Array<{ id: string; label: string; aliases: string[]; popularRank: number }> | null = null

function getLangCatalog(): Array<{ id: string; label: string; aliases: string[]; popularRank: number }> {
  if (cachedLangCatalog) return cachedLangCatalog
  const seen = new Set<string>()
  const entries: Array<{ id: string; label: string; aliases: string[]; popularRank: number }> = []

  const addEntry = (id: string, label: string, aliases: string[]): void => {
    const norm = id.trim().toLowerCase()
    if (!norm || seen.has(norm)) return
    seen.add(norm)
    const rankIdx = POPULAR_LANG_IDS.indexOf(norm)
    entries.push({
      id: norm,
      label,
      aliases: Array.from(new Set([norm, label.toLowerCase(), ...aliases.map((a) => a.toLowerCase())])),
      popularRank: rankIdx >= 0 ? rankIdx : 999
    })
  }

  // Special diagram & math fenced block identifiers supported by Notelia / Typora
  addEntry('mermaid', 'Mermaid Diagram', ['mermaid'])
  addEntry('flow', 'Flowchart', ['flow', 'flowchart'])
  addEntry('sequence', 'Sequence Diagram', ['sequence'])
  addEntry('math', 'Math (LaTeX)', ['math', 'tex', 'latex'])
  addEntry('plaintext', 'Plain Text', ['text', 'txt', 'plain'])
  addEntry('bash', 'Bash / Shell', ['sh', 'shell', 'zsh', 'console', 'terminal'])
  addEntry('cpp', 'C++', ['c++', 'cc', 'cxx'])
  addEntry('csharp', 'C#', ['cs', 'c#'])

  for (const desc of languages) {
    const cleanName = desc.name.toLowerCase().replace(/\s+/g, '')
    const primaryId = /^[a-z0-9_+#.-]+$/.test(cleanName) ? cleanName : desc.alias[0] || cleanName
    addEntry(primaryId, desc.name, [...desc.alias, ...desc.extensions])
  }

  entries.sort((a, b) => a.popularRank - b.popularRank || a.id.localeCompare(b.id))
  cachedLangCatalog = entries
  return entries
}

/**
 * T15 (Typora): Ranks and returns autocomplete language suggestions for code block language input.
 */
export function suggestCodeMirrorLanguages(query: string, limit = 12): CodeLangSuggestion[] {
  const q = (query || '').trim().toLowerCase()
  const catalog = getLangCatalog()
  if (!q) {
    return catalog.slice(0, limit).map(({ id, label }) => ({ id, label }))
  }

  const scored: Array<{ entry: (typeof catalog)[number]; score: number }> = []
  for (const entry of catalog) {
    let score = 0
    if (entry.id === q || entry.label.toLowerCase() === q) score = 1000
    else if (entry.aliases.includes(q)) score = 950
    else if (entry.id.startsWith(q)) score = 800
    else if (entry.label.toLowerCase().startsWith(q)) score = 750
    else if (entry.aliases.some((a) => a.startsWith(q))) score = 700
    else if (entry.id.includes(q) || entry.label.toLowerCase().includes(q)) score = 500
    else if (entry.aliases.some((a) => a.includes(q))) score = 400
    if (score > 0) {
      scored.push({ entry, score: score - Math.min(entry.popularRank, 100) * 0.1 })
    }
  }
  scored.sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
  return scored.slice(0, limit).map(({ entry }) => ({ id: entry.id, label: entry.label }))
}

export interface CodeBlockSearchParams {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  useRegexp: boolean
}

const setCodeSearchEffect = StateEffect.define<CodeBlockSearchParams | null>()

function buildCodeSearchDecorations(docText: string, params: CodeBlockSearchParams | null): DecorationSet {
  if (!params || !params.query) return Decoration.none
  let regex: RegExp
  try {
    const raw = params.useRegexp ? params.query : params.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pat = params.wholeWord ? `\\b${raw}\\b` : raw
    regex = new RegExp(pat, params.caseSensitive ? 'g' : 'gi')
  } catch {
    return Decoration.none
  }
  const builder = new RangeSetBuilder<Decoration>()
  const mark = Decoration.mark({ class: 'search-match-highlight' })
  let m: RegExpExecArray | null
  let count = 0
  while ((m = regex.exec(docText)) !== null && count < 500) {
    if (m[0].length === 0) {
      regex.lastIndex += 1
      continue
    }
    builder.add(m.index, m.index + m[0].length, mark)
    count += 1
  }
  return builder.finish()
}

const codeSearchField = StateField.define<{ params: CodeBlockSearchParams | null; decorations: DecorationSet }>({
  create() {
    return { params: null, decorations: Decoration.none }
  },
  update(prev, tr) {
    let params = prev.params
    let changed = false
    for (const e of tr.effects) {
      if (e.is(setCodeSearchEffect)) {
        params = e.value
        changed = true
      }
    }
    if (changed || tr.docChanged) {
      return { params, decorations: buildCodeSearchDecorations(tr.state.doc.toString(), params) }
    }
    return prev
  },
  provide: (f) => CMView.decorations.from(f, (v) => v.decorations)
})

export interface MountedCodeMirrorBlock {
  view: CMView
  applyLanguage: (lang: string) => void
  syncAppearance: (isDark: boolean, settings?: AppSettings) => void
  setReadonly: (readonly: boolean) => void
  setSearchHighlight: (params: CodeBlockSearchParams | null) => void
  setDocText: (text: string) => void
  setSelection: (anchor: number, head: number) => void
  execAction: (action: 'move-up' | 'move-down' | 'select-line' | 'select-word' | 'delete-block' | 'indent' | 'outdent' | 'undo' | 'redo') => boolean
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
  readonly?: boolean
  settings: AppSettings
  onDocChange: (nextText: string) => void
  onEscape: (unit: 'line' | 'char', dir: -1 | 1) => boolean
  onExitAfter: () => boolean
  onUnwrapToParagraph: (preservedText: string) => boolean
  onSelectAllDocument: () => boolean
}

export function mountCodeMirrorBlock(opts: MountCodeMirrorBlockOptions): MountedCodeMirrorBlock {
  const langCompartment = new Compartment()
  const lineNumCompartment = new Compartment()
  const wrapCompartment = new Compartment()
  const themeCompartment = new Compartment()
  const closeBracketsCompartment = new Compartment()
  const readonlyCompartment = new Compartment()

  let updating = false
  let destroyed = false
  let langLoadSeq = 0
  let currentSettings = opts.settings

  const buildCloseBracketsExt = (s: AppSettings): Extension =>
    s.autoPairBrackets ? [closeBrackets(), cmKeymap.of(closeBracketsKeymap)] : []

  const buildReadonlyExt = (ro: boolean): Extension =>
    ro ? [CMState.readOnly.of(true), CMView.editable.of(false)] : []

  const view: CMView = new CMView({
    parent: opts.parent,
    state: CMState.create({
      doc: opts.initialText,
      extensions: [
        history(),
        drawSelection(),
        bracketMatching(),
        codeSearchField,
        readonlyCompartment.of(buildReadonlyExt(Boolean(opts.readonly))),
        closeBracketsCompartment.of(buildCloseBracketsExt(opts.settings)),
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
          // T13: `{|}` / `(|)` / `[|]` Enter explodes neatly with indentation!
          {
            key: 'Enter',
            run: (cmView) => {
              if (!currentSettings.autoPairBrackets) return false
              const sel = cmView.state.selection.main
              if (!sel.empty) return false
              const pos = sel.head
              const before = pos > 0 ? cmView.state.doc.sliceString(pos - 1, pos) : ''
              const after = pos < cmView.state.doc.length ? cmView.state.doc.sliceString(pos, pos + 1) : ''
              if (
                (before === '{' && after === '}') ||
                (before === '[' && after === ']') ||
                (before === '(' && after === ')')
              ) {
                const line = cmView.state.doc.lineAt(pos)
                const baseIndent = line.text.match(/^(\s*)/)?.[1] ?? ''
                const step = currentSettings.indentByTab
                  ? '\t'
                  : ' '.repeat(Math.max(2, currentSettings.codeIndentSize || 2))
                const insert = `\n${baseIndent}${step}\n${baseIndent}`
                const caret = pos + 1 + baseIndent.length + step.length
                cmView.dispatch({ changes: { from: pos, to: pos, insert }, selection: { anchor: caret } })
                return true
              }
              return false
            }
          },
          // T14 (Typora): Backspace at (line 1, col 0) of a 1-line code block unwraps to paragraph preserving text!
          {
            key: 'Backspace',
            run: (cmView: CMView): boolean => {
              const sel = cmView.state.selection.main
              if (sel.empty && sel.head === 0 && cmView.state.doc.lines === 1) {
                return opts.onUnwrapToParagraph(cmView.state.doc.toString())
              }
              return false
            }
          },
          indentWithTab,
          ...historyKeymap,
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
        effects.push(closeBracketsCompartment.reconfigure(buildCloseBracketsExt(settings)))
      }
      view.dispatch({ effects })
    },
    setReadonly(readonly: boolean) {
      if (destroyed) return
      view.dispatch({ effects: readonlyCompartment.reconfigure(buildReadonlyExt(readonly)) })
    },
    setSearchHighlight(params: CodeBlockSearchParams | null) {
      if (destroyed) return
      view.dispatch({ effects: setCodeSearchEffect.of(params) })
    },
    execAction(action) {
      if (destroyed) return false
      if (action === 'undo') return cmUndo(view)
      if (action === 'redo') return cmRedo(view)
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
      return false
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
