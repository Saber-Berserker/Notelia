import type { DiagramKind } from '../schema'

let mermaidPromise: Promise<typeof import('mermaid')['default']> | null = null
let mermaidInitializedTheme: string | null = null
let diagramSeq = 0

async function loadMermaid(): Promise<typeof import('mermaid')['default']> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then((mod) => mod.default)
  }
  return mermaidPromise
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Clean-room Flowchart.js DSL renderer supporting Typora's ```flow / ```flowchart syntax:
 *   st=>start: Start
 *   op=>operation: Do Work
 *   cond=>condition: Yes or No?
 *   e=>end: End
 *   st->op->cond
 *   cond(yes)->e
 *   cond(no)->op
 */
export function renderFlowchartDslToSvg(code: string, isDark: boolean): string {
  interface FlowNode {
    id: string
    type: string
    label: string
    col: number
    row: number
  }
  interface FlowEdge {
    from: string
    to: string
    label: string
  }

  const nodes = new Map<string, FlowNode>()
  const edges: FlowEdge[] = []
  const order: string[] = []

  for (const rawLine of code.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('//') || line.startsWith('#')) continue
    const defMatch = line.match(/^([a-zA-Z0-9_]+)\s*=>\s*([a-zA-Z]+)\s*:\s*(.+)$/)
    if (defMatch) {
      const [, id, type, label] = defMatch
      if (!nodes.has(id)) order.push(id)
      nodes.set(id, { id, type: type.toLowerCase(), label: label.split('|')[0].trim(), col: 0, row: 0 })
      continue
    }
    if (line.includes('->')) {
      const parts = line.split('->').map((p) => p.trim()).filter(Boolean)
      for (let i = 0; i < parts.length - 1; i++) {
        const fromRaw = parts[i]
        const toRaw = parts[i + 1]
        const fm = fromRaw.match(/^([a-zA-Z0-9_]+)(?:\(([^)]*)\))?/)
        const tm = toRaw.match(/^([a-zA-Z0-9_]+)/)
        if (fm && tm) {
          edges.push({ from: fm[1], to: tm[1], label: fm[2] || '' })
          if (!nodes.has(fm[1])) {
            order.push(fm[1])
            nodes.set(fm[1], { id: fm[1], type: 'operation', label: fm[1], col: 0, row: 0 })
          }
          if (!nodes.has(tm[1])) {
            order.push(tm[1])
            nodes.set(tm[1], { id: tm[1], type: 'operation', label: tm[1], col: 0, row: 0 })
          }
        }
      }
    }
  }

  if (order.length === 0) {
    throw new Error('No flowchart nodes defined (expected syntax like `st=>start: Start`)')
  }

  // BFS layout
  const visited = new Set<string>()
  const queue: Array<{ id: string; row: number; col: number }> = [{ id: order[0], row: 0, col: 0 }]
  const occupied = new Set<string>()

  while (queue.length > 0) {
    const cur = queue.shift()!
    if (visited.has(cur.id)) continue
    visited.add(cur.id)
    let col = cur.col
    while (occupied.has(`${cur.row}:${col}`)) col += 1
    occupied.add(`${cur.row}:${col}`)
    const node = nodes.get(cur.id)!
    node.row = cur.row
    node.col = col
    const out = edges.filter((e) => e.from === cur.id)
    out.forEach((edge, idx) => {
      if (!visited.has(edge.to)) {
        queue.push({ id: edge.to, row: cur.row + 1, col: col + idx })
      }
    })
  }
  let extraRow = Math.max(0, ...Array.from(nodes.values()).map((n) => n.row)) + 1
  for (const id of order) {
    if (!visited.has(id)) {
      const node = nodes.get(id)!
      node.row = extraRow++
      node.col = 0
    }
  }

  const boxW = 160
  const boxH = 44
  const gapX = 210
  const gapY = 92
  const padX = 48
  const padY = 32

  const maxCol = Math.max(0, ...Array.from(nodes.values()).map((n) => n.col))
  const maxRow = Math.max(0, ...Array.from(nodes.values()).map((n) => n.row))
  const width = padX * 2 + (maxCol + 1) * gapX
  const height = padY * 2 + (maxRow + 1) * gapY

  const fg = isDark ? '#e2e8f0' : '#1f2328'
  const stroke = isDark ? '#6dc1e7' : '#3b82f6'
  const fill = isDark ? '#2b313a' : '#f8fafc'

  const centerOf = (id: string): { x: number; y: number } => {
    const n = nodes.get(id)!
    return { x: padX + n.col * gapX + boxW / 2, y: padY + n.row * gapY + boxH / 2 }
  }

  const edgeSvg = edges
    .map((e) => {
      const a = centerOf(e.from)
      const b = centerOf(e.to)
      const midX = (a.x + b.x) / 2
      const midY = (a.y + b.y) / 2
      let pathD: string
      if (b.y > a.y) {
        pathD = `M ${a.x} ${a.y + boxH / 2} C ${a.x} ${midY}, ${b.x} ${midY}, ${b.x} ${b.y - boxH / 2 - 4}`
      } else {
        const offsetX = Math.max(a.x, b.x) + boxW / 2 + 28
        pathD = `M ${a.x + boxW / 2} ${a.y} C ${offsetX} ${a.y}, ${offsetX} ${b.y}, ${b.x + boxW / 2 + 4} ${b.y}`
      }
      const labelEl = e.label
        ? `<text x="${midX + 6}" y="${midY - 4}" fill="${fg}" font-size="11" font-family="sans-serif">${escapeXml(e.label)}</text>`
        : ''
      return `<path d="${pathD}" fill="none" stroke="${stroke}" stroke-width="1.6" marker-end="url(#flow-arrow)" />${labelEl}`
    })
    .join('')

  const nodeSvg = order
    .map((id) => {
      const n = nodes.get(id)!
      const c = centerOf(id)
      const x = c.x - boxW / 2
      const y = c.y - boxH / 2
      let shape: string
      if (n.type === 'start' || n.type === 'end') {
        shape = `<rect x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="22" ry="22" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />`
      } else if (n.type === 'condition') {
        shape = `<polygon points="${c.x},${y - 8} ${x + boxW + 10},${c.y} ${c.x},${y + boxH + 8} ${x - 10},${c.y}" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />`
      } else if (n.type === 'inputoutput') {
        shape = `<polygon points="${x + 14},${y} ${x + boxW},${y} ${x + boxW - 14},${y + boxH} ${x},${y + boxH}" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />`
      } else {
        shape = `<rect x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="6" ry="6" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />`
      }
      return `${shape}<text x="${c.x}" y="${c.y + 4}" text-anchor="middle" fill="${fg}" font-size="12.5" font-family="sans-serif">${escapeXml(n.label)}</text>`
    })
    .join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs><marker id="flow-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="${stroke}" /></marker></defs>
    ${edgeSvg}${nodeSvg}
  </svg>`
}

/**
 * Clean-room js-sequence-diagrams DSL renderer supporting Typora's ```sequence syntax:
 *   Title: Sample Sequence
 *   Alice->Bob: Hello Bob
 *   Note right of Bob: Bob thinks
 *   Bob-->Alice: Hi Alice!
 */
export function renderSequenceDslToSvg(code: string, isDark: boolean): string {
  const participants: string[] = []
  const ensureP = (name: string): number => {
    const clean = name.trim()
    const idx = participants.indexOf(clean)
    if (idx >= 0) return idx
    participants.push(clean)
    return participants.length - 1
  }

  let title = ''
  type Step =
    | { kind: 'msg'; from: number; to: number; dashed: boolean; text: string }
    | { kind: 'note'; target: number; pos: 'left' | 'right' | 'over'; text: string }
  const steps: Step[] = []

  for (const rawLine of code.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) continue
    const titleMatch = line.match(/^title\s*:\s*(.+)$/i)
    if (titleMatch) {
      title = titleMatch[1].trim()
      continue
    }
    const partMatch = line.match(/^participant\s+(.+)$/i)
    if (partMatch) {
      ensureP(partMatch[1])
      continue
    }
    const noteMatch = line.match(/^note\s+(left of|right of|over)\s+([^:]+)\s*:\s*(.*)$/i)
    if (noteMatch) {
      const posRaw = noteMatch[1].toLowerCase()
      const pos = posRaw.includes('left') ? 'left' : posRaw.includes('right') ? 'right' : 'over'
      const target = ensureP(noteMatch[2].split(',')[0])
      steps.push({ kind: 'note', target, pos, text: noteMatch[3].trim() })
      continue
    }
    const msgMatch = line.match(/^([^-]+)(-->>|-->|->>|->)([^:]+):\s*(.*)$/)
    if (msgMatch) {
      const from = ensureP(msgMatch[1])
      const to = ensureP(msgMatch[3])
      const dashed = msgMatch[2].startsWith('--')
      steps.push({ kind: 'msg', from, to, dashed, text: msgMatch[4].trim() })
    }
  }

  if (participants.length === 0) {
    throw new Error('No sequence participants or messages found (expected e.g. `Alice->Bob: Hello`)')
  }

  const colGap = 175
  const padX = 80
  const topY = title ? 54 : 24
  const boxW = 112
  const boxH = 34
  const stepH = 44
  const width = Math.max(360, padX * 2 + (participants.length - 1) * colGap + boxW)
  const lifelineTop = topY + boxH
  const lifelineBottom = lifelineTop + Math.max(1, steps.length) * stepH + 28
  const height = lifelineBottom + boxH + 24

  const fg = isDark ? '#e2e8f0' : '#1f2328'
  const stroke = isDark ? '#6dc1e7' : '#334155'
  const fill = isDark ? '#2b313a' : '#f8fafc'
  const noteFill = isDark ? '#3f3b26' : '#fef9c3'

  const xOf = (idx: number): number => padX + boxW / 2 + idx * colGap

  const titleSvg = title
    ? `<text x="${width / 2}" y="28" text-anchor="middle" font-weight="600" font-size="14" fill="${fg}" font-family="sans-serif">${escapeXml(title)}</text>`
    : ''

  const actorsSvg = participants
    .map((p, idx) => {
      const cx = xOf(idx)
      return `
        <line x1="${cx}" y1="${lifelineTop}" x2="${cx}" y2="${lifelineBottom}" stroke="${stroke}" stroke-dasharray="4 4" opacity="0.5" />
        <rect x="${cx - boxW / 2}" y="${topY}" width="${boxW}" height="${boxH}" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />
        <text x="${cx}" y="${topY + 21}" text-anchor="middle" font-size="12.5" fill="${fg}" font-family="sans-serif">${escapeXml(p)}</text>
        <rect x="${cx - boxW / 2}" y="${lifelineBottom}" width="${boxW}" height="${boxH}" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />
        <text x="${cx}" y="${lifelineBottom + 21}" text-anchor="middle" font-size="12.5" fill="${fg}" font-family="sans-serif">${escapeXml(p)}</text>
      `
    })
    .join('')

  const stepsSvg = steps
    .map((s, idx) => {
      const y = lifelineTop + 28 + idx * stepH
      if (s.kind === 'note') {
        const cx = xOf(s.target)
        const nx = s.pos === 'left' ? cx - 135 : s.pos === 'right' ? cx + 14 : cx - 60
        return `<rect x="${nx}" y="${y - 14}" width="122" height="26" rx="4" fill="${noteFill}" stroke="${stroke}" stroke-width="1" />
          <text x="${nx + 61}" y="${y + 3}" text-anchor="middle" font-size="11.5" fill="${fg}" font-family="sans-serif">${escapeXml(s.text)}</text>`
      }
      const x1 = xOf(s.from)
      const x2 = xOf(s.to)
      const dash = s.dashed ? 'stroke-dasharray="5 4"' : ''
      if (x1 === x2) {
        return `<path d="M ${x1} ${y - 8} H ${x1 + 42} V ${y + 10} H ${x1 + 4}" fill="none" stroke="${stroke}" stroke-width="1.5" ${dash} marker-end="url(#seq-arrow)" />
          <text x="${x1 + 48}" y="${y + 4}" font-size="11.5" fill="${fg}" font-family="sans-serif">${escapeXml(s.text)}</text>`
      }
      const dir = x2 > x1 ? 1 : -1
      return `<line x1="${x1}" y1="${y}" x2="${x2 - dir * 5}" y2="${y}" stroke="${stroke}" stroke-width="1.5" ${dash} marker-end="url(#seq-arrow)" />
        <text x="${(x1 + x2) / 2}" y="${y - 7}" text-anchor="middle" font-size="12" fill="${fg}" font-family="sans-serif">${escapeXml(s.text)}</text>`
    })
    .join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs><marker id="seq-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="${stroke}" /></marker></defs>
    ${titleSvg}${actorsSvg}${stepsSvg}
  </svg>`
}

export async function renderDiagramToSvg(
  kind: DiagramKind,
  code: string,
  isDark: boolean
): Promise<{ ok: boolean; svg?: string; error?: string }> {
  const trimmed = (code || '').trim()
  if (!trimmed) {
    return {
      ok: true,
      svg: `<div style="opacity:0.45;font-style:italic;font-size:13px">Empty ${kind} diagram (click to edit)</div>`
    }
  }
  try {
    if (kind === 'flow') {
      return { ok: true, svg: renderFlowchartDslToSvg(trimmed, isDark) }
    }
    if (kind === 'sequence') {
      return { ok: true, svg: renderSequenceDslToSvg(trimmed, isDark) }
    }
    const mermaid = await loadMermaid()
    const targetTheme = isDark ? 'dark' : 'default'
    if (mermaidInitializedTheme !== targetTheme) {
      mermaid.initialize({
        startOnLoad: false,
        theme: targetTheme,
        securityLevel: 'strict'
      })
      mermaidInitializedTheme = targetTheme
    }
    diagramSeq += 1
    const { svg } = await mermaid.render(`markora-mermaid-${diagramSeq}`, trimmed)
    return { ok: true, svg }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
