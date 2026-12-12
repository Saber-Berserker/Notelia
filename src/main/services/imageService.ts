import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { app, dialog, type BrowserWindow } from 'electron'
import type { AppSettings, ImageInsertAction, ImageInsertResult } from '@shared/types'

const execFileAsync = promisify(execFile)

// 1x1 transparent PNG for Test Uploader verification
const TEST_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

export function formatMarkdownImagePath(params: {
  targetFilePath: string
  documentPath: string | null
  useRelativePath: boolean
  relativePathWithDot: boolean
  autoEscapeImageURL: boolean
}): string {
  let outPath = params.targetFilePath
  if (params.useRelativePath && params.documentPath) {
    const docDir = path.dirname(params.documentPath)
    let rel = path.relative(docDir, params.targetFilePath).replace(/\\/g, '/')
    if (params.relativePathWithDot && !rel.startsWith('./') && !rel.startsWith('../') && !path.isAbsolute(rel)) {
      rel = `./${rel}`
    }
    outPath = rel
  } else {
    outPath = outPath.replace(/\\/g, '/')
  }
  if (params.autoEscapeImageURL) {
    outPath = outPath
      .split('/')
      .map((seg) => (seg === '.' || seg === '..' || /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
      .join('/')
  }
  return outPath
}

export function resolveCopyDestinationDir(params: {
  action: ImageInsertAction
  documentPath: string | null
  yamlCopyTo?: string | null
  customImageStorage: string
}): string | null {
  const docDir = params.documentPath ? path.dirname(params.documentPath) : null
  const filenameStem = params.documentPath ? path.basename(params.documentPath, path.extname(params.documentPath)) : 'Untitled'

  const expandPattern = (pattern: string): string => {
    const expanded = pattern.replace(/\$\{filename\}/g, filenameStem)
    if (path.isAbsolute(expanded)) return expanded
    if (docDir) return path.resolve(docDir, expanded)
    return path.join(app.getPath('userData'), 'temp-assets', filenameStem)
  }

  if (params.yamlCopyTo && params.yamlCopyTo.trim()) {
    return expandPattern(params.yamlCopyTo.trim())
  }
  switch (params.action) {
    case 'copy-current':
      return docDir || path.join(app.getPath('userData'), 'temp-assets')
    case 'copy-assets':
      return expandPattern('./assets')
    case 'copy-filename-assets':
      return expandPattern('./${filename}.assets')
    case 'copy-custom':
      return expandPattern(params.customImageStorage || './assets')
    default:
      return null
  }
}

export function extractUploadedUrl(stdout: string): string | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = lines[i].match(/https?:\/\/[^\s"'<>]+/i)
    if (match) return match[0]
  }
  return null
}

function makeUniqueFilePath(dir: string, desiredName: string): string {
  const ext = path.extname(desiredName) || '.png'
  const stem = path.basename(desiredName, ext).replace(/[<>:"/\\|?*]/g, '_') || 'image'
  let candidate = path.join(dir, `${stem}${ext}`)
  let n = 1
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem}-${n}${ext}`)
    n += 1
  }
  return candidate
}

export class ImageService {
  async selectImageDialog(win: BrowserWindow | null): Promise<string | null> {
    const opts: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] }]
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0]
  }

  async handleInsertedImage(
    params: {
      sourcePath?: string
      dataUrl?: string
      suggestedName?: string
      documentPath: string | null
      yamlCopyTo?: string | null
      yamlRootUrl?: string | null
      actionOverride?: ImageInsertAction
    },
    settings: AppSettings
  ): Promise<ImageInsertResult> {
    try {
      const action = params.actionOverride ?? settings.imageInsertAction
      let workingLocalPath = params.sourcePath || ''
      let tempCreated = false

      if (!workingLocalPath && params.dataUrl) {
        const match = params.dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/)
        if (!match) {
          return { ok: false, markdownSrc: '', resolvedPath: '', error: 'Unsupported image data URL' }
        }
        const ext = match[1].toLowerCase().replace('jpeg', 'jpg').replace('svg+xml', 'svg')
        const buf = Buffer.from(match[2], 'base64')
        const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
        const name = params.suggestedName || `image-${stamp}.${ext}`
        const tempDir = path.join(app.getPath('temp'), 'markora-images')
        fs.mkdirSync(tempDir, { recursive: true })
        workingLocalPath = makeUniqueFilePath(tempDir, name)
        fs.writeFileSync(workingLocalPath, buf)
        tempCreated = true
      }

      if (!workingLocalPath) {
        return { ok: false, markdownSrc: '', resolvedPath: '', error: 'No image source provided' }
      }

      if (action === 'upload' && settings.allowImageUpload) {
        const uploaded = await this.uploadImage(workingLocalPath, settings)
        if (tempCreated && fs.existsSync(workingLocalPath)) {
          try {
            fs.unlinkSync(workingLocalPath)
          } catch {
            // ignore
          }
        }
        if (uploaded.ok && uploaded.url) {
          return {
            ok: true,
            markdownSrc: uploaded.url,
            resolvedPath: uploaded.url,
            uploadedUrl: uploaded.url
          }
        }
        return { ok: false, markdownSrc: '', resolvedPath: '', error: uploaded.error || 'Image upload failed' }
      }

      const destDir = resolveCopyDestinationDir({
        action: tempCreated && action === 'none' ? 'copy-filename-assets' : action,
        documentPath: params.documentPath,
        yamlCopyTo: params.yamlCopyTo,
        customImageStorage: settings.customImageStorage
      })

      let finalLocalPath = workingLocalPath
      if (destDir && (tempCreated || settings.applyImageMoveForLocal || params.yamlCopyTo)) {
        fs.mkdirSync(destDir, { recursive: true })
        const fileName = params.suggestedName || path.basename(workingLocalPath)
        finalLocalPath = makeUniqueFilePath(destDir, fileName)
        fs.copyFileSync(workingLocalPath, finalLocalPath)
        if (tempCreated && fs.existsSync(workingLocalPath)) {
          try {
            fs.unlinkSync(workingLocalPath)
          } catch {
            // ignore
          }
        }
      }

      const markdownSrc = formatMarkdownImagePath({
        targetFilePath: finalLocalPath,
        documentPath: params.documentPath,
        useRelativePath: settings.useRelativePathForImg,
        relativePathWithDot: settings.relativePathWithDot,
        autoEscapeImageURL: settings.autoEscapeImageURL
      })

      return {
        ok: true,
        markdownSrc,
        resolvedPath: finalLocalPath,
        copiedTo: finalLocalPath !== workingLocalPath ? finalLocalPath : undefined
      }
    } catch (err) {
      return {
        ok: false,
        markdownSrc: '',
        resolvedPath: '',
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  resolveImageUrl(params: {
    src: string
    documentPath: string | null
    yamlRootUrl?: string | null
  }): { resolvedUrl: string; localPath: string | null; exists: boolean } {
    const raw = (params.src || '').trim()
    if (!raw) return { resolvedUrl: '', localPath: null, exists: false }
    if (/^(https?:|data:|blob:|markora-local:)/i.test(raw)) {
      return { resolvedUrl: raw, localPath: null, exists: true }
    }
    let decoded = raw
    try {
      decoded = decodeURIComponent(raw)
    } catch {
      decoded = raw
    }
    if (decoded.startsWith('file://')) {
      decoded = decoded.replace(/^file:\/\/\/?/, '')
    }
    let localPath: string
    if (path.isAbsolute(decoded) || /^[A-Za-z]:[\\/]/.test(decoded)) {
      localPath = path.normalize(decoded)
    } else if (params.yamlRootUrl && params.yamlRootUrl.trim()) {
      const baseDir = path.isAbsolute(params.yamlRootUrl.trim())
        ? params.yamlRootUrl.trim()
        : params.documentPath
          ? path.resolve(path.dirname(params.documentPath), params.yamlRootUrl.trim())
          : params.yamlRootUrl.trim()
      localPath = path.resolve(baseDir, decoded.replace(/^\/+/, ''))
    } else if (params.documentPath) {
      localPath = path.resolve(path.dirname(params.documentPath), decoded)
    } else {
      localPath = path.resolve(decoded)
    }

    const exists = fs.existsSync(localPath)
    const resolvedUrl = `markora-local://file?path=${encodeURIComponent(localPath)}`
    return { resolvedUrl, localPath, exists }
  }

  private buildUploadCommand(localPath: string, settings: AppSettings): { cmd: string; args: string[]; display: string } | null {
    if (settings.imageUploader === 'picgo') {
      const bin = settings.picgoAppPath.trim() || 'picgo'
      return { cmd: bin, args: ['upload', localPath], display: `${bin} upload "${localPath}"` }
    }
    if (settings.imageUploader === 'piclist') {
      const bin = settings.piclistAppPath.trim() || 'piclist'
      return { cmd: bin, args: ['upload', localPath], display: `${bin} upload "${localPath}"` }
    }
    if (settings.imageUploader === 'custom' && settings.customImageUploader.trim()) {
      const tokens = Array.from(settings.customImageUploader.trim().match(/(?:[^\s"]+|"[^"]*")+/g) || [])
      if (tokens.length === 0) return null
      const unquote = (s: string): string => s.replace(/^"(.*)"$/, '$1')
      const cmd = unquote(tokens[0])
      const args = [...tokens.slice(1).map(unquote), localPath]
      return { cmd, args, display: `${settings.customImageUploader.trim()} "${localPath}"` }
    }
    return null
  }

  async uploadImage(
    localPath: string,
    settings: AppSettings
  ): Promise<{ ok: boolean; url?: string; stdout?: string; stderr?: string; error?: string }> {
    const built = this.buildUploadCommand(localPath, settings)
    if (!built) {
      return { ok: false, error: 'No image uploader configured in Preferences' }
    }
    try {
      const { stdout, stderr } = await execFileAsync(built.cmd, built.args, {
        timeout: 60000,
        windowsHide: true,
        shell: process.platform === 'win32'
      })
      const url = extractUploadedUrl(stdout)
      if (!url) {
        return {
          ok: false,
          stdout,
          stderr,
          error: 'Uploader exited without returning an http(s) URL in stdout'
        }
      }
      return { ok: true, url, stdout, stderr }
    } catch (err: unknown) {
      const e = err as { message?: string; stdout?: string; stderr?: string }
      return {
        ok: false,
        stdout: e.stdout || '',
        stderr: e.stderr || '',
        error: e.message || String(err)
      }
    }
  }

  async testUploader(
    settings: AppSettings
  ): Promise<{ ok: boolean; url?: string; command: string; stdout: string; stderr: string; error?: string }> {
    const tmpFile = path.join(app.getPath('temp'), `markora-upload-test-${crypto.randomBytes(4).toString('hex')}.png`)
    fs.writeFileSync(tmpFile, Buffer.from(TEST_PNG_BASE64, 'base64'))
    const built = this.buildUploadCommand(tmpFile, settings)
    if (!built) {
      try {
        fs.unlinkSync(tmpFile)
      } catch {
        // ignore
      }
      return { ok: false, command: '', stdout: '', stderr: '', error: 'No uploader configured' }
    }
    try {
      const res = await this.uploadImage(tmpFile, settings)
      return {
        ok: res.ok,
        url: res.url,
        command: built.display,
        stdout: res.stdout || '',
        stderr: res.stderr || '',
        error: res.error
      }
    } finally {
      try {
        fs.unlinkSync(tmpFile)
      } catch {
        // ignore
      }
    }
  }

  async copyAllImages(
    win: BrowserWindow | null,
    params: { documentPath: string | null; targetDir?: string; sources: string[]; move?: boolean },
    settings: AppSettings
  ): Promise<{ ok: boolean; mapping: Record<string, string>; targetDir?: string; error?: string }> {
    let targetDir = params.targetDir
    if (!targetDir) {
      const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
      const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (picked.canceled || picked.filePaths.length === 0) {
        return { ok: false, mapping: {}, error: 'Canceled' }
      }
      targetDir = picked.filePaths[0]
    }
    const finalTargetDir = targetDir
    fs.mkdirSync(finalTargetDir, { recursive: true })
    const mapping: Record<string, string> = {}
    for (const src of params.sources) {
      const resolved = this.resolveImageUrl({ src, documentPath: params.documentPath })
      if (!resolved.localPath || !resolved.exists) continue
      const dest = makeUniqueFilePath(finalTargetDir, path.basename(resolved.localPath))
      if (params.move) {
        fs.renameSync(resolved.localPath, dest)
      } else {
        fs.copyFileSync(resolved.localPath, dest)
      }
      mapping[src] = formatMarkdownImagePath({
        targetFilePath: dest,
        documentPath: params.documentPath,
        useRelativePath: settings.useRelativePathForImg,
        relativePathWithDot: settings.relativePathWithDot,
        autoEscapeImageURL: settings.autoEscapeImageURL
      })
    }
    return { ok: true, mapping, targetDir: finalTargetDir }
  }

  deleteImageFile(localPath: string): { ok: boolean; error?: string } {
    try {
      if (fs.existsSync(localPath)) {
        fs.unlinkSync(localPath)
      }
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
}
