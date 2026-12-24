import React, { useEffect, useMemo, useRef, useState } from 'react'
import { FileText, Search, X } from 'lucide-react'
import type { FileSearchResult, LocaleCode } from '@shared/types'
import { renderHighlightedText } from './searchHighlight'

interface GlobalSearchModalProps {
  open: boolean
  locale: LocaleCode
  workspaceFolders: string[]
  openFilePaths: string[]
  onSelectMatch: (filePath: string, line?: number) => void
  onClose: () => void
}

type SearchFilterKind = 'all' | 'filename' | 'content'

interface FlatSearchHit {
  id: string
  kind: 'filename' | 'content'
  filePath: string
  fileName: string
  parentDir: string
  projectName: string
  line?: number
  lineText?: string
}

function projectLabelFromPath(p: string): string {
  const norm = p.replace(/[\\/]+$/, '')
  return norm.split(/[\\/]/).filter(Boolean).pop() || norm
}

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({
  open,
  locale,
  workspaceFolders,
  openFilePaths,
  onSelectMatch,
  onClose
}) => {
  const isZh = locale === 'zh-CN'
  const [query, setQuery] = useState('')
  const [filterKind, setFilterKind] = useState<SearchFilterKind>('all')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [useRegexp, setUseRegexp] = useState(false)
  const [results, setResults] = useState<FileSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [previewLines, setPreviewLines] = useState<string[] | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)

  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const fileCacheRef = useRef<Map<string, string[]>>(new Map())
  const searchSeqRef = useRef(0)

  // Focus input and reset preview cache when modal opens
  useEffect(() => {
    if (!open) return
    fileCacheRef.current.clear()
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 20)
    return () => window.clearTimeout(timer)
  }, [open])

  // Debounced cross-project search (filenames + document contents)
  useEffect(() => {
    if (!open) return
    const trimmed = query.trim()
    if (!trimmed) {
      setResults([])
      setSearching(false)
      setActiveIndex(0)
      return
    }
    if (workspaceFolders.length === 0 && openFilePaths.length === 0) {
      setResults([])
      setSearching(false)
      return
    }

    const seq = ++searchSeqRef.current
    setSearching(true)
    const timer = window.setTimeout(() => {
      void window.markoraApi.library
        .searchInFolder({
          folderPath: workspaceFolders[0] || '',
          folderPaths: workspaceFolders,
          extraFilePaths: openFilePaths,
          includeFileNames: true,
          query: trimmed,
          caseSensitive,
          wholeWord,
          useRegexp
        })
        .then((res) => {
          if (seq !== searchSeqRef.current) return
          setResults(res)
          setActiveIndex(0)
        })
        .catch(() => {
          if (seq !== searchSeqRef.current) return
          setResults([])
        })
        .finally(() => {
          if (seq === searchSeqRef.current) setSearching(false)
        })
    }, 140)

    return () => window.clearTimeout(timer)
  }, [open, query, workspaceFolders, openFilePaths, caseSensitive, wholeWord, useRegexp])

  const { filenameHits, contentHits, flatHits } = useMemo(() => {
    const fnHits: FlatSearchHit[] = []
    const ctHits: FlatSearchHit[] = []

    for (const r of results) {
      const proj = r.projectName || r.parentDir || ''
      if (r.fileNameMatched) {
        fnHits.push({
          id: `fn:${r.filePath}`,
          kind: 'filename',
          filePath: r.filePath,
          fileName: r.fileName,
          parentDir: r.parentDir,
          projectName: proj
        })
      }
      for (let i = 0; i < r.matches.length; i++) {
        const m = r.matches[i]
        ctHits.push({
          id: `ct:${r.filePath}:${m.line}:${i}`,
          kind: 'content',
          filePath: r.filePath,
          fileName: r.fileName,
          parentDir: r.parentDir,
          projectName: proj,
          line: m.line,
          lineText: m.lineText
        })
      }
    }

    let combined: FlatSearchHit[]
    if (filterKind === 'filename') combined = fnHits
    else if (filterKind === 'content') combined = ctHits
    else combined = [...fnHits, ...ctHits]

    return { filenameHits: fnHits, contentHits: ctHits, flatHits: combined }
  }, [results, filterKind])

  // Clamp activeIndex when filtered list shrinks
  useEffect(() => {
    if (activeIndex >= flatHits.length) {
      setActiveIndex(flatHits.length > 0 ? flatHits.length - 1 : 0)
    }
  }, [activeIndex, flatHits.length])

  const selectedHit = flatHits[activeIndex] ?? null

  // Keep active row visible when navigating with keyboard
  useEffect(() => {
    if (!open || !listRef.current || !selectedHit) return
    const row = listRef.current.querySelector(`[data-hit-index="${activeIndex}"]`) as HTMLElement | null
    row?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, open, selectedHit])

  // Load surrounding context lines for bottom live preview pane (cached per open modal)
  useEffect(() => {
    if (!open || !selectedHit) {
      setPreviewLines(null)
      setPreviewLoading(false)
      return
    }
    const cached = fileCacheRef.current.get(selectedHit.filePath)
    if (cached) {
      setPreviewLines(cached)
      setPreviewLoading(false)
      return
    }

    let cancelled = false
    setPreviewLoading(true)
    void (async () => {
      try {
        const res = await window.markoraApi.document.readFilePreview(selectedHit.filePath)
        if (cancelled) return
        let rawText: string | null = null
        if (res.kind === 'markdown') {
          if (res.content) {
            rawText = res.content
          } else {
            const doc = await window.markoraApi.document.readFile(selectedHit.filePath)
            if (cancelled) return
            rawText = doc.content
          }
        } else if (res.kind === 'text') {
          rawText = res.content || ''
        }
        if (rawText !== null) {
          const lines = rawText.split(/\r?\n/)
          fileCacheRef.current.set(selectedHit.filePath, lines)
          setPreviewLines(lines)
        } else {
          setPreviewLines(null)
        }
      } catch {
        if (!cancelled) setPreviewLines(null)
      } finally {
        if (!cancelled) setPreviewLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [open, selectedHit])

  const previewWindow = useMemo(() => {
    if (!previewLines || !selectedHit) return []
    const targetLine = selectedHit.line || 1
    const startIdx = Math.max(0, targetLine - 4)
    const endIdx = Math.min(previewLines.length, startIdx + 9)
    const rows: Array<{ lineNum: number; text: string; isTarget: boolean }> = []
    for (let i = startIdx; i < endIdx; i++) {
      rows.push({
        lineNum: i + 1,
        text: previewLines[i],
        isTarget: selectedHit.kind === 'content' && i + 1 === targetLine
      })
    }
    return rows
  }, [previewLines, selectedHit])

  const scopeProjects = useMemo(() => {
    if (workspaceFolders.length > 0) return workspaceFolders.map(projectLabelFromPath)
    return openFilePaths.length > 0 ? [isZh ? `${openFilePaths.length} 个已打开文档` : `${openFilePaths.length} open files`] : []
  }, [isZh, openFilePaths.length, workspaceFolders])

  if (!open) return null

  const confirmHit = (hit: FlatSearchHit): void => {
    onSelectMatch(hit.filePath, hit.kind === 'content' ? hit.line : undefined)
    onClose()
  }

  return (
    <div
      className="modal-backdrop global-search-backdrop"
      data-testid="global-search-backdrop"
      onClick={onClose}
    >
      <div
        className="global-search-modal"
        data-testid="global-search-modal"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onClose()
            return
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            if (flatHits.length > 0) {
              setActiveIndex((i) => Math.min(flatHits.length - 1, i + 1))
            }
            return
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault()
            if (flatHits.length > 0) {
              setActiveIndex((i) => Math.max(0, i - 1))
            }
            return
          }
          if (e.key === 'Enter' && selectedHit) {
            e.preventDefault()
            confirmHit(selectedHit)
          }
        }}
      >
        <div className="global-search-header">
          <div className="global-search-input-bar">
            <Search size={16} className="global-search-input-icon" />
            <input
              ref={inputRef}
              type="text"
              data-testid="global-search-input"
              placeholder={
                isZh
                  ? '全局搜索所有打开项目的文档文件名与正文内容…'
                  : 'Search filenames and document text across all open projects…'
              }
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="global-search-clear-btn"
                title={isZh ? '清空' : 'Clear'}
                onClick={() => {
                  setQuery('')
                  inputRef.current?.focus()
                }}
              >
                <X size={13} />
              </button>
            )}
            <div className="global-search-options">
              <button
                type="button"
                className={`search-opt-btn${caseSensitive ? ' active' : ''}`}
                title={isZh ? '区分大小写' : 'Match Case'}
                onClick={() => setCaseSensitive((v) => !v)}
              >
                Aa
              </button>
              <button
                type="button"
                className={`search-opt-btn${wholeWord ? ' active' : ''}`}
                title={isZh ? '全词匹配' : 'Whole Word'}
                onClick={() => setWholeWord((v) => !v)}
              >
                W
              </button>
              <button
                type="button"
                className={`search-opt-btn${useRegexp ? ' active' : ''}`}
                title={isZh ? '正则表达式' : 'Regular Expression'}
                onClick={() => setUseRegexp((v) => !v)}
              >
                .*
              </button>
            </div>
          </div>

          <div className="global-search-toolbar">
            <div className="global-search-filters">
              <button
                type="button"
                className={`global-search-pill${filterKind === 'all' ? ' active' : ''}`}
                data-testid="global-search-filter-all"
                onClick={() => {
                  setFilterKind('all')
                  setActiveIndex(0)
                }}
              >
                {isZh ? '全部' : 'All'}
                <span className="global-search-pill-count">{filenameHits.length + contentHits.length}</span>
              </button>
              <button
                type="button"
                className={`global-search-pill${filterKind === 'filename' ? ' active' : ''}`}
                data-testid="global-search-filter-filename"
                onClick={() => {
                  setFilterKind('filename')
                  setActiveIndex(0)
                }}
              >
                {isZh ? '文件名' : 'Filenames'}
                <span className="global-search-pill-count">{filenameHits.length}</span>
              </button>
              <button
                type="button"
                className={`global-search-pill${filterKind === 'content' ? ' active' : ''}`}
                data-testid="global-search-filter-content"
                onClick={() => {
                  setFilterKind('content')
                  setActiveIndex(0)
                }}
              >
                {isZh ? '正文内容' : 'Content'}
                <span className="global-search-pill-count">{contentHits.length}</span>
              </button>
            </div>

            <div className="global-search-scope-tags" title={workspaceFolders.join('\n')}>
              <span className="global-search-scope-label">{isZh ? '范围：' : 'Scope:'}</span>
              {scopeProjects.length > 0 ? (
                scopeProjects.slice(0, 4).map((name) => (
                  <span key={name} className="search-project-badge">
                    {name}
                  </span>
                ))
              ) : (
                <span className="global-search-scope-empty">{isZh ? '未打开项目' : 'No project'}</span>
              )}
              {scopeProjects.length > 4 && (
                <span className="search-project-badge">+{scopeProjects.length - 4}</span>
              )}
            </div>
          </div>
        </div>

        <div className="global-search-results" ref={listRef} data-testid="global-search-results">
          {!query.trim() ? (
            <div className="global-search-empty">
              {isZh
                ? '输入关键字，即时检索所有已打开项目的文档文件名与正文内容'
                : 'Type to search filenames and text content across all open projects'}
            </div>
          ) : searching ? (
            <div className="global-search-empty">{isZh ? '正在搜索全部项目…' : 'Searching across projects…'}</div>
          ) : flatHits.length === 0 ? (
            <div className="global-search-empty">
              {isZh ? `未找到与 “${query}” 匹配的文件或文本` : `No matching files or content for "${query}"`}
            </div>
          ) : (
            flatHits.map((hit, idx) => {
              const prev = idx > 0 ? flatHits[idx - 1] : null
              const showGroupHeader = !prev || prev.kind !== hit.kind
              const isSelected = idx === activeIndex
              return (
                <React.Fragment key={hit.id}>
                  {showGroupHeader && (
                    <div className="global-search-group-header">
                      {hit.kind === 'filename'
                        ? isZh
                          ? `匹配文件名 (${filenameHits.length})`
                          : `Matching Filenames (${filenameHits.length})`
                        : isZh
                          ? `文档内容命中 (${contentHits.length})`
                          : `Content Matches (${contentHits.length})`}
                    </div>
                  )}
                  <div
                    className={`global-search-item${isSelected ? ' active' : ''}`}
                    data-testid={hit.kind === 'filename' ? 'global-search-filename-item' : 'global-search-content-item'}
                    data-hit-index={idx}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => confirmHit(hit)}
                  >
                    {hit.kind === 'filename' ? (
                      <>
                        <FileText size={14} className="global-search-item-icon is-file" />
                        <span className="global-search-item-primary">
                          {renderHighlightedText(hit.fileName, query, { caseSensitive, useRegexp })}
                        </span>
                        <span className="global-search-item-path">{hit.filePath}</span>
                        {hit.projectName && (
                          <span className="search-project-badge" data-testid="global-search-project-badge">
                            {hit.projectName}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="global-search-line-badge">L{hit.line}</span>
                        <span className="global-search-item-snippet">
                          {renderHighlightedText(hit.lineText || '', query, {
                            caseSensitive,
                            wholeWord,
                            useRegexp
                          })}
                        </span>
                        <span className="global-search-item-file">{hit.fileName}</span>
                        {hit.projectName && (
                          <span className="search-project-badge" data-testid="global-search-project-badge">
                            {hit.projectName}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </React.Fragment>
              )
            })
          )}
        </div>

        {selectedHit && (
          <div className="global-search-preview" data-testid="global-search-preview">
            <div className="global-search-preview-header">
              <span className="global-search-preview-path" title={selectedHit.filePath}>
                {selectedHit.projectName && (
                  <span className="search-project-badge">{selectedHit.projectName}</span>
                )}
                <span>{selectedHit.filePath}</span>
                {selectedHit.line && (
                  <span className="global-search-preview-line-tag">
                    {isZh ? `第 ${selectedHit.line} 行` : `Line ${selectedHit.line}`}
                  </span>
                )}
              </span>
              <button
                type="button"
                className="global-search-open-btn"
                onClick={() => confirmHit(selectedHit)}
              >
                {isZh ? '跳转打开' : 'Open'}
              </button>
            </div>
            <div className="global-search-preview-body">
              {previewLoading ? (
                <div className="global-search-preview-empty">{isZh ? '加载预览…' : 'Loading preview…'}</div>
              ) : previewWindow.length > 0 ? (
                previewWindow.map((row) => (
                  <div
                    key={row.lineNum}
                    className={`global-search-preview-row${row.isTarget ? ' is-target-line' : ''}`}
                  >
                    <span className="global-search-preview-lineno">{row.lineNum}</span>
                    <span className="global-search-preview-code">
                      {row.text
                        ? renderHighlightedText(row.text, query, {
                            caseSensitive,
                            wholeWord,
                            useRegexp
                          })
                        : ' '}
                    </span>
                  </div>
                ))
              ) : (
                <div className="global-search-preview-empty">
                  {isZh ? '该文件不支持文本行预览，回车或点击可直接打开' : 'Preview unavailable — press Enter to open'}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="global-search-footer">
          <span>{isZh ? '↑↓ 切换命中 · Enter 跳转打开 · Esc 关闭' : '↑↓ Navigate · Enter Open · Esc Close'}</span>
          {query.trim() && !searching && (
            <span>
              {isZh
                ? `共 ${filenameHits.length} 个文件命中，${contentHits.length} 处正文命中`
                : `${filenameHits.length} file hits, ${contentHits.length} content hits`}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
