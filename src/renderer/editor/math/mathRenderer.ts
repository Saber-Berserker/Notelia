export interface MathRenderResult {
  ok: boolean
  html: string
  error?: string
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

let readyPromise: Promise<void> | null = null
let scriptInjected = false

function ensureMathJaxScriptInjected(): void {
  if (scriptInjected || typeof document === 'undefined') return
  scriptInjected = true
  if (document.querySelector('script[data-markora-mathjax="true"]')) return
  const script = document.createElement('script')
  script.src = './mathjax/tex-svg.js'
  script.async = true
  script.setAttribute('data-markora-mathjax', 'true')
  document.head.appendChild(script)
}

export function waitForMathJax(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve()
  if (window.MathJax?.tex2svg) return Promise.resolve()
  if (readyPromise) return readyPromise

  ensureMathJaxScriptInjected()

  readyPromise = new Promise<void>((resolve) => {
    let attempts = 0
    const check = (): void => {
      if (window.MathJax?.tex2svg) {
        if (window.MathJax.startup?.promise) {
          window.MathJax.startup.promise.then(() => resolve()).catch(() => resolve())
        } else {
          resolve()
        }
        return
      }
      attempts += 1
      if (attempts > 160) {
        resolve()
        return
      }
      setTimeout(check, 50)
    }
    check()
  })
  return readyPromise
}

export function renderTexToHtmlSync(tex: string, display: boolean): MathRenderResult {
  const trimmed = (tex || '').trim()
  if (!trimmed) {
    return {
      ok: true,
      html: `<span style="opacity:0.45;font-style:italic;font-size:13px">${display ? 'Empty Math Block (click to edit)' : 'Empty Math'}</span>`
    }
  }
  if (typeof window !== 'undefined' && window.MathJax?.tex2svg) {
    try {
      const node = window.MathJax.tex2svg(trimmed, { display })
      const errNode = node.querySelector('[data-mjx-error]')
      if (errNode) {
        const msg = errNode.getAttribute('data-mjx-error') || errNode.textContent || 'Math syntax error'
        return { ok: false, html: node.outerHTML, error: msg }
      }
      return { ok: true, html: node.outerHTML }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { ok: false, html: `<code class="md-diagram-panel-error">${escapeHtml(msg)}</code>`, error: msg }
    }
  }
  return {
    ok: true,
    html: `<code style="font-family:var(--monospace);opacity:0.85">${escapeHtml(trimmed)}</code>`
  }
}

export async function renderTexToHtml(tex: string, display: boolean): Promise<MathRenderResult> {
  await waitForMathJax()
  return renderTexToHtmlSync(tex, display)
}
