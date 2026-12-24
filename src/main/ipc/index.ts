import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, shell } from 'electron'
import type {
  AppSettings,
  ExportRequest,
  ImageInsertAction,
  LineEnding,
  SidebarFileKind,
  WindowBootstrap,
  WorkspaceViewMode
} from '@shared/types'
import { classifyFileKind } from '@shared/workspacePaths'
import type { SettingsService } from '../services/settingsService'
import type { ThemeService } from '../services/themeService'
import type { DocumentService } from '../services/documentService'
import type { LibraryService } from '../services/libraryService'
import type { QuickOpenService } from '../services/quickOpenService'
import type { ImageService } from '../services/imageService'
import type { ExportService } from '../services/exportService'
import type { WindowsRegistryService } from '../services/windowsRegistryService'
import type { WindowManager } from '../services/windowManager'

export interface ServiceRegistry {
  settings: SettingsService
  themes: ThemeService
  documents: DocumentService
  library: LibraryService
  quickOpen: QuickOpenService
  images: ImageService
  exporter: ExportService
  winRegistry: WindowsRegistryService
  windows: WindowManager
  rebuildMenu: (statePatch?: Record<string, boolean | string>) => void
}

function senderWindow(evt: Electron.IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(evt.sender)
}

export function registerIpcHandlers(services: ServiceRegistry): void {
  // === Window Domain ===
  ipcMain.handle('window:get-bootstrap', (evt): WindowBootstrap => {
    const win = senderWindow(evt)
    const meta = win ? services.windows.getMeta(win.id) : undefined
    const settings = services.settings.getAll()
    const systemDarkMode = nativeTheme.shouldUseDarkColors
    const effectiveThemeId = settings.useSeparateDarkTheme && systemDarkMode ? settings.darkTheme : settings.theme
    const cssBundle = services.themes.readThemeCss(effectiveThemeId)
    return {
      windowId: win?.id ?? 0,
      settings,
      initialFilePath: meta?.initialFilePath ?? null,
      initialFolderPath: meta?.initialFolderPath ?? null,
      initialThemeCss: {
        themeId: effectiveThemeId,
        ...cssBundle
      },
      themes: services.themes.listThemes(),
      isMaximized: win?.isMaximized() ?? false,
      isFullScreen: win?.isFullScreen() ?? false,
      systemDarkMode,
      platform: process.platform,
      appVersion: app.getVersion(),
      pandocAvailable: false,
      pandocVersion: null,
      userThemesDir: services.themes.getUserThemesDir(),
      advancedConfigPath: services.settings.getAdvancedConfigPath()
    }
  })

  ipcMain.handle('window:minimize', (evt) => {
    senderWindow(evt)?.minimize()
  })

  ipcMain.handle('window:maximize-or-restore', (evt) => {
    const win = senderWindow(evt)
    if (!win) return false
    if (win.isMaximized()) {
      win.unmaximize()
      return false
    }
    win.maximize()
    return true
  })

  ipcMain.handle('window:close', (evt) => {
    senderWindow(evt)?.close()
  })

  ipcMain.handle('window:confirm-unsaved', async (evt, fileName: string): Promise<'save' | 'discard' | 'cancel'> => {
    const testAction = process.env.MARKORA_TEST_CLOSE_ACTION
    if (testAction === 'save' || testAction === 'discard' || testAction === 'cancel') {
      return testAction
    }
    if (process.env.MARKORA_TEST_USER_DATA && !process.env.MARKORA_TEST_CLOSE_PROMPT) {
      return 'discard'
    }
    const win = senderWindow(evt)
    const isZh = services.settings.getAll().locale === 'zh-CN'
    const opts: Electron.MessageBoxOptions = {
      type: 'question',
      buttons: isZh ? ['保存', '不保存', '取消'] : ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
      title: isZh ? '保存更改？' : 'Save Changes?',
      message: isZh
        ? `是否保存对“${fileName || '未命名.md'}”的更改？`
        : `Do you want to save the changes you made to "${fileName || 'Untitled.md'}"?`,
      detail: isZh ? '如果不保存，您的更改将会丢失。' : "Your changes will be lost if you don't save them."
    }
    const res = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
    if (res.response === 0) return 'save'
    if (res.response === 1) return 'discard'
    return 'cancel'
  })

  ipcMain.handle('window:confirm-close-ready', (evt, allowClose: boolean) => {
    if (!allowClose) return
    const win = senderWindow(evt)
    if (win) {
      services.windows.allowWindowClose(win.id)
    }
  })

  ipcMain.handle('window:set-always-on-top', (evt, flag: boolean) => {
    const win = senderWindow(evt)
    if (!win) return false
    win.setAlwaysOnTop(Boolean(flag))
    services.settings.update({ alwaysOnTop: Boolean(flag) })
    services.rebuildMenu({ alwaysOnTop: Boolean(flag) })
    return Boolean(flag)
  })

  ipcMain.handle('window:toggle-fullscreen', (evt) => {
    const win = senderWindow(evt)
    if (!win) return false
    const next = !win.isFullScreen()
    win.setFullScreen(next)
    return next
  })

  ipcMain.handle('window:set-zoom-factor', (evt, factor: number) => {
    const win = senderWindow(evt)
    const clamped = Math.max(0.5, Math.min(3.0, Number(factor) || 1))
    win?.webContents.setZoomFactor(clamped)
    services.settings.update({ zoomFactor: clamped })
    return clamped
  })

  ipcMain.handle('window:open-new', (_evt, opts?: { filePath?: string; folderPath?: string }) => {
    services.windows.createEditorWindow({
      filePath: opts?.filePath ?? null,
      folderPath: opts?.folderPath ?? null
    })
  })

  ipcMain.handle('window:open-preferences', (evt, section?: string) => {
    const win = senderWindow(evt) || services.windows.getPrimaryEditorWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('menu:command', 'app:preferences', section || 'general')
    }
  })

  ipcMain.handle('window:toggle-devtools', (evt) => {
    const wc = evt.sender
    if (wc.isDevToolsOpened()) wc.closeDevTools()
    else wc.openDevTools({ mode: 'detach' })
  })

  ipcMain.handle('window:set-title', (evt, title: string) => {
    senderWindow(evt)?.setTitle(title || 'Notelia')
  })

  ipcMain.handle('window:set-spellcheck-lang', (evt, lang: string) => {
    const win = senderWindow(evt)
    if (!win || win.isDestroyed()) return false
    const sess = win.webContents.session
    if (!lang || lang === 'disabled') {
      sess.setSpellCheckerEnabled(false)
      return false
    }
    sess.setSpellCheckerEnabled(true)
    try {
      sess.setSpellCheckerLanguages([lang])
    } catch {
      // Fallback gracefully if OS dictionary is unavailable
    }
    return true
  })

  // === Document Domain ===
  ipcMain.handle('document:open-dialog', async (evt) => {
    const doc = await services.documents.openDialog(senderWindow(evt))
    if (doc?.filePath) {
      services.settings.addRecentFile(doc.filePath)
      services.rebuildMenu()
    }
    return doc
  })

  ipcMain.handle('document:read-file', (_evt, filePath: string, encoding?: string) => {
    const doc = services.documents.readFile(filePath, encoding)
    services.settings.addRecentFile(filePath)
    services.rebuildMenu()
    return doc
  })

  ipcMain.handle(
    'document:save-file',
    async (
      evt,
      params: {
        filePath: string | null
        content: string
        encoding?: string
        lineEnding?: LineEnding
        preferFinalNewline?: boolean
      }
    ) => {
      const settings = services.settings.getAll()
      if (!params.filePath) {
        const res = await services.documents.saveAsDialog(senderWindow(evt), {
          content: params.content,
          encoding: params.encoding,
          lineEnding: params.lineEnding ?? (settings.preferCRLF ? 'crlf' : 'lf'),
          preferFinalNewline: params.preferFinalNewline ?? settings.preferFinalNewline,
          defaultExtension: settings.defaultExtension
        })
        if (res.ok && res.filePath) {
          services.settings.addRecentFile(res.filePath)
          services.rebuildMenu()
        }
        return res
      }
      const res = services.documents.writeFile({
        filePath: params.filePath,
        content: params.content,
        encoding: params.encoding,
        lineEnding: params.lineEnding ?? (settings.preferCRLF ? 'crlf' : 'lf'),
        preferFinalNewline: params.preferFinalNewline ?? settings.preferFinalNewline
      })
      if (res.ok && res.filePath) {
        services.settings.addRecentFile(res.filePath)
      }
      return res
    }
  )

  ipcMain.handle(
    'document:save-as-dialog',
    async (
      evt,
      params: {
        suggestedName?: string
        content: string
        encoding?: string
        lineEnding?: LineEnding
        preferFinalNewline?: boolean
      }
    ) => {
      const settings = services.settings.getAll()
      const res = await services.documents.saveAsDialog(senderWindow(evt), {
        ...params,
        lineEnding: params.lineEnding ?? (settings.preferCRLF ? 'crlf' : 'lf'),
        preferFinalNewline: params.preferFinalNewline ?? settings.preferFinalNewline,
        defaultExtension: settings.defaultExtension
      })
      if (res.ok && res.filePath) {
        services.settings.addRecentFile(res.filePath)
        services.rebuildMenu()
      }
      return res
    }
  )

  ipcMain.handle('document:save-draft', (_evt, params: { draftId: string; originalPath: string | null; title: string; content: string }) => {
    services.documents.saveDraft(params)
  })

  ipcMain.handle('document:clear-draft', (_evt, draftId: string) => {
    services.documents.clearDraft(draftId)
  })

  ipcMain.handle('document:list-drafts', () => {
    return services.documents.listDrafts()
  })

  ipcMain.handle('document:check-external-change', (_evt, filePath: string, knownMtimeMs: number | null) => {
    return services.documents.checkExternalChange(filePath, knownMtimeMs)
  })

  ipcMain.handle('document:encodings', () => {
    return services.documents.getAvailableEncodings()
  })

  ipcMain.handle(
    'document:read-preview',
    async (
      _evt,
      filePath: string
    ): Promise<{ ok: boolean; kind: SidebarFileKind; content?: string; size: number; truncated?: boolean; error?: string }> => {
      try {
        const stat = await fs.promises.stat(filePath)
        const name = path.basename(filePath)
        const baseKind = classifyFileKind(name)
        if (baseKind === 'image') {
          return { ok: true, kind: 'image', size: stat.size }
        }
        if (baseKind === 'markdown') {
          return { ok: true, kind: 'markdown', size: stat.size }
        }
        // Probe first 8KB for NUL bytes to distinguish readable text files from true binaries
        const MAX_PREVIEW_BYTES = 512 * 1024
        const readLen = Math.min(stat.size, MAX_PREVIEW_BYTES)
        let fh: fs.promises.FileHandle | null = null
        try {
          fh = await fs.promises.open(filePath, 'r')
          const buf = Buffer.alloc(readLen)
          const { bytesRead } = await fh.read(buf, 0, readLen, 0)
          const slice = buf.subarray(0, bytesRead)
          const probeLen = Math.min(bytesRead, 8192)
          let nulCount = 0
          for (let i = 0; i < probeLen; i++) {
            if (slice[i] === 0) nulCount += 1
          }
          if (nulCount > 0 || (baseKind === 'binary' && stat.size > 2 * 1024 * 1024)) {
            return { ok: true, kind: 'binary', size: stat.size }
          }
          return {
            ok: true,
            kind: 'text',
            content: slice.toString('utf8'),
            size: stat.size,
            truncated: stat.size > MAX_PREVIEW_BYTES
          }
        } finally {
          if (fh) await fh.close().catch(() => undefined)
        }
      } catch (err) {
        return {
          ok: false,
          kind: 'binary',
          size: 0,
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }
  )

  // === Library Domain ===
  ipcMain.handle('library:select-folder', async (evt) => {
    const folder = await services.library.selectFolderDialog(senderWindow(evt))
    if (folder) {
      services.settings.addRecentFolder(folder)
    }
    return folder
  })

  ipcMain.handle('library:list-drives', () => {
    return services.library.listSystemDrives()
  })

  ipcMain.handle('library:list-children', (_evt, dirPath: string, mode: WorkspaceViewMode = 'project') => {
    return services.library.listDirectoryChildren(dirPath, services.settings.getAll(), mode)
  })

  ipcMain.handle('library:list-tree', (_evt, folderPath: string, mode: WorkspaceViewMode = 'project') => {
    return services.library.listFolderTree(folderPath, services.settings.getAll(), mode)
  })

  ipcMain.handle('library:list-flat', (_evt, folderPath: string | string[]) => {
    return services.library.listFolderFlat(folderPath, services.settings.getAll())
  })

  ipcMain.handle('library:watch-folder', (evt, folderPath: string | string[] | null) => {
    const win = senderWindow(evt)
    if (!win) return
    const firstFolder = Array.isArray(folderPath) ? folderPath[0] : folderPath
    if (firstFolder) services.settings.addRecentFolder(firstFolder)
    services.library.watchFolder(win.id, folderPath, (change) => {
      if (!win.isDestroyed()) {
        win.webContents.send('library:folder-changed', change)
      }
    })
  })

  ipcMain.handle('library:create-file', (_evt, dirPath: string, fileName: string) => {
    return services.library.createFile(dirPath, fileName, services.settings.getAll().defaultExtension)
  })

  ipcMain.handle('library:create-folder', (_evt, dirPath: string, folderName: string) => {
    return services.library.createFolder(dirPath, folderName)
  })

  ipcMain.handle('library:rename-item', (_evt, oldPath: string, newName: string) => {
    return services.library.renameItem(oldPath, newName)
  })

  ipcMain.handle('library:duplicate-file', (_evt, filePath: string) => {
    return services.library.duplicateFile(filePath)
  })

  ipcMain.handle('library:move-item', (_evt, srcPath: string, destDir: string) => {
    return services.library.moveItem(srcPath, destDir)
  })

  ipcMain.handle('library:trash-item', (_evt, targetPath: string) => {
    return services.library.trashItem(targetPath)
  })

  ipcMain.handle(
    'library:search',
    (
      _evt,
      params: {
        folderPath: string
        folderPaths?: string[]
        extraFilePaths?: string[]
        includeFileNames?: boolean
        query: string
        caseSensitive: boolean
        wholeWord: boolean
        useRegexp: boolean
      }
    ) => {
      return services.library.searchInFolder(params, services.settings.getAll())
    }
  )

  // === Quick Open ===
  ipcMain.handle('quick-open:query', (_evt, params: { folderPath: string | null; folderPaths?: string[]; query: string }) => {
    return services.quickOpen.query(params, services.settings.getAll())
  })

  // === Images ===
  ipcMain.handle('images:select-dialog', (evt) => {
    return services.images.selectImageDialog(senderWindow(evt))
  })

  ipcMain.handle(
    'images:handle-insert',
    (
      _evt,
      params: {
        sourcePath?: string
        dataUrl?: string
        suggestedName?: string
        documentPath: string | null
        yamlCopyTo?: string | null
        yamlRootUrl?: string | null
        actionOverride?: ImageInsertAction
      }
    ) => {
      return services.images.handleInsertedImage(params, services.settings.getAll())
    }
  )

  ipcMain.handle(
    'images:resolve-url',
    (_evt, params: { src: string; documentPath: string | null; yamlRootUrl?: string | null }) => {
      return services.images.resolveImageUrl(params)
    }
  )

  ipcMain.handle('images:upload', (_evt, localPath: string) => {
    return services.images.uploadImage(localPath, services.settings.getAll())
  })

  ipcMain.handle('images:test-uploader', () => {
    return services.images.testUploader(services.settings.getAll())
  })

  ipcMain.handle(
    'images:copy-all',
    (evt, params: { documentPath: string | null; targetDir?: string; sources: string[]; move?: boolean }) => {
      return services.images.copyAllImages(senderWindow(evt), params, services.settings.getAll())
    }
  )

  ipcMain.handle('images:delete-file', (_evt, localPath: string) => {
    return services.images.deleteImageFile(localPath)
  })

  // === Export & Import ===
  ipcMain.handle('export:run', async (evt, req: ExportRequest) => {
    const res = await services.exporter.runExport(senderWindow(evt), req, services.settings.getAll())
    if (res.ok && res.outputPath) {
      services.settings.update({
        lastExportProfileId: req.profileId,
        lastExportOutputPath: res.outputPath
      })
    }
    return res
  })

  ipcMain.handle('export:import', (evt, filePath?: string) => {
    return services.exporter.importFile(senderWindow(evt), services.settings.getAll(), filePath)
  })

  ipcMain.handle('export:print', (evt) => {
    return new Promise<{ ok: boolean; error?: string }>((resolve) => {
      evt.sender.print({ printBackground: true }, (success, failureReason) => {
        resolve(success ? { ok: true } : { ok: false, error: failureReason })
      })
    })
  })

  ipcMain.handle('export:detect-pandoc', (_evt, customPath?: string) => {
    return services.exporter.detectPandoc(customPath ?? services.settings.getAll().pandocPath)
  })

  ipcMain.handle('export:select-pandoc', (evt) => {
    return services.exporter.selectPandocBinary(senderWindow(evt))
  })

  // === Settings ===
  ipcMain.handle('settings:get-all', () => {
    return services.settings.getAll()
  })

  ipcMain.handle('settings:update', (_evt, patch: Partial<AppSettings>) => {
    const next = services.settings.update(patch)
    services.rebuildMenu()
    return next
  })

  ipcMain.handle('settings:reset-advanced', () => {
    const next = services.settings.resetAdvancedConfig()
    services.rebuildMenu()
    return next
  })

  ipcMain.handle('settings:open-advanced', () => {
    return services.settings.openAdvancedConfig()
  })

  // === Themes ===
  ipcMain.handle('themes:list', () => {
    return services.themes.listThemes()
  })

  ipcMain.handle('themes:read-css', (_evt, themeId: string) => {
    return services.themes.readThemeCss(themeId)
  })

  ipcMain.handle('themes:open-folder', () => {
    return services.themes.openThemesFolder()
  })

  // === System & Clipboard ===
  ipcMain.handle('system:inspect-path', (_evt, targetPath: string) => {
    try {
      if (!targetPath || !fs.existsSync(targetPath)) {
        return { exists: false, isDirectory: false, isFile: false, ext: '', name: '' }
      }
      const stat = fs.statSync(targetPath)
      return {
        exists: true,
        isDirectory: stat.isDirectory(),
        isFile: stat.isFile(),
        ext: path.extname(targetPath).toLowerCase(),
        name: path.basename(targetPath)
      }
    } catch {
      return { exists: false, isDirectory: false, isFile: false, ext: '', name: '' }
    }
  })

  ipcMain.handle('system:open-external', async (_evt, url: string) => {
    if (/^(https?:|mailto:)/i.test(url)) {
      await shell.openExternal(url)
    }
  })

  ipcMain.handle('system:open-path-default', async (_evt, targetPath: string) => {
    try {
      const errMsg = await shell.openPath(targetPath)
      return errMsg ? { ok: false, error: errMsg } : { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('system:reveal-in-explorer', (_evt, targetPath: string) => {
    shell.showItemInFolder(targetPath)
  })

  ipcMain.handle('system:copy-clipboard', (_evt, params: { text?: string; html?: string; imagePath?: string }) => {
    if (params.imagePath) {
      const img = nativeImage.createFromPath(params.imagePath)
      if (!img.isEmpty()) {
        clipboard.writeImage(img)
        return
      }
    }
    clipboard.write({
      text: params.text ?? '',
      html: params.html
    })
  })

  ipcMain.handle('system:read-clipboard', () => {
    const img = clipboard.readImage()
    const hasImage = !img.isEmpty()
    return {
      text: clipboard.readText(),
      html: clipboard.readHTML(),
      hasImage,
      imageDataUrl: hasImage ? img.toDataURL() : undefined
    }
  })

  ipcMain.handle('system:register-win-new-md', (_evt, enable: boolean) => {
    return services.winRegistry.registerExplorerNewMarkdown(enable)
  })

  ipcMain.handle('system:update-menu-state', (_evt, state: Record<string, boolean | string>) => {
    services.rebuildMenu(state)
  })

  ipcMain.handle(
    'system:show-context-menu',
    (
      evt,
      items: Array<{
        id: string
        label?: string
        type?: 'separator' | 'checkbox' | 'normal' | 'submenu'
        checked?: boolean
        enabled?: boolean
        accelerator?: string
        submenu?: Array<unknown>
      }>,
      anchor?: { x: number; y: number }
    ) => {
      return new Promise<string | null>((resolve) => {
        let resolved = false
        const buildTemplate = (
          list: typeof items
        ): Electron.MenuItemConstructorOptions[] =>
          list.map((item) => {
            if (item.type === 'separator') {
              return { type: 'separator' }
            }
            if (item.submenu && item.submenu.length > 0) {
              return {
                label: item.label || item.id,
                enabled: item.enabled ?? true,
                submenu: buildTemplate(item.submenu as typeof items)
              }
            }
            return {
              label: item.label || item.id,
              type: item.type === 'checkbox' ? 'checkbox' : 'normal',
              checked: item.checked,
              enabled: item.enabled ?? true,
              accelerator: item.accelerator,
              click: () => {
                resolved = true
                resolve(item.id)
              }
            }
          })
        const menu = Menu.buildFromTemplate(buildTemplate(items))
        const win = senderWindow(evt) || undefined
        menu.popup({
          window: win,
          ...(anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)
            ? { x: Math.round(anchor.x), y: Math.round(anchor.y) }
            : {}),
          callback: () => {
            if (!resolved) resolve(null)
          }
        })
      })
    }
  )
}
