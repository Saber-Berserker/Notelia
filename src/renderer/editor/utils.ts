import type { Node as PMNode } from 'prosemirror-model'
import type { Selection } from 'prosemirror-state'
import type { OutlineItem, WordCountStats } from '@shared/types'
import { slugifyHeading } from './markdown/parser'

export function extractOutline(doc: PMNode, maxLevel = 6): OutlineItem[] {
  const items: OutlineItem[] = []
  const slugCount = new Map<string, number>()

  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      const level = Number(node.attrs.level || 1)
      if (level <= maxLevel) {
        const text = node.textContent.trim() || '(Untitled Heading)'
        const base = slugifyHeading(text)
        const count = slugCount.get(base) || 0
        slugCount.set(base, count + 1)
        const slug = count === 0 ? base : `${base}-${count}`
        items.push({
          id: `h-${pos}-${slug}`,
          level,
          text,
          pos,
          slug
        })
      }
    }
  })

  return items
}

export function countWordsInString(text: string): number {
  if (!text) return 0
  // Count CJK characters individually + Latin/numeric word tokens
  const cjk = text.match(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/g) || []
  const nonCjk = text.replace(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/g, ' ')
  const latin = nonCjk.match(/[A-Za-z0-9_'-]+/g) || []
  return cjk.length + latin.length
}

export function computeWordCount(doc: PMNode, selection?: Selection, wpm = 240): WordCountStats {
  const fullText = doc.textBetween(0, doc.content.size, '\n', '\n')
  const words = countWordsInString(fullText)
  const characters = fullText.length
  const charactersNoSpaces = fullText.replace(/\s/g, '').length
  const lines = fullText ? fullText.split('\n').length : 1
  const minutes = Math.max(1, Math.ceil(words / Math.max(60, wpm)))

  let selectionWords = 0
  let selectionCharacters = 0
  if (selection && !selection.empty) {
    const selText = doc.textBetween(selection.from, selection.to, '\n', '\n')
    selectionWords = countWordsInString(selText)
    selectionCharacters = selText.length
  }

  return {
    words,
    characters,
    charactersNoSpaces,
    lines,
    minutes,
    selectionWords,
    selectionCharacters
  }
}

export function extractAllImageSources(doc: PMNode): string[] {
  const srcs: string[] = []
  doc.descendants((node) => {
    if (node.type.name === 'image' && node.attrs.src) {
      srcs.push(String(node.attrs.src))
    }
  })
  return Array.from(new Set(srcs))
}
