export type LocaleCode = 'zh-CN' | 'en-US'
export type WindowStyle = 'unibody' | 'classic'
export type SidebarTab = 'files' | 'outline' | 'search'
export type WorkspaceViewMode = 'project' | 'directory'
export type SidebarFileKind = 'markdown' | 'image' | 'text' | 'binary'
export type FileViewMode = 'tree' | 'list'
export type FileSortType = 'natural' | 'name' | 'mtime' | 'ctime'
export type SortDirection = 'asc' | 'desc'
export type LineEnding = 'lf' | 'crlf'
export type OnLaunchAction = 'new-file' | 'restore-folders' | 'restore-files-and-folders' | 'open-folder'
export type DropAction = 'open' | 'insert-link' | 'import'
export type MathAutoNumbering = 'none' | 'ams' | 'all'
export type MathCopyFormat = 'svg' | 'latex'
export type ImageInsertAction =
  | 'none'
  | 'copy-current'
  | 'copy-assets'
  | 'copy-filename-assets'
  | 'copy-custom'
  | 'upload'
export type ImageUploaderType = 'none' | 'picgo' | 'piclist' | 'custom'
export type HeadingStyle = 'atx' | 'setext'
export type UnorderedListMarker = '-' | '*' | '+'
export type OrderedListMarker = '.' | ')'
export type WordCountUnit = 'words' | 'characters' | 'lines' | 'minutes'
export type ExportFormatId =
  | 'pdf'
  | 'html'
  | 'html-plain'
  | 'image'
  | 'docx'
  | 'odt'
  | 'rtf'
  | 'epub'
  | 'latex'
  | 'mediawiki'
  | 'rst'
  | 'textile'
  | 'opml'
  | 'custom'

export interface ExportProfile {
  id: string
  name: string
  format: ExportFormatId
  theme: string // 'current' or theme id
  pageSize: 'A4' | 'Letter' | 'Legal' | 'Tabloid' | 'A3' | 'A5'
  landscape: boolean
  marginTop: string
  marginBottom: string
  marginLeft: string
  marginRight: string
  headerText: string
  footerText: string
  includeOutlineSidebar: boolean
  pageBreakBetweenTopHeadings: boolean
  appendHeadHtml: string
  appendBodyHtml: string
  customCss: string
  extraArgs: string
  afterExport: 'none' | 'open-file' | 'open-folder' | 'run-command'
  afterExportCommand: string
  readYamlOverrides: boolean
  imageFormat: 'png' | 'jpeg'
  imageQuality: number
  fileExtensions: string
}

export interface SearchServiceItem {
  caption: string
  url: string
}

export interface FontFamilyConfig {
  standard: string | null
  serif: string | null
  sansSerif: string | null
  monospace: string | null
}

/**
 * Full Markora settings schema aligned with Typora 1.14.17's 154 observed File.option keys
 * plus Markora's optional Tabs enhancement.
 */
export interface AppSettings {
  // Internal schema version for one-time non-destructive migrations
  settingsSchemaVersion?: number

  // General & Language
  locale: LocaleCode
  zoomFactor: number
  zoomByMouse: boolean
  enableDebug: boolean
  confirmBeforeQuit: boolean
  quitOnLastWindowClosed: boolean
  recordRecentFiles: boolean

  // Appearance & Window
  windowStyle: WindowStyle
  enableTabs: boolean // IDEA-style multi-tab bar (default true; migrated once for legacy profiles)
  theme: string
  darkTheme: string
  useSeparateDarkTheme: boolean
  useCustomFontSize: boolean
  customFontSize: number
  showSidebar: boolean
  sidebarWidth: number
  sidebarTab: SidebarTab
  workspaceViewMode: WorkspaceViewMode
  useTreeStyle: boolean
  showOutlineByDefault: boolean
  canCollapseOutlinePanel: boolean
  outlineMaxLevel: number
  showStatusBar: boolean
  showToolbar: boolean
  isFocusMode: boolean
  isTypeWriterMode: boolean
  alwaysOnTop: boolean
  defaultFontFamily: FontFamilyConfig
  autoHideMenuBar: boolean

  // Files & Workspace
  onLaunch: OnLaunchAction
  customLaunchFolder: string
  enableAutoSave: boolean
  saveFileOnSwitch: boolean
  recoverUnsavedDrafts: boolean
  defaultExtension: string
  preferCRLF: boolean
  preferFinalNewline: boolean
  actionWhenDropFolder: 'open' | 'insert-link'
  actionWhenDropFile: 'open' | 'insert-link'
  actionWhenDropImport: DropAction
  showHiddenFiles: boolean
  fileTreeCustomPatterns: string[]
  fileLibraryCustomPatterns: string[]
  treeSortType: FileSortType
  treeSortDir: SortDirection
  treeNoGroup: boolean
  listSortType: FileSortType
  listSortDir: SortDirection
  listNoGroup: boolean
  maxFetchCountOnFileList: number
  pinnedFolders: string[]
  recentFolders: string[]
  recentFiles: string[]

  // Editor
  indentSize: number
  codeIndentSize: number
  indentByTab: boolean
  autoPairBrackets: boolean
  autoPairMarkdown: boolean
  lineWiseCopyCut: boolean
  copyMarkdownByDefault: boolean
  expandSimpleBlock: boolean
  scrollWithCursor: boolean
  alwaysShowWordCount: boolean
  wordCountUnit: WordCountUnit
  wordsPerMinute: number
  spellCheckLang: string // 'disabled' | 'auto' | 'en-US' | etc.
  autoCorrectSpelling: boolean
  spellcheckForCodeAndLink: boolean
  readonlyMode: boolean

  // Markdown Extensions & Preferences
  strictMarkdown: boolean
  headingStyle: HeadingStyle
  ulStyle: UnorderedListMarker
  olStyle: OrderedListMarker
  enableInlineMath: boolean
  legacyInlineMathParse: boolean
  enableCodeBlockMath: boolean
  enableSubscript: boolean
  enableSuperscript: boolean
  enableHighlight: boolean
  enableDiagram: boolean
  enableAlert: boolean
  enableAutoLink: boolean
  enableEmojiAutoComplete: boolean
  showLineNumbersForFence: boolean
  noLineWrapping: boolean
  defaultCodeLang: string
  defaultCodeLangApplyMode: 'markdown' | 'menu' | 'both'
  shiftTabAutoIndent: boolean
  autoNumberingForMath: MathAutoNumbering
  allowPhysicsConflict: boolean
  mathFormatOnCopy: MathCopyFormat
  indentFirstLine: boolean
  ignoreLineBreak: boolean
  hideBrAndLineBreak: boolean
  preLinebreakOnExport: boolean
  smartQuote: boolean
  smartDash: boolean
  twoHyphensToEm: boolean
  convertSmartOnRender: boolean
  remapUnicodePunctuation: boolean

  // Images
  imageInsertAction: ImageInsertAction
  customImageStorage: string
  applyImageMoveForLocal: boolean
  applyImageMoveForWeb: boolean
  useRelativePathForImg: boolean
  relativePathWithDot: boolean
  autoEscapeImageURL: boolean
  allowImageUpload: boolean
  imageUploader: ImageUploaderType
  picgoAppPath: string
  piclistAppPath: string
  customImageUploader: string

  // Export & Pandoc
  pandocPath: string
  exportProfiles: ExportProfile[]
  lastExportProfileId: string | null
  lastExportOutputPath: string | null

  // Advanced (conf.user.json)
  searchService: SearchServiceItem[]
  keyBinding: Record<string, string>
}

export interface DocumentPayload {
  id: string
  filePath: string | null
  title: string
  content: string
  encoding: string
  lineEnding: LineEnding
  dirty: boolean
  lastModifiedMs: number | null
  isReadonly: boolean
  isOversize: boolean
  recoveredFromDraft?: boolean
}

export interface FileTreeNode {
  name: string
  baseName: string
  ext: string
  path: string
  parentPath: string
  isDirectory: boolean
  mtimeMs: number
  ctimeMs: number
  size: number
  summary?: string
  fileKind?: SidebarFileKind
  children?: FileTreeNode[]
  childrenLoaded?: boolean
}

export interface OutlineItem {
  id: string
  level: number
  text: string
  pos: number
  slug: string
}

export interface FileSearchMatch {
  line: number
  column: number
  lineText: string
  matchText: string
}

export interface FileSearchResult {
  filePath: string
  fileName: string
  parentDir: string
  projectName?: string
  fileNameMatched?: boolean
  matches: FileSearchMatch[]
}

export interface QuickOpenItem {
  kind: 'folder' | 'recent' | 'workspace'
  title: string
  path: string
  score: number
}

export interface ThemeDescriptor {
  id: string
  name: string
  cssPath: string
  isDark: boolean
  isBuiltIn: boolean
}

export interface WordCountStats {
  words: number
  characters: number
  charactersNoSpaces: number
  lines: number
  minutes: number
  selectionWords: number
  selectionCharacters: number
}

export interface ImageInsertResult {
  ok: boolean
  markdownSrc: string
  resolvedPath: string
  copiedTo?: string
  uploadedUrl?: string
  error?: string
}

export interface ExportRequest {
  profileId: string
  filePath: string | null
  title: string
  markdown: string
  renderedHtml: string
  themeId: string
  themeCss: string
  overwritePath?: string
}

export interface ExportResult {
  ok: boolean
  outputPath?: string
  warning?: string
  error?: string
  stdout?: string
}

export interface ImportResult {
  ok: boolean
  markdown?: string
  suggestedTitle?: string
  error?: string
}

export interface DraftEntry {
  draftId: string
  originalPath: string | null
  title: string
  updatedAt: number
  preview: string
  content: string
}

export interface WindowBootstrap {
  windowId: number
  settings: AppSettings
  initialFilePath: string | null
  initialFolderPath: string | null
  initialThemeCss?: {
    themeId: string
    themeCss: string
    baseUserCss: string
    themeUserCss: string
  }
  themes: ThemeDescriptor[]
  isMaximized: boolean
  isFullScreen: boolean
  systemDarkMode: boolean
  platform: NodeJS.Platform
  appVersion: string
  pandocAvailable: boolean
  pandocVersion: string | null
  userThemesDir: string
  advancedConfigPath: string
}

export interface ContextMenuItem {
  id: string
  label?: string
  type?: 'separator' | 'checkbox' | 'normal' | 'submenu'
  checked?: boolean
  enabled?: boolean
  accelerator?: string
  submenu?: ContextMenuItem[]
}

export interface ContextMenuAnchor {
  x: number
  y: number
}

export interface MarkoraApi {
  window: {
    getSyncBootstrap?(): WindowBootstrap | null
    getBootstrap(): Promise<WindowBootstrap>
    minimize(): Promise<void>
    maximizeOrRestore(): Promise<boolean>
    close(): Promise<void>
    confirmUnsaved(fileName: string): Promise<'save' | 'discard' | 'cancel'>
    confirmCloseReady(allowClose: boolean): Promise<void>
    setAlwaysOnTop(flag: boolean): Promise<boolean>
    toggleFullScreen(): Promise<boolean>
    setZoomFactor(factor: number): Promise<number>
    openNewWindow(options?: { filePath?: string; folderPath?: string }): Promise<void>
    openPreferencesWindow(section?: string): Promise<void>
    toggleDevTools(): Promise<void>
    setTitle(title: string): Promise<void>
    setSpellCheckLang?(lang: string): Promise<boolean>
    onStateChanged(cb: (state: { isMaximized: boolean; isFullScreen: boolean; systemDarkMode: boolean }) => void): () => void
    onMenuCommand(cb: (command: string, payload?: unknown) => void): () => void
    onOpenFileRequest(cb: (filePath: string) => void): () => void
    onOpenFolderRequest(cb: (folderPath: string) => void): () => void
    onCloseRequested(cb: () => void): () => void
  }
  document: {
    openDialog(): Promise<DocumentPayload | null>
    readFile(filePath: string, encoding?: string): Promise<DocumentPayload>
    saveFile(params: {
      filePath: string | null
      content: string
      encoding?: string
      lineEnding?: LineEnding
      preferFinalNewline?: boolean
    }): Promise<{ ok: boolean; filePath?: string; lastModifiedMs?: number; canceled?: boolean; error?: string }>
    saveAsDialog(params: {
      suggestedName?: string
      content: string
      encoding?: string
      lineEnding?: LineEnding
      preferFinalNewline?: boolean
    }): Promise<{ ok: boolean; filePath?: string; lastModifiedMs?: number; canceled?: boolean; error?: string }>
    saveDraft(params: { draftId: string; originalPath: string | null; title: string; content: string }): Promise<void>
    clearDraft(draftId: string): Promise<void>
    listDrafts(): Promise<DraftEntry[]>
    checkExternalChange(filePath: string, knownMtimeMs: number | null): Promise<{ changed: boolean; mtimeMs: number | null }>
    getAvailableEncodings(): Promise<string[]>
    readFilePreview(filePath: string): Promise<{
      ok: boolean
      kind: SidebarFileKind
      content?: string
      size: number
      truncated?: boolean
      error?: string
    }>
  }
  library: {
    selectFolderDialog(): Promise<string | null>
    listSystemDrives(): Promise<string[]>
    listDirectoryChildren(dirPath: string, mode?: WorkspaceViewMode): Promise<FileTreeNode[]>
    listFolderTree(folderPath: string, mode?: WorkspaceViewMode): Promise<FileTreeNode[]>
    listFolderFlat(folderPath: string | string[]): Promise<FileTreeNode[]>
    watchFolder(folderPath: string | string[] | null): Promise<void>
    onFolderChanged(cb: (event: { kind: string; path: string }) => void): () => void
    createFile(dirPath: string, fileName: string): Promise<{ ok: boolean; filePath?: string; error?: string }>
    createFolder(dirPath: string, folderName: string): Promise<{ ok: boolean; folderPath?: string; error?: string }>
    renameItem(oldPath: string, newName: string): Promise<{ ok: boolean; newPath?: string; error?: string }>
    duplicateFile(filePath: string): Promise<{ ok: boolean; newPath?: string; error?: string }>
    moveItem(srcPath: string, destDir: string): Promise<{ ok: boolean; newPath?: string; error?: string }>
    trashItem(targetPath: string): Promise<{ ok: boolean; error?: string }>
    searchInFolder(params: {
      folderPath: string
      folderPaths?: string[]
      extraFilePaths?: string[]
      includeFileNames?: boolean
      query: string
      caseSensitive: boolean
      wholeWord: boolean
      useRegexp: boolean
    }): Promise<FileSearchResult[]>
  }
  quickOpen: {
    query(params: { folderPath: string | null; folderPaths?: string[]; query: string }): Promise<QuickOpenItem[]>
  }
  images: {
    selectImageDialog(): Promise<string | null>
    handleInsertedImage(params: {
      sourcePath?: string
      dataUrl?: string
      suggestedName?: string
      documentPath: string | null
      yamlCopyTo?: string | null
      yamlRootUrl?: string | null
      actionOverride?: ImageInsertAction
    }): Promise<ImageInsertResult>
    resolveImageUrl(params: {
      src: string
      documentPath: string | null
      yamlRootUrl?: string | null
    }): Promise<{ resolvedUrl: string; localPath: string | null; exists: boolean }>
    uploadImage(localPath: string): Promise<{ ok: boolean; url?: string; stdout?: string; stderr?: string; error?: string }>
    testUploader(): Promise<{ ok: boolean; url?: string; command: string; stdout: string; stderr: string; error?: string }>
    copyAllImages(params: {
      documentPath: string | null
      targetDir?: string
      sources: string[]
      move?: boolean
    }): Promise<{ ok: boolean; mapping: Record<string, string>; targetDir?: string; error?: string }>
    deleteImageFile(localPath: string): Promise<{ ok: boolean; error?: string }>
  }
  export: {
    runExport(req: ExportRequest): Promise<ExportResult>
    importFile(filePath?: string): Promise<ImportResult>
    printWindow(): Promise<{ ok: boolean; error?: string }>
    detectPandoc(customPath?: string): Promise<{ available: boolean; path: string | null; version: string | null }>
    selectPandocBinary(): Promise<string | null>
  }
  settings: {
    getAll(): Promise<AppSettings>
    update(patch: Partial<AppSettings>): Promise<AppSettings>
    resetAdvancedConfig(): Promise<AppSettings>
    openAdvancedConfig(): Promise<void>
    onUpdated(cb: (settings: AppSettings) => void): () => void
  }
  themes: {
    list(): Promise<ThemeDescriptor[]>
    readCss(themeId: string): Promise<{ themeCss: string; baseUserCss: string; themeUserCss: string }>
    openThemesFolder(): Promise<void>
    onChanged(cb: (themes: ThemeDescriptor[]) => void): () => void
  }
  system: {
    getPathForFile(file: File): string
    inspectPath(targetPath: string): Promise<{ exists: boolean; isDirectory: boolean; isFile: boolean; ext: string; name: string }>
    openExternal(url: string): Promise<void>
    openPathDefault(targetPath: string): Promise<{ ok: boolean; error?: string }>
    revealInExplorer(targetPath: string): Promise<void>
    copyToClipboard(params: { text?: string; html?: string; imagePath?: string }): Promise<void>
    readClipboard(): Promise<{ text: string; html: string; hasImage: boolean; imageDataUrl?: string }>
    registerExplorerNewMarkdown(enable: boolean): Promise<{ ok: boolean; message: string }>
    updateMenuState(state: Record<string, boolean | string>): Promise<void>
    showContextMenu(items: ContextMenuItem[], anchor?: ContextMenuAnchor): Promise<string | null>
  }
}
