/**
 * Pure filesystem path helpers for IDEA-style multi-tab & multi-root workspace coverage checks.
 * Handles Windows drive paths (C:\...), UNC paths (\\server\share\...), and POSIX paths (/...).
 */

export function normalizeFsPath(rawPath: string): string {
  const trimmed = (rawPath || '').trim()
  if (!trimmed) return ''
  const isUnc = trimmed.startsWith('\\\\') || trimmed.startsWith('//')
  const isWinDrive = /^[a-zA-Z]:[\\/]/.test(trimmed) || /^[a-zA-Z]:$/.test(trimmed)

  if (isUnc) {
    const body = trimmed.replace(/\//g, '\\').replace(/^\\+/, '').replace(/\\+$/, '')
    return body ? `\\\\${body}` : ''
  }

  if (isWinDrive) {
    let norm = trimmed.replace(/\//g, '\\').replace(/\\+/g, '\\')
    // Keep trailing backslash strictly for drive root like "D:\"
    if (/^[a-zA-Z]:$/.test(norm)) return `${norm}\\`
    if (/^[a-zA-Z]:\\$/.test(norm)) return norm
    return norm.replace(/\\+$/, '')
  }

  // POSIX fallback
  const posix = trimmed.replace(/\/+/g, '/')
  return posix.length > 1 ? posix.replace(/\/+$/, '') : posix
}

/**
 * Returns true if the normalized path is a filesystem / drive / UNC share root
 * (e.g. `D:\`, `C:\`, `/`, `\\server\share`), which should NOT be used as an auto-merged single workspace root.
 */
export function isDriveOrFsRoot(rawPath: string): boolean {
  const norm = normalizeFsPath(rawPath)
  if (!norm) return false
  if (/^[a-zA-Z]:\\$/.test(norm)) return true
  if (norm === '/') return true
  if (norm.startsWith('\\\\')) {
    const parts = norm.slice(2).split('\\').filter(Boolean)
    return parts.length <= 2
  }
  return false
}

export function getParentDir(filePath: string): string {
  const norm = normalizeFsPath(filePath)
  if (!norm) return ''

  if (/^[a-zA-Z]:\\$/.test(norm) || norm === '/') return norm

  const sep = norm.includes('\\') ? '\\' : '/'
  const idx = norm.lastIndexOf(sep)
  if (idx < 0) return ''
  if (sep === '\\' && idx === 2 && /^[a-zA-Z]:\\/.test(norm)) {
    return norm.slice(0, 3)
  }
  if (sep === '/' && idx === 0) return '/'
  return norm.slice(0, idx)
}

function compareKey(p: string): string {
  return p.includes('\\') || /^[a-zA-Z]:/.test(p) ? p.toLowerCase() : p
}

export function isPathInsideFolder(targetPath: string, folderPath: string): boolean {
  const normTarget = normalizeFsPath(targetPath)
  const normFolder = normalizeFsPath(folderPath)
  if (!normTarget || !normFolder) return false

  const t = compareKey(normTarget)
  const f = compareKey(normFolder)
  if (t === f) return true

  const sep = f.includes('\\') ? '\\' : '/'
  const prefix = f.endsWith(sep) ? f : `${f}${sep}`
  return t.startsWith(prefix)
}

function splitPathSegments(normPath: string): { root: string; sep: string; segments: string[] } | null {
  if (!normPath) return null
  if (normPath.startsWith('\\\\')) {
    const parts = normPath.slice(2).split('\\').filter(Boolean)
    if (parts.length < 2) return null
    return {
      root: `\\\\${parts[0]}\\${parts[1]}`,
      sep: '\\',
      segments: parts.slice(2)
    }
  }
  if (/^[a-zA-Z]:/.test(normPath)) {
    const drive = `${normPath[0].toUpperCase()}:`
    const rest = normPath.slice(2).replace(/^\\+/, '')
    return {
      root: `${drive}\\`,
      sep: '\\',
      segments: rest ? rest.split('\\').filter(Boolean) : []
    }
  }
  if (normPath.startsWith('/')) {
    return {
      root: '/',
      sep: '/',
      segments: normPath.slice(1).split('/').filter(Boolean)
    }
  }
  return null
}

/**
 * Computes the deepest common ancestor directory covering all provided directories.
 * Returns null if paths reside on incompatible roots (e.g. C:\ vs D:\).
 */
export function computeCommonAncestorDir(dirs: string[]): string | null {
  const parsed = dirs
    .map((d) => normalizeFsPath(d))
    .filter(Boolean)
    .map((d) => splitPathSegments(d))
    .filter((p): p is NonNullable<typeof p> => p !== null)

  if (parsed.length === 0) return null
  const first = parsed[0]
  const rootKey = compareKey(first.root)

  for (let i = 1; i < parsed.length; i++) {
    if (compareKey(parsed[i].root) !== rootKey) {
      return null
    }
  }

  let commonLen = first.segments.length
  for (let i = 1; i < parsed.length; i++) {
    const cur = parsed[i].segments
    const limit = Math.min(commonLen, cur.length)
    let matched = 0
    while (matched < limit && compareKey(first.segments[matched]) === compareKey(cur[matched])) {
      matched += 1
    }
    commonLen = matched
  }

  if (commonLen === 0) return first.root
  const joined = first.segments.slice(0, commonLen).join(first.sep)
  return first.root.endsWith(first.sep) ? `${first.root}${joined}` : `${first.root}${first.sep}${joined}`
}

/**
 * Adds `addedDir` to an existing multi-root workspace list cleanly:
 * - No-op if `addedDir` is already covered by an existing root.
 * - Drops narrower existing roots that are strictly inside `addedDir`.
 */
export function mergeWorkspaceFolders(existingFolders: string[], addedDir: string): string[] {
  const normAdd = normalizeFsPath(addedDir)
  const normExisting = existingFolders.map(normalizeFsPath).filter(Boolean)
  if (!normAdd) return normExisting
  if (normExisting.some((root) => isPathInsideFolder(normAdd, root))) {
    return normExisting
  }
  const kept = normExisting.filter((root) => !isPathInsideFolder(root, normAdd))
  return [...kept, normAdd]
}

export interface WorkspaceCoveragePlan {
  needsUpdate: boolean
  strategy: 'already-covered' | 'common-ancestor' | 'multi-root'
  droppedDir: string
  commonDir: string | null
  reason: 'already-covered' | 'common-ancestor' | 'drive-root' | 'cross-drive' | 'multi-root-active'
}

/**
 * Determines whether dropping `droppedFilePath` into the current window requires updating
 * the active workspace folder(s):
 * - Already inside any active workspace root -> `already-covered` (no prompt needed)
 * - Near sibling directories under a real non-root folder -> `common-ancestor` (merge into shared parent)
 * - Common parent degrades to a drive root (e.g. `D:\`), cross-drive (`C:\` vs `D:\`),
 *   or already using multi-root workspace -> `multi-root` (mount both roots side-by-side without pulling in D:\)
 */
export function computeWorkspaceCoveragePlan(
  currentFoldersInput: string | string[] | null,
  openFilePaths: string[],
  droppedFilePath: string
): WorkspaceCoveragePlan {
  const currentFolders = (
    Array.isArray(currentFoldersInput)
      ? currentFoldersInput
      : currentFoldersInput
        ? [currentFoldersInput]
        : []
  )
    .map(normalizeFsPath)
    .filter(Boolean)

  const droppedDir = getParentDir(droppedFilePath)
  if (currentFolders.some((root) => isPathInsideFolder(droppedFilePath, root))) {
    return {
      needsUpdate: false,
      strategy: 'already-covered',
      droppedDir,
      commonDir: currentFolders[0] ?? null,
      reason: 'already-covered'
    }
  }

  const dirsToCover: string[] = [...currentFolders]
  for (const fp of openFilePaths) {
    const dir = getParentDir(fp)
    if (dir) dirsToCover.push(dir)
  }
  if (droppedDir) dirsToCover.push(droppedDir)

  const commonDir = computeCommonAncestorDir(dirsToCover)

  // Cross-drive (e.g. C:\ vs D:\) -> multi-root side-by-side workspace
  if (!commonDir) {
    return {
      needsUpdate: true,
      strategy: 'multi-root',
      droppedDir,
      commonDir: null,
      reason: 'cross-drive'
    }
  }

  // Common ancestor degrades to entire drive/FS root (e.g. D:\办公\...\typora-clone + D:\笔记 -> D:\)
  // -> use VS Code/IDEA style multi-root workspace so unrelated drive folders are never pulled in!
  if (isDriveOrFsRoot(commonDir) && currentFolders.length > 0 && !isDriveOrFsRoot(droppedDir)) {
    return {
      needsUpdate: true,
      strategy: 'multi-root',
      droppedDir,
      commonDir,
      reason: 'drive-root'
    }
  }

  // Already in multi-root mode -> append new folder cleanly as another root
  if (currentFolders.length > 1) {
    return {
      needsUpdate: true,
      strategy: 'multi-root',
      droppedDir,
      commonDir,
      reason: 'multi-root-active'
    }
  }

  if (currentFolders.length === 1 && compareKey(commonDir) === compareKey(currentFolders[0])) {
    return {
      needsUpdate: false,
      strategy: 'already-covered',
      droppedDir,
      commonDir,
      reason: 'already-covered'
    }
  }

  return {
    needsUpdate: true,
    strategy: 'common-ancestor',
    droppedDir,
    commonDir,
    reason: 'common-ancestor'
  }
}

export const VIEWABLE_IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.bmp',
  '.ico',
  '.avif'
])

export const MARKDOWN_READABLE_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.mmd',
  '.mkd',
  '.mdwn',
  '.mdown',
  '.mdtxt',
  '.mdtext',
  '.txt',
  '.text'
])

export const READONLY_TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.jsonc',
  '.hjson',
  '.css',
  '.scss',
  '.less',
  '.html',
  '.htm',
  '.xml',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.env',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.bat',
  '.cmd',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.php',
  '.rb',
  '.swift',
  '.sql',
  '.log',
  '.csv',
  '.tsv',
  '.gitignore',
  '.npmrc',
  '.editorconfig',
  '.vue',
  '.svelte',
  '.graphql',
  '.proto',
  '.tex',
  '.rst'
])

const KNOWN_TEXT_BASENAMES = new Set([
  'dockerfile',
  'makefile',
  'license',
  'readme',
  'changelog',
  '.gitignore',
  '.gitattributes',
  '.npmrc',
  '.editorconfig',
  '.env'
])

export function classifyFileKind(fileName: string): 'markdown' | 'image' | 'text' | 'binary' {
  const lower = (fileName || '').trim().toLowerCase()
  const dotIdx = lower.lastIndexOf('.')
  const ext = dotIdx > 0 ? lower.slice(dotIdx) : ''
  if (ext && MARKDOWN_READABLE_EXTENSIONS.has(ext)) return 'markdown'
  if (ext && VIEWABLE_IMAGE_EXTENSIONS.has(ext)) return 'image'
  if ((ext && READONLY_TEXT_EXTENSIONS.has(ext)) || KNOWN_TEXT_BASENAMES.has(lower)) return 'text'
  return 'binary'
}

export const WORKSPACE_COLOR_IDS = ['blue', 'emerald', 'amber', 'violet', 'rose', 'cyan'] as const
export type WorkspaceColorId = (typeof WORKSPACE_COLOR_IDS)[number] | 'external'

export function getWorkspaceColorId(workspaceIndex: number): WorkspaceColorId {
  if (workspaceIndex < 0) return 'external'
  return WORKSPACE_COLOR_IDS[workspaceIndex % WORKSPACE_COLOR_IDS.length]
}

export interface TabWorkspaceMeta {
  workspaceIndex: number
  workspaceRoot: string | null
  workspaceName: string
  colorId: WorkspaceColorId
}

/**
 * Resolves which mounted workspace root a tab's file belongs to (picking the deepest matching root),
 * returning its deterministic IDEA File Colors slot and workspace display name.
 */
export function resolveTabWorkspaceMeta(filePath: string | null, workspaceFolders: string[]): TabWorkspaceMeta {
  if (!filePath || workspaceFolders.length === 0) {
    return { workspaceIndex: -1, workspaceRoot: null, workspaceName: '', colorId: 'external' }
  }
  let bestIdx = -1
  let bestLen = -1
  for (let i = 0; i < workspaceFolders.length; i++) {
    const root = normalizeFsPath(workspaceFolders[i])
    if (!root) continue
    if (isPathInsideFolder(filePath, root) && root.length > bestLen) {
      bestIdx = i
      bestLen = root.length
    }
  }
  if (bestIdx < 0) {
    const parent = getParentDir(filePath)
    const fallbackName = parent.split(/[\\/]/).filter(Boolean).pop() || parent
    return {
      workspaceIndex: -1,
      workspaceRoot: null,
      workspaceName: fallbackName,
      colorId: 'external'
    }
  }
  const matchedRoot = normalizeFsPath(workspaceFolders[bestIdx])
  const name = matchedRoot.split(/[\\/]/).filter(Boolean).pop() || matchedRoot
  return {
    workspaceIndex: bestIdx,
    workspaceRoot: matchedRoot,
    workspaceName: name,
    colorId: getWorkspaceColorId(bestIdx)
  }
}

/**
 * Computes the IntelliJ IDEA-style directory prefix displayed before a tab's filename
 * (e.g. `typora-clone/` and `笔记/` -> `typora-clone/测试笔记.md`, `笔记/Steam挂刀.md`).
 * - Single workspace without duplicate filenames -> returns '' (clean bare filename).
 * - Multiple projects/workspaces active -> always returns `<projectOrDirName>/` (or `<project>/<subDir>/`
 *   when two open tabs inside the same workspace share the same filename).
 */
export function computeTabDisplayPrefix(
  filePath: string | null,
  workspaceFolders: string[],
  multiProjectActive: boolean,
  hasDuplicateTitleInSameWorkspace = false
): string {
  if (!filePath) return ''
  if (!multiProjectActive && !hasDuplicateTitleInSameWorkspace) return ''

  const meta = resolveTabWorkspaceMeta(filePath, workspaceFolders)
  const parentDir = getParentDir(filePath)
  const parentName = parentDir.split(/[\\/]/).filter(Boolean).pop() || parentDir

  if (meta.workspaceRoot && meta.workspaceName) {
    if (hasDuplicateTitleInSameWorkspace && parentDir && normalizeFsPath(parentDir).toLowerCase() !== meta.workspaceRoot.toLowerCase()) {
      return `${meta.workspaceName}/${parentName}/`
    }
    return `${meta.workspaceName}/`
  }

  return parentName ? `${parentName}/` : ''
}

/**
 * Extracts the filesystem/drive root of a path (e.g. `D:\办公\...` -> `D:\`, `/home/a` -> `/`, `\\srv\sh\a` -> `\\srv\sh`).
 */
export function extractDriveRoot(rawPath: string): string | null {
  const norm = normalizeFsPath(rawPath)
  if (!norm) return null
  if (/^[a-zA-Z]:/.test(norm)) {
    return `${norm[0].toUpperCase()}:\\`
  }
  if (norm.startsWith('\\\\')) {
    const parts = norm.slice(2).split('\\').filter(Boolean)
    if (parts.length >= 2) return `\\\\${parts[0]}\\${parts[1]}`
    return null
  }
  if (norm.startsWith('/')) return '/'
  return null
}

/**
 * Collects unique, sorted drive roots involved by mounted workspace folders and open document paths.
 */
export function collectInvolvedDriveRoots(workspaceFolders: string[], openFilePaths: string[]): string[] {
  const map = new Map<string, string>()
  for (const p of [...workspaceFolders, ...openFilePaths]) {
    const root = extractDriveRoot(p)
    if (!root) continue
    const key = root.toLowerCase()
    if (!map.has(key)) map.set(key, root)
  }
  return Array.from(map.values()).sort((a, b) => a.localeCompare(b))
}

/**
 * Returns every directory from `rootDir` step-by-step down to `targetDir` (inclusive).
 * Useful for IDEA-style "Select Opened File" (locate active doc) and expanding exact project paths from a drive root.
 */
export function listAncestorDirsBetween(rootDir: string, targetDir: string): string[] {
  const normRoot = normalizeFsPath(rootDir)
  const normTarget = normalizeFsPath(targetDir)
  if (!normRoot || !normTarget || !isPathInsideFolder(normTarget, normRoot)) {
    return []
  }
  const chain: string[] = []
  let cur = normTarget
  const rootKey = normRoot.toLowerCase()
  let guard = 0
  while (cur && guard < 64) {
    chain.push(cur)
    if (cur.toLowerCase() === rootKey) break
    const parent = getParentDir(cur)
    if (!parent || parent === cur) break
    cur = parent
    guard += 1
  }
  return chain.reverse()
}
