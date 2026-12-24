import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import iconv from 'iconv-lite'
import { detectBufferEncoding, detectLineEnding, normalizeLineEndings } from '@main/services/documentService'
import { LibraryService, shouldIncludeFile, sortNodes, validateFileSystemName } from '@main/services/libraryService'
import { migratePersistedSettings } from '@main/services/settingsService'
import { extractUploadedUrl, formatMarkdownImagePath, resolveCopyDestinationDir } from '@main/services/imageService'
import { buildStandaloneHtmlDocument, inlineLocalImagesAsDataUri } from '@main/services/exportService'
import { CURRENT_SETTINGS_SCHEMA_VERSION, DEFAULT_EXPORT_PROFILES, DEFAULT_SETTINGS } from '@shared/defaults'
import { mergeKeyBindings, parseShortcut, toElectronAccelerator } from '@shared/shortcuts'
import { t } from '@shared/i18n'
import type { FileTreeNode } from '@shared/types'

describe('Main-process Services & Shared Contracts (OBL-02, OBL-03, OBL-10, OBL-11, OBL-12)', () => {
  it('detects UTF-8, UTF-16LE, and GB18030 encodings accurately', () => {
    const utf8 = Buffer.from('# 你好 Markora\nHello world', 'utf8')
    expect(detectBufferEncoding(utf8)).toBe('utf-8')

    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode('Hello UTF16', 'utf-16le')])
    expect(detectBufferEncoding(utf16)).toBe('utf-16le')

    const gbkText = '这是一段足够长的中文GBK编码测试文本，用于验证编码自动检测能力与解码一致性。'.repeat(5)
    const gbkBuf = iconv.encode(gbkText, 'gb18030')
    const enc = detectBufferEncoding(gbkBuf)
    expect(['gb18030', 'gbk', 'gb2312']).toContain(enc)
    expect(iconv.decode(gbkBuf, enc)).toBe(gbkText)
  })

  it('detects and normalizes CRLF/LF line endings and final newline', () => {
    expect(detectLineEnding('a\r\nb\r\nc')).toBe('crlf')
    expect(detectLineEnding('a\nb\nc')).toBe('lf')
    expect(normalizeLineEndings('a\nb', 'crlf', true)).toBe('a\r\nb\r\n')
    expect(normalizeLineEndings('a\r\nb\r\n', 'lf', false)).toBe('a\nb\n')
  })

  it('filters sidebar files with hidden flag and custom glob include/exclude rules', () => {
    expect(shouldIncludeFile('notes/a.md', 'a.md', false, [])).toBe(true)
    expect(shouldIncludeFile('.hidden.md', '.hidden.md', false, [])).toBe(false)
    expect(shouldIncludeFile('.hidden.md', '.hidden.md', true, [])).toBe(true)
    expect(shouldIncludeFile('data/table.csv', 'table.csv', false, ['*.csv'])).toBe(true)
    expect(shouldIncludeFile('drafts/draft-1.md', 'draft-1.md', false, ['!**/draft-*.md'])).toBe(false)
  })

  it('sorts file tree nodes naturally and groups folders first', () => {
    const nodes: FileTreeNode[] = [
      { name: 'ch10.md', baseName: 'ch10', ext: '.md', path: '/ch10.md', parentPath: '/', isDirectory: false, mtimeMs: 10, ctimeMs: 10, size: 1 },
      { name: 'ch2.md', baseName: 'ch2', ext: '.md', path: '/ch2.md', parentPath: '/', isDirectory: false, mtimeMs: 20, ctimeMs: 20, size: 1 },
      { name: 'assets', baseName: 'assets', ext: '', path: '/assets', parentPath: '/', isDirectory: true, mtimeMs: 5, ctimeMs: 5, size: 0 }
    ]
    const sorted = sortNodes(nodes, 'natural', 'asc', true)
    expect(sorted.map((n) => n.name)).toEqual(['assets', 'ch2.md', 'ch10.md'])
  })

  it('formats relative image paths, expands ${filename}.assets, and parses uploader URLs', () => {
    const docPath = path.resolve('/docs/guide.md')
    const dest = resolveCopyDestinationDir({
      action: 'copy-filename-assets',
      documentPath: docPath,
      customImageStorage: './assets'
    })
    expect(dest).toBe(path.resolve('/docs/guide.assets'))

    const yamlOverride = resolveCopyDestinationDir({
      action: 'none',
      documentPath: docPath,
      yamlCopyTo: './custom-${filename}',
      customImageStorage: './assets'
    })
    expect(yamlOverride).toBe(path.resolve('/docs/custom-guide'))

    const formatted = formatMarkdownImagePath({
      targetFilePath: path.resolve('/docs/guide.assets/my pic.png'),
      documentPath: docPath,
      useRelativePath: true,
      relativePathWithDot: true,
      autoEscapeImageURL: true
    })
    expect(formatted).toBe('./guide.assets/my%20pic.png')

    expect(extractUploadedUrl('[PicGo INFO]: Uploading...\nhttps://cdn.example.com/a/b.png\n')).toBe(
      'https://cdn.example.com/a/b.png'
    )
  })

  it('builds standalone styled & plain HTML exports with outline sidebar', () => {
    const htmlProfile = { ...DEFAULT_EXPORT_PROFILES[1], includeOutlineSidebar: true }
    const styled = buildStandaloneHtmlDocument({
      title: 'Demo',
      renderedHtml: '<h1>Intro</h1><p>Hello</p>',
      themeCss: '#write { color: #111; }',
      profile: htmlProfile,
      includeStyles: true,
      headings: [{ level: 1, text: 'Intro' }]
    })
    expect(styled).toContain('typora-export-sidebar')
    expect(styled).toContain('#write { color: #111; }')

    const plain = buildStandaloneHtmlDocument({
      title: 'Demo',
      renderedHtml: '<h1>Intro</h1>',
      themeCss: '#write { color: #111; }',
      profile: DEFAULT_EXPORT_PROFILES[2],
      includeStyles: false,
      headings: [{ level: 1, text: 'Intro' }]
    })
    expect(plain).not.toContain('<style>')
  })

  it('merges custom shortcuts and provides zh-CN & en-US i18n translations', () => {
    const merged = mergeKeyBindings({ 'Always on Top': 'Ctrl+Shift+P' })
    expect(merged['Always on Top']).toBe('Ctrl+Shift+P')
    expect(merged['Save']).toBe('Ctrl+S')
    expect(parseShortcut('Ctrl+Shift+K')).toEqual({ ctrl: true, shift: true, alt: false, meta: false, key: 'k' })
    expect(toElectronAccelerator('Ctrl+Shift+S')).toBe('CommandOrControl+Shift+S')
    expect(t('zh-CN', 'pref.title')).toBe('偏好设置')
    expect(t('en-US', 'pref.title')).toBe('Preferences')
  })

  it('migrates legacy pre-v2 & v2 settings.json once while respecting explicit v3 user overrides', () => {
    const legacySaved = { enableTabs: false, lineWiseCopyCut: true, theme: 'night' }
    const legacyMerged = { ...DEFAULT_SETTINGS, ...legacySaved }
    const migrated = migratePersistedSettings(legacySaved, legacyMerged)
    expect(migrated.migrated).toBe(true)
    expect(migrated.settings.enableTabs).toBe(true)
    expect(migrated.settings.lineWiseCopyCut).toBe(false)
    expect(migrated.settings.settingsSchemaVersion).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(migrated.settings.theme).toBe('night')

    // v2 -> v3 migration defaults lineWiseCopyCut to false (No-op) without touching v2 enableTabs opt-out
    const v2Saved = { settingsSchemaVersion: 2, enableTabs: false, lineWiseCopyCut: true }
    const v2Merged = { ...DEFAULT_SETTINGS, ...v2Saved }
    const v2Migrated = migratePersistedSettings(v2Saved, v2Merged)
    expect(v2Migrated.migrated).toBe(true)
    expect(v2Migrated.settings.enableTabs).toBe(false)
    expect(v2Migrated.settings.lineWiseCopyCut).toBe(false)
    expect(v2Migrated.settings.settingsSchemaVersion).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)

    // Once on v3, explicit user overrides (enableTabs: false, lineWiseCopyCut: true) are strictly preserved!
    const v3Custom = {
      settingsSchemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
      enableTabs: false,
      lineWiseCopyCut: true
    }
    const v3Merged = { ...DEFAULT_SETTINGS, ...v3Custom }
    const kept = migratePersistedSettings(v3Custom, v3Merged)
    expect(kept.migrated).toBe(false)
    expect(kept.settings.enableTabs).toBe(false)
    expect(kept.settings.lineWiseCopyCut).toBe(true)
  })

  it('lists 1-level directory children lazily in Project (readable docs & images only) and Directory (all files) modes', async () => {
    const lib = new LibraryService()
    // 1. Project mode: filters out code-only/build directories (src, out, release, node_modules) and non-readable files (package.json)
    const tProj = Date.now()
    const projNodes = await lib.listDirectoryChildren(process.cwd(), DEFAULT_SETTINGS, 'project')
    expect(Date.now() - tProj).toBeLessThan(1000)
    expect(projNodes.some((n) => n.name === 'README.md' && n.fileKind === 'markdown')).toBe(true)
    expect(projNodes.some((n) => n.name === 'package.json')).toBe(false)
    expect(projNodes.some((n) => n.name === 'src')).toBe(false)
    expect(projNodes.some((n) => n.name === 'release')).toBe(false)
    expect(projNodes.some((n) => n.name === 'node_modules')).toBe(false)

    // 2. Directory mode: lists ALL files & directories lazily (1 level, never recursing upfront)
    const tDir = Date.now()
    const dirNodes = await lib.listDirectoryChildren(process.cwd(), DEFAULT_SETTINGS, 'directory')
    expect(Date.now() - tDir).toBeLessThan(1000)
    expect(dirNodes.some((n) => n.name === 'src' && n.isDirectory && n.childrenLoaded === false)).toBe(true)
    expect(dirNodes.some((n) => n.name === 'package.json' && n.fileKind === 'text')).toBe(true)
    expect(dirNodes.some((n) => n.name === 'README.md' && n.fileKind === 'markdown')).toBe(true)
    const srcNode = dirNodes.find((n) => n.name === 'src')
    expect(srcNode?.children).toBeUndefined()

    // 3. System drives enumeration is non-blocking and includes at least current drive root
    const tDrives = Date.now()
    const drives = await lib.listSystemDrives()
    expect(Date.now() - tDrives).toBeLessThan(1000)
    expect(drives.length).toBeGreaterThanOrEqual(1)
  })

  it('searches both filenames and full-text content across multiple projects and extra open files with project tags', async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'markora-search-unit-'))
    const projAlpha = path.join(tmpBase, 'projAlpha')
    const projBeta = path.join(tmpBase, 'projBeta')
    const externalDir = path.join(tmpBase, 'externalDocs')
    fs.mkdirSync(projAlpha, { recursive: true })
    fs.mkdirSync(projBeta, { recursive: true })
    fs.mkdirSync(externalDir, { recursive: true })

    const alphaGuide = path.join(projAlpha, 'alpha-guide.md')
    const betaNotes = path.join(projBeta, 'beta-notes.md')
    const outsideDoc = path.join(externalDir, 'outside-guide.md')
    fs.writeFileSync(alphaGuide, '# Alpha\n\nShared CrossProjectNeedle token on line 3\n', 'utf8')
    fs.writeFileSync(betaNotes, '# Beta\n\nAnother CrossProjectNeedle hit here\n', 'utf8')
    fs.writeFileSync(outsideDoc, '# External\n\nExternal CrossProjectNeedle hit\n', 'utf8')

    const lib = new LibraryService()
    try {
      // 1. Filename search across both projects + extraFilePaths
      const fnRes = await lib.searchInFolder(
        {
          folderPath: projAlpha,
          folderPaths: [projAlpha, projBeta],
          extraFilePaths: [outsideDoc],
          includeFileNames: true,
          query: 'guide',
          caseSensitive: false,
          wholeWord: false,
          useRegexp: false
        },
        DEFAULT_SETTINGS
      )
      expect(fnRes.some((r) => r.fileName === 'alpha-guide.md' && r.fileNameMatched && r.projectName === 'projAlpha')).toBe(
        true
      )
      expect(
        fnRes.some((r) => r.fileName === 'outside-guide.md' && r.fileNameMatched && r.projectName === 'externalDocs')
      ).toBe(true)

      // 2. Full-text content search across all mounted projects + extra open files
      const textRes = await lib.searchInFolder(
        {
          folderPath: projAlpha,
          folderPaths: [projAlpha, projBeta],
          extraFilePaths: [outsideDoc],
          includeFileNames: true,
          query: 'CrossProjectNeedle',
          caseSensitive: false,
          wholeWord: false,
          useRegexp: false
        },
        DEFAULT_SETTINGS
      )
      expect(textRes.length).toBe(3)
      expect(textRes.map((r) => r.projectName).sort()).toEqual(['externalDocs', 'projAlpha', 'projBeta'])
      expect(textRes.every((r) => r.matches.length === 1 && r.matches[0].line === 3)).toBe(true)
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true })
    }
  })

  it('Round 19: embeds local images as Base64 data URIs on HTML export and rejects illegal/traversal filenames', () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'notelia-r19-unit-'))
    try {
      // 1x1 transparent PNG
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
      )
      const imgDir = path.join(tmpBase, 'assets')
      fs.mkdirSync(imgDir, { recursive: true })
      const imgPath = path.join(imgDir, 'my pic.png')
      fs.writeFileSync(imgPath, pngBytes)
      const mdPath = path.join(tmpBase, 'doc.md')

      const htmlIn = `<p><img src="markora-local://file?path=${encodeURIComponent(imgPath)}" /></p><p><img src="assets/my%20pic.png" /></p><p><img src="https://example.com/keep.png" /></p>`
      const htmlOut = inlineLocalImagesAsDataUri(htmlIn, mdPath)
      expect((htmlOut.match(/data:image\/png;base64,/g) || []).length).toBe(2)
      expect(htmlOut).toContain('https://example.com/keep.png')

      // Filename validation guards
      expect(validateFileSystemName('notes.md').ok).toBe(true)
      expect(validateFileSystemName('..').ok).toBe(false)
      expect(validateFileSystemName('../evil.md').ok).toBe(false)
      expect(validateFileSystemName('bad:name?.md').ok).toBe(false)
      expect(validateFileSystemName('CON.md').ok).toBe(false)
      expect(validateFileSystemName('trailing.').ok).toBe(false)

      const lib = new LibraryService()
      expect(lib.createFile(tmpBase, '../escape.md').ok).toBe(false)
      expect(lib.createFolder(tmpBase, 'bad*dir').ok).toBe(false)
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true })
    }
  })
})
