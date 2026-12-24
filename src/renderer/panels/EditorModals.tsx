import React, { useState } from 'react'
import { t } from '@shared/i18n'
import type { DraftEntry, LocaleCode } from '@shared/types'

export const InsertTableDialog: React.FC<{
  open: boolean
  locale: LocaleCode
  onConfirm: (rows: number, cols: number) => void
  onClose: () => void
}> = ({ open, locale, onConfirm, onClose }) => {
  const [rows, setRows] = useState(4)
  const [cols, setCols] = useState(3)

  if (!open) return null

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="markora-dialog"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Escape') {
            e.preventDefault()
            onClose()
          } else if (e.key === 'Enter') {
            e.preventDefault()
            onConfirm(rows, cols)
            onClose()
          }
        }}
        data-testid="insert-table-dialog"
      >
        <div className="markora-dialog-header">{t(locale, 'table.insertTitle')}</div>
        <div className="markora-dialog-body" style={{ display: 'flex', gap: 16 }}>
          <label style={{ flex: 1 }}>
            <div style={{ marginBottom: 6 }}>{t(locale, 'table.cols')}</div>
            <input
              type="number"
              autoFocus
              min={1}
              max={16}
              value={cols}
              onChange={(e) => setCols(Number(e.target.value) || 3)}
              style={{ width: '100%', padding: '6px 8px' }}
            />
          </label>
          <label style={{ flex: 1 }}>
            <div style={{ marginBottom: 6 }}>{t(locale, 'table.rows')}</div>
            <input
              type="number"
              min={2}
              max={30}
              value={rows}
              onChange={(e) => setRows(Number(e.target.value) || 4)}
              style={{ width: '100%', padding: '6px 8px' }}
            />
          </label>
        </div>
        <div className="markora-dialog-footer">
          <button type="button" className="btn" onClick={onClose}>{t(locale, 'cancel')}</button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              onConfirm(rows, cols)
              onClose()
            }}
          >
            {t(locale, 'ok')}
          </button>
        </div>
      </div>
    </div>
  )
}

export const TextPromptDialog: React.FC<{
  open: boolean
  title: string
  placeholder?: string
  initialValue?: string
  locale: LocaleCode
  onConfirm: (value: string) => void
  onClose: () => void
}> = ({ open, title, placeholder, initialValue = '', locale, onConfirm, onClose }) => {
  const [value, setValue] = useState(initialValue)

  React.useEffect(() => {
    if (open) setValue(initialValue)
  }, [open, initialValue])

  if (!open) return null

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="markora-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="markora-dialog-header">{title}</div>
        <div className="markora-dialog-body">
          <input
            type="text"
            autoFocus
            value={value}
            placeholder={placeholder}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && value.trim()) {
                onConfirm(value.trim())
                onClose()
              } else if (e.key === 'Escape') {
                onClose()
              }
            }}
            style={{
              width: '100%',
              padding: '8px 10px',
              borderRadius: 5,
              border: '1px solid rgba(128,128,128,0.32)',
              background: 'var(--bg-color)',
              color: 'var(--text-color)'
            }}
          />
        </div>
        <div className="markora-dialog-footer">
          <button type="button" className="btn" onClick={onClose}>{t(locale, 'cancel')}</button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              if (value.trim()) onConfirm(value.trim())
              onClose()
            }}
          >
            {t(locale, 'ok')}
          </button>
        </div>
      </div>
    </div>
  )
}

export const DraftRecoveryDialog: React.FC<{
  drafts: DraftEntry[]
  locale: LocaleCode
  onRecover: (draft: DraftEntry) => void
  onDiscardAll: () => void
  onClose: () => void
}> = ({ drafts, locale, onRecover, onDiscardAll, onClose }) => {
  React.useEffect(() => {
    if (drafts.length === 0) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drafts.length, onClose])

  if (drafts.length === 0) return null

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="markora-dialog" style={{ width: 540 }} onClick={(e) => e.stopPropagation()}>
        <div className="markora-dialog-header">{t(locale, 'pref.files.recoverDrafts')}</div>
        <div className="markora-dialog-body" style={{ maxHeight: 340, overflowY: 'auto' }}>
          {drafts.map((d) => (
            <div
              key={d.draftId}
              style={{
                padding: 10,
                border: '1px solid rgba(128,128,128,0.22)',
                borderRadius: 6,
                marginBottom: 8,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{d.title}</div>
                <div style={{ fontSize: 12, opacity: 0.7, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {d.preview || '(empty)'}
                </div>
                <div style={{ fontSize: 11, opacity: 0.55 }}>{new Date(d.updatedAt).toLocaleString()}</div>
              </div>
              <button type="button" className="btn btn-primary" onClick={() => onRecover(d)}>
                Recover
              </button>
            </div>
          ))}
        </div>
        <div className="markora-dialog-footer">
          <button type="button" className="btn" onClick={onDiscardAll}>{t(locale, 'discard')}</button>
          <button type="button" className="btn" onClick={onClose}>{t(locale, 'close')}</button>
        </div>
      </div>
    </div>
  )
}
