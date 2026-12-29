import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FilePlus, FileText, Folder, FolderOpen } from 'lucide-react'
import { DEFAULT_SETTINGS, SUPPORTED_IMPORT_EXTENSIONS } from '@shared/defaults'
import { t } from '@shared/i18n'
import { matchesKeyboardEvent, mergeKeyBindings } from '@shared/shortcuts'
import { buildQuickMenuTemplate } from '@shared/quickMenus'
import {
  classifyFileKind,
  collectInvolvedDriveRoots,
  computeTabDisplayPrefix,
  computeWorkspaceCoveragePlan,
  extractDriveRoot,
  getParentDir,
  isPathInsideFolder,
  listAncestorDirsBetween,
  mergeWorkspaceFolders,
  normalizeFsPath,
  resolveTabWorkspaceMeta
} from '@shared/workspacePaths'
import type {
  AppSettings,
  ContextMenuAnchor,
  DraftEntry,
  FileTreeNode,
  LineEnding,
  OutlineItem,
  SidebarFileKind,
  SidebarTab,
  ThemeDescriptor,
  WordCountStats,
  WorkspaceViewMode
} from '@shared/types'
import { MarkoraEditor, type MarkoraEditorHandle } from './editor/MarkoraEditor'
import { TitleBar } from './chrome/TitleBar'
import { TabBar } from './chrome/TabBar'
import { MegaMenu, type MegaMenuSection } from './chrome/MegaMenu'
import {
  DropDecisionDialog,
  type DropDecisionResult,
  type DropDecisionState
} from './chrome/DropDecisionDialog'
import { FooterBar } from './chrome/FooterBar'
import { EditorToolbar } from './chrome/EditorToolbar'
import { Sidebar, dirCacheKey, dirKey } from './sidebar/Sidebar'
import { FindReplacePanel } from './panels/FindReplacePanel'
import { GlobalSearchModal } from './panels/GlobalSearchModal'
import { QuickOpenModal } from './panels/QuickOpenModal'
import { DraftRecoveryDialog, InsertTableDialog, TextPromptDialog } from './panels/EditorModals'

const PreferencesView = React.lazy(() =>
  import('./settings/PreferencesView').then((m) => ({ default: m.PreferencesView }))
)
const FilePreviewPane = React.lazy(() =>
  import('./panels/FilePreviewPane').then((m) => ({ default: m.FilePreviewPane }))
)

const IMAGE_DROP_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif'])

function applyThemeStyleTags(cssBundle: { themeCss: string; baseUserCss: string; themeUserCss: string }): void {
  const ensureStyleTag = (id: string): HTMLStyleElement => {
    let el = document.getElementById(id) as HTMLStyleElement | null
    if (!el) {
      el = document.createElement('style')
      el.id = id
    }
    document.head.appendChild(el)
    return el
  }
  ensureStyleTag('theme_css').textContent = cssBundle.themeCss
  ensureStyleTag('base_user_css').textContent = cssBundle.baseUserCss
  ensureStyleTag('theme_user_css').textContent = cssBundle.themeUserCss
}

interface OpenTab {
  id: string
  tabKind?: SidebarFileKind
  filePath: string | null
  title: string
  content: string
  encoding: string
  lineEnding: LineEnding
  dirty: boolean
  lastModifiedMs: number | null
  externallyModified?: boolean
  isReadonly: boolean
  fileSize?: number
  previewTruncated?: boolean
}

function makeUntitledTab(settings: AppSettings): OpenTab {
  return {
    id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    tabKind: 'markdown',
    filePath: null,
    title: `${t(settings.locale, 'untitled')}${settings.defaultExtension || '.md'}`,
    content: '',
    encoding: 'utf-8',
    lineEnding: settings.preferCRLF ? 'crlf' : 'lf',
    dirty: false,
    lastModifiedMs: null,
    isReadonly: false
  }
}

export const App: React.FC = () => {
  const urlParams = useMemo(() => new URLSearchParams(window.location.search), [])
  const isPreferencesMode = urlParams.get('mode') === 'preferences'
  const syncBoot = useMemo(() => window.markoraApi.window.getSyncBootstrap?.() ?? null, [])
  const initialSettings = syncBoot?.settings ?? DEFAULT_SETTINGS
  const initialUntitled = useMemo(() => makeUntitledTab(initialSettings), [initialSettings])

  const [prefSection, setPrefSection] = useState(urlParams.get('section') || 'general')
  const [settings, setSettings] = useState<AppSettings>(initialSettings)
  const [themes, setThemes] = useState<ThemeDescriptor[]>(syncBoot?.themes ?? [])
  const [appVersion, setAppVersion] = useState(syncBoot?.appVersion ?? '1.0.0')
  const [pandocInfo, setPandocInfo] = useState<{ available: boolean; version: string | null }>({
    available: false,
    version: null
  })
  const [isMaximized, setIsMaximized] = useState(syncBoot?.isMaximized ?? false)
  const [systemDarkMode, setSystemDarkMode] = useState(syncBoot?.systemDarkMode ?? false)
  // Render immediately on frame 0 when syncBoot is present and no external file needs blocking disk read first
  const [ready, setReady] = useState(() => Boolean(syncBoot && (isPreferencesMode || !syncBoot.initialFilePath)))

  // Editor & Multi-Root Workspace state
  const [tabs, setTabs] = useState<OpenTab[]>(() => [initialUntitled])
  const [activeTabId, setActiveTabId] = useState<string>(() => initialUntitled.id)
  const [workspaceFolders, setWorkspaceFolders] = useState<string[]>(() =>
    syncBoot?.initialFolderPath ? [normalizeFsPath(syncBoot.initialFolderPath)] : []
  )
  const [showAllDrives, setShowAllDrives] = useState(false)
  const [systemDrives, setSystemDrives] = useState<string[]>([])
  const [dirChildrenMap, setDirChildrenMap] = useState<Record<string, FileTreeNode[]>>({})
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({})
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({})
  const [collapsedRoots, setCollapsedRoots] = useState<Record<string, boolean>>({})
  const [locatedFilePath, setLocatedFilePath] = useState<string | null>(null)
  const [flatFiles, setFlatFiles] = useState<FileTreeNode[]>([])
  const folderPath = workspaceFolders[0] ?? null
  const workspaceViewMode: WorkspaceViewMode = settings.workspaceViewMode || 'project'
  const workspaceFoldersRef = useRef<string[]>(workspaceFolders)
  workspaceFoldersRef.current = workspaceFolders
  const workspaceViewModeRef = useRef<WorkspaceViewMode>(workspaceViewMode)
  workspaceViewModeRef.current = workspaceViewMode
  const expandedDirPathsRef = useRef<Map<string, { mode: WorkspaceViewMode; path: string }>>(new Map())
  const [outline, setOutline] = useState<OutlineItem[]>([])
  const [stats, setStats] = useState<WordCountStats>({
    words: 0,
    characters: 0,
    charactersNoSpaces: 0,
    lines: 1,
    minutes: 1,
    selectionWords: 0,
    selectionCharacters: 0
  })

  // UI overlays
  const [sourceMode, setSourceMode] = useState(false)
  const [megaMenuOpen, setMegaMenuOpen] = useState(false)
  const [megaMenuSection, setMegaMenuSection] = useState<MegaMenuSection>('open')
  const [findOpen, setFindOpen] = useState(false)
  const [replaceMode, setReplaceMode] = useState(false)
  const [findFocusTrigger, setFindFocusTrigger] = useState(0)
  const [findInitialQuery, setFindInitialQuery] = useState<string | undefined>(undefined)
  const [activeHeadingIndex, setActiveHeadingIndex] = useState(-1)
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false)
  const [quickOpenVisible, setQuickOpenVisible] = useState(false)
  const [tableDialogOpen, setTableDialogOpen] = useState(false)
  const [promptConfig, setPromptConfig] = useState<{
    open: boolean
    title: string
    placeholder?: string
    initialValue?: string
    onConfirm: (val: string) => void
  }>({ open: false, title: '', onConfirm: () => undefined })
  const [pendingDrafts, setPendingDrafts] = useState<DraftEntry[]>([])
  const [toastMsg, setToastMsg] = useState<string | null>(null)
  const [dragOverlayActive, setDragOverlayActive] = useState(false)
  const [dropDecision, setDropDecision] = useState<DropDecisionState | null>(null)

  const editorRef = useRef<MarkoraEditorHandle | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const locatedTimerRef = useRef<number | null>(null)
  const pandocCheckedRef = useRef<boolean>(false)
  const initialThemeAppliedRef = useRef<string | null>(null)
  const dragDepthRef = useRef<number>(0)
  const closingGuardRef = useRef<boolean>(false)
  const dropDecisionResolverRef = useRef<((res: DropDecisionResult) => void) | null>(null)
  const tabsRef = useRef<OpenTab[]>(tabs)
  const activeTabIdRef = useRef<string>(activeTabId)
  activeTabIdRef.current = activeTabId
  const activeTab = useMemo(() => tabs.find((tb) => tb.id === activeTabId) || tabs[0] || null, [tabs, activeTabId])
  tabsRef.current = tabs

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg)
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2600)
  }, [])

  const effectiveThemeId = useMemo(() => {
    if (settings.useSeparateDarkTheme && systemDarkMode) return settings.darkTheme
    return settings.theme
  }, [settings.theme, settings.darkTheme, settings.useSeparateDarkTheme, systemDarkMode])

  const isDarkTheme = useMemo(() => {
    const found = themes.find((th) => th.id.toLowerCase() === effectiveThemeId.toLowerCase())
    if (found) return found.isDark
    return /night|dark/i.test(effectiveThemeId)
  }, [themes, effectiveThemeId])

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }))
    void window.markoraApi.settings.update(patch)
  }, [])

  // Load immediate 1-level children of a single directory asynchronously (never freezes on huge repos / drive roots)
  const loadDirChildren = useCallback(async (dirPath: string, mode: WorkspaceViewMode): Promise<FileTreeNode[]> => {
    const cacheKey = dirCacheKey(mode, dirPath)
    setLoadingDirs((prev) => ({ ...prev, [cacheKey]: true }))
    try {
      const children = await window.markoraApi.library.listDirectoryChildren(dirPath, mode)
      setDirChildrenMap((prev) => ({ ...prev, [cacheKey]: children }))
      return children
    } catch {
      return []
    } finally {
      setLoadingDirs((prev) => ({ ...prev, [cacheKey]: false }))
    }
  }, [])

  const syncFolderWatchers = useCallback((roots: string[]) => {
    const watchTargets = [
      ...roots,
      ...Array.from(expandedDirPathsRef.current.values()).map((entry) => entry.path)
    ]
    void window.markoraApi.library.watchFolder(watchTargets.length > 0 ? watchTargets : null)
  }, [])

  const refreshWorkspaceListing = useCallback(
    async (
      targetFolders: string[],
      opts?: { includeFlat?: boolean; mode?: WorkspaceViewMode }
    ) => {
      const mode = opts?.mode ?? workspaceViewModeRef.current
      const dirsToRefresh = new Map<string, string>()

      // In Project mode, load top-level children of all mounted workspace roots.
      // In Directory mode, drive roots start collapsed and load lazily only when expanded!
      if (mode === 'project') {
        for (const root of targetFolders) {
          dirsToRefresh.set(dirCacheKey('project', root), root)
        }
      }
      for (const [k, entry] of expandedDirPathsRef.current.entries()) {
        if (entry.mode === mode) {
          dirsToRefresh.set(k, entry.path)
        }
      }

      if (dirsToRefresh.size === 0) {
        if (targetFolders.length === 0 && mode === 'project') {
          setDirChildrenMap({})
          setFlatFiles([])
        }
        return
      }

      await Promise.all(Array.from(dirsToRefresh.values()).map((dir) => loadDirChildren(dir, mode)))

      // Only compute flat file list when actually viewing Articles/Flat mode!
      if (opts?.includeFlat && targetFolders.length > 0) {
        const flat = await window.markoraApi.library.listFolderFlat(targetFolders)
        setFlatFiles(flat)
      }
    },
    [loadDirChildren]
  )

  const handleToggleDirExpand = useCallback(
    (dirPath: string) => {
      const mode = workspaceViewModeRef.current
      const cacheKey = dirCacheKey(mode, dirPath)
      setExpandedDirs((prev) => {
        const nextOpen = !prev[cacheKey]
        if (nextOpen) {
          expandedDirPathsRef.current.set(cacheKey, { mode, path: dirPath })
          void loadDirChildren(dirPath, mode)
        } else {
          expandedDirPathsRef.current.delete(cacheKey)
        }
        syncFolderWatchers(workspaceFoldersRef.current)
        return { ...prev, [cacheKey]: nextOpen }
      })
    },
    [loadDirChildren, syncFolderWatchers]
  )

  const ensureSystemDrivesLoaded = useCallback(() => {
    void window.markoraApi.library.listSystemDrives().then((drives) => {
      setSystemDrives(drives)
    })
  }, [])

  const handleChangeWorkspaceViewMode = useCallback(
    (mode: WorkspaceViewMode) => {
      updateSettings({ workspaceViewMode: mode })
      if (mode === 'directory') {
        ensureSystemDrivesLoaded()
      }
      void refreshWorkspaceListing(workspaceFoldersRef.current, {
        includeFlat: !settings.useTreeStyle,
        mode
      })
    },
    [ensureSystemDrivesLoaded, refreshWorkspaceListing, settings.useTreeStyle, updateSettings]
  )

  const handleToggleShowAllDrives = useCallback(() => {
    setShowAllDrives((prev) => {
      const next = !prev
      if (next) ensureSystemDrivesLoaded()
      return next
    })
  }, [ensureSystemDrivesLoaded])

  // Apply pre-injected theme CSS synchronously before first paint (Typora --tyopt pattern)
  useLayoutEffect(() => {
    if (syncBoot?.initialThemeCss && initialThemeAppliedRef.current === null) {
      applyThemeStyleTags(syncBoot.initialThemeCss)
      initialThemeAppliedRef.current = syncBoot.initialThemeCss.themeId.toLowerCase()
    }
  }, [syncBoot])

  // Bootstrap / async workspace hydration from Electron main process
  useEffect(() => {
    let mounted = true
    const hydrateFromBoot = async (boot: NonNullable<typeof syncBoot>): Promise<void> => {
      if (!mounted) return
      setSettings(boot.settings)
      setThemes(boot.themes)
      setIsMaximized(boot.isMaximized)
      setSystemDarkMode(boot.systemDarkMode)
      setAppVersion(boot.appVersion)
      if (boot.initialThemeCss && initialThemeAppliedRef.current !== boot.initialThemeCss.themeId.toLowerCase()) {
        applyThemeStyleTags(boot.initialThemeCss)
        initialThemeAppliedRef.current = boot.initialThemeCss.themeId.toLowerCase()
      }

      if (!isPreferencesMode) {
        if (boot.initialFolderPath) {
          const normRoot = normalizeFsPath(boot.initialFolderPath)
          setWorkspaceFolders([normRoot])
          syncFolderWatchers([normRoot])
          void refreshWorkspaceListing([normRoot], {
            includeFlat: !boot.settings.useTreeStyle,
            mode: boot.settings.workspaceViewMode || 'project'
          })
        }
        if (boot.initialFilePath) {
          try {
            const loaded = await window.markoraApi.document.readFile(boot.initialFilePath)
            if (!mounted) return
            const firstTab: OpenTab = { ...loaded }
            setTabs([firstTab])
            setActiveTabId(firstTab.id)
          } catch {
            if (!mounted) return
            const untitled = makeUntitledTab(boot.settings)
            setTabs([untitled])
            setActiveTabId(untitled.id)
          }
        } else if (boot.settings.recoverUnsavedDrafts) {
          // Check crash-recovery drafts asynchronously after initial paint so startup is never blocked
          window.setTimeout(() => {
            if (!mounted) return
            void window.markoraApi.document.listDrafts().then((drafts) => {
              if (drafts.length > 0 && mounted) setPendingDrafts(drafts)
            })
          }, 120)
        }
      }
      if (mounted) setReady(true)
    }

    if (syncBoot) {
      void hydrateFromBoot(syncBoot)
    } else {
      void window.markoraApi.window.getBootstrap().then((boot) => hydrateFromBoot(boot))
    }

    const unsubSettings = window.markoraApi.settings.onUpdated((next) => setSettings(next))
    const unsubThemes = window.markoraApi.themes.onChanged((next) => setThemes(next))
    const unsubState = window.markoraApi.window.onStateChanged((st) => {
      setIsMaximized(st.isMaximized)
      setSystemDarkMode(st.systemDarkMode)
    })

    return () => {
      mounted = false
      unsubSettings()
      unsubThemes()
      unsubState()
    }
  }, [isPreferencesMode, refreshWorkspaceListing, syncBoot, syncFolderWatchers])

  // Lazy Pandoc detection: only run when Preferences window or Export MegaMenu is opened (never during cold startup)
  useEffect(() => {
    if (pandocCheckedRef.current) return
    if (!isPreferencesMode && !megaMenuOpen) return
    pandocCheckedRef.current = true
    void window.markoraApi.export.detectPandoc(settings.pandocPath).then((res) => {
      setPandocInfo({ available: res.available, version: res.version })
    })
  }, [isPreferencesMode, megaMenuOpen, settings.pandocPath])

  // Watch folder live refreshes (debounced shallow watchers in main process)
  useEffect(() => {
    if (isPreferencesMode || workspaceFolders.length === 0) return
    const unsub = window.markoraApi.library.onFolderChanged(() => {
      void refreshWorkspaceListing(workspaceFoldersRef.current, { includeFlat: !settings.useTreeStyle })
    })
    return unsub
  }, [isPreferencesMode, refreshWorkspaceListing, settings.useTreeStyle, workspaceFolders.length])

  // Refresh listing when workspace roots, view mode/style, sort, or glob rules change
  useEffect(() => {
    if (isPreferencesMode) return
    if (workspaceViewMode === 'directory') {
      ensureSystemDrivesLoaded()
    }
    if (workspaceFolders.length > 0 || workspaceViewMode === 'directory') {
      void refreshWorkspaceListing(workspaceFolders, {
        includeFlat: !settings.useTreeStyle,
        mode: workspaceViewMode
      })
    }
  }, [
    workspaceFolders,
    workspaceViewMode,
    isPreferencesMode,
    ensureSystemDrivesLoaded,
    refreshWorkspaceListing,
    settings.useTreeStyle,
    settings.treeSortType,
    settings.treeSortDir,
    settings.treeNoGroup,
    settings.listSortType,
    settings.listSortDir,
    settings.showHiddenFiles,
    settings.fileTreeCustomPatterns
  ])

  // Apply Typora-compatible theme CSS + user CSS overrides at end of <head> so they always override base.css
  useEffect(() => {
    const normalized = effectiveThemeId.toLowerCase()
    if (initialThemeAppliedRef.current === normalized) {
      initialThemeAppliedRef.current = '__hydrated__'
      return
    }
    void window.markoraApi.themes.readCss(effectiveThemeId).then((bundle) => {
      applyThemeStyleTags(bundle)
    })
  }, [effectiveThemeId, themes])

  // Apply dynamic body classes & custom font size / family overrides
  useEffect(() => {
    document.body.classList.toggle('on-focus-mode', settings.isFocusMode)
    document.body.classList.toggle('ty-on-typewriter-mode', settings.isTypeWriterMode)
    document.body.classList.toggle('typora-sourceview-on', sourceMode)
    document.body.classList.toggle('indent-first-line', settings.indentFirstLine)
    document.body.classList.toggle('classic-window', settings.windowStyle === 'classic')

    const dynEl = document.getElementById('dynamic_font_css')
    if (dynEl) {
      const rules: string[] = []
      if (settings.useCustomFontSize) {
        rules.push(`#write { font-size: ${settings.customFontSize}px !important; }`)
      }
      if (settings.defaultFontFamily.standard) {
        rules.push(`#write { font-family: ${settings.defaultFontFamily.standard}; }`)
      }
      if (settings.defaultFontFamily.monospace) {
        rules.push(`:root { --monospace: ${settings.defaultFontFamily.monospace}; }`)
      }
      dynEl.textContent = rules.join('\n')
    }
  }, [
    settings.isFocusMode,
    settings.isTypeWriterMode,
    settings.indentFirstLine,
    settings.windowStyle,
    settings.useCustomFontSize,
    settings.customFontSize,
    settings.defaultFontFamily,
    sourceMode
  ])

  // Sync window title & menu check states
  useEffect(() => {
    if (isPreferencesMode) return
    if (activeTab) {
      void window.markoraApi.window.setTitle(`${activeTab.dirty ? '● ' : ''}${activeTab.title} — Notelia`)
    } else {
      void window.markoraApi.window.setTitle('Notelia')
    }
    void window.markoraApi.system.updateMenuState({
      showSidebar: settings.showSidebar,
      sourceMode,
      focusMode: settings.isFocusMode,
      typewriterMode: settings.isTypeWriterMode,
      readonlyMode: settings.readonlyMode,
      alwaysOnTop: settings.alwaysOnTop,
      lineEnding: activeTab?.lineEnding ?? (settings.preferCRLF ? 'crlf' : 'lf')
    })
  }, [
    isPreferencesMode,
    activeTab,
    settings.showSidebar,
    settings.isFocusMode,
    settings.isTypeWriterMode,
    settings.readonlyMode,
    settings.alwaysOnTop,
    settings.preferCRLF,
    sourceMode
  ])

  // Save any specific tab (supports silent auto-save without noisy toast)
  const saveTab = useCallback(
    async (tab: OpenTab, opts?: { forceSaveAs?: boolean; silent?: boolean }): Promise<boolean> => {
      if (tab.tabKind && tab.tabKind !== 'markdown') return true
      const forceSaveAs = Boolean(opts?.forceSaveAs)
      const silent = Boolean(opts?.silent)
      const isActive = activeTab?.id === tab.id
      const content = isActive && editorRef.current ? editorRef.current.getMarkdown() : tab.content

      if (silent && !tab.filePath) {
        return false
      }

      const res = forceSaveAs
        ? await window.markoraApi.document.saveAsDialog({
            suggestedName: tab.filePath || tab.title,
            content,
            encoding: tab.encoding,
            lineEnding: tab.lineEnding,
            preferFinalNewline: settings.preferFinalNewline
          })
        : await window.markoraApi.document.saveFile({
            filePath: tab.filePath,
            content,
            encoding: tab.encoding,
            lineEnding: tab.lineEnding,
            preferFinalNewline: settings.preferFinalNewline
          })

      if (res.ok && res.filePath) {
        const newTitle = res.filePath.split(/[\\/]/).pop() || tab.title
        setTabs((prev) =>
          prev.map((tb) =>
            tb.id === tab.id
              ? {
                  ...tb,
                  filePath: res.filePath!,
                  title: newTitle,
                  content,
                  dirty: false,
                  lastModifiedMs: res.lastModifiedMs ?? Date.now()
                }
              : tb
          )
        )
        void window.markoraApi.document.clearDraft(tab.id)
        if (workspaceFoldersRef.current.length === 0) {
          const dir = getParentDir(res.filePath)
          if (dir) {
            setWorkspaceFolders([dir])
            syncFolderWatchers([dir])
            void refreshWorkspaceListing([dir], { includeFlat: !settings.useTreeStyle })
          }
        } else if (!silent) {
          void refreshWorkspaceListing(workspaceFoldersRef.current, { includeFlat: !settings.useTreeStyle })
        }
        if (!silent) {
          showToast(`${t(settings.locale, 'saved')}: ${newTitle}`)
        }
        return true
      }
      if (!silent && !res.canceled && res.error) showToast(res.error)
      return false
    },
    [
      activeTab?.id,
      refreshWorkspaceListing,
      settings.locale,
      settings.preferFinalNewline,
      settings.useTreeStyle,
      showToast,
      syncFolderWatchers
    ]
  )

  // Save current active document
  const saveActiveTab = useCallback(
    async (forceSaveAs = false): Promise<boolean> => {
      if (!activeTab) return false
      return saveTab(activeTab, { forceSaveAs, silent: false })
    },
    [activeTab, saveTab]
  )

  // Open a file path into current tab or new IDEA-style tab
  const openFilePath = useCallback(
    async (
      filePath: string,
      encoding?: string,
      opts?: { forceNewTab?: boolean; skipAutoFolder?: boolean }
    ): Promise<void> => {
      try {
        if ((settings.saveFileOnSwitch || settings.enableAutoSave) && activeTab?.dirty && activeTab.filePath) {
          await saveTab(activeTab, { silent: true })
        }
        const curTabs = tabsRef.current
        const existing = curTabs.find((tb) => tb.filePath?.toLowerCase() === filePath.toLowerCase())
        if (existing && !encoding) {
          setActiveTabId(existing.id)
          return
        }
        const fileName = filePath.split(/[\\/]/).pop() || filePath
        const detectedKind = classifyFileKind(fileName)
        let loadedTab: OpenTab
        if (detectedKind === 'markdown') {
          const payload = await window.markoraApi.document.readFile(filePath, encoding)
          loadedTab = { ...payload, tabKind: 'markdown' }
        } else {
          const preview = await window.markoraApi.document.readFilePreview(filePath)
          if (!preview.ok) {
            showToast(preview.error || `Cannot open ${fileName}`)
            return
          }
          loadedTab = {
            id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            tabKind: preview.kind,
            filePath,
            title: fileName,
            content: preview.content || '',
            encoding: 'utf-8',
            lineEnding: 'lf',
            dirty: false,
            lastModifiedMs: null,
            isReadonly: true,
            fileSize: preview.size,
            previewTruncated: preview.truncated
          }
        }
        if (settings.enableTabs || opts?.forceNewTab) {
          setTabs((prev) => {
            if (prev.length === 0) return [loadedTab]
            if (
              prev.length === 1 &&
              (!prev[0].tabKind || prev[0].tabKind === 'markdown') &&
              !prev[0].filePath &&
              !prev[0].dirty &&
              !prev[0].content.trim()
            ) {
              return [loadedTab]
            }
            return [...prev.filter((tb) => tb.filePath?.toLowerCase() !== filePath.toLowerCase()), loadedTab]
          })
          setActiveTabId(loadedTab.id)
        } else {
          setTabs([loadedTab])
          setActiveTabId(loadedTab.id)
        }
        if (!opts?.skipAutoFolder) {
          const dir = getParentDir(filePath)
          const curRoots = workspaceFoldersRef.current
          if (dir && !curRoots.some((root) => isPathInsideFolder(filePath, root))) {
            const nextRoots = mergeWorkspaceFolders(curRoots, dir)
            setWorkspaceFolders(nextRoots)
            workspaceFoldersRef.current = nextRoots
            syncFolderWatchers(nextRoots)
            void refreshWorkspaceListing(nextRoots, { includeFlat: !settings.useTreeStyle })
          }
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err))
      }
    },
    [
      activeTab,
      refreshWorkspaceListing,
      saveTab,
      settings.enableAutoSave,
      settings.enableTabs,
      settings.saveFileOnSwitch,
      settings.useTreeStyle,
      showToast,
      syncFolderWatchers
    ]
  )

  const confirmAndSaveTabIfDirty = useCallback(
    async (tab: OpenTab): Promise<boolean> => {
      if (!tab.dirty) return true
      const isActive = activeTab?.id === tab.id
      const currentText = isActive && editorRef.current ? editorRef.current.getMarkdown() : tab.content
      // Never nag on a completely blank untitled document
      if (!tab.filePath && !currentText.trim()) return true
      // Auto-save file-backed documents silently when Auto Save is enabled
      if (settings.enableAutoSave && tab.filePath) {
        await saveTab(tab, { silent: true })
        return true
      }
      const decision = await window.markoraApi.window.confirmUnsaved(tab.title)
      if (decision === 'cancel') return false
      if (decision === 'save') {
        return saveTab(tab, { forceSaveAs: !tab.filePath, silent: false })
      }
      void window.markoraApi.document.clearDraft(tab.id)
      return true
    },
    [activeTab?.id, saveTab, settings.enableAutoSave]
  )

  const createNewDocument = useCallback(
    async (asNewTab = false) => {
      if (!asNewTab && !settings.enableTabs && activeTab) {
        const proceed = await confirmAndSaveTabIfDirty(activeTab)
        if (!proceed) return
      }
      const fresh = makeUntitledTab(settings)
      if (asNewTab || settings.enableTabs) {
        setTabs((prev) => [...prev, fresh])
        setActiveTabId(fresh.id)
      } else {
        setTabs([fresh])
        setActiveTabId(fresh.id)
      }
    },
    [activeTab, confirmAndSaveTabIfDirty, settings]
  )

  const closeTab = useCallback(
    async (tabId: string) => {
      const target = tabsRef.current.find((tb) => tb.id === tabId)
      if (target) {
        const proceed = await confirmAndSaveTabIfDirty(target)
        if (!proceed) return
      }
      editorRef.current?.disposeTabState(tabId)
      setTabs((prev) => {
        const idx = prev.findIndex((tb) => tb.id === tabId)
        const next = prev.filter((tb) => tb.id !== tabId)
        if (next.length === 0) {
          setActiveTabId('')
          setOutline([])
          setSourceMode(false)
          return []
        }
        if (activeTabId === tabId) {
          const fallback = next[Math.max(0, idx - 1)] || next[0]
          setActiveTabId(fallback.id)
        }
        return next
      })
    },
    [activeTabId, confirmAndSaveTabIfDirty]
  )

  const checkTabExternalChange = useCallback(async (tab: OpenTab | null) => {
    if (!tab || !tab.filePath || tab.tabKind === 'image' || tab.tabKind === 'binary') return
    try {
      const res = await window.markoraApi.document.checkExternalChange(tab.filePath, tab.lastModifiedMs)
      if (res.changed) {
        setTabs((prev) =>
          prev.map((tb) => (tb.id === tab.id && !tb.externallyModified ? { ...tb, externallyModified: true } : tb))
        )
      }
    } catch {
      // ignore transient stat errors
    }
  }, [])

  const selectTab = useCallback(
    async (nextId: string) => {
      if (nextId === activeTabId) return
      const current = tabsRef.current.find((tb) => tb.id === activeTabId)
      if (current && settings.saveFileOnSwitch && current.dirty && current.filePath && !current.isReadonly && !settings.readonlyMode) {
        await saveTab(current, { silent: true })
      }
      setActiveTabId(nextId)
      const incoming = tabsRef.current.find((tb) => tb.id === nextId) || null
      void checkTabExternalChange(incoming)
    },
    [activeTabId, checkTabExternalChange, saveTab, settings.readonlyMode, settings.saveFileOnSwitch]
  )

  const closeOtherTabs = useCallback(
    async (keepId: string) => {
      const others = tabsRef.current.filter((tb) => tb.id !== keepId)
      for (const tb of others) {
        await closeTab(tb.id)
      }
      setActiveTabId(keepId)
    },
    [closeTab]
  )

  const closeRightTabs = useCallback(
    async (pivotId: string) => {
      const idx = tabsRef.current.findIndex((tb) => tb.id === pivotId)
      if (idx < 0) return
      const right = tabsRef.current.slice(idx + 1)
      for (const tb of right) {
        await closeTab(tb.id)
      }
    },
    [closeTab]
  )

  const reloadActiveTabFromDisk = useCallback(
    async (encodingOverride?: string) => {
      if (!activeTab?.filePath) return
      if (activeTab.dirty) {
        const msg =
          settings.locale === 'zh-CN'
            ? `「${activeTab.title}」有未保存的修改，重新加载将覆盖当前内容，确定继续吗？`
            : `"${activeTab.title}" has unsaved changes. Reloading will overwrite them. Continue?`
        if (!window.confirm(msg)) return
      }
      const enc = encodingOverride || activeTab.encoding
      const reloaded = await window.markoraApi.document.readFile(activeTab.filePath, enc)
      setTabs((prev) =>
        prev.map((tb) =>
          tb.id === activeTab.id ? { ...reloaded, id: tb.id, externallyModified: false } : tb
        )
      )
      editorRef.current?.loadMarkdown(reloaded.content)
      showToast(settings.locale === 'zh-CN' ? '已从磁盘重新加载' : 'Reloaded from disk')
    },
    [activeTab, settings.locale, showToast]
  )

  const switchFolder = useCallback(
    async (target: string) => {
      const norm = normalizeFsPath(target)
      if (!norm) return
      expandedDirPathsRef.current.clear()
      setExpandedDirs({})
      setWorkspaceFolders([norm])
      workspaceFoldersRef.current = [norm]
      updateSettings({ showSidebar: true, sidebarTab: 'files' })
      syncFolderWatchers([norm])
      await refreshWorkspaceListing([norm], { includeFlat: !settings.useTreeStyle })
    },
    [refreshWorkspaceListing, settings.useTreeStyle, syncFolderWatchers, updateSettings]
  )

  const addFolderToWorkspace = useCallback(
    async (target: string) => {
      const nextRoots = mergeWorkspaceFolders(workspaceFoldersRef.current, target)
      setWorkspaceFolders(nextRoots)
      workspaceFoldersRef.current = nextRoots
      updateSettings({ showSidebar: true, sidebarTab: 'files' })
      syncFolderWatchers(nextRoots)
      await refreshWorkspaceListing(nextRoots, { includeFlat: !settings.useTreeStyle })
    },
    [refreshWorkspaceListing, settings.useTreeStyle, syncFolderWatchers, updateSettings]
  )

  const removeWorkspaceFolder = useCallback(
    async (target: string) => {
      const targetNorm = normalizeFsPath(target).toLowerCase()
      const nextRoots = workspaceFoldersRef.current.filter((r) => normalizeFsPath(r).toLowerCase() !== targetNorm)
      setWorkspaceFolders(nextRoots)
      workspaceFoldersRef.current = nextRoots
      syncFolderWatchers(nextRoots)
      await refreshWorkspaceListing(nextRoots, { includeFlat: !settings.useTreeStyle })
    },
    [refreshWorkspaceListing, settings.useTreeStyle, syncFolderWatchers]
  )

  const openFolderDialog = useCallback(async () => {
    const picked = await window.markoraApi.library.selectFolderDialog()
    if (picked) {
      await switchFolder(picked)
    }
  }, [switchFolder])

  const addFolderToWorkspaceDialog = useCallback(async () => {
    const picked = await window.markoraApi.library.selectFolderDialog()
    if (picked) {
      await addFolderToWorkspace(picked)
    }
  }, [addFolderToWorkspace])

  const handleExport = useCallback(
    async (profileId: string) => {
      if (!activeTab) return
      const isZh = settings.locale === 'zh-CN'
      const markdown = editorRef.current ? editorRef.current.getMarkdown() : activeTab.content
      const renderedHtml = editorRef.current ? editorRef.current.getRenderedHtml() : ''
      const { themeCss } = await window.markoraApi.themes.readCss(effectiveThemeId)
      showToast(isZh ? '正在导出…' : 'Exporting…')
      const res = await window.markoraApi.export.runExport({
        profileId,
        filePath: activeTab.filePath,
        title: activeTab.title,
        markdown,
        renderedHtml,
        themeId: effectiveThemeId,
        themeCss
      })
      if (res.ok && res.outputPath) {
        showToast(isZh ? `导出成功：${res.outputPath}` : `Exported: ${res.outputPath}`)
      } else if (res.error && res.error !== 'Canceled') {
        showToast(isZh ? `导出失败：${res.error}` : res.error)
      }
    },
    [activeTab, effectiveThemeId, settings.locale, showToast]
  )

  const handleImport = useCallback(
    async (explicitPath?: string) => {
      const res = await window.markoraApi.export.importFile(explicitPath)
      if (res.ok && res.markdown !== undefined) {
        const fresh: OpenTab = {
          ...makeUntitledTab(settings),
          title: res.suggestedTitle || 'Imported.md',
          content: res.markdown,
          dirty: true
        }
        if (settings.enableTabs) {
          setTabs((prev) => [...prev, fresh])
        } else {
          setTabs([fresh])
        }
        setActiveTabId(fresh.id)
        showToast(`Imported ${fresh.title}`)
      } else if (res.error && res.error !== 'Canceled') {
        showToast(res.error)
      }
    },
    [settings, showToast]
  )

  const resolveDropDecision = useCallback((result: DropDecisionResult) => {
    setDropDecision(null)
    const resolver = dropDecisionResolverRef.current
    dropDecisionResolverRef.current = null
    resolver?.(result)
  }, [])

  const handleChooseCurrentTabStep1 = useCallback(() => {
    setDropDecision((cur) => {
      if (!cur) return null
      if (!cur.coveragePlan.needsUpdate) {
        const resolver = dropDecisionResolverRef.current
        dropDecisionResolverRef.current = null
        window.setTimeout(() => resolver?.({ action: 'current-tab', workspaceUpdate: 'keep' }), 0)
        return null
      }
      return { ...cur, step: 'workspace-update' }
    })
  }, [])

  const promptDropDecision = useCallback(
    (
      filePath: string,
      fileName: string,
      currentFoldersVal: string[],
      openFilePaths: string[]
    ): Promise<DropDecisionResult> => {
      return new Promise((resolve) => {
        const coveragePlan = computeWorkspaceCoveragePlan(currentFoldersVal, openFilePaths, filePath)
        dropDecisionResolverRef.current = resolve
        setDropDecision({
          step: 'open-target',
          fileName,
          filePath,
          currentFolders: currentFoldersVal,
          coveragePlan
        })
      })
    },
    []
  )

  // Global window-level drag-and-drop for .md files, folders, importable docs, and images (Electron 35 webUtils.getPathForFile)
  const handleExternalDroppedFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return
      const curTabs = tabsRef.current
      let currentWindowBlank =
        curTabs.length === 0 ||
        (curTabs.length === 1 &&
          !curTabs[0].filePath &&
          !curTabs[0].dirty &&
          !(editorRef.current?.getMarkdown() ?? curTabs[0].content).trim())
      let activeFolders = [...workspaceFoldersRef.current]
      const openFilePaths = curTabs.map((tb) => tb.filePath).filter((fp): fp is string => Boolean(fp))

      for (const file of files) {
        const resolvedPath = window.markoraApi.system.getPathForFile(file)
        const fileName = file.name || resolvedPath.split(/[\\/]/).pop() || 'file'
        const extMatch = fileName.match(/\.[^.]+$/)
        const extFromName = extMatch ? extMatch[0].toLowerCase() : ''

        // 1. Dropped image file (works even when webUtils path is empty via FileReader fallback)
        if (file.type.startsWith('image/') || IMAGE_DROP_EXTS.has(extFromName)) {
          if (resolvedPath) {
            await editorRef.current?.insertDroppedImage({ sourcePath: resolvedPath, suggestedName: fileName })
          } else {
            const dataUrl = await new Promise<string | null>((resolve) => {
              const reader = new FileReader()
              reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
              reader.onerror = () => resolve(null)
              reader.readAsDataURL(file)
            })
            if (dataUrl) {
              await editorRef.current?.insertDroppedImage({ dataUrl, suggestedName: fileName })
            }
          }
          continue
        }

        if (!resolvedPath) {
          showToast(`Cannot resolve path for dropped file: ${fileName}`)
          continue
        }

        const info = await window.markoraApi.system.inspectPath(resolvedPath)
        if (!info.exists) {
          showToast(`File not found: ${resolvedPath}`)
          continue
        }

        // 2. Dropped folder
        if (info.isDirectory) {
          if (settings.actionWhenDropFolder === 'insert-link') {
            editorRef.current?.insertDroppedLink(info.name || fileName, resolvedPath)
          } else {
            activeFolders = [normalizeFsPath(resolvedPath)]
            await switchFolder(resolvedPath)
          }
          continue
        }

        // 3. Dropped importable document (.docx, .html, .epub, .tex, etc.)
        if (SUPPORTED_IMPORT_EXTENSIONS.includes(info.ext) && settings.actionWhenDropImport === 'import') {
          await handleImport(resolvedPath)
          currentWindowBlank = false
          continue
        }

        // 4. Dropped Markdown / text document
        if (settings.actionWhenDropFile === 'insert-link') {
          editorRef.current?.insertDroppedLink(info.name || fileName, resolvedPath)
          continue
        }

        const alreadyOpen = tabsRef.current.find((tb) => tb.filePath?.toLowerCase() === resolvedPath.toLowerCase())
        if (alreadyOpen) {
          setActiveTabId(alreadyOpen.id)
          continue
        }

        if (currentWindowBlank) {
          await openFilePath(resolvedPath)
          currentWindowBlank = false
          openFilePaths.push(resolvedPath)
          if (activeFolders.length === 0) {
            const parent = getParentDir(resolvedPath)
            if (parent) activeFolders = [parent]
          }
          continue
        }

        // Already have an open document: ask user (1) current window tab vs new window,
        // and if current window + outside current workspace, (2) merge to common parent OR mount as multi-root!
        const decision = await promptDropDecision(resolvedPath, fileName, activeFolders, openFilePaths)
        if (decision.action === 'cancel') {
          continue
        }
        if (decision.action === 'new-window') {
          await window.markoraApi.window.openNewWindow({ filePath: resolvedPath })
          continue
        }
        const coverage = computeWorkspaceCoveragePlan(activeFolders, openFilePaths, resolvedPath)
        if (decision.workspaceUpdate === 'common' && coverage.commonDir) {
          activeFolders = [coverage.commonDir]
          await switchFolder(coverage.commonDir)
        } else if (decision.workspaceUpdate === 'add-root' && coverage.droppedDir) {
          activeFolders = mergeWorkspaceFolders(activeFolders, coverage.droppedDir)
          await addFolderToWorkspace(coverage.droppedDir)
        }
        await openFilePath(resolvedPath, undefined, {
          forceNewTab: true,
          skipAutoFolder: decision.workspaceUpdate === 'keep'
        })
        openFilePaths.push(resolvedPath)
      }
    },
    [
      addFolderToWorkspace,
      handleImport,
      openFilePath,
      promptDropDecision,
      settings.actionWhenDropFile,
      settings.actionWhenDropFolder,
      settings.actionWhenDropImport,
      showToast,
      switchFolder
    ]
  )

  useEffect(() => {
    if (isPreferencesMode) return
    const hasFiles = (dt: DataTransfer | null): boolean =>
      Boolean(dt && (dt.files.length > 0 || Array.from(dt.types || []).includes('Files')))

    const onDragEnter = (e: DragEvent): void => {
      if (!hasFiles(e.dataTransfer)) return
      e.preventDefault()
      dragDepthRef.current += 1
      setDragOverlayActive(true)
    }

    const onDragOver = (e: DragEvent): void => {
      if (!hasFiles(e.dataTransfer)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }

    const onDragLeave = (e: DragEvent): void => {
      if (!hasFiles(e.dataTransfer)) return
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
      if (dragDepthRef.current === 0) setDragOverlayActive(false)
    }

    const onDrop = (e: DragEvent): void => {
      const files = e.dataTransfer?.files
      dragDepthRef.current = 0
      setDragOverlayActive(false)
      if (!files || files.length === 0) return
      e.preventDefault()
      e.stopPropagation()
      void handleExternalDroppedFiles(Array.from(files))
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop, true)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop, true)
    }
  }, [handleExternalDroppedFiles, isPreferencesMode])

  // Responsive Auto-Save (1.5s debounce + immediate flush on window blur) & Draft Recovery backup
  useEffect(() => {
    if (isPreferencesMode || !activeTab || !activeTab.dirty) return
    const timer = window.setTimeout(() => {
      if (settings.enableAutoSave && activeTab.filePath) {
        void saveTab(activeTab, { silent: true })
      } else if (settings.recoverUnsavedDrafts) {
        const content = editorRef.current ? editorRef.current.getMarkdown() : activeTab.content
        if (content.trim()) {
          void window.markoraApi.document.saveDraft({
            draftId: activeTab.id,
            originalPath: activeTab.filePath,
            title: activeTab.title,
            content
          })
        }
      }
    }, settings.enableAutoSave && activeTab.filePath ? 1500 : 3000)
    return () => window.clearTimeout(timer)
  }, [
    activeTab,
    isPreferencesMode,
    saveTab,
    settings.enableAutoSave,
    settings.recoverUnsavedDrafts
  ])

  // Check for external disk changes when window regains focus (never auto-reloads; shows FooterBar badge only)
  useEffect(() => {
    if (isPreferencesMode) return
    const onFocus = (): void => {
      if (activeTab?.filePath) {
        void checkTabExternalChange(activeTab)
      }
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [activeTab, checkTabExternalChange, isPreferencesMode])

  // Flush auto-save immediately when window loses focus (Alt+Tab / clicking another app)
  useEffect(() => {
    if (isPreferencesMode) return
    const onBlur = (): void => {
      if (!settings.enableAutoSave || !activeTab || !activeTab.dirty || !activeTab.filePath) return
      void saveTab(activeTab, { silent: true })
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [activeTab, isPreferencesMode, saveTab, settings.enableAutoSave])

  // Intercept window close / app quit to auto-save or prompt user to save unsaved changes
  useEffect(() => {
    if (isPreferencesMode) return
    const unsub = window.markoraApi.window.onCloseRequested(() => {
      if (closingGuardRef.current) return
      closingGuardRef.current = true
      void (async () => {
        try {
          const snapshot = tabsRef.current
          for (const tb of snapshot) {
            const ok = await confirmAndSaveTabIfDirty(tb)
            if (!ok) {
              await window.markoraApi.window.confirmCloseReady(false)
              return
            }
          }
          await window.markoraApi.window.confirmCloseReady(true)
        } finally {
          closingGuardRef.current = false
        }
      })()
    })
    return unsub
  }, [confirmAndSaveTabIfDirty, isPreferencesMode])

  // Command router (from native menu, Unibody quick menus, toolbar, shortcuts)
  const dispatchCommand = useCallback(
    async (command: string, payload?: unknown) => {
      if (command === 'preferences:section' && typeof payload === 'string') {
        setPrefSection(payload)
        return
      }
      switch (command) {
        case 'file:new':
          await createNewDocument(false)
          return
        case 'file:new-tab':
          await createNewDocument(true)
          return
        case 'file:new-window':
          await window.markoraApi.window.openNewWindow()
          return
        case 'file:open': {
          const doc = await window.markoraApi.document.openDialog()
          if (doc?.filePath) await openFilePath(doc.filePath)
          return
        }
        case 'file:open-path':
          if (typeof payload === 'string') await openFilePath(payload)
          return
        case 'file:open-folder':
          await openFolderDialog()
          return
        case 'file:quick-open':
          setQuickOpenVisible(true)
          return
        case 'file:clear-recent':
          updateSettings({ recentFiles: [] })
          return
        case 'file:save':
          await saveActiveTab(false)
          return
        case 'file:save-as':
          await saveActiveTab(true)
          return
        case 'file:toggle-autosave': {
          const next = !settings.enableAutoSave
          updateSettings({ enableAutoSave: next })
          showToast(
            settings.locale === 'zh-CN'
              ? next
                ? '已开启自动保存'
                : '已关闭自动保存'
              : next
                ? 'Auto Save Enabled'
                : 'Auto Save Disabled'
          )
          return
        }
        case 'file:reload':
          if (activeTab?.filePath) {
            const reloaded = await window.markoraApi.document.readFile(activeTab.filePath, activeTab.encoding)
            setTabs((prev) => prev.map((tb) => (tb.id === activeTab.id ? { ...reloaded, id: tb.id } : tb)))
            editorRef.current?.loadMarkdown(reloaded.content)
            showToast('Reloaded from disk')
          }
          return
        case 'file:import':
          await handleImport()
          return
        case 'file:print':
          await window.markoraApi.export.printWindow()
          return
        case 'file:close':
          if (settings.enableTabs && activeTab) await closeTab(activeTab.id)
          else await window.markoraApi.window.close()
          return
        case 'export:run':
          if (typeof payload === 'string') await handleExport(payload)
          return
        case 'app:preferences':
          if (typeof payload === 'string') setPrefSection(payload)
          setMegaMenuSection('preferences')
          setMegaMenuOpen(true)
          return
        case 'app:about':
          setMegaMenuSection('about')
          setMegaMenuOpen(true)
          return
        case 'edit:select-all': {
          const active = document.activeElement as HTMLElement | null
          if (active && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) {
            active.select()
            return
          }
          editorRef.current?.execCommand('edit:select-all')
          return
        }
        case 'edit:find': {
          const sel = editorRef.current?.getSelectedText() || ''
          setFindInitialQuery(sel && !sel.includes('\n') && sel.length <= 120 ? sel : undefined)
          setReplaceMode(false)
          setFindOpen(true)
          setFindFocusTrigger((n) => n + 1)
          return
        }
        case 'edit:replace': {
          const sel = editorRef.current?.getSelectedText() || ''
          setFindInitialQuery(sel && !sel.includes('\n') && sel.length <= 120 ? sel : undefined)
          setReplaceMode(true)
          setFindOpen(true)
          setFindFocusTrigger((n) => n + 1)
          return
        }
        case 'sidebar:search':
          setGlobalSearchOpen(true)
          return
        case 'doc:line-ending':
          if (activeTab && (payload === 'lf' || payload === 'crlf')) {
            setTabs((prev) =>
              prev.map((tb) => (tb.id === activeTab.id ? { ...tb, lineEnding: payload, dirty: true } : tb))
            )
          }
          return
        case 'image:copy-all': {
          const sources = editorRef.current?.getAllImageSources() || []
          if (sources.length === 0) {
            showToast('No local images in document')
            return
          }
          const res = await window.markoraApi.images.copyAllImages({
            documentPath: activeTab?.filePath || null,
            sources
          })
          if (res.ok) {
            editorRef.current?.replaceImageSources(res.mapping)
            showToast(`Copied ${Object.keys(res.mapping).length} images`)
          }
          return
        }
        case 'image:upload-all': {
          const sources = editorRef.current?.getAllImageSources() || []
          let okCount = 0
          const mapping: Record<string, string> = {}
          for (const src of sources) {
            const resolved = await window.markoraApi.images.resolveImageUrl({
              src,
              documentPath: activeTab?.filePath || null
            })
            if (resolved.localPath && resolved.exists) {
              const up = await window.markoraApi.images.uploadImage(resolved.localPath)
              if (up.ok && up.url) {
                mapping[src] = up.url
                okCount += 1
              }
            }
          }
          editorRef.current?.replaceImageSources(mapping)
          showToast(`Uploaded ${okCount} images`)
          return
        }
        case 'view:toggle-sidebar':
          updateSettings({ showSidebar: !settings.showSidebar })
          return
        case 'view:outline':
          updateSettings({ showSidebar: true, sidebarTab: 'outline' })
          return
        case 'view:articles':
          updateSettings({ showSidebar: true, sidebarTab: 'files', useTreeStyle: false })
          return
        case 'view:file-tree':
          updateSettings({ showSidebar: true, sidebarTab: 'files', useTreeStyle: true })
          return
        case 'view:source-mode':
          setSourceMode((v) => !v)
          return
        case 'view:focus-mode':
          updateSettings({ isFocusMode: !settings.isFocusMode })
          return
        case 'view:typewriter-mode':
          updateSettings({ isTypeWriterMode: !settings.isTypeWriterMode })
          return
        case 'view:readonly-mode':
          updateSettings({ readonlyMode: !settings.readonlyMode })
          return
        case 'view:status-bar':
          updateSettings({ showStatusBar: !settings.showStatusBar })
          return
        case 'view:toolbar':
          updateSettings({ showToolbar: !settings.showToolbar })
          return
        case 'view:always-on-top':
          await window.markoraApi.window.setAlwaysOnTop(!settings.alwaysOnTop)
          return
        case 'view:fullscreen':
          await window.markoraApi.window.toggleFullScreen()
          return
        case 'view:zoom-in':
          await window.markoraApi.window.setZoomFactor(settings.zoomFactor + 0.1)
          return
        case 'view:zoom-out':
          await window.markoraApi.window.setZoomFactor(settings.zoomFactor - 0.1)
          return
        case 'view:zoom-reset':
          await window.markoraApi.window.setZoomFactor(1)
          return
        default:
          editorRef.current?.execCommand(command, payload)
      }
    },
    [
      activeTab,
      closeTab,
      createNewDocument,
      handleExport,
      handleImport,
      openFilePath,
      openFolderDialog,
      saveActiveTab,
      settings,
      showToast,
      tabs.length,
      updateSettings
    ]
  )

  // Subscribe to Electron menu commands & open-file requests
  useEffect(() => {
    const unsubMenu = window.markoraApi.window.onMenuCommand((cmd, payload) => {
      void dispatchCommand(cmd, payload)
    })
    const unsubOpenFile = window.markoraApi.window.onOpenFileRequest((fp) => {
      void openFilePath(fp)
    })
    const unsubOpenFolder = window.markoraApi.window.onOpenFolderRequest((dir) => {
      void switchFolder(dir)
    })
    return () => {
      unsubMenu()
      unsubOpenFile()
      unsubOpenFolder()
    }
  }, [dispatchCommand, openFilePath, switchFolder])

  // Global keyboard shortcuts (merged with conf.user.json) & Ctrl+Wheel zoom
  useEffect(() => {
    if (isPreferencesMode) return
    const bindings = mergeKeyBindings(settings.keyBinding)
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return
      const targetEl = e.target as HTMLElement | null
      if (targetEl?.closest('[data-shortcut-recorder="true"]')) {
        return
      }
      // Ctrl+Tab / Ctrl+Shift+Tab cycles open tabs (read live refs so closure is never stale)
      if (e.ctrlKey && e.key === 'Tab' && settings.enableTabs && tabsRef.current.length > 1) {
        e.preventDefault()
        e.stopPropagation()
        const list = tabsRef.current
        const curIdx = list.findIndex((tb) => tb.id === activeTabIdRef.current)
        const step = e.shiftKey ? -1 : 1
        const nextIdx = ((curIdx < 0 ? 0 : curIdx) + step + list.length) % list.length
        void selectTab(list[nextIdx].id)
        return
      }
      if (e.key === 'Escape') {
        if (globalSearchOpen) {
          setGlobalSearchOpen(false)
          return
        }
        if (megaMenuOpen) {
          setMegaMenuOpen(false)
          return
        }
        if (findOpen) {
          setFindOpen(false)
          editorRef.current?.clearSearch()
          editorRef.current?.focus()
          return
        }
      }
      const actionMap: Array<[string, string, unknown?]> = [
        ['New', 'file:new'],
        ['New Window', 'file:new-window'],
        ['Open', 'file:open'],
        ['Open Quickly', 'file:quick-open'],
        ['Save', 'file:save'],
        ['Save As', 'file:save-as'],
        ['Close', 'file:close'],
        ['Preferences', 'app:preferences'],
        ['Find', 'edit:find'],
        ['Find and Replace', 'edit:replace'],
        ['Search in Files', 'sidebar:search'],
        ['Table', 'para:table'],
        ['Hyperlink', 'fmt:link'],
        ['Image', 'fmt:image'],
        ['Source Code Mode', 'view:source-mode'],
        ['Focus Mode', 'view:focus-mode'],
        ['Typewriter Mode', 'view:typewriter-mode'],
        ['Toggle Sidebar', 'view:toggle-sidebar'],
        ['Outline', 'view:outline'],
        ['Articles', 'view:articles'],
        ['File Tree', 'view:file-tree'],
        ['Full Screen', 'view:fullscreen'],
        ['Zoom In', 'view:zoom-in'],
        ['Zoom Out', 'view:zoom-out'],
        ['Actual Size', 'view:zoom-reset'],
        ['Copy as Markdown', 'edit:copy-markdown'],
        ['Paste as Plain Text', 'edit:paste-plain']
      ]
      for (const [name, cmd, payload] of actionMap) {
        if (bindings[name] && matchesKeyboardEvent(e, bindings[name])) {
          // Inside a WYSIWYG fenced code block, let Ctrl+/ trigger CodeMirror line comment instead of toggling Source Mode
          if (cmd === 'view:source-mode') {
            const targetEl = e.target as HTMLElement | null
            if (!sourceMode && targetEl?.closest('.md-fences .cm-editor')) {
              return
            }
          }
          e.preventDefault()
          e.stopPropagation()
          void dispatchCommand(cmd, payload)
          return
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 't' && settings.enableTabs) {
        e.preventDefault()
        createNewDocument(true)
      }
    }

    const onWheel = (e: WheelEvent): void => {
      if (settings.zoomByMouse && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        const delta = e.deltaY < 0 ? 0.1 : -0.1
        void window.markoraApi.window.setZoomFactor(settings.zoomFactor + delta)
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('wheel', onWheel)
    }
  }, [createNewDocument, dispatchCommand, findOpen, globalSearchOpen, isPreferencesMode, megaMenuOpen, selectTab, settings, sourceMode])

  // Unibody quick popup menus (multi-level hover-cascading submenus with live custom shortcuts)
  const handleQuickMenuClick = async (
    menu: 'edit' | 'paragraph' | 'format' | 'view' | 'themes',
    anchor?: ContextMenuAnchor
  ): Promise<void> => {
    const loc = settings.locale
    if (menu === 'themes') {
      const picked = await window.markoraApi.system.showContextMenu(
        [
          ...themes.map((th) => ({
            id: `theme:${th.id}`,
            label: th.name,
            type: 'checkbox' as const,
            checked: settings.theme.toLowerCase() === th.id.toLowerCase()
          })),
          { id: 'sep', type: 'separator' as const },
          { id: 'open-themes', label: t(loc, 'mega.openThemeFolder') }
        ],
        anchor
      )
      if (picked === 'open-themes') await window.markoraApi.themes.openThemesFolder()
      else if (picked?.startsWith('theme:')) updateSettings({ theme: picked.slice(6) })
      return
    }

    const bindings = mergeKeyBindings(settings.keyBinding)
    const items = buildQuickMenuTemplate(menu, loc, bindings, {
      showSidebar: settings.showSidebar,
      sourceMode,
      isFocusMode: settings.isFocusMode,
      isTypeWriterMode: settings.isTypeWriterMode,
      readonlyMode: settings.readonlyMode,
      showStatusBar: settings.showStatusBar,
      showToolbar: settings.showToolbar,
      alwaysOnTop: settings.alwaysOnTop
    })

    const picked = await window.markoraApi.system.showContextMenu(items, anchor)
    if (!picked) return
    if (picked === 'view:devtools') {
      await window.markoraApi.window.toggleDevTools()
      return
    }
    if (picked.startsWith('para:heading:')) {
      await dispatchCommand('para:heading', Number(picked.split(':')[2]))
      return
    }
    if (picked.startsWith('para:diagram:')) {
      await dispatchCommand('para:diagram', picked.split(':')[2])
      return
    }
    if (picked.startsWith('para:alert:')) {
      await dispatchCommand('para:alert', picked.split(':')[2])
      return
    }
    await dispatchCommand(picked)
  }

  // Sidebar file context menu
  const handleSidebarContextMenu = async (node: FileTreeNode): Promise<void> => {
    const loc = settings.locale
    const items = [
      ...(!node.isDirectory ? [{ id: 'open', label: t(loc, 'mega.openTitle') }] : []),
      { id: 'open-new-win', label: t(loc, 'file.newWindow') },
      { id: 's1', type: 'separator' as const },
      { id: 'new-file', label: t(loc, 'sidebar.newFile') },
      { id: 'new-folder', label: t(loc, 'sidebar.newFolder') },
      { id: 's2', type: 'separator' as const },
      { id: 'rename', label: t(loc, 'rename') },
      ...(!node.isDirectory ? [{ id: 'duplicate', label: t(loc, 'duplicate') }] : []),
      { id: 'trash', label: t(loc, 'delete') },
      { id: 's3', type: 'separator' as const },
      { id: 'copy-path', label: 'Copy File Path' },
      { id: 'reveal', label: t(loc, 'sidebar.revealExplorer') }
    ]
    const action = await window.markoraApi.system.showContextMenu(items)
    if (!action) return
    const targetDir = node.isDirectory ? node.path : node.parentPath
    if (action === 'open') await openFilePath(node.path)
    else if (action === 'open-new-win') {
      await window.markoraApi.window.openNewWindow(node.isDirectory ? { folderPath: node.path } : { filePath: node.path })
    } else if (action === 'new-file') {
      setPromptConfig({
        open: true,
        title: t(loc, 'sidebar.newFile'),
        placeholder: 'notes.md',
        onConfirm: async (name) => {
          const res = await window.markoraApi.library.createFile(targetDir, name)
          if (res.ok && res.filePath) {
            await refreshWorkspaceListing(workspaceFoldersRef.current, { includeFlat: !settings.useTreeStyle })
            await openFilePath(res.filePath)
          } else if (res.error) showToast(res.error)
        }
      })
    } else if (action === 'new-folder') {
      setPromptConfig({
        open: true,
        title: t(loc, 'sidebar.newFolder'),
        placeholder: 'New Folder',
        onConfirm: async (name) => {
          const res = await window.markoraApi.library.createFolder(targetDir, name)
          if (res.ok) await refreshWorkspaceListing(workspaceFoldersRef.current, { includeFlat: !settings.useTreeStyle })
          else if (res.error) showToast(res.error)
        }
      })
    } else if (action === 'rename') {
      setPromptConfig({
        open: true,
        title: t(loc, 'rename'),
        initialValue: node.name,
        onConfirm: async (newName) => {
          const res = await window.markoraApi.library.renameItem(node.path, newName)
          if (res.ok && res.newPath) {
            const oldNorm = normalizeFsPath(node.path).toLowerCase()
            const oldPrefix = oldNorm.endsWith('\\') || oldNorm.endsWith('/') ? oldNorm : `${oldNorm}${node.path.includes('\\') ? '\\' : '/'}`
            setTabs((prev) =>
              prev.map((tb) => {
                if (!tb.filePath) return tb
                const tbNorm = normalizeFsPath(tb.filePath).toLowerCase()
                if (tbNorm === oldNorm) {
                  const newTitle = res.newPath!.split(/[\\/]/).pop() || tb.title
                  return { ...tb, filePath: res.newPath!, title: newTitle }
                }
                if (node.isDirectory && tbNorm.startsWith(oldPrefix)) {
                  const rel = tb.filePath.slice(node.path.length)
                  return { ...tb, filePath: `${res.newPath!}${rel}` }
                }
                return tb
              })
            )
            await refreshWorkspaceListing(workspaceFoldersRef.current, { includeFlat: !settings.useTreeStyle })
          } else if (res.error) showToast(res.error)
        }
      })
    } else if (action === 'duplicate') {
      const res = await window.markoraApi.library.duplicateFile(node.path)
      if (res.ok) await refreshWorkspaceListing(workspaceFoldersRef.current, { includeFlat: !settings.useTreeStyle })
      else if (res.error) showToast(res.error)
    } else if (action === 'trash') {
      const res = await window.markoraApi.library.trashItem(node.path)
      if (res.ok) {
        const oldNorm = normalizeFsPath(node.path).toLowerCase()
        const oldPrefix = oldNorm.endsWith('\\') || oldNorm.endsWith('/') ? oldNorm : `${oldNorm}${node.path.includes('\\') ? '\\' : '/'}`
        let detachedAny = false
        setTabs((prev) =>
          prev.map((tb) => {
            if (!tb.filePath) return tb
            const tbNorm = normalizeFsPath(tb.filePath).toLowerCase()
            if (tbNorm === oldNorm || (node.isDirectory && tbNorm.startsWith(oldPrefix))) {
              detachedAny = true
              return { ...tb, filePath: null, dirty: true, externallyModified: false }
            }
            return tb
          })
        )
        if (detachedAny) {
          showToast(
            loc === 'zh-CN'
              ? '文件已移至回收站，打开的标签页已转为未保存副本'
              : 'Moved to Trash — open tab detached as unsaved copy'
          )
        }
        await refreshWorkspaceListing(workspaceFoldersRef.current, { includeFlat: !settings.useTreeStyle })
      } else if (res.error) showToast(res.error)
    } else if (action === 'copy-path') {
      await window.markoraApi.system.copyToClipboard({ text: node.path })
      showToast('Path copied')
    } else if (action === 'reveal') {
      await window.markoraApi.system.revealInExplorer(node.path)
    }
  }

  // Sidebar width resize drag
  const handleStartResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startW = settings.sidebarWidth
    const onMove = (ev: MouseEvent): void => {
      const next = Math.max(180, Math.min(520, startW + (ev.clientX - startX)))
      setSettings((prev) => ({ ...prev, sidebarWidth: next }))
    }
    const onUp = (ev: MouseEvent): void => {
      const finalW = Math.max(180, Math.min(520, startW + (ev.clientX - startX)))
      updateSettings({ sidebarWidth: finalW })
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const openFilePaths = useMemo(
    () => tabs.map((tb) => tb.filePath).filter((fp): fp is string => Boolean(fp)),
    [tabs]
  )

  const activeWorkspaceRoot = useMemo(
    () => resolveTabWorkspaceMeta(activeTab?.filePath || null, workspaceFolders).workspaceRoot,
    [activeTab?.filePath, workspaceFolders]
  )

  // Compute drive roots shown in Directory View: active involved drives by default, or all local drives when toggled
  const directoryDriveRoots = useMemo(() => {
    if (showAllDrives && systemDrives.length > 0) return systemDrives
    const involved = collectInvolvedDriveRoots(workspaceFolders, openFilePaths)
    return involved.length > 0 ? involved : systemDrives
  }, [showAllDrives, systemDrives, openFilePaths, workspaceFolders])

  const handleToggleRootCollapse = useCallback((rootPath: string) => {
    const key = dirKey(rootPath)
    setCollapsedRoots((prev) => ({ ...prev, [key]: !prev[key] }))
  }, [])

  const scrollTreePathIntoView = useCallback((targetPath: string) => {
    const targetKey = dirKey(targetPath)
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const rows = document.querySelectorAll<HTMLElement>('#file-library-tree [data-filepath]')
        for (const row of rows) {
          if (row.getAttribute('data-filepath') === targetKey) {
            row.scrollIntoView({ block: 'center', behavior: 'smooth' })
            break
          }
        }
      })
    })
  }, [])

  const markDirsExpanded = useCallback(
    (dirs: string[], mode: WorkspaceViewMode) => {
      if (dirs.length === 0) return
      setExpandedDirs((prev) => {
        const next = { ...prev }
        for (const d of dirs) {
          const ck = dirCacheKey(mode, d)
          next[ck] = true
          expandedDirPathsRef.current.set(ck, { mode, path: d })
        }
        return next
      })
    },
    []
  )

  const expandSubtreeBounded = useCallback(
    async (
      rootDir: string,
      mode: WorkspaceViewMode,
      maxDepth: number,
      maxDirs: number,
      includeRootInExpanded: boolean
    ) => {
      const skipInDirectoryMode = new Set([
        'node_modules',
        '.git',
        '.hg',
        '.svn',
        'dist',
        'out',
        'release',
        'build',
        '.cache',
        '.next',
        '.nuxt',
        '.vite',
        '__pycache__',
        '.venv',
        'venv',
        '$RECYCLE.BIN',
        'System Volume Information'
      ])

      const toExpand: string[] = []
      const visited = new Set<string>()
      let frontier: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }]

      while (frontier.length > 0 && visited.size < maxDirs) {
        const batch = frontier.splice(0, 8)
        const nextLevel: Array<{ dir: string; depth: number }> = []

        const results = await Promise.all(
          batch.map(async (item) => {
            const key = dirKey(item.dir)
            if (visited.has(key)) return { item, children: [] as FileTreeNode[] }
            visited.add(key)
            if (item.depth > 0 || includeRootInExpanded) {
              toExpand.push(item.dir)
            }
            const children = await loadDirChildren(item.dir, mode)
            return { item, children }
          })
        )

        for (const { item, children } of results) {
          if (item.depth >= maxDepth) continue
          for (const child of children) {
            if (!child.isDirectory) continue
            if (mode === 'directory' && skipInDirectoryMode.has(child.name)) continue
            if (visited.size + nextLevel.length >= maxDirs) break
            nextLevel.push({ dir: child.path, depth: item.depth + 1 })
          }
        }
        frontier = frontier.concat(nextLevel)
      }

      markDirsExpanded(toExpand, mode)
    },
    [loadDirChildren, markDirsExpanded]
  )

  // IDEA "Select Opened File": expands every intermediate directory down to the active tab and scrolls it into view
  const handleLocateActiveFile = useCallback(async () => {
    const filePath = activeTab?.filePath
    if (!filePath) {
      showToast(settings.locale === 'zh-CN' ? '当前文档尚未保存到本地' : 'Active document is not saved on disk')
      return
    }
    const normFile = normalizeFsPath(filePath)
    const targetDir = getParentDir(normFile)
    const mode = workspaceViewModeRef.current

    if (!settings.showSidebar || settings.sidebarTab !== 'files' || !settings.useTreeStyle) {
      updateSettings({ showSidebar: true, sidebarTab: 'files', useTreeStyle: true })
    }

    if (mode === 'directory') {
      const driveRoot = extractDriveRoot(normFile)
      if (!driveRoot) return
      ensureSystemDrivesLoaded()
      const chain = targetDir ? listAncestorDirsBetween(driveRoot, targetDir) : [driveRoot]
      const dirsToOpen = chain.length > 0 ? chain : [driveRoot]
      markDirsExpanded(dirsToOpen, 'directory')
      await Promise.all(dirsToOpen.map((d) => loadDirChildren(d, 'directory')))
      syncFolderWatchers(workspaceFoldersRef.current)
    } else {
      const wsMeta = resolveTabWorkspaceMeta(normFile, workspaceFoldersRef.current)
      if (!wsMeta.workspaceRoot) {
        showToast(
          settings.locale === 'zh-CN'
            ? '当前文档不在工作区项目中，可切换至“目录”视图定位'
            : 'Active file is outside mounted projects; switch to Directory view to locate'
        )
        return
      }
      const rootKey = dirKey(wsMeta.workspaceRoot)
      setCollapsedRoots((prev) => ({ ...prev, [rootKey]: false }))
      const chain = targetDir ? listAncestorDirsBetween(wsMeta.workspaceRoot, targetDir) : [wsMeta.workspaceRoot]
      const subDirs = chain.slice(1)
      markDirsExpanded(subDirs, 'project')
      await Promise.all((chain.length > 0 ? chain : [wsMeta.workspaceRoot]).map((d) => loadDirChildren(d, 'project')))
      syncFolderWatchers(workspaceFoldersRef.current)
    }

    setLocatedFilePath(normFile)
    if (locatedTimerRef.current !== null) window.clearTimeout(locatedTimerRef.current)
    locatedTimerRef.current = window.setTimeout(() => setLocatedFilePath(null), 1800)
    scrollTreePathIntoView(normFile)
  }, [
    activeTab?.filePath,
    ensureSystemDrivesLoaded,
    loadDirChildren,
    markDirsExpanded,
    scrollTreePathIntoView,
    settings.locale,
    settings.showSidebar,
    settings.sidebarTab,
    settings.useTreeStyle,
    showToast,
    syncFolderWatchers,
    updateSettings
  ])

  // IDEA "Expand Current Project / Directory": safely expands active project & bounded subdirs (never full-drive crawl)
  const handleExpandCurrentProject = useCallback(async () => {
    const mode = workspaceViewModeRef.current
    const targetRoot =
      activeWorkspaceRoot ||
      workspaceFoldersRef.current[0] ||
      (activeTab?.filePath ? getParentDir(activeTab.filePath) : null)

    if (!targetRoot) {
      if (mode === 'directory' && directoryDriveRoots.length > 0) {
        const firstDrive = directoryDriveRoots[0]
        markDirsExpanded([firstDrive], 'directory')
        await loadDirChildren(firstDrive, 'directory')
      }
      return
    }

    if (mode === 'directory') {
      const driveRoot = extractDriveRoot(targetRoot)
      const ancestorChain = driveRoot ? listAncestorDirsBetween(driveRoot, targetRoot) : [targetRoot]
      if (ancestorChain.length > 0) {
        markDirsExpanded(ancestorChain, 'directory')
        await Promise.all(ancestorChain.map((d) => loadDirChildren(d, 'directory')))
      }
      await expandSubtreeBounded(targetRoot, 'directory', 2, 40, true)
      syncFolderWatchers(workspaceFoldersRef.current)
      scrollTreePathIntoView(targetRoot)
    } else {
      setCollapsedRoots((prev) => ({ ...prev, [dirKey(targetRoot)]: false }))
      await expandSubtreeBounded(targetRoot, 'project', 3, 60, false)
      syncFolderWatchers(workspaceFoldersRef.current)
    }
  }, [
    activeTab?.filePath,
    activeWorkspaceRoot,
    directoryDriveRoots,
    expandSubtreeBounded,
    loadDirChildren,
    markDirsExpanded,
    scrollTreePathIntoView,
    syncFolderWatchers
  ])

  // IDEA "Expand All Projects / Directories": safely expands all mounted projects (+ drive ancestors in Directory mode)
  const handleExpandAllProjects = useCallback(async () => {
    const mode = workspaceViewModeRef.current
    const roots =
      workspaceFoldersRef.current.length > 0
        ? workspaceFoldersRef.current
        : activeTab?.filePath
          ? [getParentDir(activeTab.filePath)]
          : []

    if (mode === 'directory') {
      if (roots.length === 0) {
        markDirsExpanded(directoryDriveRoots, 'directory')
        await Promise.all(directoryDriveRoots.map((d) => loadDirChildren(d, 'directory')))
        return
      }
      const perRootBudget = Math.max(20, Math.floor(80 / roots.length))
      for (const root of roots) {
        const driveRoot = extractDriveRoot(root)
        const ancestorChain = driveRoot ? listAncestorDirsBetween(driveRoot, root) : [root]
        if (ancestorChain.length > 0) {
          markDirsExpanded(ancestorChain, 'directory')
          await Promise.all(ancestorChain.map((d) => loadDirChildren(d, 'directory')))
        }
        await expandSubtreeBounded(root, 'directory', 2, perRootBudget, true)
      }
      syncFolderWatchers(workspaceFoldersRef.current)
    } else {
      if (roots.length === 0) return
      setCollapsedRoots({})
      const perRootBudget = Math.max(25, Math.floor(100 / roots.length))
      await Promise.all(roots.map((root) => expandSubtreeBounded(root, 'project', 3, perRootBudget, false)))
      syncFolderWatchers(workspaceFoldersRef.current)
    }
  }, [
    activeTab?.filePath,
    directoryDriveRoots,
    expandSubtreeBounded,
    loadDirChildren,
    markDirsExpanded,
    syncFolderWatchers
  ])

  // IDEA "Collapse All": collapses all expanded nodes (and multi-root project sections in Project view)
  const handleCollapseAll = useCallback(() => {
    const mode = workspaceViewModeRef.current
    const prefix = `${mode}:`
    setExpandedDirs((prev) => {
      const next: Record<string, boolean> = {}
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(prefix)) next[k] = v
      }
      return next
    })
    for (const key of Array.from(expandedDirPathsRef.current.keys())) {
      if (key.startsWith(prefix)) expandedDirPathsRef.current.delete(key)
    }
    if (mode === 'project' && workspaceFoldersRef.current.length > 1) {
      const nextCollapsed: Record<string, boolean> = {}
      for (const root of workspaceFoldersRef.current) {
        nextCollapsed[dirKey(root)] = true
      }
      setCollapsedRoots(nextCollapsed)
    }
    syncFolderWatchers(workspaceFoldersRef.current)
  }, [syncFolderWatchers])

  // Compute IntelliJ IDEA-style directory prefixes (`目录1/xx`, `目录2/yy`) when multiple projects/workspaces are active
  const { tabDescriptors, multiWorkspaceTabsActive } = useMemo(() => {
    const metas = tabs.map((tb) => resolveTabWorkspaceMeta(tb.filePath, workspaceFolders))
    const distinctScopes = new Set<string>()
    for (let i = 0; i < tabs.length; i++) {
      if (!tabs[i].filePath) continue
      distinctScopes.add(metas[i].workspaceIndex >= 0 ? `ws:${metas[i].workspaceIndex}` : `ext:${metas[i].workspaceName}`)
    }
    const multiActive = workspaceFolders.length >= 2 || distinctScopes.size >= 2

    const scopedTitleCounts = new Map<string, number>()
    for (let i = 0; i < tabs.length; i++) {
      const tb = tabs[i]
      const scopeKey = metas[i].workspaceRoot?.toLowerCase() || 'ext'
      const key = `${scopeKey}::${tb.title.toLowerCase()}`
      scopedTitleCounts.set(key, (scopedTitleCounts.get(key) || 0) + 1)
    }

    const descriptors = tabs.map((tb, idx) => {
      const meta = metas[idx]
      const scopeKey = meta.workspaceRoot?.toLowerCase() || 'ext'
      const dupInSameWs = (scopedTitleCounts.get(`${scopeKey}::${tb.title.toLowerCase()}`) || 0) > 1
      const dirPrefix = computeTabDisplayPrefix(tb.filePath, workspaceFolders, multiActive, dupInSameWs)
      return {
        id: tb.id,
        title: tb.title,
        filePath: tb.filePath,
        dirty: tb.dirty,
        tabKind: tb.tabKind || 'markdown',
        dirPrefix,
        workspaceName: meta.workspaceName
      }
    })
    return { tabDescriptors: descriptors, multiWorkspaceTabsActive: multiActive }
  }, [tabs, workspaceFolders])

  if (!ready) {
    return <div style={{ height: '100vh', background: 'var(--bg-color)' }} />
  }

  if (isPreferencesMode) {
    return (
      <Suspense fallback={<div style={{ height: '100vh', background: 'var(--bg-color)' }} />}>
        <PreferencesView
          settings={settings}
          themes={themes}
          initialSection={prefSection}
          pandocInfo={pandocInfo}
          onUpdate={updateSettings}
          onOpenThemeFolder={() => void window.markoraApi.themes.openThemesFolder()}
        />
      </Suspense>
    )
  }

  return (
    <div className="markora-app" data-testid="markora-app">
      {settings.windowStyle === 'unibody' && (
        <TitleBar
          locale={settings.locale}
          title={activeTab?.title || ''}
          dirty={Boolean(activeTab?.dirty)}
          isMaximized={isMaximized}
          alwaysOnTop={settings.alwaysOnTop}
          megaMenuOpen={megaMenuOpen}
          onToggleMegaMenu={() => {
            setMegaMenuSection('open')
            setMegaMenuOpen((v) => !v)
          }}
          onQuickMenuClick={(m, anchor) => void handleQuickMenuClick(m, anchor)}
          onOpenGlobalSearch={() => setGlobalSearchOpen(true)}
          onToggleAlwaysOnTop={() => void window.markoraApi.window.setAlwaysOnTop(!settings.alwaysOnTop)}
          onMinimize={() => void window.markoraApi.window.minimize()}
          onMaximizeOrRestore={() => void window.markoraApi.window.maximizeOrRestore().then(setIsMaximized)}
          onClose={() => void window.markoraApi.window.close()}
        />
      )}

      {settings.enableTabs && (
        <TabBar
          tabs={tabDescriptors}
          activeTabId={activeTab?.id || ''}
          locale={settings.locale}
          multiWorkspaceActive={multiWorkspaceTabsActive}
          onSelectTab={(id) => void selectTab(id)}
          onCloseTab={(id) => void closeTab(id)}
          onCloseOthers={(id) => void closeOtherTabs(id)}
          onCloseRight={(id) => void closeRightTabs(id)}
          onNewTab={() => void createNewDocument(true)}
        />
      )}

      {settings.showToolbar && !sourceMode && (
        <EditorToolbar onCommand={(cmd, payload) => void dispatchCommand(cmd, payload)} />
      )}

      <div className="markora-body">
        {settings.showSidebar && (
          <>
            <Sidebar
              settings={settings}
              workspaceFolders={workspaceFolders}
              activeWorkspaceRoot={activeWorkspaceRoot}
              openFilePaths={openFilePaths}
              locatedFilePath={locatedFilePath}
              collapsedRoots={collapsedRoots}
              workspaceViewMode={workspaceViewMode}
              directoryDriveRoots={directoryDriveRoots}
              showAllDrives={showAllDrives}
              activeFilePath={activeTab?.filePath || null}
              dirChildrenMap={dirChildrenMap}
              loadingDirs={loadingDirs}
              expandedDirs={expandedDirs}
              flatFiles={flatFiles}
              outline={outline}
              activeHeadingIndex={activeHeadingIndex}
              onChangeWorkspaceViewMode={handleChangeWorkspaceViewMode}
              onToggleShowAllDrives={handleToggleShowAllDrives}
              onToggleDirExpand={handleToggleDirExpand}
              onToggleRootCollapse={handleToggleRootCollapse}
              onLocateActiveFile={() => void handleLocateActiveFile()}
              onExpandCurrentProject={() => void handleExpandCurrentProject()}
              onExpandAllProjects={() => void handleExpandAllProjects()}
              onCollapseAll={handleCollapseAll}
              onOpenGlobalSearch={() => setGlobalSearchOpen(true)}
              onChangeTab={(tab: SidebarTab) => updateSettings({ sidebarTab: tab })}
              onToggleTreeStyle={() => updateSettings({ useTreeStyle: !settings.useTreeStyle })}
              onOpenFolder={() => void openFolderDialog()}
              onAddFolderToWorkspace={() => void addFolderToWorkspaceDialog()}
              onRemoveWorkspaceFolder={(dir) => void removeWorkspaceFolder(dir)}
              onSwitchFolder={(dir) => void switchFolder(dir)}
              onRefreshFolder={() =>
                void refreshWorkspaceListing(workspaceFoldersRef.current, { includeFlat: !settings.useTreeStyle })
              }
              onOpenFile={(fp) => void openFilePath(fp)}
              onJumpToOutline={(pos) => editorRef.current?.jumpToPos(pos)}
              onJumpToSearchMatch={async (fp, line) => {
                await openFilePath(fp)
                setTimeout(() => editorRef.current?.jumpToLine(line), 80)
              }}
              onCreateFile={(dir) => {
                setPromptConfig({
                  open: true,
                  title: t(settings.locale, 'sidebar.newFile'),
                  placeholder: 'document.md',
                  onConfirm: async (name) => {
                    const res = await window.markoraApi.library.createFile(dir, name)
                    if (res.ok && res.filePath) {
                      await refreshWorkspaceListing(workspaceFoldersRef.current, { includeFlat: !settings.useTreeStyle })
                      await openFilePath(res.filePath)
                    } else if (res.error) showToast(res.error)
                  }
                })
              }}
              onCreateFolder={(dir) => {
                setPromptConfig({
                  open: true,
                  title: t(settings.locale, 'sidebar.newFolder'),
                  placeholder: 'folder',
                  onConfirm: async (name) => {
                    const res = await window.markoraApi.library.createFolder(dir, name)
                    if (res.ok) {
                      await refreshWorkspaceListing(workspaceFoldersRef.current, { includeFlat: !settings.useTreeStyle })
                    } else if (res.error) showToast(res.error)
                  }
                })
              }}
              onContextMenuFile={(node) => void handleSidebarContextMenu(node)}
              onUpdateSettings={updateSettings}
            />
            <div id="typora-sidebar-resizer" onMouseDown={handleStartResize} />
          </>
        )}

        <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
          <FindReplacePanel
            open={findOpen}
            replaceMode={replaceMode}
            focusTrigger={findFocusTrigger}
            initialQuery={findInitialQuery}
            locale={settings.locale}
            onSearch={(params) => editorRef.current?.updateSearch(params) || { total: 0, current: 0 }}
            onReplace={(rep, all) => editorRef.current?.replaceSearchMatch(rep, all) || 0}
            onClose={() => {
              setFindOpen(false)
              editorRef.current?.clearSearch()
              editorRef.current?.focus()
            }}
          />

          {activeTab ? (
            activeTab.tabKind && activeTab.tabKind !== 'markdown' && activeTab.filePath ? (
              <Suspense fallback={<div style={{ flex: 1, background: 'var(--bg-color)' }} />}>
                <FilePreviewPane
                  kind={activeTab.tabKind}
                  filePath={activeTab.filePath}
                  title={activeTab.title}
                  content={activeTab.content}
                  fileSize={activeTab.fileSize}
                  truncated={activeTab.previewTruncated}
                  isDark={isDarkTheme}
                  locale={settings.locale}
                  onToast={showToast}
                />
              </Suspense>
            ) : (
              <MarkoraEditor
                ref={editorRef}
                docId={activeTab.id}
                initialMarkdown={activeTab.content}
                documentPath={activeTab.filePath}
                settings={settings}
                isDark={isDarkTheme}
                sourceMode={sourceMode}
                readonly={settings.readonlyMode || activeTab.isReadonly}
                onChangeMarkdown={(md, nextOutline, nextStats) => {
                  setOutline(nextOutline)
                  setStats(nextStats)
                  const targetId = activeTabIdRef.current
                  setTabs((prev) =>
                    prev.map((tb) => {
                      if (tb.id !== targetId) return tb
                      const changed = tb.content !== md
                      return changed ? { ...tb, content: md, dirty: true } : tb
                    })
                  )
                }}
                onStatsChange={setStats}
                onActiveHeadingChange={setActiveHeadingIndex}
                onRequestInsertTable={() => setTableDialogOpen(true)}
                onRequestInsertLink={() => {
                  setPromptConfig({
                    open: true,
                    title: t(settings.locale, 'fmt.hyperlink'),
                    placeholder: 'https://example.com',
                    onConfirm: (url) => editorRef.current?.execCommand('fmt:link', url)
                  })
                }}
                onToast={showToast}
                onDropExternalFile={(fp) => void openFilePath(fp)}
              />
            )
          ) : (
            <div className="markora-empty-workspace" data-testid="empty-workspace-screen">
              <div className="markora-empty-emblem">
                <FileText size={28} />
              </div>
              <h2 className="markora-empty-title">Notelia</h2>
              <p className="markora-empty-subtitle">
                {settings.locale === 'zh-CN'
                  ? '暂无打开的文档，可从左侧工作区点击打开，或直接拖入 Markdown 文件'
                  : 'No document open. Open a file from Workspace or drop a Markdown file here.'}
              </p>
              <div className="markora-empty-actions">
                <button
                  type="button"
                  className="markora-empty-btn primary"
                  data-testid="empty-new-doc-btn"
                  onClick={() => void createNewDocument(true)}
                >
                  <FilePlus size={15} />
                  <span>{settings.locale === 'zh-CN' ? '新建文档' : 'New Document'}</span>
                </button>
                <button
                  type="button"
                  className="markora-empty-btn"
                  data-testid="empty-open-file-btn"
                  onClick={() => void dispatchCommand('file:open')}
                >
                  <FolderOpen size={15} />
                  <span>{settings.locale === 'zh-CN' ? '打开文件' : 'Open File'}</span>
                </button>
                <button
                  type="button"
                  className="markora-empty-btn"
                  data-testid="empty-open-folder-btn"
                  onClick={() => void openFolderDialog()}
                >
                  <Folder size={15} />
                  <span>{settings.locale === 'zh-CN' ? '打开工作区' : 'Open Workspace'}</span>
                </button>
              </div>
              <div className="markora-empty-shortcuts">
                <div className="markora-empty-shortcut-row">
                  <span>{settings.locale === 'zh-CN' ? '新建文档' : 'New Document'}</span>
                  <kbd>Ctrl+N</kbd>
                </div>
                <div className="markora-empty-shortcut-row">
                  <span>{settings.locale === 'zh-CN' ? '打开文件' : 'Open File'}</span>
                  <kbd>Ctrl+O</kbd>
                </div>
                <div className="markora-empty-shortcut-row">
                  <span>{settings.locale === 'zh-CN' ? '快速打开' : 'Quick Open'}</span>
                  <kbd>Ctrl+P</kbd>
                </div>
                <div className="markora-empty-shortcut-row">
                  <span>{settings.locale === 'zh-CN' ? '偏好设置' : 'Preferences'}</span>
                  <kbd>Ctrl+,</kbd>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {settings.showStatusBar && (
        <FooterBar
          settings={settings}
          sourceMode={sourceMode}
          readonly={Boolean(settings.readonlyMode || activeTab?.isReadonly)}
          externallyModified={Boolean(activeTab?.externallyModified)}
          stats={
            activeTab
              ? stats
              : { words: 0, characters: 0, charactersNoSpaces: 0, lines: 0, minutes: 0, selectionWords: 0, selectionCharacters: 0 }
          }
          encoding={activeTab?.encoding || 'utf8'}
          lineEnding={activeTab?.lineEnding || (settings.preferCRLF ? 'crlf' : 'lf')}
          onToggleSidebar={() => updateSettings({ showSidebar: !settings.showSidebar })}
          onToggleSourceMode={() => activeTab && setSourceMode((v) => !v)}
          onToggleFocusMode={() => updateSettings({ isFocusMode: !settings.isFocusMode })}
          onToggleTypewriterMode={() => updateSettings({ isTypeWriterMode: !settings.isTypeWriterMode })}
          onCycleWordCountUnit={() => {
            const order: AppSettings['wordCountUnit'][] = ['words', 'characters', 'lines', 'minutes']
            const next = order[(order.indexOf(settings.wordCountUnit) + 1) % order.length]
            updateSettings({ wordCountUnit: next })
          }}
          onToggleLineEnding={() =>
            activeTab && void dispatchCommand('doc:line-ending', activeTab.lineEnding === 'crlf' ? 'lf' : 'crlf')
          }
          onChangeSpellLang={(lang) => {
            updateSettings({ spellCheckLang: lang })
            void window.markoraApi.window.setSpellCheckLang?.(lang)
          }}
          onChangeEncoding={(enc) => {
            if (!activeTab) return
            if (activeTab.filePath) {
              void reloadActiveTabFromDisk(enc)
            } else {
              setTabs((prev) => prev.map((tb) => (tb.id === activeTab.id ? { ...tb, encoding: enc } : tb)))
            }
          }}
          onResetZoom={() => void window.markoraApi.window.setZoomFactor(1)}
          onReloadExternalChange={() => void reloadActiveTabFromDisk()}
        />
      )}

      <MegaMenu
        open={megaMenuOpen}
        initialSection={megaMenuSection}
        initialPrefSection={prefSection}
        settings={settings}
        themes={themes}
        dirty={Boolean(activeTab?.dirty)}
        appVersion={appVersion}
        pandocAvailable={pandocInfo.available}
        pandocVersion={pandocInfo.version}
        onClose={() => setMegaMenuOpen(false)}
        onNewFile={() => void createNewDocument(true)}
        onOpenFileDialog={() => void dispatchCommand('file:open')}
        onOpenFolderDialog={() => void openFolderDialog()}
        onOpenRecentFile={(fp) => void openFilePath(fp)}
        onClearRecentFiles={() => updateSettings({ recentFiles: [] })}
        onImportFile={() => void handleImport()}
        onSave={() => void saveActiveTab(false)}
        onSaveAs={() => void saveActiveTab(true)}
        onExport={(pid) => void handleExport(pid)}
        onPrint={() => void window.markoraApi.export.printWindow()}
        onSelectTheme={(id) => updateSettings({ theme: id })}
        onOpenThemeFolder={() => void window.markoraApi.themes.openThemesFolder()}
        onUpdateSettings={updateSettings}
        onCloseWindow={() => void window.markoraApi.window.close()}
      />

      <DropDecisionDialog
        state={dropDecision}
        locale={settings.locale}
        onChooseCurrentTabStep1={handleChooseCurrentTabStep1}
        onResolve={resolveDropDecision}
      />

      <GlobalSearchModal
        open={globalSearchOpen}
        locale={settings.locale}
        workspaceFolders={workspaceFolders}
        openFilePaths={openFilePaths}
        onSelectMatch={async (fp, line) => {
          await openFilePath(fp)
          if (line && line > 0) {
            window.setTimeout(() => editorRef.current?.jumpToLine(line), 90)
          }
        }}
        onClose={() => setGlobalSearchOpen(false)}
      />

      <QuickOpenModal
        open={quickOpenVisible}
        locale={settings.locale}
        folderPath={folderPath}
        folderPaths={workspaceFolders}
        onSelectFile={(fp) => void openFilePath(fp)}
        onSelectFolder={(dir) => void switchFolder(dir)}
        onClose={() => setQuickOpenVisible(false)}
      />

      <InsertTableDialog
        open={tableDialogOpen}
        locale={settings.locale}
        onConfirm={(rows, cols) => editorRef.current?.execCommand('para:table', { rows, cols })}
        onClose={() => setTableDialogOpen(false)}
      />

      <TextPromptDialog
        open={promptConfig.open}
        title={promptConfig.title}
        placeholder={promptConfig.placeholder}
        initialValue={promptConfig.initialValue}
        locale={settings.locale}
        onConfirm={promptConfig.onConfirm}
        onClose={() => setPromptConfig((p) => ({ ...p, open: false }))}
      />

      <DraftRecoveryDialog
        drafts={pendingDrafts}
        locale={settings.locale}
        onRecover={(draft) => {
          const recovered: OpenTab = {
            ...makeUntitledTab(settings),
            filePath: draft.originalPath,
            title: draft.title,
            content: draft.content,
            dirty: true
          }
          setTabs([recovered])
          setActiveTabId(recovered.id)
          void window.markoraApi.document.clearDraft(draft.draftId)
          setPendingDrafts([])
        }}
        onDiscardAll={() => {
          for (const d of pendingDrafts) void window.markoraApi.document.clearDraft(d.draftId)
          setPendingDrafts([])
        }}
        onClose={() => setPendingDrafts([])}
      />

      {dragOverlayActive && (
        <div className="markora-drop-overlay" data-testid="markora-drop-overlay">
          <div className="markora-drop-overlay-box">
            {settings.locale === 'zh-CN' ? '松开以打开 Markdown 文件 / 文件夹或插入图片' : 'Drop Markdown file, folder, or image here'}
          </div>
        </div>
      )}

      {toastMsg && <div className="markora-toast" data-testid="markora-toast">{toastMsg}</div>}
    </div>
  )
}
