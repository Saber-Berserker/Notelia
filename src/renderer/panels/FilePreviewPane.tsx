import React, { useEffect, useRef, useState } from 'react'
import { EditorState, Compartment } from '@codemirror/state'
import { EditorView, lineNumbers } from '@codemirror/view'
import { syntaxHighlighting } from '@codemirror/language'
import { oneDark } from '@codemirror/theme-one-dark'
import {
  Copy,
  ExternalLink,
  File as FileIcon,
  FolderOpen,
  ZoomIn,
  ZoomOut,
  Maximize2
} from 'lucide-react'
import type { LocaleCode, SidebarFileKind } from '@shared/types'
import { loadCodeMirrorLanguage, typoraLightHighlightStyle } from '../editor/nodeviews/codeBlockCmRuntime'

interface FilePreviewPaneProps {
  kind: Exclude<SidebarFileKind, 'markdown'>
  filePath: string
  title: string
  content: string
  fileSize?: number
  truncated?: boolean
  isDark: boolean
  locale: LocaleCode
  onToast: (msg: string) => void
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function inferLanguageFromPath(filePath: string): string {
  const lower = filePath.toLowerCase()
  const base = lower.split(/[\\/]/).pop() || ''
  if (base === 'dockerfile') return 'dockerfile'
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : ''
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    mjs: 'javascript',
    cjs: 'javascript',
    json: 'json',
    jsonc: 'json',
    hjson: 'json',
    css: 'css',
    scss: 'css',
    less: 'css',
    html: 'html',
    htm: 'html',
    xml: 'xml',
    svg: 'xml',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'toml',
    ini: 'ini',
    sh: 'bash',
    bash: 'bash',
    zsh: 'bash',
    ps1: 'powershell',
    py: 'python',
    go: 'go',
    rs: 'rust',
    java: 'java',
    kt: 'kotlin',
    c: 'c',
    h: 'cpp',
    cpp: 'cpp',
    hpp: 'cpp',
    cs: 'csharp',
    php: 'php',
    rb: 'ruby',
    swift: 'swift',
    sql: 'sql'
  }
  return map[ext] || ''
}

export const FilePreviewPane: React.FC<FilePreviewPaneProps> = ({
  kind,
  filePath,
  title,
  content,
  fileSize = 0,
  truncated = false,
  isDark,
  locale,
  onToast
}) => {
  const isZh = locale === 'zh-CN'
  const [zoom, setZoom] = useState<number | 'fit'>('fit')
  const [imgDims, setImgDims] = useState<{ w: number; h: number } | null>(null)
  const cmHostRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setZoom('fit')
    setImgDims(null)
  }, [filePath])

  useEffect(() => {
    if (kind !== 'text' || !cmHostRef.current) return
    const host = cmHostRef.current
    host.innerHTML = ''
    const langComp = new Compartment()
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: content,
        extensions: [
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          lineNumbers(),
          isDark ? oneDark : syntaxHighlighting(typoraLightHighlightStyle),
          langComp.of([]),
          EditorView.theme({
            '&': {
              height: '100%',
              fontSize: '13.5px',
              backgroundColor: 'var(--bg-color)'
            },
            '.cm-scroller': {
              overflow: 'auto',
              fontFamily: 'var(--monospace, Consolas, monospace)',
              lineHeight: '1.6'
            },
            '.cm-gutters': {
              backgroundColor: 'var(--side-bar-bg-color)',
              borderRight: '1px solid rgba(128,128,128,0.14)',
              color: 'var(--control-text-color)'
            }
          })
        ]
      })
    })
    let cancelled = false
    const lang = inferLanguageFromPath(filePath)
    if (lang) {
      void loadCodeMirrorLanguage(lang).then((ext) => {
        if (!cancelled) {
          view.dispatch({ effects: langComp.reconfigure(ext) })
        }
      })
    }
    return () => {
      cancelled = true
      view.destroy()
    }
  }, [kind, content, filePath, isDark])

  const openWithSystem = async (): Promise<void> => {
    const res = await window.markoraApi.system.openPathDefault(filePath)
    if (!res.ok && res.error) onToast(res.error)
  }

  const revealInExplorer = (): void => {
    void window.markoraApi.system.revealInExplorer(filePath)
  }

  if (kind === 'image') {
    const imgSrc = `markora-local://asset?path=${encodeURIComponent(filePath)}`
    const scaleNum = zoom === 'fit' ? 100 : zoom
    return (
      <div className="file-preview-pane" data-testid="file-preview-image">
        <div className="file-preview-toolbar">
          <div className="file-preview-meta">
            <span className="file-preview-badge">{isZh ? '图片预览' : 'Image Preview'}</span>
            <span className="file-preview-path" title={filePath}>{filePath}</span>
            {imgDims && (
              <span className="file-preview-dims">
                {imgDims.w} × {imgDims.h}
                {fileSize > 0 ? ` · ${formatByteSize(fileSize)}` : ''}
              </span>
            )}
          </div>
          <div className="file-preview-actions">
            <button
              type="button"
              className="file-preview-btn"
              title={isZh ? '缩小' : 'Zoom Out'}
              onClick={() => setZoom((z) => Math.max(25, (z === 'fit' ? 100 : z) - 25))}
            >
              <ZoomOut size={14} />
            </button>
            <span className="file-preview-zoom-label">{zoom === 'fit' ? (isZh ? '适应' : 'Fit') : `${zoom}%`}</span>
            <button
              type="button"
              className="file-preview-btn"
              title={isZh ? '放大' : 'Zoom In'}
              onClick={() => setZoom((z) => Math.min(400, (z === 'fit' ? 100 : z) + 25))}
            >
              <ZoomIn size={14} />
            </button>
            <button
              type="button"
              className="file-preview-btn"
              title={isZh ? '适应窗口' : 'Fit Window'}
              onClick={() => setZoom('fit')}
            >
              <Maximize2 size={13} />
            </button>
            <button
              type="button"
              className="file-preview-btn"
              data-testid="preview-copy-md-btn"
              onClick={() => {
                const alt = title.replace(/\.[^.]+$/, '')
                const md = `![${alt}](${filePath.replace(/\\/g, '/')})`
                void window.markoraApi.system.copyToClipboard({ text: md })
                onToast(isZh ? '已复制 Markdown 图片引用' : 'Copied Markdown image link')
              }}
            >
              <Copy size={13} />
              <span>{isZh ? '复制引用' : 'Copy MD'}</span>
            </button>
            <button type="button" className="file-preview-btn" onClick={revealInExplorer}>
              <FolderOpen size={13} />
              <span>{isZh ? '定位文件' : 'Reveal'}</span>
            </button>
            <button type="button" className="file-preview-btn" onClick={() => void openWithSystem()}>
              <ExternalLink size={13} />
              <span>{isZh ? '外部打开' : 'Open External'}</span>
            </button>
          </div>
        </div>
        <div className="file-preview-image-stage">
          <img
            src={imgSrc}
            alt={title}
            draggable={false}
            style={
              zoom === 'fit'
                ? { maxWidth: '92%', maxHeight: '88%', objectFit: 'contain' }
                : { width: imgDims ? `${Math.round((imgDims.w * scaleNum) / 100)}px` : `${scaleNum}%`, maxWidth: 'none' }
            }
            onLoad={(e) => {
              const img = e.currentTarget
              setImgDims({ w: img.naturalWidth, h: img.naturalHeight })
            }}
          />
        </div>
      </div>
    )
  }

  if (kind === 'text') {
    return (
      <div className="file-preview-pane" data-testid="file-preview-text">
        <div className="file-preview-toolbar">
          <div className="file-preview-meta">
            <span className="file-preview-badge">{isZh ? '只读文本预览' : 'Read-Only Preview'}</span>
            <span className="file-preview-path" title={filePath}>{filePath}</span>
            {fileSize > 0 && <span className="file-preview-dims">{formatByteSize(fileSize)}</span>}
            {truncated && (
              <span className="file-preview-warn">
                {isZh ? '（仅预览前 512 KB）' : '(Truncated at 512 KB)'}
              </span>
            )}
          </div>
          <div className="file-preview-actions">
            <button type="button" className="file-preview-btn" onClick={revealInExplorer}>
              <FolderOpen size={13} />
              <span>{isZh ? '定位文件' : 'Reveal'}</span>
            </button>
            <button type="button" className="file-preview-btn" onClick={() => void openWithSystem()}>
              <ExternalLink size={13} />
              <span>{isZh ? '系统默认打开' : 'Open External'}</span>
            </button>
          </div>
        </div>
        <div className="file-preview-code-host" ref={cmHostRef} />
      </div>
    )
  }

  return (
    <div className="file-preview-pane" data-testid="file-preview-binary">
      <div className="file-preview-binary-card">
        <div className="markora-empty-emblem">
          <FileIcon size={28} />
        </div>
        <h3>{title}</h3>
        <p className="file-preview-binary-path">{filePath}</p>
        {fileSize > 0 && <p className="file-preview-binary-size">{formatByteSize(fileSize)}</p>}
        <p className="file-preview-binary-hint">
          {isZh
            ? '此文件为二进制或非纯文本格式，无法直接在 Markdown 编辑器内阅读。'
            : 'This file is binary and cannot be displayed inside the Markdown editor.'}
        </p>
        <div className="markora-empty-actions" style={{ marginBottom: 0 }}>
          <button
            type="button"
            className="markora-empty-btn primary"
            data-testid="binary-open-default-btn"
            onClick={() => void openWithSystem()}
          >
            <ExternalLink size={14} />
            <span>{isZh ? '用系统默认程序打开' : 'Open with Default App'}</span>
          </button>
          <button type="button" className="markora-empty-btn" onClick={revealInExplorer}>
            <FolderOpen size={14} />
            <span>{isZh ? '在资源管理器中显示' : 'Reveal in Explorer'}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
