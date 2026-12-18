import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkFrontmatter from 'remark-frontmatter'
import remarkMath from 'remark-math'
import type { Mark, Node as PMNode } from 'prosemirror-model'
import { markoraSchema, type AlertKind, type DiagramKind } from '../schema'
import { replaceEmojiShortcodes } from '../emojiMap'

export interface MarkdownParseOptions {
  enableInlineMath?: boolean
  legacyInlineMathParse?: boolean
  enableCodeBlockMath?: boolean
  enableSubscript?: boolean
  enableSuperscript?: boolean
  enableHighlight?: boolean
  enableDiagram?: boolean
  enableAlert?: boolean
  enableEmoji?: boolean
  remapUnicodePunctuation?: boolean
}

interface MdastNode {
  type: string
  value?: string
  depth?: number
  ordered?: boolean
  start?: number | null
  checked?: boolean | null
  lang?: string | null
  meta?: string | null
  url?: string
  title?: string | null
  alt?: string | null
  identifier?: string
  label?: string
  align?: Array<'left' | 'center' | 'right' | null>
  position?: {
    start?: { line?: number; column?: number; offset?: number }
    end?: { line?: number; column?: number; offset?: number }
  }
  children?: MdastNode[]
}

const ALERT_MARKER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(?:\n([\s\S]*))?$/i

export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-') || 'section'
}

export function extractYamlMetadata(markdown: string): { rootUrl?: string; copyImagesTo?: string; raw?: string } {
  const m = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!m) return {}
  const raw = m[1]
  const rootMatch = raw.match(/^\s*typora-root-url\s*:\s*(.+)$/m)
  const copyMatch = raw.match(/^\s*typora-copy-images-to\s*:\s*(.+)$/m)
  const stripQuotes = (v?: string): string | undefined => v?.trim().replace(/^["']|["']$/g, '')
  return {
    raw,
    rootUrl: stripQuotes(rootMatch?.[1]),
    copyImagesTo: stripQuotes(copyMatch?.[1])
  }
}

function preprocessMarkdown(src: string, opts: MarkdownParseOptions): string {
  let out = src.replace(/\r\n/g, '\n')
  if (opts.remapUnicodePunctuation) {
    out = out.replace(/^》\s+/gm, '> ')
  }
  return out
}

function parseExtendedInlineText(text: string, activeMarks: readonly Mark[], opts: MarkdownParseOptions): PMNode[] {
  const out: PMNode[] = []
  let i = 0
  let plainBuf = ''

  const flushPlain = (): void => {
    if (!plainBuf) return
    const finalTxt = opts.enableEmoji ? replaceEmojiShortcodes(plainBuf) : plainBuf
    if (finalTxt) out.push(markoraSchema.text(finalTxt, activeMarks))
    plainBuf = ''
  }

  while (i < text.length) {
    // Escaped chars
    if (text[i] === '\\' && i + 1 < text.length && /[=~^$\\]/.test(text[i + 1])) {
      plainBuf += text[i + 1]
      i += 2
      continue
    }

    // ==highlight==
    if (opts.enableHighlight !== false && text.startsWith('==', i)) {
      const end = text.indexOf('==', i + 2)
      if (end > i + 2) {
        flushPlain()
        const inner = text.slice(i + 2, end)
        out.push(...parseExtendedInlineText(inner, [...activeMarks, markoraSchema.marks.highlight.create()], opts))
        i = end + 2
        continue
      }
    }

    // ^superscript^
    if (opts.enableSuperscript !== false && text[i] === '^' && text[i + 1] !== '^') {
      const end = text.indexOf('^', i + 1)
      if (end > i + 1 && !/\s/.test(text.slice(i + 1, end))) {
        flushPlain()
        const inner = text.slice(i + 1, end)
        out.push(...parseExtendedInlineText(inner, [...activeMarks, markoraSchema.marks.superscript.create()], opts))
        i = end + 1
        continue
      }
    }

    // ~subscript~ (single tilde, not ~~strike~~)
    if (opts.enableSubscript !== false && text[i] === '~' && text[i + 1] !== '~' && text[i - 1] !== '~') {
      const end = text.indexOf('~', i + 1)
      if (end > i + 1 && text[end + 1] !== '~' && !/\s/.test(text.slice(i + 1, end))) {
        flushPlain()
        const inner = text.slice(i + 1, end)
        out.push(...parseExtendedInlineText(inner, [...activeMarks, markoraSchema.marks.subscript.create()], opts))
        i = end + 1
        continue
      }
    }

    // Legacy inline math fallback ($...$) when remark-math skipped spaces
    if (opts.enableInlineMath !== false && opts.legacyInlineMathParse && text[i] === '$' && text[i + 1] !== '$') {
      const end = text.indexOf('$', i + 1)
      if (end > i + 1 && text[end - 1] !== '\\') {
        flushPlain()
        out.push(markoraSchema.nodes.inline_math.create({ content: text.slice(i + 1, end) }))
        i = end + 1
        continue
      }
    }

    plainBuf += text[i]
    i += 1
  }

  flushPlain()
  return out
}

function parseHtmlImageTag(rawHtml: string): PMNode | null {
  const trimmed = rawHtml.trim()
  let wrapperAlign: 'left' | 'center' | 'right' | null = null
  let inner = trimmed

  // Support Typora/GitHub aligned wrappers: <p align="center"><img ... /></p> or <div align="center"><img ... /></div>
  const wrapMatch = trimmed.match(
    /^<(?:p|div)\s+([^>]*?)>\s*(<img\s+[^>]+?\/?>)\s*<\/(?:p|div)>$/i
  )
  if (wrapMatch) {
    const wrapAttrs = wrapMatch[1]
    const alignAttr = wrapAttrs.match(/align\s*=\s*(?:"(left|center|right)"|'(left|center|right)'|(left|center|right))/i)
    const textAlignStyle = wrapAttrs.match(/text-align\s*:\s*(left|center|right)/i)
    const rawAlign = (alignAttr?.[1] || alignAttr?.[2] || alignAttr?.[3] || textAlignStyle?.[1] || '').toLowerCase()
    if (rawAlign === 'left' || rawAlign === 'center' || rawAlign === 'right') {
      wrapperAlign = rawAlign
    }
    inner = wrapMatch[2]
  }

  const m = inner.match(/^<img\s+([^>]+?)\/?>$/i)
  if (!m) return null
  const attrStr = m[1]
  const getAttr = (name: string): string => {
    const am = attrStr.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
    const raw = am ? am[1] ?? am[2] ?? am[3] ?? '' : ''
    return raw.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  }
  const src = getAttr('src')
  if (!src) return null
  const alt = getAttr('alt')
  const title = getAttr('title')
  const style = getAttr('style')
  const imgAlignRaw = getAttr('align').toLowerCase()
  let align: 'left' | 'center' | 'right' | null = wrapperAlign
  if (!align && (imgAlignRaw === 'left' || imgAlignRaw === 'center' || imgAlignRaw === 'right')) {
    align = imgAlignRaw
  }
  if (!align && /margin\s*:\s*(?:0\s+auto|auto)/i.test(style)) {
    align = 'center'
  }
  const zoomMatch = style.match(/zoom\s*:\s*(\d+)%?/i)
  const zoom = zoomMatch ? parseInt(zoomMatch[1], 10) : null
  return markoraSchema.nodes.image.create({ src, alt, title, zoom, align, syntax: 'html' })
}

function convertInlineNodes(
  children: MdastNode[] | undefined,
  activeMarks: readonly Mark[],
  opts: MarkdownParseOptions,
  rawSource = ''
): PMNode[] {
  if (!children || children.length === 0) return []
  const out: PMNode[] = []

  for (let idx = 0; idx < children.length; idx++) {
    const child = children[idx]
    switch (child.type) {
      case 'text':
        out.push(...parseExtendedInlineText(child.value || '', activeMarks, opts))
        break
      case 'strong':
        out.push(...convertInlineNodes(child.children, [...activeMarks, markoraSchema.marks.strong.create()], opts, rawSource))
        break
      case 'emphasis':
        out.push(...convertInlineNodes(child.children, [...activeMarks, markoraSchema.marks.em.create()], opts, rawSource))
        break
      case 'delete':
        out.push(...convertInlineNodes(child.children, [...activeMarks, markoraSchema.marks.strike.create()], opts, rawSource))
        break
      case 'inlineCode':
        if (child.value) {
          out.push(markoraSchema.text(child.value, [...activeMarks, markoraSchema.marks.code.create()]))
        }
        break
      case 'inlineMath': {
        const val = child.value || ''
        const startOff = child.position?.start?.offset
        const endOff = child.position?.end?.offset
        const rawSlice =
          rawSource && typeof startOff === 'number' && typeof endOff === 'number'
            ? rawSource.slice(startOff, endOff)
            : `$${val}$`
        const innerRaw = rawSlice.startsWith('$') && rawSlice.endsWith('$') ? rawSlice.slice(1, -1) : val
        const violatesPandocStrict = !opts.legacyInlineMathParse && (/^\s/.test(innerRaw) || /\s$/.test(innerRaw))
        if (opts.enableInlineMath !== false && !violatesPandocStrict) {
          out.push(markoraSchema.nodes.inline_math.create({ content: val }))
        } else {
          out.push(markoraSchema.text(rawSlice, activeMarks))
        }
        break
      }
      case 'link': {
        const mark = markoraSchema.marks.link.create({
          href: child.url || '',
          title: child.title || ''
        })
        out.push(...convertInlineNodes(child.children, [...activeMarks, mark], opts, rawSource))
        break
      }
      case 'image':
        out.push(
          markoraSchema.nodes.image.create({
            src: child.url || '',
            alt: child.alt || '',
            title: child.title || '',
            zoom: null,
            syntax: 'markdown'
          })
        )
        break
      case 'break':
        out.push(markoraSchema.nodes.hard_break.create())
        break
      case 'footnoteReference':
        out.push(markoraSchema.nodes.footnote_ref.create({ label: child.label || child.identifier || '1' }))
        break
      case 'html': {
        const val = (child.value || '').trim()
        if (/^<u>$/i.test(val)) {
          // Consume until </u>
          const inner: MdastNode[] = []
          let j = idx + 1
          let closed = false
          while (j < children.length) {
            if (children[j].type === 'html' && /^<\/u>$/i.test((children[j].value || '').trim())) {
              closed = true
              break
            }
            inner.push(children[j])
            j += 1
          }
          if (closed) {
            out.push(...convertInlineNodes(inner, [...activeMarks, markoraSchema.marks.underline.create()], opts, rawSource))
            idx = j
            break
          }
        }
        if (opts.enableHighlight !== false && /^<mark(?:\s[^>]*)?>$/i.test(val)) {
          // Consume until </mark> (GitHub-compatible HTML highlight tag)
          const inner: MdastNode[] = []
          let j = idx + 1
          let closed = false
          while (j < children.length) {
            if (children[j].type === 'html' && /^<\/mark>$/i.test((children[j].value || '').trim())) {
              closed = true
              break
            }
            inner.push(children[j])
            j += 1
          }
          if (closed) {
            out.push(...convertInlineNodes(inner, [...activeMarks, markoraSchema.marks.highlight.create()], opts, rawSource))
            idx = j
            break
          }
        }
        const imgNode = parseHtmlImageTag(val)
        if (imgNode) {
          out.push(imgNode)
        } else if (/^<br\s*\/?>$/i.test(val)) {
          out.push(markoraSchema.nodes.hard_break.create())
        } else if (val) {
          out.push(markoraSchema.text(val, activeMarks))
        }
        break
      }
      default:
        if (child.children) {
          out.push(...convertInlineNodes(child.children, activeMarks, opts, rawSource))
        } else if (child.value) {
          out.push(markoraSchema.text(child.value, activeMarks))
        }
        break
    }
  }

  return out
}

function makeParagraph(inlines: PMNode[]): PMNode {
  return markoraSchema.nodes.paragraph.create(null, inlines)
}

function detectGitHubAlert(blockquoteNode: MdastNode): { alertType: AlertKind; bodyBlocks: MdastNode[] } | null {
  const first = blockquoteNode.children?.[0]
  if (!first || first.type !== 'paragraph' || !first.children || first.children.length === 0) return null
  const firstInline = first.children[0]
  if (firstInline.type !== 'text' || !firstInline.value) return null
  const m = firstInline.value.match(ALERT_MARKER_RE)
  if (!m) return null

  const alertType = m[1].toLowerCase() as AlertKind
  const restOfFirstText = m[2] ?? ''
  const nextFirstInlines: MdastNode[] = []
  if (restOfFirstText) {
    nextFirstInlines.push({ type: 'text', value: restOfFirstText })
  }
  if (first.children.length > 1) {
    // Skip leading break right after [!NOTE]\n
    const tail = first.children.slice(1)
    if (!restOfFirstText && tail[0]?.type === 'break') {
      nextFirstInlines.push(...tail.slice(1))
    } else {
      nextFirstInlines.push(...tail)
    }
  }
  const restBlocks = (blockquoteNode.children || []).slice(1)
  const bodyBlocks: MdastNode[] =
    nextFirstInlines.length > 0 ? [{ type: 'paragraph', children: nextFirstInlines }, ...restBlocks] : restBlocks
  if (bodyBlocks.length === 0) {
    bodyBlocks.push({ type: 'paragraph', children: [] })
  }
  return { alertType, bodyBlocks }
}

function convertBlockNodes(
  nodes: MdastNode[] | undefined,
  opts: MarkdownParseOptions,
  rawSource = '',
  isTopLevel = false,
  rawLines?: string[]
): PMNode[] {
  if (!nodes || nodes.length === 0) return []
  const result: PMNode[] = []
  const lines = isTopLevel && rawSource ? rawLines || rawSource.split('\n') : undefined

  for (const node of nodes) {
    switch (node.type) {
      case 'yaml':
        result.push(markoraSchema.nodes.yaml_front_matter.create({ content: node.value || '' }))
        break

      case 'paragraph': {
        if (
          node.children?.length === 1 &&
          node.children[0].type === 'text' &&
          /^\s*\[toc\]\s*$/i.test(node.children[0].value || '')
        ) {
          result.push(markoraSchema.nodes.toc_block.create())
          break
        }
        const inlines = convertInlineNodes(node.children, [], opts, rawSource)
        // Preserve intentional leading spaces/tabs on top-level paragraphs (since codeIndented is disabled)
        if (
          isTopLevel &&
          lines &&
          node.position?.start?.line &&
          !(inlines.length === 1 && inlines[0].type === markoraSchema.nodes.image)
        ) {
          const rawLine = lines[node.position.start.line - 1] || ''
          const leadMatch = rawLine.match(/^([ \t]+)/)
          if (leadMatch) {
            const firstText = inlines[0]?.isText ? inlines[0].text || '' : ''
            if (!firstText.startsWith(leadMatch[1])) {
              inlines.unshift(markoraSchema.text(leadMatch[1]))
            }
          }
        }
        result.push(makeParagraph(inlines))
        break
      }

      case 'heading': {
        const level = Math.max(1, Math.min(6, node.depth || 1))
        const inlines = convertInlineNodes(node.children, [], opts, rawSource)
        const text = inlines.map((n) => n.textContent).join('')
        result.push(markoraSchema.nodes.heading.create({ level, id: slugifyHeading(text) }, inlines))
        break
      }

      case 'blockquote': {
        if (opts.enableAlert !== false) {
          const alert = detectGitHubAlert(node)
          if (alert) {
            const alertBody = convertBlockNodes(alert.bodyBlocks, opts, rawSource)
            result.push(
              markoraSchema.nodes.alert_block.create(
                { alertType: alert.alertType },
                alertBody.length > 0 ? alertBody : [makeParagraph([])]
              )
            )
            break
          }
        }
        const inner = convertBlockNodes(node.children, opts, rawSource)
        result.push(markoraSchema.nodes.blockquote.create(null, inner.length > 0 ? inner : [makeParagraph([])]))
        break
      }

      case 'list': {
        const rawItems = node.children || []
        const isTaskList = !node.ordered && rawItems.length > 0 && rawItems.some((item) => typeof item.checked === 'boolean')
        if (isTaskList) {
          const items = rawItems.map((item) => {
            const blocks = convertBlockNodes(item.children, opts, rawSource)
            const ensured = ensureStartsWithParagraph(blocks)
            return markoraSchema.nodes.task_item.create({ checked: Boolean(item.checked) }, ensured)
          })
          result.push(markoraSchema.nodes.task_list.create(null, items))
        } else {
          const items = rawItems.map((item) => {
            const blocks = convertBlockNodes(item.children, opts, rawSource)
            const ensured = ensureStartsWithParagraph(blocks)
            return markoraSchema.nodes.list_item.create(null, ensured)
          })
          if (node.ordered) {
            result.push(markoraSchema.nodes.ordered_list.create({ order: node.start || 1 }, items))
          } else {
            result.push(markoraSchema.nodes.bullet_list.create(null, items))
          }
        }
        break
      }

      case 'code': {
        const lang = (node.lang || '').trim().toLowerCase()
        const codeText = node.value || ''
        if (opts.enableCodeBlockMath !== false && (lang === 'math' || lang === 'tex' || lang === 'latex')) {
          result.push(markoraSchema.nodes.math_block.create({ content: codeText }))
          break
        }
        if (opts.enableDiagram !== false && (lang === 'mermaid' || lang === 'flow' || lang === 'flowchart' || lang === 'sequence')) {
          const kind: DiagramKind = lang === 'flowchart' ? 'flow' : (lang as DiagramKind)
          result.push(markoraSchema.nodes.diagram_block.create({ kind, content: codeText }))
          break
        }
        result.push(
          markoraSchema.nodes.code_block.create(
            { language: node.lang || '' },
            codeText ? [markoraSchema.text(codeText)] : []
          )
        )
        break
      }

      case 'math':
        result.push(markoraSchema.nodes.math_block.create({ content: node.value || '' }))
        break

      case 'table': {
        const aligns = node.align || []
        const rows = (node.children || []).map((row, rowIdx) => {
          const cellType = rowIdx === 0 ? markoraSchema.nodes.table_header : markoraSchema.nodes.table_cell
          const cells = (row.children || []).map((cell, colIdx) => {
            const inlines = convertInlineNodes(cell.children, [], opts, rawSource)
            return cellType.create({ align: aligns[colIdx] || null }, [makeParagraph(inlines)])
          })
          return markoraSchema.nodes.table_row.create(null, cells)
        })
        if (rows.length > 0) {
          result.push(markoraSchema.nodes.table.create(null, rows))
        }
        break
      }

      case 'thematicBreak':
        result.push(markoraSchema.nodes.horizontal_rule.create())
        break

      case 'footnoteDefinition': {
        const firstPara = node.children?.[0]
        const inlines =
          firstPara && firstPara.type === 'paragraph'
            ? convertInlineNodes(firstPara.children, [], opts, rawSource)
            : node.children?.flatMap((c) => convertInlineNodes(c.children, [], opts, rawSource)) || []
        result.push(
          markoraSchema.nodes.footnote_def.create({ label: node.label || node.identifier || '1' }, inlines)
        )
        break
      }

      case 'html': {
        const val = (node.value || '').trim()
        const imgNode = parseHtmlImageTag(val)
        if (imgNode) {
          result.push(makeParagraph([imgNode]))
        } else if (val) {
          result.push(markoraSchema.nodes.html_block.create({ content: val }))
        }
        break
      }

      default:
        if (node.children) {
          result.push(...convertBlockNodes(node.children, opts, rawSource))
        }
        break
    }
  }

  return result
}

function ensureStartsWithParagraph(blocks: PMNode[]): PMNode[] {
  if (blocks.length === 0) return [makeParagraph([])]
  if (blocks[0].type !== markoraSchema.nodes.paragraph) {
    return [makeParagraph([]), ...blocks]
  }
  return blocks
}

export interface ParsedBlockLineSpan {
  blockIndex: number
  nodePos: number
  nodeSize: number
  nodeType: string
  startLine: number
  endLine: number
}

export interface ParsedDocWithLineMap {
  doc: PMNode
  spans: ParsedBlockLineSpan[]
}

function remarkDisableIndentedCode(this: { data: () => { micromarkExtensions?: unknown[] } }): void {
  const data = this.data()
  const list = data.micromarkExtensions || (data.micromarkExtensions = [])
  list.push({ disable: { null: ['codeIndented'] } })
}

export function parseMarkdownToDocWithLineMap(markdown: string, opts: MarkdownParseOptions = {}): ParsedDocWithLineMap {
  const preprocessed = preprocessMarkdown(markdown || '', opts)
  const rawLines = preprocessed.split('\n')
  const processor = unified()
    .use(remarkParse)
    .use(remarkDisableIndentedCode)
    .use(remarkGfm)
    .use(remarkFrontmatter, ['yaml'])
    .use(remarkMath)

  const tree = processor.parse(preprocessed) as unknown as MdastNode
  const topChildren = tree.children || []

  const rawEntries: Array<{ node: PMNode; startLine: number; endLine: number }> = []
  for (const child of topChildren) {
    const converted = convertBlockNodes([child], opts, preprocessed, true, rawLines)
    const startLine = Math.max(1, child.position?.start?.line ?? 1)
    const endLine = Math.max(startLine, child.position?.end?.line ?? startLine)
    for (const pmNode of converted) {
      rawEntries.push({ node: pmNode, startLine, endLine })
    }
  }

  // Ensure YAML front matter only appears at position 0 (schema constraint)
  const entries: Array<{ node: PMNode; startLine: number; endLine: number }> = []
  let yamlEntry: { node: PMNode; startLine: number; endLine: number } | null = null
  for (const entry of rawEntries) {
    if (entry.node.type === markoraSchema.nodes.yaml_front_matter && !yamlEntry && entries.length === 0) {
      yamlEntry = entry
    } else if (entry.node.type === markoraSchema.nodes.yaml_front_matter) {
      entries.push({
        node: markoraSchema.nodes.code_block.create(
          { language: 'yaml' },
          entry.node.attrs.content ? [markoraSchema.text(String(entry.node.attrs.content))] : []
        ),
        startLine: entry.startLine,
        endLine: entry.endLine
      })
    } else {
      entries.push(entry)
    }
  }

  if (entries.length === 0) {
    entries.push({ node: makeParagraph([]), startLine: 1, endLine: 1 })
  }

  const finalEntries = yamlEntry ? [yamlEntry, ...entries] : entries
  const doc = markoraSchema.nodes.doc.create(
    null,
    finalEntries.map((e) => e.node)
  )

  const spans: ParsedBlockLineSpan[] = []
  let offset = 0
  finalEntries.forEach((e, idx) => {
    spans.push({
      blockIndex: idx,
      nodePos: offset,
      nodeSize: e.node.nodeSize,
      nodeType: e.node.type.name,
      startLine: e.startLine,
      endLine: e.endLine
    })
    offset += e.node.nodeSize
  })

  return { doc, spans }
}

export function parseMarkdownToDoc(markdown: string, opts: MarkdownParseOptions = {}): PMNode {
  return parseMarkdownToDocWithLineMap(markdown, opts).doc
}
