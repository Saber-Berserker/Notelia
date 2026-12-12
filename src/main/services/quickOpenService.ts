import path from 'node:path'
import type { AppSettings, QuickOpenItem } from '@shared/types'
import type { LibraryService } from './libraryService'

function fuzzyScore(needle: string, haystack: string): number {
  const n = needle.toLowerCase().trim()
  const h = haystack.toLowerCase()
  if (!n) return 1
  if (h === n) return 100
  const idx = h.indexOf(n)
  if (idx === 0) return 90
  if (idx > 0) return 75 - Math.min(30, idx)
  // Subsequence match
  let ni = 0
  let streak = 0
  let score = 0
  for (let hi = 0; hi < h.length && ni < n.length; hi++) {
    if (h[hi] === n[ni]) {
      ni += 1
      streak += 1
      score += 5 + streak * 2
    } else {
      streak = 0
    }
  }
  return ni === n.length ? score : 0
}

export class QuickOpenService {
  constructor(private readonly library: LibraryService) {}

  async query(
    params: { folderPath: string | null; folderPaths?: string[]; query: string },
    settings: AppSettings
  ): Promise<QuickOpenItem[]> {
    const q = params.query.trim()
    const results: QuickOpenItem[] = []
    const seen = new Set<string>()

    const folderCandidates = [...new Set([...settings.pinnedFolders, ...settings.recentFolders])]
    for (const folder of folderCandidates) {
      const title = path.basename(folder) || folder
      const score = Math.max(fuzzyScore(q, title) * 1.2, fuzzyScore(q, folder))
      if (score > 0) {
        results.push({ kind: 'folder', title, path: folder, score })
      }
    }

    for (const file of settings.recentFiles) {
      const title = path.basename(file)
      const score = Math.max(fuzzyScore(q, title) * 1.3, fuzzyScore(q, file))
      if (score > 0) {
        seen.add(file.toLowerCase())
        results.push({ kind: 'recent', title, path: file, score })
      }
    }

    const roots =
      params.folderPaths && params.folderPaths.length > 0
        ? params.folderPaths
        : params.folderPath
          ? [params.folderPath]
          : []
    if (roots.length > 0) {
      const files = await this.library.listFolderFlat(roots, settings)
      for (const file of files) {
        if (seen.has(file.path.toLowerCase())) continue
        const score = Math.max(fuzzyScore(q, file.name) * 1.3, fuzzyScore(q, file.path))
        if (score > 0) {
          results.push({ kind: 'workspace', title: file.name, path: file.path, score })
        }
      }
    }

    return results.sort((a, b) => b.score - a.score).slice(0, 60)
  }
}
