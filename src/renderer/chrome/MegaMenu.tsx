import React, { Suspense, useEffect, useState } from 'react'
import {
  ArrowLeft,
  FilePlus,
  FolderOpen,
  Save,
  CheckCircle2,
  Copy,
  Share,
  Printer,
  Palette,
  Settings,
  Info,
  Power,
  FileCode2,
  FileText,
  Image as ImageIcon,
  Folder,
  Sparkles,
  Layers,
  Search,
  Code2,
  ExternalLink
} from 'lucide-react'
import { t } from '@shared/i18n'
import type { AppSettings, ThemeDescriptor } from '@shared/types'

const PreferencesView = React.lazy(() =>
  import('../settings/PreferencesView').then((m) => ({ default: m.PreferencesView }))
)

export type MegaMenuSection = 'open' | 'export' | 'theme' | 'preferences' | 'about'

interface MegaMenuProps {
  open: boolean
  initialSection?: MegaMenuSection
  initialPrefSection?: string
  settings: AppSettings
  themes: ThemeDescriptor[]
  dirty: boolean
  appVersion: string
  pandocAvailable: boolean
  pandocVersion: string | null
  onClose: () => void
  onNewFile: () => void
  onOpenFileDialog: () => void
  onOpenFolderDialog: () => void
  onOpenRecentFile: (filePath: string) => void
  onClearRecentFiles: () => void
  onImportFile: () => void
  onSave: () => void
  onSaveAs: () => void
  onExport: (profileId: string) => void
  onPrint: () => void
  onSelectTheme: (themeId: string) => void
  onOpenThemeFolder: () => void
  onUpdateSettings: (patch: Partial<AppSettings>) => void
  onCloseWindow: () => void
}

const SWATCH_COLORS: Record<string, { bg: string; fg: string; accent: string }> = {
  github: { bg: '#ffffff', fg: '#24292f', accent: '#4183c4' },
  night: { bg: '#363b40', fg: '#dce2ec', accent: '#6dc1e7' },
  newsprint: { bg: '#f3f2ee', fg: '#1f0909', accent: '#202b33' },
  pixyll: { bg: '#ffffff', fg: '#2b2d30', accent: '#0076df' },
  whitey: { bg: '#fcfcfc', fg: '#3d3d3d', accent: '#4a6ea9' }
}

export const MegaMenu: React.FC<MegaMenuProps> = ({
  open,
  initialSection = 'open',
  initialPrefSection,
  settings,
  themes,
  dirty,
  appVersion,
  pandocAvailable,
  pandocVersion,
  onClose,
  onNewFile,
  onOpenFileDialog,
  onOpenFolderDialog,
  onOpenRecentFile,
  onClearRecentFiles,
  onImportFile,
  onSave,
  onSaveAs,
  onExport,
  onPrint,
  onSelectTheme,
  onOpenThemeFolder,
  onUpdateSettings,
  onCloseWindow
}) => {
  const [section, setSection] = useState<MegaMenuSection>(initialSection)
  const [recentFilter, setRecentFilter] = useState('')
  const [rendered, setRendered] = useState(open)
  const [visible, setVisible] = useState(open)
  const loc = settings.locale

  useEffect(() => {
    if (open) {
      setSection(initialSection)
      setRendered(true)
      let raf2 = 0
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => setVisible(true))
      })
      return () => {
        window.cancelAnimationFrame(raf1)
        if (raf2) window.cancelAnimationFrame(raf2)
      }
    }
    setVisible(false)
    const timer = window.setTimeout(() => setRendered(false), 360)
    return () => window.clearTimeout(timer)
  }, [open, initialSection])

  if (!rendered) return null

  const filteredRecent = settings.recentFiles.filter((fp) =>
    !recentFilter.trim() || fp.toLowerCase().includes(recentFilter.toLowerCase())
  )

  const nativeExports = settings.exportProfiles.filter((p) =>
    ['pdf', 'html', 'html-plain', 'image'].includes(p.format)
  )
  const pandocExports = settings.exportProfiles.filter(
    (p) => !['pdf', 'html', 'html-plain', 'image'].includes(p.format)
  )

  return (
    <div
      className={`megamenu-overlay${visible ? ' is-open' : ''}`}
      data-testid="megamenu-overlay"
      data-open={visible ? 'true' : 'false'}
    >
      <div id="megamenu-menu-sidebar">
        <div className="megamenu-menu-header" onClick={onClose} data-testid="megamenu-back-btn">
          <ArrowLeft size={18} />
          <span>{t(loc, 'back')}</span>
        </div>
        <ul id="megamenu-menu-list">
          <li style={{ ['--item-idx' as string]: 0 }}>
            <a onClick={() => { onNewFile(); onClose() }}>
              <FilePlus size={16} />
              <span>{t(loc, 'file.new')}</span>
            </a>
          </li>
          <li style={{ ['--item-idx' as string]: 1 }}>
            <a className={section === 'open' ? 'active' : ''} onClick={() => setSection('open')}>
              <FolderOpen size={16} />
              <span>{t(loc, 'mega.openTitle')}</span>
            </a>
          </li>
          <li style={{ ['--item-idx' as string]: 2 }}>
            <a onClick={() => { onSave(); onClose() }}>
              {dirty ? <Save size={16} /> : <CheckCircle2 size={16} />}
              <span>{dirty ? t(loc, 'save') : t(loc, 'saved')}</span>
            </a>
          </li>
          <li style={{ ['--item-idx' as string]: 3 }}>
            <a onClick={() => { onSaveAs(); onClose() }}>
              <Copy size={16} />
              <span>{t(loc, 'saveAs')}</span>
            </a>
          </li>
          <li className="divider" />
          <li style={{ ['--item-idx' as string]: 4 }}>
            <a className={section === 'export' ? 'active' : ''} onClick={() => setSection('export')} data-testid="megamenu-nav-export">
              <Share size={16} />
              <span>{t(loc, 'file.export')}</span>
            </a>
          </li>
          <li style={{ ['--item-idx' as string]: 5 }}>
            <a onClick={() => { onPrint(); onClose() }}>
              <Printer size={16} />
              <span>{t(loc, 'file.print')}</span>
            </a>
          </li>
          <li className="divider" />
          <li style={{ ['--item-idx' as string]: 6 }}>
            <a className={section === 'theme' ? 'active' : ''} onClick={() => setSection('theme')} data-testid="megamenu-nav-theme">
              <Palette size={16} />
              <span>{t(loc, 'menu.themes')}</span>
            </a>
          </li>
          <li style={{ ['--item-idx' as string]: 7 }}>
            <a
              className={section === 'preferences' ? 'active' : ''}
              onClick={() => setSection('preferences')}
              data-testid="megamenu-nav-preferences"
            >
              <Settings size={16} />
              <span>{t(loc, 'pref.title')}</span>
            </a>
          </li>
          <li style={{ ['--item-idx' as string]: 8 }}>
            <a className={section === 'about' ? 'active' : ''} onClick={() => setSection('about')}>
              <Info size={16} />
              <span>{t(loc, 'mega.aboutTitle')}</span>
            </a>
          </li>
          <li className="divider" />
          <li style={{ ['--item-idx' as string]: 9 }}>
            <a onClick={onCloseWindow}>
              <Power size={16} />
              <span>{t(loc, 'close')}</span>
            </a>
          </li>
        </ul>
      </div>

      <div id="megamenu-content">
        {section === 'open' && (
          <div key="open" className="megamenu-section" id="megamenu-section-open">
            <h1>{t(loc, 'mega.openTitle')}</h1>
            <div className="long-btn-wrap">
              <div className="long-btn" onClick={() => { onOpenFileDialog(); onClose() }}>
                <FolderOpen size={17} />
                <span>{t(loc, 'file.open')}</span>
              </div>
              <div className="long-btn" onClick={() => { onOpenFolderDialog(); onClose() }}>
                <Folder size={17} />
                <span>{t(loc, 'file.openFolder')}</span>
              </div>
            </div>

            <h2>{t(loc, 'mega.importTitle')}</h2>
            <div className="long-btn-wrap">
              <div className="long-btn" onClick={() => { onImportFile(); onClose() }}>
                <FileText size={17} />
                <span>{t(loc, 'file.import')} (docx / html / latex / epub / rst)</span>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 24 }}>
              <h2 style={{ margin: 0 }}>{t(loc, 'mega.recentDocs')}</h2>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="text"
                  value={recentFilter}
                  onChange={(e) => setRecentFilter(e.target.value)}
                  placeholder={t(loc, 'mega.searchRecent')}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 5,
                    border: '1px solid rgba(128,128,128,0.28)',
                    background: 'var(--bg-color)',
                    color: 'var(--text-color)',
                    fontSize: 13
                  }}
                />
                {settings.recentFiles.length > 0 && (
                  <button type="button" className="btn" onClick={onClearRecentFiles}>
                    {t(loc, 'mega.clearRecent')}
                  </button>
                )}
              </div>
            </div>

            <table className="recent-table">
              <thead>
                <tr>
                  <th style={{ width: '36%' }}>{t(loc, 'mega.fileName')}</th>
                  <th>{t(loc, 'mega.path')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredRecent.length === 0 ? (
                  <tr>
                    <td colSpan={2} style={{ opacity: 0.6 }}>{t(loc, 'none')}</td>
                  </tr>
                ) : (
                  filteredRecent.map((fp) => {
                    const name = fp.split(/[\\/]/).pop() || fp
                    return (
                      <tr key={fp} onClick={() => { onOpenRecentFile(fp); onClose() }}>
                        <td style={{ fontWeight: 500 }}>{name}</td>
                        <td style={{ opacity: 0.72 }}>{fp}</td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {section === 'export' && (
          <div key="export" className="megamenu-section" id="megamenu-section-export">
            <h1>{t(loc, 'mega.exportAs')}</h1>
            <div className="long-btn-wrap">
              {nativeExports.map((p) => (
                <div
                  key={p.id}
                  className="long-btn"
                  data-testid={`export-btn-${p.format}`}
                  onClick={() => { onExport(p.id); onClose() }}
                >
                  {p.format === 'image' ? <ImageIcon size={17} /> : p.format === 'pdf' ? <FileText size={17} /> : <FileCode2 size={17} />}
                  <span>{p.name}</span>
                </div>
              ))}
            </div>

            <h2>{t(loc, 'mega.moreFormats')}</h2>
            <div className="long-btn-wrap">
              {pandocExports.map((p) => (
                <div key={p.id} className="long-btn" onClick={() => { onExport(p.id); onClose() }}>
                  <FileText size={17} />
                  <span>{p.name}</span>
                </div>
              ))}
            </div>
            <p className="pref-hint">
              {pandocAvailable ? `Pandoc detected: ${pandocVersion}` : t(loc, 'mega.pandocHint')}
            </p>
          </div>
        )}

        {section === 'theme' && (
          <div key="theme" className="megamenu-section" id="megamenu-section-theme">
            <h1>{t(loc, 'mega.themesTitle')}</h1>
            <div id="theme-preview-grid">
              {themes.map((th) => {
                const sw = SWATCH_COLORS[th.id] || {
                  bg: th.isDark ? '#252930' : '#ffffff',
                  fg: th.isDark ? '#dce2ec' : '#24292f',
                  accent: '#4183c4'
                }
                const active = settings.theme.toLowerCase() === th.id.toLowerCase()
                return (
                  <div
                    key={th.id}
                    className={`theme-preview-card${active ? ' active' : ''}`}
                    data-testid={`theme-card-${th.id}`}
                    onClick={() => onSelectTheme(th.id)}
                  >
                    <div className="theme-preview-swatch" style={{ background: sw.bg, color: sw.fg }}>
                      <div style={{ fontWeight: 700, fontSize: 16 }}>Heading Aa</div>
                      <div style={{ fontSize: 11, opacity: 0.78 }}>Seamless live Markdown preview...</div>
                      <div style={{ height: 4, width: '48%', background: sw.accent, borderRadius: 2, marginTop: 'auto' }} />
                    </div>
                    <div className="theme-preview-label">
                      <span>{th.name}{!th.isBuiltIn ? ' (Custom)' : ''}</span>
                      {active && <CheckCircle2 size={15} color="var(--primary-color)" />}
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="long-btn" onClick={onOpenThemeFolder}>
              <Folder size={16} />
              <span>{t(loc, 'mega.openThemeFolder')}</span>
            </div>
          </div>
        )}

        {section === 'preferences' && (
          <div key="preferences" className="megamenu-section megamenu-section-preferences" id="megamenu-section-preferences">
            <Suspense fallback={<div style={{ padding: 24, opacity: 0.6 }}>Loading…</div>}>
              <PreferencesView
                embedded
                settings={settings}
                themes={themes}
                initialSection={initialPrefSection}
                pandocInfo={{ available: pandocAvailable, version: pandocVersion }}
                onUpdate={onUpdateSettings}
                onOpenThemeFolder={onOpenThemeFolder}
              />
            </Suspense>
          </div>
        )}

        {section === 'about' && (
          <div key="about" className="megamenu-section" id="megamenu-section-about" data-testid="about-notelia-section">
            <div className="about-hero">
              <div className="about-emblem">N</div>
              <div>
                <div className="about-title-row">
                  <h1 style={{ margin: 0 }}>{t(loc, 'mega.aboutTitle')}</h1>
                  <span className="about-version-pill">v{appVersion}</span>
                </div>
                <p className="about-tagline">{t(loc, 'mega.aboutDesc')}</p>
              </div>
            </div>

            <div className="about-feature-grid">
              <div className="about-feature-card">
                <div className="about-feature-head">
                  <Sparkles size={15} />
                  <span>{loc === 'zh-CN' ? '即时渲染与源码同步' : 'Seamless Live Preview'}</span>
                </div>
                <p>
                  {loc === 'zh-CN'
                    ? '所见即所得实时排版，光标自动展开与收起行内语法标记，支持 Ctrl+/ 与源码模式双向精准定位。'
                    : 'True WYSIWYG Markdown editing with cursor-reveal syntax and bidirectional cursor sync with Source Mode (Ctrl+/).'}
                </p>
              </div>

              <div className="about-feature-card">
                <div className="about-feature-head">
                  <Layers size={15} />
                  <span>{loc === 'zh-CN' ? '多标签页与多项目工作区' : 'Multi-Tab & Multi-Project Workspace'}</span>
                </div>
                <p>
                  {loc === 'zh-CN'
                    ? '单窗口多标签页并行编辑，提供「项目 / 目录」双视图、三色磁盘与项目联动高亮，以及定位、展开、折叠工具栏。'
                    : 'IDE-style tabs with multi-root workspaces, Project & Directory dual views, active-project highlighting, and locate/expand tools.'}
                </p>
              </div>

              <div className="about-feature-card">
                <div className="about-feature-head">
                  <Search size={15} />
                  <span>{loc === 'zh-CN' ? '跨项目全局检索' : 'Cross-Project Global Search'}</span>
                </div>
                <p>
                  {loc === 'zh-CN'
                    ? '按下 Ctrl+Shift+F 即可同时检索所有已打开项目的文件名与正文内容，附带关键词高亮与底部实时上下文预览。'
                    : 'Search filenames and document content across all open projects (Ctrl+Shift+F) with keyword highlights and live context preview.'}
                </p>
              </div>

              <div className="about-feature-card">
                <div className="about-feature-head">
                  <Code2 size={15} />
                  <span>{loc === 'zh-CN' ? '代码高亮、公式与图表' : 'Code, Math & Diagrams'}</span>
                </div>
                <p>
                  {loc === 'zh-CN'
                    ? '多语言代码块语法高亮与语言感知注释、离线 MathJax 数学公式、Mermaid / 流程图、GFM 表格与 GitHub 提示块。'
                    : 'Multi-language syntax highlighting with smart comments, offline MathJax equations, Mermaid diagrams, tables, and callout alerts.'}
                </p>
              </div>

              <div className="about-feature-card">
                <div className="about-feature-head">
                  <ImageIcon size={15} />
                  <span>{loc === 'zh-CN' ? '图片管理与多格式导出' : 'Images & Multi-Format Export'}</span>
                </div>
                <p>
                  {loc === 'zh-CN'
                    ? '支持本地相对路径归档、缩放与居中、Markdown/HTML 语法互转、图床上传，以及 PDF、HTML、PNG 与 Pandoc 导出。'
                    : 'Local asset archiving, alignment/zoom, Markdown/HTML toggle, image uploaders, plus native PDF, HTML, PNG, and Pandoc export.'}
                </p>
              </div>

              <div className="about-feature-card">
                <div className="about-feature-head">
                  <Palette size={15} />
                  <span>{loc === 'zh-CN' ? '多主题定制与流畅体验' : 'Themes & Personalization'}</span>
                </div>
                <p>
                  {loc === 'zh-CN'
                    ? '内置 5 套精致明暗主题并支持自定义 CSS 热重载，提供自动保存、草稿恢复、专注/打字机模式与自定义快捷键。'
                    : '5 built-in light/dark themes, live custom CSS hot-reload, auto-save, draft recovery, Focus/Typewriter modes, and custom shortcuts.'}
                </p>
              </div>
            </div>

            <div className="about-footer-bar">
              <span className="pref-hint" style={{ margin: 0 }}>
                Notelia v{appVersion} · Electron · React · ProseMirror · CodeMirror 6 · MathJax · Mermaid
              </span>
              <button
                type="button"
                className="about-repo-link"
                onClick={() => void window.markoraApi.system.openExternal('https://github.com/Saber-Berserker/Notelia')}
              >
                <ExternalLink size={13} />
                <span>GitHub · Saber-Berserker/Notelia</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
