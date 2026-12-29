import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PDFDocument, PDFName } from 'pdf-lib'
import { test, expect, _electron as electron } from '@playwright/test'

const SHOWCASE_MD = `---
title: Markora Showcase
typora-copy-images-to: ./assets
---

[toc]

# Markora — Seamless Markdown Editor

Welcome to **Markora**, featuring *italic*, ==highlighted==, ~~strike~~, \`inlineCode()\`, and inline math $E = mc^2$.

> [!NOTE]
> Clean-room Electron + ProseMirror + CodeMirror 6 + MathJax 4 implementation.

## Task List & Table

- [x] Unibody frameless window & MegaMenu
- [x] Cursor-reveal inline Markdown syntax
- [ ] Export to PDF with bookmarks

| Engine | Role | Status |
| :--- | :---: | ---: |
| ProseMirror | WYSIWYG Core | Ready |
| CodeMirror 6 | Code & Source | Ready |
| MathJax 4 | LaTeX SVG | Ready |

## Math & Diagrams

$$
\\int_0^\\infty e^{-x^2} \\, dx = \\frac{\\sqrt{\\pi}}{2}
$$

\`\`\`mermaid
graph LR
  A[Markdown] --> B[ProseMirror AST]
  B --> C[Live Preview]
\`\`\`

\`\`\`flow
st=>start: Write
op=>operation: Render
e=>end: Export
st->op->e
\`\`\`

\`\`\`sequence
Title: Sync Flow
Editor->Main: Save File
Main-->Editor: Saved OK
\`\`\`

\`\`\`ts
export function greet(name: string): string {
  return \`Hello, \${name}!\`
}
\`\`\`

Reference note[^1].

[^1]: Verified via Playwright Electron E2E.
`

test.describe('Markora Desktop E2E Verification', () => {
  test('verifies WYSIWYG editing, cursor-reveal, source mode, themes, outline, search, tabs, and visual screenshots', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'markora-e2e-'))
    const userDataDir = path.join(tmpRoot, 'userdata')
    const workspaceDir = path.join(tmpRoot, 'workspace')
    const screenshotsDir = path.resolve(
      process.env.MARKORA_SCREENSHOT_DIR || path.join(tmpRoot, 'screenshots')
    )
    fs.mkdirSync(userDataDir, { recursive: true })
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(screenshotsDir, { recursive: true })

    const showcasePath = path.join(workspaceDir, 'showcase.md')
    const notesPath = path.join(workspaceDir, 'notes.md')
    fs.writeFileSync(showcasePath, SHOWCASE_MD, 'utf8')
    fs.writeFileSync(notesPath, '# Second Note\n\nSearchTargetToken inside second file.\n', 'utf8')

    const app = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js'), showcasePath],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: userDataDir
      }
    })

    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (err) => errors.push(err.message))

    await page.waitForSelector('[data-testid="markora-app"]', { timeout: 20000 })
    await page.waitForSelector('#write .ProseMirror', { timeout: 15000 })

    // Wait briefly for MathJax 4 and Mermaid SVGs to render
    await page.waitForTimeout(1600)

    // 1. Verify Unibody chrome, Sidebar, Editor, Footer
    await expect(page.locator('#top-titlebar')).toBeVisible()
    await expect(page.locator('#typora-sidebar')).toBeVisible()
    await expect(page.locator('#write h1')).toContainText('Markora — Seamless Markdown Editor')
    await expect(page.locator('#write .md-alert-note')).toBeVisible()
    await expect(page.locator('#write .md-meta-block')).toBeVisible()
    await expect(page.locator('#write .md-toc')).toBeVisible()
    await expect(page.locator('#write table')).toBeVisible()
    await expect(page.locator('#write .md-fences .cm-editor')).toBeVisible()
    await expect(page.locator('#write .md-math-block svg').first()).toBeVisible()
    await expect(page.locator('#write .md-diagram-block svg')).toHaveCount(3)

    // Capture GitHub theme screenshot (top + scrolled math/diagrams/table view)
    await page.screenshot({ path: path.join(screenshotsDir, '01-github-showcase.png') })
    await page.locator('#write .md-diagram-block').first().scrollIntoViewIfNeeded()
    await page.waitForTimeout(250)
    await page.screenshot({ path: path.join(screenshotsDir, '06-math-diagrams-table.png') })
    await page.locator('#write h1').scrollIntoViewIfNeeded()
    await page.waitForTimeout(150)

    // 1b. Verify real Native HTML + PDF (with pdf-lib Outlines) Export on disk
    const outHtmlPath = path.join(tmpRoot, 'exported.html')
    const outPdfPath = path.join(tmpRoot, 'exported.pdf')
    const htmlExportRes = await page.evaluate(
      async ({ filePath, overwritePath }) => {
        const { themeCss } = await window.markoraApi.themes.readCss('github')
        return window.markoraApi.export.runExport({
          profileId: 'html-default',
          filePath,
          title: 'showcase',
          markdown: '# Exported Heading\n\nBody text.',
          renderedHtml: document.querySelector('#write .ProseMirror')?.innerHTML || '<h1>Exported</h1>',
          themeId: 'github',
          themeCss,
          overwritePath
        })
      },
      { filePath: showcasePath, overwritePath: outHtmlPath }
    )
    expect(htmlExportRes.ok).toBe(true)
    expect(fs.existsSync(outHtmlPath)).toBe(true)
    expect(fs.readFileSync(outHtmlPath, 'utf8')).toContain('Markora — Seamless Markdown Editor')

    const pdfExportRes = await page.evaluate(
      async ({ filePath, overwritePath }) => {
        const { themeCss } = await window.markoraApi.themes.readCss('github')
        return window.markoraApi.export.runExport({
          profileId: 'pdf-default',
          filePath,
          title: 'showcase',
          markdown: '# Markora\n\n## Section A\n\nBody text.',
          renderedHtml: document.querySelector('#write .ProseMirror')?.innerHTML || '<h1>Exported</h1>',
          themeId: 'github',
          themeCss,
          overwritePath
        })
      },
      { filePath: showcasePath, overwritePath: outPdfPath }
    )
    expect(pdfExportRes.ok).toBe(true)
    expect(fs.existsSync(outPdfPath)).toBe(true)
    const pdfBuf = fs.readFileSync(outPdfPath)
    expect(pdfBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-')
    const parsedPdf = await PDFDocument.load(pdfBuf)
    expect(parsedPdf.getPageCount()).toBeGreaterThanOrEqual(1)
    expect(parsedPdf.catalog.has(PDFName.of('Outlines'))).toBe(true)

    // 2. Verify Cursor-Reveal inline Markdown syntax when cursor enters **Markora**
    const boldEl = page.locator('#write strong').first()
    await boldEl.click()
    await page.waitForTimeout(150)
    await expect(page.locator('#write .md-meta').first()).toContainText('**')

    // 3. Verify Outline sidebar sync
    await page.locator('[data-testid="sidebar-tab-outline"]').click()
    await expect(page.locator('#outline-content')).toContainText('Task List & Table')
    await expect(page.locator('#outline-content')).toContainText('Math & Diagrams')

    // 4. Verify Word Count popover
    await page.locator('[data-testid="footer-word-count"]').click()
    await expect(page.locator('[data-testid="word-count-popover"]')).toBeVisible()
    await page.locator('[data-testid="footer-word-count"]').click()

    // 5. Verify Source Code Mode round-trip (CodeMirror 6)
    await page.locator('[data-testid="source-mode-btn"]').click()
    await expect(page.locator('#typora-source .cm-editor')).toBeVisible()
    await expect(page.locator('#typora-source')).toContainText('> [!NOTE]')
    await page.screenshot({ path: path.join(screenshotsDir, '02-source-mode.png') })
    await page.locator('[data-testid="source-mode-btn"]').click()
    await expect(page.locator('#write h1')).toContainText('Markora — Seamless Markdown Editor')

    // 6. Verify MegaMenu + Night Theme switch + Theme CSS live injection
    await page.locator('[data-testid="megamenu-toggle-btn"]').click()
    await expect(page.locator('[data-testid="megamenu-overlay"]')).toBeVisible()
    await page.locator('[data-testid="megamenu-nav-theme"]').click()
    await page.screenshot({ path: path.join(screenshotsDir, '03-megamenu-themes.png') })
    await page.locator('[data-testid="theme-card-night"]').click()
    await page.waitForTimeout(300)
    await page.locator('[data-testid="megamenu-back-btn"]').click()
    await expect(page.locator('[data-testid="megamenu-overlay"]')).toBeHidden()
    const bgColor = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    expect(bgColor).toBe('rgb(54, 59, 64)')
    await page.screenshot({ path: path.join(screenshotsDir, '04-night-showcase.png') })

    // 7. Verify Find & Replace inside document
    await page.keyboard.press('Control+h')
    await expect(page.locator('[data-testid="find-replace-panel"]')).toBeVisible()
    await page.locator('[data-testid="find-input"]').fill('Ready')
    await page.waitForTimeout(150)
    await expect(page.locator('[data-testid="find-match-count"]')).toContainText('/3')
    await page.locator('[data-testid="replace-input"]').fill('Verified')
    await page.locator('[data-testid="replace-all-btn"]').click()
    await expect(page.locator('#write table')).toContainText('Verified')
    await page.keyboard.press('Escape')

    // 8. Verify Cross-File Search in Sidebar
    await page.locator('[data-testid="sidebar-tab-search"]').click()
    await page.locator('[data-testid="sidebar-search-input"]').fill('SearchTargetToken')
    await page.waitForTimeout(300)
    await expect(page.locator('#file-library-search')).toContainText('notes.md')

    // 9. Verify IDEA-style Multi-Tab bar is visible by default on launch & supports creating new tabs
    await page.evaluate(() => window.markoraApi.settings.update({ theme: 'github' }))
    await expect(page.locator('[data-testid="markora-tabbar"]')).toBeVisible()
    await page.locator('[data-testid="new-tab-btn"]').click()
    await expect(page.locator('.markora-tab')).toHaveCount(2)

    // 10. Verify live InputRules on fresh tab: typing "# Live Heading" and "**BoldWord**"
    const editor = page.locator('#write .ProseMirror')
    await editor.click()
    await page.keyboard.type('# Live Heading')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Testing **BoldWord** and ==Glow==!')
    await expect(page.locator('#write h1')).toContainText('Live Heading')
    await expect(page.locator('#write strong')).toContainText('BoldWord')
    await expect(page.locator('#write mark')).toContainText('Glow')

    // 11. Verify Inline Preferences inside MegaMenu (General FIRST, enableTabs in General, showToolbar in Appearance, NO popup window!)
    await page.locator('[data-testid="titlebar-file-btn"]').click()
    await expect(page.locator('[data-testid="megamenu-overlay"]')).toBeVisible()
    await expect(page.locator('[data-testid="megamenu-autosave-toggle"]')).toHaveCount(0)
    await page.locator('[data-testid="megamenu-nav-preferences"]').click()
    const inlinePref = page.locator('[data-testid="megamenu-overlay"] [data-testid="preferences-view"]')
    await expect(inlinePref).toBeVisible({ timeout: 10000 })
    expect(app.windows()).toHaveLength(1)
    const navOrder = await inlinePref
      .locator('.preferences-nav-item')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))
    expect(navOrder).toEqual([
      'pref-nav-general',
      'pref-nav-files',
      'pref-nav-appearance',
      'pref-nav-editor',
      'pref-nav-markdown',
      'pref-nav-image',
      'pref-nav-shortcuts',
      'pref-nav-export'
    ])
    // Default active tab is General, containing enableTabs toggle!
    await expect(inlinePref.locator('[data-testid="pref-nav-general"]')).toHaveClass(/active/)
    await expect(inlinePref.locator('[data-testid="pref-enable-tabs"]')).toBeVisible()
    // Appearance tab contains showToolbar & indentFirstLine toggles (and NOT enableTabs!)
    await inlinePref.locator('[data-testid="pref-nav-appearance"]').click()
    await page.waitForTimeout(200)
    await expect(inlinePref.locator('[data-testid="pref-show-toolbar"]')).toBeVisible()
    await expect(inlinePref.locator('[data-testid="pref-indent-first-line"]')).toBeVisible()
    await expect(inlinePref.locator('[data-testid="pref-enable-tabs"]')).toHaveCount(0)
    await page.screenshot({ path: path.join(screenshotsDir, '05-preferences.png') })
    await page.locator('[data-testid="megamenu-back-btn"]').click()
    await expect(page.locator('[data-testid="megamenu-overlay"]')).toBeHidden()
    // Even calling openPreferencesWindow IPC opens inline inside MegaMenu without spawning any popup window
    await page.evaluate(() => window.markoraApi.window.openPreferencesWindow('files'))
    await expect(inlinePref).toBeVisible({ timeout: 5000 })
    expect(app.windows()).toHaveLength(1)
    await page.locator('[data-testid="megamenu-back-btn"]').click()

    expect(errors).toEqual([])
    await app.close()
  })

  test('verifies inline cursor escape (`code`, **bold**, *italic*), ```bash Enter & highlighting, click below code block, and drag-and-drop open', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'markora-e2e-fixes-'))
    const userDataDir = path.join(tmpRoot, 'userdata')
    fs.mkdirSync(userDataDir, { recursive: true })

    const dropFile1 = path.join(tmpRoot, 'dropped-first.md')
    const dropFile2 = path.join(tmpRoot, 'dropped-second.md')
    fs.writeFileSync(dropFile1, '# Dropped First\n\nOpened directly in blank window!\n', 'utf8')
    fs.writeFileSync(dropFile2, '# Dropped Second\n\nOpened in new window without overwriting!\n', 'utf8')

    const app = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js')],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: userDataDir
      }
    })

    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (err) => errors.push(err.message))

    await page.waitForSelector('[data-testid="markora-app"]', { timeout: 15000 })
    await page.waitForSelector('#write .ProseMirror', { timeout: 15000 })

    // 1. Verify Drag-and-Drop on a fresh blank window using a REAL OS-backed File (via setInputFiles -> webUtils.getPathForFile)
    const droppedOk = await page.evaluate(() => typeof window.markoraApi.system.getPathForFile === 'function')
    expect(droppedOk).toBe(true)

    await page.evaluate(() => {
      const inp = document.createElement('input')
      inp.type = 'file'
      inp.id = '__e2e_drop_helper__'
      inp.style.display = 'none'
      document.body.appendChild(inp)
    })
    await page.locator('#__e2e_drop_helper__').setInputFiles(dropFile1)
    await page.evaluate(() => {
      const inp = document.getElementById('__e2e_drop_helper__') as HTMLInputElement
      const file = inp.files?.[0]
      if (!file) throw new Error('No OS-backed file attached')
      const dt = new DataTransfer()
      dt.items.add(file)
      const evt = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })
      window.dispatchEvent(evt)
    })
    await expect(page.locator('#write h1')).toContainText('Dropped First', { timeout: 10000 })

    // Dropping a 2nd .md file onto a window with an open file prompts the user: choosing "New Window" opens a NEW window without overwriting the current doc
    await page.locator('#__e2e_drop_helper__').setInputFiles(dropFile2)
    await page.evaluate(() => {
      const inp = document.getElementById('__e2e_drop_helper__') as HTMLInputElement
      const file = inp.files?.[0]
      if (!file) throw new Error('No OS-backed file attached')
      const dt = new DataTransfer()
      dt.items.add(file)
      window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
    })
    const dropDialog = page.locator('[data-testid="drop-decision-dialog"]')
    await expect(dropDialog).toBeVisible({ timeout: 5000 })
    await expect(dropDialog).toHaveAttribute('data-step', 'open-target')
    const secondWinPromise = app.waitForEvent('window')
    await page.locator('[data-testid="drop-open-new-window-btn"]').click()
    const secondPage = await secondWinPromise
    await secondPage.waitForSelector('#write h1', { timeout: 15000 })
    await expect(secondPage.locator('#write h1')).toContainText('Dropped Second')
    await expect(page.locator('#write h1')).toContainText('Dropped First')
    await secondPage.close()

    // Start a fresh clean blank tab/document for typing tests
    await page.keyboard.press('Control+n')
    await page.waitForTimeout(200)
    const editor = page.locator('#write .ProseMirror')
    await editor.click()

    // 2. Inline code `abc`: immediately after closing `, typing " plain" lands OUTSIDE <code>!
    await page.keyboard.type('`abc` plain')
    await expect(page.locator('#write code').first()).toHaveText('abc')
    await expect(page.locator('#write p').first()).toHaveText('abc plain')

    // Now test at exact end of line: `xyz` -> proximity immediately reveals `xyz`| (2 .md-meta),
    // ArrowLeft enters `xyz|` -> type '1' -> ArrowRight exits to `xyz1`| -> type ' tail' (collapses .md-meta to 0!)
    await page.keyboard.press('Enter')
    await page.keyboard.type('`xyz`')
    await expect(page.locator('#write code').nth(1)).toHaveText('xyz')
    await expect(page.locator('#write .md-meta')).toHaveCount(2)

    await page.keyboard.press('ArrowLeft')
    await expect(page.locator('#write .md-meta')).toHaveCount(2)
    await page.keyboard.type('1')
    await expect(page.locator('#write code').nth(1)).toHaveText('xyz1')

    await page.keyboard.press('ArrowRight')
    await expect(page.locator('#write .md-meta')).toHaveCount(2)
    await page.keyboard.type(' tail')
    await expect(page.locator('#write .md-meta')).toHaveCount(0)
    await expect(page.locator('#write code').nth(1)).toHaveText('xyz1')
    await expect(page.locator('#write p').nth(1)).toHaveText('xyz1 tail')

    // 3. Bold **bold** and Italic *ital* cursor escape (both immediately after closing & via ArrowLeft/ArrowRight)
    await page.keyboard.press('Enter')
    await page.keyboard.type('**bold** after ')
    await page.keyboard.type('*ital* done')
    await expect(page.locator('#write strong').first()).toHaveText('bold')
    await expect(page.locator('#write em').first()).toHaveText('ital')
    await expect(page.locator('#write p').nth(2)).toHaveText('bold after ital done')

    // 4. ```bash + Enter between two neighboring paragraphs: NO line swallowing + real syntax highlighting!
    await page.keyboard.press('Enter')
    await page.keyboard.type('Line Above Fence')
    await page.keyboard.press('Enter')
    await page.keyboard.type('```bash')
    await page.keyboard.press('Enter')
    // Ensure code block was created and auto-focused into CodeMirror 6!
    await expect(page.locator('#write .md-fences[data-lang="bash"] .cm-editor')).toBeVisible({ timeout: 10000 })
    await page.waitForTimeout(250)
    // Type bash script directly (proving auto-focus worked!)
    await page.keyboard.type('if true; then echo "hello" # hi\nfi')
    await page.waitForTimeout(500)

    // Verify Line Above was NOT swallowed
    await expect(page.locator('#write p', { hasText: 'Line Above Fence' })).toHaveCount(1)

    // Verify CodeMirror 6 applied real syntax highlighting spans with distinct colors (Typora light palette)
    const tokenColors = await page.evaluate(() => {
      const spans = Array.from(document.querySelectorAll('#write .md-fences[data-lang="bash"] .cm-line span'))
      const colors = new Set<string>()
      for (const s of spans) {
        const c = getComputedStyle(s).color
        if (c) colors.add(c)
      }
      return { spanCount: spans.length, colors: Array.from(colors) }
    })
    expect(tokenColors.spanCount).toBeGreaterThanOrEqual(4)
    expect(tokenColors.colors.length).toBeGreaterThanOrEqual(3)

    // 5. Clicking empty whitespace below the trailing code block creates & focuses a new paragraph below it!
    const fenceBox = await page.locator('#write .md-fences[data-lang="bash"]').boundingBox()
    expect(fenceBox).not.toBeNull()
    await page.mouse.click(fenceBox!.x + 40, fenceBox!.y + fenceBox!.height + 55)
    await page.waitForTimeout(150)
    await page.keyboard.type('Paragraph below trailing code block!')
    await expect(page.locator('#write p').last()).toHaveText('Paragraph below trailing code block!')

    // 6. Test ```bash + Enter explicitly between an ALREADY-EXISTING upper AND lower paragraph (zero swallowing!)
    await page.keyboard.press('Enter')
    await page.keyboard.type('Upper Keep')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Lower Keep')
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.type('```bash')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(200)
    await expect(page.locator('#write p', { hasText: 'Upper Keep' })).toHaveCount(1)
    await expect(page.locator('#write p', { hasText: 'Lower Keep' })).toHaveCount(1)
    const secondFenceText = await page.locator('#write .md-fences[data-lang="bash"]').nth(1).locator('.cm-content').textContent()
    expect((secondFenceText || '').trim()).toBe('')

    expect(errors).toEqual([])
    await app.close()
  })

  test('verifies Source Mode bidirectional cursor sync (incl. empty-line upward snap & top clamp), auto-save, close-prompt cancel, image align/alt/syntax/left-caret, and Typora .unholdable bottom line', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'markora-e2e-v2-'))
    const userDataDir = path.join(tmpRoot, 'userdata')
    fs.mkdirSync(userDataDir, { recursive: true })

    const sampleSvgData =
      'data:image/svg+xml;utf8,' +
      encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="180" height="72"><rect width="180" height="72" rx="8" fill="#4183c4"/><text x="90" y="42" fill="#fff" text-anchor="middle" font-family="sans-serif" font-size="16">Markora Img</text></svg>')

    const testDocPath = path.join(tmpRoot, 'v2-verify.md')
    fs.writeFileSync(
      testDocPath,
      [
        '# Top Heading',
        '',
        'First paragraph alpha.',
        '',
        'Second paragraph beta.',
        '',
        '```bash',
        'echo "hello markora"',
        '```',
        '',
        `![Broken Fallback](./nonexistent-photo.png)`,
        '',
        `![Sample Logo Left](${sampleSvgData})`,
        '',
        `![Sample Logo Right](${sampleSvgData})`,
        '',
        'Final text line'
      ].join('\n'),
      'utf8'
    )

    const app = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js'), testDocPath],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: userDataDir
      }
    })

    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (err) => errors.push(err.message))
    await page.waitForSelector('#write .ProseMirror', { timeout: 15000 })

    // 1. Source Mode bidirectional cursor sync + REAL Ctrl+/ shortcut (NEVER inserts <!-- --> in WYSIWYG or Source Mode!)
    await page.locator('#write p', { hasText: 'Second paragraph beta.' }).click()
    await page.keyboard.press('End')
    await page.keyboard.press('Control+/')
    await expect(page.locator('#typora-source .cm-editor')).toBeVisible({ timeout: 10000 })
    await page.waitForTimeout(250)

    const sourceLineAfterEnter = await page.evaluate(() => {
      const activeLine = document.querySelector('#typora-source .cm-activeLine')
      return activeLine?.textContent || ''
    })
    expect(sourceLineAfterEnter).toContain('Second paragraph beta.')
    expect(sourceLineAfterEnter).not.toContain('<!--')

    // Insert 2 blank lines at very top of Source Mode, place cursor on blank line 1 -> press Ctrl+/ to exit Source Mode -> MUST clamp to top (# Top Heading) with NO <!-- comment!
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Control+/')
    await expect(page.locator('#write h1')).toBeVisible()
    await page.waitForTimeout(200)
    await page.keyboard.type('TOP_')
    await expect(page.locator('#write h1')).toContainText('TOP_Top Heading')
    await expect(page.locator('#write')).not.toContainText('<!--')

    // Put cursor on blank line BETWEEN "First paragraph alpha." and "Second paragraph beta." -> press Ctrl+/ -> snaps UPWARD to end of "First paragraph alpha."!
    await page.keyboard.press('Control+/')
    await expect(page.locator('#typora-source .cm-editor')).toBeVisible({ timeout: 10000 })
    await page.waitForTimeout(250)
    // Move to the blank line right below "First paragraph alpha."
    await page.locator('#typora-source .cm-line', { hasText: 'First paragraph alpha.' }).click()
    await page.keyboard.press('End')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Control+/')
    await page.waitForTimeout(200)
    await page.keyboard.type(' [SNAP]')
    await expect(page.locator('#write p', { hasText: 'First paragraph alpha.' })).toContainText('First paragraph alpha. [SNAP]')

    // 1b. Ctrl+/ inside a WYSIWYG fenced code block MUST stay in WYSIWYG and toggle code comment (# echo ...)!
    const bashCodeContent = page.locator('#write .md-fences .cm-content').first()
    await expect(bashCodeContent).toBeVisible({ timeout: 10000 })
    await bashCodeContent.click()
    await page.waitForTimeout(150)
    await page.keyboard.press('Control+/')
    await page.waitForTimeout(150)
    await expect(page.locator('#typora-source')).not.toBeVisible()
    await expect(bashCodeContent).toContainText('# echo "hello markora"')
    // Pressing Ctrl+/ again inside the code block uncomments it cleanly
    await page.keyboard.press('Control+/')
    await page.waitForTimeout(150)
    await expect(page.locator('#typora-source')).not.toBeVisible()
    const bashTextAfterToggle = await bashCodeContent.innerText()
    expect(bashTextAfterToggle.trim()).toBe('echo "hello markora"')

    // 2. Auto-Save verification: wait 2.1s without pressing Ctrl+S -> disk file MUST automatically contain our edits!
    await page.waitForTimeout(2100)
    const diskContent = fs.readFileSync(testDocPath, 'utf8')
    expect(diskContent).toContain('TOP_Top Heading')
    expect(diskContent).toContain('First paragraph alpha. [SNAP]')
    expect(diskContent).not.toContain('<!--')

    // 3. Images: top directly-editable pure Markdown bar + bottom unit-divided GUI panel + zero focus kick-out!
    const brokenPara = page.locator('#write p.md-image-paragraph').first()
    await expect(brokenPara).toBeVisible()
    const defaultAlign = await brokenPara.evaluate((el) => getComputedStyle(el).textAlign)
    expect(defaultAlign).toBe('center')

    // Click broken image body to select -> top Markdown bar ABOVE image, bottom GUI panel BELOW image
    await brokenPara.locator('.md-img-error').click()
    const mdInput = brokenPara.locator('[data-testid="img-md-input"]')
    const altInput = brokenPara.locator('[data-testid="img-alt-input"]')
    const srcInput = brokenPara.locator('[data-testid="img-src-input"]')
    const guiPanel = brokenPara.locator('.md-image-gui-panel')
    await expect(mdInput).toBeVisible()
    await expect(guiPanel).toBeVisible()
    await expect(brokenPara.locator('[data-testid="img-align-center"]')).toBeVisible()
    await expect(brokenPara.locator('[data-testid="img-browse-btn"]')).toBeVisible()
    await expect(mdInput).toHaveValue('![Broken Fallback](./nonexistent-photo.png)')

    // Verify clear vertical separation: Top Markdown bar < Image < Bottom GUI panel
    const mdBarBox = await brokenPara.locator('.md-image-md-bar').boundingBox()
    const errorBox = await brokenPara.locator('.md-img-error').boundingBox()
    const guiBox = await guiPanel.boundingBox()
    expect(mdBarBox).not.toBeNull()
    expect(errorBox).not.toBeNull()
    expect(guiBox).not.toBeNull()
    expect(mdBarBox!.y + mdBarBox!.height).toBeLessThanOrEqual(errorBox!.y + 2)
    expect(errorBox!.y + errorBox!.height).toBeLessThanOrEqual(guiBox!.y + 2)

    // Character-by-character typing in altInput MUST NOT kick focus out after 1 character!
    await altInput.click()
    await page.keyboard.press('Control+a')
    await page.keyboard.type('自定义加载失败提示', { delay: 20 })
    const activeAfterAlt = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
    expect(activeAfterAlt).toBe('img-alt-input')
    await expect(altInput).toHaveValue('自定义加载失败提示')
    await expect(brokenPara.locator('.md-img-error')).toContainText('自定义加载失败提示')
    await expect(mdInput).toHaveValue('![自定义加载失败提示](./nonexistent-photo.png)')

    // Toggle Right alignment in bottom GUI panel -> alignment updates AND top editable syntax bar auto-switches to HTML!
    await brokenPara.locator('[data-testid="img-align-right"]').click()
    await expect(brokenPara).toHaveAttribute('data-align', 'right')
    await expect(brokenPara.locator('[data-testid="img-syntax-toggle"]')).toHaveText('HTML')
    await expect(brokenPara.locator('[data-testid="img-md-badge"]')).toHaveText('HTML')
    await expect(mdInput).toHaveValue('<p align="right"><img src="./nonexistent-photo.png" alt="自定义加载失败提示" /></p>')

    // Clicking bottom HTML->MD button auto-switches top syntax bar cleanly back to Markdown ![alt](src)!
    await brokenPara.locator('[data-testid="img-syntax-toggle"]').click()
    await expect(brokenPara.locator('[data-testid="img-syntax-toggle"]')).toHaveText('MD')
    await expect(brokenPara.locator('[data-testid="img-md-badge"]')).toHaveText('Markdown')
    await expect(mdInput).toHaveValue('![自定义加载失败提示](./nonexistent-photo.png)')

    // Direct character-by-character editing inside top Markdown input syncs cleanly down to altInput, srcInput & fallback box!
    await mdInput.click()
    await page.keyboard.press('Control+a')
    await page.keyboard.type('![顶部源码修改](./edited-path.png)', { delay: 15 })
    const activeAfterMd = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
    expect(activeAfterMd).toBe('img-md-input')
    // Must NOT show blinking left-edge caret while actively editing the image's top source input!
    await expect(brokenPara.locator('.md-image.md-image-caret-show-before')).toHaveCount(0)
    const beforeDisplay = await brokenPara
      .locator('.md-image')
      .evaluate((el) => getComputedStyle(el, '::before').display)
    expect(beforeDisplay).toBe('none')
    await expect(altInput).toHaveValue('顶部源码修改')
    await expect(srcInput).toHaveValue('./edited-path.png')
    await expect(brokenPara.locator('.md-img-error')).toContainText('顶部源码修改')
    await expect(brokenPara.locator('.md-img-error')).toContainText('./edited-path.png')

    // Images MUST have draggable=false so mouse drag never accidentally duplicates them!
    const isImgDraggable = await page
      .locator('#write p.md-image-paragraph .md-image img')
      .nth(1)
      .evaluate((el) => (el as HTMLImageElement).draggable)
    expect(isImgDraggable).toBe(false)

    // Switch back to HTML mode and edit HTML directly inside top bar -> live syncs alt, src, zoom & alignment!
    await brokenPara.locator('[data-testid="img-syntax-toggle"]').click()
    await expect(brokenPara.locator('[data-testid="img-md-badge"]')).toHaveText('HTML')
    await mdInput.click()
    await page.keyboard.press('Control+a')
    await page.keyboard.type('<p align="center"><img src="./html-live.png" alt="HTML实时同步" style="zoom: 50%;" /></p>', { delay: 8 })
    await expect(altInput).toHaveValue('HTML实时同步')
    await expect(srcInput).toHaveValue('./html-live.png')
    await expect(brokenPara).toHaveAttribute('data-align', 'center')

    // 3b. Symmetric Left AND Right normal-height image carets (no stretched native caret, unobstructed on both edges!)
    const leftImgPara = page.locator('#write p.md-image-paragraph').nth(1)
    const leftParaBox = await leftImgPara.boundingBox()
    const leftImgBox = await leftImgPara.locator('.md-image img').boundingBox()
    expect(leftParaBox).not.toBeNull()
    expect(leftImgBox).not.toBeNull()
    // Click strictly to the LEFT of the centered image -> native giant caret hidden + normal-height ::before + 10px marginLeft
    await page.mouse.click(leftParaBox!.x + 12, leftImgBox!.y + leftImgBox!.height / 2)
    await page.waitForTimeout(150)
    await expect(leftImgPara).toHaveClass(/md-image-hide-native-caret/)
    const leftCaretColor = await leftImgPara.evaluate((el) => getComputedStyle(el).caretColor)
    expect(leftCaretColor).toBe('rgba(0, 0, 0, 0)')
    await expect(leftImgPara.locator('.md-image.md-image-caret-before.md-image-caret-show-before')).toHaveCount(1)
    const shiftedLeftMargin = await leftImgPara
      .locator('.md-image.md-image-caret-before')
      .evaluate((el) => getComputedStyle(el).marginLeft)
    expect(shiftedLeftMargin).toBe('10px')
    await page.keyboard.type('BeforeImg ')
    const textBeforeImg = await page.evaluate(() => {
      const p = Array.from(document.querySelectorAll('#write p')).find((el) =>
        (el.firstChild?.textContent || '').includes('BeforeImg')
      )
      if (!p) return ''
      const firstImg = p.querySelector('.md-image')
      let acc = ''
      for (const node of Array.from(p.childNodes)) {
        if (node === firstImg) break
        if (node.nodeType === Node.TEXT_NODE) acc += node.textContent || ''
      }
      return acc.replace(/\u00a0/g, ' ')
    })
    expect(textBeforeImg).toBe('BeforeImg ')

    // Click strictly to the RIGHT of the third (fresh, standalone centered) image -> native giant caret hidden + normal-height ::after + 10px marginRight!
    const rightImgPara = page.locator('#write p.md-image-paragraph').last()
    const rightParaBox = await rightImgPara.boundingBox()
    const rightImgBox = await rightImgPara.locator('.md-image img').boundingBox()
    expect(rightParaBox).not.toBeNull()
    expect(rightImgBox).not.toBeNull()
    await page.mouse.click(rightImgBox!.x + rightImgBox!.width - 4, rightImgBox!.y + rightImgBox!.height / 2)
    await page.waitForTimeout(150)
    await expect(rightImgPara).toHaveClass(/md-image-hide-native-caret/)
    const rightCaretColor = await rightImgPara.evaluate((el) => getComputedStyle(el).caretColor)
    expect(rightCaretColor).toBe('rgba(0, 0, 0, 0)')
    await expect(rightImgPara.locator('.md-image.md-image-caret-after.md-image-caret-show-after')).toHaveCount(1)
    const shiftedRightMargin = await rightImgPara
      .locator('.md-image.md-image-caret-after')
      .evaluate((el) => getComputedStyle(el).marginRight)
    expect(shiftedRightMargin).toBe('10px')
    await page.keyboard.type(' AfterImg')
    const textAfterImg = await page.evaluate(() => {
      const p = Array.from(document.querySelectorAll('#write p')).find((el) =>
        (el.textContent || '').includes('AfterImg')
      )
      if (!p) return ''
      const firstImg = p.querySelector('.md-image')
      let seenImg = false
      let acc = ''
      for (const node of Array.from(p.childNodes)) {
        if (node === firstImg) {
          seenImg = true
          continue
        }
        if (seenImg && node.nodeType === Node.TEXT_NODE) acc += node.textContent || ''
      }
      return acc.replace(/\u00a0/g, ' ')
    })
    expect(textAfterImg).toBe(' AfterImg')

    // 4. Typora .unholdable bottom click while focused in an OPEN image top source bar:
    // MUST collapse the ~160px image panel FIRST, create .unholdable right below "Final text line",
    // AND keep the custom blue caret aligned right at .unholdable's left edge (NOT floating 160px lower or centered)!
    await brokenPara.locator('.md-img-error').click()
    await brokenPara.locator('[data-testid="img-md-input"]').click()
    await page.waitForTimeout(120)
    await expect(brokenPara.locator('.md-image-gui-panel')).toBeVisible()

    const countBefore = await page.locator('#write .ProseMirror > p').count()
    const finalP = page.locator('#write p', { hasText: 'Final text line' })
    // Scroll to bottom of canvas so empty space below "Final text line" is strictly inside the <content> viewport
    await page.evaluate(() => {
      const c = document.querySelector('content')
      if (c) c.scrollTop = c.scrollHeight
    })
    await page.waitForTimeout(100)
    const finalBoxBefore = await finalP.boundingBox()
    const contentBox = await page.locator('content').boundingBox()
    expect(finalBoxBefore).not.toBeNull()
    expect(contentBox).not.toBeNull()
    const clickBelowY = Math.min(contentBox!.y + contentBox!.height - 14, finalBoxBefore!.y + finalBoxBefore!.height + 55)
    expect(clickBelowY).toBeGreaterThan(finalBoxBefore!.y + finalBoxBefore!.height + 5)
    await page.mouse.click(finalBoxBefore!.x + 30, clickBelowY)
    await page.waitForTimeout(200)
    await expect(brokenPara.locator('.md-image-gui-panel')).toBeHidden()
    await expect(page.locator('#write p.unholdable')).toHaveCount(1)
    expect(await page.locator('#write .ProseMirror > p').count()).toBe(countBefore + 1)

    // Verify custom blue caret is tightly aligned inside .unholdable's left edge (zero 160px float, zero center drift!)
    const caretCheck = await page.evaluate(() => {
      const p = document.querySelector('#write p.unholdable')
      const c = document.querySelector('[data-testid="wysiwyg-custom-caret"]')
      if (!p || !c) return null
      const pr = p.getBoundingClientRect()
      const cr = c.getBoundingClientRect()
      return {
        textAlign: getComputedStyle(p).textAlign,
        dx: Math.abs(cr.left - pr.left),
        dy: Math.abs(cr.top - pr.top)
      }
    })
    expect(caretCheck).not.toBeNull()
    expect(caretCheck!.textAlign).toBe('left')
    expect(caretCheck!.dx).toBeLessThan(12)
    expect(caretCheck!.dy).toBeLessThan(12)

    // Re-measure finalBox after panel collapse for subsequent checks
    const finalBox = await finalP.boundingBox()
    expect(finalBox).not.toBeNull()

    // Click back onto H1 without typing -> .unholdable MUST auto-recycle!
    await page.locator('#write h1').click()
    await page.waitForTimeout(150)
    await expect(page.locator('#write p.unholdable')).toHaveCount(0)
    expect(await page.locator('#write .ProseMirror > p').count()).toBe(countBefore)

    // Click below "Final text line" again and TYPE -> becomes permanent!
    await page.mouse.click(finalBox!.x + 30, finalBox!.y + finalBox!.height + 55)
    await page.waitForTimeout(150)
    await page.keyboard.type('Promoted bottom paragraph!')
    await page.locator('#write h1').click()
    await page.waitForTimeout(150)
    await expect(page.locator('#write p').last()).toHaveText('Promoted bottom paragraph!')

    expect(errors).toEqual([])
    await app.close()

    // 5. Verify Unsaved-Changes Close Confirmation intercepts closing when user chooses Cancel!
    const appCloseTest = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js')],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: path.join(tmpRoot, 'userdata-close'),
        MARKORA_TEST_CLOSE_PROMPT: '1',
        MARKORA_TEST_CLOSE_ACTION: 'cancel'
      }
    })
    const closePage = await appCloseTest.firstWindow()
    await closePage.waitForSelector('#write .ProseMirror', { timeout: 15000 })
    await closePage.locator('#write .ProseMirror').click()
    await closePage.keyboard.type('Unsaved important draft!')
    await closePage.waitForTimeout(150)
    await closePage.evaluate(() => window.markoraApi.window.close())
    await closePage.waitForTimeout(450)
    // Because close confirmation returned 'cancel', the window MUST remain alive and text intact!
    expect(closePage.isClosed()).toBe(false)
    await expect(closePage.locator('#write .ProseMirror')).toContainText('Unsaved important draft!')
    // Now force-close cleanly to finish the test (window closes immediately before invoke resolves)
    await closePage.evaluate(() => {
      void window.markoraApi.window.confirmCloseReady(true)
    }).catch(() => undefined)
    await appCloseTest.close().catch(() => undefined)
  })

  test('verifies Round 4: inter-line gap click keeps horizontal column, language-aware & default-# code comments, ==highlight==/<mark> + GitHub Alerts, and distinct WYSIWYG vs Source carets', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'markora-e2e-r4-'))
    const userDataDir = path.join(tmpRoot, 'userdata')
    const docPath = path.join(tmpRoot, 'round4.md')

    fs.writeFileSync(
      docPath,
      [
        '# Round 4 Verification',
        '',
        'Alpha line with plenty of horizontal text for gap click testing.',
        '',
        'Beta line with plenty of horizontal text for gap click testing.',
        '',
        '```javascript',
        'export function greet(name) {',
        '  const msg = "hello";',
        '  return msg + name;',
        '}',
        '```',
        '',
        '```',
        'plain code line without language',
        '```',
        '',
        'Paragraph with <mark>HTML标记高亮</mark> already parsed.'
      ].join('\n'),
      'utf8'
    )

    const app = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js'), docPath],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: userDataDir
      }
    })

    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (err) => errors.push(err.message))
    await page.waitForSelector('#write .ProseMirror', { timeout: 15000 })

    // 1. Inter-line vertical margin gap click + small 6px click jitter MUST NOT select the line or jump to col 0!
    const pAlpha = page.locator('#write p', { hasText: 'Alpha line with plenty' })
    const pBeta = page.locator('#write p', { hasText: 'Beta line with plenty' })
    const boxAlpha = await pAlpha.boundingBox()
    const boxBeta = await pBeta.boundingBox()
    expect(boxAlpha).not.toBeNull()
    expect(boxBeta).not.toBeNull()
    const gapY = boxBeta!.y - 3
    const midX = boxBeta!.x + 220
    // Simulate a normal click in the gap with a 6px hand tremor while mouse button is down -> selection MUST stay collapsed!
    await page.mouse.move(midX, gapY)
    await page.mouse.down()
    await page.mouse.move(midX - 6, gapY + 1)
    await page.mouse.up()
    await page.waitForTimeout(150)
    const selectedAfterJitter = await page.evaluate(() => window.getSelection()?.toString() || '')
    expect(selectedAfterJitter).toBe('')
    await page.keyboard.type('★')
    const betaAfterGapClick = await pBeta.innerText()
    expect(betaAfterGapClick).toContain('★')
    // Must land well past index 0 (never jumped to start of line!)
    expect(betaAfterGapClick.indexOf('★')).toBeGreaterThan(8)

    // 1b. Deliberate longer drag (65px) starting inside the gap selects only the dragged horizontal slice (NOT jumping to col 0!)
    await page.mouse.move(midX, gapY)
    await page.mouse.down()
    await page.mouse.move(midX + 65, gapY, { steps: 6 })
    await page.mouse.up()
    await page.waitForTimeout(120)
    const selectedAfterDrag = await page.evaluate(() => window.getSelection()?.toString() || '')
    expect(selectedAfterDrag.length).toBeGreaterThan(2)
    expect(selectedAfterDrag.length).toBeLessThan(20)
    expect(selectedAfterDrag.startsWith('Beta')).toBe(false)

    // 1c. Sidebar tab renamed to 工作区 (no overlap with top 文件 menu) + smooth animated File MegaMenu open/close!
    await expect(page.locator('[data-testid="sidebar-tab-files"]')).toHaveText('工作区')
    const fileBtn = page.locator('[data-testid="titlebar-file-btn"]')
    await expect(fileBtn).toHaveText('文件')
    await fileBtn.click()
    const overlay = page.locator('[data-testid="megamenu-overlay"]')
    await expect(overlay).toHaveClass(/is-open/)
    await expect(fileBtn).toHaveClass(/active/)
    const drawerTransition = await page.locator('#megamenu-menu-sidebar').evaluate((el) => getComputedStyle(el).transitionDuration)
    expect(drawerTransition).toContain('0.46s')
    const contentDelay = await page.locator('#megamenu-content').evaluate((el) => getComputedStyle(el).transitionDelay)
    expect(contentDelay).toContain('0.07s')
    await fileBtn.click()
    await expect(overlay).toBeHidden()
    // Re-focus paragraph for subsequent caret verification
    await pAlpha.click()
    await page.waitForTimeout(120)

    // 2. Distinct Custom Carets: WYSIWYG mode shows 2px rounded theme-blue caret; Source Mode shows 2.5px amber-orange caret!
    const wysiwygCaret = page.locator('[data-testid="wysiwyg-custom-caret"]')
    await expect(wysiwygCaret).toBeVisible()
    const wysiwygCaretStyle = await wysiwygCaret.evaluate((el) => {
      const cs = getComputedStyle(el)
      return { width: cs.width, bg: cs.backgroundColor }
    })
    expect(wysiwygCaretStyle.width).toBe('2px')
    expect(wysiwygCaretStyle.bg).toBe('rgb(65, 131, 196)')

    // Switch to Source Mode via Ctrl+/ -> verify distinct amber-orange 2.5px caret!
    await page.keyboard.press('Control+/')
    await expect(page.locator('#typora-source .cm-editor')).toBeVisible({ timeout: 10000 })
    await page.waitForTimeout(200)
    const sourceCaretStyle = await page.evaluate(() => {
      const cur = document.querySelector('#typora-source .cm-cursor')
      if (!cur) return null
      const cs = getComputedStyle(cur)
      return { borderLeftWidth: cs.borderLeftWidth, borderLeftColor: cs.borderLeftColor }
    })
    expect(sourceCaretStyle).not.toBeNull()
    expect(sourceCaretStyle!.borderLeftColor).toBe('rgb(230, 126, 34)')
    // Return to WYSIWYG via Ctrl+/
    await page.keyboard.press('Control+/')
    await expect(page.locator('#write .ProseMirror')).toBeVisible()
    await page.waitForTimeout(150)

    // 3. Code block syntax highlighting (vivid GitHub Light) + language-aware Ctrl+/ (`//` for JS, `#` fallback for no-lang!)
    const jsBlock = page.locator('#write .md-fences[data-lang="javascript"] .cm-content')
    await expect(jsBlock).toBeVisible({ timeout: 10000 })
    await page.waitForTimeout(250)
    // Verify vivid GitHub Light colors are applied (distinct crimson keyword + emerald string!)
    const jsColors = await jsBlock.evaluate((el) => {
      const spans = Array.from(el.querySelectorAll('span'))
      return Array.from(new Set(spans.map((s) => getComputedStyle(s).color)))
    })
    expect(jsColors).toContain('rgb(207, 34, 46)') // #cf222e vivid keyword red
    expect(jsColors).toContain('rgb(17, 99, 41)') // #116329 vivid emerald string

    // Ctrl+/ inside JS block -> `// `
    await jsBlock.locator('.cm-line', { hasText: 'const msg' }).click()
    await page.waitForTimeout(120)
    await page.keyboard.press('Control+/')
    await page.waitForTimeout(120)
    await expect(jsBlock).toContainText('// const msg = "hello";')

    // Ctrl+/ inside NO-LANGUAGE code block -> default `# ` fallback!
    const plainBlock = page.locator('#write .md-fences[data-lang=""] .cm-content')
    await plainBlock.click()
    await page.waitForTimeout(120)
    await page.keyboard.press('Control+/')
    await page.waitForTimeout(120)
    await expect(plainBlock).toContainText('# plain code line without language')
    // Toggle again uncomments cleanly
    await page.keyboard.press('Control+/')
    await page.waitForTimeout(120)
    expect((await plainBlock.innerText()).trim()).toBe('plain code line without language')

    // 4. Inline Highlight (<mark> parsed + live ==重点== with non-sticky cursor escape) + Live GitHub Alert `> [!TIP]` + Enter exit!
    await expect(page.locator('#write mark', { hasText: 'HTML标记高亮' })).toHaveCount(1)

    const lastPara = page.locator('#write p', { hasText: 'HTML标记高亮' })
    await lastPara.click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('前缀 ==实时高亮== 后面普通字')
    await expect(page.locator('#write mark', { hasText: '实时高亮' })).toHaveCount(1)
    // Ensure " 后面普通字" did NOT inherit highlight mark!
    const markTexts = await page.locator('#write mark').allInnerTexts()
    expect(markTexts).toContain('实时高亮')
    expect(markTexts.every((t) => !t.includes('后面普通字'))).toBe(true)

    // Live GitHub Alert: type `> [!TIP]` + Enter -> renders .md-alert-tip, type content, Enter twice -> exits cleanly to normal paragraph!
    await page.keyboard.press('Enter')
    await page.keyboard.type('> [!TIP]')
    await page.keyboard.press('Enter')
    await expect(page.locator('#write .md-alert.md-alert-tip')).toHaveCount(1)
    await page.keyboard.type('这是一个 GitHub 风格提示块')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('已顺利退出提示块')
    await expect(page.locator('#write .md-alert-tip')).toContainText('这是一个 GitHub 风格提示块')
    await expect(page.locator('#write .md-alert-tip')).not.toContainText('已顺利退出提示块')
    await expect(page.locator('#write .ProseMirror > p').last()).toHaveText('已顺利退出提示块')

    // 5. Long-document Source <-> WYSIWYG toggle preserves cursor's exact viewport vertical Y position!
    const longDocPath = path.join(tmpRoot, 'long-scroll-sync.md')
    const longLines = ['# Long Scroll Viewport Continuity', '']
    for (let i = 1; i <= 48; i++) {
      longLines.push(`Paragraph number ${i} with enough content to verify vertical viewport alignment across toggles.`)
      longLines.push('')
    }
    fs.writeFileSync(longDocPath, longLines.join('\n'), 'utf8')
    await page.evaluate((fp) => window.markoraApi.document.readFile(fp), longDocPath)
    // Open via drag-and-drop simulation / new Electron launch on long doc to verify clean viewport continuity
    await app.close()

    const longApp = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js'), longDocPath],
      env: { ...process.env, MARKORA_TEST_USER_DATA: path.join(tmpRoot, 'userdata-long') }
    })
    const longPage = await longApp.firstWindow()
    longPage.on('pageerror', (err) => errors.push(err.message))
    await longPage.waitForSelector('#write .ProseMirror', { timeout: 15000 })
    await longPage.waitForTimeout(200)

    // Scroll paragraph #30 to ~230px from top of <content> viewport and click it
    const targetP = longPage.locator('#write p', { hasText: 'Paragraph number 30 ' })
    await targetP.evaluate((el) => {
      const scroller = el.closest('content') as HTMLElement
      const sr = scroller.getBoundingClientRect()
      const er = el.getBoundingClientRect()
      scroller.scrollTop = Math.max(0, scroller.scrollTop + (er.top - sr.top) - 230)
    })
    await longPage.waitForTimeout(120)
    await targetP.click()
    await longPage.waitForTimeout(150)

    const wysiwygOffsetBefore = await targetP.evaluate((el) => {
      const scroller = el.closest('content') as HTMLElement
      return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    })
    expect(wysiwygOffsetBefore).toBeGreaterThan(160)
    expect(wysiwygOffsetBefore).toBeLessThan(320)

    // Toggle to Source Mode via Ctrl+/ -> active line MUST stay aligned near wysiwygOffsetBefore!
    await longPage.keyboard.press('Control+/')
    await expect(longPage.locator('#typora-source .cm-editor')).toBeVisible({ timeout: 10000 })
    await longPage.waitForTimeout(280)
    const sourceOffsetAfter = await longPage.evaluate(() => {
      const scroller = document.querySelector('#typora-source .cm-scroller')
      const active = document.querySelector('#typora-source .cm-activeLine')
      if (!scroller || !active) return null
      return {
        text: active.textContent || '',
        offsetY: active.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      }
    })
    expect(sourceOffsetAfter).not.toBeNull()
    expect(sourceOffsetAfter!.text).toContain('Paragraph number 30')
    expect(Math.abs(sourceOffsetAfter!.offsetY - wysiwygOffsetBefore)).toBeLessThan(65)

    // Toggle BACK to WYSIWYG via Ctrl+/ -> Paragraph 30 MUST stay aligned near sourceOffsetAfter.offsetY!
    await longPage.keyboard.press('Control+/')
    await expect(longPage.locator('#write .ProseMirror')).toBeVisible()
    await longPage.waitForTimeout(260)
    const wysiwygOffsetAfter = await targetP.evaluate((el) => {
      const scroller = el.closest('content') as HTMLElement
      return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    })
    expect(Math.abs(wysiwygOffsetAfter - sourceOffsetAfter!.offsetY)).toBeLessThan(65)

    expect(errors).toEqual([])
    await longApp.close()
  })

  test('verifies Round 7 & 8: legacy settings.json migration -> IDEA multi-tabs, lazy subfolder loading, Empty Document Screen, 2-step Drop + Workspace Expansion & real large repo zero-freeze', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'markora-e2e-r7-'))
    const userDataDir = path.join(tmpRoot, 'userdata')
    const folderA = path.join(tmpRoot, 'folderA')
    const folderB = path.join(tmpRoot, 'folderB')
    fs.mkdirSync(userDataDir, { recursive: true })
    fs.mkdirSync(folderA, { recursive: true })
    fs.mkdirSync(folderB, { recursive: true })

    // Simulate legacy Markora profile where enableTabs was persisted as false!
    fs.writeFileSync(
      path.join(userDataDir, 'settings.json'),
      JSON.stringify({ enableTabs: false, theme: 'github', locale: 'zh-CN' }, null, 2),
      'utf8'
    )

    const fileA1 = path.join(folderA, 'alpha.md')
    const fileA2 = path.join(folderA, 'alpha-two.md')
    const fileA3 = path.join(folderA, 'alpha-three.md')
    const fileB1 = path.join(folderB, 'beta.md')
    const imgA = path.join(folderA, 'cover.png')
    const codeA = path.join(folderA, 'helper.ts')
    const binA = path.join(folderA, 'archive.bin')
    const codeOnlyDir = path.join(folderA, 'codeOnly')
    fs.mkdirSync(codeOnlyDir, { recursive: true })
    fs.writeFileSync(fileA1, '# Alpha One\n\nContent inside folderA/alpha.md\n', 'utf8')
    fs.writeFileSync(fileA2, '# Alpha Two\n\nOpened in a new IDEA tab from Workspace!\n', 'utf8')
    fs.writeFileSync(fileA3, '# Alpha Three\n\nAlready inside expanded workspace!\n', 'utf8')
    fs.writeFileSync(fileB1, '# Beta Outside\n\nDropped from sibling folderB!\n', 'utf8')
    // Valid 1x1 PNG image + TS source + true binary file + code-only subfolder
    fs.writeFileSync(
      imgA,
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
    )
    fs.writeFileSync(codeA, 'export const version = "1.0.0";\n', 'utf8')
    fs.writeFileSync(binA, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02, 0x00]))
    fs.writeFileSync(path.join(codeOnlyDir, 'internal.ts'), 'export const hiddenInProjectView = true;\n', 'utf8')

    const app = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js'), fileA1],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: userDataDir
      }
    })

    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (err) => errors.push(err.message))
    await page.waitForSelector('#write .ProseMirror', { timeout: 15000 })

    // 1. Legacy profile with enableTabs: false MUST auto-migrate ONCE to IDEA-style Multi-Tabs ON and lineWiseCopyCut OFF!
    await expect(page.locator('[data-testid="markora-tabbar"]')).toBeVisible()
    const migratedDisk = JSON.parse(fs.readFileSync(path.join(userDataDir, 'settings.json'), 'utf8'))
    expect(migratedDisk.enableTabs).toBe(true)
    expect(migratedDisk.lineWiseCopyCut).toBe(false)
    expect(migratedDisk.settingsSchemaVersion).toBe(3)

    await expect(page.locator('.markora-tab')).toHaveCount(1)
    await expect(page.locator('#write h1')).toContainText('Alpha One')

    await page.locator('[data-testid="sidebar-tab-files"]').click()
    // 1b. Project View (default): shows readable docs + images ONLY; hides code files, binaries, and code-only folders!
    await expect(page.locator('[data-testid="workspace-mode-project"]')).toHaveClass(/active/)
    await expect(page.locator('#file-library-tree')).toContainText('alpha-two.md')
    await expect(page.locator('#file-library-tree')).toContainText('cover.png')
    await expect(page.locator('#file-library-tree')).not.toContainText('helper.ts')
    await expect(page.locator('#file-library-tree')).not.toContainText('archive.bin')
    await expect(page.locator('#file-library-tree')).not.toContainText('codeOnly')

    // Clicking an image in Project View opens an in-tab Image Preview!
    await page.locator('#file-library-tree .file-tree-node-row', { hasText: 'cover.png' }).click()
    await expect(page.locator('[data-testid="file-preview-image"]')).toBeVisible()
    await expect(page.locator('.markora-tab')).toHaveCount(2)

    // 1c. Directory View: shows Drive Root(s) (e.g. C:\) collapsed by default with distinct drive styling + All Drives toggle!
    await page.locator('[data-testid="workspace-mode-directory"]').click()
    await expect(page.locator('[data-testid="dir-drives-toolbar"]')).toBeVisible()
    const driveRootLoc = page.locator('[data-testid="dir-drive-root"]')
    await expect(driveRootLoc).toHaveCount(1)
    await expect(driveRootLoc.first()).not.toHaveClass(/is-expanded/)
    // Toggle "All Drives" lists all accessible drives on this machine non-blockingly, then toggle back
    await page.locator('[data-testid="toggle-all-drives-btn"]').click()
    await page.waitForTimeout(250)
    expect(await driveRootLoc.count()).toBeGreaterThanOrEqual(1)
    await page.locator('[data-testid="toggle-all-drives-btn"]').click()
    await expect(driveRootLoc).toHaveCount(1)

    // Switch back to Project View & close image preview tab cleanly
    await page.locator('[data-testid="workspace-mode-project"]').click()
    while ((await page.locator('.markora-tab').count()) > 1) {
      await page.locator('[data-testid="tab-close-btn"]').last().click()
      await page.waitForTimeout(60)
    }
    await expect(page.locator('#file-library-tree')).toContainText('alpha-two.md')
    await page.locator('#file-library-tree .file-tree-node-row', { hasText: 'alpha-two.md' }).click()
    await expect(page.locator('.markora-tab')).toHaveCount(2)
    await expect(page.locator('#write h1')).toContainText('Alpha Two')
    // Switch back to alpha.md tab -> preserves original document
    await page.locator('.markora-tab', { hasText: 'alpha.md' }).click()
    await expect(page.locator('#write h1')).toContainText('Alpha One')

    // 2. Smart 2-Step Drag-and-Drop onto non-blank window + Workspace Coverage Expansion
    await page.evaluate(() => {
      const inp = document.createElement('input')
      inp.type = 'file'
      inp.id = '__r7_drop_helper__'
      inp.style.display = 'none'
      document.body.appendChild(inp)
    })
    const dropFile = async (fp: string): Promise<void> => {
      await page.locator('#__r7_drop_helper__').setInputFiles(fp)
      await page.evaluate(() => {
        const inp = document.getElementById('__r7_drop_helper__') as HTMLInputElement
        const file = inp.files?.[0]
        if (!file) throw new Error('No OS-backed file attached')
        const dt = new DataTransfer()
        dt.items.add(file)
        window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
      })
    }

    // Drop folderB/beta.md (outside current workspace folderA) -> Step 1 asks Current Window vs New Window
    await dropFile(fileB1)
    const dialog = page.locator('[data-testid="drop-decision-dialog"]')
    await expect(dialog).toBeVisible({ timeout: 5000 })
    await expect(dialog).toHaveAttribute('data-step', 'open-target')

    // Choose "Open in New Tab Here" -> transitions smoothly into Step 2 Workspace Expansion prompt!
    await page.locator('[data-testid="drop-open-current-btn"]').click()
    await expect(dialog).toHaveAttribute('data-step', 'workspace-update')
    await expect(page.locator('[data-testid="drop-common-dir"]')).toContainText(path.basename(tmpRoot))

    // Confirm Workspace Expansion -> beta.md opens as 3rd tab in SAME window AND sidebar updates to tmpRoot showing BOTH folderA and folderB!
    await page.locator('[data-testid="drop-ws-update-btn"]').click()
    await expect(dialog).toBeHidden()
    expect(app.windows()).toHaveLength(1)
    await expect(page.locator('.markora-tab')).toHaveCount(3)
    await expect(page.locator('#write h1')).toContainText('Beta Outside')
    await expect(page.locator('#file-library-tree')).toContainText('folderA')
    await expect(page.locator('#file-library-tree')).toContainText('folderB')

    // Lazy 1-level expansion: clicking folderB loads beta.md on demand!
    await page.locator('#file-library-tree .file-tree-node-row', { hasText: 'folderB' }).click()
    await expect(page.locator('#file-library-tree')).toContainText('beta.md')

    // Now drop folderA/alpha-three.md (ALREADY inside updated workspace tmpRoot!) -> Step 1 -> Current Tab -> SKIPS Step 2!
    await dropFile(fileA3)
    await expect(dialog).toBeVisible({ timeout: 5000 })
    await expect(dialog).toHaveAttribute('data-step', 'open-target')
    await page.locator('[data-testid="drop-open-current-btn"]').click()
    await expect(dialog).toBeHidden()
    await expect(page.locator('.markora-tab')).toHaveCount(4)
    await expect(page.locator('#write h1')).toContainText('Alpha Three')

    // 3. Real large repo + Cross-drive/Drive-root Multi-Root Workspace (ZERO freeze!)
    // Drop a file inside the REAL Markora repository (D:\办公\软件研发\typora-clone) onto our C:\Users\...\Temp workspace:
    // Cross-drive or drive-root -> MUST propose Multi-Root Workspace (`data-strategy="multi-root"`) and load instantly without freezing!
    const realRepoDoc = path.resolve(process.cwd(), 'README.md')
    if (fs.existsSync(realRepoDoc)) {
      const tDrop = Date.now()
      await dropFile(realRepoDoc)
      await expect(dialog).toBeVisible({ timeout: 5000 })
      await page.locator('[data-testid="drop-open-current-btn"]').click()
      await expect(dialog).toHaveAttribute('data-step', 'workspace-update')
      await expect(dialog).toHaveAttribute('data-strategy', 'multi-root')
      await page.locator('[data-testid="drop-ws-add-root-btn"]').click()
      await expect(dialog).toBeHidden({ timeout: 5000 })
      // Sidebar renders BOTH roots side-by-side in BOTH Project View AND Directory View, AND tabs show IDEA `dir/file` prefixes!
      await expect(page.locator('[data-testid="workspace-root-section"]')).toHaveCount(2, { timeout: 5000 })
      expect(Date.now() - tDrop).toBeLessThan(6000)
      await expect(page.locator('#file-library-tree')).toContainText('typora-clone')
      // Verify IDEA `目录1/xx`, `目录2/yy` tab prefixes (clean, no colored dots!)
      await expect(page.locator('[data-testid="markora-tabbar"]')).toHaveAttribute('data-multi-workspace', 'true')
      await expect(page.locator('.markora-tab', { hasText: 'alpha.md' })).toHaveAttribute(
        'data-dir-prefix',
        `${path.basename(tmpRoot)}/`
      )
      await expect(page.locator('.markora-tab', { hasText: 'README.md' })).toHaveAttribute('data-dir-prefix', 'typora-clone/')
      await expect(page.locator('.markora-tab', { hasText: 'README.md' })).toContainText('typora-clone/README.md')

      // Round 12A: Project View active-project highlight syncs dynamically when switching tabs!
      const repoSection = page.locator('[data-testid="workspace-root-section"]', { hasText: 'typora-clone' })
      const tmpSection = page.locator('[data-testid="workspace-root-section"]', { hasText: path.basename(tmpRoot) })
      await expect(repoSection).toHaveAttribute('data-active-workspace', 'true')
      await expect(repoSection.locator('[data-testid="project-active-workspace-badge"]')).toBeVisible()
      await expect(tmpSection).toHaveAttribute('data-active-workspace', 'false')

      // Switch tab to alpha.md (in tmpRoot) -> active project immediately switches to tmpRoot!
      await page.locator('.markora-tab', { hasText: 'alpha.md' }).click()
      await expect(tmpSection).toHaveAttribute('data-active-workspace', 'true')
      await expect(tmpSection.locator('[data-testid="project-active-workspace-badge"]')).toBeVisible()
      await expect(repoSection).toHaveAttribute('data-active-workspace', 'false')

      // Switch back to README.md (in typora-clone) -> active project switches back to typora-clone!
      await page.locator('.markora-tab', { hasText: 'README.md' }).click()
      await expect(repoSection).toHaveAttribute('data-active-workspace', 'true')

      // Round 12B: IDEA Workspace Toolbar in Project View (Collapse All -> Locate Active -> Expand All)
      await expect(page.locator('[data-testid="workspace-actions-bar"]')).toBeVisible()
      await page.locator('[data-testid="ws-collapse-all-btn"]').click()
      await expect(repoSection.locator('.file-tree-node-row', { hasText: 'README.md' })).toHaveCount(0)
      await page.locator('[data-testid="ws-locate-active-btn"]').click()
      await expect(repoSection.locator('.file-tree-node-row', { hasText: 'README.md' })).toBeVisible({ timeout: 5000 })
      await page.locator('[data-testid="ws-expand-all-btn"]').click()
      await expect(tmpSection.locator('.file-tree-node-row', { hasText: 'alpha.md' })).toBeVisible({ timeout: 5000 })

      // Round 12C & 13: Switch to Directory View -> verify 3-tier drive states (Active Blue vs Project Green vs Plain Gray) + Collapse All -> Locate Active File
      await page.locator('[data-testid="workspace-mode-directory"]').click()
      await expect(page.locator('[data-testid="dir-drive-root"]')).toHaveCount(2, { timeout: 5000 })
      await page.locator('[data-testid="ws-collapse-all-btn"]').click()
      const cDrive = page.locator('[data-testid="dir-drive-root"]', { hasText: 'C:\\' })
      const dDrive = page.locator('[data-testid="dir-drive-root"]', { hasText: 'D:\\' })
      await expect(dDrive).not.toHaveClass(/is-expanded/)
      // Active doc is README.md on D:\ -> D:\ is vivid blue active drive, C:\ is emerald has-project drive!
      await expect(dDrive).toHaveAttribute('data-drive-state', 'active')
      await expect(cDrive).toHaveAttribute('data-drive-state', 'has-project')

      await page.locator('[data-testid="ws-locate-active-btn"]').click()
      const repoRow = page.locator('#file-library-tree .file-tree-node-row', { hasText: 'typora-clone' })
      await expect(repoRow).toBeVisible({ timeout: 5000 })
      await expect(repoRow).toHaveAttribute('data-active-workspace', 'true')
      await expect(repoRow.locator('[data-testid="dir-workspace-badge"]')).toBeVisible()
      await expect(repoRow.locator('[data-testid="dir-workspace-badge"]')).toHaveAttribute('data-active-workspace', 'true')
      await expect(page.locator('#file-library-tree .file-tree-node-row', { hasText: 'package.json' })).toBeVisible({ timeout: 5000 })

      // Switch tab to alpha.md (on C:\) -> drive highlight dynamically swaps (C:\ becomes active, D:\ becomes has-project) and typora-clone drops from "当前项目" to "项目"!
      await page.locator('.markora-tab', { hasText: 'alpha.md' }).click()
      await expect(cDrive).toHaveAttribute('data-drive-state', 'active')
      await expect(dDrive).toHaveAttribute('data-drive-state', 'has-project')
      await expect(repoRow.locator('[data-testid="dir-workspace-badge"]')).toHaveAttribute('data-active-workspace', 'false')
      await page.locator('[data-testid="ws-locate-active-btn"]').click()
      const tmpDirRow = page.locator('#file-library-tree .file-tree-node-row', { hasText: path.basename(tmpRoot) })
      await expect(tmpDirRow).toBeVisible({ timeout: 5000 })
      await expect(tmpDirRow).toHaveAttribute('data-active-workspace', 'true')

      // Clicking package.json in typora-clone still opens readonly text preview cleanly!
      await page.getByTitle(path.resolve(process.cwd(), 'package.json')).click()
      await expect(page.locator('[data-testid="file-preview-text"]')).toBeVisible({ timeout: 5000 })
      await expect(page.locator('[data-testid="file-preview-text"]')).toContainText('"name": "notelia"')

      // Round 12D: IDEA Global Search Modal (Ctrl+Shift+F & TitleBar button) searches BOTH filenames AND content across ALL projects!
      await page.keyboard.press('Control+Shift+F')
      const searchModal = page.locator('[data-testid="global-search-modal"]')
      await expect(searchModal).toBeVisible({ timeout: 5000 })
      const searchInput = searchModal.locator('[data-testid="global-search-input"]')
      await searchInput.fill('alpha-two')
      await expect(searchModal.locator('[data-testid="global-search-filename-item"]').first()).toContainText('alpha-two.md', {
        timeout: 5000
      })
      await expect(searchModal.locator('[data-testid="global-search-preview"]')).toContainText('Alpha Two', {
        timeout: 5000
      })

      // Search content keyword across projects -> verify content match + project badge + click jumps to document!
      await searchInput.fill('Beta Outside')
      const betaHit = searchModal.locator('[data-testid="global-search-content-item"]').first()
      await expect(betaHit).toBeVisible({ timeout: 5000 })
      await expect(betaHit).toContainText('Beta Outside')
      await betaHit.click()
      await expect(searchModal).toBeHidden()
      await expect(page.locator('#write h1')).toContainText('Beta Outside')

      // TitleBar global search button opens modal & Escape closes it cleanly
      await page.locator('[data-testid="titlebar-global-search-btn"]').click()
      await expect(searchModal).toBeVisible({ timeout: 5000 })
      await page.keyboard.press('Escape')
      await expect(searchModal).toBeHidden()

      await page.locator('[data-testid="workspace-mode-project"]').click()
    }

    // 4. Close ALL tabs using × -> displays IDEA-style Empty Document Welcome Screen!
    while ((await page.locator('.markora-tab').count()) > 0) {
      await page.locator('[data-testid="tab-close-btn"]').first().click()
      await page.waitForTimeout(80)
    }
    await expect(page.locator('.markora-tab')).toHaveCount(0)
    await expect(page.locator('[data-testid="empty-workspace-screen"]')).toBeVisible()
    await expect(page.locator('[data-testid="empty-new-doc-btn"]')).toBeVisible()
    await expect(page.locator('[data-testid="empty-open-file-btn"]')).toBeVisible()
    await expect(page.locator('[data-testid="empty-open-folder-btn"]')).toBeVisible()

    // Clicking "New Document" on Empty Screen opens a fresh editable document tab immediately
    await page.locator('[data-testid="empty-new-doc-btn"]').click()
    await expect(page.locator('[data-testid="empty-workspace-screen"]')).toBeHidden()
    await expect(page.locator('.markora-tab')).toHaveCount(1)
    await expect(page.locator('#write .ProseMirror')).toBeVisible()
    await page.locator('#write .ProseMirror').click()
    await page.keyboard.type('Fresh document from empty screen!')
    await expect(page.locator('#write .ProseMirror')).toContainText('Fresh document from empty screen!')

    expect(errors).toEqual([])
    await app.close()
  })

  test('verifies Round 14: list editing (no spurious list item on merge, Enter promote on empty prev item, 2-step indented Backspace) and Ctrl+A -> Ctrl+C copying full code block without line numbers', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notelia-e2e-r14-'))
    const userDataDir = path.join(tmpRoot, 'userdata')
    fs.mkdirSync(userDataDir, { recursive: true })

    // Enable line numbers inside fenced code blocks explicitly so we prove line numbers NEVER leak into Ctrl+A -> Ctrl+C!
    fs.writeFileSync(
      path.join(userDataDir, 'settings.json'),
      JSON.stringify(
        {
          theme: 'github',
          locale: 'zh-CN',
          showLineNumbersForFence: true,
          copyMarkdownByDefault: false
        },
        null,
        2
      ),
      'utf8'
    )

    const samplePath = path.join(tmpRoot, 'list-and-copy.md')
    fs.writeFileSync(
      samplePath,
      [
        '# 列表与代码复制测试',
        '',
        '- 第一项',
        '- 第二项',
        '',
        '普通段落',
        '',
        '```bash',
        'echo "hello notelia"',
        'echo "second code line"',
        '```'
      ].join('\n'),
      'utf8'
    )

    const app = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js'), samplePath],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: userDataDir
      }
    })

    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (err) => errors.push(err.message))
    await page.waitForSelector('#write .ProseMirror', { timeout: 15000 })
    await expect(page.locator('#write .md-fences[data-lang="bash"] .cm-gutters')).toBeVisible({ timeout: 10000 })

    // 1. Ctrl+A -> Ctrl+C across whole doc WITH line numbers enabled:
    //    Code block highlights visually (.md-block-selected), AND clipboard contains full code text with ZERO line numbers / Copy button!
    await page.locator('#write h1').click()
    await page.keyboard.press('Control+a')
    await expect(page.locator('#write .md-fences.md-block-selected')).toHaveCount(1)
    await page.keyboard.press('Control+c')
    await page.waitForTimeout(200)
    const copiedPlain = await page.evaluate(() => window.markoraApi.system.readClipboard())
    expect(copiedPlain.text).toContain('列表与代码复制测试')
    expect(copiedPlain.text).toContain('echo "hello notelia"')
    expect(copiedPlain.text).toContain('echo "second code line"')
    expect(copiedPlain.text).not.toMatch(/\b1\s*\n\s*2\b/)
    expect(copiedPlain.text).not.toContain('Copy')

    // Also test copyMarkdownByDefault: true -> Ctrl+A -> Ctrl+C outputs clean Markdown including ```bash fence!
    await page.evaluate(() => window.markoraApi.settings.update({ copyMarkdownByDefault: true }))
    await page.waitForTimeout(150)
    await page.keyboard.press('Control+c')
    await page.waitForTimeout(200)
    const copiedMd = await page.evaluate(() => window.markoraApi.system.readClipboard())
    expect(copiedMd.text).toContain('# 列表与代码复制测试')
    expect(copiedMd.text).toContain('```bash\necho "hello notelia"\necho "second code line"\n```')

    // Also test 2-stage Ctrl+A starting INSIDE the focused CodeMirror code block!
    await page.evaluate(() => window.markoraApi.settings.update({ copyMarkdownByDefault: false }))
    await page.locator('#write .md-fences .cm-content').click()
    await page.waitForTimeout(150)
    await page.keyboard.press('Control+a') // 1st Ctrl+A -> selects code block only
    await page.keyboard.press('Control+c')
    await page.waitForTimeout(150)
    const codeOnly = await page.evaluate(() => window.markoraApi.system.readClipboard())
    expect(codeOnly.text.trim()).toBe('echo "hello notelia"\necho "second code line"')

    await page.keyboard.press('Control+a') // 2nd Ctrl+A -> escalates to entire document!
    await expect(page.locator('#write .md-fences.md-block-selected')).toHaveCount(1)
    await page.keyboard.press('Control+c')
    await page.waitForTimeout(150)
    const fullAfterEscalate = await page.evaluate(() => window.markoraApi.system.readClipboard())
    expect(fullAfterEscalate.text).toContain('列表与代码复制测试')
    expect(fullAfterEscalate.text).toContain('echo "second code line"')

    // 2. List Fix 1A: Backspace at start of `普通段落` merges directly onto end of `第二项` (still 2 list items!)
    const plainPara = page.locator('#write .ProseMirror > p', { hasText: '普通段落' })
    await plainPara.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Backspace')
    await expect(page.locator('#write ul > li')).toHaveCount(2)
    await expect(page.locator('#write ul > li').nth(1)).toHaveText('第二项普通段落')

    // 3. List Fix 1C: 2-step Backspace at start of 2nd list item (`第二项普通段落`)
    //    Backspace #1 -> indented continuation paragraph inside 1st <li> (no bullet)
    //    Backspace #2 -> normal flush-left paragraph <p> outside <ul>!
    await page.keyboard.press('Home')
    await page.keyboard.press('Backspace')
    await expect(page.locator('#write ul > li')).toHaveCount(1)
    await expect(page.locator('#write ul > li > p')).toHaveCount(2)
    await expect(page.locator('#write ul > li > p').nth(1)).toHaveText('第二项普通段落')

    await page.keyboard.press('Backspace')
    await expect(page.locator('#write ul > li > p')).toHaveCount(1)
    await expect(page.locator('#write .ProseMirror > p', { hasText: '第二项普通段落' })).toBeVisible()

    // 4. List Fix 1B: Enter at offset 0 of non-empty list item:
    //    1st Enter creates 1 empty item above; 2nd Enter keeps empty item above & lifts current item out to normal paragraph!
    await page.locator('#write ul > li > p').first().click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('末尾列表项')
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter') // 1st Enter -> empty <li> above
    await expect(page.locator('#write ul > li')).toHaveCount(3)
    await page.keyboard.press('Enter') // 2nd Enter -> lifts `末尾列表项` to normal <p>, keeps empty <li> above!
    await expect(page.locator('#write ul > li')).toHaveCount(2)
    await expect(page.locator('#write .ProseMirror > p', { hasText: '末尾列表项' })).toBeVisible()

    expect(errors).toEqual([])
    await app.close()
  })

  test('verifies Round 15 writing habits (H1 heading Backspace, H2 Markdown paste, H3 1st-item Tab no-op, H4 configurable lineWiseCopyCut default No-op, H5 auto-pair brackets/Markdown, H6 task Backspace -> bullet)', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notelia-e2e-r15-'))
    const userDataDir = path.join(tmpRoot, 'userdata')
    fs.mkdirSync(userDataDir, { recursive: true })

    const samplePath = path.join(tmpRoot, 'habits.md')
    fs.writeFileSync(
      samplePath,
      [
        '# 一级标题',
        '',
        '## 二级标题',
        '',
        '- 列表第一项',
        '- 列表第二项',
        '',
        '普通分隔段',
        '',
        '- [ ] 待办任务一',
        '- [x] 待办任务二',
        '',
        '整行复制测试段落'
      ].join('\n'),
      'utf8'
    )

    const app = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js'), samplePath],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: userDataDir
      }
    })

    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (err) => errors.push(err.message))
    await page.waitForSelector('#write .ProseMirror', { timeout: 15000 })

    // H1: Backspace at start of `## 二级标题` downgrades to <p>二级标题</p> instead of merging into H1
    await page.locator('#write h2').click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Backspace')
    await expect(page.locator('#write h2')).toHaveCount(0)
    await expect(page.locator('#write h1')).toHaveText('一级标题')
    await expect(page.locator('#write .ProseMirror > p', { hasText: '二级标题' })).toBeVisible()

    // H3: Tab at offset 0 of 1st bullet item inserts NO spaces (clean no-op); Tab on 2nd item still indents
    const firstBullet = page.locator('#write ul:not(.task-list) > li > p').first()
    await firstBullet.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Tab')
    await expect(firstBullet).toHaveText('列表第一项')
    const secondBullet = page.locator('#write ul:not(.task-list) > li > p').nth(1)
    await secondBullet.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Tab')
    await expect(page.locator('#write ul:not(.task-list) ul > li')).toHaveCount(1)

    // H6: Backspace at start of `- [ ] 待办任务一` first removes checkbox -> plain bullet <li>, 2nd Backspace -> plain <p>
    const firstTaskP = page.locator('#write ul.task-list > li p').first()
    await firstTaskP.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Backspace')
    await expect(page.locator('#write ul.task-list > li')).toHaveCount(1)
    await expect(page.locator('#write ul:not(.task-list) > li', { hasText: '待办任务一' })).toHaveCount(1)
    await page.keyboard.press('Backspace')
    await expect(page.locator('#write .ProseMirror > p', { hasText: '待办任务一' })).toBeVisible()

    // H4: Default lineWiseCopyCut is FALSE (strict No-op on empty selection for BOTH Ctrl+C and Ctrl+X!)
    const copyPara = page.locator('#write .ProseMirror > p', { hasText: '整行复制测试段落' })
    await page.evaluate(() => window.markoraApi.system.copyToClipboard({ text: 'SENTINEL_KEEP' }))
    await copyPara.click()
    await page.keyboard.press('End')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+x')
    await page.waitForTimeout(150)
    const afterNoopCopy = await page.evaluate(() => window.markoraApi.system.readClipboard())
    expect(afterNoopCopy.text).toBe('SENTINEL_KEEP')
    await expect(copyPara).toHaveText('整行复制测试段落')

    // Enable lineWiseCopyCut in Preferences -> empty-selection Ctrl+C now copies the whole paragraph!
    await page.evaluate(() => window.markoraApi.settings.update({ lineWiseCopyCut: true }))
    await page.waitForTimeout(150)
    await page.keyboard.press('End')
    await page.keyboard.press('Control+c')
    await page.waitForTimeout(150)
    const afterLineCopy = await page.evaluate(() => window.markoraApi.system.readClipboard())
    expect(afterLineCopy.text).toBe('整行复制测试段落')
    await page.evaluate(() => window.markoraApi.settings.update({ lineWiseCopyCut: false }))

    // H2: Ctrl+V plain-text Markdown parses into rich WYSIWYG nodes (h3 + ul), while Ctrl+Shift+V pastes raw plain text
    await copyPara.click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.evaluate(() =>
      window.markoraApi.system.copyToClipboard({ text: '### 粘贴生成的标题\n\n- 粘贴条目A\n- 粘贴条目B' })
    )
    await page.keyboard.press('Control+v')
    await expect(page.locator('#write h3', { hasText: '粘贴生成的标题' })).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#write li', { hasText: '粘贴条目A' })).toBeVisible()

    // Ctrl+Shift+V pastes raw Markdown literally without rendering as <h3>
    await page.locator('#write li', { hasText: '粘贴条目B' }).click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.evaluate(() => window.markoraApi.system.copyToClipboard({ text: '### 保持纯文本' }))
    await page.keyboard.press('Control+Shift+V')
    await expect(page.locator('#write .ProseMirror > p', { hasText: '### 保持纯文本' })).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#write h3', { hasText: '保持纯文本' })).toHaveCount(0)

    // H5: Auto-pair brackets/quotes, pair-Backspace, skip closing, and [link](url) conversion
    await page.keyboard.press('Enter')
    await page.keyboard.type('(auto)')
    await page.keyboard.type(' (')
    await page.keyboard.press('Backspace') // deletes both `(` and `)`!
    await page.keyboard.type("don't [Notelia](https://example.com) done")
    const lastP = page.locator('#write .ProseMirror > p').last()
    await expect(lastP).toContainText("(auto) don't Notelia done")
    await expect(lastP.locator('a[href="https://example.com"]')).toHaveText('Notelia')

    expect(errors).toEqual([])
    await app.close()
  })

  test('verifies Round 16: list Tab continuation indent, Ctrl+/ no-codeIndented round-trip, visual list plain-text copy, and Typora proximity-reveal editable inline delimiters', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notelia-e2e-r16-'))
    const userDataDir = path.join(tmpRoot, 'userdata')
    fs.mkdirSync(userDataDir, { recursive: true })

    const samplePath = path.join(tmpRoot, 'round16.md')
    fs.writeFileSync(
      samplePath,
      [
        '- 长亭主动威胁欺骗防御',
        '',
        '青藤万相主机安全',
        '',
        '- 奇安信终端安全管理系统',
        '',
        '## 独立段落区',
        '',
        '        独立缩进段落',
        '',
        '测试 **xyz** 和 `code` 以及 ==重点== 文本'
      ].join('\n'),
      'utf8'
    )

    const app = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js'), samplePath],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: userDataDir
      }
    })

    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (err) => errors.push(err.message))
    await page.waitForSelector('#write .ProseMirror', { timeout: 15000 })

    // 1. Standalone 8-space paragraph NEVER turns into a code block!
    await expect(page.locator('#write .md-fences')).toHaveCount(0)
    await expect(page.locator('#write .ProseMirror > p', { hasText: '独立缩进段落' })).toBeVisible()

    // 2. Tab on `青藤万相主机安全` between two bullet lists -> aligns as continuation paragraph inside 1st <li> & merges lists!
    const midPara = page.locator('#write .ProseMirror > p', { hasText: '青藤万相主机安全' })
    await midPara.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Tab')
    await expect(page.locator('#write ul')).toHaveCount(1)
    await expect(page.locator('#write ul > li')).toHaveCount(2)
    await expect(page.locator('#write ul > li').first().locator('p')).toHaveCount(2)
    await expect(page.locator('#write ul > li').first().locator('p').nth(1)).toHaveText('青藤万相主机安全')

    // 3. Ctrl+/ Source Mode round-trip -> ZERO code blocks created, continuation alignment & standalone indent preserved!
    await page.keyboard.press('Control+/')
    await expect(page.locator('#typora-source .cm-editor')).toBeVisible({ timeout: 5000 })
    const sourceText = await page.locator('#typora-source .cm-content').textContent()
    expect(sourceText).toContain('青藤万相主机安全')
    await page.keyboard.press('Control+/')
    await expect(page.locator('#write .ProseMirror')).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#write .md-fences')).toHaveCount(0)
    await expect(page.locator('#write ul > li').first().locator('p').nth(1)).toHaveText('青藤万相主机安全')

    // 4. Plain-text copy (Ctrl+A -> Ctrl+C) preserves rendered list bullets (`• `) & continuation alignment!
    await page.locator('#write ul > li').first().locator('p').first().click()
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Control+c')
    await page.waitForTimeout(150)
    const copiedPlain = await page.evaluate(() => window.markoraApi.system.readClipboard())
    expect(copiedPlain.text).toContain('• 长亭主动威胁欺骗防御\n\n  青藤万相主机安全\n\n• 奇安信终端安全管理系统')

    // 5. Proximity reveal + `**xyz**|` + Backspace deletes `*` -> `**xyz*|` + typing `*` restores bold!
    const fmtPara = page.locator('#write .ProseMirror > p', { hasText: '测试' })
    await fmtPara.click()
    await page.keyboard.press('Home')
    // Move right 3 chars (`测`, `试`, ` `) -> immediately touches left edge `|**xyz**` and reveals `.md-meta`!
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('#write .md-meta')).toHaveCount(2)
    // Walk character-by-character across `**` (2 steps), `xyz` (3 steps), `**` (2 steps) -> lands at `**xyz**|`!
    for (let i = 0; i < 7; i++) {
      await page.keyboard.press('ArrowRight')
    }
    await expect(page.locator('#write .md-meta')).toHaveCount(2)
    // Backspace at `**xyz**|` deletes the closing `*` and unwraps bold into raw editable `**xyz*`!
    await page.keyboard.press('Backspace')
    await expect(page.locator('#write strong')).toHaveCount(0)
    await expect(fmtPara).toContainText('**xyz*')
    // Re-typing `*` immediately converts `**xyz**` back into bold!
    await page.keyboard.type('*')
    await expect(page.locator('#write strong')).toHaveText('xyz')
    await expect(page.locator('#write .md-meta')).toHaveCount(2)

    expect(errors).toEqual([])
    await app.close()
  })

  test('verifies Round 17 Typora ergonomics (T1-T16), Excel Alt+Enter in tables, code lang autocomplete, and live custom shortcut rebinding', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notelia-e2e-round17-'))
    const userDataDir = path.join(tmpRoot, 'userdata')
    const screenshotsDir = path.resolve(
      process.env.MARKORA_SCREENSHOT_DIR || path.join(tmpRoot, 'screenshots')
    )
    fs.mkdirSync(userDataDir, { recursive: true })
    fs.mkdirSync(screenshotsDir, { recursive: true })
    const samplePath = path.join(tmpRoot, 'round17.md')
    fs.writeFileSync(
      samplePath,
      [
        '> FirstQuote',
        '',
        'Alpha',
        '',
        'Beta',
        '',
        'hello world',
        '',
        '**xyz**',
        '',
        'a $x^2$ b',
        '',
        '| H1 | H2 |',
        '| --- | --- |',
        '| R1C1 | R1C2 |',
        ''
      ].join('\n'),
      'utf8'
    )

    const app = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js'), samplePath],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: userDataDir
      }
    })

    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (err) => errors.push(err.message))
    await page.waitForSelector('#write .ProseMirror', { timeout: 15000 })

    // T11: Backspace at offset 0 of doc-start blockquote unwraps to plain paragraph!
    await expect(page.locator('#write blockquote')).toHaveCount(1)
    await page.locator('#write blockquote p').click({ position: { x: 2, y: 8 } })
    await page.keyboard.press('Home')
    await page.keyboard.press('Backspace')
    await expect(page.locator('#write blockquote')).toHaveCount(0)
    await expect(page.locator('#write .ProseMirror > p').first()).toHaveText('FirstQuote')

    // T12: Alt+ArrowUp moves `Beta` above `Alpha`!
    await page.locator('#write .ProseMirror > p', { hasText: 'Beta' }).click()
    await page.keyboard.press('Alt+ArrowUp')
    const pTexts = await page
      .locator('#write .ProseMirror > p')
      .evaluateAll((els) => els.slice(0, 3).map((e) => e.textContent?.trim()))
    expect(pTexts).toEqual(['FirstQuote', 'Beta', 'Alpha'])

    // T1 + T2: Empty-caret Ctrl+B inside `hello` bolds whole word; Ctrl+\ clears all marks across block!
    const helloPara = page.locator('#write .ProseMirror > p', { hasText: 'world' })
    await helloPara.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Control+b')
    await expect(helloPara.locator('strong')).toHaveText('hello')
    await page.keyboard.press('Control+\\')
    await expect(helloPara.locator('strong')).toHaveCount(0)

    // T3: `**xyz**` -> delete right `*` -> `**xyz*` -> delete left `*` -> auto-reparses into `<em>xyz</em>`!
    const xyzPara = page.locator('#write .ProseMirror > p', { hasText: 'xyz' })
    await xyzPara.click()
    await page.keyboard.press('End')
    await page.keyboard.press('Backspace')
    await expect(xyzPara.locator('strong')).toHaveCount(0)
    await expect(xyzPara.locator('em')).toHaveCount(0)
    await expect(xyzPara).toContainText('**xyz*')
    await page.keyboard.press('Home')
    await page.keyboard.press('Delete')
    await expect(xyzPara.locator('em')).toHaveText('xyz')

    // T5: ArrowRight onto `$x^2$` enters inline TeX editing, Escape exits cleanly!
    const mathPara = page.locator('#write .ProseMirror > p', { hasText: 'a' }).filter({ has: page.locator('.md-inline-math') })
    await mathPara.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    const mathInput = mathPara.locator('.md-inline-math-edit-box input')
    await expect(mathInput).toBeVisible({ timeout: 3000 })
    await expect(mathInput).toBeFocused({ timeout: 2000 })
    await page.keyboard.press('Escape')
    await expect(mathInput).toBeHidden()

    // T7 + T8: Table Enter jumps below, Excel Alt+Enter inserts <br>, last-cell Tab adds new row!
    const table = page.locator('#write table')
    await expect(table.locator('tr')).toHaveCount(2)
    await table.locator('tr').nth(0).locator('th').nth(0).click()
    await page.keyboard.press('Enter') // jumps straight to R1C1!
    await page.keyboard.press('Alt+Enter') // Excel in-cell line break!
    await page.keyboard.type('L2')
    await expect(table.locator('tr').nth(1).locator('td').nth(0).locator('br')).toHaveCount(1)
    await page.keyboard.press('Tab') // moves to R1C2 (last cell)
    await page.keyboard.press('Tab') // auto-adds row 3!
    await expect(table.locator('tr')).toHaveCount(3)

    // T9: Heading toggle (Ctrl+2 twice) & list in-place conversion (Ctrl+Shift+] -> [ -> X)
    const alphaPara = page.locator('#write .ProseMirror > p', { hasText: 'Alpha' })
    await alphaPara.click()
    await page.keyboard.press('Control+2')
    await expect(page.locator('#write h2', { hasText: 'Alpha' })).toHaveCount(1)
    await page.keyboard.press('Control+2')
    await expect(page.locator('#write h2', { hasText: 'Alpha' })).toHaveCount(0)
    await page.keyboard.press('Control+Shift+]')
    await expect(page.locator('#write ul li', { hasText: 'Alpha' })).toHaveCount(1)
    await page.keyboard.press('Control+Shift+[')
    await expect(page.locator('#write ol li', { hasText: 'Alpha' })).toHaveCount(1)
    await page.keyboard.press('Control+Shift+X')
    await expect(page.locator('#write .md-task-list-item', { hasText: 'Alpha' })).toHaveCount(1)
    await page.keyboard.press('Control+Shift+X')
    await expect(page.locator('#write .md-task-list-item')).toHaveCount(0)

    // T4 (Pure Typora Ctrl+K with URL clipboard) + T6 (AutoLink + `》 `)
    await page.evaluate(() => window.markoraApi.system.copyToClipboard({ text: 'https://notelia.app' }))
    await page.locator('#write .ProseMirror > p', { hasText: 'Beta' }).click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Control+k')
    await page.keyboard.type('NoteliaSite')
    await page.keyboard.press('Enter')
    await expect(page.locator('#write a[href="https://notelia.app"]')).toHaveText('NoteliaSite')

    await page.keyboard.press('Enter')
    await page.keyboard.type('https://example.org ')
    await expect(page.locator('#write a[href="https://example.org"]')).toHaveCount(1)

    // T13 + T14 + T15: Code block auto-close brackets, language autocomplete dropdown, and 1-line col-0 Backspace unwrap!
    await page.keyboard.press('Enter')
    await page.keyboard.type('```')
    await page.keyboard.press('Enter')
    await expect(page.locator('#write .md-fences')).toHaveCount(1)
    const langInput = page.locator('#write .md-fences-lang-input')
    await langInput.click()
    await langInput.fill('py')
    const suggest = page.locator('[data-testid="code-lang-suggest"]')
    await expect(suggest).toBeVisible({ timeout: 3000 })
    await expect(suggest).toContainText('python')
    await page.screenshot({ path: path.join(screenshotsDir, '42-round17-code-lang-suggest.png') })
    await page.keyboard.press('Enter')
    await expect(langInput).toHaveValue('python')
    // T13: typing `(` auto-closes `()` inside CodeMirror!
    await page.keyboard.type('foo(')
    await expect(page.locator('#write .md-fences .cm-content')).toContainText('foo()')
    // T14: Backspace at col 0 of a 1-line non-empty code block unwraps into normal paragraph preserving `foo()`!
    await page.keyboard.press('Home')
    await page.keyboard.press('Backspace')
    await expect(page.locator('#write .md-fences')).toHaveCount(0)
    await expect(page.locator('#write .ProseMirror > p', { hasText: 'foo()' })).toHaveCount(1)

    // T16: Ctrl+Shift+Backspace deletes current block!
    await page.keyboard.press('Control+Shift+Backspace')
    await expect(page.locator('#write .ProseMirror > p', { hasText: 'foo()' })).toHaveCount(0)

    // Editable Shortcuts Preferences UI + live custom rebind (`Strong` -> `Ctrl+Shift+B`)!
    await page.locator('[data-testid="titlebar-file-btn"]').click()
    await page.locator('[data-testid="megamenu-nav-preferences"]').click()
    await page.locator('[data-testid="pref-nav-shortcuts"]').click()
    await expect(page.locator('[data-testid="shortcuts-search-input"]')).toBeVisible()
    await expect(page.locator('[data-testid="shortcut-record-Table Line Break"]')).toContainText('Alt+Enter')
    await page.screenshot({ path: path.join(screenshotsDir, '43-round17-shortcuts-preferences.png') })

    // Rebind Strong from Ctrl+B -> Ctrl+Shift+B live!
    const strongBtn = page.locator('[data-testid="shortcut-record-Strong"]')
    await strongBtn.click()
    await page.keyboard.press('Control+Shift+B')
    await expect(strongBtn).toContainText('Ctrl+Shift+B')
    await page.locator('[data-testid="megamenu-back-btn"]').click()
    await expect(page.locator('[data-testid="megamenu-overlay"]')).toBeHidden()

    // Old Ctrl+B no longer bolds; new Ctrl+Shift+B immediately bolds `Beta`!
    const betaPara = page.locator('#write .ProseMirror > p', { hasText: 'Beta' })
    await betaPara.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Control+b')
    await expect(betaPara.locator('strong')).toHaveCount(0)
    await page.keyboard.press('Control+Shift+B')
    await expect(betaPara.locator('strong')).toHaveText('Beta')

    expect(errors).toEqual([])
    await app.close()
  })

  test('verifies Round 18: Typora single-line pipe table auto-complete, real-time table-anchored & viewport-clamped toolbar, grid resize popover, and row/col drag reorder', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notelia-e2e-round18-'))
    const userDataDir = path.join(tmpRoot, 'userdata')
    const screenshotsDir = path.resolve(
      process.env.MARKORA_SCREENSHOT_DIR || path.join(tmpRoot, 'screenshots')
    )
    fs.mkdirSync(userDataDir, { recursive: true })
    fs.mkdirSync(screenshotsDir, { recursive: true })

    const spacerParas = Array.from({ length: 40 }, (_, i) => `填充段落 ${i + 1}：用于验证长文档滚动后表格工具栏仍紧贴当前表格。`).join('\n\n')
    const tallRows = Array.from({ length: 24 }, (_, i) => `| Row ${i + 1} | Val ${i + 1} |`).join('\n')
    const samplePath = path.join(tmpRoot, 'round18.md')
    fs.writeFileSync(
      samplePath,
      [
        '# 表格交互测试',
        '',
        '测试开头',
        '',
        spacerParas,
        '',
        '| 项目 | 状态 | 备注 |',
        '| --- | --- | --- |',
        '| 苹果 | 完成 | 底部表格第一行 |',
        '| 香蕉 | 进行中 | 底部表格第二行 |',
        '',
        '## 超高长表',
        '',
        '| 行号 | 数值 |',
        '| --- | --- |',
        tallRows,
        ''
      ].join('\n'),
      'utf8'
    )

    const app = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js'), samplePath],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: userDataDir
      }
    })

    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (err) => errors.push(err.message))
    await page.waitForSelector('#write .ProseMirror', { timeout: 15000 })

    // 1. Live typing single-line Typora pipe table `| 名称 | 状态 | 备注 |` + Enter creates 2x3 table immediately!
    const topPara = page.locator('#write .ProseMirror > p', { hasText: '测试开头' })
    await topPara.click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('| 名称 | 状态 | 备注 |')
    await page.keyboard.press('Enter')
    const createdTable = page.locator('#write table').first()
    await expect(createdTable.locator('tr')).toHaveCount(2)
    await expect(createdTable.locator('tr').first().locator('th')).toHaveCount(3)
    // Typing immediately enters Row 1 Col 0 (`名称` body cell)!
    await page.keyboard.type('Notelia')
    await expect(createdTable.locator('tr').nth(1).locator('td').first()).toHaveText('Notelia')

    // Plain `foo | bar` + Enter does NOT create a table!
    await page.keyboard.press('Enter') // jumps below last row of 2-row table
    await page.keyboard.type('foo | bar')
    await page.keyboard.press('Enter')
    await expect(page.locator('#write table')).toHaveCount(3) // 1 created + 2 from file
    await expect(page.locator('#write .ProseMirror > p', { hasText: 'foo | bar' })).toHaveCount(1)

    // 2. Scroll to bottom table (after 40 spacer paragraphs), click a cell -> toolbar appears RIGHT ABOVE that table in viewport!
    const bottomTable = page.locator('#write table').nth(1)
    await bottomTable.scrollIntoViewIfNeeded()
    await bottomTable.locator('tr').nth(1).locator('td').first().click()
    const toolbar = page.locator('[data-testid="table-floating-toolbar"]')
    await expect(toolbar).toBeVisible({ timeout: 3000 })
    const tbRect = await toolbar.boundingBox()
    const btRect = await bottomTable.boundingBox()
    expect(tbRect).not.toBeNull()
    expect(btRect).not.toBeNull()
    expect(tbRect!.y).toBeGreaterThanOrEqual(0)
    expect(tbRect!.y).toBeLessThan(btRect!.y + 2)
    expect(Math.abs(btRect!.y - (tbRect!.y + tbRect!.height))).toBeLessThanOrEqual(24)
    await page.screenshot({ path: path.join(screenshotsDir, '44-round18-table-toolbar-bottom.png') })

    // 3. Resize popover opens cleanly inside viewport, grid click resizes 3x3 -> 4x4!
    await page.locator('[data-testid="table-resize-btn"]').click()
    const popover = page.locator('[data-testid="table-resize-popover"]')
    await expect(popover).toBeVisible()
    await page.locator('[data-grid-row="4"][data-grid-col="4"]').hover()
    await page.screenshot({ path: path.join(screenshotsDir, '45-round18-table-resize-popover.png') })
    await page.locator('[data-grid-row="4"][data-grid-col="4"]').click()
    await expect(bottomTable.locator('tr')).toHaveCount(4)
    await expect(bottomTable.locator('tr').first().locator('th')).toHaveCount(4)

    // 4. Alignment toggle highlights active button + quick +行/+列/-行/-列 buttons
    const alignCenterBtn = page.locator('[data-testid="table-align-center"]')
    await alignCenterBtn.click()
    await expect(alignCenterBtn).toHaveClass(/active/)
    await alignCenterBtn.click()
    await expect(alignCenterBtn).not.toHaveClass(/active/)
    await page.locator('[data-testid="table-add-row-btn"]').click()
    await expect(bottomTable.locator('tr')).toHaveCount(5)
    // Click the newly added empty row (row 2) before deleting it so `苹果` and `香蕉` stay intact
    await bottomTable.locator('tr').nth(2).locator('td').first().click()
    await page.locator('[data-testid="table-del-row-btn"]').click()
    await expect(bottomTable.locator('tr')).toHaveCount(4)

    // 5. Hover row 2 cell -> row/col drag handles appear; drag Row 2 above Row 1 to reorder!
    const row1Cell = bottomTable.locator('tr').nth(1).locator('td').first()
    const row2Cell = bottomTable.locator('tr').nth(2).locator('td').first()
    await expect(row1Cell).toHaveText('苹果')
    await expect(row2Cell).toHaveText('香蕉')
    await row2Cell.hover()
    const rowHandle = page.locator('[data-testid="table-row-drag-handle"]')
    const colHandle = page.locator('[data-testid="table-col-drag-handle"]')
    await expect(rowHandle).toBeVisible()
    await expect(colHandle).toBeVisible()
    const rhBox = (await rowHandle.boundingBox())!
    const r1Box = (await row1Cell.boundingBox())!
    await page.mouse.move(rhBox.x + rhBox.width / 2, rhBox.y + rhBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(rhBox.x + rhBox.width / 2, r1Box.y + 4, { steps: 6 })
    await page.mouse.up()
    await expect(bottomTable.locator('tr').nth(1).locator('td').first()).toHaveText('香蕉')
    await expect(bottomTable.locator('tr').nth(2).locator('td').first()).toHaveText('苹果')

    // 6. Scroll halfway down the 24-row tall table -> toolbar clamps visibly at top of <content> viewport!
    const tallTable = page.locator('#write table').nth(2)
    const midRowCell = tallTable.locator('tr').nth(16).locator('td').first()
    await midRowCell.scrollIntoViewIfNeeded()
    await midRowCell.click()
    await expect(toolbar).toBeVisible()
    const contentBox = (await page.locator('content').boundingBox())!
    const tallTbBox = (await toolbar.boundingBox())!
    const tallTableBox = (await tallTable.boundingBox())!
    // Table header is scrolled above <content>, toolbar stays clamped cleanly at top of <content>!
    expect(tallTableBox.y).toBeLessThan(contentBox.y)
    expect(tallTbBox.y).toBeGreaterThanOrEqual(contentBox.y)
    expect(tallTbBox.y).toBeLessThanOrEqual(contentBox.y + 20)

    expect(errors).toEqual([])
    await app.close()
  })

  test('Round 19: image margin & wide-edge click sensitivity, code block Ctrl+Z, Source Mode Find/Replace, tab undo preservation, and external-change badge', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notelia-r19-e2e-'))
    const userDataDir = path.join(tmpRoot, 'userdata')
    const workspaceDir = path.join(tmpRoot, 'workspace')
    const assetsDir = path.join(workspaceDir, 'assets')
    const screenshotsDir = path.resolve(
      process.env.MARKORA_SCREENSHOT_DIR || path.join(tmpRoot, 'screenshots')
    )
    fs.mkdirSync(userDataDir, { recursive: true })
    fs.mkdirSync(assetsDir, { recursive: true })
    fs.mkdirSync(screenshotsDir, { recursive: true })

    // Create a visible 260x90 PNG image with a SPACE in its filename
    const sampleSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="260" height="90"><rect width="260" height="90" rx="8" fill="#3b82f6"/><text x="130" y="52" font-size="18" fill="#fff" text-anchor="middle" font-family="sans-serif">Notelia Image</text></svg>`
    const imgPath = path.join(assetsDir, 'sample image.svg')
    fs.writeFileSync(imgPath, sampleSvg, 'utf8')

    const doc1Path = path.join(workspaceDir, 'doc1.md')
    const doc2Path = path.join(workspaceDir, 'doc2.md')
    const doc1Content = [
      '# Round 19 Image & Office Test',
      '',
      '![sample](<assets/sample image.svg>)',
      '',
      'FindTokenAlpha one and FindTokenAlpha two.',
      '',
      '```js',
      'const value = 1',
      '```',
      ''
    ].join('\n')
    const doc2Content = '# Second Tab Document\n\nInitial second tab text.\n'
    fs.writeFileSync(doc1Path, doc1Content, 'utf8')
    fs.writeFileSync(doc2Path, doc2Content, 'utf8')

    const app = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js'), doc1Path],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: userDataDir
      }
    })

    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (err) => errors.push(err.message))
    await page.setViewportSize({ width: 1360, height: 860 })
    await page.waitForSelector('#write .ProseMirror', { timeout: 15000 })

    // 1. Image outer-margin click AND wide-edge click place caret cleanly (do NOT open edit panel),
    //    while clicking image center opens the edit panel!
    const imgWrap = page.locator('#write .md-image').first()
    await expect(imgWrap).toBeVisible({ timeout: 5000 })
    await page.waitForTimeout(250)
    const imgEl = imgWrap.locator('img').first()
    const imgBox = (await imgEl.boundingBox())!
    const contentBox = (await page.locator('content').boundingBox())!

    // Click far OUTER left margin (inside <content>, far outside image & paragraph) -> caret BEFORE image, panel CLOSED
    await page.mouse.click(contentBox.x + 20, imgBox.y + imgBox.height / 2)
    await expect(imgWrap).not.toHaveClass(/md-image-selected/)
    await expect(imgWrap).toHaveClass(/md-image-caret-before/)
    await page.screenshot({ path: path.join(screenshotsDir, '46-round19-image-margin-click.png') })

    // Click far OUTER right margin -> caret AFTER image, panel CLOSED
    await page.mouse.click(contentBox.x + contentBox.width - 20, imgBox.y + imgBox.height / 2)
    await expect(imgWrap).not.toHaveClass(/md-image-selected/)
    await expect(imgWrap).toHaveClass(/md-image-caret-after/)

    // Click 16px inside LEFT edge of image (within generous ~28px strip!) -> caret BEFORE image, panel CLOSED
    await page.mouse.click(imgBox.x + 16, imgBox.y + imgBox.height / 2)
    await expect(imgWrap).not.toHaveClass(/md-image-selected/)
    await expect(imgWrap).toHaveClass(/md-image-caret-before/)

    // Click CENTER of image -> edit panel OPENS!
    await page.mouse.click(imgBox.x + imgBox.width / 2, imgBox.y + imgBox.height / 2)
    await expect(imgWrap).toHaveClass(/md-image-selected/)

    // 2. Code block Ctrl+Z Undo works inside CodeMirror 6!
    const codeContent = page.locator('#write .md-fences .cm-content').first()
    await codeContent.click()
    await page.keyboard.press('End')
    await page.keyboard.type('23')
    await expect(codeContent).toContainText('const value = 123')
    await page.keyboard.press('Control+z')
    await expect(codeContent).toContainText('const value = 1')
    await expect(codeContent).not.toContainText('123')

    // 3. Source Mode Find & Replace works & highlights, Esc restores editor focus!
    await page.locator('[data-testid="source-mode-btn"]').click()
    await page.waitForSelector('#typora-source .cm-content', { timeout: 5000 })
    await page.keyboard.press('Control+h')
    const findInput = page.locator('[data-testid="find-input"]')
    const replaceInput = page.locator('[data-testid="replace-input"]')
    await expect(findInput).toBeVisible()
    await findInput.fill('FindTokenAlpha')
    await expect(page.locator('[data-testid="find-match-count"]')).toHaveText('1/2')
    await page.screenshot({ path: path.join(screenshotsDir, '47-round19-source-find-replace.png') })
    await replaceInput.fill('ReplacedTokenBeta')
    await page.locator('[data-testid="replace-all-btn"]').click()
    await expect(page.locator('#typora-source .cm-content')).toContainText('ReplacedTokenBeta one and ReplacedTokenBeta two.')
    await page.keyboard.press('Escape')
    await expect(findInput).not.toBeVisible()
    // Exit Source Mode
    await page.locator('[data-testid="source-mode-btn"]').click()
    await page.waitForSelector('#write .ProseMirror', { timeout: 5000 })

    // 4. Multi-tab Undo history preservation + Ctrl+Tab cycling
    // Type an edit in doc1 so we have an Undo entry on doc1
    const firstPara = page.locator('#write .ProseMirror > p', { hasText: 'ReplacedTokenBeta' })
    await firstPara.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' UNDO_KEEP')
    await expect(firstPara).toContainText('UNDO_KEEP')

    // Click New Tab button -> type in doc2 -> Ctrl+Tab back to doc1 -> Ctrl+Z STILL undoes `UNDO_KEEP`!
    await page.locator('[data-testid="new-tab-btn"]').click()
    await page.waitForTimeout(150)
    await page.locator('#write .ProseMirror').click()
    await page.keyboard.type('TabTwoText')
    await expect(page.locator('#write .ProseMirror')).toContainText('TabTwoText')
    await page.keyboard.press('Control+Tab')
    await page.waitForTimeout(200)
    await expect(page.locator('#write .ProseMirror')).toContainText('UNDO_KEEP')
    await page.keyboard.press('Control+z')
    await expect(page.locator('#write .ProseMirror')).not.toContainText('UNDO_KEEP')

    // 5. External disk change shows FooterBar status badge ONLY (does NOT auto-reload), clicking badge reloads!
    await page.waitForTimeout(100)
    const updatedDisk = '# Updated Externally\n\nExternalReloadMarker123\n'
    const futureTime = new Date(Date.now() + 5000)
    fs.writeFileSync(doc1Path, updatedDisk, 'utf8')
    fs.utimesSync(doc1Path, futureTime, futureTime)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const badge = page.locator('[data-testid="footer-external-change-btn"]')
    await expect(badge).toBeVisible({ timeout: 5000 })
    // Must NOT have auto-reloaded!
    await expect(page.locator('#write .ProseMirror')).not.toContainText('ExternalReloadMarker123')
    await page.screenshot({ path: path.join(screenshotsDir, '48-round19-external-change-badge.png') })
    // Manual click reloads (accept confirm dialog if dirty)
    page.once('dialog', (d) => d.accept())
    await badge.click()
    await expect(page.locator('#write .ProseMirror')).toContainText('ExternalReloadMarker123')
    await expect(badge).not.toBeVisible()

    expect(errors).toEqual([])
    await app.close()
  })

  test('Round 20: outline smooth viewport jump with highlight (WYSIWYG + Source Mode) and table long-token wrapping + wide-table horizontal scroll', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notelia-r20-e2e-'))
    const userDataDir = path.join(tmpRoot, 'userdata')
    const workspaceDir = path.join(tmpRoot, 'workspace')
    const screenshotsDir = path.resolve(
      process.env.MARKORA_SCREENSHOT_DIR || path.join(tmpRoot, 'screenshots')
    )
    fs.mkdirSync(userDataDir, { recursive: true })
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(screenshotsDir, { recursive: true })

    const spacers = Array.from({ length: 42 }, (_, i) => `第 ${i + 1} 段用于撑开文档高度以验证大纲点击后页面真正平滑滚动定位。`).join('\n\n')
    const tailSpacers = Array.from({ length: 24 }, (_, i) => `底部留白段落 ${i + 1}，确保目标章节可平滑滚至视口顶部。`).join('\n\n')
    const md = [
      '# 顶部首节',
      '',
      '## 表格长字符串测试',
      '',
      '| 主机 | 登录方式与指纹 | 备注 |',
      '| --- | --- | --- |',
      '| prod-01 | root 远程公钥登录，指纹 `SHA256:Wzz1QED0dazU5IyiODDrDcqmBDDkJ9uefdkr/ThOyPI` | 生产环境核心节点 |',
      '',
      '| C1 | C2 | C3 | C4 | C5 | C6 | C7 | C8 | C9 | C10 |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      '| V1 | V2 | V3 | V4 | V5 | V6 | V7 | V8 | V9 | V10 |',
      '',
      spacers,
      '',
      '## 底部目标章节',
      '',
      '这里是文档最底部的目标章节正文。',
      '',
      tailSpacers,
      ''
    ].join('\n')

    const docPath = path.join(workspaceDir, 'round20.md')
    fs.writeFileSync(docPath, md, 'utf8')

    const app = await electron.launch({
      args: [path.resolve(process.cwd(), 'out/main/index.js'), docPath],
      env: {
        ...process.env,
        MARKORA_TEST_USER_DATA: userDataDir
      }
    })

    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (err) => errors.push(err.message))
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.waitForSelector('#write .ProseMirror', { timeout: 15000 })

    // 1. Table long-token wrapping: SHA256 fingerprint stays 100% visible inside tableWrapper without expanding past viewport!
    const firstWrapper = page.locator('#write .tableWrapper').first()
    const firstTable = firstWrapper.locator('table')
    await expect(firstWrapper).toBeVisible()
    const wrapMetrics = await page.evaluate(() => {
      const content = document.querySelector('content')!
      const wrappers = Array.from(document.querySelectorAll<HTMLElement>('#write .tableWrapper'))
      const w0 = wrappers[0]
      const t0 = w0.querySelector('table')!
      const code0 = t0.querySelector('td code')!
      const td0 = code0.closest('td')!
      const w1 = wrappers[1]
      return {
        contentRight: content.getBoundingClientRect().right,
        w0ClientWidth: w0.clientWidth,
        w0Right: w0.getBoundingClientRect().right,
        t0ScrollWidth: t0.scrollWidth,
        td0Height: td0.getBoundingClientRect().height,
        code0Right: code0.getBoundingClientRect().right,
        w1OverflowX: getComputedStyle(w1).overflowX,
        w1Right: w1.getBoundingClientRect().right,
        w1ScrollWidth: w1.scrollWidth,
        w1ClientWidth: w1.clientWidth
      }
    })
    expect(wrapMetrics.t0ScrollWidth).toBeLessThanOrEqual(wrapMetrics.w0ClientWidth + 2)
    expect(wrapMetrics.code0Right).toBeLessThanOrEqual(wrapMetrics.w0Right + 2)
    expect(wrapMetrics.td0Height).toBeGreaterThan(40)
    expect(wrapMetrics.w1OverflowX).toBe('auto')
    expect(wrapMetrics.w1Right).toBeLessThanOrEqual(wrapMetrics.contentRight + 2)
    expect(wrapMetrics.w1ScrollWidth).toBeGreaterThanOrEqual(wrapMetrics.w1ClientWidth)
    await page.screenshot({ path: path.join(screenshotsDir, '50-round20-table-wrap-and-scroll.png') })

    // 2. Outline click in WYSIWYG mode smoothly scrolls the viewport to the target heading near the top!
    await page.locator('[data-testid="sidebar-tab-outline"]').click()
    await page.waitForSelector('[data-testid="outline-content"]', { timeout: 5000 })
    const initialScrollTop = await page.evaluate(() => document.querySelector('content')!.scrollTop)
    expect(initialScrollTop).toBe(0)

    await page.locator('[data-testid="outline-content"] .outline-item', { hasText: '底部目标章节' }).click()
    await page.waitForTimeout(900)
    const afterJump = await page.evaluate(() => {
      const content = document.querySelector('content')!
      const heading = Array.from(document.querySelectorAll<HTMLElement>('#write h2')).find((el) =>
        el.textContent?.includes('底部目标章节')
      )!
      return {
        scrollTop: content.scrollTop,
        headingTopRel: heading.getBoundingClientRect().top - content.getBoundingClientRect().top
      }
    })
    expect(afterJump.scrollTop).toBeGreaterThan(300)
    expect(afterJump.headingTopRel).toBeGreaterThanOrEqual(0)
    expect(afterJump.headingTopRel).toBeLessThanOrEqual(100)
    await page.screenshot({ path: path.join(screenshotsDir, '49-round20-outline-jump.png') })

    // Clicking the top heading scrolls smoothly back near top
    await page.locator('[data-testid="outline-content"] .outline-item', { hasText: '顶部首节' }).click()
    await page.waitForTimeout(800)
    const backTop = await page.evaluate(() => document.querySelector('content')!.scrollTop)
    expect(backTop).toBeLessThan(80)

    // 3. Outline click in Source Mode also scrolls .cm-scroller to the target heading line!
    await page.locator('[data-testid="source-mode-btn"]').click()
    await page.waitForSelector('#typora-source .cm-scroller', { timeout: 5000 })
    await page.waitForTimeout(150)
    await page.locator('[data-testid="outline-content"] .outline-item', { hasText: '底部目标章节' }).click()
    await page.waitForTimeout(800)
    const srcScrollTop = await page.evaluate(() => document.querySelector('#typora-source .cm-scroller')!.scrollTop)
    expect(srcScrollTop).toBeGreaterThan(100)

    expect(errors).toEqual([])
    await app.close()
  })
})
