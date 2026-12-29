import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { app, BrowserWindow, dialog, shell } from 'electron'
import { SUPPORTED_IMPORT_EXTENSIONS } from '@shared/defaults'
import type { AppSettings, ExportProfile, ExportRequest, ExportResult, ImportResult } from '@shared/types'

const execFileAsync = promisify(execFile)

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function parseMarginToInches(value: string): number {
  const v = (value || '16mm').trim().toLowerCase()
  const num = parseFloat(v)
  if (Number.isNaN(num)) return 0.63
  if (v.endsWith('mm')) return num / 25.4
  if (v.endsWith('cm')) return num / 2.54
  if (v.endsWith('px')) return num / 96
  return num
}

function extractHeadingsFromMarkdown(markdown: string): Array<{ level: number; text: string }> {
  const headings: Array<{ level: number; text: string }> = []
  let inFence = false
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (m) {
      headings.push({ level: m[1].length, text: m[2].replace(/[*_`~]/g, '').trim() })
    }
  }
  return headings
}

async function attachPdfMetadataAndOutline(
  pdfBytes: Uint8Array,
  title: string,
  headings: Array<{ level: number; text: string }>
): Promise<Uint8Array> {
  const { PDFDocument, PDFName, PDFString, PDFNumber } = await import('pdf-lib')
  const pdfDoc = await PDFDocument.load(pdfBytes)
  pdfDoc.setTitle(title || 'Notelia Document')
  pdfDoc.setCreator('Notelia')
  pdfDoc.setProducer('Notelia Electron + pdf-lib')

  // Attach flat/nested PDF outline bookmarks referencing page 0..N proportionally when headings exist
  if (headings.length > 0 && pdfDoc.getPageCount() > 0) {
    const context = pdfDoc.context
    const pages = pdfDoc.getPages()
    const outlineRef = context.nextRef()
    const itemRefs = headings.map(() => context.nextRef())

    for (let i = 0; i < headings.length; i++) {
      const pageIdx = Math.min(pages.length - 1, Math.floor((i / Math.max(1, headings.length)) * pages.length))
      const pageRef = pages[pageIdx].ref
      const itemDict = context.obj({
        Title: PDFString.of(`${'  '.repeat(Math.max(0, headings[i].level - 1))}${headings[i].text}`),
        Parent: outlineRef,
        Dest: [pageRef, PDFName.of('Fit')],
        ...(i > 0 ? { Prev: itemRefs[i - 1] } : {}),
        ...(i < headings.length - 1 ? { Next: itemRefs[i + 1] } : {})
      })
      context.assign(itemRefs[i], itemDict)
    }

    const outlineDict = context.obj({
      Type: PDFName.of('Outlines'),
      First: itemRefs[0],
      Last: itemRefs[itemRefs.length - 1],
      Count: PDFNumber.of(headings.length)
    })
    context.assign(outlineRef, outlineDict)
    pdfDoc.catalog.set(PDFName.of('Outlines'), outlineRef)
    pdfDoc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'))
  }

  return pdfDoc.save()
}

const IMAGE_MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif'
}

const MAX_INLINE_IMAGE_BYTES = 25 * 1024 * 1024

/**
 * Resolves local image references (`markora-local://file?path=...`, `file://`, absolute, or relative)
 * and embeds them as self-contained Base64 `data:` URIs for standalone HTML/PDF/PNG export.
 */
export function inlineLocalImagesAsDataUri(renderedHtml: string, documentFilePath?: string | null): string {
  if (!renderedHtml || !/<img\b/i.test(renderedHtml)) return renderedHtml
  const docDir = documentFilePath ? path.dirname(documentFilePath) : null

  return renderedHtml.replace(
    /(<img\b[^>]*\bsrc=)(["'])([^"']+)\2/gi,
    (fullMatch, prefix: string, quote: string, rawSrc: string) => {
      const decoded = rawSrc.replace(/&amp;/g, '&').trim()
      if (!decoded || /^(https?:|data:|blob:)/i.test(decoded)) {
        return fullMatch
      }
      let localPath: string | null = null
      try {
        if (/^markora-local:\/\//i.test(decoded)) {
          const parsedUrl = new URL(decoded)
          const p = parsedUrl.searchParams.get('path')
          if (p) localPath = p
        } else if (/^file:\/\//i.test(decoded)) {
          localPath = fileURLToPath(decoded)
        } else if (path.isAbsolute(decoded)) {
          localPath = decoded
        } else if (docDir) {
          localPath = path.resolve(docDir, decodeURIComponent(decoded))
        }
      } catch {
        return fullMatch
      }
      if (!localPath) return fullMatch
      try {
        const stat = fs.statSync(localPath)
        if (!stat.isFile() || stat.size > MAX_INLINE_IMAGE_BYTES) return fullMatch
        const ext = path.extname(localPath).toLowerCase()
        const mime = IMAGE_MIME_MAP[ext] || 'application/octet-stream'
        const b64 = fs.readFileSync(localPath).toString('base64')
        return `${prefix}${quote}data:${mime};base64,${b64}${quote}`
      } catch {
        return fullMatch
      }
    }
  )
}

export function buildStandaloneHtmlDocument(params: {
  title: string
  renderedHtml: string
  themeCss: string
  profile: ExportProfile
  includeStyles: boolean
  headings: Array<{ level: number; text: string }>
}): string {
  const outlineHtml =
    params.includeStyles && params.profile.includeOutlineSidebar && params.headings.length > 0
      ? `<aside class="typora-export-sidebar"><div class="outline-title">Outline</div><ul>${params.headings
          .map((h) => `<li class="md-toc-h${h.level}" style="padding-left:${(h.level - 1) * 14}px">${escapeHtml(h.text)}</li>`)
          .join('')}</ul></aside>`
      : ''

  const pageBreakCss = params.profile.pageBreakBetweenTopHeadings
    ? '#write h1 { page-break-before: always; break-before: page; } #write h1:first-of-type { page-break-before: auto; break-before: auto; }'
    : ''

  const styles = params.includeStyles
    ? `<style>
html, body { margin: 0; padding: 0; background: var(--bg-color, #ffffff); color: var(--text-color, #333333); }
.typora-export { display: flex; min-height: 100vh; }
.typora-export-sidebar { width: 240px; padding: 20px 16px; border-right: 1px solid rgba(128,128,128,0.2); font-size: 13px; background: var(--side-bar-bg-color, #fafafa); }
.typora-export-sidebar ul { list-style: none; padding: 0; margin: 8px 0 0; }
.typora-export-sidebar li { padding: 3px 0; opacity: 0.85; }
.typora-export-content { flex: 1; padding: 32px 48px; }
#write { max-width: 860px; margin: 0 auto; line-height: 1.65; }
#write img { max-width: 100%; height: auto; }
#write p.md-image-paragraph { text-align: center; }
#write p.md-image-paragraph[data-align="left"] { text-align: left; }
#write p.md-image-paragraph[data-align="right"] { text-align: right; }
#write .tableWrapper, #write .table-wrapper { width: 100%; max-width: 100%; overflow-x: auto; }
#write table { border-collapse: collapse; width: 100%; margin: 1em 0; }
#write th, #write td { border: 1px solid #d0d7de; padding: 6px 12px; overflow-wrap: anywhere; word-break: break-word; }
#write th p, #write td p { margin: 0; overflow-wrap: anywhere; word-break: break-word; }
#write th code, #write td code, #write th a, #write td a { overflow-wrap: anywhere; word-break: break-word; white-space: pre-wrap; }
#write pre { background: rgba(128,128,128,0.08); padding: 12px 16px; border-radius: 6px; overflow-x: auto; }
#write code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 0.92em; }
#write mark { background: #fff3a3; color: inherit; padding: 1px 3px; border-radius: 2px; }
#write blockquote { border-left: 4px solid #dfe2e5; margin: 0 0 1em; padding: 0 1em; color: #666; }
#write .md-task-list-item { list-style: none; display: flex; align-items: flex-start; gap: 8px; }
#write .md-alert { border-left: 4px solid #0969da; background: rgba(9,105,218,0.06); padding: 10px 14px; border-radius: 4px; margin: 12px 0; }
#write .md-alert-tip { border-left-color: #1a7f37; background: rgba(26,127,55,0.06); }
#write .md-alert-important { border-left-color: #8250df; background: rgba(130,80,223,0.06); }
#write .md-alert-warning { border-left-color: #9a6700; background: rgba(154,103,0,0.06); }
#write .md-alert-caution { border-left-color: #cf222e; background: rgba(207,34,46,0.06); }
${params.themeCss}
${pageBreakCss}
${params.profile.customCss || ''}
</style>`
    : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(params.title)}</title>
${styles}
${params.profile.appendHeadHtml || ''}
</head>
<body class="typora-export${params.profile.includeOutlineSidebar ? ' typora-export-show-outline' : ''}">
${outlineHtml}
<div class="typora-export-content"><div id="write">${params.renderedHtml}</div></div>
${params.profile.appendBodyHtml || ''}
</body>
</html>`
}

export class ExportService {
  async detectPandoc(customPath?: string): Promise<{ available: boolean; path: string | null; version: string | null }> {
    const candidates = [
      customPath?.trim(),
      'pandoc',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Pandoc', 'pandoc.exe') : '',
      'C:\\Program Files\\Pandoc\\pandoc.exe',
      'C:\\Program Files (x86)\\Pandoc\\pandoc.exe'
    ].filter((v): v is string => Boolean(v))

    for (const candidate of candidates) {
      try {
        const { stdout } = await execFileAsync(candidate, ['--version'], { timeout: 5000, windowsHide: true })
        const ver = stdout.split(/\r?\n/)[0]?.trim() || 'pandoc'
        return { available: true, path: candidate, version: ver }
      } catch {
        continue
      }
    }
    return { available: false, path: null, version: null }
  }

  async selectPandocBinary(win: BrowserWindow | null): Promise<string | null> {
    const opts: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'Pandoc Executable', extensions: process.platform === 'win32' ? ['exe'] : ['*'] }]
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0]
  }

  async runExport(win: BrowserWindow | null, req: ExportRequest, settings: AppSettings): Promise<ExportResult> {
    const profile =
      settings.exportProfiles.find((p) => p.id === req.profileId) ||
      settings.exportProfiles.find((p) => p.format === req.profileId) ||
      settings.exportProfiles[0]

    if (!profile) {
      return { ok: false, error: 'Export profile not found' }
    }

    const primaryExt = (profile.fileExtensions.split(/\s+/)[0] || `.${profile.format}`).replace(/^\./, '')
    const baseName = req.filePath ? path.basename(req.filePath, path.extname(req.filePath)) : req.title || 'Untitled'
    const defaultDir = req.filePath ? path.dirname(req.filePath) : app.getPath('documents')
    let outputPath = req.overwritePath

    if (!outputPath) {
      const saveRes = win
        ? await dialog.showSaveDialog(win, {
            defaultPath: path.join(defaultDir, `${baseName}.${primaryExt}`),
            filters: [{ name: profile.name, extensions: [primaryExt] }, { name: 'All Files', extensions: ['*'] }]
          })
        : await dialog.showSaveDialog({
            defaultPath: path.join(defaultDir, `${baseName}.${primaryExt}`),
            filters: [{ name: profile.name, extensions: [primaryExt] }]
          })
      if (saveRes.canceled || !saveRes.filePath) {
        return { ok: false, error: 'Canceled' }
      }
      outputPath = saveRes.filePath
    }

    const headings = extractHeadingsFromMarkdown(req.markdown)
    const selfContainedHtml = inlineLocalImagesAsDataUri(req.renderedHtml, req.filePath)

    try {
      if (profile.format === 'html' || profile.format === 'html-plain') {
        const html = buildStandaloneHtmlDocument({
          title: baseName,
          renderedHtml: selfContainedHtml,
          themeCss: req.themeCss,
          profile,
          includeStyles: profile.format === 'html',
          headings
        })
        fs.writeFileSync(outputPath, html, 'utf8')
      } else if (profile.format === 'pdf') {
        await this.exportPdf(outputPath, baseName, selfContainedHtml, req.themeCss, profile, headings)
      } else if (profile.format === 'image') {
        await this.exportImage(outputPath, baseName, selfContainedHtml, req.themeCss, profile)
      } else {
        const pandocRes = await this.exportViaPandoc(outputPath, req.markdown, profile, settings)
        if (!pandocRes.ok) return pandocRes
      }

      await this.runAfterExport(outputPath, profile)
      return { ok: true, outputPath }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  private async exportPdf(
    outputPath: string,
    title: string,
    renderedHtml: string,
    themeCss: string,
    profile: ExportProfile,
    headings: Array<{ level: number; text: string }>
  ): Promise<void> {
    const html = buildStandaloneHtmlDocument({
      title,
      renderedHtml,
      themeCss,
      profile: { ...profile, includeOutlineSidebar: false },
      includeStyles: true,
      headings
    })
    const tmpHtml = path.join(app.getPath('temp'), `markora-pdf-${Date.now()}.html`)
    fs.writeFileSync(tmpHtml, html, 'utf8')

    const hidden = new BrowserWindow({
      show: false,
      width: 960,
      height: 1200,
      webPreferences: { sandbox: true, contextIsolation: true }
    })
    try {
      await hidden.loadFile(tmpHtml)
      await new Promise((r) => setTimeout(r, 250))
      const rawPdf = await hidden.webContents.printToPDF({
        printBackground: true,
        landscape: profile.landscape,
        pageSize: profile.pageSize,
        margins: {
          top: parseMarginToInches(profile.marginTop),
          bottom: parseMarginToInches(profile.marginBottom),
          left: parseMarginToInches(profile.marginLeft),
          right: parseMarginToInches(profile.marginRight)
        },
        displayHeaderFooter: Boolean(profile.headerText || profile.footerText),
        headerTemplate: profile.headerText
          ? `<div style="font-size:9px;color:#666;width:100%;text-align:center;">${escapeHtml(profile.headerText)}</div>`
          : '<span></span>',
        footerTemplate: profile.footerText
          ? `<div style="font-size:9px;color:#666;width:100%;text-align:center;">${escapeHtml(profile.footerText)
              .replace(/\$\{pageNo\}/g, '<span class="pageNumber"></span>')
              .replace(/\$\{totalPages\}/g, '<span class="totalPages"></span>')}</div>`
          : '<span></span>'
      })
      const finalPdf = await attachPdfMetadataAndOutline(rawPdf, title, headings)
      fs.writeFileSync(outputPath, Buffer.from(finalPdf))
    } finally {
      hidden.destroy()
      try {
        fs.unlinkSync(tmpHtml)
      } catch {
        // ignore
      }
    }
  }

  private async exportImage(
    outputPath: string,
    title: string,
    renderedHtml: string,
    themeCss: string,
    profile: ExportProfile
  ): Promise<void> {
    const html = buildStandaloneHtmlDocument({
      title,
      renderedHtml,
      themeCss,
      profile: { ...profile, includeOutlineSidebar: false },
      includeStyles: true,
      headings: []
    })
    const tmpHtml = path.join(app.getPath('temp'), `markora-img-${Date.now()}.html`)
    fs.writeFileSync(tmpHtml, html, 'utf8')

    const hidden = new BrowserWindow({
      show: false,
      width: 980,
      height: 800,
      useContentSize: true,
      webPreferences: { sandbox: true, contextIsolation: true }
    })
    try {
      await hidden.loadFile(tmpHtml)
      await new Promise((r) => setTimeout(r, 250))
      const height = await hidden.webContents.executeJavaScript('Math.min(14000, Math.max(600, document.documentElement.scrollHeight))')
      hidden.setContentSize(980, Number(height) || 800)
      await new Promise((r) => setTimeout(r, 150))
      const img = await hidden.webContents.capturePage()
      const data = profile.imageFormat === 'jpeg' ? img.toJPEG(profile.imageQuality || 92) : img.toPNG()
      fs.writeFileSync(outputPath, data)
    } finally {
      hidden.destroy()
      try {
        fs.unlinkSync(tmpHtml)
      } catch {
        // ignore
      }
    }
  }

  private async exportViaPandoc(
    outputPath: string,
    markdown: string,
    profile: ExportProfile,
    settings: AppSettings
  ): Promise<ExportResult> {
    const pandoc = await this.detectPandoc(settings.pandocPath)
    if (!pandoc.available || !pandoc.path) {
      return {
        ok: false,
        error: 'Pandoc (>= 2.0) is not installed or configured. Set its path in Preferences → Export.'
      }
    }
    const tmpMd = path.join(app.getPath('temp'), `markora-pandoc-in-${Date.now()}.md`)
    fs.writeFileSync(tmpMd, markdown, 'utf8')
    try {
      const formatMap: Record<string, string> = {
        docx: 'docx',
        odt: 'odt',
        rtf: 'rtf',
        epub: 'epub',
        latex: 'latex',
        mediawiki: 'mediawiki',
        rst: 'rst',
        textile: 'textile',
        opml: 'opml'
      }
      const args = [tmpMd, '-f', 'gfm+tex_math_dollars+yaml_metadata_block', '-o', outputPath]
      if (formatMap[profile.format]) {
        args.push('-t', formatMap[profile.format])
      }
      if (profile.extraArgs.trim()) {
        const extras = profile.extraArgs.trim().match(/(?:[^\s"]+|"[^"]*")+/g) || []
        args.push(...extras.map((e) => e.replace(/^"(.*)"$/, '$1')))
      }
      const { stdout } = await execFileAsync(pandoc.path, args, { timeout: 120000, windowsHide: true })
      return { ok: true, outputPath, stdout }
    } finally {
      try {
        fs.unlinkSync(tmpMd)
      } catch {
        // ignore
      }
    }
  }

  async importFile(win: BrowserWindow | null, settings: AppSettings, explicitPath?: string): Promise<ImportResult> {
    let inputPath = explicitPath
    if (!inputPath) {
      const opts: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        filters: [
          {
            name: 'Importable Documents',
            extensions: SUPPORTED_IMPORT_EXTENSIONS.map((e) => e.replace(/^\./, ''))
          },
          { name: 'All Files', extensions: ['*'] }
        ]
      }
      const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (picked.canceled || picked.filePaths.length === 0) {
        return { ok: false, error: 'Canceled' }
      }
      inputPath = picked.filePaths[0]
    }
    const ext = path.extname(inputPath).toLowerCase()
    const title = `${path.basename(inputPath, ext)}.md`

    if (ext === '.html' || ext === '.htm') {
      const rawHtml = fs.readFileSync(inputPath, 'utf8')
      const stripped = rawHtml
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, txt) => `\n${'#'.repeat(Number(lvl))} ${txt.replace(/<[^>]+>/g, '').trim()}\n`)
        .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_, txt) => `\n${txt.replace(/<[^>]+>/g, '').trim()}\n`)
        .replace(/<[^>]+>/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
      return { ok: true, markdown: stripped, suggestedTitle: title }
    }

    const pandoc = await this.detectPandoc(settings.pandocPath)
    if (!pandoc.available || !pandoc.path) {
      return {
        ok: false,
        error: 'Importing this format requires Pandoc (>= 2.0). Configure Pandoc path in Preferences → Export.'
      }
    }
    try {
      const { stdout } = await execFileAsync(pandoc.path, [inputPath, '-t', 'gfm', '--wrap=none'], {
        timeout: 120000,
        windowsHide: true
      })
      return { ok: true, markdown: stdout, suggestedTitle: title }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  private async runAfterExport(outputPath: string, profile: ExportProfile): Promise<void> {
    if (process.env.MARKORA_TEST_USER_DATA) return
    if (profile.afterExport === 'open-file') {
      await shell.openPath(outputPath)
    } else if (profile.afterExport === 'open-folder') {
      shell.showItemInFolder(outputPath)
    } else if (profile.afterExport === 'run-command' && profile.afterExportCommand.trim()) {
      const cmd = profile.afterExportCommand.trim().replace(/\$\{outputPath\}/g, outputPath)
      await execFileAsync(cmd, [], { shell: true, windowsHide: true, timeout: 30000 }).catch(() => undefined)
    }
  }
}
