import React, { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import type { LocaleCode, QuickOpenItem } from '@shared/types'

interface QuickOpenModalProps {
  open: boolean
  locale: LocaleCode
  folderPath: string | null
  folderPaths?: string[]
  onSelectFile: (filePath: string) => void
  onSelectFolder: (folderPath: string) => void
  onClose: () => void
}

export const QuickOpenModal: React.FC<QuickOpenModalProps> = ({
  open,
  locale,
  folderPath,
  folderPaths,
  onSelectFile,
  onSelectFolder,
  onClose
}) => {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<QuickOpenItem[]>([])
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActiveIdx(0)
    setTimeout(() => inputRef.current?.focus(), 20)
    void window.markoraApi.quickOpen.query({ folderPath, folderPaths, query: '' }).then(setItems)
  }, [open, folderPath, folderPaths])

  const handleQueryChange = (q: string): void => {
    setQuery(q)
    setActiveIdx(0)
    void window.markoraApi.quickOpen.query({ folderPath, folderPaths, query: q }).then(setItems)
  }

  const pickItem = (item: QuickOpenItem | undefined): void => {
    if (!item) return
    if (item.kind === 'folder') onSelectFolder(item.path)
    else onSelectFile(item.path)
    onClose()
  }

  if (!open) return null

  return (
    <div className="modal-backdrop" onClick={onClose} data-testid="quick-open-modal">
      <div id="typora-quick-open" onClick={(e) => e.stopPropagation()}>
        <div id="typora-quick-open-input">
          <input
            ref={inputRef}
            type="text"
            placeholder={t(locale, 'quickOpen.placeholder')}
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onClose()
              } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActiveIdx((i) => Math.min(items.length - 1, i + 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActiveIdx((i) => Math.max(0, i - 1))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                pickItem(items[activeIdx])
              }
            }}
          />
        </div>
        <div className="typora-quick-open-list">
          {items.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', opacity: 0.6 }}>{t(locale, 'sidebar.noSearchResult')}</div>
          ) : (
            items.map((item, idx) => (
              <div
                key={`${item.kind}-${item.path}`}
                className={`typora-quick-open-item${idx === activeIdx ? ' active' : ''}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => pickItem(item)}
              >
                <div className="typora-quick-open-item-title">
                  {item.kind === 'folder' ? '📁 ' : '📄 '}
                  {item.title}
                </div>
                <div className="typora-quick-open-item-path">{item.path}</div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
