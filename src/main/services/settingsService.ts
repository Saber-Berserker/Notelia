import fs from 'node:fs'
import path from 'node:path'
import { app, shell } from 'electron'
import Hjson from 'hjson'
import { CURRENT_SETTINGS_SCHEMA_VERSION, DEFAULT_EXPORT_PROFILES, DEFAULT_SETTINGS } from '@shared/defaults'
import type { AppSettings } from '@shared/types'

/**
 * Pure one-time settings migration helper:
 * - pre-v2 -> v2: upgrades legacy enableTabs: false default to IDEA-style tabs ON
 * - pre-v3 -> v3: upgrades lineWiseCopyCut default to false (no-op on empty selection)
 * Once on CURRENT_SETTINGS_SCHEMA_VERSION, respects all subsequent user toggles in Preferences.
 */
export function migratePersistedSettings(
  saved: Partial<AppSettings>,
  merged: AppSettings
): { settings: AppSettings; migrated: boolean } {
  const prevVersion = typeof saved.settingsSchemaVersion === 'number' ? saved.settingsSchemaVersion : 0
  if (prevVersion >= CURRENT_SETTINGS_SCHEMA_VERSION) {
    return { settings: merged, migrated: false }
  }
  const next: AppSettings = {
    ...merged,
    ...(prevVersion < 2 ? { enableTabs: true } : {}),
    ...(prevVersion < 3 ? { lineWiseCopyCut: false } : {}),
    settingsSchemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION
  }
  return { settings: next, migrated: true }
}

const DEFAULT_CONF_USER_TEMPLATE = `/** Notelia Advanced Settings (conf.user.json) */
{
  "defaultFontFamily": {
    "standard": null,
    "serif": null,
    "sansSerif": null,
    "monospace": null
  },
  "autoHideMenuBar": false,

  // Search services shown in editor context menu (%s is replaced with selected text)
  "searchService": [
    ["Search with Google", "https://google.com/search?q=%s"]
  ],

  // Custom key bindings overriding defaults, e.g. { "Always on Top": "Ctrl+Shift+P" }
  "keyBinding": {
  },

  "maxFetchCountOnFileList": 500
}
`

export class SettingsService {
  private settings: AppSettings
  private readonly settingsPath: string
  private readonly advancedConfigPath: string
  private readonly listeners = new Set<(settings: AppSettings) => void>()

  constructor() {
    const userData = app.getPath('userData')
    fs.mkdirSync(userData, { recursive: true })
    this.settingsPath = path.join(userData, 'settings.json')
    this.advancedConfigPath = path.join(userData, 'conf.user.json')
    this.ensureAdvancedConfigFile()
    const { settings, migrated } = this.loadFromDisk()
    this.settings = settings
    if (migrated) {
      this.saveToDisk()
    }
  }

  getAdvancedConfigPath(): string {
    return this.advancedConfigPath
  }

  private ensureAdvancedConfigFile(): void {
    if (!fs.existsSync(this.advancedConfigPath)) {
      fs.writeFileSync(this.advancedConfigPath, DEFAULT_CONF_USER_TEMPLATE, 'utf8')
    }
  }

  private loadAdvancedOverrides(): Partial<AppSettings> {
    try {
      if (!fs.existsSync(this.advancedConfigPath)) return {}
      const raw = fs.readFileSync(this.advancedConfigPath, 'utf8')
      const parsed = Hjson.parse(raw) as Record<string, unknown>
      const overrides: Partial<AppSettings> = {}
      if (parsed.defaultFontFamily && typeof parsed.defaultFontFamily === 'object') {
        overrides.defaultFontFamily = {
          ...DEFAULT_SETTINGS.defaultFontFamily,
          ...(parsed.defaultFontFamily as AppSettings['defaultFontFamily'])
        }
      }
      if (typeof parsed.autoHideMenuBar === 'boolean') {
        overrides.autoHideMenuBar = parsed.autoHideMenuBar
      }
      if (Array.isArray(parsed.searchService)) {
        overrides.searchService = parsed.searchService
          .filter((item): item is [string, string] => Array.isArray(item) && item.length >= 2)
          .map(([caption, url]) => ({ caption: String(caption), url: String(url) }))
      }
      if (parsed.keyBinding && typeof parsed.keyBinding === 'object') {
        const kb: Record<string, string> = {}
        for (const [k, v] of Object.entries(parsed.keyBinding as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim()) kb[k] = v.trim()
        }
        overrides.keyBinding = kb
      }
      if (typeof parsed.maxFetchCountOnFileList === 'number' && parsed.maxFetchCountOnFileList > 0) {
        overrides.maxFetchCountOnFileList = parsed.maxFetchCountOnFileList
      }
      return overrides
    } catch {
      return {}
    }
  }

  private loadFromDisk(): { settings: AppSettings; migrated: boolean } {
    let saved: Partial<AppSettings> = {}
    let hadFile = false
    try {
      if (fs.existsSync(this.settingsPath)) {
        hadFile = true
        saved = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8')) as Partial<AppSettings>
      }
    } catch {
      saved = {}
    }
    const adv = this.loadAdvancedOverrides()
    const merged: AppSettings = {
      ...DEFAULT_SETTINGS,
      ...saved,
      ...adv,
      defaultFontFamily: {
        ...DEFAULT_SETTINGS.defaultFontFamily,
        ...(saved.defaultFontFamily || {}),
        ...(adv.defaultFontFamily || {})
      },
      exportProfiles:
        Array.isArray(saved.exportProfiles) && saved.exportProfiles.length > 0
          ? saved.exportProfiles
          : DEFAULT_EXPORT_PROFILES
    }
    if (!hadFile) {
      return { settings: { ...merged, settingsSchemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION }, migrated: false }
    }
    return migratePersistedSettings(saved, merged)
  }

  getAll(): AppSettings {
    return { ...this.settings }
  }

  update(patch: Partial<AppSettings>): AppSettings {
    this.settings = {
      ...this.settings,
      ...patch,
      defaultFontFamily: patch.defaultFontFamily
        ? { ...this.settings.defaultFontFamily, ...patch.defaultFontFamily }
        : this.settings.defaultFontFamily
    }
    this.saveToDisk()
    this.notify()
    return this.getAll()
  }

  addRecentFile(filePath: string): void {
    if (!this.settings.recordRecentFiles || !filePath) return
    const next = [filePath, ...this.settings.recentFiles.filter((p) => p !== filePath)].slice(0, 30)
    this.update({ recentFiles: next })
  }

  addRecentFolder(folderPath: string): void {
    if (!this.settings.recordRecentFiles || !folderPath) return
    const next = [folderPath, ...this.settings.recentFolders.filter((p) => p !== folderPath)].slice(0, 20)
    this.update({ recentFolders: next })
  }

  async openAdvancedConfig(): Promise<void> {
    this.ensureAdvancedConfigFile()
    await shell.openPath(this.advancedConfigPath)
  }

  resetAdvancedConfig(): AppSettings {
    fs.writeFileSync(this.advancedConfigPath, DEFAULT_CONF_USER_TEMPLATE, 'utf8')
    this.settings = this.loadFromDisk().settings
    this.saveToDisk()
    this.notify()
    return this.getAll()
  }

  reloadAdvancedConfig(): AppSettings {
    const adv = this.loadAdvancedOverrides()
    this.settings = { ...this.settings, ...adv }
    this.notify()
    return this.getAll()
  }

  onChange(listener: (settings: AppSettings) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify(): void {
    const snapshot = this.getAll()
    for (const listener of this.listeners) {
      listener(snapshot)
    }
  }

  private saveToDisk(): void {
    try {
      const tmp = `${this.settingsPath}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(this.settings, null, 2), 'utf8')
      fs.renameSync(tmp, this.settingsPath)
    } catch {
      fs.writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2), 'utf8')
    }
  }
}
