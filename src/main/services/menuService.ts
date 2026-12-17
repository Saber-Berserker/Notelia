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
        { label: t(loc, 'edit.copyAsMarkdown'), accelerator: acc('Copy as Markdown'), click: send('edit:copy-markdown') },
        { label: t(loc, 'edit.copyAsHtml'), click: send('edit:copy-html') },
        { label: t(loc, 'edit.copyAsPlainText'), click: send('edit:copy-plain') },
        { label: t(loc, 'edit.pasteAsPlain'), accelerator: acc('Paste as Plain Text'), click: send('edit:paste-plain') },
        { type: 'separator' },
        { label: t(loc, 'edit.selectAll'), accelerator: acc('Select All') || 'CmdOrCtrl+A', click: send('edit:select-all') },
        { type: 'separator' },
        { label: t(loc, 'edit.find'), accelerator: acc('Find'), click: send('edit:find') },
        { label: t(loc, 'edit.findAndReplace'), accelerator: acc('Find and Replace'), click: send('edit:replace') },
        { label: t(loc, 'edit.searchInFiles'), accelerator: acc('Search in Files'), click: send('sidebar:search') },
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
        { label: t(loc, 'para.h1'), accelerator: acc('Heading 1'), click: send('para:heading', 1) },
        { label: t(loc, 'para.h2'), accelerator: acc('Heading 2'), click: send('para:heading', 2) },
        { label: t(loc, 'para.h3'), accelerator: acc('Heading 3'), click: send('para:heading', 3) },
        { label: t(loc, 'para.h4'), accelerator: acc('Heading 4'), click: send('para:heading', 4) },
        { label: t(loc, 'para.h5'), accelerator: acc('Heading 5'), click: send('para:heading', 5) },
        { label: t(loc, 'para.h6'), accelerator: acc('Heading 6'), click: send('para:heading', 6) },
        { label: t(loc, 'para.paragraph'), accelerator: acc('Paragraph'), click: send('para:paragraph') },
        { type: 'separator' },
        { label: t(loc, 'para.table'), accelerator: acc('Table'), click: send('para:table') },
        { label: t(loc, 'para.codeFences'), accelerator: acc('Code Fences'), click: send('para:code-block') },
        { label: t(loc, 'para.mathBlock'), accelerator: acc('Math Block'), click: send('para:math-block') },
        { label: t(loc, 'para.quote'), accelerator: acc('Quote'), click: send('para:blockquote') },
        {
          label: 'GitHub Alerts',
          submenu: [
            { label: t(loc, 'para.alertNote'), click: send('para:alert', 'note') },
            { label: t(loc, 'para.alertTip'), click: send('para:alert', 'tip') },
            { label: t(loc, 'para.alertImportant'), click: send('para:alert', 'important') },
            { label: t(loc, 'para.alertWarning'), click: send('para:alert', 'warning') },
            { label: t(loc, 'para.alertCaution'), click: send('para:alert', 'caution') }
          ]
        },
        { type: 'separator' },
        { label: t(loc, 'para.orderedList'), accelerator: acc('Ordered List'), click: send('para:ordered-list') },
        { label: t(loc, 'para.unorderedList'), accelerator: acc('Unordered List'), click: send('para:bullet-list') },
        { label: t(loc, 'para.taskList'), click: send('para:task-list') },
        { type: 'separator' },
        { label: t(loc, 'para.hr'), click: send('para:hr') },
        { label: t(loc, 'para.toc'), click: send('para:toc') },
        { label: t(loc, 'para.yaml'), click: send('para:yaml') },
        { label: t(loc, 'para.footnote'), click: send('para:footnote') },
        { label: t(loc, 'para.htmlBlock'), click: send('para:html-block') }
      ]
    },
    {
      label: t(loc, 'menu.format'),
      submenu: [
        { label: t(loc, 'fmt.strong'), accelerator: acc('Strong'), click: send('fmt:strong') },
        { label: t(loc, 'fmt.emphasis'), accelerator: acc('Emphasis'), click: send('fmt:em') },
        { label: t(loc, 'fmt.underline'), accelerator: acc('Underline'), click: send('fmt:underline') },
        { label: t(loc, 'fmt.code'), accelerator: acc('Code'), click: send('fmt:code') },
        { label: t(loc, 'fmt.inlineMath'), click: send('fmt:inline-math') },
        { label: t(loc, 'fmt.strike'), accelerator: acc('Strike'), click: send('fmt:strike') },
        { label: t(loc, 'fmt.highlight'), accelerator: acc('Highlight'), click: send('fmt:highlight') },
        { label: t(loc, 'fmt.superscript'), click: send('fmt:sup') },
        { label: t(loc, 'fmt.subscript'), click: send('fmt:sub') },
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

  return Menu.buildFromTemplate(template)
}
