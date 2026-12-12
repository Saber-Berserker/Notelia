import fs from 'node:fs'
import path from 'node:path'
import { app, shell } from 'electron'
import chokidar, { type FSWatcher } from 'chokidar'
import type { ThemeDescriptor } from '@shared/types'

const BUILTIN_THEME_META: Record<string, { name: string; isDark: boolean }> = {
  github: { name: 'Github', isDark: false },
  newsprint: { name: 'Newsprint', isDark: false },
  night: { name: 'Night', isDark: true },
  pixyll: { name: 'Pixyll', isDark: false },
  whitey: { name: 'Whitey', isDark: false }
}

function formatThemeDisplayName(id: string): string {
  if (BUILTIN_THEME_META[id]) return BUILTIN_THEME_META[id].name
  return id
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (m) => m.toUpperCase())
}

function detectDarkThemeFromCss(id: string, css: string): boolean {
  if (BUILTIN_THEME_META[id]) return BUILTIN_THEME_META[id].isDark
  if (/night|dark|dracula|monokai|obsidian|nord/i.test(id)) return true
  const bgMatch = css.match(/--bg-color\s*:\s*#([0-9a-fA-F]{3,6})/)
  if (bgMatch) {
    let hex = bgMatch[1]
    if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('')
    const r = parseInt(hex.slice(0, 2), 16)
    const g = parseInt(hex.slice(2, 4), 16)
    const b = parseInt(hex.slice(4, 6), 16)
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
    return luminance < 0.42
  }
  return false
}

export class ThemeService {
  private readonly userThemesDir: string
  private readonly builtInThemesDir: string
  private watcher: FSWatcher | null = null
  private cachedThemes: ThemeDescriptor[] | null = null
  private readonly listeners = new Set<(themes: ThemeDescriptor[]) => void>()

  constructor() {
    this.userThemesDir = path.join(app.getPath('userData'), 'themes')
    fs.mkdirSync(this.userThemesDir, { recursive: true })
    this.builtInThemesDir = this.resolveBuiltInThemesDir()
    // Defer filesystem watcher setup slightly so window creation is never stalled during startup
    setTimeout(() => this.startWatchingUserThemes(), 250)
  }

  private resolveBuiltInThemesDir(): string {
    const candidates = [
      path.join(process.resourcesPath || '', 'themes'),
      path.join(app.getAppPath(), 'src', 'renderer', 'themes'),
      path.resolve(__dirname, '../../src/renderer/themes'),
      path.resolve(process.cwd(), 'src/renderer/themes')
    ]
    for (const dir of candidates) {
      if (dir && fs.existsSync(dir)) return dir
    }
    return candidates[1]
  }

  getUserThemesDir(): string {
    return this.userThemesDir
  }

  private startWatchingUserThemes(): void {
    try {
      this.watcher = chokidar.watch(this.userThemesDir, {
        depth: 1,
        ignoreInitial: true
      })
      const emit = (): void => {
        this.cachedThemes = null
        const list = this.listThemes()
        for (const l of this.listeners) l(list)
      }
      this.watcher.on('add', emit)
      this.watcher.on('change', emit)
      this.watcher.on('unlink', emit)
    } catch {
      // Ignore watcher startup errors in restricted environments
    }
  }

  onChange(cb: (themes: ThemeDescriptor[]) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  listThemes(): ThemeDescriptor[] {
    if (this.cachedThemes) return this.cachedThemes
    const map = new Map<string, ThemeDescriptor>()

    const scanDir = (dir: string, isBuiltIn: boolean): void => {
      if (!fs.existsSync(dir)) return
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.css')) continue
        if (entry.name.toLowerCase().endsWith('.user.css')) continue
        const id = entry.name.slice(0, -4).toLowerCase()
        const cssPath = path.join(dir, entry.name)
        let css = ''
        try {
          css = fs.readFileSync(cssPath, 'utf8')
        } catch {
          css = ''
        }
        map.set(id, {
          id,
          name: formatThemeDisplayName(id),
          cssPath,
          isDark: detectDarkThemeFromCss(id, css),
          isBuiltIn
        })
      }
    }

    scanDir(this.builtInThemesDir, true)
    scanDir(this.userThemesDir, false)

    this.cachedThemes = Array.from(map.values()).sort((a, b) => {
      if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    return this.cachedThemes
  }

  readThemeCss(themeId: string): { themeCss: string; baseUserCss: string; themeUserCss: string } {
    const themes = this.listThemes()
    const normalized = themeId.toLowerCase()
    const target = themes.find((t) => t.id === normalized) || themes.find((t) => t.id === 'github') || themes[0]
    let themeCss = ''
    if (target && fs.existsSync(target.cssPath)) {
      themeCss = fs.readFileSync(target.cssPath, 'utf8')
    }
    const baseUserPath = path.join(this.userThemesDir, 'base.user.css')
    const themeUserPath = path.join(this.userThemesDir, `${target?.id || normalized}.user.css`)
    const baseUserCss = fs.existsSync(baseUserPath) ? fs.readFileSync(baseUserPath, 'utf8') : ''
    const themeUserCss = fs.existsSync(themeUserPath) ? fs.readFileSync(themeUserPath, 'utf8') : ''
    return { themeCss, baseUserCss, themeUserCss }
  }

  async openThemesFolder(): Promise<void> {
    fs.mkdirSync(this.userThemesDir, { recursive: true })
    await shell.openPath(this.userThemesDir)
  }

  dispose(): void {
    this.watcher?.close()
    this.watcher = null
  }
}
