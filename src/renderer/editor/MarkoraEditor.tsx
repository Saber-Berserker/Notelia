import React, { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Fragment, Slice } from 'prosemirror-model'
import { AllSelection, EditorState, Plugin, Selection, TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view'
import { baseKeymap, chainCommands, exitCode, selectAll, toggleMark } from 'prosemirror-commands'
import { history, undo, redo } from 'prosemirror-history'
import { keymap } from 'prosemirror-keymap'
import { dropCursor } from 'prosemirror-dropcursor'
import { gapCursor } from 'prosemirror-gapcursor'
import { columnResizing, goToNextCell, isInTable, tableEditing } from 'prosemirror-tables'
import type { AppSettings, OutlineItem, WordCountStats } from '@shared/types'
import { markoraSchema, type AlertKind, type DiagramKind } from './schema'
import { extractYamlMetadata, parseMarkdownToDoc, parseMarkdownToDocWithLineMap } from './markdown/parser'
import { serializeDocToMarkdown } from './markdown/serializer'
import {
  buildClipboardPayload,
  buildCurrentBlockClipboardPayload,
  deleteCurrentBlockForCut,
  serializeSelectionToMarkdown,
  sliceToPlainText
} from './clipboardSerializer'
import {
  mapProseMirrorPosToSourceCursor,
  mapSourceCursorToProseMirrorPos,
  normalizeCursorViewportOffsetY
} from './markdown/sourceCursorSync'
import {
  createCursorRevealPlugin,
  createCustomCaretPlugin,
  createLineGapClickPlugin,
  createSearchPlugin,
  createTrailingEmptyLinePlugin,
  EPHEMERAL_NO_DIRTY_META,
  handleInlineBoundaryArrowLeft,
  handleInlineBoundaryArrowRight,
  handleInlineDelimiterBackspaceCommand,
  handleInlineDelimiterDeleteCommand,
  searchPluginKey,
  trailingEmptyLinePluginKey
} from './plugins/cursorRevealPlugin'
import {
  buildMarkoraInputRules,
  createAlertBlockBackspaceCommand,
  createAlertBlockExitAfterCommand,
  createMarkdownBlockEnterCommand
} from './plugins/inputRules'
import {
  handleContinuationParagraphOutdentCommand,
  handleListBackspaceCommand,
  handleListDeleteCommand,
  handleListEnterCommand,
  handleListFirstItemTabNoop,
  handleParagraphIndentIntoListCommand
} from './plugins/listEditingCommands'
import {
  createAutoPairBackspaceCommand,
  createAutoPairPlugin,
  handleHeadingStartBackspaceCommand,
  pasteMarkdownPlainText
} from './plugins/editorErgonomics'
import {
  CodeBlockNodeView,
  getFocusedCodeBlockCursorViewportTop,
  getFocusedCodeBlockPmPos,
  handleFocusedCodeBlockSelectAll,
  prefetchCodeBlockRuntime,
  refreshAllCodeBlockThemes
} from './nodeviews/codeBlockNodeView'
import {
  collapseAllOpenImagePanels,
  DiagramBlockNodeView,
  HtmlBlockNodeView,
  ImageNodeView,
  InlineMathNodeView,
  MathBlockNodeView,
  TaskItemNodeView,
  TocBlockNodeView,
  YamlFrontMatterNodeView,
  type NodeViewContext
} from './nodeviews/richBlockNodeViews'
import {
  changeHeadingLevel,
  clearAllInlineFormat,
  indentList,
  inlineMarkCommands,
  insertAlertBlock,
  insertCodeBlock,
  insertDiagramBlock,
  insertFootnote,
  insertHorizontalRule,
  insertHtmlBlock,
  insertImageNode,
  insertInlineMath,
  insertMathBlock,
  insertTable,
  insertTaskList,
  insertTocBlock,
  insertYamlFrontMatter,
  jumpToDocPos,
  outdentList,
  setHeading,
  setParagraph,
  tableCommands,
  toggleBlockquote,
  toggleBulletList,
  toggleLink,
  toggleOrderedList
} from './commands'
import { computeWordCount, extractAllImageSources, extractOutline } from './utils'
import type { SourceEditorHandle } from './sourceMode'

export interface MarkoraEditorHandle {
  loadMarkdown: (markdown: string) => void
  getMarkdown: () => string
  getRenderedHtml: () => string
  getAllImageSources: () => string[]
  replaceImageSources: (mapping: Record<string, string>) => void
  insertDroppedImage: (params: { sourcePath?: string; dataUrl?: string; suggestedName?: string }) => Promise<void>
  insertDroppedLink: (label: string, href: string) => void
  execCommand: (command: string, payload?: unknown) => void
  jumpToPos: (pos: number) => void
  jumpToLine: (line: number) => void
  updateSearch: (params: { query: string; caseSensitive: boolean; wholeWord: boolean; useRegexp: boolean; step?: number }) => {
    total: number
    current: number
  }
  replaceSearchMatch: (replacement: string, all: boolean) => number
  clearSearch: () => void
  focus: () => void
}

interface MarkoraEditorProps {
  docId: string
  initialMarkdown: string
  documentPath: string | null
  settings: AppSettings
  isDark: boolean
  sourceMode: boolean
  readonly: boolean
  onChangeMarkdown: (markdown: string, outline: OutlineItem[], stats: WordCountStats) => void
  onStatsChange: (stats: WordCountStats) => void
  onRequestInsertTable: () => void
  onRequestInsertLink: () => void
  onToast: (msg: string) => void
  onDropExternalFile?: (filePath: string) => void
}

export const MarkoraEditor = React.forwardRef<MarkoraEditorHandle, MarkoraEditorProps>(function MarkoraEditor(
  props,
  ref
) {
  const {
    docId,
    initialMarkdown,
    documentPath,
    settings,
    isDark,
    sourceMode,
    readonly,
    onChangeMarkdown,
    onStatsChange,
    onRequestInsertTable,
    onRequestInsertLink,
    onToast,
    onDropExternalFile
  } = props

  const contentScrollRef = useRef<HTMLElement | null>(null)
  const pmMountRef = useRef<HTMLDivElement | null>(null)
  const sourceMountRef = useRef<HTMLDivElement | null>(null)
  const pmViewRef = useRef<EditorView | null>(null)
  const sourceHandleRef = useRef<SourceEditorHandle | null>(null)
  const latestMarkdownRef = useRef<string>(initialMarkdown)
  const lastWysiwygCursorOffsetYRef = useRef<number | null>(null)
  const settingsRef = useRef<AppSettings>(settings)
  const isDarkRef = useRef<boolean>(isDark)
  const docPathRef = useRef<string | null>(documentPath)
  const readonlyRef = useRef<boolean>(readonly)
  const [inTable, setInTable] = useState(false)

  settingsRef.current = settings
  isDarkRef.current = isDark
  docPathRef.current = documentPath
  readonlyRef.current = readonly

  const getSerializeOptions = () => {
    const s = settingsRef.current
    return {
      headingStyle: s.headingStyle,
      ulStyle: s.ulStyle,
      olStyle: s.olStyle,
      indentSize: s.indentSize
    }
  }

  const serializeCurrent = (view: EditorView): string => {
    const doc = view.state.doc
    const ephemeral = trailingEmptyLinePluginKey.getState(view.state)?.active
    if (
      ephemeral &&
      doc.childCount > 1 &&
      doc.lastChild?.type === markoraSchema.nodes.paragraph &&
      doc.lastChild.content.size === 0
    ) {
      const trimmedDoc = doc.cut(0, doc.content.size - doc.lastChild.nodeSize)
      return serializeDocToMarkdown(trimmedDoc, getSerializeOptions())
    }
    return serializeDocToMarkdown(doc, getSerializeOptions())
  }

  const getParseOptions = () => {
    const s = settingsRef.current
    return {
      enableInlineMath: s.enableInlineMath,
      legacyInlineMathParse: s.legacyInlineMathParse,
      enableCodeBlockMath: s.enableCodeBlockMath,
      enableSubscript: s.enableSubscript,
      enableSuperscript: s.enableSuperscript,
      enableHighlight: s.enableHighlight,
      enableDiagram: s.enableDiagram,
      enableAlert: s.enableAlert,
      enableEmoji: s.enableEmojiAutoComplete,
      remapUnicodePunctuation: s.remapUnicodePunctuation
    }
  }

  const parseWithSettings = (md: string) => {
    if (!md) {
      return markoraSchema.nodes.doc.create(null, [markoraSchema.nodes.paragraph.create()])
    }
    return parseMarkdownToDoc(md, getParseOptions())
  }

  const getNodeViewContext = (): NodeViewContext => {
    const yaml = extractYamlMetadata(latestMarkdownRef.current)
    return {
      settings: settingsRef.current,
      isDark: isDarkRef.current,
      documentPath: docPathRef.current,
      yamlRootUrl: yaml.rootUrl || null,
      onJumpToPos: (pos: number) => {
        if (pmViewRef.current) jumpToDocPos(pmViewRef.current, pos)
      },
      onUploadImage: (localPath, onDone) => {
        void window.markoraApi.images.uploadImage(localPath).then((res) => {
          if (res.ok && res.url) {
            onDone(res.url)
            onToast('Image uploaded successfully')
          } else {
            onToast(res.error || 'Image upload failed')
          }
        })
      }
    }
  }

  const handleImageBlobOrFile = async (params: { sourcePath?: string; dataUrl?: string; suggestedName?: string }): Promise<void> => {
    const view = pmViewRef.current
    if (!view || readonlyRef.current) return
    const yaml = extractYamlMetadata(latestMarkdownRef.current)
    const res = await window.markoraApi.images.handleInsertedImage({
      ...params,
      documentPath: docPathRef.current,
      yamlCopyTo: yaml.copyImagesTo || null,
      yamlRootUrl: yaml.rootUrl || null
    })
    if (res.ok && res.markdownSrc) {
      insertImageNode(res.markdownSrc, params.suggestedName?.replace(/\.[^.]+$/, '') || 'image')(
        view.state,
        view.dispatch,
        view
      )
      view.focus()
    } else if (res.error) {
      onToast(res.error)
    }
  }

  // Mount ProseMirror once per document tab instance
  useEffect(() => {
    const mountEl = pmMountRef.current
    if (!mountEl) return

    const doc = parseWithSettings(initialMarkdown)
    latestMarkdownRef.current = initialMarkdown

    const state = EditorState.create({
      doc,
      plugins: [
        history(),
        createAutoPairPlugin(() => settingsRef.current),
        buildMarkoraInputRules(() => settingsRef.current),
        createCursorRevealPlugin(() => ({ expandSimpleBlock: settingsRef.current.expandSimpleBlock })),
        createLineGapClickPlugin(),
        createCustomCaretPlugin(),
        createTrailingEmptyLinePlugin(),
        createSearchPlugin(),
        new Plugin({
          props: {
            decorations(st) {
              const { selection, doc } = st
              if (selection.empty) return DecorationSet.empty
              const isAll = selection instanceof AllSelection
              const decos: Decoration[] = []
              const { from, to } = selection
              doc.nodesBetween(from, to, (node, pos) => {
                if (
                  node.type === markoraSchema.nodes.code_block ||
                  node.type === markoraSchema.nodes.math_block ||
                  node.type === markoraSchema.nodes.diagram_block ||
                  node.type === markoraSchema.nodes.yaml_front_matter ||
                  node.type === markoraSchema.nodes.html_block
                ) {
                  if (isAll || (from <= pos && to >= pos + node.nodeSize)) {
                    decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'md-block-selected' }))
                  }
                  return false
                }
                return true
              })
              return decos.length > 0 ? DecorationSet.create(doc, decos) : DecorationSet.empty
            }
          }
        }),
        columnResizing(),
        tableEditing(),
        dropCursor({ color: 'var(--primary-color)', width: 2 }),
        gapCursor(),
        keymap({
          'Mod-a': selectAll,
          'Mod-z': undo,
          'Mod-y': redo,
          'Mod-Shift-z': redo,
          'Mod-b': inlineMarkCommands.strong,
          'Mod-i': inlineMarkCommands.em,
          'Mod-u': inlineMarkCommands.underline,
          'Mod-Shift-`': inlineMarkCommands.code,
          'Alt-Shift-5': inlineMarkCommands.strike,
          'Mod-Shift-h': inlineMarkCommands.highlight,
          'Mod-\\': clearAllInlineFormat(),
          'Mod-1': setHeading(1),
          'Mod-2': setHeading(2),
          'Mod-3': setHeading(3),
          'Mod-4': setHeading(4),
          'Mod-5': setHeading(5),
          'Mod-6': setHeading(6),
          'Mod-0': setParagraph(),
          'Mod-=': changeHeadingLevel(1),
          'Mod--': changeHeadingLevel(-1),
          'Mod-Shift-q': toggleBlockquote(),
          'Mod-Shift-[': toggleOrderedList(),
          'Mod-Shift-]': toggleBulletList(),
          'Mod-Shift-k': insertCodeBlock(settingsRef.current.defaultCodeLang),
          'Mod-Shift-m': insertMathBlock(''),
          ArrowRight: handleInlineBoundaryArrowRight,
          ArrowLeft: handleInlineBoundaryArrowLeft,
          'Shift-Enter': chainCommands(exitCode, (st, disp) => {
            if (disp) disp(st.tr.replaceSelectionWith(markoraSchema.nodes.hard_break.create()).scrollIntoView())
            return true
          }),
          Enter: chainCommands(
            createMarkdownBlockEnterCommand(() => settingsRef.current),
            handleListEnterCommand
          ),
          Backspace: chainCommands(
            handleInlineDelimiterBackspaceCommand,
            createAutoPairBackspaceCommand(() => settingsRef.current),
            createAlertBlockBackspaceCommand(),
            handleHeadingStartBackspaceCommand,
            handleListBackspaceCommand
          ),
          Delete: chainCommands(handleInlineDelimiterDeleteCommand, handleListDeleteCommand),
          Tab: chainCommands(
            goToNextCell(1),
            indentList(),
            handleParagraphIndentIntoListCommand,
            handleListFirstItemTabNoop,
            (st, disp) => {
              if (disp) disp(st.tr.insertText(' '.repeat(settingsRef.current.indentSize || 2)))
              return true
            }
          ),
          'Shift-Tab': chainCommands(goToNextCell(-1), handleContinuationParagraphOutdentCommand, outdentList()),
          'Mod-Enter': chainCommands(
            (st, disp) => (isInTable(st) ? tableCommands.addRowAfter(st, disp) : false),
            createAlertBlockExitAfterCommand()
          ),
          'Alt-ArrowUp': (st, disp) => (isInTable(st) ? tableCommands.moveTableRow(-1)(st, disp) : false),
          'Alt-ArrowDown': (st, disp) => (isInTable(st) ? tableCommands.moveTableRow(1)(st, disp) : false),
          'Alt-ArrowLeft': (st, disp) => (isInTable(st) ? tableCommands.moveTableCol(-1)(st, disp) : false),
          'Alt-ArrowRight': (st, disp) => (isInTable(st) ? tableCommands.moveTableCol(1)(st, disp) : false)
        }),
        keymap(baseKeymap)
      ]
    })

    const view = new EditorView(mountEl, {
      state,
      editable: () => !readonlyRef.current,
      clipboardTextSerializer(slice) {
        return sliceToPlainText(slice)
      },
      nodeViews: {
        code_block: (node, v, getPos) =>
          new CodeBlockNodeView(node, v, getPos, () => ({
            settings: settingsRef.current,
            isDark: isDarkRef.current
          })),
        math_block: (node, v, getPos) => new MathBlockNodeView(node, v, getPos),
        inline_math: (node, v, getPos) => new InlineMathNodeView(node, v, getPos),
        diagram_block: (node, v, getPos) => new DiagramBlockNodeView(node, v, getPos, getNodeViewContext),
        yaml_front_matter: (node, v, getPos) => new YamlFrontMatterNodeView(node, v, getPos),
        html_block: (node, v, getPos) => new HtmlBlockNodeView(node, v, getPos),
        toc_block: (node, v) => new TocBlockNodeView(node, v, getNodeViewContext),
        task_item: (node, v, getPos) => new TaskItemNodeView(node, v, getPos),
        image: (node, v, getPos) => new ImageNodeView(node, v, getPos, getNodeViewContext)
      },
      dispatchTransaction(tr) {
        const nextState = view.state.apply(tr)
        view.updateState(nextState)
        setInTable(isInTable(nextState))

        const stats = computeWordCount(nextState.doc, nextState.selection, settingsRef.current.wordsPerMinute)
        if (tr.docChanged && !tr.getMeta(EPHEMERAL_NO_DIRTY_META)) {
          const md = serializeCurrent(view)
          latestMarkdownRef.current = md
          const outline = extractOutline(nextState.doc, settingsRef.current.outlineMaxLevel)
          onChangeMarkdown(md, outline, stats)
        } else if (tr.selectionSet) {
          onStatsChange(stats)
        }

        // Track live WYSIWYG cursor viewport Y before Ctrl+/ hides #write
        if (contentScrollRef.current && pmMountRef.current?.offsetParent !== null) {
          try {
            const cRect = contentScrollRef.current.getBoundingClientRect()
            const cTop = getFocusedCodeBlockCursorViewportTop() ?? view.coordsAtPos(nextState.selection.head).top
            if (Number.isFinite(cTop) && cRect.height > 0) {
              lastWysiwygCursorOffsetYRef.current = cTop - cRect.top
            }
          } catch {
            // ignore
          }
        }

        // Typewriter Mode: center cursor vertically
        if (settingsRef.current.isTypeWriterMode && settingsRef.current.scrollWithCursor && contentScrollRef.current) {
          try {
            const coords = view.coordsAtPos(nextState.selection.head)
            const container = contentScrollRef.current
            const rect = container.getBoundingClientRect()
            const targetTop = container.scrollTop + (coords.top - rect.top) - rect.height * 0.45
            container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' })
          } catch {
            // ignore out-of-viewport measurements
          }
        }
      },
      handleDOMEvents: {
        mousedown(v, evt) {
          if (evt.button !== 0 || readonlyRef.current) return false
          const target = evt.target as HTMLElement | null
          if (!target) return false
          // Clicking empty left/right margin of a standalone image paragraph places caret cleanly BEFORE/AFTER the image
          if (target.classList.contains('md-image-paragraph')) {
            const imgWrap = target.querySelector('.md-image') as HTMLElement | null
            if (imgWrap) {
              const imgRect = imgWrap.getBoundingClientRect()
              const paraPos = v.posAtDOM(target, 0)
              if (evt.clientX <= imgRect.left) {
                evt.preventDefault()
                collapseAllOpenImagePanels()
                v.focus()
                v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, paraPos)).scrollIntoView())
                return true
              }
              if (evt.clientX >= imgRect.right) {
                evt.preventDefault()
                collapseAllOpenImagePanels()
                v.focus()
                const afterPos = Math.min(v.state.doc.content.size, paraPos + 1)
                v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, afterPos)).scrollIntoView())
                return true
              }
            }
          }
          return false
        },
        click(_v, evt) {
          const target = evt.target as HTMLElement | null
          const anchor = target?.closest('a[href]') as HTMLAnchorElement | null
          if (anchor && (evt.ctrlKey || evt.metaKey)) {
            const href = anchor.getAttribute('href')
            if (href && /^(https?:|mailto:)/i.test(href)) {
              evt.preventDefault()
              void window.markoraApi.system.openExternal(href)
              return true
            }
          }
          return false
        },
        copy(v, evt) {
          if (!evt.clipboardData) return false
          if (v.state.selection.empty) {
            if (!settingsRef.current.lineWiseCopyCut) {
              evt.preventDefault()
              return true
            }
            const blockPayload = buildCurrentBlockClipboardPayload(
              v.state,
              settingsRef.current,
              getSerializeOptions()
            )
            if (blockPayload) {
              evt.clipboardData.setData('text/plain', blockPayload.text)
              if (blockPayload.html) evt.clipboardData.setData('text/html', blockPayload.html)
            }
            evt.preventDefault()
            return true
          }
          const ephemeral = Boolean(trailingEmptyLinePluginKey.getState(v.state)?.active)
          const payload = buildClipboardPayload(v.state, settingsRef.current, getSerializeOptions(), ephemeral)
          evt.clipboardData.setData('text/plain', payload.text)
          if (payload.html) evt.clipboardData.setData('text/html', payload.html)
          evt.preventDefault()
          return true
        },
        cut(v, evt) {
          if (!evt.clipboardData) return false
          if (v.state.selection.empty) {
            if (!settingsRef.current.lineWiseCopyCut) {
              evt.preventDefault()
              return true
            }
            const blockPayload = buildCurrentBlockClipboardPayload(
              v.state,
              settingsRef.current,
              getSerializeOptions()
            )
            if (blockPayload) {
              evt.clipboardData.setData('text/plain', blockPayload.text)
              if (blockPayload.html) evt.clipboardData.setData('text/html', blockPayload.html)
              if (!readonlyRef.current) {
                deleteCurrentBlockForCut(v.state, v.dispatch)
              }
            }
            evt.preventDefault()
            return true
          }
          const ephemeral = Boolean(trailingEmptyLinePluginKey.getState(v.state)?.active)
          const payload = buildClipboardPayload(v.state, settingsRef.current, getSerializeOptions(), ephemeral)
          evt.clipboardData.setData('text/plain', payload.text)
          if (payload.html) evt.clipboardData.setData('text/html', payload.html)
          evt.preventDefault()
          if (!readonlyRef.current) {
            v.dispatch(v.state.tr.deleteSelection().scrollIntoView())
          }
          return true
        },
        paste(v, evt) {
          const clip = evt.clipboardData
          if (!clip) return false
          // Check pasted image files first
          for (const item of Array.from(clip.items)) {
            if (item.type.startsWith('image/')) {
              const file = item.getAsFile()
              if (file) {
                evt.preventDefault()
                const reader = new FileReader()
                reader.onload = () => {
                  if (typeof reader.result === 'string') {
                    void handleImageBlobOrFile({ dataUrl: reader.result, suggestedName: file.name || 'pasted.png' })
                  }
                }
                reader.readAsDataURL(file)
                return true
              }
            }
          }
          // H2 (Typora habit): Parse plain-text Markdown on Ctrl+V when clipboard has no text/html
          if (!readonlyRef.current && !clip.getData('text/html')) {
            const plainText = clip.getData('text/plain')
            if (plainText && pasteMarkdownPlainText(v, plainText, getParseOptions())) {
              evt.preventDefault()
              return true
            }
          }
          return false
        }
      }
    })

    pmViewRef.current = view

    const initOutline = extractOutline(view.state.doc, settingsRef.current.outlineMaxLevel)
    const initStats = computeWordCount(view.state.doc, view.state.selection, settingsRef.current.wordsPerMinute)
    onStatsChange(initStats)
    // Notify parent with initial outline without marking dirty
    onChangeMarkdown(initialMarkdown, initOutline, initStats)

    // Warm CodeMirror 6 runtime during idle time after first paint so creating code blocks is instant
    const idleTimer = window.setTimeout(() => prefetchCodeBlockRuntime(), 600)

    const container = contentScrollRef.current
    const updateWysiwygCursorOffset = (): void => {
      if (!container || !pmViewRef.current || pmMountRef.current?.offsetParent === null) return
      try {
        const cRect = container.getBoundingClientRect()
        if (cRect.height <= 0) return
        const cbTop = getFocusedCodeBlockCursorViewportTop()
        if (cbTop !== null) {
          lastWysiwygCursorOffsetYRef.current = cbTop - cRect.top
          return
        }
        const coords = pmViewRef.current.coordsAtPos(pmViewRef.current.state.selection.head)
        if (coords.bottom > coords.top) {
          lastWysiwygCursorOffsetYRef.current = coords.top - cRect.top
        }
      } catch {
        // ignore
      }
    }
    container?.addEventListener('scroll', updateWysiwygCursorOffset, { passive: true })
    mountEl.addEventListener('keyup', updateWysiwygCursorOffset, true)
    mountEl.addEventListener('mouseup', updateWysiwygCursorOffset, true)

    return () => {
      window.clearTimeout(idleTimer)
      container?.removeEventListener('scroll', updateWysiwygCursorOffset)
      mountEl.removeEventListener('keyup', updateWysiwygCursorOffset, true)
      mountEl.removeEventListener('mouseup', updateWysiwygCursorOffset, true)
      view.destroy()
      pmViewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId])

  // Manage CodeMirror 6 Source Code Mode lifecycle & bidirectional cursor sync (dynamically imported)
  useEffect(() => {
    if (!sourceMode) return undefined
    const mount = sourceMountRef.current
    if (!mount) return undefined

    let canceled = false
    let localHandle: SourceEditorHandle | null = null
    const view = pmViewRef.current
    const containerEl = contentScrollRef.current
    const ephemeral = view ? trailingEmptyLinePluginKey.getState(view.state)?.active : false
    const effectiveDoc =
      view &&
      ephemeral &&
      view.state.doc.childCount > 1 &&
      view.state.doc.lastChild?.type === markoraSchema.nodes.paragraph &&
      view.state.doc.lastChild.content.size === 0
        ? view.state.doc.cut(0, view.state.doc.content.size - view.state.doc.lastChild.nodeSize)
        : view?.state.doc
    const md = effectiveDoc ? serializeDocToMarkdown(effectiveDoc, getSerializeOptions()) : latestMarkdownRef.current
    const rawPmPos = getFocusedCodeBlockPmPos() ?? (view ? view.state.selection.head : 1)
    const activePmPos = effectiveDoc ? Math.min(rawPmPos, effectiveDoc.content.size) : 1
    const initialCursor = effectiveDoc
      ? mapProseMirrorPosToSourceCursor(effectiveDoc, activePmPos, getSerializeOptions())
      : { line: 1, col: 0 }

    // Use live-tracked cursor screen Y (captured before React hid #write on commit) so Source Mode aligns to the exact Y!
    let rawWysiwygOffsetY: number | null = lastWysiwygCursorOffsetYRef.current
    if (containerEl) {
      if (pmMountRef.current?.offsetParent !== null) {
        const containerRect = containerEl.getBoundingClientRect()
        const cbTop = getFocusedCodeBlockCursorViewportTop()
        if (cbTop !== null) {
          rawWysiwygOffsetY = cbTop - containerRect.top
        } else if (view) {
          try {
            const coords = view.coordsAtPos(Math.min(rawPmPos, view.state.doc.content.size))
            if (coords.bottom > coords.top) {
              rawWysiwygOffsetY = coords.top - containerRect.top
            }
          } catch {
            // ignore measurement errors
          }
        }
      }
      // Reset outer <content> scrollTop so only CodeMirror's .cm-scroller scrolls cleanly in Source Mode
      containerEl.scrollTop = 0
    }
    const desiredSourceOffsetY = normalizeCursorViewportOffsetY(
      rawWysiwygOffsetY,
      containerEl?.clientHeight || window.innerHeight
    )
    collapseAllOpenImagePanels()
    latestMarkdownRef.current = md
    const originalSerialized = md

    void import('./sourceMode').then(({ mountSourceModeEditor }) => {
      if (canceled || !sourceMountRef.current) return
      const handle = mountSourceModeEditor(
        sourceMountRef.current,
        md,
        isDarkRef.current,
        (nextText) => {
          latestMarkdownRef.current = nextText
          const parsed = parseWithSettings(nextText)
          const outline = extractOutline(parsed, settingsRef.current.outlineMaxLevel)
          const stats = computeWordCount(parsed, undefined, settingsRef.current.wordsPerMinute)
          onChangeMarkdown(nextText, outline, stats)
        },
        initialCursor,
        desiredSourceOffsetY,
        () => settingsRef.current.lineWiseCopyCut
      )
      localHandle = handle
      sourceHandleRef.current = handle
      handle.focus()
      requestAnimationFrame(() => {
        if (!canceled) {
          handle.setCursor(initialCursor, desiredSourceOffsetY)
          handle.focus()
        }
      })
    })

    return () => {
      canceled = true
      if (localHandle) {
        const finalText = localHandle.getValue()
        const sourceCursor = localHandle.getCursor()
        const rawSourceOffsetY = localHandle.getCursorViewportOffsetY()
        const viewportH = contentScrollRef.current?.clientHeight || window.innerHeight
        const desiredWysiwygOffsetY = normalizeCursorViewportOffsetY(rawSourceOffsetY, viewportH)
        latestMarkdownRef.current = finalText
        localHandle.destroy()
        sourceHandleRef.current = null

        // Sync back into ProseMirror when exiting source mode & restore mapped cursor at the same viewport Y
        const pmView = pmViewRef.current
        if (pmView) {
          const parsed = parseMarkdownToDocWithLineMap(finalText, getParseOptions())
          const mappedPos = mapSourceCursorToProseMirrorPos(parsed.doc, parsed.spans, finalText, sourceCursor)
          let tr = pmView.state.tr
          if (finalText !== originalSerialized || !parsed.doc.eq(pmView.state.doc)) {
            tr = tr.replaceWith(0, pmView.state.doc.content.size, parsed.doc.content)
          }
          tr = tr.setMeta(trailingEmptyLinePluginKey, { active: false })
          const safePos = Math.max(0, Math.min(mappedPos, tr.doc.content.size))
          tr = tr.setSelection(Selection.near(tr.doc.resolve(safePos)))
          pmView.dispatch(tr)
          pmView.focus()

          // Align restored cursor vertically to desiredWysiwygOffsetY and re-settle once async blocks finish layout
          let userInteracted = false
          const cancelSettle = (): void => {
            userInteracted = true
            cleanupSettleListeners()
          }
          const cleanupSettleListeners = (): void => {
            const c = contentScrollRef.current
            c?.removeEventListener('wheel', cancelSettle)
            window.removeEventListener('mousedown', cancelSettle)
            window.removeEventListener('keydown', cancelSettle)
          }
          contentScrollRef.current?.addEventListener('wheel', cancelSettle, { passive: true })
          window.addEventListener('mousedown', cancelSettle, { passive: true })
          window.addEventListener('keydown', cancelSettle, { passive: true })

          const alignPmViewport = (): void => {
            if (userInteracted) return
            const container = contentScrollRef.current
            const activeView = pmViewRef.current
            if (!container || !activeView) return
            try {
              const coords = activeView.coordsAtPos(activeView.state.selection.head)
              const rect = container.getBoundingClientRect()
              if (coords.bottom > coords.top && rect.height > 0) {
                const curOffsetY = coords.top - rect.top
                const targetTop = Math.max(0, container.scrollTop + (curOffsetY - desiredWysiwygOffsetY))
                container.scrollTop = targetTop
                lastWysiwygCursorOffsetYRef.current = desiredWysiwygOffsetY
              }
            } catch {
              // ignore out-of-range measurements
            }
          }

          requestAnimationFrame(() => {
            alignPmViewport()
            requestAnimationFrame(() => {
              alignPmViewport()
            })
          })
          window.setTimeout(() => {
            alignPmViewport()
            cleanupSettleListeners()
          }, 140)
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceMode])

  useEffect(() => {
    sourceHandleRef.current?.setDark(isDark)
    refreshAllCodeBlockThemes(isDark, settings)
  }, [isDark, settings.showLineNumbersForFence, settings.noLineWrapping])

  useImperativeHandle(ref, () => ({
    loadMarkdown(markdown: string) {
      latestMarkdownRef.current = markdown
      if (sourceHandleRef.current) {
        sourceHandleRef.current.setValue(markdown)
      }
      const view = pmViewRef.current
      if (view) {
        const nextDoc = parseWithSettings(markdown)
        const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, nextDoc.content)
        view.dispatch(tr)
      }
    },
    getMarkdown() {
      if (sourceHandleRef.current) return sourceHandleRef.current.getValue()
      if (pmViewRef.current) return serializeCurrent(pmViewRef.current)
      return latestMarkdownRef.current
    },
    getRenderedHtml() {
      const el = pmMountRef.current?.querySelector('.ProseMirror')
      if (!el) return ''
      const clone = el.cloneNode(true) as HTMLElement
      clone
        .querySelectorAll(
          '.md-meta, .md-image-toolbar, .md-image-md-syntax, .md-image-md-bar, .md-image-src-bar, .md-image-gui-panel, .md-fences-lang-bar, .md-rawblock-panel'
        )
        .forEach((n) => n.remove())
      return clone.innerHTML
    },
    getAllImageSources() {
      return pmViewRef.current ? extractAllImageSources(pmViewRef.current.state.doc) : []
    },
    replaceImageSources(mapping: Record<string, string>) {
      const view = pmViewRef.current
      if (!view) return
      let tr = view.state.tr
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === 'image' && mapping[String(node.attrs.src || '')]) {
          tr = tr.setNodeMarkup(pos, undefined, {
            ...node.attrs,
            src: mapping[String(node.attrs.src || '')]
          })
        }
      })
      if (tr.docChanged) view.dispatch(tr)
    },
    async insertDroppedImage(params) {
      await handleImageBlobOrFile(params)
    },
    insertDroppedLink(label: string, href: string) {
      const view = pmViewRef.current
      if (!view || readonlyRef.current) return
      const linkMark = markoraSchema.marks.link.create({ href })
      const tr = view.state.tr.replaceSelectionWith(markoraSchema.text(label, [linkMark]), false)
      tr.setStoredMarks([])
      view.dispatch(tr.scrollIntoView())
      view.focus()
    },
    execCommand(command: string, payload?: unknown) {
      const view = pmViewRef.current
      if (!view) return
      const run = (fn: (s: EditorState, d?: EditorView['dispatch'], v?: EditorView) => boolean): void => {
        fn(view.state, view.dispatch, view)
        view.focus()
      }
      switch (command) {
        case 'edit:undo':
          run(undo)
          break
        case 'edit:redo':
          run(redo)
          break
        case 'edit:select-all': {
          if (sourceHandleRef.current) {
            const cm = sourceHandleRef.current.view
            cm.dispatch({ selection: { anchor: 0, head: cm.state.doc.length } })
            cm.focus()
            break
          }
          if (handleFocusedCodeBlockSelectAll()) {
            break
          }
          selectAll(view.state, view.dispatch)
          view.focus()
          break
        }
        case 'edit:copy-markdown': {
          const ephemeral = Boolean(trailingEmptyLinePluginKey.getState(view.state)?.active)
          const text = serializeSelectionToMarkdown(view.state, getSerializeOptions(), ephemeral)
          void window.markoraApi.system.copyToClipboard({ text })
          onToast(settingsRef.current.locale === 'zh-CN' ? '已复制为 Markdown' : 'Copied as Markdown')
          break
        }
        case 'edit:copy-html': {
          const html = pmMountRef.current?.querySelector('.ProseMirror')?.innerHTML || ''
          void window.markoraApi.system.copyToClipboard({ text: html, html })
          onToast(settingsRef.current.locale === 'zh-CN' ? '已复制为 HTML' : 'Copied as HTML')
          break
        }
        case 'edit:copy-plain': {
          const ephemeral = Boolean(trailingEmptyLinePluginKey.getState(view.state)?.active)
          const payload = buildClipboardPayload(
            view.state,
            { copyMarkdownByDefault: false },
            getSerializeOptions(),
            ephemeral
          )
          const text = view.state.selection.empty
            ? sliceToPlainText(view.state.doc.slice(0, view.state.doc.content.size))
            : payload.plainText
          void window.markoraApi.system.copyToClipboard({ text })
          onToast(settingsRef.current.locale === 'zh-CN' ? '已复制为纯文本' : 'Copied as Plain Text')
          break
        }
        case 'edit:paste-plain':
          void window.markoraApi.system.readClipboard().then((clip) => {
            if (clip.text && !readonlyRef.current) {
              const normalized = clip.text.replace(/\r\n/g, '\n')
              const lines = normalized.split('\n')
              if (lines.length === 1 || view.state.selection.$from.parent.type.spec.code) {
                view.dispatch(view.state.tr.insertText(normalized).scrollIntoView())
              } else {
                const paras = lines.map((line) =>
                  markoraSchema.nodes.paragraph.create(null, line ? [markoraSchema.text(line)] : [])
                )
                view.dispatch(view.state.tr.replaceSelection(new Slice(Fragment.from(paras), 1, 1)).scrollIntoView())
              }
              view.focus()
            }
          })
          break
        case 'para:heading':
          run(setHeading(Number(payload) || 1))
          break
        case 'para:paragraph':
          run(setParagraph())
          break
        case 'para:increase-heading':
          run(changeHeadingLevel(1))
          break
        case 'para:decrease-heading':
          run(changeHeadingLevel(-1))
          break
        case 'para:table':
          if (payload && typeof payload === 'object') {
            const p = payload as { rows: number; cols: number }
            run(insertTable(p.rows, p.cols))
          } else {
            onRequestInsertTable()
          }
          break
        case 'para:code-block':
          run(insertCodeBlock(typeof payload === 'string' ? payload : settingsRef.current.defaultCodeLang))
          break
        case 'para:math-block':
          run(insertMathBlock(''))
          break
        case 'para:diagram':
          run(insertDiagramBlock((payload as DiagramKind) || 'mermaid'))
          break
        case 'para:blockquote':
          run(toggleBlockquote())
          break
        case 'para:alert':
          run(insertAlertBlock((payload as AlertKind) || 'note'))
          break
        case 'para:ordered-list':
          run(toggleOrderedList())
          break
        case 'para:bullet-list':
          run(toggleBulletList())
          break
        case 'para:task-list':
          run(insertTaskList())
          break
        case 'para:hr':
          run(insertHorizontalRule())
          break
        case 'para:toc':
          run(insertTocBlock())
          break
        case 'para:yaml':
          run(insertYamlFrontMatter())
          break
        case 'para:footnote':
          run(insertFootnote())
          break
        case 'para:html-block':
          run(insertHtmlBlock())
          break
        case 'fmt:strong':
          run(inlineMarkCommands.strong)
          break
        case 'fmt:em':
          run(inlineMarkCommands.em)
          break
        case 'fmt:underline':
          run(inlineMarkCommands.underline)
          break
        case 'fmt:code':
          run(inlineMarkCommands.code)
          break
        case 'fmt:inline-math':
          run(insertInlineMath())
          break
        case 'fmt:strike':
          run(inlineMarkCommands.strike)
          break
        case 'fmt:highlight':
          run(inlineMarkCommands.highlight)
          break
        case 'fmt:sup':
          run(inlineMarkCommands.sup)
          break
        case 'fmt:sub':
          run(inlineMarkCommands.sub)
          break
        case 'fmt:link':
          if (typeof payload === 'string') {
            run(toggleLink(payload))
          } else {
            onRequestInsertLink()
          }
          break
        case 'fmt:image':
        case 'image:insert-local':
          void window.markoraApi.images.selectImageDialog().then((imgPath) => {
            if (imgPath) void handleImageBlobOrFile({ sourcePath: imgPath })
          })
          break
        case 'fmt:clear':
          run(clearAllInlineFormat())
          break
        case 'table:add-row-before':
          run(tableCommands.addRowBefore)
          break
        case 'table:add-row-after':
          run(tableCommands.addRowAfter)
          break
        case 'table:add-col-before':
          run(tableCommands.addColumnBefore)
          break
        case 'table:add-col-after':
          run(tableCommands.addColumnAfter)
          break
        case 'table:delete-row':
          run(tableCommands.deleteRow)
          break
        case 'table:delete-col':
          run(tableCommands.deleteColumn)
          break
        case 'table:move-row-up':
          run(tableCommands.moveTableRow(-1))
          break
        case 'table:move-row-down':
          run(tableCommands.moveTableRow(1))
          break
        case 'table:move-col-left':
          run(tableCommands.moveTableCol(-1))
          break
        case 'table:move-col-right':
          run(tableCommands.moveTableCol(1))
          break
        case 'table:align-left':
          run(tableCommands.setTableColumnAlign('left'))
          break
        case 'table:align-center':
          run(tableCommands.setTableColumnAlign('center'))
          break
        case 'table:align-right':
          run(tableCommands.setTableColumnAlign('right'))
          break
        case 'table:delete':
          run(tableCommands.deleteTable)
          break
      }
    },
    jumpToPos(pos: number) {
      if (pmViewRef.current) jumpToDocPos(pmViewRef.current, pos)
    },
    jumpToLine(line: number) {
      if (sourceHandleRef.current) {
        const cm = sourceHandleRef.current.view
        const ln = Math.max(1, Math.min(line, cm.state.doc.lines))
        const pos = cm.state.doc.line(ln).from
        cm.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
        cm.focus()
      } else if (pmViewRef.current) {
        // Approximate block jump in WYSIWYG mode
        const view = pmViewRef.current
        const totalSize = view.state.doc.content.size
        const approxPos = Math.max(1, Math.min(totalSize - 1, Math.floor((line / Math.max(1, latestMarkdownRef.current.split('\n').length)) * totalSize)))
        jumpToDocPos(view, approxPos)
      }
    },
    updateSearch(params) {
      const view = pmViewRef.current
      if (!view) return { total: 0, current: 0 }
      const cur = searchPluginKey.getState(view.state)
      const prevLen = cur?.matches.length || 0
      const nextIdx =
        params.step !== undefined && prevLen > 0
          ? ((cur?.activeIndex || 0) + params.step + prevLen) % prevLen
          : 0
      view.dispatch(
        view.state.tr.setMeta(searchPluginKey, {
          query: params.query,
          caseSensitive: params.caseSensitive,
          wholeWord: params.wholeWord,
          useRegexp: params.useRegexp,
          activeIndex: nextIdx
        })
      )
      const updated = searchPluginKey.getState(view.state)
      if (updated && updated.matches.length > 0) {
        const active = updated.matches[updated.activeIndex]
        const sel = TextSelection.create(view.state.doc, active.from, active.to)
        view.dispatch(view.state.tr.setSelection(sel).scrollIntoView())
        return { total: updated.matches.length, current: updated.activeIndex + 1 }
      }
      return { total: 0, current: 0 }
    },
    replaceSearchMatch(replacement: string, all: boolean) {
      const view = pmViewRef.current
      if (!view) return 0
      const st = searchPluginKey.getState(view.state)
      if (!st || st.matches.length === 0) return 0
      if (all) {
        let tr = view.state.tr
        for (let i = st.matches.length - 1; i >= 0; i--) {
          const m = st.matches[i]
          tr = tr.insertText(replacement, m.from, m.to)
        }
        view.dispatch(tr)
        return st.matches.length
      }
      const m = st.matches[st.activeIndex]
      if (!m) return 0
      view.dispatch(view.state.tr.insertText(replacement, m.from, m.to))
      return 1
    },
    clearSearch() {
      const view = pmViewRef.current
      if (!view) return
      view.dispatch(view.state.tr.setMeta(searchPluginKey, { query: '', activeIndex: 0 }))
    },
    focus() {
      if (sourceHandleRef.current) sourceHandleRef.current.focus()
      else pmViewRef.current?.focus()
    }
  }))

  // Suppress unused warnings on kept props/imports
  void toggleMark
  void onDropExternalFile

  /**
   * Typora-faithful .unholdable bottom empty line:
   * Clicking empty whitespace below the bottom of ANY last rendered block (text paragraph, heading,
   * code block, image, table, math block, diagram, etc.) appends a temporary empty paragraph below it
   * and focuses the cursor there. If left empty when moving away, it auto-recycles without dirtying the file.
   */
  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLElement>): void => {
    if (e.button !== 0 || sourceMode || readonlyRef.current) return
    const view = pmViewRef.current
    if (!view) return

    const target = e.target as HTMLElement | null
    if (!target) return
    const pmDom = view.dom as HTMLElement
    const isEmptyCanvasTarget =
      target === contentScrollRef.current ||
      target.id === 'write' ||
      target === pmMountRef.current ||
      target === pmDom
    if (!isEmptyCanvasTarget) return

    const lastChildEl = pmDom.lastElementChild as HTMLElement | null
    if (!lastChildEl) return
    const lastRect = lastChildEl.getBoundingClientRect()
    // Only act when clicking strictly below the bottom edge of the last block
    if (e.clientY <= lastRect.bottom) return

    e.preventDefault()
    e.stopPropagation()

    // Synchronously collapse any open image edit panels FIRST so layout settles BEFORE measuring/focusing .unholdable
    collapseAllOpenImagePanels()
    const { state } = view
    const lastNode = state.doc.lastChild
    if (lastNode && lastNode.type === markoraSchema.nodes.paragraph && lastNode.content.size === 0) {
      const endPos = state.doc.content.size - 1
      const tr = state.tr.setSelection(TextSelection.create(state.doc, endPos)).scrollIntoView()
      view.dispatch(tr)
      view.focus()
      return
    }

    const insertPos = state.doc.content.size
    const tr = state.tr
      .insert(insertPos, markoraSchema.nodes.paragraph.create())
      .setMeta(trailingEmptyLinePluginKey, { active: true })
      .setMeta(EPHEMERAL_NO_DIRTY_META, true)
      .setMeta('addToHistory', false)
    tr.setSelection(TextSelection.create(tr.doc, insertPos + 1))
    view.dispatch(tr.scrollIntoView())
    view.focus()
  }

  return (
    <content
      ref={contentScrollRef}
      className={sourceMode ? 'is-source-mode' : undefined}
      onMouseDownCapture={handleCanvasMouseDown}
    >
      <div id="typora-source" ref={sourceMountRef} style={{ display: sourceMode ? 'block' : 'none' }} />
      <div id="write" className="write" data-testid="markora-write" style={{ display: sourceMode ? 'none' : 'block' }}>
        {inTable && !readonly && (
          <div className="table-floating-toolbar" contentEditable={false} data-testid="table-floating-toolbar">
            <button type="button" title="Align Left" onClick={() => pmViewRef.current && tableCommands.setTableColumnAlign('left')(pmViewRef.current.state, pmViewRef.current.dispatch)}>⇇</button>
            <button type="button" title="Align Center" onClick={() => pmViewRef.current && tableCommands.setTableColumnAlign('center')(pmViewRef.current.state, pmViewRef.current.dispatch)}>≡</button>
            <button type="button" title="Align Right" onClick={() => pmViewRef.current && tableCommands.setTableColumnAlign('right')(pmViewRef.current.state, pmViewRef.current.dispatch)}>⇉</button>
            <span>|</span>
            <button type="button" title="Add Row Below" onClick={() => pmViewRef.current && tableCommands.addRowAfter(pmViewRef.current.state, pmViewRef.current.dispatch)}>+Row</button>
            <button type="button" title="Add Column After" onClick={() => pmViewRef.current && tableCommands.addColumnAfter(pmViewRef.current.state, pmViewRef.current.dispatch)}>+Col</button>
            <button type="button" title="Move Row Up" onClick={() => pmViewRef.current && tableCommands.moveTableRow(-1)(pmViewRef.current.state, pmViewRef.current.dispatch)}>↑R</button>
            <button type="button" title="Move Row Down" onClick={() => pmViewRef.current && tableCommands.moveTableRow(1)(pmViewRef.current.state, pmViewRef.current.dispatch)}>↓R</button>
            <button type="button" title="Move Column Left" onClick={() => pmViewRef.current && tableCommands.moveTableCol(-1)(pmViewRef.current.state, pmViewRef.current.dispatch)}>←C</button>
            <button type="button" title="Move Column Right" onClick={() => pmViewRef.current && tableCommands.moveTableCol(1)(pmViewRef.current.state, pmViewRef.current.dispatch)}>→C</button>
            <span>|</span>
            <button type="button" title="Delete Row" onClick={() => pmViewRef.current && tableCommands.deleteRow(pmViewRef.current.state, pmViewRef.current.dispatch)}>-Row</button>
            <button type="button" title="Delete Column" onClick={() => pmViewRef.current && tableCommands.deleteColumn(pmViewRef.current.state, pmViewRef.current.dispatch)}>-Col</button>
            <button type="button" title="Delete Table" onClick={() => pmViewRef.current && tableCommands.deleteTable(pmViewRef.current.state, pmViewRef.current.dispatch)}>✕</button>
          </div>
        )}
        <div ref={pmMountRef} />
      </div>
    </content>
  )
})
