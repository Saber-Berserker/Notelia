import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { app, dialog, type BrowserWindow } from 'electron'
import iconv from 'iconv-lite'
import type { DocumentPayload, DraftEntry, LineEnding } from '@shared/types'
import { SUPPORTED_MARKDOWN_EXTENSIONS } from '@shared/defaults'

const lazyRequire = createRequire(typeof __filename !== 'undefined' ? __filename : import.meta.url)
const utf8StrictDecoder = new TextDecoder('utf-8', { fatal: true })
let cachedJschardet: typeof import('jschardet') | null = null

function getJschardet(): typeof import('jschardet') {
  if (!cachedJschardet) {
    cachedJschardet = lazyRequire('jschardet') as typeof import('jschardet')
  }
  return cachedJschardet
}

function isValidUtf8Sample(buf: Buffer): boolean {
  try {
    // Check up to 64 KB; trim trailing incomplete UTF-8 sequence if truncated mid-character
    let end = Math.min(buf.length, 65536)
    if (end < buf.length) {
      let back = 0
      while (end > 0 && back < 4 && (buf[end - 1] & 0xc0) === 0x80) {
        end -= 1
        back += 1
      }
      if (end > 0 && (buf[end - 1] & 0x80) !== 0) {
        end -= 1
      }
    }
    utf8StrictDecoder.decode(buf.subarray(0, end))
    return true
  } catch {
    return false
  }
}

const OVERSIZE_BYTES = 10 * 1024 * 1024 // 10 MB

export const COMMON_ENCODINGS = [
  'utf-8',
  'utf-16le',
  'utf-16be',
  'gb18030',
  'gbk',
  'big5',
  'shift_jis',
  'euc-kr',
  'windows-1252',
  'iso-8859-1'
]

export function detectBufferEncoding(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return 'utf-8'
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return 'utf-16le'
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return 'utf-16be'
  if (buf.length === 0) return 'utf-8'
  // Fast-path valid UTF-8 without loading jschardet (~55 ms saved at startup)
  if (isValidUtf8Sample(buf)) return 'utf-8'
  const detected = getJschardet().detect(buf.subarray(0, Math.min(buf.length, 65536)))
  if (!detected || !detected.encoding || detected.confidence < 0.5) return 'utf-8'
  const enc = detected.encoding.toLowerCase()
  if (enc === 'ascii' || enc === 'utf-8') return 'utf-8'
  if (enc === 'gb2312' || enc === 'gbk') return 'gb18030'
  return iconv.encodingExists(enc) ? enc : 'utf-8'
}

export function detectLineEnding(text: string, fallback: LineEnding = 'lf'): LineEnding {
  const crlfCount = (text.match(/\r\n/g) || []).length
  const lfCount = (text.match(/(?<!\r)\n/g) || []).length
  if (crlfCount === 0 && lfCount === 0) return fallback
  return crlfCount >= lfCount ? 'crlf' : 'lf'
}

export function normalizeLineEndings(text: string, target: LineEnding, preferFinalNewline: boolean): string {
  let out = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  if (preferFinalNewline && out.length > 0 && !out.endsWith('\n')) {
    out += '\n'
  }
  if (target === 'crlf') {
    out = out.replace(/\n/g, '\r\n')
  }
  return out
}

export class DocumentService {
  private readonly draftsDir: string

  constructor() {
    this.draftsDir = path.join(app.getPath('userData'), 'drafts')
    fs.mkdirSync(this.draftsDir, { recursive: true })
  }

  readFile(filePath: string, forcedEncoding?: string): DocumentPayload {
    const stat = fs.statSync(filePath)
    const isOversize = stat.size > OVERSIZE_BYTES
    const raw = isOversize ? Buffer.alloc(0) : fs.readFileSync(filePath)
    const encoding = forcedEncoding || detectBufferEncoding(raw)
    let text = isOversize ? '' : iconv.decode(raw, encoding)
    if (text.charCodeAt(0) === 0xfeff) {
      text = text.slice(1)
    }
    const lineEnding = detectLineEnding(text, process.platform === 'win32' ? 'crlf' : 'lf')
    const normalized = text.replace(/\r\n/g, '\n')

    let isReadonly = false
    try {
      fs.accessSync(filePath, fs.constants.W_OK)
    } catch {
      isReadonly = true
    }

    return {
      id: crypto.createHash('sha1').update(filePath.toLowerCase()).digest('hex').slice(0, 12),
      filePath,
      title: path.basename(filePath),
      content: normalized,
      encoding,
      lineEnding,
      dirty: false,
      lastModifiedMs: stat.mtimeMs,
      isReadonly,
      isOversize
    }
  }

  async openDialog(win: BrowserWindow | null): Promise<DocumentPayload | null> {
    const opts: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [
        {
          name: 'Markdown & Text Files',
          extensions: SUPPORTED_MARKDOWN_EXTENSIONS.map((e) => e.replace(/^\./, ''))
        },
        { name: 'All Files', extensions: ['*'] }
      ]
    }
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (result.canceled || result.filePaths.length === 0) return null
    return this.readFile(result.filePaths[0])
  }

  writeFile(params: {
    filePath: string
    content: string
    encoding?: string
    lineEnding?: LineEnding
    preferFinalNewline?: boolean
  }): { ok: boolean; filePath?: string; lastModifiedMs?: number; error?: string } {
    try {
      const encoding = params.encoding || 'utf-8'
      const lineEnding = params.lineEnding || (process.platform === 'win32' ? 'crlf' : 'lf')
      const preferFinalNewline = params.preferFinalNewline ?? true
      const formatted = normalizeLineEndings(params.content, lineEnding, preferFinalNewline)
      const encoded = iconv.encode(formatted, encoding)
      fs.mkdirSync(path.dirname(params.filePath), { recursive: true })
      const tmpPath = `${params.filePath}.markora-tmp`
      try {
        fs.writeFileSync(tmpPath, encoded)
        fs.renameSync(tmpPath, params.filePath)
      } catch {
        if (fs.existsSync(tmpPath)) {
          try {
            fs.unlinkSync(tmpPath)
          } catch {
            // ignore
          }
        }
        fs.writeFileSync(params.filePath, encoded)
      }
      const stat = fs.statSync(params.filePath)
      return { ok: true, filePath: params.filePath, lastModifiedMs: stat.mtimeMs }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async saveAsDialog(
    win: BrowserWindow | null,
    params: {
      suggestedName?: string
      content: string
      encoding?: string
      lineEnding?: LineEnding
      preferFinalNewline?: boolean
      defaultExtension?: string
    }
  ): Promise<{ ok: boolean; filePath?: string; lastModifiedMs?: number; canceled?: boolean; error?: string }> {
    const ext = (params.defaultExtension || '.md').replace(/^\./, '')
    const defaultPath = params.suggestedName || `Untitled.${ext}`
    const opts: Electron.SaveDialogOptions = {
      defaultPath,
      filters: [
        { name: 'Markdown File', extensions: ['md', 'markdown', 'mmd', 'mdown', 'mkd'] },
        { name: 'Plain Text', extensions: ['txt', 'text'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    }
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (res.canceled || !res.filePath) {
      return { ok: false, canceled: true }
    }
    return this.writeFile({
      filePath: res.filePath,
      content: params.content,
      encoding: params.encoding,
      lineEnding: params.lineEnding,
      preferFinalNewline: params.preferFinalNewline
    })
  }

  saveDraft(params: { draftId: string; originalPath: string | null; title: string; content: string }): void {
    const safeId = params.draftId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const entry: DraftEntry = {
      draftId: safeId,
      originalPath: params.originalPath,
      title: params.title,
      updatedAt: Date.now(),
      preview: params.content.slice(0, 180),
      content: params.content
    }
    fs.writeFileSync(path.join(this.draftsDir, `${safeId}.json`), JSON.stringify(entry), 'utf8')
  }

  clearDraft(draftId: string): void {
    const safeId = draftId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const file = path.join(this.draftsDir, `${safeId}.json`)
    if (fs.existsSync(file)) {
      try {
        fs.unlinkSync(file)
      } catch {
        // ignore
      }
    }
  }

  listDrafts(): DraftEntry[] {
    if (!fs.existsSync(this.draftsDir)) return []
    const entries: DraftEntry[] = []
    for (const f of fs.readdirSync(this.draftsDir)) {
      if (!f.endsWith('.json')) continue
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(this.draftsDir, f), 'utf8')) as DraftEntry
        if (parsed && parsed.draftId) entries.push(parsed)
      } catch {
        // ignore corrupted draft
      }
    }
    return entries.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  checkExternalChange(filePath: string, knownMtimeMs: number | null): { changed: boolean; mtimeMs: number | null } {
    try {
      const stat = fs.statSync(filePath)
      const changed = knownMtimeMs !== null && Math.abs(stat.mtimeMs - knownMtimeMs) > 500
      return { changed, mtimeMs: stat.mtimeMs }
    } catch {
      return { changed: false, mtimeMs: null }
    }
  }

  getAvailableEncodings(): string[] {
    return [...COMMON_ENCODINGS]
  }
}
