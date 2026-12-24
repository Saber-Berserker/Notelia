import fs from 'node:fs'
import path from 'node:path'
import { dialog, shell, type BrowserWindow } from 'electron'
import chokidar, { type FSWatcher } from 'chokidar'
import { minimatch } from 'minimatch'
import { SUPPORTED_MARKDOWN_EXTENSIONS } from '@shared/defaults'
import { classifyFileKind, isPathInsideFolder, normalizeFsPath } from '@shared/workspacePaths'
import type {
  AppSettings,
  FileSearchMatch,
  FileSearchResult,
  FileSortType,
  FileTreeNode,
  SortDirection,
  WorkspaceViewMode
} from '@shared/types'

/** Locked OS system directories skipped in ALL view modes */
const OS_PROTECTED_DIRS = new Set([
  '$RECYCLE.BIN',
  '$Recycle.Bin',
  'System Volume Information',
  '$WinREAgent',
  'Config.Msi',
  'Recovery',
  '.Trash'
])

const IGNORED_DIRS = new Set([
  ...OS_PROTECTED_DIRS,
  'node_modules',
  '.git',
  '.svn',
  '.hg'
])

/** Build/cache/artifact directories skipped in Project (readable docs + images) view and flat crawls */
const FLAT_IGNORED_DIRS = new Set([
  ...IGNORED_DIRS,
  'release',
  'dist',
  'out',
  'build',
  'target',
  '.vite',
  '.next',
  '.nuxt',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
  'test-results',
  'playwright-report'
])

const MAX_CHILDREN_PER_DIR = 2000
const MAX_FLAT_SCAN_DIRS = 1200
const MAX_FLAT_SCAN_MS = 900
const MAX_WATCHED_DIRS = 32
const WATCH_DEBOUNCE_MS = 350

const naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

export function shouldIncludeFile(
  relPath: string,
  fileName: string,
  showHidden: boolean,
  customPatterns: string[]
): boolean {
  if (!showHidden && fileName.startsWith('.')) return false
  const normalizedRel = relPath.replace(/\\/g, '/')
  const ext = path.extname(fileName).toLowerCase()
  let included = SUPPORTED_MARKDOWN_EXTENSIONS.includes(ext)

  for (const raw of customPatterns) {
    const pat = raw.trim()
    if (!pat) continue
    if (pat.startsWith('!')) {
      const neg = pat.slice(1).trim()
      if (neg && (minimatch(normalizedRel, neg, { dot: true, matchBase: true }) || minimatch(fileName, neg, { dot: true }))) {
        return false
      }
    } else if (minimatch(normalizedRel, pat, { dot: true, matchBase: true }) || minimatch(fileName, pat, { dot: true })) {
      included = true
    }
  }
  return included
}

export function sortNodes(
  nodes: FileTreeNode[],
  sortType: FileSortType,
  direction: SortDirection,
  groupByFolder: boolean
): FileTreeNode[] {
  const mult = direction === 'asc' ? 1 : -1
  return [...nodes].sort((a, b) => {
    if (groupByFolder && a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1
    }
    let cmp = 0
    if (sortType === 'natural') {
      cmp = naturalCollator.compare(a.name, b.name)
    } else if (sortType === 'name') {
      cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase())
    } else if (sortType === 'mtime') {
      cmp = a.mtimeMs - b.mtimeMs
    } else if (sortType === 'ctime') {
      cmp = a.ctimeMs - b.ctimeMs
    }
    return cmp * mult
  })
}

async function readSummarySnippetAsync(filePath: string): Promise<string> {
  let fh: fs.promises.FileHandle | null = null
  try {
    fh = await fs.promises.open(filePath, 'r')
    const buf = Buffer.alloc(480)
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    return buf
      .subarray(0, bytesRead)
      .toString('utf8')
      .replace(/^---[\s\S]*?---\s*/, '')
      .replace(/[#>*`_\[\]!()-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140)
  } catch {
    return ''
  } finally {
    if (fh) await fh.close().catch(() => undefined)
  }
}

const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const ILLEGAL_FILENAME_CHARS_RE = /[<>:"/\\|?*\x00-\x1f]/

/**
 * Validates user-supplied file or folder names against path traversal and Windows reserved/illegal characters.
 */
export function validateFileSystemName(rawName: string): { ok: boolean; error?: string } {
  const name = rawName.trim()
  if (!name) return { ok: false, error: 'Name cannot be empty' }
  if (name === '.' || name === '..' || name.includes('..')) {
    return { ok: false, error: 'Invalid name: path traversal is not allowed' }
  }
  if (ILLEGAL_FILENAME_CHARS_RE.test(name)) {
    return { ok: false, error: 'Invalid characters in name (< > : " / \\ | ? *)' }
  }
  if (WINDOWS_RESERVED_NAME_RE.test(name)) {
    return { ok: false, error: `Reserved system name is not allowed: ${name}` }
  }
  if (/[. ]$/.test(name)) {
    return { ok: false, error: 'Name cannot end with a space or dot' }
  }
  return { ok: true }
}

export class LibraryService {
  private readonly watchers = new Map<number, { watcher: FSWatcher; timer: ReturnType<typeof setTimeout> | null }>()

  async selectFolderDialog(win: BrowserWindow | null): Promise<string | null> {
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory']
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0]
  }

  /**
   * Lists accessible filesystem drive roots non-blockingly (e.g. ['C:\\', 'D:\\'] on Windows, ['/'] on POSIX).
   */
  async listSystemDrives(): Promise<string[]> {
    if (process.platform !== 'win32') return ['/']
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
    const checks = await Promise.all(
      letters.map(async (ch) => {
        const root = `${ch}:\\`
        try {
          await fs.promises.access(root, fs.constants.R_OK)
          return root
        } catch {
          return null
        }
      })
    )
    return checks.filter((d): d is string => Boolean(d))
  }

  /**
   * Fast bounded async probe: checks whether `dirPath` contains at least one readable doc or viewable image
   * (short-circuits immediately on the very first match; strictly capped at depth 4 / 60 dirs / 25ms).
   */
  private async dirHasReadableContent(dirPath: string, settings: AppSettings, rootForRel: string): Promise<boolean> {
    const startedAt = Date.now()
    const queue: Array<{ dir: string; depth: number }> = [{ dir: dirPath, depth: 0 }]
    let visited = 0

    while (queue.length > 0 && visited < 60 && Date.now() - startedAt < 25) {
      const current = queue.shift()!
      visited += 1
      let entries: fs.Dirent[]
      try {
        entries = await fs.promises.readdir(current.dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (entry.isFile()) {
          if (!settings.showHiddenFiles && entry.name.startsWith('.')) continue
          const kind = classifyFileKind(entry.name)
          if (kind === 'image') return true
          const full = path.join(current.dir, entry.name)
          const rel = path.relative(rootForRel, full)
          if (shouldIncludeFile(rel, entry.name, settings.showHiddenFiles, settings.fileTreeCustomPatterns)) {
            return true
          }
        } else if (entry.isDirectory() && current.depth < 4) {
          if (FLAT_IGNORED_DIRS.has(entry.name)) continue
          if (!settings.showHiddenFiles && entry.name.startsWith('.')) continue
          queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 })
        }
      }
    }
    return false
  }

  /**
   * Non-blocking single-level directory listing (lazy tree loading).
   * - `project` mode: displays only readable documents (Markdown/text) and viewable images,
   *   and hides empty/code-only/build subfolders automatically.
   * - `directory` mode: displays all files and subdirectories directly as on disk (1-level lazy).
   */
  async listDirectoryChildren(
    dirPath: string,
    settings: AppSettings,
    mode: WorkspaceViewMode = 'project',
    rootForRel?: string
  ): Promise<FileTreeNode[]> {
    if (!dirPath) return []
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(dirPath, { withFileTypes: true })
    } catch {
      return []
    }

    const baseRoot = rootForRel || dirPath
    const candidates: Array<{ entry: fs.Dirent; full: string; isDir: boolean; fileKind?: FileTreeNode['fileKind'] }> = []

    for (const entry of entries) {
      if (candidates.length >= MAX_CHILDREN_PER_DIR) break
      if (entry.isDirectory()) {
        if (OS_PROTECTED_DIRS.has(entry.name)) continue
        if (mode === 'project') {
          if (FLAT_IGNORED_DIRS.has(entry.name)) continue
          if (!settings.showHiddenFiles && entry.name.startsWith('.')) continue
        } else if (!settings.showHiddenFiles && entry.name.startsWith('.')) {
          continue
        }
        candidates.push({ entry, full: path.join(dirPath, entry.name), isDir: true })
      } else if (entry.isFile()) {
        if (!settings.showHiddenFiles && entry.name.startsWith('.')) continue
        const full = path.join(dirPath, entry.name)
        const fileKind = classifyFileKind(entry.name)
        if (mode === 'project') {
          const rel = path.relative(baseRoot, full)
          const isReadableDoc = shouldIncludeFile(rel, entry.name, settings.showHiddenFiles, settings.fileTreeCustomPatterns)
          const isImage = fileKind === 'image'
          if (!isReadableDoc && !isImage) continue
        }
        candidates.push({ entry, full, isDir: false, fileKind })
      }
    }

    const items: FileTreeNode[] = []
    const CHUNK = 24
    for (let i = 0; i < candidates.length; i += CHUNK) {
      const slice = candidates.slice(i, i + CHUNK)
      const batch = await Promise.all(
        slice.map(async ({ entry, full, isDir, fileKind }): Promise<FileTreeNode | null> => {
          try {
            if (isDir && mode === 'project') {
              const hasReadable = await this.dirHasReadableContent(full, settings, baseRoot)
              if (!hasReadable) return null
            }
            const stat = await fs.promises.stat(full)
            if (isDir) {
              return {
                name: entry.name,
                baseName: entry.name,
                ext: '',
                path: full,
                parentPath: dirPath,
                isDirectory: true,
                mtimeMs: stat.mtimeMs,
                ctimeMs: stat.ctimeMs,
                size: 0,
                childrenLoaded: false
              }
            }
            const ext = path.extname(entry.name)
            return {
              name: entry.name,
              baseName: ext ? entry.name.slice(0, -ext.length) : entry.name,
              ext,
              path: full,
              parentPath: dirPath,
              isDirectory: false,
              mtimeMs: stat.mtimeMs,
              ctimeMs: stat.ctimeMs,
              size: stat.size,
              fileKind
            }
          } catch {
            return null
          }
        })
      )
      for (const node of batch) {
        if (node) items.push(node)
      }
    }

    return sortNodes(items, settings.treeSortType, settings.treeSortDir, !settings.treeNoGroup)
  }

  /**
   * Lists the top-level children of a workspace root lazily (1 level deep).
   * Subfolders load their own children on demand via `listDirectoryChildren`.
   */
  async listFolderTree(
    rootFolder: string,
    settings: AppSettings,
    mode: WorkspaceViewMode = 'project'
  ): Promise<FileTreeNode[]> {
    return this.listDirectoryChildren(rootFolder, settings, mode, rootFolder)
  }

  /**
   * Non-blocking BFS flat file scan across one or more workspace roots with strict
   * time/directory budgets so large repos or drive roots never freeze Electron's main process.
   */
  async listFolderFlat(rootFoldersInput: string | string[], settings: AppSettings): Promise<FileTreeNode[]> {
    const roots = (Array.isArray(rootFoldersInput) ? rootFoldersInput : [rootFoldersInput]).filter(Boolean)
    if (roots.length === 0) return []

    const files: FileTreeNode[] = []
    const seenPaths = new Set<string>()
    const limit = settings.maxFetchCountOnFileList || 500
    const startedAt = Date.now()
    let scannedDirs = 0

    // BFS queue: explores shallower workspace directories first
    const queue: Array<{ root: string; dir: string; depth: number }> = roots.map((root) => ({
      root,
      dir: root,
      depth: 0
    }))

    while (queue.length > 0 && files.length < limit && scannedDirs < MAX_FLAT_SCAN_DIRS) {
      if (Date.now() - startedAt > MAX_FLAT_SCAN_MS) break
      const current = queue.shift()!
      scannedDirs += 1
      if (scannedDirs % 25 === 0) {
        await yieldToEventLoop()
      }

      let entries: fs.Dirent[]
      try {
        entries = await fs.promises.readdir(current.dir, { withFileTypes: true })
      } catch {
        continue
      }

      for (const entry of entries) {
        if (files.length >= limit) break
        const full = path.join(current.dir, entry.name)
        if (entry.isDirectory()) {
          if (current.depth >= 6) continue
          if (FLAT_IGNORED_DIRS.has(entry.name)) continue
          if (!settings.showHiddenFiles && entry.name.startsWith('.')) continue
          queue.push({ root: current.root, dir: full, depth: current.depth + 1 })
        } else if (entry.isFile()) {
          const key = full.toLowerCase()
          if (seenPaths.has(key)) continue
          const rel = path.relative(current.root, full)
          if (!shouldIncludeFile(rel, entry.name, settings.showHiddenFiles, settings.fileLibraryCustomPatterns)) continue
          seenPaths.add(key)
          try {
            const stat = await fs.promises.stat(full)
            const ext = path.extname(entry.name)
            const summary = await readSummarySnippetAsync(full)
            files.push({
              name: entry.name,
              baseName: ext ? entry.name.slice(0, -ext.length) : entry.name,
              ext,
              path: full,
              parentPath: path.relative(current.root, current.dir) || path.basename(current.root) || '/',
              isDirectory: false,
              mtimeMs: stat.mtimeMs,
              ctimeMs: stat.ctimeMs,
              size: stat.size,
              summary
            })
          } catch {
            // Skip unreadable file
          }
        }
      }
    }

    return sortNodes(files, settings.listSortType, settings.listSortDir, false)
  }

  /**
   * Shallow (`depth: 0`) debounced watcher for active workspace root(s) / expanded dirs.
   * Never spawns deep recursive watchers across whole drives or node_modules.
   */
  watchFolder(
    windowId: number,
    folderInput: string | string[] | null,
    onEvent: (evt: { kind: string; path: string }) => void
  ): void {
    this.unwatchWindow(windowId)
    if (!folderInput) return
    const rawList = Array.isArray(folderInput) ? folderInput : [folderInput]
    const targets: string[] = []
    const seen = new Set<string>()
    for (const dir of rawList) {
      if (!dir) continue
      const key = dir.toLowerCase()
      if (seen.has(key)) continue
      try {
        if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
          seen.add(key)
          targets.push(dir)
        }
      } catch {
        // Ignore inaccessible paths
      }
      if (targets.length >= MAX_WATCHED_DIRS) break
    }
    if (targets.length === 0) return

    const watcher = chokidar.watch(targets, {
      ignored: (p) => IGNORED_DIRS.has(path.basename(p)),
      ignoreInitial: true,
      depth: 0,
      awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 80 }
    })

    const state = { watcher, timer: null as ReturnType<typeof setTimeout> | null }
    const emitDebounced = (kind: string, p: string): void => {
      if (state.timer) clearTimeout(state.timer)
      state.timer = setTimeout(() => {
        state.timer = null
        onEvent({ kind, path: p })
      }, WATCH_DEBOUNCE_MS)
    }

    watcher.on('add', (p) => emitDebounced('add', p))
    watcher.on('unlink', (p) => emitDebounced('unlink', p))
    watcher.on('addDir', (p) => emitDebounced('addDir', p))
    watcher.on('unlinkDir', (p) => emitDebounced('unlinkDir', p))
    watcher.on('error', () => {
      // Swallow OS permission errors (e.g. Windows System Volume Information) cleanly
    })

    this.watchers.set(windowId, state)
  }

  unwatchWindow(windowId: number): void {
    const existing = this.watchers.get(windowId)
    if (existing) {
      if (existing.timer) clearTimeout(existing.timer)
      void existing.watcher.close()
      this.watchers.delete(windowId)
    }
  }

  createFile(dirPath: string, fileName: string, defaultExt = '.md'): { ok: boolean; filePath?: string; error?: string } {
    try {
      const check = validateFileSystemName(fileName)
      if (!check.ok) return { ok: false, error: check.error }
      const trimmed = fileName.trim()
      const cleanName = path.extname(trimmed) ? trimmed : `${trimmed}${defaultExt}`
      const target = path.resolve(dirPath, cleanName)
      if (path.dirname(target) !== path.resolve(dirPath)) {
        return { ok: false, error: 'Invalid target path' }
      }
      if (fs.existsSync(target)) {
        return { ok: false, error: 'File with the same name already exists at target path' }
      }
      fs.mkdirSync(dirPath, { recursive: true })
      fs.writeFileSync(target, '', 'utf8')
      return { ok: true, filePath: target }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  createFolder(dirPath: string, folderName: string): { ok: boolean; folderPath?: string; error?: string } {
    try {
      const check = validateFileSystemName(folderName)
      if (!check.ok) return { ok: false, error: check.error }
      const target = path.resolve(dirPath, folderName.trim())
      if (path.dirname(target) !== path.resolve(dirPath)) {
        return { ok: false, error: 'Invalid target path' }
      }
      if (fs.existsSync(target)) {
        return { ok: false, error: 'Folder with the same name already exists at target path' }
      }
      fs.mkdirSync(target, { recursive: true })
      return { ok: true, folderPath: target }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  renameItem(oldPath: string, newName: string): { ok: boolean; newPath?: string; error?: string } {
    try {
      const check = validateFileSystemName(newName)
      if (!check.ok) return { ok: false, error: check.error }
      const parentDir = path.resolve(path.dirname(oldPath))
      const newPath = path.resolve(parentDir, newName.trim())
      if (path.dirname(newPath) !== parentDir) {
        return { ok: false, error: 'Invalid target path' }
      }
      if (oldPath !== newPath && fs.existsSync(newPath)) {
        return { ok: false, error: 'Target already exists' }
      }
      fs.renameSync(oldPath, newPath)
      return { ok: true, newPath }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  duplicateFile(filePath: string): { ok: boolean; newPath?: string; error?: string } {
    try {
      const dir = path.dirname(filePath)
      const ext = path.extname(filePath)
      const stem = path.basename(filePath, ext)
      let idx = 1
      let candidate = path.join(dir, `${stem} copy${ext}`)
      while (fs.existsSync(candidate)) {
        idx += 1
        candidate = path.join(dir, `${stem} copy ${idx}${ext}`)
      }
      fs.copyFileSync(filePath, candidate)
      return { ok: true, newPath: candidate }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  moveItem(srcPath: string, destDir: string): { ok: boolean; newPath?: string; error?: string } {
    try {
      const dest = path.join(destDir, path.basename(srcPath))
      if (fs.existsSync(dest)) {
        return { ok: false, error: 'Target already exists' }
      }
      fs.renameSync(srcPath, dest)
      return { ok: true, newPath: dest }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async trashItem(targetPath: string): Promise<{ ok: boolean; error?: string }> {
    try {
      await shell.trashItem(targetPath)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async searchInFolder(
    params: {
      folderPath: string
      folderPaths?: string[]
      extraFilePaths?: string[]
      includeFileNames?: boolean
      query: string
      caseSensitive: boolean
      wholeWord: boolean
      useRegexp: boolean
    },
    settings: AppSettings
  ): Promise<FileSearchResult[]> {
    const roots =
      params.folderPaths && params.folderPaths.length > 0
        ? params.folderPaths
        : params.folderPath
          ? [params.folderPath]
          : []
    const extraFiles = (params.extraFilePaths || []).filter(Boolean)
    if ((roots.length === 0 && extraFiles.length === 0) || !params.query.trim()) return []
    const includeFileNames = params.includeFileNames !== false

    let regex: RegExp
    let fileNameRegex: RegExp
    try {
      const pattern = params.useRegexp ? params.query : params.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const wrapped = params.wholeWord ? `\\b${pattern}\\b` : pattern
      regex = new RegExp(wrapped, params.caseSensitive ? 'g' : 'gi')
      fileNameRegex = new RegExp(pattern, params.caseSensitive ? '' : 'i')
    } catch {
      return []
    }

    const resolveProjectName = (fp: string): string => {
      let bestRoot = ''
      for (const r of roots) {
        const normR = normalizeFsPath(r)
        if (normR && isPathInsideFolder(fp, normR) && normR.length > bestRoot.length) {
          bestRoot = normR
        }
      }
      if (bestRoot) {
        return bestRoot.split(/[\\/]/).filter(Boolean).pop() || bestRoot
      }
      const parent = path.dirname(fp)
      return parent.split(/[\\/]/).filter(Boolean).pop() || parent
    }

    const files = roots.length > 0 ? await this.listFolderFlat(roots, settings) : []
    const seen = new Set(files.map((f) => f.path.toLowerCase()))

    // Also include currently open documents outside mounted roots so Global Search never misses an open tab
    for (const extra of extraFiles) {
      const key = extra.toLowerCase()
      if (seen.has(key)) continue
      try {
        const stat = await fs.promises.stat(extra)
        if (!stat.isFile()) continue
        const name = path.basename(extra)
        const ext = path.extname(name)
        seen.add(key)
        files.push({
          name,
          baseName: ext ? name.slice(0, -ext.length) : name,
          ext,
          path: extra,
          parentPath: path.basename(path.dirname(extra)) || '/',
          isDirectory: false,
          mtimeMs: stat.mtimeMs,
          ctimeMs: stat.ctimeMs,
          size: stat.size
        })
      } catch {
        // Skip inaccessible extra file
      }
    }

    const results: FileSearchResult[] = []
    let totalMatches = 0

    for (let idx = 0; idx < files.length; idx++) {
      if (totalMatches >= 500 && results.length >= 200) break
      if (idx > 0 && idx % 20 === 0) await yieldToEventLoop()
      const file = files[idx]
      const fileKind = file.fileKind || classifyFileKind(file.path)
      const fileNameMatched = includeFileNames && fileNameRegex.test(file.name)
      const matches: FileSearchMatch[] = []

      if (totalMatches < 500 && file.size <= 3 * 1024 * 1024 && fileKind !== 'image' && fileKind !== 'binary') {
        let text: string | null = null
        try {
          text = await fs.promises.readFile(file.path, 'utf8')
        } catch {
          text = null
        }
        if (text !== null) {
          const lines = text.split(/\r?\n/)
          for (let i = 0; i < lines.length; i++) {
            regex.lastIndex = 0
            const m = regex.exec(lines[i])
            if (m) {
              matches.push({
                line: i + 1,
                column: m.index + 1,
                lineText: lines[i].slice(0, 220),
                matchText: m[0]
              })
              totalMatches += 1
              if (matches.length >= 25 || totalMatches >= 500) break
            }
          }
        }
      }

      if (fileNameMatched || matches.length > 0) {
        results.push({
          filePath: file.path,
          fileName: file.name,
          parentDir: file.parentPath,
          projectName: resolveProjectName(file.path),
          fileNameMatched,
          matches
        })
      }
    }

    // Prioritize filename matches first, then higher content match counts
    results.sort((a, b) => {
      if (Boolean(a.fileNameMatched) !== Boolean(b.fileNameMatched)) {
        return a.fileNameMatched ? -1 : 1
      }
      return b.matches.length - a.matches.length
    })

    return results
  }

  dispose(): void {
    for (const [, entry] of this.watchers) {
      if (entry.timer) clearTimeout(entry.timer)
      void entry.watcher.close()
    }
    this.watchers.clear()
  }
}
