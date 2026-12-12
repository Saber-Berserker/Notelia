import React, { useState } from 'react'
import { PanelLeft, Code2, Focus, AlignCenter, BookOpen } from 'lucide-react'
import { t } from '@shared/i18n'
import type { AppSettings, WordCountStats } from '@shared/types'

interface FooterBarProps {
  settings: AppSettings
  sourceMode: boolean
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
}

export const FooterBar: React.FC<FooterBarProps> = ({
  settings,
  sourceMode,
  stats,
  encoding,
  lineEnding,
  onToggleSidebar,
  onToggleSourceMode,
  onToggleFocusMode,
  onToggleTypewriterMode,
  onCycleWordCountUnit,
  onToggleLineEnding,
  onChangeSpellLang
}) => {
  const [wordPopoverOpen, setWordPopoverOpen] = useState(false)
  const [spellPopoverOpen, setSpellPopoverOpen] = useState(false)
  const loc = settings.locale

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

  return (
    <footer className="stopselect ty-footer" data-testid="footer-bar">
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
        <button type="button" className="footer-btn" title="Encoding">
          {encoding.toUpperCase()}
        </button>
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
