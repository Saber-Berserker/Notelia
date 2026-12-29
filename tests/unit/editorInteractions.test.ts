import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { AllSelection, EditorState, NodeSelection, TextSelection } from 'prosemirror-state'
import { DecorationSet } from 'prosemirror-view'
import { DEFAULT_KEY_BINDINGS, DEFAULT_SETTINGS } from '@shared/defaults'
import { buildQuickMenuTemplate } from '@shared/quickMenus'
import { formatKeyboardEventToShortcut, matchesKeyboardEvent, mergeKeyBindings } from '@shared/shortcuts'
import { markoraSchema } from '@renderer/editor/schema'
import {
  createCursorRevealPlugin,
  createTrailingEmptyLinePlugin,
  EPHEMERAL_NO_DIRTY_META,
  findNearestTextblockRectForGapClick,
  getEffectiveInlineBoundaryOffset,
  getInlineBoundaryAtPos,
  handleInlineBoundaryArrowLeft,
  handleInlineBoundaryArrowRight,
  handleInlineDelimiterBackspaceCommand,
  handleInlineDelimiterDeleteCommand,
  INLINE_MARK_EXIT_META,
  LINE_GAP_DRAG_THRESHOLD_PX,
  shouldStartLineGapDrag,
  trailingEmptyLinePluginKey
} from '@renderer/editor/plugins/cursorRevealPlugin'
import {
  buildMarkoraInputRules,
  createAlertBlockBackspaceCommand,
  createMarkdownBlockEnterCommand,
  parsePipeTableHeaderLine
} from '@renderer/editor/plugins/inputRules'
import {
  handleContinuationParagraphOutdentCommand,
  handleListBackspaceCommand,
  handleListDeleteCommand,
  handleListEnterCommand,
  handleListFirstItemTabNoop,
  handleParagraphIndentIntoListCommand
} from '@renderer/editor/plugins/listEditingCommands'
import {
  createAutoPairBackspaceCommand,
  createAutoPairPlugin,
  createInlineAutoReparsePlugin,
  handleHeadingStartBackspaceCommand,
  handleRawLinkCommitOnEnterCommand,
  looksLikeMarkdownText,
  parseTsvTableData,
  pasteMarkdownPlainText,
  pasteTsvIntoEditor
} from '@renderer/editor/plugins/editorErgonomics'
import {
  clearAllInlineFormat,
  computeOutlineScrollTop,
  deleteCurrentBlockCommand,
  findWordRangeAtPos,
  getActiveTableInfo,
  handleBlockquoteStartBackspaceCommand,
  handleStandaloneParagraphOutdentCommand,
  handleTableCellLineBreakCommand,
  handleTableEnterMoveBelowCommand,
  handleTableTabNextOrAddRowCommand,
  insertSmartLinkInline,
  insertTable,
  insertTaskList,
  moveCurrentBlockCommand,
  reorderTableCol,
  reorderTableRow,
  resizeTable,
  selectCurrentLineCommand,
  selectCurrentWordCommand,
  setHeading,
  setTableColumnAlignToggle,
  smartToggleInlineMark,
  tableCommands,
  toggleBulletList,
  toggleOrderedList
} from '@renderer/editor/commands'
import {
  buildClipboardPayload,
  buildCurrentBlockClipboardPayload,
  deleteCurrentBlockForCut,
  serializeSelectionToMarkdown,
  sliceToPlainText
} from '@renderer/editor/clipboardSerializer'
import {
  loadCodeMirrorLanguage,
  matchCodeMirrorLanguageDescription,
  suggestCodeMirrorLanguages,
  toggleCodeBlockComment
} from '@renderer/editor/nodeviews/codeBlockCmRuntime'
import { EditorState as CMState } from '@codemirror/state'
import type { EditorView as CMView } from '@codemirror/view'
import { parseMarkdownToDoc, parseMarkdownToDocWithLineMap } from '@renderer/editor/markdown/parser'
import { serializeDocToMarkdown } from '@renderer/editor/markdown/serializer'
import {
  mapProseMirrorPosToSourceCursor,
  mapSourceCursorToProseMirrorPos,
  normalizeCursorViewportOffsetY
} from '@renderer/editor/markdown/sourceCursorSync'
import {
  classifyImageHorizontalClick,
  formatHtmlImageSyntax,
  formatMarkdownImageSyntax,
  parseHtmlImageSyntax,
  parseMarkdownImageSyntax
} from '@renderer/editor/nodeviews/richBlockNodeViews'
import {
  classifyFileKind,
  collectInvolvedDriveRoots,
  computeCommonAncestorDir,
  computeTabDisplayPrefix,
  computeWorkspaceCoveragePlan,
  extractDriveRoot,
  getParentDir,
  getWorkspaceColorId,
  isDriveOrFsRoot,
  isPathInsideFolder,
  listAncestorDirsBetween,
  mergeWorkspaceFolders,
  normalizeFsPath,
  resolveTabWorkspaceMeta
} from '@shared/workspacePaths'

function createTestState(doc: ReturnType<typeof markoraSchema.nodes.doc.create>): EditorState {
  return EditorState.create({
    doc,
    plugins: [
      buildMarkoraInputRules(() => DEFAULT_SETTINGS),
      createCursorRevealPlugin(() => ({ expandSimpleBlock: false }))
    ]
  })
}

describe('Inline Syntax Bidirectional Cursor Boundary (Typora 1:1)', () => {
  it('marks all paired inline marks as inclusive: false in schema', () => {
    for (const name of ['code', 'strong', 'em', 'strike', 'underline', 'highlight', 'superscript', 'subscript', 'link']) {
      expect(markoraSchema.marks[name].spec.inclusive).toBe(false)
    }
  })

  it('keeps cursor outside inline code, strong, and em at range.to by default and steps in/out via ArrowLeft/ArrowRight', () => {
    const codeNode = markoraSchema.text('abc', [markoraSchema.marks.code.create()])
    const doc = markoraSchema.nodes.doc.create(null, [markoraSchema.nodes.paragraph.create(null, [codeNode])])
    let state = createTestState(doc)

    // Place caret at range.to (pos = 4) -> OUTSIDE code by default
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 4)))
    expect(state.storedMarks).toBeNull()
    expect(state.selection.$from.marks()).toHaveLength(0)

    // Typing a space + text at pos=4 inserts PLAIN unmarked text outside <code>
    const plainState = state.apply(state.tr.insertText(' plain'))
    expect(plainState.doc.firstChild?.childCount).toBe(2)
    expect(plainState.doc.firstChild?.child(0).text).toBe('abc')
    expect(plainState.doc.firstChild?.child(0).marks.map((m) => m.type.name)).toEqual(['code'])
    expect(plainState.doc.firstChild?.child(1).text).toBe(' plain')
    expect(plainState.doc.firstChild?.child(1).marks).toHaveLength(0)

    // ArrowLeft from outside range.to (pos=4) steps INSIDE right edge (`abc|`) without moving pos
    const entered = handleInlineBoundaryArrowLeft(state, (tr) => {
      state = state.apply(tr)
    })
    expect(entered).toBe(true)
    expect(state.selection.from).toBe(4)
    expect(state.storedMarks?.map((m) => m.type.name)).toEqual(['code'])

    // Typing 'd' while inside `abc|` appends inside <code> and preserves storedMarks=[code]
    state = state.apply(state.tr.insertText('d'))
    expect(state.doc.firstChild?.textContent).toBe('abcd')
    expect(state.doc.firstChild?.child(0).marks.map((m) => m.type.name)).toEqual(['code'])
    expect(state.storedMarks?.map((m) => m.type.name)).toEqual(['code'])

    // ArrowRight from inside right edge (`abcd|`) steps OUTSIDE right edge (`abcd`|`)
    const exited = handleInlineBoundaryArrowRight(state, (tr) => {
      state = state.apply(tr)
    })
    expect(exited).toBe(true)
    expect(state.selection.from).toBe(5)
    expect(state.storedMarks).toEqual([])

    // Typing ' out' now stays strictly outside <code>
    state = state.apply(state.tr.insertText(' out'))
    expect(state.doc.firstChild?.childCount).toBe(2)
    expect(state.doc.firstChild?.child(0).text).toBe('abcd')
    expect(state.doc.firstChild?.child(0).marks.map((m) => m.type.name)).toEqual(['code'])
    expect(state.doc.firstChild?.child(1).text).toBe(' out')
    expect(state.doc.firstChild?.child(1).marks).toHaveLength(0)
  })

  it('steps smoothly character-by-character across left boundary of bold mark (|**hi** -> *|*hi** -> **|hi**) via ArrowRight/ArrowLeft', () => {
    const boldNode = markoraSchema.text('hi', [markoraSchema.marks.strong.create()])
    const doc = markoraSchema.nodes.doc.create(null, [markoraSchema.nodes.paragraph.create(null, [boldNode])])
    let state = createTestState(doc)

    // At pos = 1 (left edge of **hi**), outside by default (|**hi**, offset 0)
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)))
    expect(state.selection.$from.marks()).toHaveLength(0)
    expect(getEffectiveInlineBoundaryOffset(state, getInlineBoundaryAtPos(state.doc, 1))).toBe(0)

    // 1st ArrowRight -> mid opening delimiter (*|*hi**, offset 1)
    handleInlineBoundaryArrowRight(state, (tr) => {
      state = state.apply(tr)
    })
    expect(state.selection.from).toBe(1)
    expect(getEffectiveInlineBoundaryOffset(state, getInlineBoundaryAtPos(state.doc, 1))).toBe(1)

    // 2nd ArrowRight -> INSIDE left edge (**|hi**, offset 2, storedMarks=[strong])
    handleInlineBoundaryArrowRight(state, (tr) => {
      state = state.apply(tr)
    })
    expect(state.selection.from).toBe(1)
    expect(getEffectiveInlineBoundaryOffset(state, getInlineBoundaryAtPos(state.doc, 1))).toBe(2)
    expect(state.storedMarks?.map((m) => m.type.name)).toEqual(['strong'])

    // 1st ArrowLeft -> mid opening delimiter (*|*hi**, offset 1)
    handleInlineBoundaryArrowLeft(state, (tr) => {
      state = state.apply(tr)
    })
    expect(getEffectiveInlineBoundaryOffset(state, getInlineBoundaryAtPos(state.doc, 1))).toBe(1)

    // 2nd ArrowLeft -> back OUTSIDE left edge (|**hi**, offset 0)
    handleInlineBoundaryArrowLeft(state, (tr) => {
      state = state.apply(tr)
    })
    expect(state.selection.from).toBe(1)
    expect(getEffectiveInlineBoundaryOffset(state, getInlineBoundaryAtPos(state.doc, 1))).toBe(0)
    expect(state.storedMarks).toEqual([])
  })

  it('keeps INLINE_MARK_EXIT_META transactions cleanly exited outside marks', () => {
    const doc = markoraSchema.nodes.doc.create(null, [
      markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('`abc`')])
    ])
    let state = createTestState(doc)
    const tr = state.tr
      .replaceWith(1, 6, markoraSchema.text('abc', [markoraSchema.marks.code.create()]))
      .setStoredMarks([])
      .setMeta(INLINE_MARK_EXIT_META, true)
    state = state.apply(tr)
    expect(state.storedMarks).toEqual([])
  })
})

describe('Safe Standalone-Line Code Fence Enter Conversion & 140+ Language Resolution', () => {
  it('converts ```bash + Enter strictly for the current line without swallowing neighboring paragraphs', () => {
    const doc = markoraSchema.nodes.doc.create(null, [
      markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('Line Above')]),
      markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('```bash')]),
      markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('Line Below')])
    ])
    let state = createTestState(doc)
    // Put cursor at end of second paragraph (`Line Above` takes 12 pos, para2 starts at 12, content 13..20)
    const para2End = 1 + 'Line Above'.length + 2 + '```bash'.length
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, para2End)))

    const enterCmd = createMarkdownBlockEnterCommand(() => DEFAULT_SETTINGS)
    const handled = enterCmd(state, (tr) => {
      state = state.apply(tr)
    })

    expect(handled).toBe(true)
    expect(state.doc.childCount).toBe(3)
    expect(state.doc.child(0).type.name).toBe('paragraph')
    expect(state.doc.child(0).textContent).toBe('Line Above')
    expect(state.doc.child(1).type.name).toBe('code_block')
    expect(state.doc.child(1).attrs.language).toBe('bash')
    expect(state.doc.child(1).textContent).toBe('')
    expect(state.doc.child(2).type.name).toBe('paragraph')
    expect(state.doc.child(2).textContent).toBe('Line Below')
    // Selection is inside the newly created code_block
    expect(state.selection.$from.parent.type.name).toBe('code_block')
  })

  it('does not trigger fence conversion when cursor is in the middle of a fence line', () => {
    const doc = markoraSchema.nodes.doc.create(null, [
      markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('```bash')])
    ])
    let state = createTestState(doc)
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 4)))
    const enterCmd = createMarkdownBlockEnterCommand(() => DEFAULT_SETTINGS)
    expect(enterCmd(state)).toBe(false)
  })

  it('converts ~~~python, $$, [toc], and --- cleanly on Enter', () => {
    const enterCmd = createMarkdownBlockEnterCommand(() => DEFAULT_SETTINGS)

    // ~~~python -> code_block(python)
    let st1 = createTestState(
      markoraSchema.nodes.doc.create(null, [
        markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('~~~python')])
      ])
    )
    st1 = st1.apply(st1.tr.setSelection(TextSelection.create(st1.doc, 10)))
    expect(enterCmd(st1, (tr) => (st1 = st1.apply(tr)))).toBe(true)
    expect(st1.doc.firstChild?.type.name).toBe('code_block')
    expect(st1.doc.firstChild?.attrs.language).toBe('python')

    // $$ -> math_block
    let st2 = createTestState(
      markoraSchema.nodes.doc.create(null, [
        markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('$$')])
      ])
    )
    st2 = st2.apply(st2.tr.setSelection(TextSelection.create(st2.doc, 3)))
    expect(enterCmd(st2, (tr) => (st2 = st2.apply(tr)))).toBe(true)
    expect(st2.doc.firstChild?.type.name).toBe('math_block')
  })

  it('resolves bash/sh/powershell/dockerfile/toml/nginx/csharp/kotlin and loads Shell LanguageSupport', async () => {
    for (const lang of ['bash', 'sh', 'shell', 'zsh', 'powershell', 'ps1', 'dockerfile', 'toml', 'ini', 'diff', 'nginx', 'yaml', 'yml', 'python', 'ts', 'rust', 'go', 'csharp', 'kotlin', 'swift', 'ruby', 'php']) {
      const desc = matchCodeMirrorLanguageDescription(lang)
      expect(desc, `Expected language description for "${lang}"`).not.toBeNull()
    }
    const bashExt = await loadCodeMirrorLanguage('bash')
    expect(bashExt).toBeTruthy()
    expect(Array.isArray(bashExt)).toBe(false)
  })
})

describe('Source Mode Bidirectional Cursor Sync, Image Alignment/Alt, Auto-Save Default & Ephemeral Bottom Line', () => {
  it('enables auto-save by default in DEFAULT_SETTINGS', () => {
    expect(DEFAULT_SETTINGS.enableAutoSave).toBe(true)
  })

  it('maps WYSIWYG cursor -> Source Mode line/col accurately across headings, bold paragraphs, and code blocks', () => {
    const md = '# Heading One\n\nHello **world** here\n\n```bash\necho "one"\necho "two"\n```'
    const doc = parseMarkdownToDoc(md)

    // 1. Inside heading at "One" (offset 8 inside "Heading One") -> line 1, col "# ".length + 8 = 10
    const headingPos = 1 + 8
    expect(mapProseMirrorPosToSourceCursor(doc, headingPos)).toEqual({ line: 1, col: 10 })

    // 2. Inside bold "world" at 'r' (plain offset 8 in "Hello world here") -> line 3, col = "Hello **wo".length = 10
    const paraStart = doc.child(0).nodeSize + 1
    expect(mapProseMirrorPosToSourceCursor(doc, paraStart + 8)).toEqual({ line: 3, col: 10 })

    // 3. Inside code block line 2 (`echo "two"` at col 5) -> line 7, col 5
    const codeStart = doc.child(0).nodeSize + doc.child(1).nodeSize + 1
    const codeLine2Off = 'echo "one"\n'.length + 5
    expect(mapProseMirrorPosToSourceCursor(doc, codeStart + codeLine2Off)).toEqual({ line: 7, col: 5 })
  })

  it('maps Source Mode cursor -> WYSIWYG with upward empty-line snap and strict top-of-doc clamp (never wraps to bottom)', () => {
    const md = '\n\n# Top Title\n\nFirst para\n\n\n\nSecond para\n'
    const { doc, spans } = parseMarkdownToDocWithLineMap(md)

    // 1. Blank line at very top (line 1 & line 2) -> strictly clamps to top of # Top Title (pos = 1), NEVER wraps to bottom!
    const topPos1 = mapSourceCursorToProseMirrorPos(doc, spans, md, { line: 1, col: 0 })
    const topPos2 = mapSourceCursorToProseMirrorPos(doc, spans, md, { line: 2, col: 0 })
    expect(topPos1).toBe(1)
    expect(topPos2).toBe(1)
    expect(doc.resolve(topPos1).parent.textContent).toBe('Top Title')

    // 2. Blank line 7 between "First para" (line 5) and "Second para" (line 9) -> snaps UPWARD to end of "First para"
    const snapPos = mapSourceCursorToProseMirrorPos(doc, spans, md, { line: 7, col: 0 })
    const $snap = doc.resolve(snapPos)
    expect($snap.parent.textContent).toBe('First para')
    expect($snap.parentOffset).toBe('First para'.length)

    // 3. Exact line/col on "Second para" (line 9, col 7 -> "Second |para")
    const secondPos = mapSourceCursorToProseMirrorPos(doc, spans, md, { line: 9, col: 7 })
    const $sec = doc.resolve(secondPos)
    expect($sec.parent.textContent).toBe('Second para')
    expect($sec.parentOffset).toBe(7)
  })

  it('round-trips aligned images (<p align="center|left|right"><img .../></p>) with alt and zoom cleanly', () => {
    const centered = '<p align="center"><img src="./arch.png" alt="Architecture" style="zoom: 75%;" /></p>'
    const doc = parseMarkdownToDoc(centered)
    const img = doc.firstChild?.firstChild
    expect(img?.type.name).toBe('image')
    expect(img?.attrs.align).toBe('center')
    expect(img?.attrs.alt).toBe('Architecture')
    expect(img?.attrs.zoom).toBe(75)
    expect(serializeDocToMarkdown(doc)).toBe(centered)

    const plain = '![Fallback](./pic.png)'
    const docPlain = parseMarkdownToDoc(plain)
    expect(docPlain.firstChild?.firstChild?.attrs.align).toBeNull()
    expect(serializeDocToMarkdown(docPlain)).toBe(plain)
  })

  it('creates Typora .unholdable trailing empty paragraph, recycles it if left empty, and promotes it if typed into', () => {
    const doc = markoraSchema.nodes.doc.create(null, [
      markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('Last text')])
    ])
    let state = EditorState.create({
      doc,
      plugins: [createTrailingEmptyLinePlugin()]
    })

    // Simulate clicking below last text -> inserts ephemeral empty paragraph
    const insertPos = state.doc.content.size
    const createTr = state.tr
      .insert(insertPos, markoraSchema.nodes.paragraph.create())
      .setMeta(trailingEmptyLinePluginKey, { active: true })
      .setMeta(EPHEMERAL_NO_DIRTY_META, true)
    createTr.setSelection(TextSelection.create(createTr.doc, insertPos + 1))
    state = state.apply(createTr)
    expect(state.doc.childCount).toBe(2)
    expect(trailingEmptyLinePluginKey.getState(state)?.active).toBe(true)

    // Move selection back to first paragraph without typing -> plugin auto-recycles the empty trailing line!
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)))
    expect(state.doc.childCount).toBe(1)
    expect(trailingEmptyLinePluginKey.getState(state)?.active).toBe(false)

    // Create again, this time TYPE into it -> promoted to permanent!
    const insertPos2 = state.doc.content.size
    const createTr2 = state.tr
      .insert(insertPos2, markoraSchema.nodes.paragraph.create())
      .setMeta(trailingEmptyLinePluginKey, { active: true })
    createTr2.setSelection(TextSelection.create(createTr2.doc, insertPos2 + 1))
    state = state.apply(createTr2)
    state = state.apply(state.tr.insertText('Kept!'))
    expect(trailingEmptyLinePluginKey.getState(state)?.active).toBe(false)

    // Move selection away -> stays permanently!
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)))
    expect(state.doc.childCount).toBe(2)
    expect(state.doc.lastChild?.textContent).toBe('Kept!')
  })

  it('formats and parses Markdown image syntax ![alt](src) cleanly including Chinese text, titles, and paths with spaces', () => {
    expect(formatMarkdownImageSyntax('自定义文本', './pic.png')).toBe('![自定义文本](./pic.png)')
    expect(formatMarkdownImageSyntax('架构图', './my folder/pic.png', '主图')).toBe('![架构图](<./my folder/pic.png> "主图")')

    expect(parseMarkdownImageSyntax('![自定义文本](./pic.png)')).toEqual({
      alt: '自定义文本',
      src: './pic.png',
      title: ''
    })
    expect(parseMarkdownImageSyntax('![架构图](<./my folder/pic (1).png> "主图")')).toEqual({
      alt: '架构图',
      src: './my folder/pic (1).png',
      title: '主图'
    })
    expect(parseMarkdownImageSyntax('![](data:image/png;base64,abc==)')).toEqual({
      alt: '',
      src: 'data:image/png;base64,abc==',
      title: ''
    })
    expect(parseMarkdownImageSyntax('![empty]()')).toEqual({
      alt: 'empty',
      src: '',
      title: ''
    })
    // Incomplete syntax returns null while mid-edit
    expect(parseMarkdownImageSyntax('![broken](./pic.png')).toBeNull()
    expect(parseMarkdownImageSyntax('plain text')).toBeNull()
  })

  it('emits symmetric unobstructed normal-height image caret decorations and hides giant native caret on bare edges', () => {
    const plugin = createCursorRevealPlugin(() => DEFAULT_SETTINGS)
    const getDecoClasses = (state: EditorState): string[] => {
      const decos = plugin.props.decorations?.call(plugin, state)
      if (!(decos instanceof DecorationSet)) return []
      return decos
        .find()
        .map((d) => ((d as unknown as { type?: { attrs?: { class?: string } } }).type?.attrs?.class || ''))
        .filter(Boolean)
    }

    const standaloneDoc = markoraSchema.nodes.doc.create(null, [
      markoraSchema.nodes.paragraph.create(null, [
        markoraSchema.nodes.image.create({ src: './demo.png', alt: 'demo' })
      ])
    ])

    // 1. Caret at bare LEFT edge of image (pos 1)
    const leftState = EditorState.create({
      doc: standaloneDoc,
      selection: TextSelection.create(standaloneDoc, 1),
      plugins: [plugin]
    })
    const leftClasses = getDecoClasses(leftState)
    expect(leftClasses.some((c) => c.includes('md-image-hide-native-caret'))).toBe(true)
    expect(leftClasses.some((c) => c.includes('md-image-caret-before') && c.includes('md-image-caret-show-before'))).toBe(true)

    // 2. Caret at bare RIGHT edge of image (pos 2)
    const rightState = EditorState.create({
      doc: standaloneDoc,
      selection: TextSelection.create(standaloneDoc, 2),
      plugins: [plugin]
    })
    const rightClasses = getDecoClasses(rightState)
    expect(rightClasses.some((c) => c.includes('md-image-hide-native-caret'))).toBe(true)
    expect(rightClasses.some((c) => c.includes('md-image-caret-after') && c.includes('md-image-caret-show-after'))).toBe(true)

    // 3. Caret between preceding text and image ("Hi[img]", caret at pos 3):
    // keeps spacing margin guard, restores normal native text caret (no hide-native-caret / no duplicate ::before)
    const textBeforeDoc = markoraSchema.nodes.doc.create(null, [
      markoraSchema.nodes.paragraph.create(null, [
        markoraSchema.text('Hi'),
        markoraSchema.nodes.image.create({ src: './demo.png', alt: 'demo' })
      ])
    ])
    const betweenLeftState = EditorState.create({
      doc: textBeforeDoc,
      selection: TextSelection.create(textBeforeDoc, 3),
      plugins: [plugin]
    })
    const betweenLeftClasses = getDecoClasses(betweenLeftState)
    expect(betweenLeftClasses.some((c) => c.includes('md-image-hide-native-caret'))).toBe(false)
    expect(betweenLeftClasses.some((c) => c === 'md-image-caret-before')).toBe(true)

    // 4. Caret between image and trailing text ("[img]Hi", caret at pos 2):
    // keeps right spacing margin guard without hiding normal native text caret
    const textAfterDoc = markoraSchema.nodes.doc.create(null, [
      markoraSchema.nodes.paragraph.create(null, [
        markoraSchema.nodes.image.create({ src: './demo.png', alt: 'demo' }),
        markoraSchema.text('Hi')
      ])
    ])
    const betweenRightState = EditorState.create({
      doc: textAfterDoc,
      selection: TextSelection.create(textAfterDoc, 2),
      plugins: [plugin]
    })
    const betweenRightClasses = getDecoClasses(betweenRightState)
    expect(betweenRightClasses.some((c) => c.includes('md-image-hide-native-caret'))).toBe(false)
    expect(betweenRightClasses.some((c) => c === 'md-image-caret-after')).toBe(true)
  })

  it('finds nearest textblock rect for inter-line vertical margin gap clicks and ignores clicks already inside a line', () => {
    const rects = [
      { left: 100, right: 600, top: 100, bottom: 126 },
      { left: 100, right: 600, top: 142, bottom: 168 }
    ]
    // Inside line 1 -> null (ProseMirror handles natively)
    expect(findNearestTextblockRectForGapClick(320, 112, rects)).toBeNull()
    // In vertical gap closer to line 1 (y=130, 4px below line 1 vs 12px above line 2) -> picks line 1
    expect(findNearestTextblockRectForGapClick(320, 130, rects)?.index).toBe(0)
    // In vertical gap closer to line 2 (y=139, 13px below line 1 vs 3px above line 2) -> picks line 2
    expect(findNearestTextblockRectForGapClick(320, 139, rects)?.index).toBe(1)

    // Drag deadzone: small jitter (<14px) must NOT start drag-selection; deliberate drag (>=14px) starts smoothly
    expect(LINE_GAP_DRAG_THRESHOLD_PX).toBeGreaterThanOrEqual(12)
    expect(shouldStartLineGapDrag(300, 139, 305, 141)).toBe(false)
    expect(shouldStartLineGapDrag(300, 139, 310, 139)).toBe(false)
    expect(shouldStartLineGapDrag(300, 139, 316, 139)).toBe(true)
    expect(shouldStartLineGapDrag(300, 139, 300, 155)).toBe(true)
  })

  it('formats and parses HTML image syntax cleanly alongside Markdown syntax', () => {
    const html = formatHtmlImageSyntax({
      src: './arch.png',
      alt: '系统架构',
      align: 'center',
      zoom: 75
    })
    expect(html).toBe('<p align="center"><img src="./arch.png" alt="系统架构" style="zoom: 75%;" /></p>')
    expect(parseHtmlImageSyntax(html)).toEqual({
      src: './arch.png',
      alt: '系统架构',
      title: '',
      align: 'center',
      zoom: 75
    })
    expect(parseHtmlImageSyntax('<img src="./plain.png" alt="Plain" />')).toEqual({
      src: './plain.png',
      alt: 'Plain',
      title: '',
      align: null,
      zoom: null
    })
    expect(parseHtmlImageSyntax('<img src="./broken')).toBeNull()
  })

  it('parses both ==highlight== and GitHub <mark>highlight</mark> and enforces non-sticky cursor escape', () => {
    const doc = parseMarkdownToDoc('前缀 ==重点一== 与 <mark>重点二</mark> 后缀')
    const marksFound: string[] = []
    doc.firstChild?.forEach((child) => {
      if (child.isText && child.marks.some((m) => m.type === markoraSchema.marks.highlight)) {
        marksFound.push(child.text || '')
      }
    })
    expect(marksFound).toEqual(['重点一', '重点二'])
    expect(serializeDocToMarkdown(doc)).toBe('前缀 ==重点一== 与 ==重点二== 后缀')

    // Cursor right after `重点一` is OUTSIDE highlight (`inclusive: false`), ArrowLeft enters, ArrowRight exits cleanly
    const hlDoc = markoraSchema.nodes.doc.create(null, [
      markoraSchema.nodes.paragraph.create(null, [
        markoraSchema.text('重点', [markoraSchema.marks.highlight.create()])
      ])
    ])
    let state = EditorState.create({
      doc: hlDoc,
      selection: TextSelection.create(hlDoc, 3),
      plugins: [createCursorRevealPlugin(() => ({ expandSimpleBlock: false }))]
    })
    expect(state.selection.$from.marks()).toHaveLength(0)

    // ArrowLeft steps char-by-char across closing `==` (`==重点==|` -> `==重点=|=` -> `==重点|==`)
    handleInlineBoundaryArrowLeft(state, (tr) => {
      state = state.apply(tr)
    })
    handleInlineBoundaryArrowLeft(state, (tr) => {
      state = state.apply(tr)
    })
    expect(state.storedMarks?.some((m) => m.type === markoraSchema.marks.highlight)).toBe(true)

    // ArrowRight steps char-by-char back outside closing `==` (`==重点|==` -> `==重点=|=` -> `==重点==|`)
    handleInlineBoundaryArrowRight(state, (tr) => {
      state = state.apply(tr)
    })
    handleInlineBoundaryArrowRight(state, (tr) => {
      state = state.apply(tr)
    })
    expect(state.storedMarks).toEqual([])
  })

  it('converts > [!TIP] inside blockquote into GitHub alert_block on Enter and exits cleanly on empty Enter or Backspace', () => {
    const enterCmd = createMarkdownBlockEnterCommand(() => DEFAULT_SETTINGS)
    const bsCmd = createAlertBlockBackspaceCommand()

    // Simulate user having typed `> ` (creating blockquote) followed by `[!TIP]`
    const bqDoc = markoraSchema.nodes.doc.create(null, [
      markoraSchema.nodes.blockquote.create(null, [
        markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('[!TIP]')])
      ])
    ])
    let state = EditorState.create({
      doc: bqDoc,
      selection: TextSelection.create(bqDoc, 2 + '[!TIP]'.length)
    })
    const converted = enterCmd(state, (tr) => {
      state = state.apply(tr)
    })
    expect(converted).toBe(true)
    expect(state.doc.firstChild?.type.name).toBe('alert_block')
    expect(state.doc.firstChild?.attrs.alertType).toBe('tip')

    // Type body text, add an empty second paragraph inside alert_block, then press Enter -> exits alert_block to normal paragraph below!
    state = state.apply(state.tr.insertText('Useful GitHub tip'))
    const alertNode = state.doc.firstChild!
    const withTrailingEmpty = markoraSchema.nodes.doc.create(null, [
      markoraSchema.nodes.alert_block.create(alertNode.attrs, [
        alertNode.firstChild!,
        markoraSchema.nodes.paragraph.create()
      ])
    ])
    state = EditorState.create({
      doc: withTrailingEmpty,
      selection: TextSelection.create(withTrailingEmpty, withTrailingEmpty.content.size - 2)
    })
    const exited = enterCmd(state, (tr) => {
      state = state.apply(tr)
    })
    expect(exited).toBe(true)
    expect(state.doc.childCount).toBe(2)
    expect(state.doc.child(0).type.name).toBe('alert_block')
    expect(state.doc.child(1).type.name).toBe('paragraph')
    expect(state.selection.$from.parent).toBe(state.doc.child(1))

    // Backspace at very start of alert_block unwraps it cleanly to plain paragraph
    let bsState = EditorState.create({
      doc: markoraSchema.nodes.doc.create(null, [
        markoraSchema.nodes.alert_block.create({ alertType: 'note' }, [
          markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('Inside note')])
        ])
      ]),
      selection: TextSelection.create(
        markoraSchema.nodes.doc.create(null, [
          markoraSchema.nodes.alert_block.create({ alertType: 'note' }, [
            markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('Inside note')])
          ])
        ]),
        2
      )
    })
    const unwrapped = bsCmd(bsState, (tr) => {
      bsState = bsState.apply(tr)
    })
    expect(unwrapped).toBe(true)
    expect(bsState.doc.firstChild?.type.name).toBe('paragraph')
    expect(bsState.doc.firstChild?.textContent).toBe('Inside note')
  })

  it('switches code block Ctrl+/ comment syntax per language and falls back to # when no language is set', async () => {
    const runToggle = async (lang: string, initial: string): Promise<string> => {
      const ext = lang ? await loadCodeMirrorLanguage(lang) : []
      let cmState = CMState.create({
        doc: initial,
        selection: { anchor: 0 },
        extensions: [ext]
      })
      const mockView = {
        get state() {
          return cmState
        },
        dispatch(tr: Parameters<CMView['dispatch']>[0]) {
          cmState = (tr as { state?: CMState }).state ?? cmState.update(tr as never).state
        }
      } as unknown as CMView
      toggleCodeBlockComment(mockView)
      return cmState.doc.toString()
    }

    expect(await runToggle('javascript', 'const x = 1')).toBe('// const x = 1')
    expect(await runToggle('python', 'x = 1')).toBe('# x = 1')
    expect(await runToggle('sql', 'SELECT 1')).toBe('-- SELECT 1')
    // No language -> automatic `# ` fallback, and toggling again uncomments cleanly!
    const commentedPlain = await runToggle('', '  plain line')
    expect(commentedPlain).toBe('  # plain line')
    expect(await runToggle('', commentedPlain)).toBe('  plain line')
  })

  it('disables image node draggable (prevents accidental drag-copy) and preserves cursor viewport Y across mode toggles', () => {
    expect(markoraSchema.nodes.image.spec.draggable).toBe(false)

    // In-viewport cursor Y is preserved verbatim for spatial continuity
    expect(normalizeCursorViewportOffsetY(235, 720)).toBe(235)
    expect(normalizeCursorViewportOffsetY(540, 720)).toBe(540)
    // Out-of-viewport / extreme edge / null falls back cleanly to 42% visual center
    expect(normalizeCursorViewportOffsetY(-30, 700)).toBe(Math.round(700 * 0.42))
    expect(normalizeCursorViewportOffsetY(695, 700)).toBe(Math.round(700 * 0.42))
    expect(normalizeCursorViewportOffsetY(null, 700)).toBe(Math.round(700 * 0.42))
  })
})

describe('Round 7: IDEA Multi-Tab Defaults & Workspace Coverage Path Planning', () => {
  it('enables multi-tab bar by default in DEFAULT_SETTINGS', () => {
    expect(DEFAULT_SETTINGS.enableTabs).toBe(true)
  })

  it('normalizes Windows, UNC, and POSIX paths and computes parent directories accurately', () => {
    expect(normalizeFsPath('D:/Notes//sub/')).toBe('D:\\Notes\\sub')
    expect(normalizeFsPath('D:\\')).toBe('D:\\')
    expect(normalizeFsPath('\\\\server\\share\\docs\\')).toBe('\\\\server\\share\\docs')
    expect(normalizeFsPath('/home/user//docs/')).toBe('/home/user/docs')

    expect(getParentDir('D:\\Work\\FolderA\\a.md')).toBe('D:\\Work\\FolderA')
    expect(getParentDir('D:\\root.md')).toBe('D:\\')
    expect(getParentDir('/tmp/a.md')).toBe('/tmp')
    expect(getParentDir('/root.md')).toBe('/')
  })

  it('checks folder containment strictly on path segment boundaries (never false-matches sibling prefixes)', () => {
    expect(isPathInsideFolder('D:\\Notes\\sub\\a.md', 'D:\\Notes')).toBe(true)
    expect(isPathInsideFolder('d:\\notes\\sub\\a.md', 'D:\\Notes')).toBe(true)
    expect(isPathInsideFolder('D:\\Notes', 'D:\\Notes')).toBe(true)
    // Critical sibling prefix guard: D:\Notes2 is NOT inside D:\Notes!
    expect(isPathInsideFolder('D:\\Notes2\\a.md', 'D:\\Notes')).toBe(false)
    expect(isPathInsideFolder('C:\\Notes\\a.md', 'D:\\Notes')).toBe(false)
  })

  it('computes common ancestor dir and workspace coverage plans for inside, sibling, drive-root, and cross-drive drops', () => {
    expect(isDriveOrFsRoot('D:\\')).toBe(true)
    expect(isDriveOrFsRoot('C:/')).toBe(true)
    expect(isDriveOrFsRoot('/')).toBe(true)
    expect(isDriveOrFsRoot('\\\\server\\share')).toBe(true)
    expect(isDriveOrFsRoot('D:\\Work')).toBe(false)

    expect(computeCommonAncestorDir(['D:\\Work\\Alpha', 'D:\\Work\\Beta\\nested'])).toBe('D:\\Work')
    expect(computeCommonAncestorDir(['D:\\办公\\软件研发\\typora-clone', 'D:\\笔记'])).toBe('D:\\')
    expect(computeCommonAncestorDir(['C:\\Docs', 'D:\\Notes'])).toBeNull()

    // 1. Already covered inside active workspace -> no workspace update prompt needed
    expect(
      computeWorkspaceCoveragePlan('D:\\Work', ['D:\\Work\\FolderA\\a.md'], 'D:\\Work\\FolderB\\b.md')
    ).toEqual({
      needsUpdate: false,
      strategy: 'already-covered',
      droppedDir: 'D:\\Work\\FolderB',
      commonDir: 'D:\\Work',
      reason: 'already-covered'
    })

    // 2. Near sibling folder outside active workspace -> propose merging to common ancestor D:\Work
    expect(
      computeWorkspaceCoveragePlan('D:\\Work\\FolderA', ['D:\\Work\\FolderA\\a.md'], 'D:\\Work\\FolderB\\b.md')
    ).toEqual({
      needsUpdate: true,
      strategy: 'common-ancestor',
      droppedDir: 'D:\\Work\\FolderB',
      commonDir: 'D:\\Work',
      reason: 'common-ancestor'
    })

    // 3. Distant directories whose common ancestor degrades to drive root D:\ -> use VS Code/IDEA multi-root workspace!
    expect(
      computeWorkspaceCoveragePlan(
        ['D:\\办公\\软件研发\\typora-clone'],
        ['D:\\办公\\软件研发\\typora-clone\\README.md'],
        'D:\\笔记\\daily.md'
      )
    ).toEqual({
      needsUpdate: true,
      strategy: 'multi-root',
      droppedDir: 'D:\\笔记',
      commonDir: 'D:\\',
      reason: 'drive-root'
    })

    // 4. Cross-drive drop -> multi-root side-by-side workspace
    expect(
      computeWorkspaceCoveragePlan('C:\\Docs', ['C:\\Docs\\a.md'], 'D:\\Notes\\b.md')
    ).toEqual({
      needsUpdate: true,
      strategy: 'multi-root',
      droppedDir: 'D:\\Notes',
      commonDir: null,
      reason: 'cross-drive'
    })

    // 5. Multi-root workspace already covers both roots cleanly
    const mergedRoots = mergeWorkspaceFolders(['D:\\办公\\软件研发\\typora-clone'], 'D:\\笔记')
    expect(mergedRoots).toEqual(['D:\\办公\\软件研发\\typora-clone', 'D:\\笔记'])
    expect(
      computeWorkspaceCoveragePlan(mergedRoots, ['D:\\办公\\软件研发\\typora-clone\\README.md'], 'D:\\笔记\\sub\\a.md')
    ).toEqual({
      needsUpdate: false,
      strategy: 'already-covered',
      droppedDir: 'D:\\笔记\\sub',
      commonDir: 'D:\\办公\\软件研发\\typora-clone',
      reason: 'already-covered'
    })
  })

  it('classifies sidebar files (markdown / image / text / binary) and resolves IDEA multi-workspace tab colors', () => {
    expect(classifyFileKind('README.md')).toBe('markdown')
    expect(classifyFileKind('notes.txt')).toBe('markdown')
    expect(classifyFileKind('diagram.png')).toBe('image')
    expect(classifyFileKind('photo.WEBP')).toBe('image')
    expect(classifyFileKind('icon.svg')).toBe('image')
    expect(classifyFileKind('app.ts')).toBe('text')
    expect(classifyFileKind('package.json')).toBe('text')
    expect(classifyFileKind('Dockerfile')).toBe('text')
    expect(classifyFileKind('installer.exe')).toBe('binary')
    expect(classifyFileKind('archive.zip')).toBe('binary')

    expect(getWorkspaceColorId(0)).toBe('blue')
    expect(getWorkspaceColorId(1)).toBe('emerald')
    expect(getWorkspaceColorId(2)).toBe('amber')
    expect(getWorkspaceColorId(-1)).toBe('external')

    const roots = ['D:\\办公\\软件研发\\typora-clone', 'D:\\笔记']
    expect(resolveTabWorkspaceMeta('D:\\办公\\软件研发\\typora-clone\\README.md', roots)).toEqual({
      workspaceIndex: 0,
      workspaceRoot: 'D:\\办公\\软件研发\\typora-clone',
      workspaceName: 'typora-clone',
      colorId: 'blue'
    })
    expect(resolveTabWorkspaceMeta('D:\\笔记\\Steam挂刀.md', roots)).toEqual({
      workspaceIndex: 1,
      workspaceRoot: 'D:\\笔记',
      workspaceName: '笔记',
      colorId: 'emerald'
    })
    expect(resolveTabWorkspaceMeta('C:\\Outside\\misc.md', roots)).toEqual({
      workspaceIndex: -1,
      workspaceRoot: null,
      workspaceName: 'Outside',
      colorId: 'external'
    })

    // IntelliJ IDEA directory/filename prefix formatting (`目录1/xx`, `目录2/yy`)
    expect(computeTabDisplayPrefix('D:\\办公\\软件研发\\typora-clone\\测试笔记.md', [roots[0]], false, false)).toBe('')
    expect(computeTabDisplayPrefix('D:\\办公\\软件研发\\typora-clone\\测试笔记.md', roots, true, false)).toBe('typora-clone/')
    expect(computeTabDisplayPrefix('D:\\笔记\\Steam挂刀.md', roots, true, false)).toBe('笔记/')
    expect(computeTabDisplayPrefix('D:\\笔记\\安全\\密码.md', roots, true, true)).toBe('笔记/安全/')
    expect(computeTabDisplayPrefix('C:\\Outside\\misc.md', [roots[0]], true, false)).toBe('Outside/')

    // Drive root extraction & deduplicated collection for Directory View
    expect(extractDriveRoot('D:\\办公\\软件研发\\typora-clone')).toBe('D:\\')
    expect(extractDriveRoot('c:/Users/test/a.md')).toBe('C:\\')
    expect(extractDriveRoot('\\\\server\\share\\docs\\a.md')).toBe('\\\\server\\share')
    expect(extractDriveRoot('/home/user/notes')).toBe('/')
    expect(
      collectInvolvedDriveRoots(
        ['D:\\办公\\软件研发\\typora-clone', 'D:\\笔记'],
        ['D:\\办公\\软件研发\\typora-clone\\README.md']
      )
    ).toEqual(['D:\\'])
    expect(
      collectInvolvedDriveRoots(
        ['D:\\办公\\软件研发\\typora-clone'],
        ['C:\\Users\\demo\\note.md']
      )
    ).toEqual(['C:\\', 'D:\\'])

    // Step-by-step ancestor chain for IDEA "Select Opened File" & bounded directory expansion
    expect(listAncestorDirsBetween('D:\\', 'D:\\办公\\软件研发\\typora-clone')).toEqual([
      'D:\\',
      'D:\\办公',
      'D:\\办公\\软件研发',
      'D:\\办公\\软件研发\\typora-clone'
    ])
    expect(
      listAncestorDirsBetween('D:\\办公\\软件研发\\typora-clone', 'D:\\办公\\软件研发\\typora-clone\\docs\\sub')
    ).toEqual([
      'D:\\办公\\软件研发\\typora-clone',
      'D:\\办公\\软件研发\\typora-clone\\docs',
      'D:\\办公\\软件研发\\typora-clone\\docs\\sub'
    ])
    expect(listAncestorDirsBetween('D:\\', 'D:\\')).toEqual(['D:\\'])
    expect(listAncestorDirsBetween('C:\\alpha', 'D:\\beta')).toEqual([])
  })

  it('merges a non-list paragraph directly onto the end of a preceding list item on Backspace and Delete (never creates a new list item)', () => {
    const md = '- item 1\n- item 2\n\nnext line'
    let state = EditorState.create({ doc: parseMarkdownToDoc(md) })

    // 1. Place cursor at offset 0 of `next line` (paragraph directly after bullet_list) and press Backspace
    const listSize = state.doc.child(0).nodeSize
    const nextParaStart = listSize + 1
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, nextParaStart)))
    let handled = handleListBackspaceCommand(state, (tr) => {
      state = state.apply(tr)
    })
    expect(handled).toBe(true)
    expect(state.doc.childCount).toBe(1)
    expect(state.doc.child(0).type.name).toBe('bullet_list')
    expect(state.doc.child(0).childCount).toBe(2) // Still ONLY 2 list items!
    expect(state.doc.child(0).child(1).textContent).toBe('item 2next line')

    // 2. Now test Delete at the very end of the last item of an ordered list followed by a plain paragraph
    let delState = EditorState.create({ doc: parseMarkdownToDoc('1. first\n2. second\n\ntail text') })
    const olNode = delState.doc.child(0)
    // End of `second`: inside ol(1) + item1 + item2(1) + p(1) + "second".length
    const secondEndPos = 1 + olNode.child(0).nodeSize + 1 + 1 + 'second'.length
    delState = delState.apply(delState.tr.setSelection(TextSelection.create(delState.doc, secondEndPos)))
    handled = handleListDeleteCommand(delState, (tr) => {
      delState = delState.apply(tr)
    })
    expect(handled).toBe(true)
    expect(delState.doc.childCount).toBe(1)
    expect(delState.doc.child(0).childCount).toBe(2) // Still ONLY 2 list items!
    expect(delState.doc.child(0).child(1).textContent).toBe('secondtail text')
  })

  it('lifts a non-empty list item up one level on Enter at offset 0 when preceding sibling item is empty (keeps empty item above, stops infinite empty bullets)', () => {
    // Case 1: Top-level bullet list
    let state = EditorState.create({ doc: parseMarkdownToDoc('- one\n- two') })
    const ul = state.doc.child(0)
    const twoStart = 1 + ul.child(0).nodeSize + 1 + 1 // start of "two"
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, twoStart)))

    // 1st Enter at offset 0 of "two" (prev item "one" is non-empty) -> creates 1 empty item above
    let ok = handleListEnterCommand(state, (tr) => {
      state = state.apply(tr)
    })
    expect(ok).toBe(true)
    expect(state.doc.child(0).childCount).toBe(3)
    expect(state.doc.child(0).child(1).textContent).toBe('')
    expect(state.doc.child(0).child(2).textContent).toBe('two')

    // 2nd Enter at offset 0 of "two" (prev item IS empty!) -> keeps empty item above & lifts "two" to normal paragraph!
    ok = handleListEnterCommand(state, (tr) => {
      state = state.apply(tr)
    })
    expect(ok).toBe(true)
    expect(state.doc.childCount).toBe(2)
    expect(state.doc.child(0).type.name).toBe('bullet_list')
    expect(state.doc.child(0).childCount).toBe(2) // "one" + preserved empty item
    expect(state.doc.child(0).child(1).textContent).toBe('')
    expect(state.doc.child(1).type.name).toBe('paragraph')
    expect(state.doc.child(1).textContent).toBe('two')

    // Case 2: Nested ordered list -> lifts into parent ordered list item!
    let nested = EditorState.create({ doc: parseMarkdownToDoc('1. outer\n   1. sub1\n   2. sub2') })
    // Locate offset 0 of "sub2"
    let sub2Pos = -1
    nested.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent === 'sub2') {
        sub2Pos = pos + 1
        return false
      }
      return true
    })
    expect(sub2Pos).toBeGreaterThan(0)
    nested = nested.apply(nested.tr.setSelection(TextSelection.create(nested.doc, sub2Pos)))

    // 1st Enter -> empty nested item above "sub2"
    expect(
      handleListEnterCommand(nested, (tr) => {
        nested = nested.apply(tr)
      })
    ).toBe(true)
    // 2nd Enter -> keeps empty nested item & promotes "sub2" up to outer ordered_list item #2!
    expect(
      handleListEnterCommand(nested, (tr) => {
        nested = nested.apply(tr)
      })
    ).toBe(true)
    expect(nested.doc.childCount).toBe(1)
    expect(nested.doc.child(0).type.name).toBe('ordered_list')
    expect(nested.doc.child(0).childCount).toBe(2) // outer + promoted sub2!
    expect(nested.doc.child(0).child(1).firstChild?.textContent).toBe('sub2')
  })

  it('implements 2-step list Backspace (list item -> indented continuation paragraph -> normal paragraph -> inline merge) and lossless Markdown serialization', () => {
    let state = EditorState.create({ doc: parseMarkdownToDoc('- alpha\n- beta\n- gamma') })
    const betaPos = 1 + state.doc.child(0).child(0).nodeSize + 1 + 1
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, betaPos)))

    // Step 1: Backspace #1 at offset 0 of `- beta` -> removes bullet, becomes indented 2nd paragraph inside `alpha`'s list_item!
    expect(
      handleListBackspaceCommand(state, (tr) => {
        state = state.apply(tr)
      })
    ).toBe(true)
    expect(state.doc.child(0).childCount).toBe(2) // alpha(with beta continuation) + gamma
    expect(state.doc.child(0).child(0).childCount).toBe(2)
    expect(state.doc.child(0).child(0).child(0).textContent).toBe('alpha')
    expect(state.doc.child(0).child(0).child(1).textContent).toBe('beta')
    // Verify loose-list Markdown round-trip preserves the indented continuation paragraph!
    const serialized = serializeDocToMarkdown(state.doc)
    expect(serialized).toContain('- alpha\n\n  beta')
    const reparsed = parseMarkdownToDoc(serialized)
    expect(reparsed.child(0).child(0).childCount).toBe(2)
    expect(reparsed.child(0).child(0).child(1).textContent).toBe('beta')

    // Step 2: Backspace #2 at offset 0 of indented `beta` -> lifts to normal flush-left paragraph between lists (does NOT jump onto `alpha`!)
    expect(
      handleListBackspaceCommand(state, (tr) => {
        state = state.apply(tr)
      })
    ).toBe(true)
    expect(state.doc.childCount).toBe(3) // bullet_list(alpha), paragraph(beta), bullet_list(gamma)
    expect(state.doc.child(0).type.name).toBe('bullet_list')
    expect(state.doc.child(1).type.name).toBe('paragraph')
    expect(state.doc.child(1).textContent).toBe('beta')
    expect(state.doc.child(2).type.name).toBe('bullet_list')
    expect(state.doc.child(2).child(0).textContent).toBe('gamma')

    // Step 3: Backspace #3 at offset 0 of flush-left `beta` -> merges inline onto end of `alpha`!
    expect(
      handleListBackspaceCommand(state, (tr) => {
        state = state.apply(tr)
      })
    ).toBe(true)
    expect(state.doc.child(0).child(0).textContent).toBe('alphabeta')

    // Top-level list 1st item Backspace -> directly becomes normal paragraph
    let firstState = EditorState.create({ doc: parseMarkdownToDoc('- only first\n- second') })
    firstState = firstState.apply(firstState.tr.setSelection(TextSelection.create(firstState.doc, 3)))
    expect(
      handleListBackspaceCommand(firstState, (tr) => {
        firstState = firstState.apply(tr)
      })
    ).toBe(true)
    expect(firstState.doc.child(0).type.name).toBe('paragraph')
    expect(firstState.doc.child(0).textContent).toBe('only first')
    expect(firstState.doc.child(1).type.name).toBe('bullet_list')
  })

  it('serializes full-document and partial selections cleanly across fenced code blocks without line numbers', () => {
    const md = '# Title\n\nIntro **bold** text\n\n```bash\necho "line one"\necho "line two"\n```\n\nFooter line'
    const doc = parseMarkdownToDoc(md)
    const allState = EditorState.create({ doc, selection: new AllSelection(doc) })

    const plainPayload = buildClipboardPayload(allState, { copyMarkdownByDefault: false })
    expect(plainPayload.text).toContain('Title')
    expect(plainPayload.text).toContain('Intro bold text')
    expect(plainPayload.text).toContain('echo "line one"\necho "line two"')
    expect(plainPayload.text).toContain('Footer line')
    expect(plainPayload.text).not.toContain('Copy')

    const mdPayload = buildClipboardPayload(allState, { copyMarkdownByDefault: true })
    expect(mdPayload.text).toContain('# Title')
    expect(mdPayload.text).toContain('Intro **bold** text')
    expect(mdPayload.text).toContain('```bash\necho "line one"\necho "line two"\n```')
    expect(mdPayload.text).toContain('Footer line')
    expect(serializeSelectionToMarkdown(allState)).toBe(mdPayload.text)
    expect(sliceToPlainText(allState.selection.content())).toContain('echo "line one"')
  })
})

describe('Round 15 Writing Habits Ergonomics (H1–H6)', () => {
  it('H1: downgrades heading at offset 0 to normal paragraph on Backspace instead of merging upward', () => {
    let state = EditorState.create({ doc: parseMarkdownToDoc('# Heading One\n\n## Heading Two') })
    const h2Start = state.doc.child(0).nodeSize + 1
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, h2Start)))

    expect(
      handleHeadingStartBackspaceCommand(state, (tr) => {
        state = state.apply(tr)
      })
    ).toBe(true)
    expect(state.doc.childCount).toBe(2)
    expect(state.doc.child(0).type.name).toBe('heading')
    expect(state.doc.child(1).type.name).toBe('paragraph')
    expect(state.doc.child(1).textContent).toBe('Heading Two')
    expect(state.selection.from).toBe(h2Start)

    // Subsequent call on plain paragraph returns false so normal Backspace can proceed
    expect(handleHeadingStartBackspaceCommand(state)).toBe(false)
  })

  it('H2: detects Markdown plain text accurately and parses it into WYSIWYG nodes on paste', () => {
    expect(looksLikeMarkdownText('### Sub Heading\n\n- Bullet item')).toBe(true)
    expect(looksLikeMarkdownText('Hello **bold** and `code`')).toBe(true)
    expect(looksLikeMarkdownText('Plain everyday sentence without syntax.')).toBe(false)

    // Block-level Markdown pasted into empty paragraph replaces it cleanly
    let state = EditorState.create({
      doc: markoraSchema.nodes.doc.create(null, [markoraSchema.nodes.paragraph.create()])
    })
    const fakeView = {
      get state() {
        return state
      },
      dispatch(tr: any) {
        state = state.apply(tr)
      }
    } as any

    expect(pasteMarkdownPlainText(fakeView, '### Pasted Heading\n\n- Item A\n- Item B', {})).toBe(true)
    expect(state.doc.child(0).type.name).toBe('heading')
    expect(state.doc.child(0).attrs.level).toBe(3)
    expect(state.doc.child(0).textContent).toBe('Pasted Heading')
    expect(state.doc.child(1).type.name).toBe('bullet_list')
    expect(state.doc.child(1).childCount).toBe(2)

    // Inline Markdown pasted inside existing paragraph inserts inline marks cleanly
    let inlineState = EditorState.create({
      doc: markoraSchema.nodes.doc.create(null, [
        markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('Prefix ')])
      ])
    })
    inlineState = inlineState.apply(inlineState.tr.setSelection(TextSelection.create(inlineState.doc, 8)))
    const inlineView = {
      get state() {
        return inlineState
      },
      dispatch(tr: any) {
        inlineState = inlineState.apply(tr)
      }
    } as any
    expect(pasteMarkdownPlainText(inlineView, '**strong** word', {})).toBe(true)
    expect(inlineState.doc.childCount).toBe(1)
    expect(inlineState.doc.child(0).textContent).toBe('Prefix strong word')
  })

  it('H3: treats Tab at offset 0 of a list item that cannot sink further as a clean no-op, while allowing mid-line Tab', () => {
    let state = EditorState.create({ doc: parseMarkdownToDoc('- first item\n- second item') })
    // Offset 0 of 1st list item (pos 3) -> returns true (no-op, prevents leading spaces!)
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)))
    expect(handleListFirstItemTabNoop(state)).toBe(true)

    // Mid-line inside 1st list item (pos 5) -> returns false (allows inserting spaces!)
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 5)))
    expect(handleListFirstItemTabNoop(state)).toBe(false)
  })

  it('H4: defaults lineWiseCopyCut to false (No-op) and supports opt-in whole-block copy/cut', () => {
    expect(DEFAULT_SETTINGS.lineWiseCopyCut).toBe(false)

    let state = EditorState.create({ doc: parseMarkdownToDoc('# Title\n\nSecond paragraph') })
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3))) // cursor inside `# Title`

    const plainBlock = buildCurrentBlockClipboardPayload(state, { copyMarkdownByDefault: false })
    expect(plainBlock?.text).toBe('Title')
    const mdBlock = buildCurrentBlockClipboardPayload(state, { copyMarkdownByDefault: true })
    expect(mdBlock?.text).toBe('# Title')

    expect(
      deleteCurrentBlockForCut(state, (tr) => {
        state = state.apply(tr)
      })
    ).toBe(true)
    expect(state.doc.childCount).toBe(1)
    expect(state.doc.child(0).textContent).toBe('Second paragraph')
  })

  it('H5: auto-pairs brackets/quotes & inline Markdown, supports overtype/conversion/pair-Backspace, and skips contractions & x = 1', () => {
    const plugin = createAutoPairPlugin(() => DEFAULT_SETTINGS)
    const pairBs = createAutoPairBackspaceCommand(() => DEFAULT_SETTINGS)

    let state = EditorState.create({
      doc: markoraSchema.nodes.doc.create(null, [markoraSchema.nodes.paragraph.create()]),
      plugins: [plugin]
    })
    const fakeView = {
      get state() {
        return state
      },
      dispatch(tr: any) {
        state = state.apply(tr)
      }
    } as any

    const typeChar = (ch: string): void => {
      const { from, to } = state.selection
      const handled = plugin.props.handleTextInput?.call(plugin, fakeView, from, to, ch, () =>
        state.tr.insertText(ch, from, to)
      )
      if (!handled) {
        state = state.apply(state.tr.insertText(ch, from, to))
      }
    }
    const typeStr = (str: string): void => {
      for (const ch of str) typeChar(ch)
    }

    // 1. Brackets auto-pair + skip closing `)`
    typeStr('(hi)')
    expect(state.doc.firstChild?.textContent).toBe('(hi)')

    // 2. Pair Backspace removes empty `(|)` in one stroke
    typeChar('(')
    expect(state.doc.firstChild?.textContent).toBe('(hi)()')
    expect(
      pairBs(state, (tr) => {
        state = state.apply(tr)
      })
    ).toBe(true)
    expect(state.doc.firstChild?.textContent).toBe('(hi)')

    // 3. Contraction `don't` does NOT auto-pair apostrophe; `x = 1` does NOT auto-pair single `=`
    typeStr(" don't x = 1 ")
    expect(state.doc.firstChild?.textContent).toBe("(hi) don't x = 1 ")

    // 4. Inline Markdown auto-pair + live conversion (`code`, **bold**, *ital*, ~~del~~, ==hi==, [link](url))
    typeStr('`abc` **bold** *ital* ~~del~~ ==hi== [doc](https://example.com)')
    const p = state.doc.firstChild!
    expect(p.textContent).toBe("(hi) don't x = 1 abc bold ital del hi doc")
    const marksFound: string[] = []
    p.forEach((child) => {
      for (const m of child.marks) marksFound.push(`${m.type.name}:${child.text}`)
    })
    expect(marksFound).toContain('code:abc')
    expect(marksFound).toContain('strong:bold')
    expect(marksFound).toContain('em:ital')
    expect(marksFound).toContain('strike:del')
    expect(marksFound).toContain('highlight:hi')
    expect(marksFound).toContain('link:doc')
  })

  it('H6: Backspace at offset 0 of a task_item removes the checkbox first (becoming a plain bullet item), then lifts on Backspace #2', () => {
    let state = EditorState.create({ doc: parseMarkdownToDoc('- [ ] buy milk\n- [x] write tests') })
    // Cursor at offset 0 of 1st task item (`buy milk`, pos 3)
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)))

    // Backspace #1 -> removes checkbox, becomes plain bullet list item (`• buy milk`), second task remains task_list
    expect(
      handleListBackspaceCommand(state, (tr) => {
        state = state.apply(tr)
      })
    ).toBe(true)
    expect(state.doc.child(0).type.name).toBe('bullet_list')
    expect(state.doc.child(0).firstChild?.type.name).toBe('list_item')
    expect(state.doc.child(0).firstChild?.textContent).toBe('buy milk')
    expect(state.doc.child(1).type.name).toBe('task_list')

    // Backspace #2 -> lifts top-level plain bullet item to normal paragraph
    expect(
      handleListBackspaceCommand(state, (tr) => {
        state = state.apply(tr)
      })
    ).toBe(true)
    expect(state.doc.child(0).type.name).toBe('paragraph')
    expect(state.doc.child(0).textContent).toBe('buy milk')
  })
})

describe('Round 16: List Tab Continuation, No-CodeIndented Round-Trip, Visual List Copy & Typora Editable Inline Delimiters', () => {
  it('indents a plain paragraph between list items into an aligned continuation paragraph on Tab (merging lists) and outdents on Shift+Tab', () => {
    const doc = markoraSchema.nodes.doc.create(null, [
      markoraSchema.nodes.bullet_list.create(null, [
        markoraSchema.nodes.list_item.create(null, [
          markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('长亭主动威胁欺骗防御')])
        ])
      ]),
      markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('青藤万相主机安全')]),
      markoraSchema.nodes.bullet_list.create(null, [
        markoraSchema.nodes.list_item.create(null, [
          markoraSchema.nodes.paragraph.create(null, [markoraSchema.text('奇安信终端安全管理系统')])
        ])
      ])
    ])

    let state = EditorState.create({ doc })
    const midParaStart = doc.child(0).nodeSize + 1
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, midParaStart)))

    // Tab -> moves `青藤万相主机安全` into item 1 AND merges item 2 back into one unified bullet_list!
    expect(
      handleParagraphIndentIntoListCommand(state, (tr) => {
        state = state.apply(tr)
      })
    ).toBe(true)
    expect(state.doc.childCount).toBe(1)
    expect(state.doc.child(0).type.name).toBe('bullet_list')
    expect(state.doc.child(0).childCount).toBe(2)
    expect(state.doc.child(0).child(0).childCount).toBe(2)
    expect(state.doc.child(0).child(0).child(1).textContent).toBe('青藤万相主机安全')
    expect(serializeDocToMarkdown(state.doc)).toBe(
      '- 长亭主动威胁欺骗防御\n\n  青藤万相主机安全\n- 奇安信终端安全管理系统'
    )

    // Shift+Tab -> lifts continuation paragraph cleanly back out to a flush-left paragraph between two lists!
    expect(
      handleContinuationParagraphOutdentCommand(state, (tr) => {
        state = state.apply(tr)
      })
    ).toBe(true)
    expect(state.doc.childCount).toBe(3)
    expect(state.doc.child(1).type.name).toBe('paragraph')
    expect(state.doc.child(1).textContent).toBe('青藤万相主机安全')
  })

  it('never parses 4+ leading spaces as indented code blocks on Markdown round-trip while preserving standalone indent and fenced code blocks', () => {
    const md = [
      '- 长亭主动威胁欺骗防御',
      '',
      '                青藤万相主机安全',
      '',
      '- 奇安信终端安全管理系统',
      '',
      '# 标题',
      '',
      '        独立缩进段落',
      '',
      '```js',
      'const x = 1',
      '```'
    ].join('\n')

    const doc = parseMarkdownToDoc(md)
    const codeBlocks: string[] = []
    doc.descendants((n) => {
      if (n.type.name === 'code_block') codeBlocks.push(n.textContent)
    })
    expect(codeBlocks).toEqual(['const x = 1'])

    // Standalone indented paragraph preserves its 8 leading spaces cleanly across round-trip!
    let foundIndented = false
    doc.descendants((n) => {
      if (n.type.name === 'paragraph' && n.textContent === '        独立缩进段落') {
        foundIndented = true
      }
    })
    expect(foundIndented).toBe(true)
    const rt = parseMarkdownToDoc(serializeDocToMarkdown(doc))
    let rtCodeCount = 0
    rt.descendants((n) => {
      if (n.type.name === 'code_block') rtCodeCount += 1
    })
    expect(rtCodeCount).toBe(1)
  })

  it('preserves rendered-style list markers (•, ◦, 1., ☐, ☑) and continuation alignment in plain-text copy', () => {
    const md = '- 长亭主动威胁欺骗防御\n\n  青藤万相主机安全\n\n- 奇安信终端安全管理系统\n\n1. 第一步\n2. 第二步\n\n- [ ] 待办\n- [x] 已完成'
    const doc = parseMarkdownToDoc(md)
    const state = EditorState.create({ doc, selection: new AllSelection(doc) })

    const plainPayload = buildClipboardPayload(state, { copyMarkdownByDefault: false })
    expect(plainPayload.text).toContain('• 长亭主动威胁欺骗防御\n\n  青藤万相主机安全\n\n• 奇安信终端安全管理系统')
    expect(plainPayload.text).toContain('1. 第一步\n2. 第二步')
    expect(plainPayload.text).toContain('☐ 待办\n☑ 已完成')

    const mdPayload = buildClipboardPayload(state, { copyMarkdownByDefault: true })
    expect(mdPayload.text).toContain('- 长亭主动威胁欺骗防御\n\n  青藤万相主机安全')
    expect(mdPayload.text).toContain('- [ ] 待办\n- [x] 已完成')
  })

  it('supports Typora proximity reveal, character-by-character delimiter stepping, and Backspace/Delete editing of **, *, `, ==, ~~, and [link](url)', () => {
    const plugin = createCursorRevealPlugin(() => ({ expandSimpleBlock: false }))
    const doc = parseMarkdownToDoc('前 **xyz** 后')
    let state = EditorState.create({ doc, plugins: [plugin] })

    // Pos 6 is right edge of `**xyz**` (after 'z'): immediately reveals at offset 2 (`**xyz**|`)!
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 6)))
    const bRight = getInlineBoundaryAtPos(state.doc, 6)
    expect(bRight?.totalLen).toBe(2)
    expect(getEffectiveInlineBoundaryOffset(state, bRight)).toBe(2)

    // Decorations immediately include `.md-expand` and `.md-meta` without needing an ArrowLeft press!
    const decos = plugin.props.decorations?.call(plugin, state)
    expect(decos instanceof DecorationSet && decos.find().length).toBeGreaterThanOrEqual(3)

    // Backspace at `**xyz**|` deletes 2nd `*` -> unwraps bold to raw editable `前 **xyz*| 后`!
    let afterBs = state
    expect(
      handleInlineDelimiterBackspaceCommand(afterBs, (tr) => {
        afterBs = afterBs.apply(tr)
      })
    ).toBe(true)
    expect(afterBs.doc.firstChild?.textContent).toBe('前 **xyz* 后')
    expect(afterBs.selection.from).toBe(9) // right after `前 **xyz*`

    // Stepping ArrowLeft once from `**xyz**|` -> `**xyz*|*` (offset 1); Delete there deletes 2nd `*` -> `前 **xyz*| 后`!
    let midState = state
    handleInlineBoundaryArrowLeft(midState, (tr) => {
      midState = midState.apply(tr)
    })
    expect(getEffectiveInlineBoundaryOffset(midState, getInlineBoundaryAtPos(midState.doc, 6))).toBe(1)
    expect(
      handleInlineDelimiterDeleteCommand(midState, (tr) => {
        midState = midState.apply(tr)
      })
    ).toBe(true)
    expect(midState.doc.firstChild?.textContent).toBe('前 **xyz* 后')

    // Stepping ArrowLeft twice from `**xyz**|` -> `**xyz|**` (offset 0, inside bold!)
    let insideRight = state
    handleInlineBoundaryArrowLeft(insideRight, (tr) => {
      insideRight = insideRight.apply(tr)
    })
    handleInlineBoundaryArrowLeft(insideRight, (tr) => {
      insideRight = insideRight.apply(tr)
    })
    expect(getEffectiveInlineBoundaryOffset(insideRight, getInlineBoundaryAtPos(insideRight.doc, 6))).toBe(0)
    expect(insideRight.storedMarks?.map((m) => m.type.name)).toEqual(['strong'])

    // Delete at `**xyz|**` deletes 1st `*` of closing `**` -> `前 **xyz|* 后`!
    expect(
      handleInlineDelimiterDeleteCommand(insideRight, (tr) => {
        insideRight = insideRight.apply(tr)
      })
    ).toBe(true)
    expect(insideRight.doc.firstChild?.textContent).toBe('前 **xyz* 后')
    expect(insideRight.selection.from).toBe(8) // right between `z` and `*`!

    // Also verify inline code `` `abc` ``, highlight `==hi==`, and link `[Notelia](https://x.com)` unwrap on Backspace!
    for (const [md, expectedAfterBs] of [
      ['`abc`', '`abc'],
      ['==hi==', '==hi='],
      ['~~del~~', '~~del~'],
      ['*ital*', '*ital'],
      ['[Notelia](https://x.com)', '[Notelia](https://x.com']
    ] as const) {
      let s = EditorState.create({ doc: parseMarkdownToDoc(md), plugins: [plugin] })
      const endPos = s.doc.firstChild!.content.size + 1
      s = s.apply(s.tr.setSelection(TextSelection.create(s.doc, endPos)))
      expect(
        handleInlineDelimiterBackspaceCommand(s, (tr) => {
          s = s.apply(tr)
        })
      ).toBe(true)
      expect(s.doc.firstChild?.textContent).toBe(expectedAfterBs)
    }
  })
})

describe('Round 17 Typora Parity (T1-T16, Custom Shortcuts, Cascading Menus)', () => {
  it('T1 + T2: smartToggleInlineMark formats whole word on empty caret (Latin & CJK) and clearAllInlineFormat clears whole block', () => {
    const doc = parseMarkdownToDoc('hello world 你好世界')
    let state = EditorState.create({ doc })
    // Place caret inside `hello` (`he|llo`, pos = 3)
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)))
    const toggleBold = smartToggleInlineMark(markoraSchema.marks.strong, () => 'zh-CN')
    expect(toggleBold(state, (tr) => (state = state.apply(tr)))).toBe(true)
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('**hello** world 你好世界')
    // Second Ctrl+B inside bold word removes bold cleanly!
    expect(toggleBold(state, (tr) => (state = state.apply(tr)))).toBe(true)
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('hello world 你好世界')

    // CJK word segmentation via Intl.Segmenter
    const cjkWord = findWordRangeAtPos(state.doc, 14, 'zh-CN')
    expect(cjkWord).not.toBeNull()
    expect(state.doc.textBetween(cjkWord!.from, cjkWord!.to).length).toBeGreaterThanOrEqual(1)

    // T2: clearAllInlineFormat on empty caret clears ALL inline marks across the current block!
    let rich = EditorState.create({ doc: parseMarkdownToDoc('**bold** and *italic* and `code`') })
    rich = rich.apply(rich.tr.setSelection(TextSelection.create(rich.doc, 2)))
    expect(clearAllInlineFormat()(rich, (tr) => (rich = rich.apply(tr)))).toBe(true)
    expect(serializeDocToMarkdown(rich.doc).trim()).toBe('bold and italic and code')
  })

  it('T3: deleting left delimiter of **xyz* immediately re-parses balanced *xyz* into italic (never prematurely matching **xyz*)', () => {
    const reveal = createCursorRevealPlugin(() => ({ expandSimpleBlock: false }))
    const autoReparse = createInlineAutoReparsePlugin(() => DEFAULT_SETTINGS)
    let state = EditorState.create({
      doc: parseMarkdownToDoc('**xyz**'),
      plugins: [reveal, autoReparse]
    })
    // Caret at right edge `**xyz**|` (pos = 4) -> Backspace unwraps to raw `**xyz*`
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 4)))
    expect(handleInlineDelimiterBackspaceCommand(state, (tr) => (state = state.apply(tr)))).toBe(true)
    expect(state.doc.firstChild?.textContent).toBe('**xyz*')
    // Must NOT prematurely render italic while unbalanced `**xyz*`!
    expect(state.doc.rangeHasMark(1, state.doc.firstChild!.content.size + 1, markoraSchema.marks.em)).toBe(false)

    // Delete 1st `*` at left (pos 1..2) -> `*xyz*` -> auto-reparses into live `<em>xyz</em>`!
    const delLeftTr = state.tr.delete(1, 2)
    delLeftTr.setSelection(TextSelection.create(delLeftTr.doc, 1))
    state = state.apply(delLeftTr)
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('*xyz*')
    expect(state.doc.firstChild?.firstChild?.marks.map((m) => m.type.name)).toEqual(['em'])
  })

  it('T4: pure Typora Ctrl+K inline link (auto-fills URL clipboard, commits on Enter or leaving span, toggles OFF inside link)', () => {
    const autoReparse = createInlineAutoReparsePlugin(() => DEFAULT_SETTINGS)
    // 1. Selected text + URL clipboard -> immediate clickable link
    let s1 = EditorState.create({ doc: parseMarkdownToDoc('Click Notelia now'), plugins: [autoReparse] })
    s1 = s1.apply(s1.tr.setSelection(TextSelection.create(s1.doc, 7, 14)))
    expect(insertSmartLinkInline('https://notelia.app')(s1, (tr) => (s1 = s1.apply(tr)))).toBe(true)
    expect(serializeDocToMarkdown(s1.doc).trim()).toBe('Click [Notelia](https://notelia.app) now')

    // Toggle OFF when caret is inside link
    s1 = s1.apply(s1.tr.setSelection(TextSelection.create(s1.doc, 10)))
    expect(insertSmartLinkInline('')(s1, (tr) => (s1 = s1.apply(tr)))).toBe(true)
    expect(serializeDocToMarkdown(s1.doc).trim()).toBe('Click Notelia now')

    // 2. Empty caret + URL clipboard -> inserts `[|](https://notelia.app)`, typing `Docs` + Enter commits live link!
    let s2 = EditorState.create({ doc: parseMarkdownToDoc(''), plugins: [autoReparse] })
    expect(insertSmartLinkInline('https://notelia.app')(s2, (tr) => (s2 = s2.apply(tr)))).toBe(true)
    expect(s2.doc.firstChild?.textContent).toBe('[](https://notelia.app)')
    expect(s2.selection.from).toBe(2) // inside `[]`
    s2 = s2.apply(s2.tr.insertText('Docs'))
    expect(s2.doc.firstChild?.textContent).toBe('[Docs](https://notelia.app)')
    expect(handleRawLinkCommitOnEnterCommand(s2, (tr) => (s2 = s2.apply(tr)))).toBe(true)
    expect(serializeDocToMarkdown(s2.doc).trim()).toBe('[Docs](https://notelia.app)')
    expect(s2.doc.firstChild?.firstChild?.marks.map((m) => m.type.name)).toEqual(['link'])
  })

  it('T5: ArrowRight and ArrowLeft onto inline_math select it for inline TeX editing', () => {
    const doc = parseMarkdownToDoc('a $x^2$ b')
    let state = createTestState(doc)
    // Pos 3 sits right before inline_math (`a |$x^2$ b`)
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)))
    expect(handleInlineBoundaryArrowRight(state, (tr) => (state = state.apply(tr)))).toBe(true)
    expect(state.selection instanceof NodeSelection).toBe(true)
    expect((state.selection as NodeSelection).node.type.name).toBe('inline_math')

    // Pos 4 sits right after inline_math (`a $x^2$| b`)
    let s2 = createTestState(doc)
    s2 = s2.apply(s2.tr.setSelection(TextSelection.create(s2.doc, 4)))
    expect(handleInlineBoundaryArrowLeft(s2, (tr) => (s2 = s2.apply(tr)))).toBe(true)
    expect(s2.selection instanceof NodeSelection).toBe(true)
    expect((s2.selection as NodeSelection).node.type.name).toBe('inline_math')
  })

  it('T6: live enableAutoLink, remapUnicodePunctuation (》 / · / ＃), and smartQuote triggers', () => {
    const runTextInput = (state: EditorState, text: string): EditorState => {
      let cur = state
      const fakeView = {
        get state() {
          return cur
        },
        dispatch(tr: ReturnType<EditorState['tr']['insertText']>) {
          cur = cur.apply(tr)
        }
      }
      for (const p of cur.plugins) {
        const handler = p.props.handleTextInput
        if (handler && handler.call(p, fakeView as never, cur.selection.from, cur.selection.to, text, () => cur.tr)) {
          return cur
        }
      }
      return cur.apply(cur.tr.insertText(text))
    }

    const typeAll = (init: EditorState, str: string): EditorState => {
      let cur = init
      for (const ch of str) cur = runTextInput(cur, ch)
      return cur
    }

    // AutoLink
    let sLink = EditorState.create({
      doc: parseMarkdownToDoc(''),
      plugins: [buildMarkoraInputRules(() => ({ ...DEFAULT_SETTINGS, enableAutoLink: true }))]
    })
    sLink = typeAll(sLink, 'Visit https://example.com ')
    expect(serializeDocToMarkdown(sLink.doc)).toContain('[https://example.com](https://example.com) ')

    // Unicode punctuation remap: `》 ` -> blockquote, `· ` -> bullet list, `＃＃ ` -> H2
    const uniPlugins = [buildMarkoraInputRules(() => ({ ...DEFAULT_SETTINGS, remapUnicodePunctuation: true }))]
    const sQuote = typeAll(EditorState.create({ doc: parseMarkdownToDoc(''), plugins: uniPlugins }), '》 引用内容')
    expect(sQuote.doc.firstChild?.type.name).toBe('blockquote')

    const sBullet = typeAll(EditorState.create({ doc: parseMarkdownToDoc(''), plugins: uniPlugins }), '· 列表项')
    expect(sBullet.doc.firstChild?.type.name).toBe('bullet_list')

    const sHead = typeAll(EditorState.create({ doc: parseMarkdownToDoc(''), plugins: uniPlugins }), '＃＃ 二级标题')
    expect(sHead.doc.firstChild?.type.name).toBe('heading')
    expect(sHead.doc.firstChild?.attrs.level).toBe(2)

    // SmartQuote when enabled (`"hi"` -> `“hi”`)
    let sSmart = EditorState.create({
      doc: parseMarkdownToDoc(''),
      plugins: [createAutoPairPlugin(() => ({ ...DEFAULT_SETTINGS, smartQuote: true, autoPairBrackets: true }))]
    })
    sSmart = typeAll(sSmart, '"hi"')
    expect(sSmart.doc.firstChild?.textContent).toBe('“hi”')
  })

  it('T7 + T8: Table Enter moves below, Alt+Enter inserts <br/> cleanly, and last-cell Tab appends a new row', () => {
    let state = EditorState.create({ doc: parseMarkdownToDoc('') })
    expect(insertTable(2, 2)(state, (tr) => (state = state.apply(tr)))).toBe(true)
    // Put caret in header col 1 (`Column 1`)
    const table = state.doc.firstChild!
    expect(table.type.name).toBe('table')
    expect(table.childCount).toBe(2)

    // Jump to row 0 col 0 text end
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 4)))
    // T7: Enter moves directly into row 1 col 0!
    expect(handleTableEnterMoveBelowCommand(state, (tr) => (state = state.apply(tr)))).toBe(true)
    state = state.apply(state.tr.insertText('line1'))
    // T7: Excel Alt+Enter (`handleTableCellLineBreakCommand`) inserts `<br/>` inside cell!
    expect(handleTableCellLineBreakCommand(state, (tr) => (state = state.apply(tr)))).toBe(true)
    state = state.apply(state.tr.insertText('line2'))
    expect(serializeDocToMarkdown(state.doc)).toContain('line1<br/>line2')

    // T8: Tab from row 1 col 0 -> row 1 col 1 -> Tab again on VERY LAST cell appends row 2 automatically!
    expect(handleTableTabNextOrAddRowCommand(state, (tr) => (state = state.apply(tr)))).toBe(true)
    expect(state.doc.firstChild?.childCount).toBe(2)
    expect(handleTableTabNextOrAddRowCommand(state, (tr) => (state = state.apply(tr)))).toBe(true)
    expect(state.doc.firstChild?.childCount).toBe(3)
  })

  it('T9 + T10 + T11 + T12 + T15 + T16: toggles, standalone unindent, doc-start blockquote unwrap, move blocks, lang suggest, line/word/delete', () => {
    // T9: Heading toggle & list in-place conversion + second-press unwrap
    let s9 = EditorState.create({ doc: parseMarkdownToDoc('Hello') })
    s9 = s9.apply(s9.tr.setSelection(TextSelection.create(s9.doc, 2)))
    expect(setHeading(2)(s9, (tr) => (s9 = s9.apply(tr)))).toBe(true)
    expect(s9.doc.firstChild?.type.name).toBe('heading')
    expect(setHeading(2)(s9, (tr) => (s9 = s9.apply(tr)))).toBe(true)
    expect(s9.doc.firstChild?.type.name).toBe('paragraph')

    expect(toggleBulletList()(s9, (tr) => (s9 = s9.apply(tr)))).toBe(true)
    expect(s9.doc.firstChild?.type.name).toBe('bullet_list')
    expect(toggleOrderedList()(s9, (tr) => (s9 = s9.apply(tr)))).toBe(true)
    expect(s9.doc.firstChild?.type.name).toBe('ordered_list')
    expect(insertTaskList()(s9, (tr) => (s9 = s9.apply(tr)))).toBe(true)
    expect(s9.doc.firstChild?.type.name).toBe('task_list')
    expect(s9.doc.textContent).toBe('Hello')
    expect(insertTaskList()(s9, (tr) => (s9 = s9.apply(tr)))).toBe(true)
    expect(s9.doc.firstChild?.type.name).toBe('paragraph')

    // T10: Shift+Tab strips leading spaces / tab on standalone paragraph
    let s10 = EditorState.create({ doc: parseMarkdownToDoc('    indented') })
    s10 = s10.apply(s10.tr.setSelection(TextSelection.create(s10.doc, 5)))
    expect(handleStandaloneParagraphOutdentCommand(() => 2)(s10, (tr) => (s10 = s10.apply(tr)))).toBe(true)
    expect(s10.doc.firstChild?.textContent).toBe('  indented')

    // T11: Backspace at offset 0 of doc-start blockquote unwraps to paragraph
    let s11 = EditorState.create({ doc: parseMarkdownToDoc('> First quote') })
    s11 = s11.apply(s11.tr.setSelection(TextSelection.create(s11.doc, 2)))
    expect(handleBlockquoteStartBackspaceCommand(s11, (tr) => (s11 = s11.apply(tr)))).toBe(true)
    expect(s11.doc.firstChild?.type.name).toBe('paragraph')
    expect(s11.doc.firstChild?.textContent).toBe('First quote')

    // T12: Alt+Up / Alt+Down moves paragraphs & list items cleanly
    let s12 = EditorState.create({ doc: parseMarkdownToDoc('Alpha\n\nBeta\n\nGamma') })
    // Cursor in `Beta`
    const betaPos = s12.doc.child(0).nodeSize + 2
    s12 = s12.apply(s12.tr.setSelection(TextSelection.create(s12.doc, betaPos)))
    expect(moveCurrentBlockCommand(-1)(s12, (tr) => (s12 = s12.apply(tr)))).toBe(true)
    expect(s12.doc.child(0).textContent).toBe('Beta')
    expect(s12.doc.child(1).textContent).toBe('Alpha')
    expect(moveCurrentBlockCommand(1)(s12, (tr) => (s12 = s12.apply(tr)))).toBe(true)
    expect(s12.doc.child(0).textContent).toBe('Alpha')
    expect(s12.doc.child(1).textContent).toBe('Beta')

    // T15: Code block language autocomplete ranking
    expect(suggestCodeMirrorLanguages('py')[0]?.id).toBe('python')
    expect(suggestCodeMirrorLanguages('ts')[0]?.id).toBe('typescript')
    expect(suggestCodeMirrorLanguages('merm')[0]?.id).toBe('mermaid')

    // T16: Select line, select word, delete block
    let s16 = EditorState.create({ doc: parseMarkdownToDoc('First line here\n\nSecond line') })
    s16 = s16.apply(s16.tr.setSelection(TextSelection.create(s16.doc, 8)))
    expect(selectCurrentWordCommand(() => 'zh-CN')(s16, (tr) => (s16 = s16.apply(tr)))).toBe(true)
    expect(s16.doc.textBetween(s16.selection.from, s16.selection.to)).toBe('line')
    expect(selectCurrentLineCommand(s16, (tr) => (s16 = s16.apply(tr)))).toBe(true)
    expect(s16.doc.textBetween(s16.selection.from, s16.selection.to)).toBe('First line here')
    expect(deleteCurrentBlockCommand(s16, (tr) => (s16 = s16.apply(tr)))).toBe(true)
    expect(s16.doc.childCount).toBe(1)
    expect(s16.doc.firstChild?.textContent).toBe('Second line')
  })

  it('Custom Shortcuts & Hover-Cascading Quick Menus reflect default Alt+Enter and live custom rebinds', () => {
    expect(DEFAULT_KEY_BINDINGS['Table Line Break']).toBe('Alt+Enter')
    const customBindings = mergeKeyBindings({ Strong: 'Ctrl+Shift+B', 'Table Line Break': 'Ctrl+Shift+Enter' })

    const fakeEvt = {
      key: 'Enter',
      code: 'Enter',
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      metaKey: false
    } as KeyboardEvent
    expect(formatKeyboardEventToShortcut(fakeEvt)).toBe('Ctrl+Shift+Enter')
    expect(matchesKeyboardEvent(fakeEvt, customBindings['Table Line Break'])).toBe(true)

    const viewState = {
      showSidebar: true,
      sourceMode: false,
      isFocusMode: false,
      isTypeWriterMode: false,
      readonlyMode: false,
      showStatusBar: true,
      showToolbar: false,
      alwaysOnTop: false
    }
    const paraMenu = buildQuickMenuTemplate('paragraph', 'zh-CN', customBindings, viewState)
    // Hover-cascading submenus rather than flat dump
    expect(paraMenu.every((item) => Array.isArray(item.submenu))).toBe(true)
    const tableGroup = paraMenu.find((item) => item.id === 'group:para:table')
    const lineBreakItem = tableGroup?.submenu?.find((item) => item.id === 'table:line-break')
    expect(lineBreakItem?.accelerator).toBe('CommandOrControl+Shift+Enter')

    const fmtMenu = buildQuickMenuTemplate('format', 'zh-CN', customBindings, viewState)
    const stylesGroup = fmtMenu.find((item) => item.id === 'group:fmt:styles')
    const strongItem = stylesGroup?.submenu?.find((item) => item.id === 'fmt:strong')
    expect(strongItem?.accelerator).toBe('CommandOrControl+Shift+B')
  })
})

describe('Round 18 Typora Table Auto-Complete, Resize, Alignment Toggle & Drag Reorder', () => {
  it('parsePipeTableHeaderLine strictly matches Typora single-line |...| syntax and masks escapes/code/math', () => {
    expect(parsePipeTableHeaderLine('| A | B |')).toEqual(['A', 'B'])
    expect(parsePipeTableHeaderLine('| 名称 | 状态 | 备注 |')).toEqual(['名称', '状态', '备注'])
    expect(parsePipeTableHeaderLine('| | |')).toEqual(['', ''])
    expect(parsePipeTableHeaderLine('| a\\|b | `x|y` | $u|v$ |', true)).toEqual(['a|b', '`x|y`', '$u|v$'])
    // Reject non-Typora forms: missing outer pipes, single column, escaped trailing pipe, pure GFM separator
    expect(parsePipeTableHeaderLine('A | B')).toBeNull()
    expect(parsePipeTableHeaderLine('| A | B')).toBeNull()
    expect(parsePipeTableHeaderLine('| OnlyOne |')).toBeNull()
    expect(parsePipeTableHeaderLine('| A | B \\|')).toBeNull()
    expect(parsePipeTableHeaderLine('| --- | :---: | ---: |')).toBeNull()
    expect(parsePipeTableHeaderLine('普通文本')).toBeNull()
  })

  it('creates table on Enter for | **名称** | 状态 | (focusing row 1 col 0) and | | | (focusing row 0 col 0)', () => {
    const enterCmd = createMarkdownBlockEnterCommand(() => DEFAULT_SETTINGS)

    // 1. Live InputRule-parsed inline marks inside `| **名称** | `代码` |` preserved!
    let s1 = EditorState.create({ doc: parseMarkdownToDoc('| **名称** | `代码` |') })
    const end1 = s1.doc.firstChild!.content.size + 1
    s1 = s1.apply(s1.tr.setSelection(TextSelection.create(s1.doc, end1)))
    expect(enterCmd(s1, (tr) => (s1 = s1.apply(tr)))).toBe(true)
    expect(s1.doc.firstChild?.type.name).toBe('table')
    const info1 = getActiveTableInfo(s1)
    expect(info1?.rows).toBe(2)
    expect(info1?.cols).toBe(2)
    // Smart caret lands in row 1 col 0 when headers are non-empty
    expect(info1?.rowIdx).toBe(1)
    expect(info1?.colIdx).toBe(0)
    // Inline Markdown marks inside header cells are preserved!
    expect(serializeDocToMarkdown(s1.doc)).toContain('**名称**')
    expect(serializeDocToMarkdown(s1.doc)).toContain('`代码`')

    // 2. Also handles raw unparsed `| **粗体** | `a|b` |` text inserted directly without InputRules!
    let sRaw = EditorState.create({ doc: parseMarkdownToDoc('') })
    sRaw = sRaw.apply(sRaw.tr.insertText('| **粗体** | `a|b` |'))
    expect(enterCmd(sRaw, (tr) => (sRaw = sRaw.apply(tr)))).toBe(true)
    expect(sRaw.doc.firstChild?.type.name).toBe('table')
    expect(getActiveTableInfo(sRaw)?.cols).toBe(2)
    expect(sRaw.doc.firstChild?.child(0).child(1).textContent).toBe('a|b')
    expect(serializeDocToMarkdown(sRaw.doc)).toContain('**粗体**')
    expect(serializeDocToMarkdown(sRaw.doc)).toContain('`a\\|b`')

    // All-empty headers `| | |` -> caret lands in row 0 col 0
    let s2 = EditorState.create({ doc: parseMarkdownToDoc('| | |') })
    const end2 = s2.doc.firstChild!.content.size + 1
    s2 = s2.apply(s2.tr.setSelection(TextSelection.create(s2.doc, end2)))
    expect(enterCmd(s2, (tr) => (s2 = s2.apply(tr)))).toBe(true)
    const info2 = getActiveTableInfo(s2)
    expect(info2?.rowIdx).toBe(0)
    expect(info2?.colIdx).toBe(0)

    // Plain `foo | bar` does NOT trigger table creation
    let s3 = EditorState.create({ doc: parseMarkdownToDoc('foo | bar') })
    const end3 = s3.doc.firstChild!.content.size + 1
    s3 = s3.apply(s3.tr.setSelection(TextSelection.create(s3.doc, end3)))
    expect(enterCmd(s3, (tr) => (s3 = s3.apply(tr)))).toBe(false)
    expect(s3.doc.firstChild?.type.name).toBe('paragraph')
  })

  it('supports resizeTable, setTableColumnAlignToggle, reorderTableRow (incl. header swap), and reorderTableCol', () => {
    let state = EditorState.create({ doc: parseMarkdownToDoc('') })
    expect(insertTable(2, 2)(state, (tr) => (state = state.apply(tr)))).toBe(true)
    let info = getActiveTableInfo(state)!
    expect(info.rows).toBe(2)
    expect(info.cols).toBe(2)
    expect(info.rowIdx).toBe(0)
    expect(info.colIdx).toBe(0)

    // Align toggle on -> center, then off -> null, then right
    expect(setTableColumnAlignToggle('center')(state, (tr) => (state = state.apply(tr)))).toBe(true)
    expect(getActiveTableInfo(state)?.align).toBe('center')
    expect(setTableColumnAlignToggle('center')(state, (tr) => (state = state.apply(tr)))).toBe(true)
    expect(getActiveTableInfo(state)?.align).toBeNull()
    expect(setTableColumnAlignToggle('right')(state, (tr) => (state = state.apply(tr)))).toBe(true)
    expect(getActiveTableInfo(state)?.align).toBe('right')

    // Put text into Row 1 Col 0 (`R1C1`) and expand table to 4x4
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, state.doc.firstChild!.child(0).nodeSize + 4)))
    state = state.apply(state.tr.insertText('R1C1'))
    expect(resizeTable(4, 4)(state, (tr) => (state = state.apply(tr)))).toBe(true)
    info = getActiveTableInfo(state)!
    expect(info.rows).toBe(4)
    expect(info.cols).toBe(4)
    // Col 0 alignment preserved across resize!
    expect(state.doc.firstChild?.child(0).child(0).attrs.align).toBe('right')
    expect(state.doc.firstChild?.child(1).child(0).textContent).toBe('R1C1')

    // Shrink back to 2x2 preserving top-left content
    expect(resizeTable(2, 2)(state, (tr) => (state = state.apply(tr)))).toBe(true)
    info = getActiveTableInfo(state)!
    expect(info.rows).toBe(2)
    expect(info.cols).toBe(2)
    expect(state.doc.firstChild?.child(0).child(0).textContent).toBe('Column 1')
    expect(state.doc.firstChild?.child(1).child(0).textContent).toBe('R1C1')

    // Reorder Row 1 -> Row 0 (header swap keeps row 0 as table_header and row 1 as table_cell!)
    expect(reorderTableRow(info.tablePos, 1, 0)(state, (tr) => (state = state.apply(tr)))).toBe(true)
    const afterRowSwap = state.doc.firstChild!
    expect(afterRowSwap.child(0).child(0).type.name).toBe('table_header')
    expect(afterRowSwap.child(0).child(0).textContent).toBe('R1C1')
    expect(afterRowSwap.child(1).child(0).type.name).toBe('table_cell')
    expect(afterRowSwap.child(1).child(0).textContent).toBe('Column 1')

    // Reorder Col 0 -> Col 1 (carries text + align!)
    info = getActiveTableInfo(state)!
    expect(reorderTableCol(info.tablePos, 0, 1)(state, (tr) => (state = state.apply(tr)))).toBe(true)
    const afterColSwap = state.doc.firstChild!
    expect(afterColSwap.child(0).child(0).textContent).toBe('')
    expect(afterColSwap.child(0).child(1).textContent).toBe('R1C1')
    expect(afterColSwap.child(0).child(1).attrs.align).toBe('right')
    expect(afterColSwap.child(1).child(0).textContent).toBe('Column 2')
    expect(afterColSwap.child(1).child(1).textContent).toBe('Column 1')
  })

  it('Round 19: classifies generous image edge hit strips, wraps spaced image paths, retains caret on moveTableCol, separates partial table copy, and parses Excel TSV paste', () => {
    // 1. classifyImageHorizontalClick: generous 18-28px edge hit zones with safe center target
    const wideRect = { left: 100, right: 500, width: 400 } // edge = 28px
    expect(classifyImageHorizontalClick(50, wideRect)).toBe('before')
    expect(classifyImageHorizontalClick(100, wideRect)).toBe('before')
    expect(classifyImageHorizontalClick(124, wideRect)).toBe('before')
    expect(classifyImageHorizontalClick(300, wideRect)).toBe('center')
    expect(classifyImageHorizontalClick(475, wideRect)).toBe('after')
    expect(classifyImageHorizontalClick(500, wideRect)).toBe('after')
    expect(classifyImageHorizontalClick(560, wideRect)).toBe('after')

    // Small image still keeps a clickable center
    const tinyRect = { left: 10, right: 50, width: 40 }
    expect(classifyImageHorizontalClick(30, tinyRect)).toBe('center')
    expect(classifyImageHorizontalClick(5, tinyRect)).toBe('before')
    expect(classifyImageHorizontalClick(55, tinyRect)).toBe('after')

    // 2. Spaced local image path wraps in <...> and round-trips losslessly
    const spacedMd = '![shot](<assets/Screenshot 2026-01-01.png>)'
    const parsedSpaced = parseMarkdownToDoc(spacedMd)
    const imgNode = parsedSpaced.firstChild?.firstChild
    expect(imgNode?.type.name).toBe('image')
    expect(imgNode?.attrs.src).toBe('assets/Screenshot 2026-01-01.png')
    const reserialized = serializeDocToMarkdown(parsedSpaced)
    expect(reserialized).toBe(spacedMd)

    // 3. moveTableCol retains caret inside the moved column
    const tblDoc = parseMarkdownToDoc('| A | B |\n| - | - |\n| 1 | 2 |\n')
    let st = createTestState(tblDoc)
    // Put caret inside Row 1 Col 0 (`1`)
    const row0Size = tblDoc.firstChild!.child(0).nodeSize
    st = st.apply(st.tr.setSelection(TextSelection.create(st.doc, 1 + row0Size + 3)))
    expect(st.selection.$from.parent.textContent).toBe('1')
    expect(tableCommands.moveTableCol(1)(st, (tr) => (st = st.apply(tr)))).toBe(true)
    expect(st.selection.$from.parent.textContent).toBe('1')
    expect(st.doc.firstChild!.child(1).child(1).textContent).toBe('1')

    // 4. Partial table sliceToPlainText joins cells with \t and rows with \n instead of gluing
    const rowNode = tblDoc.firstChild!.child(0)
    const sliceText = sliceToPlainText(tblDoc.slice(1, 1 + rowNode.nodeSize))
    expect(sliceText).toContain('\t')
    expect(sliceText).not.toBe('AB')

    // 5. Excel/WPS TSV parsing & paste (outside creates table, inside expands table)
    expect(parseTsvTableData('just single line\twith tab', false)).toBeNull()
    const tsv = parseTsvTableData('Name\tScore\nAlice\t95\nBob\t88\n', false)
    expect(tsv).toEqual([
      ['Name', 'Score'],
      ['Alice', '95'],
      ['Bob', '88']
    ])
    let outsideState = createTestState(markoraSchema.nodes.doc.create(null, [markoraSchema.nodes.paragraph.create()]))
    const fakeView = {
      get state() {
        return outsideState
      },
      dispatch(tr: Parameters<typeof outsideState.apply>[0]) {
        outsideState = outsideState.apply(tr)
      }
    } as unknown as Parameters<typeof pasteTsvIntoEditor>[0]
    expect(pasteTsvIntoEditor(fakeView, tsv!)).toBe(true)
    expect(outsideState.doc.firstChild?.type.name).toBe('table')
    expect(outsideState.doc.firstChild?.childCount).toBe(3)
    expect(outsideState.doc.firstChild?.child(1).child(0).textContent).toBe('Alice')
    expect(outsideState.doc.firstChild?.child(2).child(1).textContent).toBe('88')

    // Inside existing 2x2 table, pasting a 2x3 TSV grid expands table to 3x3!
    let insideState = createTestState(parseMarkdownToDoc('| H1 | H2 |\n| - | - |\n| C1 | C2 |\n'))
    insideState = insideState.apply(insideState.tr.setSelection(TextSelection.create(insideState.doc, 1 + insideState.doc.firstChild!.child(0).nodeSize + 3)))
    const fakeTableView = {
      get state() {
        return insideState
      },
      dispatch(tr: Parameters<typeof insideState.apply>[0]) {
        insideState = insideState.apply(tr)
      }
    } as unknown as Parameters<typeof pasteTsvIntoEditor>[0]
    const expandTsv = parseTsvTableData('X1\tX2\tX3\nY1\tY2\tY3', true)!
    expect(pasteTsvIntoEditor(fakeTableView, expandTsv)).toBe(true)
    expect(insideState.doc.firstChild?.childCount).toBe(3)
    expect(insideState.doc.firstChild?.child(0).childCount).toBe(3)
    expect(insideState.doc.firstChild?.child(2).child(2).textContent).toBe('Y3')
  })

  it('Round 19: CJK characters before ~ * quotes suppress false inline auto-pairing', () => {
    const s = { ...DEFAULT_SETTINGS, autoPairBrackets: true, autoPairMarkdown: true, enableSubscript: true }
    const makePluginState = (text: string) => {
      const p = markoraSchema.nodes.paragraph.create(null, [markoraSchema.text(text)])
      const doc = markoraSchema.nodes.doc.create(null, [p])
      return EditorState.create({
        doc,
        selection: TextSelection.create(doc, 1 + text.length),
        plugins: [createAutoPairPlugin(() => s)]
      })
    }
    const checkInput = (before: string, ch: string): boolean => {
      const st = makePluginState(before)
      const plugin = st.plugins[0]
      let dispatched = false
      const res = plugin.props.handleTextInput?.call(
        plugin,
        {
          state: st,
          composing: false,
          dispatch: () => {
            dispatched = true
          }
        } as unknown as Parameters<NonNullable<typeof plugin.props.handleTextInput>>[0],
        st.selection.from,
        st.selection.to,
        ch,
        () => st.tr
      )
      return Boolean(res || dispatched)
    }
    expect(checkInput('约', '~')).toBe(false)
    expect(checkInput('参数', '*')).toBe(false)
    expect(checkInput('中文', "'")).toBe(false)
    // ASCII space before `(` still auto-pairs cleanly
    expect(checkInput('hello ', '(')).toBe(true)
  })

  it('Round 20: computes clamped outline scroll targets and styles .tableWrapper wrapping/scrolling', () => {
    // 1. computeOutlineScrollTop
    expect(computeOutlineScrollTop(0, 100, 1500, 28)).toBe(1372)
    expect(computeOutlineScrollTop(800, 100, 400, 28)).toBe(1072)
    // Clamps cleanly to 0 when heading is already near top
    expect(computeOutlineScrollTop(0, 100, 110, 28)).toBe(0)
    expect(computeOutlineScrollTop(50, 100, 40, 28)).toBe(0)

    // 2. base.css rules cover ProseMirror's camelCase .tableWrapper and cell/code wrapping
    const baseCss = fs.readFileSync(path.resolve(process.cwd(), 'src/renderer/styles/base.css'), 'utf8')
    expect(baseCss).toContain('#write .tableWrapper')
    expect(baseCss).toMatch(/\.tableWrapper[\s\S]*?overflow-x:\s*auto/)
    expect(baseCss).toMatch(/#write th,\s*#write td[\s\S]*?overflow-wrap:\s*anywhere/)
    expect(baseCss).toMatch(/#write td code[\s\S]*?overflow-wrap:\s*anywhere/)
    expect(baseCss).toContain('#write .md-jump-highlight')
  })
})
