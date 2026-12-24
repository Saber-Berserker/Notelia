import React, { useEffect, useRef, useState } from 'react'
import { PanelLeft, Code2, Focus, AlignCenter, BookOpen, RefreshCw, Lock } from 'lucide-react'
import { t } from '@shared/i18n'
import type { AppSettings, WordCountStats } from '@shared/types'

interface FooterBarProps {
  settings: AppSettings
  sourceMode: boolean
  readonly?: boolean
  externallyModified?: boolean
  stats: WordCountStats
  encoding: string
  lineEnding: 'lf' | 'crlf'
  onToggleSidebar: () => void
  onToggleSourceMode: () => void
  onToggleFocusMode: () => void
  onToggleTypewriterMode: () => void
  onCycleWordCountUnit: () => void
  onToggleLineEnding: () => void
  onChangeSpellLang: (lang: string) => void
  onChangeEncoding?: (encoding: string) => void
  onResetZoom?: () => void
  onReloadExternalChange?: () => void
}

const DEFAULT_ENCODINGS = ['utf-8', 'gbk', 'gb18030', 'utf-16le', 'big5', 'shift_jis', 'iso-8859-1']

export const FooterBar: React.FC<FooterBarProps> = ({
  settings,
  sourceMode,
  readonly = false,
  externallyModified = false,
  stats,
  encoding,
  lineEnding,
  onToggleSidebar,
  onToggleSourceMode,
  onToggleFocusMode,
  onToggleTypewriterMode,
  onCycleWordCountUnit,
  onToggleLineEnding,
  onChangeSpellLang,
  onChangeEncoding,
  onResetZoom,
  onReloadExternalChange
}) => {
  const [wordPopoverOpen, setWordPopoverOpen] = useState(false)
  const [spellPopoverOpen, setSpellPopoverOpen] = useState(false)
  const [encodingPopoverOpen, setEncodingPopoverOpen] = useState(false)
  const [availableEncodings, setAvailableEncodings] = useState<string[]>(DEFAULT_ENCODINGS)
  const footerRef = useRef<HTMLElement | null>(null)
  const loc = settings.locale
  const isZh = loc === 'zh-CN'

  useEffect(() => {
    if (!wordPopoverOpen && !spellPopoverOpen && !encodingPopoverOpen) return
    const onDocDown = (e: MouseEvent): void => {
      if (footerRef.current && !footerRef.current.contains(e.target as Node)) {
        setWordPopoverOpen(false)
        setSpellPopoverOpen(false)
        setEncodingPopoverOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setWordPopoverOpen(false)
        setSpellPopoverOpen(false)
        setEncodingPopoverOpen(false)
      }
    }
    window.addEventListener('mousedown', onDocDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDocDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [wordPopoverOpen, spellPopoverOpen, encodingPopoverOpen])

  useEffect(() => {
    if (!encodingPopoverOpen) return
    void window.markoraApi.document.getAvailableEncodings().then((list) => {
      if (Array.isArray(list) && list.length > 0) {
        setAvailableEncodings(list)
      }
    })
  }, [encodingPopoverOpen])

  const wordCountLabel = (() => {
    switch (settings.wordCountUnit) {
      case 'characters':
        return `${stats.characters} ${t(loc, 'footer.characters')}`
      case 'lines':
        return `${stats.lines} ${t(loc, 'footer.lines')}`
      case 'minutes':
        return `≤ ${stats.minutes} ${t(loc, 'footer.minutes')}`
      default:
        return `${stats.words} ${t(loc, 'footer.words')}`
    }
  })()

  const zoomPct = Math.round((settings.zoomFactor || 1) * 100)
  const showZoomBadge = Math.abs((settings.zoomFactor || 1) - 1) > 0.01

  return (
    <footer ref={footerRef} className="stopselect ty-footer" data-testid="footer-bar">
      <div className="footer-left">
        <button
          type="button"
          id="outline-btn"
          className={`footer-btn${settings.showSidebar ? ' active' : ''}`}
          title={t(loc, 'view.toggleSidebar')}
          onClick={onToggleSidebar}
        >
          <PanelLeft size={14} />
        </button>
        <button
          type="button"
          id="toggle-sourceview-btn"
          data-testid="source-mode-btn"
          className={`footer-btn${sourceMode ? ' active' : ''}`}
          title={t(loc, 'view.sourceMode')}
          onClick={onToggleSourceMode}
        >
          <Code2 size={14} />
          {sourceMode && <span>{t(loc, 'view.exitSourceMode')}</span>}
        </button>
        <button
          type="button"
          id="toggle-focus-mode-btn"
          className={`footer-btn${settings.isFocusMode ? ' active' : ''}`}
          title={t(loc, 'view.focusMode')}
          onClick={onToggleFocusMode}
        >
          <Focus size={13} />
        </button>
        <button
          type="button"
          id="toggle-typewriter-mode-btn"
          className={`footer-btn${settings.isTypeWriterMode ? ' active' : ''}`}
          title={t(loc, 'view.typewriterMode')}
          onClick={onToggleTypewriterMode}
        >
          <AlignCenter size={13} />
        </button>
      </div>

      <div className="footer-right">
        {externallyModified && (
          <button
            type="button"
            className="footer-btn"
            data-testid="footer-external-change-btn"
            style={{ color: '#d97706', fontWeight: 600 }}
            title={isZh ? '磁盘文件已被外部修改，点击手动重新加载' : 'File changed on disk — click to reload'}
            onClick={onReloadExternalChange}
          >
            <RefreshCw size={12} />
            <span>{isZh ? '外部已修改 · 重载' : 'Changed · Reload'}</span>
          </button>
        )}
        {readonly && (
          <span
            className="footer-btn"
            data-testid="footer-readonly-badge"
            style={{ opacity: 0.85, cursor: 'default' }}
            title={isZh ? '当前文档处于只读模式' : 'Read-Only Mode'}
          >
            <Lock size={12} />
            <span>{isZh ? '只读' : 'Read-Only'}</span>
          </span>
        )}
        {showZoomBadge && (
          <button
            type="button"
            className="footer-btn"
            data-testid="footer-zoom-badge"
            title={isZh ? '点击重置缩放为 100%' : 'Click to reset zoom to 100%'}
            onClick={onResetZoom}
          >
            {zoomPct}%
          </button>
        )}
        <div style={{ position: 'relative' }}>
          <button
            type="button"
            className="footer-btn"
            data-testid="footer-encoding-btn"
            title={isZh ? '切换文件编码重新加载' : 'Switch encoding & reload'}
            onClick={() => {
              setEncodingPopoverOpen((v) => !v)
              setSpellPopoverOpen(false)
              setWordPopoverOpen(false)
            }}
          >
            {encoding.toUpperCase()}
          </button>
          {encodingPopoverOpen && (
            <div id="footer-word-count-info" data-testid="encoding-popover" style={{ right: 0, width: 170, maxHeight: 260, overflowY: 'auto' }}>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>{isZh ? '文件编码' : 'Encoding'}</div>
              {availableEncodings.map((enc) => (
                <div
                  key={enc}
                  style={{
                    padding: '5px 8px',
                    borderRadius: 4,
                    cursor: 'pointer',
                    background: encoding.toLowerCase() === enc.toLowerCase() ? 'var(--active-file-bg-color)' : 'transparent'
                  }}
                  onClick={() => {
                    onChangeEncoding?.(enc)
                    setEncodingPopoverOpen(false)
                  }}
                >
                  {enc.toUpperCase()}
                </div>
              ))}
            </div>
          )}
        </div>
        <button type="button" className="footer-btn" title="Line Ending" onClick={onToggleLineEnding}>
          {lineEnding.toUpperCase()}
        </button>

        <div style={{ position: 'relative' }}>
          <button
            type="button"
            id="footer-spell-check"
            className="footer-btn"
            title={t(loc, 'footer.spellCheck')}
            onClick={() => {
              setSpellPopoverOpen((v) => !v)
              setWordPopoverOpen(false)
              setEncodingPopoverOpen(false)
            }}
          >
            <BookOpen size={13} />
            <span>{settings.spellCheckLang === 'disabled' ? t(loc, 'footer.spellDisabled') : settings.spellCheckLang}</span>
          </button>
          {spellPopoverOpen && (
            <div id="footer-word-count-info" style={{ right: 0, width: 190 }}>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>{t(loc, 'footer.spellCheck')}</div>
              {['disabled', 'en-US', 'zh-CN'].map((lang) => (
                <div
                  key={lang}
                  style={{
                    padding: '5px 8px',
                    borderRadius: 4,
                    cursor: 'pointer',
                    background: settings.spellCheckLang === lang ? 'var(--active-file-bg-color)' : 'transparent'
                  }}
                  onClick={() => {
                    onChangeSpellLang(lang)
                    setSpellPopoverOpen(false)
                  }}
                >
                  {lang === 'disabled' ? t(loc, 'footer.spellDisabled') : lang}
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{ position: 'relative' }}>
          <button
            type="button"
            id="footer-word-count"
            data-testid="footer-word-count"
            className="footer-btn"
            title={t(loc, 'footer.wordCount')}
            onClick={() => {
              setWordPopoverOpen((v) => !v)
              setSpellPopoverOpen(false)
              setEncodingPopoverOpen(false)
            }}
            onDoubleClick={onCycleWordCountUnit}
          >
            <span id="footer-word-count-label">{wordCountLabel}</span>
          </button>
          {wordPopoverOpen && (
            <div id="footer-word-count-info" data-testid="word-count-popover">
              <div style={{ opacity: 0.7, fontSize: 12, marginBottom: 6 }}>
                {stats.selectionCharacters > 0 ? t(loc, 'footer.total') : t(loc, 'footer.wordCount')}
              </div>
              <table>
                <tbody>
                  <tr>
                    <td>≤ {stats.minutes}</td>
                    <td>{t(loc, 'footer.minutes')}</td>
                  </tr>
                  <tr>
                    <td>{stats.lines}</td>
                    <td>{t(loc, 'footer.lines')}</td>
                  </tr>
                  <tr>
                    <td>{stats.words}</td>
                    <td>{t(loc, 'footer.words')}</td>
                  </tr>
                  <tr>
                    <td>{stats.characters}</td>
                    <td>{t(loc, 'footer.characters')}</td>
                  </tr>
                </tbody>
              </table>
              {stats.selectionCharacters > 0 && (
                <>
                  <div style={{ opacity: 0.7, fontSize: 12, margin: '10px 0 4px', borderTop: '1px solid rgba(128,128,128,0.2)', paddingTop: 6 }}>
                    {t(loc, 'footer.inSelection')}
                  </div>
                  <table>
                    <tbody>
                      <tr>
                        <td>{stats.selectionWords}</td>
                        <td>{t(loc, 'footer.words')}</td>
                      </tr>
                      <tr>
                        <td>{stats.selectionCharacters}</td>
                        <td>{t(loc, 'footer.characters')}</td>
                      </tr>
                    </tbody>
                  </table>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </footer>
  )
}
