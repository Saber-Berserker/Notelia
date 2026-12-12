import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, Menu, nativeTheme, net, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { SettingsService } from './services/settingsService'
import { ThemeService } from './services/themeService'
import { DocumentService } from './services/documentService'
import { LibraryService } from './services/libraryService'
import { QuickOpenService } from './services/quickOpenService'
import { ImageService } from './services/imageService'
import { ExportService } from './services/exportService'
import { WindowsRegistryService } from './services/windowsRegistryService'
import { WindowManager } from './services/windowManager'
import { buildApplicationMenu } from './services/menuService'
import { registerIpcHandlers } from './ipc'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'markora-local',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: false,
      stream: true
    }
  }
])

function extractTargetFromArgv(argv: string[]): { filePath: string | null; folderPath: string | null } {
  const args = argv.slice(app.isPackaged ? 1 : 2)
  for (const arg of args) {
    if (!arg || arg.startsWith('-')) continue
    const resolved = path.resolve(arg)
    if (fs.existsSync(resolved)) {
      const stat = fs.statSync(resolved)
      if (stat.isDirectory()) return { filePath: null, folderPath: resolved }
      if (stat.isFile()) return { filePath: resolved, folderPath: path.dirname(resolved) }
    }
  }
  return { filePath: null, folderPath: null }
}

function migrateLegacyMarkoraProfileIfNeeded(): void {
  try {
    const currentUserData = app.getPath('userData')
    const currentSettings = path.join(currentUserData, 'settings.json')
    if (fs.existsSync(currentSettings)) return

    const legacyDir = path.join(app.getPath('appData'), 'Markora')
    if (!fs.existsSync(legacyDir) || path.resolve(legacyDir).toLowerCase() === path.resolve(currentUserData).toLowerCase()) {
      return
    }
    fs.mkdirSync(currentUserData, { recursive: true })
    for (const name of ['settings.json', 'conf.user.json']) {
      const src = path.join(legacyDir, name)
      const dst = path.join(currentUserData, name)
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        fs.copyFileSync(src, dst)
      }
    }
    const legacyThemes = path.join(legacyDir, 'themes')
    const dstThemes = path.join(currentUserData, 'themes')
    if (fs.existsSync(legacyThemes) && !fs.existsSync(dstThemes)) {
      fs.cpSync(legacyThemes, dstThemes, { recursive: true })
    }
  } catch {
    // Non-fatal: fall back to clean defaults
  }
}

const isTestMode = Boolean(process.env.MARKORA_TEST_USER_DATA)
if (isTestMode && process.env.MARKORA_TEST_USER_DATA) {
  app.setPath('userData', process.env.MARKORA_TEST_USER_DATA)
} else {
  migrateLegacyMarkoraProfileIfNeeded()
}

const gotSingleLock = isTestMode ? true : app.requestSingleInstanceLock()

if (!gotSingleLock) {
  app.quit()
} else {
  let windowManager: WindowManager | null = null
  let themeService: ThemeService | null = null
  let libraryService: LibraryService | null = null

  app.on('second-instance', (_evt, commandLine) => {
    const target = extractTargetFromArgv(commandLine)
    if (!windowManager) return
    const existing = windowManager.getPrimaryEditorWindow()
    if (target.filePath) {
      if (existing) {
        existing.webContents.send('window:open-file-request', target.filePath)
        if (existing.isMinimized()) existing.restore()
        existing.focus()
      } else {
        windowManager.createEditorWindow({ filePath: target.filePath })
      }
    } else if (target.folderPath) {
      windowManager.createEditorWindow({ folderPath: target.folderPath })
    } else if (existing) {
      if (existing.isMinimized()) existing.restore()
      existing.focus()
    }
  })

  app.whenReady().then(() => {
    protocol.handle('markora-local', (request) => {
      try {
        const url = new URL(request.url)
        const filePath = url.searchParams.get('path')
        if (!filePath || !fs.existsSync(filePath)) {
          return new Response('Not Found', { status: 404 })
        }
        return net.fetch(pathToFileURL(filePath).toString())
      } catch {
        return new Response('Bad Request', { status: 400 })
      }
    })

    const settingsService = new SettingsService()
    themeService = new ThemeService()
    const documentService = new DocumentService()
    libraryService = new LibraryService()
    const quickOpenService = new QuickOpenService(libraryService)
    const imageService = new ImageService()
    const exportService = new ExportService()
    const winRegistry = new WindowsRegistryService()
    windowManager = new WindowManager(settingsService, themeService)

    let menuState: Record<string, boolean | string> = {}

    const handleMenuCommand = (win: BrowserWindow | null, command: string, payload?: unknown): void => {
      const targetWin = win || windowManager?.getPrimaryEditorWindow() || null
      if (command === 'file:new-window') {
        windowManager?.createEditorWindow()
        return
      }
      if (command === 'app:preferences') {
        if (targetWin && !targetWin.isDestroyed()) {
          targetWin.webContents.send('menu:command', 'app:preferences', typeof payload === 'string' ? payload : 'general')
        }
        return
      }
      if (command === 'theme:open-folder') {
        void themeService?.openThemesFolder()
        return
      }
      if (command === 'app:open-advanced') {
        void settingsService.openAdvancedConfig()
        return
      }
      if (command === 'theme:select' && typeof payload === 'string') {
        settingsService.update({ theme: payload })
        rebuildMenu()
        return
      }
      if (command === 'view:devtools' && targetWin) {
        if (targetWin.webContents.isDevToolsOpened()) targetWin.webContents.closeDevTools()
        else targetWin.webContents.openDevTools({ mode: 'detach' })
        return
      }
      if (targetWin && !targetWin.isDestroyed()) {
        targetWin.webContents.send('menu:command', command, payload)
      }
    }

    const rebuildMenu = (statePatch?: Record<string, boolean | string>): void => {
      if (statePatch) {
        menuState = { ...menuState, ...statePatch }
      }
      const menu = buildApplicationMenu({
        settings: settingsService.getAll(),
        themes: themeService?.listThemes() || [],
        menuState,
        onCommand: handleMenuCommand
      })
      Menu.setApplicationMenu(menu)
    }

    registerIpcHandlers({
      settings: settingsService,
      themes: themeService,
      documents: documentService,
      library: libraryService,
      quickOpen: quickOpenService,
      images: imageService,
      exporter: exportService,
      winRegistry,
      windows: windowManager,
      rebuildMenu
    })

    settingsService.onChange((updated) => {
      windowManager?.broadcast('settings:updated', updated)
      rebuildMenu()
    })

    themeService.onChange((themes) => {
      windowManager?.broadcast('themes:changed', themes)
      rebuildMenu()
    })

    nativeTheme.on('updated', () => {
      for (const win of windowManager?.getAllWindows() || []) {
        win.webContents.send('window:state-changed', {
          isMaximized: win.isMaximized(),
          isFullScreen: win.isFullScreen(),
          systemDarkMode: nativeTheme.shouldUseDarkColors
        })
      }
    })

    const cliTarget = extractTargetFromArgv(process.argv)
    windowManager.createEditorWindow({
      filePath: cliTarget.filePath,
      folderPath: cliTarget.folderPath
    })

    // Build native application menu after launching the BrowserWindow so renderer boot overlaps menu construction
    rebuildMenu()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        windowManager?.createEditorWindow()
      }
    })
  })

  app.on('window-all-closed', () => {
    themeService?.dispose()
    libraryService?.dispose()
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })
}
