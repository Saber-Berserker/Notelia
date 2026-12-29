import React, { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { DOMSerializer, Fragment, Slice } from 'prosemirror-model'
import { AllSelection, EditorState, Plugin, Selection, TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view'
import { baseKeymap, chainCommands, exitCode, selectAll, toggleMark } from 'prosemirror-commands'
import { history, undo, redo } from 'prosemirror-history'
import { keymap } from 'prosemirror-keymap'
import { dropCursor } from 'prosemirror-dropcursor'
import { gapCursor } from 'prosemirror-gapcursor'
import { columnResizing, goToNextCell, isInTable, tableEditing } from 'prosemirror-tables'
import { matchesKeyboardEvent, mergeKeyBindings, SHORTCUT_CATALOG, toElectronAccelerator } from '@shared/shortcuts'
import { t } from '@shared/i18n'
import type { AppSettings, ContextMenuAnchor, ContextMenuItem, OutlineItem, WordCountStats } from '@shared/types'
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
  findNearestTextblockRectForGapClick,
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
  createInlineAutoReparsePlugin,
  handleHeadingStartBackspaceCommand,
  handleRawLinkCommitOnEnterCommand,
  parseTsvTableData,
  pasteMarkdownPlainText,
  pasteTsvIntoEditor
} from './plugins/editorErgonomics'
import {
  CodeBlockNodeView,
  getFocusedCodeBlockCursorViewportTop,
  getFocusedCodeBlockPmPos,
  handleFocusedCodeBlockAction,
  handleFocusedCodeBlockSelectAll,
  prefetchCodeBlockRuntime,
  refreshAllCodeBlockReadonly,
  refreshAllCodeBlockThemes,
  setAllCodeBlockSearchHighlights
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
  deleteCurrentBlockCommand,
  getActiveTableInfo,
  handleBlockquoteStartBackspaceCommand,
  handleStandaloneParagraphOutdentCommand,
  handleTableCellLineBreakCommand,
  handleTableEnterMoveBelowCommand,
  handleTableTabNextOrAddRowCommand,
  indentList,
  insertAlertBlock,
  insertCodeBlock,
  insertDiagramBlock,
  insertFootnote,
  insertHorizontalRule,
  insertHtmlBlock,
  insertImageNode,
  insertInlineMath,
  insertMathBlock,
  insertSmartLinkInline,
  insertTable,
  insertTaskList,
  insertTocBlock,
  insertYamlFrontMatter,
  jumpToDocPos,
  moveCurrentBlockCommand,
  outdentList,
  selectCurrentLineCommand,
  selectCurrentWordCommand,
  setHeading,
  setParagraph,
  smartToggleInlineMark,
  tableCommands,
  toggleBlockquote,
  toggleBulletList,
  toggleLink,
  toggleOrderedList,
  type ActiveTableInfo
} from './commands'
import { TableFloatingOverlay } from './TableFloatingOverlay'
import { computeWordCount, extractAllImageSources, extractOutline } from './utils'
import type { SourceEditorHandle } from './sourceMode'

export interface MarkoraEditorHandle {
  loadMarkdown: (markdown: string) => void
  getMarkdown: () => string
  getSelectedText: () => string
  getRenderedHtml: () => string
  getAllImageSources: () => string[]
  replaceImageSources: (mapping: Record<string, string>) => void
  insertDroppedImage: (params: { sourcePath?: string; dataUrl?: string; suggestedName?: string }) => Promise<void>
  insertDroppedLink: (label: string, href: string) => void
  execCommand: (command: string, payload?: unknown) => void
  jumpToPos: (pos: number) => void
  jumpToLine: (line: number) => void
  disposeTabState: (tabId: string) => void
  updateSearch: (params: {
    query: string
    caseSensitive: boolean
    wholeWord: boolean
    useRegexp: boolean
    step?: number
    preserveIndex?: boolean
  }) => {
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
  onActiveHeadingChange?: (index: number) => void
  onRequestInsertTable: () => void
  onRequestInsertLink: () => void
  onToast: (msg: string) => void
  onDropExternalFile?: (filePath: string) => void
}

interface CachedTabSnapshot {
  pmState: EditorState
  markdown: string
  scrollTop: number
  sourceCursor?: { line: number; col: number }
}

/**
 * Given a click point (clientX, clientY), checks whether it lies horizontally beside any visible
 * `.md-image` on the same vertical band (including outer `<content>` / `#write` margins, inline images,
 * multi-image lines, and images inside lists/blockquotes) and places an unobstructed text caret before/after it.
 */
function tryPlaceCaretBesideImageAtPoint(
  view: EditorView,
  clientX: number,
  clientY: number,
  isCanvasMarginTarget: boolean
): boolean {
  const imageEls = Array.from(view.dom.querySelectorAll<HTMLElement>('.md-image'))
  if (imageEls.length === 0) return false

  type ImageHit = { el: HTMLElement; rect: DOMRect; pos: number }
  const bandImages: ImageHit[] = []
  for (const el of imageEls) {
    const visual = (el.querySelector('.md-img-error') as HTMLElement | null)?.style.display === 'inline-block'
      ? (el.querySelector('.md-img-error') as HTMLElement)
      : (el.querySelector('img') as HTMLElement | null) || el
    const rect = visual.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    // Match vertical band with generous forgiveness when clicking horizontal whitespace beside an image
    const vPad = isCanvasMarginTarget ? 10 : 6
    if (clientY >= rect.top - vPad && clientY <= rect.bottom + vPad) {
      try {
        const pos = view.posAtDOM(el, 0)
        // Adjust if posAtDOM landed inside/after the image node boundary
        let nodePos = pos
        if (view.state.doc.nodeAt(nodePos)?.type.name !== 'image') {
          if (nodePos > 0 && view.state.doc.nodeAt(nodePos - 1)?.type.name === 'image') {
            nodePos = nodePos - 1
          } else {
            continue
          }
        }
        bandImages.push({ el, rect, pos: nodePos })
      } catch {
        continue
      }
    }
  }

  if (bandImages.length === 0) return false
  bandImages.sort((a, b) => a.rect.left - b.rect.left)

  const doc = view.state.doc
  const first = bandImages[0]
  const last = bandImages[bandImages.length - 1]
  let targetPos: number | null = null

  const isBareLeft = (p: number): boolean => {
    const $p = doc.resolve(p)
    return !$p.nodeBefore
  }
  const isBareRight = (p: number): boolean => {
    const $p = doc.resolve(Math.min(doc.content.size, p + 1))
    return !$p.nodeAfter
  }

  if (clientX < first.rect.left) {
    if (isCanvasMarginTarget || isBareLeft(first.pos)) {
      targetPos = first.pos
    }
  } else if (clientX > last.rect.right) {
    if (isCanvasMarginTarget || isBareRight(last.pos)) {
      targetPos = Math.min(doc.content.size, last.pos + 1)
    }
  } else if (bandImages.length >= 2) {
    for (let i = 0; i < bandImages.length - 1; i++) {
      const a = bandImages[i]
      const b = bandImages[i + 1]
      if (clientX >= a.rect.right && clientX <= b.rect.left) {
        const distA = clientX - a.rect.right
        const distB = b.rect.left - clientX
        targetPos = distA <= distB ? Math.min(doc.content.size, a.pos + 1) : b.pos
        break
      }
    }
  }

  if (targetPos === null) return false
  collapseAllOpenImagePanels()
  view.focus()
  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, targetPos)).scrollIntoView())
  return true
}

function escapeHtmlBasic(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function computeActiveHeadingIndex(doc: EditorState['doc'], pos: number, maxLevel: number): number {
  let activeIdx = -1
  let idx = 0
  doc.descendants((node, nodePos) => {
    if (node.type === markoraSchema.nodes.heading) {
      const lvl = Number(node.attrs.level || 1)
      if (lvl <= maxLevel) {
        if (nodePos <= pos) activeIdx = idx
        idx += 1
      }
    }
  })
  return activeIdx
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
    onActiveHeadingChange,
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
  const tabSnapshotsRef = useRef<Map<string, CachedTabSnapshot>>(new Map())
  const mountedDocIdRef = useRef<string>(docId)
  const latestMarkdownRef = useRef<string>(initialMarkdown)
  const lastWysiwygCursorOffsetYRef = useRef<number | null>(null)
  const settingsRef = useRef<AppSettings>(settings)
  const isDarkRef = useRef<boolean>(isDark)
  const docPathRef = useRef<string | null>(documentPath)
  const readonlyRef = useRef<boolean>(readonly)
  const onActiveHeadingChangeRef = useRef(onActiveHeadingChange)
  const onChangeMarkdownRef = useRef(onChangeMarkdown)
  const onStatsChangeRef = useRef(onStatsChange)
  const onToastRef = useRef(onToast)
  const onRequestInsertTableRef = useRef(onRequestInsertTable)
  const [activeTableInfo, setActiveTableInfo] = useState<ActiveTableInfo | null>(null)
  const [tableTick, setTableTick] = useState(0)

  settingsRef.current = settings
  isDarkRef.current = isDark
  docPathRef.current = documentPath
  readonlyRef.current = readonly
  onActiveHeadingChangeRef.current = onActiveHeadingChange
  onChangeMarkdownRef.current = onChangeMarkdown
  onStatsChangeRef.current = onStatsChange
  onToastRef.current = onToast
  onRequestInsertTableRef.current = onRequestInsertTable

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
        if (pmViewRef.current) {
          jumpToDocPos(pmViewRef.current, pos, {
            container: contentScrollRef.current,
            smooth: true,
            highlight: true,
            topOffset: 28
          })
        }
      },
      onUploadImage: (localPath, onDone) => {
        void window.markoraApi.images.uploadImage(localPath).then((res) => {
          if (res.ok && res.url) {
            onDone(res.url)
            onToastRef.current('Image uploaded successfully')
          } else {
            onToastRef.current(res.error || 'Image upload failed')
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
      onToastRef.current(res.error)
    }
  }

  const buildEditorState = (md: string): EditorState => {
    const doc = parseWithSettings(md)
    return EditorState.create({
      doc,
      plugins: [
        history(),
        createAutoPairPlugin(() => settingsRef.current),
        buildMarkoraInputRules(() => settingsRef.current),
        createCursorRevealPlugin(() => ({ expandSimpleBlock: settingsRef.current.expandSimpleBlock })),
        createInlineAutoReparsePlugin(() => settingsRef.current),
        createLineGapClickPlugin(),
        createCustomCaretPlugin(),
        createTrailingEmptyLinePlugin(),
        createSearchPlugin(),
        new Plugin({
          props: {
            decorations(st) {
              const { selection, doc: d } = st
              if (selection.empty) return DecorationSet.empty
              const isAll = selection instanceof AllSelection
              const decos: Decoration[] = []
              const { from, to } = selection
              d.nodesBetween(from, to, (node, pos) => {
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
              return decos.length > 0 ? DecorationSet.create(d, decos) : DecorationSet.empty
            }
          }
        }),
        columnResizing(),
        tableEditing(),
        dropCursor({ color: 'var(--primary-color)', width: 2 }),
        gapCursor(),
        keymap({
          'Mod-Shift-z': redo,
          ArrowRight: handleInlineBoundaryArrowRight,
          ArrowLeft: handleInlineBoundaryArrowLeft,
          'Shift-Enter': chainCommands(exitCode, (st, disp) => {
            // T7: In-cell table line break is Alt+Enter (Excel style); Shift+Enter inserts hard_break outside tables
            if (isInTable(st)) return false
            if (disp) disp(st.tr.replaceSelectionWith(markoraSchema.nodes.hard_break.create()).scrollIntoView())
            return true
          }),
          Enter: chainCommands(
            handleRawLinkCommitOnEnterCommand,
            handleTableEnterMoveBelowCommand,
            createMarkdownBlockEnterCommand(() => settingsRef.current),
            handleListEnterCommand
          ),
          Backspace: chainCommands(
            handleInlineDelimiterBackspaceCommand,
            createAutoPairBackspaceCommand(() => settingsRef.current),
            createAlertBlockBackspaceCommand(),
            handleBlockquoteStartBackspaceCommand,
            handleHeadingStartBackspaceCommand,
            handleListBackspaceCommand
          ),
          Delete: chainCommands(handleInlineDelimiterDeleteCommand, handleListDeleteCommand),
          Tab: chainCommands(
            handleTableTabNextOrAddRowCommand,
            indentList(),
            handleParagraphIndentIntoListCommand,
            handleListFirstItemTabNoop,
            (st, disp) => {
              if (disp) disp(st.tr.insertText(' '.repeat(settingsRef.current.indentSize || 2)))
              return true
            }
          ),
          'Shift-Tab': chainCommands(
            goToNextCell(-1),
            handleContinuationParagraphOutdentCommand,
            outdentList(),
            handleStandaloneParagraphOutdentCommand(() => settingsRef.current.indentSize)
          ),
          'Alt-ArrowLeft': (st, disp) => (isInTable(st) ? tableCommands.moveTableCol(-1)(st, disp) : false),
          'Alt-ArrowRight': (st, disp) => (isInTable(st) ? tableCommands.moveTableCol(1)(st, disp) : false)
        }),
        keymap(baseKeymap)
      ]
    })
  }

  // Mount ProseMirror once and preserve per-tab EditorState (Undo/Redo, selection, scrollTop) across tab switches
  useEffect(() => {
    const mountEl = pmMountRef.current
    if (!mountEl) return

    const state = buildEditorState(initialMarkdown)
    latestMarkdownRef.current = initialMarkdown
    mountedDocIdRef.current = docId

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
        const nextTableInfo = getActiveTableInfo(nextState)
        setActiveTableInfo(nextTableInfo)
        if (nextTableInfo && (tr.docChanged || tr.selectionSet)) {
          setTableTick((v) => v + 1)
        }

        const stats = computeWordCount(nextState.doc, nextState.selection, settingsRef.current.wordsPerMinute)
        if (tr.docChanged && !tr.getMeta(EPHEMERAL_NO_DIRTY_META)) {
          const md = serializeCurrent(view)
          latestMarkdownRef.current = md
          const outline = extractOutline(nextState.doc, settingsRef.current.outlineMaxLevel)
          onChangeMarkdownRef.current(md, outline, stats)
        } else if (tr.selectionSet) {
          onStatsChangeRef.current(stats)
          onActiveHeadingChangeRef.current?.(
            computeActiveHeadingIndex(nextState.doc, nextState.selection.head, settingsRef.current.outlineMaxLevel)
          )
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
          if (target.closest('.md-image, .cm-editor, .md-rawblock-panel, button, input, textarea, select')) {
            return false
          }
          const isParaOrMargin =
            target.classList.contains('md-image-paragraph') ||
            target.id === 'write' ||
            target === v.dom ||
            target.tagName === 'P' ||
            target.tagName === 'LI' ||
            target.tagName === 'BLOCKQUOTE'
          if (isParaOrMargin && tryPlaceCaretBesideImageAtPoint(v, evt.clientX, evt.clientY, target.classList.contains('md-image-paragraph'))) {
            evt.preventDefault()
            evt.stopPropagation()
            return true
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
        contextmenu(v, evt) {
          if (readonlyRef.current) return false
          const target = evt.target as HTMLElement | null
          const cell = target?.closest('td, th') as HTMLElement | null
          if (!cell || !cell.closest('#write table')) return false
          evt.preventDefault()
          evt.stopPropagation()
          // Move selection into the right-clicked cell if cursor isn't already inside it
          try {
            const hit = v.posAtCoords({ left: evt.clientX, top: evt.clientY })
            if (hit) {
              const $cur = v.state.selection.$from
              const $hit = v.state.doc.resolve(hit.pos)
              if ($cur.pos < $hit.start() || $cur.pos > $hit.end()) {
                v.dispatch(v.state.tr.setSelection(TextSelection.near($hit)))
              }
            }
          } catch {
            // ignore coordinate mapping errors
          }
          v.focus()
          void openTableContextMenuRef.current({ x: Math.round(evt.clientX), y: Math.round(evt.clientY) })
          return true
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
          // Office cross-app paste: Excel/WPS TSV tables & plain-text Markdown
          if (!readonlyRef.current) {
            const plainText = clip.getData('text/plain')
            const htmlText = clip.getData('text/html')
            const inTableNow = isInTable(v.state)
            const inCodeNow = Boolean(v.state.selection.$from.parent.type.spec.code)
            if (plainText && !inCodeNow) {
              const isExcelHtml = /urn:schemas-microsoft-com:office:excel|ProgId[^>]*Excel|<table\b/i.test(htmlText || '')
              const shouldTryTsv = !htmlText || (inTableNow && isExcelHtml)
              if (shouldTryTsv) {
                const tsvRows = parseTsvTableData(plainText, inTableNow)
                if (tsvRows && pasteTsvIntoEditor(v, tsvRows)) {
                  evt.preventDefault()
                  return true
                }
              }
              if (!htmlText && pasteMarkdownPlainText(v, plainText, getParseOptions())) {
                evt.preventDefault()
                return true
              }
            }
          }
          return false
        }
      }
    })

    pmViewRef.current = view

    const initOutline = extractOutline(view.state.doc, settingsRef.current.outlineMaxLevel)
    const initStats = computeWordCount(view.state.doc, view.state.selection, settingsRef.current.wordsPerMinute)
    onStatsChangeRef.current(initStats)
    // Notify parent with initial outline without marking dirty
    onChangeMarkdownRef.current(initialMarkdown, initOutline, initStats)

    // Warm CodeMirror 6 runtime during idle time after first paint so creating code blocks is instant
    const idleTimer = window.setTimeout(() => prefetchCodeBlockRuntime(), 600)

    const container = contentScrollRef.current
    let scrollOutlineRaf = 0
    const updateActiveHeadingFromScroll = (): void => {
      if (!container || !pmViewRef.current || pmMountRef.current?.offsetParent === null) return
      if (scrollOutlineRaf) return
      scrollOutlineRaf = window.requestAnimationFrame(() => {
        scrollOutlineRaf = 0
        if (!container || !pmViewRef.current) return
        const cTop = container.getBoundingClientRect().top + 48
        const headingEls = Array.from(pmViewRef.current.dom.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'))
        const maxLevel = settingsRef.current.outlineMaxLevel
        const visibleHeadings = headingEls.filter((el) => {
          const lvl = Number(el.tagName.slice(1))
          return lvl >= 1 && lvl <= maxLevel
        })
        if (visibleHeadings.length === 0) return
        let activeIdx = 0
        for (let i = 0; i < visibleHeadings.length; i++) {
          if (visibleHeadings[i].getBoundingClientRect().top <= cTop) {
            activeIdx = i
          } else {
            break
          }
        }
        onActiveHeadingChangeRef.current?.(activeIdx)
      })
    }
    const updateWysiwygCursorOffset = (): void => {
      updateActiveHeadingFromScroll()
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
      if (scrollOutlineRaf) window.cancelAnimationFrame(scrollOutlineRaf)
      container?.removeEventListener('scroll', updateWysiwygCursorOffset)
      mountEl.removeEventListener('keyup', updateWysiwygCursorOffset, true)
      mountEl.removeEventListener('mouseup', updateWysiwygCursorOffset, true)
      view.destroy()
      pmViewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Swap per-tab EditorState seamlessly when switching tabs (preserving Undo/Redo, caret & scrollTop!)
  useEffect(() => {
    const view = pmViewRef.current
    if (!view) return
    const prevDocId = mountedDocIdRef.current
    if (prevDocId === docId) return

    // Save outgoing tab snapshot
    tabSnapshotsRef.current.set(prevDocId, {
      pmState: view.state,
      markdown: latestMarkdownRef.current,
      scrollTop: contentScrollRef.current?.scrollTop ?? 0,
      sourceCursor: sourceHandleRef.current?.getCursor()
    })

    // Restore or create incoming tab state
    mountedDocIdRef.current = docId
    const cached = tabSnapshotsRef.current.get(docId)
    const nextState =
      cached && cached.markdown === initialMarkdown ? cached.pmState : buildEditorState(initialMarkdown)
    latestMarkdownRef.current = initialMarkdown
    view.updateState(nextState)
    setActiveTableInfo(getActiveTableInfo(nextState))

    const nextOutline = extractOutline(nextState.doc, settingsRef.current.outlineMaxLevel)
    const nextStats = computeWordCount(nextState.doc, nextState.selection, settingsRef.current.wordsPerMinute)
    onStatsChangeRef.current(nextStats)
    onActiveHeadingChangeRef.current?.(
      computeActiveHeadingIndex(nextState.doc, nextState.selection.head, settingsRef.current.outlineMaxLevel)
    )
    onChangeMarkdownRef.current(initialMarkdown, nextOutline, nextStats)

    if (sourceHandleRef.current) {
      sourceHandleRef.current.setValue(initialMarkdown)
      if (cached?.sourceCursor) {
        sourceHandleRef.current.setCursor(cached.sourceCursor)
      }
      sourceHandleRef.current.focus()
    } else {
      view.focus()
    }

    const targetScroll = cached?.scrollTop ?? 0
    requestAnimationFrame(() => {
      if (contentScrollRef.current && mountedDocIdRef.current === docId) {
        contentScrollRef.current.scrollTop = targetScroll
      }
    })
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
          onChangeMarkdownRef.current(nextText, outline, stats)
        },
        initialCursor,
        desiredSourceOffsetY,
        () => settingsRef.current.lineWiseCopyCut,
        readonlyRef.current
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
  }, [
    isDark,
    settings.showLineNumbersForFence,
    settings.noLineWrapping,
    settings.autoPairBrackets,
    settings.codeIndentSize,
    settings.indentByTab
  ])

  useEffect(() => {
    sourceHandleRef.current?.setReadonly(readonly)
    refreshAllCodeBlockReadonly(readonly)
  }, [readonly])

  const executeEditorCommand = (command: string, payload?: unknown): boolean => {
    const view = pmViewRef.current
    const src = sourceHandleRef.current
    const getLocale = (): string => settingsRef.current.locale

    if (command === 'edit:select-all') {
      if (src) {
        const cm = src.view
        cm.dispatch({ selection: { anchor: 0, head: cm.state.doc.length } })
        cm.focus()
        return true
      }
      if (handleFocusedCodeBlockSelectAll()) return true
      if (!view) return false
      selectAll(view.state, view.dispatch)
      view.focus()
      return true
    }

    if (
      command === 'edit:select-line' ||
      command === 'edit:select-word' ||
      command === 'edit:delete-block' ||
      command === 'edit:move-up' ||
      command === 'edit:move-down' ||
      command === 'edit:indent' ||
      command === 'edit:outdent'
    ) {
      const shortAction = command.slice(5) as
        | 'select-line'
        | 'select-word'
        | 'delete-block'
        | 'move-up'
        | 'move-down'
        | 'indent'
        | 'outdent'
      if (src) return src.execAction(shortAction)
      if (handleFocusedCodeBlockAction(shortAction)) return true
      if (!view) return false
      if (command === 'edit:select-line') {
        const ok = selectCurrentLineCommand(view.state, view.dispatch)
        if (ok) view.focus()
        return ok
      }
      if (command === 'edit:select-word') {
        const ok = selectCurrentWordCommand(getLocale)(view.state, view.dispatch)
        if (ok) view.focus()
        return ok
      }
      if (command === 'edit:delete-block') {
        const ok = deleteCurrentBlockCommand(view.state, view.dispatch)
        if (ok) view.focus()
        return ok
      }
      if (command === 'edit:move-up') {
        const ok = moveCurrentBlockCommand(-1)(view.state, view.dispatch)
        if (ok) view.focus()
        return ok
      }
      if (command === 'edit:move-down') {
        const ok = moveCurrentBlockCommand(1)(view.state, view.dispatch)
        if (ok) view.focus()
        return ok
      }
      if (command === 'edit:indent') {
        const ok =
          indentList()(view.state, view.dispatch) ||
          handleParagraphIndentIntoListCommand(view.state, view.dispatch) ||
          (() => {
            view.dispatch(view.state.tr.insertText(' '.repeat(settingsRef.current.indentSize || 2)))
            return true
          })()
        if (ok) view.focus()
        return ok
      }
      if (command === 'edit:outdent') {
        const ok =
          handleContinuationParagraphOutdentCommand(view.state, view.dispatch) ||
          outdentList()(view.state, view.dispatch) ||
          handleStandaloneParagraphOutdentCommand(() => settingsRef.current.indentSize)(view.state, view.dispatch)
        if (ok) view.focus()
        return ok
      }
    }

    // T4: Pure Typora inline link (`Ctrl+K` or Format -> Hyperlink)
    if (command === 'fmt:link') {
      if (src) {
        void window.markoraApi.system.readClipboard().then((clip) => {
          src.execAction('link', typeof payload === 'string' ? payload : clip.text || '')
        })
        return true
      }
      if (!view) return false
      if (typeof payload === 'string') {
        const ok = toggleLink(payload)(view.state, view.dispatch, view)
        view.focus()
        return ok
      }
      void window.markoraApi.system.readClipboard().then((clip) => {
        const activeView = pmViewRef.current
        if (!activeView || readonlyRef.current) return
        insertSmartLinkInline(clip.text || '')(activeView.state, activeView.dispatch, activeView)
        activeView.focus()
      })
      return true
    }

    if (command === 'edit:undo' || command === 'edit:redo') {
      const action = command === 'edit:undo' ? 'undo' : 'redo'
      if (src) return src.execAction(action)
      if (handleFocusedCodeBlockAction(action)) return true
      if (!view) return false
      const fn = action === 'undo' ? undo : redo
      const ok = fn(view.state, view.dispatch)
      if (ok) view.focus()
      return ok
    }

    if (src && (command === 'edit:copy-markdown' || command === 'edit:copy-plain')) {
      const sel = src.getSelectedText()
      const text = sel || src.getValue()
      void window.markoraApi.system.copyToClipboard({ text })
      onToastRef.current(
        settingsRef.current.locale === 'zh-CN'
          ? command === 'edit:copy-markdown'
            ? '已复制为 Markdown'
            : '已复制为纯文本'
          : command === 'edit:copy-markdown'
            ? 'Copied as Markdown'
            : 'Copied as Plain Text'
      )
      return true
    }

    if (src && command === 'edit:paste-plain') {
      if (readonlyRef.current) return false
      void window.markoraApi.system.readClipboard().then((clip) => {
        if (!clip.text || readonlyRef.current) return
        const cm = src.view
        const sel = cm.state.selection.main
        cm.dispatch({
          changes: { from: sel.from, to: sel.to, insert: clip.text.replace(/\r\n/g, '\n') },
          selection: { anchor: sel.from + clip.text.replace(/\r\n/g, '\n').length }
        })
        cm.focus()
      })
      return true
    }

    if (!view) return false
    const run = (fn: (s: EditorState, d?: EditorView['dispatch'], v?: EditorView) => boolean): boolean => {
      const ok = fn(view.state, view.dispatch, view)
      if (ok) view.focus()
      return ok
    }

    switch (command) {
      case 'edit:undo':
        return run(undo)
      case 'edit:redo':
        return run(redo)
      case 'edit:copy-markdown': {
        const ephemeral = Boolean(trailingEmptyLinePluginKey.getState(view.state)?.active)
        const text = serializeSelectionToMarkdown(view.state, getSerializeOptions(), ephemeral)
        void window.markoraApi.system.copyToClipboard({ text })
        onToastRef.current(settingsRef.current.locale === 'zh-CN' ? '已复制为 Markdown' : 'Copied as Markdown')
        return true
      }
      case 'edit:copy-html': {
        const html = pmMountRef.current?.querySelector('.ProseMirror')?.innerHTML || ''
        void window.markoraApi.system.copyToClipboard({ text: html, html })
        onToastRef.current(settingsRef.current.locale === 'zh-CN' ? '已复制为 HTML' : 'Copied as HTML')
        return true
      }
      case 'edit:copy-plain': {
        const ephemeral = Boolean(trailingEmptyLinePluginKey.getState(view.state)?.active)
        const payloadObj = buildClipboardPayload(
          view.state,
          { copyMarkdownByDefault: false },
          getSerializeOptions(),
          ephemeral
        )
        const text = view.state.selection.empty
          ? sliceToPlainText(view.state.doc.slice(0, view.state.doc.content.size))
          : payloadObj.plainText
        void window.markoraApi.system.copyToClipboard({ text })
        onToastRef.current(settingsRef.current.locale === 'zh-CN' ? '已复制为纯文本' : 'Copied as Plain Text')
        return true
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
        return true
      case 'para:heading':
        return run(setHeading(Number(payload) || 1))
      case 'para:paragraph':
        return run(setParagraph())
      case 'para:increase-heading':
        return run(changeHeadingLevel(1))
      case 'para:decrease-heading':
        return run(changeHeadingLevel(-1))
      case 'para:table':
        if (payload && typeof payload === 'object') {
          const p = payload as { rows: number; cols: number }
          return run(insertTable(p.rows, p.cols))
        }
        onRequestInsertTableRef.current()
        return true
      case 'para:code-block':
        return run(insertCodeBlock(typeof payload === 'string' ? payload : settingsRef.current.defaultCodeLang))
      case 'para:math-block':
        return run(insertMathBlock(''))
      case 'para:diagram':
        return run(insertDiagramBlock((payload as DiagramKind) || 'mermaid'))
      case 'para:blockquote':
        return run(toggleBlockquote())
      case 'para:alert':
        return run(insertAlertBlock((payload as AlertKind) || 'note'))
      case 'para:ordered-list':
        return run(toggleOrderedList())
      case 'para:bullet-list':
        return run(toggleBulletList())
      case 'para:task-list':
        return run(insertTaskList())
      case 'para:hr':
        return run(insertHorizontalRule())
      case 'para:toc':
        return run(insertTocBlock())
      case 'para:yaml':
        return run(insertYamlFrontMatter())
      case 'para:footnote':
        return run(insertFootnote())
      case 'para:html-block':
        return run(insertHtmlBlock())
      case 'fmt:strong':
        return run(smartToggleInlineMark(markoraSchema.marks.strong, getLocale))
      case 'fmt:em':
        return run(smartToggleInlineMark(markoraSchema.marks.em, getLocale))
      case 'fmt:underline':
        return run(smartToggleInlineMark(markoraSchema.marks.underline, getLocale))
      case 'fmt:code':
        return run(smartToggleInlineMark(markoraSchema.marks.code, getLocale))
      case 'fmt:inline-math':
        return run(insertInlineMath())
      case 'fmt:strike':
        return run(smartToggleInlineMark(markoraSchema.marks.strike, getLocale))
      case 'fmt:highlight':
        return run(smartToggleInlineMark(markoraSchema.marks.highlight, getLocale))
      case 'fmt:sup':
        return run(smartToggleInlineMark(markoraSchema.marks.superscript, getLocale))
      case 'fmt:sub':
        return run(smartToggleInlineMark(markoraSchema.marks.subscript, getLocale))
      case 'fmt:image':
      case 'image:insert-local':
        void window.markoraApi.images.selectImageDialog().then((imgPath) => {
          if (imgPath) void handleImageBlobOrFile({ sourcePath: imgPath })
        })
        return true
      case 'fmt:clear':
        return run(clearAllInlineFormat())
      case 'table:line-break':
        return run(handleTableCellLineBreakCommand)
      case 'table:add-row-before':
        return run(tableCommands.addRowBefore)
      case 'table:add-row-after':
        if (isInTable(view.state)) return run(tableCommands.addRowAfter)
        return run(createAlertBlockExitAfterCommand())
      case 'table:add-col-before':
        return run(tableCommands.addColumnBefore)
      case 'table:add-col-after':
        return run(tableCommands.addColumnAfter)
      case 'table:delete-row':
        return run(tableCommands.deleteRow)
      case 'table:delete-col':
        return run(tableCommands.deleteColumn)
      case 'table:move-row-up':
        return run(tableCommands.moveTableRow(-1))
      case 'table:move-row-down':
        return run(tableCommands.moveTableRow(1))
      case 'table:move-col-left':
        return run(tableCommands.moveTableCol(-1))
      case 'table:move-col-right':
        return run(tableCommands.moveTableCol(1))
      case 'table:align-left':
        return run(tableCommands.setTableColumnAlign('left'))
      case 'table:align-center':
        return run(tableCommands.setTableColumnAlign('center'))
      case 'table:align-right':
        return run(tableCommands.setTableColumnAlign('right'))
      case 'table:copy-markdown': {
        const info = getActiveTableInfo(view.state)
        if (!info) return false
        const tableNode = view.state.doc.nodeAt(info.tablePos)
        if (!tableNode) return false
        const tempDoc = markoraSchema.nodes.doc.create(null, [tableNode])
        const md = serializeDocToMarkdown(tempDoc, getSerializeOptions()).trim()
        void window.markoraApi.system.copyToClipboard({ text: md })
        onToastRef.current(settingsRef.current.locale === 'zh-CN' ? '已复制 Markdown 表格' : 'Copied Markdown Table')
        return true
      }
      case 'table:delete':
        return run(tableCommands.deleteTable)
      default:
        return false
    }
  }

  const executeEditorCommandRef = useRef<(command: string, payload?: unknown) => boolean>(() => false)
  executeEditorCommandRef.current = executeEditorCommand

  const openTableContextMenu = async (anchor: ContextMenuAnchor): Promise<void> => {
    const view = pmViewRef.current
    if (!view || readonlyRef.current) return
    const info = getActiveTableInfo(view.state)
    const loc = settingsRef.current.locale
    const bindings = mergeKeyBindings(settingsRef.current.keyBinding)
    const acc = (id: string): string | undefined => toElectronAccelerator(bindings[id] || '')
    const items: ContextMenuItem[] = [
      { id: 'table:line-break', label: t(loc, 'para.tableLineBreak'), accelerator: acc('Table Line Break') },
      { id: 'sep-tc-0', type: 'separator' },
      {
        id: 'group:tc:rows',
        label: t(loc, 'table.rowOps'),
        submenu: [
          { id: 'table:add-row-before', label: t(loc, 'table.addRowAbove') },
          { id: 'table:add-row-after', label: t(loc, 'table.addRowBelow'), accelerator: acc('Table Add Row Below') },
          { id: 'sep-tc-r1', type: 'separator' },
          { id: 'table:move-row-up', label: t(loc, 'table.moveRowUp'), accelerator: acc('Move Block Up') },
          { id: 'table:move-row-down', label: t(loc, 'table.moveRowDown'), accelerator: acc('Move Block Down') },
          { id: 'sep-tc-r2', type: 'separator' },
          { id: 'table:delete-row', label: t(loc, 'table.deleteRow'), enabled: !info || info.rows > 1 }
        ]
      },
      {
        id: 'group:tc:cols',
        label: t(loc, 'table.colOps'),
        submenu: [
          { id: 'table:add-col-before', label: t(loc, 'table.addColBefore') },
          { id: 'table:add-col-after', label: t(loc, 'table.addColAfter') },
          { id: 'sep-tc-c1', type: 'separator' },
          { id: 'table:move-col-left', label: t(loc, 'table.moveColLeft'), accelerator: 'Alt+Left' },
          { id: 'table:move-col-right', label: t(loc, 'table.moveColRight'), accelerator: 'Alt+Right' },
          { id: 'sep-tc-c2', type: 'separator' },
          { id: 'table:delete-col', label: t(loc, 'table.deleteCol'), enabled: !info || info.cols > 1 }
        ]
      },
      {
        id: 'group:tc:align',
        label: t(loc, 'table.alignOps'),
        submenu: [
          {
            id: 'table:align-left',
            label: t(loc, 'table.alignLeft'),
            type: 'checkbox',
            checked: info?.align === 'left'
          },
          {
            id: 'table:align-center',
            label: t(loc, 'table.alignCenter'),
            type: 'checkbox',
            checked: info?.align === 'center'
          },
          {
            id: 'table:align-right',
            label: t(loc, 'table.alignRight'),
            type: 'checkbox',
            checked: info?.align === 'right'
          }
        ]
      },
      { id: 'sep-tc-1', type: 'separator' },
      { id: 'table:copy-markdown', label: t(loc, 'table.copyMarkdown') },
      { id: 'table:delete', label: t(loc, 'table.deleteTable') }
    ]
    const picked = await window.markoraApi.system.showContextMenu(items, anchor)
    if (picked) {
      executeEditorCommandRef.current(picked)
    }
  }
  const openTableContextMenuRef = useRef<(anchor: ContextMenuAnchor) => Promise<void>>(openTableContextMenu)
  openTableContextMenuRef.current = openTableContextMenu

  // Dynamic live editor shortcut dispatcher (honors user customizations from Preferences immediately!)
  useEffect(() => {
    const containerEl = contentScrollRef.current
    if (!containerEl) return
    const editorEntries = SHORTCUT_CATALOG.filter((entry) => entry.scope === 'editor')
    const codeSafeCommands = new Set([
      'edit:undo',
      'edit:redo',
      'edit:select-all',
      'edit:select-line',
      'edit:select-word',
      'edit:delete-block',
      'edit:move-up',
      'edit:move-down'
    ])
    const alwaysConsumeInPm = new Set(['edit:undo', 'edit:redo', 'edit:move-up', 'edit:move-down'])

    const onEditorKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return
      if (readonlyRef.current) return
      const target = e.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [data-shortcut-recorder="true"]')) return

      const inCodeMirror = Boolean(target?.closest('.cm-editor'))
      const bindings = mergeKeyBindings(settingsRef.current.keyBinding)

      for (const entry of editorEntries) {
        const combo = bindings[entry.id]
        if (!combo || !matchesKeyboardEvent(e, combo)) continue
        if (inCodeMirror && !codeSafeCommands.has(entry.command)) {
          return
        }
        const handled = executeEditorCommandRef.current(entry.command, entry.payload)
        if (handled || (!inCodeMirror && alwaysConsumeInPm.has(entry.command))) {
          e.preventDefault()
          e.stopPropagation()
        }
        return
      }
    }

    containerEl.addEventListener('keydown', onEditorKeyDown, true)
    return () => containerEl.removeEventListener('keydown', onEditorKeyDown, true)
  }, [])

  useImperativeHandle(ref, () => ({
    loadMarkdown(markdown: string) {
      latestMarkdownRef.current = markdown
      tabSnapshotsRef.current.delete(mountedDocIdRef.current)
      if (sourceHandleRef.current) {
        sourceHandleRef.current.setValue(markdown)
      }
      const view = pmViewRef.current
      if (view) {
        const nextDoc = parseWithSettings(markdown)
        const tr = view.state.tr
          .replaceWith(0, view.state.doc.content.size, nextDoc.content)
          .setMeta(EPHEMERAL_NO_DIRTY_META, true)
        view.dispatch(tr)
      }
    },
    getMarkdown() {
      if (sourceHandleRef.current) return sourceHandleRef.current.getValue()
      if (pmViewRef.current) return serializeCurrent(pmViewRef.current)
      return latestMarkdownRef.current
    },
    getSelectedText() {
      if (sourceHandleRef.current) return sourceHandleRef.current.getSelectedText()
      const view = pmViewRef.current
      if (!view || view.state.selection.empty) return ''
      const { from, to } = view.state.selection
      return view.state.doc.textBetween(from, to, ' ')
    },
    getRenderedHtml() {
      // When exporting while in Source Mode, serialize from the live Source buffer instead of hidden stale #write
      if (sourceHandleRef.current) {
        const md = sourceHandleRef.current.getValue()
        const doc = parseWithSettings(md)
        const container = document.createElement('div')
        container.appendChild(DOMSerializer.fromSchema(markoraSchema).serializeFragment(doc.content))
        return container.innerHTML
      }
      const el = pmMountRef.current?.querySelector('.ProseMirror')
      if (!el) return ''
      const clone = el.cloneNode(true) as HTMLElement
      // Replace live CodeMirror editors inside fenced code blocks with clean semantic <pre><code>
      const codeFences = Array.from(clone.querySelectorAll<HTMLElement>('.md-fences'))
      const view = pmViewRef.current
      if (view && codeFences.length > 0) {
        const docCodes: Array<{ lang: string; text: string }> = []
        view.state.doc.descendants((node) => {
          if (node.type === markoraSchema.nodes.code_block) {
            docCodes.push({ lang: String(node.attrs.language || ''), text: node.textContent })
          }
        })
        codeFences.forEach((fence, idx) => {
          const entry = docCodes[idx]
          if (!entry) return
          const langAttr = entry.lang ? ` class="language-${escapeHtmlBasic(entry.lang)}"` : ''
          fence.innerHTML = `<pre><code${langAttr}>${escapeHtmlBasic(entry.text)}</code></pre>`
        })
      }
      clone
        .querySelectorAll(
          '.md-meta, .md-image-toolbar, .md-image-md-syntax, .md-image-md-bar, .md-image-src-bar, .md-image-gui-panel, .md-fences-lang-bar, .md-rawblock-panel, .markora-wysiwyg-caret, .table-floating-toolbar'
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
      executeEditorCommand(command, payload)
    },
    jumpToPos(pos: number) {
      if (sourceHandleRef.current) {
        // Parse the live Source Mode buffer so edits made in Source Mode resolve accurately
        const liveDoc = parseWithSettings(sourceHandleRef.current.getValue())
        const safePos = Math.max(0, Math.min(pos, liveDoc.content.size))
        const cursor = mapProseMirrorPosToSourceCursor(liveDoc, safePos, getSerializeOptions())
        sourceHandleRef.current.setCursor(cursor, 28, true)
        sourceHandleRef.current.focus()
        return
      }
      if (pmViewRef.current) {
        jumpToDocPos(pmViewRef.current, pos, {
          container: contentScrollRef.current,
          smooth: true,
          highlight: true,
          topOffset: 28
        })
      }
    },
    jumpToLine(line: number) {
      if (sourceHandleRef.current) {
        sourceHandleRef.current.setCursor({ line, col: 0 }, 28, true)
        sourceHandleRef.current.focus()
      } else if (pmViewRef.current) {
        const view = pmViewRef.current
        const md = latestMarkdownRef.current
        const parsed = parseMarkdownToDocWithLineMap(md, getParseOptions())
        const mappedPos = mapSourceCursorToProseMirrorPos(parsed.doc, parsed.spans, md, { line, col: 0 })
        jumpToDocPos(view, Math.max(0, Math.min(mappedPos, view.state.doc.content.size)), {
          container: contentScrollRef.current,
          smooth: true,
          highlight: true,
          topOffset: 28
        })
      }
    },
    disposeTabState(tabId: string) {
      tabSnapshotsRef.current.delete(tabId)
    },
    updateSearch(params) {
      if (sourceHandleRef.current) {
        return sourceHandleRef.current.updateSearch(params)
      }
      const view = pmViewRef.current
      if (!view) return { total: 0, current: 0 }
      setAllCodeBlockSearchHighlights(
        params.query
          ? {
              query: params.query,
              caseSensitive: params.caseSensitive,
              wholeWord: params.wholeWord,
              useRegexp: params.useRegexp
            }
          : null
      )
      const cur = searchPluginKey.getState(view.state)
      const prevLen = cur?.matches.length || 0
      const nextIdx =
        params.step !== undefined && prevLen > 0
          ? ((cur?.activeIndex || 0) + params.step + prevLen) % prevLen
          : params.preserveIndex
            ? cur?.activeIndex || 0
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
      if (sourceHandleRef.current) {
        return sourceHandleRef.current.replaceSearchMatch(replacement, all)
      }
      const view = pmViewRef.current
      if (!view || readonlyRef.current) return 0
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
      setAllCodeBlockSearchHighlights(null)
      if (sourceHandleRef.current) {
        sourceHandleRef.current.clearSearch()
        return
      }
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
  void onRequestInsertLink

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

    const firstChildEl = pmDom.firstElementChild as HTMLElement | null
    const lastChildEl = pmDom.lastElementChild as HTMLElement | null
    if (!firstChildEl || !lastChildEl) return
    const firstRect = firstChildEl.getBoundingClientRect()
    const lastRect = lastChildEl.getBoundingClientRect()

    // 1. Clicking canvas whitespace strictly ABOVE a leading non-text block inserts a paragraph at the top
    if (e.clientY < firstRect.top) {
      const firstNode = view.state.doc.firstChild
      if (firstNode && !firstNode.isTextblock) {
        e.preventDefault()
        e.stopPropagation()
        collapseAllOpenImagePanels()
        const insertPos = firstNode.type === markoraSchema.nodes.yaml_front_matter ? firstNode.nodeSize : 0
        const tr = view.state.tr.insert(insertPos, markoraSchema.nodes.paragraph.create())
        tr.setSelection(TextSelection.create(tr.doc, insertPos + 1))
        view.dispatch(tr.scrollIntoView())
        view.focus()
      }
      return
    }

    // 2. Clicking outer left/right margins vertically within the document:
    //    First snap cleanly beside any image on the same horizontal band; otherwise ONLY handle
    //    clicks strictly outside ProseMirror's horizontal bounds so `createLineGapClickPlugin` owns
    //    vertical inter-line gaps between text paragraphs (preserving horizontal column & drag deadzone!).
    if (e.clientY <= lastRect.bottom) {
      if (tryPlaceCaretBesideImageAtPoint(view, e.clientX, e.clientY, true)) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      const pmRect = pmDom.getBoundingClientRect()
      if (e.clientX >= pmRect.left && e.clientX <= pmRect.right) {
        return
      }
      const projectedX = e.clientX < pmRect.left ? pmRect.left + 8 : pmRect.right - 8
      let hit = view.posAtCoords({ left: projectedX, top: e.clientY })
      if (!hit) {
        const rects = Array.from(pmDom.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6'))
          .filter((el) => !el.closest('.cm-editor, .md-rawblock, .md-meta-block, .md-image, table, td, th'))
          .map((el) => {
            const r = el.getBoundingClientRect()
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
          })
        const nearest = findNearestTextblockRectForGapClick(projectedX, e.clientY, rects)
        if (nearest) {
          const midY = (nearest.rect.top + nearest.rect.bottom) / 2
          hit = view.posAtCoords({ left: Math.max(nearest.rect.left + 1, Math.min(nearest.rect.right - 1, projectedX)), top: midY })
        }
      }
      if (hit) {
        e.preventDefault()
        e.stopPropagation()
        collapseAllOpenImagePanels()
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(hit.pos))).scrollIntoView())
        view.focus()
      }
      return
    }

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
        <div ref={pmMountRef} />
      </div>
      <TableFloatingOverlay
        viewRef={pmViewRef}
        contentScrollRef={contentScrollRef}
        readonly={readonly}
        sourceMode={sourceMode}
        locale={settings.locale}
        activeTableInfo={activeTableInfo}
        selectionVersion={tableTick}
        onActionDone={() => {
          const v = pmViewRef.current
          if (v) {
            setActiveTableInfo(getActiveTableInfo(v.state))
            setTableTick((n) => n + 1)
          }
        }}
        onOpenMoreMenu={(anchor) => void openTableContextMenuRef.current(anchor)}
      />
    </content>
  )
})
