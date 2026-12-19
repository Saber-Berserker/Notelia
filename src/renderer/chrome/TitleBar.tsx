import React from 'react'
import { Menu, Minus, Square, Copy, X, Pin, PinOff, Search } from 'lucide-react'
import { t } from '@shared/i18n'
import type { ContextMenuAnchor, LocaleCode } from '@shared/types'

interface TitleBarProps {
  locale: LocaleCode
  title: string
  dirty: boolean
  isMaximized: boolean
  alwaysOnTop: boolean
  megaMenuOpen: boolean
  onToggleMegaMenu: () => void
  onQuickMenuClick: (menu: 'edit' | 'paragraph' | 'format' | 'view' | 'themes', anchor?: ContextMenuAnchor) => void
  onOpenGlobalSearch: () => void
  onToggleAlwaysOnTop: () => void
  onMinimize: () => void
  onMaximizeOrRestore: () => void
  onClose: () => void
}

export const TitleBar: React.FC<TitleBarProps> = ({
  locale,
  title,
  dirty,
  isMaximized,
  alwaysOnTop,
  megaMenuOpen,
  onToggleMegaMenu,
  onQuickMenuClick,
  onOpenGlobalSearch,
  onToggleAlwaysOnTop,
  onMinimize,
  onMaximizeOrRestore,
  onClose
}) => {
  const isZh = locale === 'zh-CN'
  return (
    <div id="top-titlebar" className="stopselect" data-testid="top-titlebar">
      <div id="w-titlebar-left">
        <div
          id="w-menu-btn"
          className={megaMenuOpen ? 'active' : ''}
          data-testid="megamenu-toggle-btn"
          title={t(locale, 'menu.file')}
          onClick={onToggleMegaMenu}
        >
          <Menu size={16} />
        </div>
        <div className="titlebar-quick-menus">
          <button
            type="button"
            className={`titlebar-menu-item${megaMenuOpen ? ' active' : ''}`}
            data-testid="titlebar-file-btn"
            onClick={onToggleMegaMenu}
          >
            {t(locale, 'menu.file')}
          </button>
          <button
            type="button"
            className="titlebar-menu-item"
            data-testid="titlebar-edit-btn"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              onQuickMenuClick('edit', { x: r.left, y: r.bottom })
            }}
          >
            {t(locale, 'menu.edit')}
          </button>
          <button
            type="button"
            className="titlebar-menu-item"
            data-testid="titlebar-paragraph-btn"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              onQuickMenuClick('paragraph', { x: r.left, y: r.bottom })
            }}
          >
            {t(locale, 'menu.paragraph')}
          </button>
          <button
            type="button"
            className="titlebar-menu-item"
            data-testid="titlebar-format-btn"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              onQuickMenuClick('format', { x: r.left, y: r.bottom })
            }}
          >
            {t(locale, 'menu.format')}
          </button>
          <button
            type="button"
            className="titlebar-menu-item"
            data-testid="titlebar-view-btn"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              onQuickMenuClick('view', { x: r.left, y: r.bottom })
            }}
          >
            {t(locale, 'menu.view')}
          </button>
          <button
            type="button"
            className="titlebar-menu-item"
            data-testid="titlebar-themes-btn"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              onQuickMenuClick('themes', { x: r.left, y: r.bottom })
            }}
          >
            {t(locale, 'menu.themes')}
          </button>
        </div>
        <span id="title-text" data-testid="window-title-text">
          {title ? `${title} — Notelia` : 'Notelia'}
          {dirty && <span className="title-dirty-dot" title="Unsaved changes" />}
        </span>
      </div>

      <div id="w-traffic-lights">
        <button
          type="button"
          id="w-global-search"
          className="toolbar-icon titlebar-search-btn"
          data-testid="titlebar-global-search-btn"
          title={isZh ? '全局搜索所有项目 (Ctrl+Shift+F)' : 'Global Search in Projects (Ctrl+Shift+F)'}
          onClick={onOpenGlobalSearch}
        >
          <Search size={14} />
        </button>
        <button
          type="button"
          id="w-pin"
          className={`toolbar-icon${alwaysOnTop ? ' pinned' : ''}`}
          title={t(locale, 'view.alwaysOnTop')}
          onClick={onToggleAlwaysOnTop}
        >
          {alwaysOnTop ? <PinOff size={14} /> : <Pin size={14} />}
        </button>
        <button type="button" id="w-min" className="toolbar-icon" title="Minimize" onClick={onMinimize}>
          <Minus size={14} />
        </button>
        <button
          type="button"
          id={isMaximized ? 'w-restore' : 'w-max'}
          className="toolbar-icon"
          title={isMaximized ? 'Restore' : 'Maximize'}
          onClick={onMaximizeOrRestore}
        >
          {isMaximized ? <Copy size={13} /> : <Square size={13} />}
        </button>
        <button type="button" id="w-close" className="toolbar-icon" title={t(locale, 'close')} onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      {megaMenuOpen ? null : null}
    </div>
  )
}
