import { BrowserWindow, Menu, type BaseWindow, type MenuItemConstructorOptions } from 'electron'
import { t } from '@shared/i18n'
import { mergeKeyBindings, toElectronAccelerator } from '@shared/shortcuts'
import type { AppSettings, ThemeDescriptor } from '@shared/types'

export interface MenuBuildContext {
  settings: AppSettings
  themes: ThemeDescriptor[]
  menuState: Record<string, boolean | string>
  onCommand: (win: BrowserWindow | null, command: string, payload?: unknown) => void
}

export function buildApplicationMenu(ctx: MenuBuildContext): Menu {
  const loc = ctx.settings.locale
  const bindings = mergeKeyBindings(ctx.settings.keyBinding)
  const acc = (key: string): string | undefined => toElectronAccelerator(bindings[key] || '')
  const send = (command: string, payload?: unknown) => (_item: Electron.MenuItem, win: BaseWindow | undefined) => {
    ctx.onCommand(win instanceof BrowserWindow ? win : null, command, payload)
  }

  const recentSubmenu: MenuItemConstructorOptions[] =
    ctx.settings.recentFiles.length > 0
      ? [
          ...ctx.settings.recentFiles.slice(0, 12).map((fp) => ({
            label: fp,
            click: send('file:open-path', fp)
          })),
          { type: 'separator' },
          { label: t(loc, 'file.clearRecent'), click: send('file:clear-recent') }
        ]
      : [{ label: t(loc, 'none'), enabled: false }]

  const exportSubmenu: MenuItemConstructorOptions[] = ctx.settings.exportProfiles.map((p) => ({
    label: p.name,
    click: send('export:run', p.id)
  }))

  const themeSubmenu: MenuItemConstructorOptions[] = [
    ...ctx.themes.map((th) => ({
      label: th.name,
      type: 'radio' as const,
      checked: ctx.settings.theme.toLowerCase() === th.id.toLowerCase(),
      click: send('theme:select', th.id)
    })),
    { type: 'separator' },
    { label: t(loc, 'mega.openThemeFolder'), click: send('theme:open-folder') }
  ]

  const template: MenuItemConstructorOptions[] = [
    {
      label: t(loc, 'menu.file'),
      submenu: [
        { label: t(loc, 'file.new'), accelerator: acc('New'), click: send('file:new') },
        ...(ctx.settings.enableTabs
          ? [{ label: t(loc, 'file.newTab'), accelerator: 'CommandOrControl+Shift+T', click: send('file:new-tab') }]
          : []),
        { label: t(loc, 'file.newWindow'), accelerator: acc('New Window'), click: send('file:new-window') },
        { type: 'separator' },
        { label: t(loc, 'file.open'), accelerator: acc('Open'), click: send('file:open') },
        { label: t(loc, 'file.openFolder'), click: send('file:open-folder') },
        { label: t(loc, 'file.openQuickly'), accelerator: acc('Open Quickly'), click: send('file:quick-open') },
        { label: t(loc, 'file.openRecent'), submenu: recentSubmenu },
        { type: 'separator' },
        { label: t(loc, 'file.save'), accelerator: acc('Save'), click: send('file:save') },
        { label: t(loc, 'file.saveAs'), accelerator: acc('Save As'), click: send('file:save-as') },
        { label: t(loc, 'file.reloadFromDisk'), click: send('file:reload') },
        { type: 'separator' },
        { label: t(loc, 'file.import'), click: send('file:import') },
        { label: t(loc, 'file.export'), submenu: exportSubmenu },
        { label: t(loc, 'file.print'), click: send('file:print') },
        { type: 'separator' },
        { label: t(loc, 'file.preferences'), accelerator: acc('Preferences'), click: send('app:preferences') },
        { type: 'separator' },
        { label: t(loc, 'file.close'), accelerator: acc('Close'), click: send('file:close') },
        { label: t(loc, 'file.quit'), role: 'quit' }
      ]
    },
    {
      label: t(loc, 'menu.edit'),
      submenu: [
        { label: t(loc, 'undo'), accelerator: acc('Undo'), click: send('edit:undo') },
        { label: t(loc, 'redo'), accelerator: acc('Redo'), click: send('edit:redo') },
        { type: 'separator' },
        { label: t(loc, 'edit.cut'), role: 'cut' },
        { label: t(loc, 'edit.copy'), role: 'copy' },
        { label: t(loc, 'edit.paste'), role: 'paste' },
        {
          label: t(loc, 'edit.group.clipboard'),
          submenu: [
            { label: t(loc, 'edit.copyAsMarkdown'), accelerator: acc('Copy as Markdown'), click: send('edit:copy-markdown') },
            { label: t(loc, 'edit.copyAsHtml'), click: send('edit:copy-html') },
            { label: t(loc, 'edit.copyAsPlainText'), click: send('edit:copy-plain') },
            { label: t(loc, 'edit.pasteAsPlain'), accelerator: acc('Paste as Plain Text'), click: send('edit:paste-plain') }
          ]
        },
        { type: 'separator' },
        {
          label: t(loc, 'edit.group.selection'),
          submenu: [
            { label: t(loc, 'edit.selectAll'), accelerator: acc('Select All') || 'CmdOrCtrl+A', click: send('edit:select-all') },
            { label: t(loc, 'edit.selectLine'), accelerator: acc('Select Line'), click: send('edit:select-line') },
            { label: t(loc, 'edit.selectWord'), accelerator: acc('Select Word'), click: send('edit:select-word') },
            { type: 'separator' },
            { label: t(loc, 'edit.moveUp'), accelerator: acc('Move Block Up'), click: send('edit:move-up') },
            { label: t(loc, 'edit.moveDown'), accelerator: acc('Move Block Down'), click: send('edit:move-down') },
            { type: 'separator' },
            { label: t(loc, 'edit.indent'), accelerator: 'Tab', registerAccelerator: false, click: send('edit:indent') },
            { label: t(loc, 'edit.outdent'), accelerator: 'Shift+Tab', registerAccelerator: false, click: send('edit:outdent') },
            { label: t(loc, 'edit.deleteBlock'), accelerator: acc('Delete Block'), click: send('edit:delete-block') }
          ]
        },
        {
          label: t(loc, 'edit.group.search'),
          submenu: [
            { label: t(loc, 'edit.find'), accelerator: acc('Find'), click: send('edit:find') },
            { label: t(loc, 'edit.findAndReplace'), accelerator: acc('Find and Replace'), click: send('edit:replace') },
            { label: t(loc, 'edit.searchInFiles'), accelerator: acc('Search in Files'), click: send('sidebar:search') }
          ]
        },
        { type: 'separator' },
        {
          label: t(loc, 'edit.imageTools'),
          submenu: [
            { label: t(loc, 'edit.insertLocalImage'), click: send('image:insert-local') },
            { label: t(loc, 'edit.copyAllImages'), click: send('image:copy-all') },
            { label: t(loc, 'edit.uploadAllImages'), click: send('image:upload-all') }
          ]
        },
        {
          label: t(loc, 'edit.lineEndings'),
          submenu: [
            {
              label: t(loc, 'edit.crlf'),
              type: 'radio',
              checked: ctx.menuState.lineEnding === 'crlf',
              click: send('doc:line-ending', 'crlf')
            },
            {
              label: t(loc, 'edit.lf'),
              type: 'radio',
              checked: ctx.menuState.lineEnding !== 'crlf',
              click: send('doc:line-ending', 'lf')
            }
          ]
        }
      ]
    },
    {
      label: t(loc, 'menu.paragraph'),
      submenu: [
        {
          label: t(loc, 'para.group.headings'),
          submenu: [
            { label: t(loc, 'para.h1'), accelerator: acc('Heading 1'), click: send('para:heading', 1) },
            { label: t(loc, 'para.h2'), accelerator: acc('Heading 2'), click: send('para:heading', 2) },
            { label: t(loc, 'para.h3'), accelerator: acc('Heading 3'), click: send('para:heading', 3) },
            { label: t(loc, 'para.h4'), accelerator: acc('Heading 4'), click: send('para:heading', 4) },
            { label: t(loc, 'para.h5'), accelerator: acc('Heading 5'), click: send('para:heading', 5) },
            { label: t(loc, 'para.h6'), accelerator: acc('Heading 6'), click: send('para:heading', 6) },
            { type: 'separator' },
            { label: t(loc, 'para.increaseHeading'), accelerator: acc('Increase Heading Level'), click: send('para:increase-heading') },
            { label: t(loc, 'para.decreaseHeading'), accelerator: acc('Decrease Heading Level'), click: send('para:decrease-heading') },
            { label: t(loc, 'para.paragraph'), accelerator: acc('Paragraph'), click: send('para:paragraph') }
          ]
        },
        {
          label: t(loc, 'para.group.lists'),
          submenu: [
            { label: t(loc, 'para.orderedList'), accelerator: acc('Ordered List'), click: send('para:ordered-list') },
            { label: t(loc, 'para.unorderedList'), accelerator: acc('Unordered List'), click: send('para:bullet-list') },
            { label: t(loc, 'para.taskList'), accelerator: acc('Task List'), click: send('para:task-list') },
            { type: 'separator' },
            { label: t(loc, 'edit.indent'), accelerator: 'Tab', registerAccelerator: false, click: send('edit:indent') },
            { label: t(loc, 'edit.outdent'), accelerator: 'Shift+Tab', registerAccelerator: false, click: send('edit:outdent') }
          ]
        },
        {
          label: t(loc, 'para.group.table'),
          submenu: [
            { label: t(loc, 'para.table'), accelerator: acc('Table'), click: send('para:table') },
            { type: 'separator' },
            { label: t(loc, 'para.tableLineBreak'), accelerator: acc('Table Line Break'), registerAccelerator: false, click: send('table:line-break') },
            { label: t(loc, 'para.tableAddRowBelow'), accelerator: acc('Table Add Row Below'), registerAccelerator: false, click: send('table:add-row-after') },
            { label: t(loc, 'para.tableAddRowAbove'), click: send('table:add-row-before') },
            { label: t(loc, 'para.tableAddColBefore'), click: send('table:add-col-before') },
            { label: t(loc, 'para.tableAddColAfter'), click: send('table:add-col-after') },
            { type: 'separator' },
            { label: t(loc, 'para.tableAlignLeft'), click: send('table:align-left') },
            { label: t(loc, 'para.tableAlignCenter'), click: send('table:align-center') },
            { label: t(loc, 'para.tableAlignRight'), click: send('table:align-right') },
            { type: 'separator' },
            { label: t(loc, 'para.tableDeleteRow'), click: send('table:delete-row') },
            { label: t(loc, 'para.tableDeleteCol'), click: send('table:delete-col') },
            { label: t(loc, 'para.tableDelete'), click: send('table:delete') }
          ]
        },
        {
          label: t(loc, 'para.group.quoteAlert'),
          submenu: [
            { label: t(loc, 'para.quote'), accelerator: acc('Quote'), click: send('para:blockquote') },
            { type: 'separator' },
            { label: t(loc, 'para.alertNote'), click: send('para:alert', 'note') },
            { label: t(loc, 'para.alertTip'), click: send('para:alert', 'tip') },
            { label: t(loc, 'para.alertImportant'), click: send('para:alert', 'important') },
            { label: t(loc, 'para.alertWarning'), click: send('para:alert', 'warning') },
            { label: t(loc, 'para.alertCaution'), click: send('para:alert', 'caution') }
          ]
        },
        {
          label: t(loc, 'para.group.codeDiagram'),
          submenu: [
            { label: t(loc, 'para.codeFences'), accelerator: acc('Code Fences'), click: send('para:code-block') },
            { label: t(loc, 'para.mathBlock'), accelerator: acc('Math Block'), click: send('para:math-block') },
            { type: 'separator' },
            { label: 'Mermaid', click: send('para:diagram', 'mermaid') },
            { label: 'Flowchart', click: send('para:diagram', 'flow') },
            { label: 'Sequence', click: send('para:diagram', 'sequence') }
          ]
        },
        {
          label: t(loc, 'para.group.other'),
          submenu: [
            { label: t(loc, 'para.hr'), click: send('para:hr') },
            { label: t(loc, 'para.toc'), click: send('para:toc') },
            { label: t(loc, 'para.yaml'), click: send('para:yaml') },
            { label: t(loc, 'para.footnote'), click: send('para:footnote') },
            { label: t(loc, 'para.htmlBlock'), click: send('para:html-block') }
          ]
        }
      ]
    },
    {
      label: t(loc, 'menu.format'),
      submenu: [
        {
          label: t(loc, 'fmt.group.styles'),
          submenu: [
            { label: t(loc, 'fmt.strong'), accelerator: acc('Strong'), click: send('fmt:strong') },
            { label: t(loc, 'fmt.emphasis'), accelerator: acc('Emphasis'), click: send('fmt:em') },
            { label: t(loc, 'fmt.underline'), accelerator: acc('Underline'), click: send('fmt:underline') },
            { label: t(loc, 'fmt.code'), accelerator: acc('Code'), click: send('fmt:code') },
            { label: t(loc, 'fmt.strike'), accelerator: acc('Strike'), click: send('fmt:strike') },
            { label: t(loc, 'fmt.highlight'), accelerator: acc('Highlight'), click: send('fmt:highlight') }
          ]
        },
        {
          label: t(loc, 'fmt.group.mathScript'),
          submenu: [
            { label: t(loc, 'fmt.inlineMath'), accelerator: acc('Inline Math'), click: send('fmt:inline-math') },
            { label: t(loc, 'fmt.superscript'), click: send('fmt:sup') },
            { label: t(loc, 'fmt.subscript'), click: send('fmt:sub') }
          ]
        },
        { type: 'separator' },
        { label: t(loc, 'fmt.hyperlink'), accelerator: acc('Hyperlink'), click: send('fmt:link') },
        { label: t(loc, 'fmt.image'), accelerator: acc('Image'), click: send('fmt:image') },
        { type: 'separator' },
        { label: t(loc, 'fmt.clearFormat'), accelerator: acc('Clear Format'), click: send('fmt:clear') }
      ]
    },
    {
      label: t(loc, 'menu.view'),
      submenu: [
        {
          label: t(loc, 'view.toggleSidebar'),
          accelerator: acc('Toggle Sidebar'),
          type: 'checkbox',
          checked: Boolean(ctx.menuState.showSidebar ?? ctx.settings.showSidebar),
          click: send('view:toggle-sidebar')
        },
        { label: t(loc, 'view.outline'), accelerator: acc('Outline'), click: send('view:outline') },
        { label: t(loc, 'view.articles'), accelerator: acc('Articles'), click: send('view:articles') },
        { label: t(loc, 'view.fileTree'), accelerator: acc('File Tree'), click: send('view:file-tree') },
        { type: 'separator' },
        {
          label: t(loc, 'view.sourceMode'),
          accelerator: acc('Source Code Mode'),
          registerAccelerator: false,
          type: 'checkbox',
          checked: Boolean(ctx.menuState.sourceMode),
          click: send('view:source-mode')
        },
        {
          label: t(loc, 'view.focusMode'),
          accelerator: acc('Focus Mode'),
          type: 'checkbox',
          checked: Boolean(ctx.menuState.focusMode ?? ctx.settings.isFocusMode),
          click: send('view:focus-mode')
        },
        {
          label: t(loc, 'view.typewriterMode'),
          accelerator: acc('Typewriter Mode'),
          type: 'checkbox',
          checked: Boolean(ctx.menuState.typewriterMode ?? ctx.settings.isTypeWriterMode),
          click: send('view:typewriter-mode')
        },
        {
          label: t(loc, 'view.readonlyMode'),
          type: 'checkbox',
          checked: Boolean(ctx.menuState.readonlyMode ?? ctx.settings.readonlyMode),
          click: send('view:readonly-mode')
        },
        { type: 'separator' },
        {
          label: t(loc, 'view.statusBar'),
          type: 'checkbox',
          checked: ctx.settings.showStatusBar,
          click: send('view:status-bar')
        },
        {
          label: t(loc, 'view.toolbar'),
          type: 'checkbox',
          checked: ctx.settings.showToolbar,
          click: send('view:toolbar')
        },
        {
          label: t(loc, 'view.alwaysOnTop'),
          type: 'checkbox',
          checked: Boolean(ctx.menuState.alwaysOnTop),
          click: send('view:always-on-top')
        },
        { label: t(loc, 'view.fullScreen'), accelerator: acc('Full Screen'), click: send('view:fullscreen') },
        { type: 'separator' },
        { label: t(loc, 'view.zoomIn'), accelerator: acc('Zoom In'), click: send('view:zoom-in') },
        { label: t(loc, 'view.zoomOut'), accelerator: acc('Zoom Out'), click: send('view:zoom-out') },
        { label: t(loc, 'view.actualSize'), accelerator: acc('Actual Size'), click: send('view:zoom-reset') },
        { type: 'separator' },
        { label: t(loc, 'view.devTools'), click: send('view:devtools') }
      ]
    },
    {
      label: t(loc, 'menu.themes'),
      submenu: themeSubmenu
    },
    {
      label: t(loc, 'menu.help'),
      submenu: [
        { label: t(loc, 'mega.aboutTitle'), click: send('app:about') },
        { label: t(loc, 'pref.general.openAdvanced'), click: send('app:open-advanced') }
      ]
    }
  ]

  // Display all customized shortcut labels in the native menu while routing actual keystrokes
  // through the renderer's context-aware & shortcut-recorder-aware dispatchers (never hijacking inputs/code/recorder).
  const disableNativeHijack = (items: MenuItemConstructorOptions[]): void => {
    for (const item of items) {
      if (item.accelerator && !item.role) {
        item.registerAccelerator = false
      }
      if (Array.isArray(item.submenu)) {
        disableNativeHijack(item.submenu)
      }
    }
  }
  disableNativeHijack(template)

  return Menu.buildFromTemplate(template)
}
