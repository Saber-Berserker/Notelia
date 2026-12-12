import path from 'node:path'
import fs from 'node:fs'
import { app, BrowserWindow, nativeTheme } from 'electron'
import type { AppSettings, WindowBootstrap } from '@shared/types'
import type { SettingsService } from './settingsService'
import type { ThemeService } from './themeService'

export interface WindowLaunchOptions {
  filePath?: string | null
  folderPath?: string | null
  isPreferences?: boolean
  preferencesSection?: string
}

export interface WindowMeta {
  window: BrowserWindow
  initialFilePath: string | null
  initialFolderPath: string | null
  isPreferences: boolean
}

const THEME_BG_COLORS: Record<string, string> = {
  night: '#363b40',
  newsprint: '#f3f2ee',
  whitey: '#fcfcfc',
  github: '#ffffff',
  pixyll: '#ffffff'
}

export class WindowManager {
  private readonly windows = new Map<number, WindowMeta>()
  private readonly forceClosing = new Set<number>()
  private prefWindow: BrowserWindow | null = null
  private cachedIconPath: string | undefined | null = null

  constructor(
    private readonly settingsService: SettingsService,
    private readonly themeService: ThemeService
  ) {}

  private resolveIconPath(): string | undefined {
    if (this.cachedIconPath !== null) return this.cachedIconPath
    const candidates = [
      path.join(process.resourcesPath || '', 'icon.ico'),
      path.join(app.getAppPath(), 'build', 'icon.ico'),
      path.resolve(process.cwd(), 'build', 'icon.ico')
    ]
    for (const c of candidates) {
      if (c && fs.existsSync(c)) {
        this.cachedIconPath = c
        return c
      }
    }
    this.cachedIconPath = undefined
    return undefined
  }

  private getPreloadPath(): string {
    return path.join(__dirname, '../preload/index.js')
  }

  private getEffectiveThemeId(settings: AppSettings, systemDarkMode: boolean): string {
    if (settings.useSeparateDarkTheme && systemDarkMode) return settings.darkTheme
    return settings.theme
  }

  private buildSyncBootArgs(params: {
    settings: AppSettings
    initialFilePath: string | null
    initialFolderPath: string | null
  }): string[] {
    try {
      const systemDarkMode = nativeTheme.shouldUseDarkColors
      const effectiveThemeId = this.getEffectiveThemeId(params.settings, systemDarkMode)
      const cssBundle = this.themeService.readThemeCss(effectiveThemeId)
      const payload: WindowBootstrap = {
        windowId: 0,
        settings: params.settings,
        initialFilePath: params.initialFilePath,
        initialFolderPath: params.initialFolderPath,
        initialThemeCss: {
          themeId: effectiveThemeId,
          ...cssBundle
        },
        themes: this.themeService.listThemes(),
        isMaximized: false,
        isFullScreen: false,
        systemDarkMode,
        platform: process.platform,
        appVersion: app.getVersion(),
        pandocAvailable: false,
        pandocVersion: null,
        userThemesDir: this.themeService.getUserThemesDir(),
        advancedConfigPath: this.settingsService.getAdvancedConfigPath()
      }
      const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
      // Guard against Windows 32 KB command-line length limit when users have huge custom CSS
      if (b64.length < 22000) {
        return [`--markora-boot=${b64}`]
      }
      // Retry without CSS payload if CSS alone was large
      delete payload.initialThemeCss
      const compactB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
      if (compactB64.length < 22000) {
        return [`--markora-boot=${compactB64}`]
      }
    } catch {
      // Fallback cleanly to async IPC bootstrap
    }
    return []
  }

  private attachNavigationGuard(win: BrowserWindow): void {
    const devUrl = process.env.ELECTRON_RENDERER_URL || ''
    win.webContents.on('will-navigate', (evt, url) => {
      if (devUrl && url.startsWith(devUrl)) return
      try {
        const parsed = new URL(url)
        if (parsed.protocol === 'file:' && parsed.pathname.toLowerCase().endsWith('/renderer/index.html')) {
          return
        }
      } catch {
        // block malformed URLs
      }
      evt.preventDefault()
    })
  }

  private loadRendererUrl(win: BrowserWindow, query?: Record<string, string>): void {
    const rendererUrl = process.env.ELECTRON_RENDERER_URL
    const params = query ? `?${new URLSearchParams(query).toString()}` : ''
    if (rendererUrl) {
      win.loadURL(`${rendererUrl}${params}`)
    } else {
      win.loadFile(path.join(__dirname, '../renderer/index.html'), {
        query: query || {}
      })
    }
  }

  createEditorWindow(opts: WindowLaunchOptions = {}): BrowserWindow {
    const settings = this.settingsService.getAll()
    const isUnibody = settings.windowStyle === 'unibody'
    const systemDarkMode = nativeTheme.shouldUseDarkColors
    const effectiveThemeId = this.getEffectiveThemeId(settings, systemDarkMode).toLowerCase()

    let initialFilePath = opts.filePath ?? null
    let initialFolderPath = opts.folderPath ?? null

    if (!initialFilePath && !initialFolderPath) {
      if (settings.onLaunch === 'open-folder' && settings.customLaunchFolder && fs.existsSync(settings.customLaunchFolder)) {
        initialFolderPath = settings.customLaunchFolder
      } else if (
        (settings.onLaunch === 'restore-folders' || settings.onLaunch === 'restore-files-and-folders') &&
        settings.recentFolders.length > 0 &&
        fs.existsSync(settings.recentFolders[0])
      ) {
        initialFolderPath = settings.recentFolders[0]
      }
      if (
        settings.onLaunch === 'restore-files-and-folders' &&
        settings.recentFiles.length > 0 &&
        fs.existsSync(settings.recentFiles[0])
      ) {
        initialFilePath = settings.recentFiles[0]
      }
    }

    if (initialFilePath && !initialFolderPath) {
      initialFolderPath = path.dirname(initialFilePath)
    }

    const additionalArguments = this.buildSyncBootArgs({
      settings,
      initialFilePath,
      initialFolderPath
    })

    const win = new BrowserWindow({
      width: 1240,
      height: 820,
      minWidth: 680,
      minHeight: 480,
      frame: !isUnibody,
      titleBarStyle: isUnibody ? 'hidden' : 'default',
      autoHideMenuBar: isUnibody || settings.autoHideMenuBar,
      backgroundColor: THEME_BG_COLORS[effectiveThemeId] || (effectiveThemeId.includes('dark') ? '#363b40' : '#ffffff'),
      icon: this.resolveIconPath(),
      show: false,
      webPreferences: {
        preload: this.getPreloadPath(),
        additionalArguments,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: settings.spellCheckLang !== 'disabled'
      }
    })

    this.attachNavigationGuard(win)

    const meta: WindowMeta = {
      window: win,
      initialFilePath,
      initialFolderPath,
      isPreferences: false
    }
    this.windows.set(win.id, meta)

    win.once('ready-to-show', () => {
      if (settings.zoomFactor && settings.zoomFactor !== 1) {
        win.webContents.setZoomFactor(settings.zoomFactor)
      }
      if (settings.alwaysOnTop) {
        win.setAlwaysOnTop(true)
      }
      win.show()
    })

    const emitWindowState = (): void => {
      if (!win.isDestroyed()) {
        win.webContents.send('window:state-changed', {
          isMaximized: win.isMaximized(),
          isFullScreen: win.isFullScreen(),
          systemDarkMode: nativeTheme.shouldUseDarkColors
        })
      }
    }

    win.on('maximize', emitWindowState)
    win.on('unmaximize', emitWindowState)
    win.on('enter-full-screen', emitWindowState)
    win.on('leave-full-screen', emitWindowState)

    win.on('close', (evt) => {
      if (this.forceClosing.has(win.id)) return
      if (process.env.MARKORA_TEST_USER_DATA && !process.env.MARKORA_TEST_CLOSE_PROMPT) {
        return
      }
      evt.preventDefault()
      if (!win.isDestroyed()) {
        win.webContents.send('window:close-requested')
      }
    })

    win.on('closed', () => {
      this.forceClosing.delete(win.id)
      this.windows.delete(win.id)
    })

    this.loadRendererUrl(win)
    return win
  }

  openPreferencesWindow(section = 'files'): BrowserWindow {
    if (this.prefWindow && !this.prefWindow.isDestroyed()) {
      this.prefWindow.focus()
      this.prefWindow.webContents.send('menu:command', 'preferences:section', section)
      return this.prefWindow
    }
    const settings = this.settingsService.getAll()
    const additionalArguments = this.buildSyncBootArgs({
      settings,
      initialFilePath: null,
      initialFolderPath: null
    })
    const win = new BrowserWindow({
      width: 860,
      height: 620,
      minWidth: 720,
      minHeight: 500,
      title: 'Preferences — Notelia',
      autoHideMenuBar: true,
      backgroundColor: settings.theme === 'night' ? '#2e3033' : '#f8f9fa',
      icon: this.resolveIconPath(),
      webPreferences: {
        preload: this.getPreloadPath(),
        additionalArguments,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    this.attachNavigationGuard(win)
    this.prefWindow = win
    this.windows.set(win.id, {
      window: win,
      initialFilePath: null,
      initialFolderPath: null,
      isPreferences: true
    })
    win.on('closed', () => {
      this.windows.delete(win.id)
      this.prefWindow = null
    })
    this.loadRendererUrl(win, { mode: 'preferences', section })
    return win
  }

  allowWindowClose(windowId: number): void {
    const meta = this.windows.get(windowId)
    if (!meta || meta.window.isDestroyed()) return
    this.forceClosing.add(windowId)
    meta.window.close()
  }

  getMeta(windowId: number): WindowMeta | undefined {
    return this.windows.get(windowId)
  }

  getAllWindows(): BrowserWindow[] {
    return Array.from(this.windows.values())
      .map((m) => m.window)
      .filter((w) => !w.isDestroyed())
  }

  getPrimaryEditorWindow(): BrowserWindow | null {
    for (const meta of this.windows.values()) {
      if (!meta.isPreferences && !meta.window.isDestroyed()) return meta.window
    }
    return null
  }

  broadcast(channel: string, ...args: unknown[]): void {
    for (const win of this.getAllWindows()) {
      win.webContents.send(channel, ...args)
    }
  }
}
