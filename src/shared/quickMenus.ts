import { t } from './i18n'
import { toElectronAccelerator } from './shortcuts'
import type { ContextMenuItem, LocaleCode } from './types'

export type QuickMenuKey = 'edit' | 'paragraph' | 'format' | 'view'

export interface QuickMenuViewState {
  showSidebar: boolean
  sourceMode: boolean
  isFocusMode: boolean
  isTypeWriterMode: boolean
  readonlyMode: boolean
  showStatusBar: boolean
  showToolbar: boolean
  alwaysOnTop: boolean
}

export function buildQuickMenuTemplate(
  menu: QuickMenuKey,
  locale: LocaleCode,
  bindings: Record<string, string>,
  viewState: QuickMenuViewState
): ContextMenuItem[] {
  const acc = (actionId: string): string | undefined => toElectronAccelerator(bindings[actionId] || '')

  if (menu === 'edit') {
    return [
      { id: 'edit:undo', label: t(locale, 'undo'), accelerator: acc('Undo') },
      { id: 'edit:redo', label: t(locale, 'redo'), accelerator: acc('Redo') },
      { id: 'sep-edit-1', type: 'separator' },
      {
        id: 'group:edit:selection',
        label: t(locale, 'edit.group.selection'),
        submenu: [
          { id: 'edit:select-all', label: t(locale, 'edit.selectAll'), accelerator: acc('Select All') },
          { id: 'edit:select-line', label: t(locale, 'edit.selectLine'), accelerator: acc('Select Line') },
          { id: 'edit:select-word', label: t(locale, 'edit.selectWord'), accelerator: acc('Select Word') },
          { id: 'sep-sel-1', type: 'separator' },
          { id: 'edit:move-up', label: t(locale, 'edit.moveUp'), accelerator: acc('Move Block Up') },
          { id: 'edit:move-down', label: t(locale, 'edit.moveDown'), accelerator: acc('Move Block Down') },
          { id: 'sep-sel-2', type: 'separator' },
          { id: 'edit:indent', label: t(locale, 'edit.indent'), accelerator: 'Tab' },
          { id: 'edit:outdent', label: t(locale, 'edit.outdent'), accelerator: 'Shift+Tab' },
          { id: 'sep-sel-3', type: 'separator' },
          { id: 'edit:delete-block', label: t(locale, 'edit.deleteBlock'), accelerator: acc('Delete Block') }
        ]
      },
      {
        id: 'group:edit:clipboard',
        label: t(locale, 'edit.group.clipboard'),
        submenu: [
          { id: 'edit:copy-markdown', label: t(locale, 'edit.copyAsMarkdown'), accelerator: acc('Copy as Markdown') },
          { id: 'edit:copy-html', label: t(locale, 'edit.copyAsHtml') },
          { id: 'edit:copy-plain', label: t(locale, 'edit.copyAsPlainText') },
          { id: 'sep-clip-1', type: 'separator' },
          { id: 'edit:paste-plain', label: t(locale, 'edit.pasteAsPlain'), accelerator: acc('Paste as Plain Text') }
        ]
      },
      {
        id: 'group:edit:search',
        label: t(locale, 'edit.group.search'),
        submenu: [
          { id: 'edit:find', label: t(locale, 'edit.find'), accelerator: acc('Find') },
          { id: 'edit:replace', label: t(locale, 'edit.findAndReplace'), accelerator: acc('Find and Replace') },
          { id: 'sidebar:search', label: t(locale, 'edit.searchInFiles'), accelerator: acc('Search in Files') }
        ]
      }
    ]
  }

  if (menu === 'paragraph') {
    return [
      {
        id: 'group:para:headings',
        label: t(locale, 'para.group.headings'),
        submenu: [
          { id: 'para:heading:1', label: t(locale, 'para.h1'), accelerator: acc('Heading 1') },
          { id: 'para:heading:2', label: t(locale, 'para.h2'), accelerator: acc('Heading 2') },
          { id: 'para:heading:3', label: t(locale, 'para.h3'), accelerator: acc('Heading 3') },
          { id: 'para:heading:4', label: t(locale, 'para.h4'), accelerator: acc('Heading 4') },
          { id: 'para:heading:5', label: t(locale, 'para.h5'), accelerator: acc('Heading 5') },
          { id: 'para:heading:6', label: t(locale, 'para.h6'), accelerator: acc('Heading 6') },
          { id: 'sep-h-1', type: 'separator' },
          { id: 'para:paragraph', label: t(locale, 'para.paragraph'), accelerator: acc('Paragraph') },
          { id: 'para:increase-heading', label: t(locale, 'para.increaseHeading'), accelerator: acc('Increase Heading Level') },
          { id: 'para:decrease-heading', label: t(locale, 'para.decreaseHeading'), accelerator: acc('Decrease Heading Level') }
        ]
      },
      {
        id: 'group:para:lists',
        label: t(locale, 'para.group.lists'),
        submenu: [
          { id: 'para:ordered-list', label: t(locale, 'para.orderedList'), accelerator: acc('Ordered List') },
          { id: 'para:bullet-list', label: t(locale, 'para.unorderedList'), accelerator: acc('Unordered List') },
          { id: 'para:task-list', label: t(locale, 'para.taskList'), accelerator: acc('Task List') },
          { id: 'sep-l-1', type: 'separator' },
          { id: 'edit:indent', label: t(locale, 'edit.indent'), accelerator: 'Tab' },
          { id: 'edit:outdent', label: t(locale, 'edit.outdent'), accelerator: 'Shift+Tab' }
        ]
      },
      {
        id: 'group:para:table',
        label: t(locale, 'para.group.table'),
        submenu: [
          { id: 'para:table', label: t(locale, 'para.table'), accelerator: acc('Table') },
          { id: 'sep-t-1', type: 'separator' },
          { id: 'table:line-break', label: t(locale, 'para.tableLineBreak'), accelerator: acc('Table Line Break') },
          { id: 'table:add-row-before', label: t(locale, 'para.tableAddRowAbove') },
          { id: 'table:add-row-after', label: t(locale, 'para.tableAddRowBelow'), accelerator: acc('Table Add Row Below') },
          { id: 'table:add-col-before', label: t(locale, 'para.tableAddColBefore') },
          { id: 'table:add-col-after', label: t(locale, 'para.tableAddColAfter') },
          { id: 'sep-t-2', type: 'separator' },
          { id: 'table:align-left', label: t(locale, 'para.tableAlignLeft') },
          { id: 'table:align-center', label: t(locale, 'para.tableAlignCenter') },
          { id: 'table:align-right', label: t(locale, 'para.tableAlignRight') },
          { id: 'sep-t-3', type: 'separator' },
          { id: 'table:delete-row', label: t(locale, 'para.tableDeleteRow') },
          { id: 'table:delete-col', label: t(locale, 'para.tableDeleteCol') },
          { id: 'table:delete', label: t(locale, 'para.tableDelete') }
        ]
      },
      {
        id: 'group:para:quote',
        label: t(locale, 'para.group.quoteAlert'),
        submenu: [
          { id: 'para:blockquote', label: t(locale, 'para.quote'), accelerator: acc('Quote') },
          { id: 'sep-q-1', type: 'separator' },
          { id: 'para:alert:note', label: t(locale, 'para.alertNote') },
          { id: 'para:alert:tip', label: t(locale, 'para.alertTip') },
          { id: 'para:alert:important', label: t(locale, 'para.alertImportant') },
          { id: 'para:alert:warning', label: t(locale, 'para.alertWarning') },
          { id: 'para:alert:caution', label: t(locale, 'para.alertCaution') }
        ]
      },
      {
        id: 'group:para:code',
        label: t(locale, 'para.group.codeDiagram'),
        submenu: [
          { id: 'para:code-block', label: t(locale, 'para.codeFences'), accelerator: acc('Code Fences') },
          { id: 'para:math-block', label: t(locale, 'para.mathBlock'), accelerator: acc('Math Block') },
          { id: 'sep-c-1', type: 'separator' },
          { id: 'para:diagram:mermaid', label: 'Mermaid Diagram' },
          { id: 'para:diagram:flow', label: 'Flowchart Diagram' },
          { id: 'para:diagram:sequence', label: 'Sequence Diagram' }
        ]
      },
      {
        id: 'group:para:other',
        label: t(locale, 'para.group.other'),
        submenu: [
          { id: 'para:hr', label: t(locale, 'para.hr') },
          { id: 'para:toc', label: t(locale, 'para.toc') },
          { id: 'para:yaml', label: t(locale, 'para.yaml') },
          { id: 'para:footnote', label: t(locale, 'para.footnote') },
          { id: 'para:html-block', label: t(locale, 'para.htmlBlock') }
        ]
      }
    ]
  }

  if (menu === 'format') {
    return [
      {
        id: 'group:fmt:styles',
        label: t(locale, 'fmt.group.styles'),
        submenu: [
          { id: 'fmt:strong', label: t(locale, 'fmt.strong'), accelerator: acc('Strong') },
          { id: 'fmt:em', label: t(locale, 'fmt.emphasis'), accelerator: acc('Emphasis') },
          { id: 'fmt:underline', label: t(locale, 'fmt.underline'), accelerator: acc('Underline') },
          { id: 'fmt:code', label: t(locale, 'fmt.code'), accelerator: acc('Code') },
          { id: 'fmt:strike', label: t(locale, 'fmt.strike'), accelerator: acc('Strike') },
          { id: 'fmt:highlight', label: t(locale, 'fmt.highlight'), accelerator: acc('Highlight') }
        ]
      },
      {
        id: 'group:fmt:math',
        label: t(locale, 'fmt.group.mathScript'),
        submenu: [
          { id: 'fmt:inline-math', label: t(locale, 'fmt.inlineMath'), accelerator: acc('Inline Math') },
          { id: 'fmt:sup', label: t(locale, 'fmt.superscript') },
          { id: 'fmt:sub', label: t(locale, 'fmt.subscript') }
        ]
      },
      { id: 'sep-fmt-1', type: 'separator' },
      { id: 'fmt:link', label: t(locale, 'fmt.hyperlink'), accelerator: acc('Hyperlink') },
      { id: 'fmt:image', label: t(locale, 'fmt.image'), accelerator: acc('Image') },
      { id: 'sep-fmt-2', type: 'separator' },
      { id: 'fmt:clear', label: t(locale, 'fmt.clearFormat'), accelerator: acc('Clear Format') }
    ]
  }

  // view
  return [
    {
      id: 'group:view:sidebar',
      label: t(locale, 'view.group.sidebar'),
      submenu: [
        {
          id: 'view:toggle-sidebar',
          label: t(locale, 'view.toggleSidebar'),
          type: 'checkbox',
          checked: viewState.showSidebar,
          accelerator: acc('Toggle Sidebar')
        },
        { id: 'sep-vs-1', type: 'separator' },
        { id: 'view:outline', label: t(locale, 'view.outline'), accelerator: acc('Outline') },
        { id: 'view:articles', label: t(locale, 'view.articles'), accelerator: acc('Articles') },
        { id: 'view:file-tree', label: t(locale, 'view.fileTree'), accelerator: acc('File Tree') }
      ]
    },
    {
      id: 'group:view:modes',
      label: t(locale, 'view.group.modes'),
      submenu: [
        {
          id: 'view:source-mode',
          label: t(locale, 'view.sourceMode'),
          type: 'checkbox',
          checked: viewState.sourceMode,
          accelerator: acc('Source Code Mode')
        },
        {
          id: 'view:focus-mode',
          label: t(locale, 'view.focusMode'),
          type: 'checkbox',
          checked: viewState.isFocusMode,
          accelerator: acc('Focus Mode')
        },
        {
          id: 'view:typewriter-mode',
          label: t(locale, 'view.typewriterMode'),
          type: 'checkbox',
          checked: viewState.isTypeWriterMode,
          accelerator: acc('Typewriter Mode')
        },
        {
          id: 'view:readonly-mode',
          label: t(locale, 'view.readonlyMode'),
          type: 'checkbox',
          checked: viewState.readonlyMode
        }
      ]
    },
    {
      id: 'group:view:window',
      label: t(locale, 'view.group.window'),
      submenu: [
        { id: 'view:status-bar', label: t(locale, 'view.statusBar'), type: 'checkbox', checked: viewState.showStatusBar },
        { id: 'view:toolbar', label: t(locale, 'view.toolbar'), type: 'checkbox', checked: viewState.showToolbar },
        { id: 'view:always-on-top', label: t(locale, 'view.alwaysOnTop'), type: 'checkbox', checked: viewState.alwaysOnTop },
        { id: 'sep-vw-1', type: 'separator' },
        { id: 'view:fullscreen', label: t(locale, 'view.fullScreen'), accelerator: acc('Full Screen') },
        { id: 'view:zoom-in', label: t(locale, 'view.zoomIn'), accelerator: acc('Zoom In') },
        { id: 'view:zoom-out', label: t(locale, 'view.zoomOut'), accelerator: acc('Zoom Out') },
        { id: 'view:zoom-reset', label: t(locale, 'view.actualSize'), accelerator: acc('Actual Size') },
        { id: 'sep-vw-2', type: 'separator' },
        { id: 'view:devtools', label: t(locale, 'view.devTools') }
      ]
    }
  ]
}
