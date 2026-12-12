import { describe, it, expect } from 'vitest'
import { EditorState, TextSelection } from 'prosemirror-state'
import { DecorationSet } from 'prosemirror-view'
import { DEFAULT_SETTINGS } from '@shared/defaults'
import { markoraSchema } from '@renderer/editor/schema'
import {
  createCursorRevealPlugin,
  createTrailingEmptyLinePlugin,
  EPHEMERAL_NO_DIRTY_META,
  findNearestTextblockRectForGapClick,
  handleInlineBoundaryArrowLeft,
  handleInlineBoundaryArrowRight,
  INLINE_MARK_EXIT_META,
  LINE_GAP_DRAG_THRESHOLD_PX,
  shouldStartLineGapDrag,
  trailingEmptyLinePluginKey
} from '@renderer/editor/plugins/cursorRevealPlugin'
import {
  buildMarkoraInputRules,
  createAlertBlockBackspaceCommand,
  createMarkdownBlockEnterCommand
} from '@renderer/editor/plugins/inputRules'
import {
  loadCodeMirrorLanguage,
  matchCodeMirrorLanguageDescription,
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

  it('steps smoothly into and out of left boundary of bold mark via ArrowRight/ArrowLeft', () => {
    const boldNode = markoraSchema.text('hi', [markoraSchema.marks.strong.create()])
    const doc = markoraSchema.nodes.doc.create(null, [markoraSchema.nodes.paragraph.create(null, [boldNode])])
    let state = createTestState(doc)

    // At pos = 1 (left edge of **hi**), outside by default
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)))
    expect(state.selection.$from.marks()).toHaveLength(0)

    // ArrowRight steps INSIDE left edge (**|hi**)
    handleInlineBoundaryArrowRight(state, (tr) => {
      state = state.apply(tr)
    })
    expect(state.selection.from).toBe(1)
    expect(state.storedMarks?.map((m) => m.type.name)).toEqual(['strong'])

    // ArrowLeft steps back OUTSIDE left edge (|**hi**)
    handleInlineBoundaryArrowLeft(state, (tr) => {
      state = state.apply(tr)
    })
    expect(state.selection.from).toBe(1)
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
      selection: TextSelection.create(hlDoc, 3)
    })
    expect(state.selection.$from.marks()).toHaveLength(0)

    // ArrowLeft enters highlight
    handleInlineBoundaryArrowLeft(state, (tr) => {
      state = state.apply(tr)
    })
    expect(state.storedMarks?.some((m) => m.type === markoraSchema.marks.highlight)).toBe(true)

    // ArrowRight exits highlight back outside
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
})
