import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { MarkoraApi, WindowBootstrap } from '@shared/types'

let cachedSyncBootstrap: WindowBootstrap | null | undefined

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i)
  }
  return new TextDecoder('utf-8').decode(bytes)
}

function readSyncBootstrapFromArgv(): WindowBootstrap | null {
  if (cachedSyncBootstrap !== undefined) return cachedSyncBootstrap
  const prefix = '--markora-boot='
  const arg = (process.argv || []).find((a) => a.startsWith(prefix))
  if (!arg) {
    cachedSyncBootstrap = null
    return null
  }
  try {
    const raw = decodeBase64Utf8(arg.slice(prefix.length))
    cachedSyncBootstrap = JSON.parse(raw) as WindowBootstrap
  } catch {
    cachedSyncBootstrap = null
  }
  return cachedSyncBootstrap
}

function subscribe<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const listener = (_evt: Electron.IpcRendererEvent, ...args: unknown[]): void => {
    cb(...(args as T))
  }
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const api: MarkoraApi = {
  window: {
    getSyncBootstrap: () => readSyncBootstrapFromArgv(),
    getBootstrap: () => ipcRenderer.invoke('window:get-bootstrap'),
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximizeOrRestore: () => ipcRenderer.invoke('window:maximize-or-restore'),
    close: () => ipcRenderer.invoke('window:close'),
    confirmUnsaved: (fileName) => ipcRenderer.invoke('window:confirm-unsaved', fileName),
    confirmCloseReady: (allowClose) => ipcRenderer.invoke('window:confirm-close-ready', allowClose),
    setAlwaysOnTop: (flag) => ipcRenderer.invoke('window:set-always-on-top', flag),
    toggleFullScreen: () => ipcRenderer.invoke('window:toggle-fullscreen'),
    setZoomFactor: (factor) => ipcRenderer.invoke('window:set-zoom-factor', factor),
    openNewWindow: (opts) => ipcRenderer.invoke('window:open-new', opts),
    openPreferencesWindow: (section) => ipcRenderer.invoke('window:open-preferences', section),
    toggleDevTools: () => ipcRenderer.invoke('window:toggle-devtools'),
    setTitle: (title) => ipcRenderer.invoke('window:set-title', title),
    setSpellCheckLang: (lang) => ipcRenderer.invoke('window:set-spellcheck-lang', lang),
    onStateChanged: (cb) => subscribe('window:state-changed', cb),
    onMenuCommand: (cb) => subscribe('menu:command', cb),
    onOpenFileRequest: (cb) => subscribe('window:open-file-request', cb),
    onOpenFolderRequest: (cb) => subscribe('window:open-folder-request', cb),
    onCloseRequested: (cb) => subscribe('window:close-requested', cb)
  },
  document: {
    openDialog: () => ipcRenderer.invoke('document:open-dialog'),
    readFile: (filePath, encoding) => ipcRenderer.invoke('document:read-file', filePath, encoding),
    saveFile: (params) => ipcRenderer.invoke('document:save-file', params),
    saveAsDialog: (params) => ipcRenderer.invoke('document:save-as-dialog', params),
    saveDraft: (params) => ipcRenderer.invoke('document:save-draft', params),
    clearDraft: (draftId) => ipcRenderer.invoke('document:clear-draft', draftId),
    listDrafts: () => ipcRenderer.invoke('document:list-drafts'),
    checkExternalChange: (filePath, knownMtimeMs) =>
      ipcRenderer.invoke('document:check-external-change', filePath, knownMtimeMs),
    getAvailableEncodings: () => ipcRenderer.invoke('document:encodings'),
    readFilePreview: (filePath) => ipcRenderer.invoke('document:read-preview', filePath)
  },
  library: {
    selectFolderDialog: () => ipcRenderer.invoke('library:select-folder'),
    listSystemDrives: () => ipcRenderer.invoke('library:list-drives'),
    listDirectoryChildren: (dirPath, mode) => ipcRenderer.invoke('library:list-children', dirPath, mode),
    listFolderTree: (folderPath, mode) => ipcRenderer.invoke('library:list-tree', folderPath, mode),
    listFolderFlat: (folderPath) => ipcRenderer.invoke('library:list-flat', folderPath),
    watchFolder: (folderPath) => ipcRenderer.invoke('library:watch-folder', folderPath),
    onFolderChanged: (cb) => subscribe('library:folder-changed', cb),
    createFile: (dirPath, fileName) => ipcRenderer.invoke('library:create-file', dirPath, fileName),
    createFolder: (dirPath, folderName) => ipcRenderer.invoke('library:create-folder', dirPath, folderName),
    renameItem: (oldPath, newName) => ipcRenderer.invoke('library:rename-item', oldPath, newName),
    duplicateFile: (filePath) => ipcRenderer.invoke('library:duplicate-file', filePath),
    moveItem: (srcPath, destDir) => ipcRenderer.invoke('library:move-item', srcPath, destDir),
    trashItem: (targetPath) => ipcRenderer.invoke('library:trash-item', targetPath),
    searchInFolder: (params) => ipcRenderer.invoke('library:search', params)
  },
  quickOpen: {
    query: (params) => ipcRenderer.invoke('quick-open:query', params)
  },
  images: {
    selectImageDialog: () => ipcRenderer.invoke('images:select-dialog'),
    handleInsertedImage: (params) => ipcRenderer.invoke('images:handle-insert', params),
    resolveImageUrl: (params) => ipcRenderer.invoke('images:resolve-url', params),
    uploadImage: (localPath) => ipcRenderer.invoke('images:upload', localPath),
    testUploader: () => ipcRenderer.invoke('images:test-uploader'),
    copyAllImages: (params) => ipcRenderer.invoke('images:copy-all', params),
    deleteImageFile: (localPath) => ipcRenderer.invoke('images:delete-file', localPath)
  },
  export: {
    runExport: (req) => ipcRenderer.invoke('export:run', req),
    importFile: (filePath) => ipcRenderer.invoke('export:import', filePath),
    printWindow: () => ipcRenderer.invoke('export:print'),
    detectPandoc: (customPath) => ipcRenderer.invoke('export:detect-pandoc', customPath),
    selectPandocBinary: () => ipcRenderer.invoke('export:select-pandoc')
  },
  settings: {
    getAll: () => ipcRenderer.invoke('settings:get-all'),
    update: (patch) => ipcRenderer.invoke('settings:update', patch),
    resetAdvancedConfig: () => ipcRenderer.invoke('settings:reset-advanced'),
    openAdvancedConfig: () => ipcRenderer.invoke('settings:open-advanced'),
    onUpdated: (cb) => subscribe('settings:updated', cb)
  },
  themes: {
    list: () => ipcRenderer.invoke('themes:list'),
    readCss: (themeId) => ipcRenderer.invoke('themes:read-css', themeId),
    openThemesFolder: () => ipcRenderer.invoke('themes:open-folder'),
    onChanged: (cb) => subscribe('themes:changed', cb)
  },
  system: {
    getPathForFile: (file: File) => {
      try {
        const resolved = webUtils.getPathForFile(file)
        if (resolved) return resolved
      } catch {
        // fallback below
      }
      return (file as File & { path?: string }).path || ''
    },
    inspectPath: (targetPath) => ipcRenderer.invoke('system:inspect-path', targetPath),
    openExternal: (url) => ipcRenderer.invoke('system:open-external', url),
    openPathDefault: (targetPath) => ipcRenderer.invoke('system:open-path-default', targetPath),
    revealInExplorer: (targetPath) => ipcRenderer.invoke('system:reveal-in-explorer', targetPath),
    copyToClipboard: (params) => ipcRenderer.invoke('system:copy-clipboard', params),
    readClipboard: () => ipcRenderer.invoke('system:read-clipboard'),
    registerExplorerNewMarkdown: (enable) => ipcRenderer.invoke('system:register-win-new-md', enable),
    updateMenuState: (state) => ipcRenderer.invoke('system:update-menu-state', state),
    showContextMenu: (items, anchor) => ipcRenderer.invoke('system:show-context-menu', items, anchor)
  }
}

contextBridge.exposeInMainWorld('markoraApi', api)
