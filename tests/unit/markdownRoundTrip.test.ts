import { describe, it, expect } from 'vitest'
import { parseMarkdownToDoc, extractYamlMetadata } from '@renderer/editor/markdown/parser'
import { serializeDocToMarkdown } from '@renderer/editor/markdown/serializer'
import { computeWordCount, extractOutline } from '@renderer/editor/utils'
import { renderFlowchartDslToSvg, renderSequenceDslToSvg } from '@renderer/editor/diagrams/diagramRenderer'

function roundTrip(md: string): { serialized: string; doc1Json: unknown; doc2Json: unknown } {
  const doc1 = parseMarkdownToDoc(md, { enableEmoji: false })
  const serialized = serializeDocToMarkdown(doc1)
  const doc2 = parseMarkdownToDoc(serialized, { enableEmoji: false })
  return {
    serialized,
    doc1Json: doc1.toJSON(),
    doc2Json: doc2.toJSON()
  }
}

const ROUND_TRIP_SAMPLES: Array<[string, string]> = [
  ['H1 heading', '# Hello Markora'],
  ['H2 heading', '## Sub Heading'],
  ['H3 heading', '### Level 3'],
  ['H4 heading', '#### Level 4'],
  ['H5 heading', '##### Level 5'],
  ['H6 heading', '###### Level 6'],
  ['Simple paragraph', 'A simple paragraph with English and 中文内容.'],
  ['Bold mark', 'This is **bold** text.'],
  ['Italic mark', 'This is *italic* text.'],
  ['Strikethrough mark', 'This is ~~deleted~~ text.'],
  ['Underline mark', 'This is <u>underlined</u> text.'],
  ['Highlight mark', 'This is ==highlighted== text.'],
  ['Superscript mark', 'Water is H^2^O and x^n^.'],
  ['Subscript mark', 'Formula H~2~O and CO~2~.'],
  ['Inline code', 'Call `serializeDocToMarkdown()` safely.'],
  ['Inline code with backtick', 'Use ``a `b` c`` inside code.'],
  ['Nested bold + italic', 'Combine ***both*** or **bold and *italic*** cleanly.'],
  ['Hyperlink', 'Visit [Markora](https://example.com "Home").'],
  ['Markdown image', '![diagram](./assets/pic.png "Caption")'],
  ['HTML zoomed image', '<img src="./assets/pic.png" alt="zoomed" style="zoom: 50%;" />'],
  ['Unordered list', '- Item 1\n- Item 2\n- Item 3'],
  ['Ordered list default', '1. First\n2. Second\n3. Third'],
  ['Ordered list custom start', '5. Fifth\n6. Sixth'],
  ['Nested list', '- Parent\n  - Child A\n  - Child B\n- Sibling'],
  ['Task list', '- [ ] Todo item\n- [x] Done item'],
  ['Blockquote', '> Quoted wisdom\n>\n> Second paragraph'],
  ['GitHub Alert NOTE', '> [!NOTE]\n> Important context here.'],
  ['GitHub Alert TIP', '> [!TIP]\n> Helpful tip here.'],
  ['GitHub Alert IMPORTANT', '> [!IMPORTANT]\n> Must read this.'],
  ['GitHub Alert WARNING', '> [!WARNING]\n> Proceed with care.'],
  ['GitHub Alert CAUTION', '> [!CAUTION]\n> High risk action.'],
  ['GFM Table with alignments', '| Left | Center | Right |\n| :--- | :----: | ----: |\n| A | B | C |\n| 1 | 2 | 3 |'],
  ['Code fence TypeScript', '```ts\nconst x: number = 42;\nconsole.log(x);\n```'],
  ['Code fence Python', '```python\ndef fib(n):\n    return n if n < 2 else fib(n-1) + fib(n-2)\n```'],
  ['Code fence with inner backticks', '~~~~markdown\n```js\n1 + 1\n```\n~~~~'],
  ['Math block display', '$$\n\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}\n$$'],
  ['Inline math', 'Euler identity $e^{i\\pi} + 1 = 0$ is famous.'],
  ['Mermaid diagram', '```mermaid\ngraph TD\n  A[Start] --> B[End]\n```'],
  ['Flowchart diagram', '```flow\nst=>start: Start\ne=>end: End\nst->e\n```'],
  ['Sequence diagram', '```sequence\nAlice->Bob: Hello\nBob-->Alice: Hi\n```'],
  ['YAML Front Matter', '---\ntitle: Spec Doc\ntypora-copy-images-to: ./assets\n---\n\n# Body'],
  ['Table of Contents block', '[toc]\n\n# Chapter 1\n\n## Section 1.1'],
  ['Footnote ref and def', 'Text with footnote[^1].\n\n[^1]: Footnote details here.'],
  ['Horizontal rule', 'Before\n\n---\n\nAfter'],
  ['HTML block', '<details>\n<summary>More</summary>\n<p>Details</p>\n</details>'],
  ['Mixed complex document', '---\ntitle: Full Test\n---\n\n[toc]\n\n# Intro\n\n**Bold**, ==mark==, $x^2$, and `code`.\n\n- [x] Done\n- [ ] Next\n\n| K | V |\n| --- | --- |\n| a | 1 |']
]

describe('Markdown Bidirectional Round-Trip Fidelity (OBL-05 & OBL-06)', () => {
  for (const [name, sample] of ROUND_TRIP_SAMPLES) {
    it(`round-trips cleanly: ${name}`, () => {
      const { doc1Json, doc2Json } = roundTrip(sample)
      expect(doc2Json).toEqual(doc1Json)
    })
  }

  it('supports legacy inline math parsing mode when enabled', () => {
    const strictDoc = parseMarkdownToDoc('Price $ a + b $ here', {
      enableInlineMath: true,
      legacyInlineMathParse: false
    })
    const legacyDoc = parseMarkdownToDoc('Price $ a + b $ here', {
      enableInlineMath: true,
      legacyInlineMathParse: true
    })
    let legacyMathCount = 0
    legacyDoc.descendants((n) => {
      if (n.type.name === 'inline_math') legacyMathCount += 1
    })
    expect(legacyMathCount).toBe(1)
    expect(strictDoc.textContent).toContain('$')
  })

  it('converts ```math fenced code blocks into math_block nodes', () => {
    const doc = parseMarkdownToDoc('```math\na^2 + b^2 = c^2\n```', { enableCodeBlockMath: true })
    expect(doc.firstChild?.type.name).toBe('math_block')
    expect(doc.firstChild?.attrs.content).toBe('a^2 + b^2 = c^2')
  })

  it('extracts typora-root-url and typora-copy-images-to from YAML front matter', () => {
    const meta = extractYamlMetadata('---\ntitle: Demo\ntypora-root-url: ./public\ntypora-copy-images-to: ./imgs\n---\n\nHi')
    expect(meta.rootUrl).toBe('./public')
    expect(meta.copyImagesTo).toBe('./imgs')
  })

  it('supports emoji shortcodes and Unicode punctuation remapping', () => {
    const doc = parseMarkdownToDoc('》 Quoted :rocket: launch', {
      enableEmoji: true,
      remapUnicodePunctuation: true
    })
    expect(doc.firstChild?.type.name).toBe('blockquote')
    expect(doc.textContent).toContain('🚀')
  })

  it('extracts outline and computes accurate CJK + Latin word counts', () => {
    const doc = parseMarkdownToDoc('# 标题一\n\nHello world 你好世界\n\n## Section 2\n\nMore text here.')
    const outline = extractOutline(doc)
    expect(outline).toHaveLength(2)
    expect(outline[0].level).toBe(1)
    expect(outline[1].level).toBe(2)

    const stats = computeWordCount(doc, undefined, 240)
    expect(stats.words).toBeGreaterThanOrEqual(11)
    expect(stats.lines).toBeGreaterThanOrEqual(4)
    expect(stats.minutes).toBeGreaterThanOrEqual(1)
  })

  it('renders Flowchart.js and Sequence DSL blocks to valid SVG (OBL-08)', () => {
    const flowSvg = renderFlowchartDslToSvg(
      'st=>start: Start\nop=>operation: Build\ncond=>condition: Pass?\ne=>end: Ship\nst->op->cond\ncond(yes)->e\ncond(no)->op',
      false
    )
    expect(flowSvg).toContain('<svg')
    expect(flowSvg).toContain('Start')
    expect(flowSvg).toContain('Ship')

    const seqSvg = renderSequenceDslToSvg(
      'Title: Handshake\nAlice->Bob: SYN\nNote right of Bob: Processing\nBob-->Alice: ACK',
      true
    )
    expect(seqSvg).toContain('<svg')
    expect(seqSvg).toContain('Handshake')
    expect(seqSvg).toContain('SYN')
  })
})
