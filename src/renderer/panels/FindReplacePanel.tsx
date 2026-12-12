import React, { useEffect, useRef, useState } from 'react'
import { ChevronUp, ChevronDown, X } from 'lucide-react'
import { t } from '@shared/i18n'
import type { LocaleCode } from '@shared/types'

interface FindReplacePanelProps {
  open: boolean
  replaceMode: boolean
  locale: LocaleCode
  onSearch: (params: { query: string; caseSensitive: boolean; wholeWord: boolean; useRegexp: boolean; step?: number }) => {
    total: number
    current: number
  }
  onReplace: (replacement: string, all: boolean) => number
  onClose: () => void
}

export const FindReplacePanel: React.FC<FindReplacePanelProps> = ({
  open,
  replaceMode,
  locale,
  onSearch,
  onReplace,
  onClose
}) => {
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [showReplace, setShowReplace] = useState(replaceMode)
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [useRegexp, setUseRegexp] = useState(false)
  const [matchInfo, setMatchInfo] = useState({ total: 0, current: 0 })
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    setShowReplace(replaceMode)
  }, [replaceMode])

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 20)
    }
  }, [open])

  const triggerSearch = (q: string, cs = caseSensitive, ww = wholeWord, re = useRegexp, step?: number): void => {
    const res = onSearch({ query: q, caseSensitive: cs, wholeWord: ww, useRegexp: re, step })
    setMatchInfo(res)
  }

  if (!open) return null

  return (
    <div id="md-searchpanel" data-testid="find-replace-panel">
      <div className="search-panel-row">
        <input
          ref={inputRef}
          type="text"
          data-testid="find-input"
          placeholder={t(locale, 'search.placeholder')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            triggerSearch(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              triggerSearch(query, caseSensitive, wholeWord, useRegexp, e.shiftKey ? -1 : 1)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              onClose()
            }
          }}
        />
        <button
          type="button"
          className={`search-opt-btn${caseSensitive ? ' active' : ''}`}
          title={t(locale, 'search.caseSensitive')}
          onClick={() => {
            const next = !caseSensitive
            setCaseSensitive(next)
            triggerSearch(query, next, wholeWord, useRegexp)
          }}
        >
          Aa
        </button>
        <button
          type="button"
          className={`search-opt-btn${wholeWord ? ' active' : ''}`}
          title={t(locale, 'search.wholeWord')}
          onClick={() => {
            const next = !wholeWord
            setWholeWord(next)
            triggerSearch(query, caseSensitive, next, useRegexp)
          }}
        >
          W
        </button>
        <button
          type="button"
          className={`search-opt-btn${useRegexp ? ' active' : ''}`}
          title={t(locale, 'search.regexp')}
          onClick={() => {
            const next = !useRegexp
            setUseRegexp(next)
            triggerSearch(query, caseSensitive, wholeWord, next)
          }}
        >
          .*
        </button>
        <span style={{ fontSize: 12, opacity: 0.7, minWidth: 42, textAlign: 'center' }} data-testid="find-match-count">
          {matchInfo.total > 0 ? `${matchInfo.current}/${matchInfo.total}` : '0/0'}
        </span>
        <button
          type="button"
          className="search-panel-btn"
          onClick={() => triggerSearch(query, caseSensitive, wholeWord, useRegexp, -1)}
        >
          <ChevronUp size={14} />
        </button>
        <button
          type="button"
          className="search-panel-btn"
          onClick={() => triggerSearch(query, caseSensitive, wholeWord, useRegexp, 1)}
        >
          <ChevronDown size={14} />
        </button>
        <button type="button" className="search-panel-btn" onClick={() => setShowReplace((v) => !v)}>
          {t(locale, 'replace')}
        </button>
        <button type="button" className="search-panel-btn" onClick={onClose}>
          <X size={14} />
        </button>
      </div>

      {showReplace && (
        <div className="search-panel-row">
          <input
            type="text"
            data-testid="replace-input"
            placeholder={t(locale, 'search.replacePlaceholder')}
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                onReplace(replacement, false)
                triggerSearch(query)
              } else if (e.key === 'Escape') {
                onClose()
              }
            }}
          />
          <button
            type="button"
            className="search-panel-btn"
            onClick={() => {
              onReplace(replacement, false)
              triggerSearch(query)
            }}
          >
            {t(locale, 'replace')}
          </button>
          <button
            type="button"
            className="search-panel-btn"
            data-testid="replace-all-btn"
            onClick={() => {
              onReplace(replacement, true)
              triggerSearch(query)
            }}
          >
            {t(locale, 'replaceAll')}
          </button>
        </div>
      )}
    </div>
  )
}
