import React from 'react'

export interface HighlightOptions {
  caseSensitive?: boolean
  wholeWord?: boolean
  useRegexp?: boolean
}

/**
 * Splits `text` into React nodes with matched segments wrapped in `<mark className="search-hl-mark">`.
 * Gracefully falls back to plain text on invalid regex or zero-length matches.
 */
export function renderHighlightedText(
  text: string,
  query: string,
  opts: HighlightOptions = {}
): React.ReactNode {
  const q = query.trim()
  if (!q || !text) return text

  let regex: RegExp
  try {
    const pattern = opts.useRegexp ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const wrapped = opts.wholeWord ? `\\b${pattern}\\b` : pattern
    regex = new RegExp(wrapped, opts.caseSensitive ? 'g' : 'gi')
  } catch {
    return text
  }

  const parts: React.ReactNode[] = []
  let lastIndex = 0
  let matchCount = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(text)) !== null && matchCount < 40) {
    if (match[0].length === 0) {
      regex.lastIndex += 1
      continue
    }
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index))
    }
    parts.push(
      <mark key={`${match.index}-${matchCount}`} className="search-hl-mark">
        {match[0]}
      </mark>
    )
    lastIndex = match.index + match[0].length
    matchCount += 1
  }

  if (parts.length === 0) return text
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex))
  }
  return <>{parts}</>
}
