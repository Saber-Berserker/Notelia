import React, { useEffect, useRef } from 'react'
import { File, FileCode2, FileText, Image as ImageIcon, Plus, X } from 'lucide-react'
import type { ContextMenuItem, SidebarFileKind } from '@shared/types'

export interface TabDescriptor {
  id: string
  title: string
  filePath: string | null
  dirty: boolean
  tabKind?: SidebarFileKind
  dirPrefix?: string
  workspaceName?: string
}

interface TabBarProps {
  tabs: TabDescriptor[]
  activeTabId: string
  locale?: string
  multiWorkspaceActive?: boolean
  onSelectTab: (id: string) => void
  onCloseTab: (id: string) => void
  onCloseOthers?: (id: string) => void
  onCloseRight?: (id: string) => void
  onNewTab: () => void
}

function renderTabIcon(kind: SidebarFileKind = 'markdown'): React.ReactNode {
  if (kind === 'image') return <ImageIcon size={13} className="markora-tab-icon" />
  if (kind === 'text') return <FileCode2 size={13} className="markora-tab-icon" />
  if (kind === 'binary') return <File size={13} className="markora-tab-icon" />
  return <FileText size={13} className="markora-tab-icon" />
}

export const TabBar: React.FC<TabBarProps> = ({
  tabs,
  activeTabId,
  locale = 'zh-CN',
  multiWorkspaceActive = false,
  onSelectTab,
  onCloseTab,
  onCloseOthers,
  onCloseRight,
  onNewTab
}) => {
  const barRef = useRef<HTMLDivElement | null>(null)
  const activeTabRef = useRef<HTMLDivElement | null>(null)
  const isZh = locale === 'zh-CN'

  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeTabId, tabs.length])

  const openTabContextMenu = async (e: React.MouseEvent, tab: TabDescriptor, idx: number): Promise<void> => {
    e.preventDefault()
    e.stopPropagation()
    const hasOthers = tabs.length > 1
    const hasRight = idx < tabs.length - 1
    const items: ContextMenuItem[] = [
      { id: 'tab:close', label: isZh ? '关闭标签页' : 'Close Tab' },
      { id: 'tab:close-others', label: isZh ? '关闭其他标签页' : 'Close Other Tabs', enabled: hasOthers },
      { id: 'tab:close-right', label: isZh ? '关闭右侧标签页' : 'Close Tabs to the Right', enabled: hasRight },
      { id: 'sep-tab-1', type: 'separator' },
      { id: 'tab:copy-path', label: isZh ? '复制文件路径' : 'Copy File Path', enabled: Boolean(tab.filePath) },
      { id: 'tab:reveal', label: isZh ? '在资源管理器中显示' : 'Reveal in Explorer', enabled: Boolean(tab.filePath) }
    ]
    const picked = await window.markoraApi.system.showContextMenu(items, {
      x: Math.round(e.clientX),
      y: Math.round(e.clientY)
    })
    if (!picked) return
    if (picked === 'tab:close') onCloseTab(tab.id)
    else if (picked === 'tab:close-others') onCloseOthers?.(tab.id)
    else if (picked === 'tab:close-right') onCloseRight?.(tab.id)
    else if (picked === 'tab:copy-path' && tab.filePath) {
      void window.markoraApi.system.copyToClipboard({ text: tab.filePath })
    } else if (picked === 'tab:reveal' && tab.filePath) {
      void window.markoraApi.system.revealInExplorer(tab.filePath)
    }
  }

  return (
    <div
      ref={barRef}
      className={`markora-tabbar${multiWorkspaceActive ? ' is-multi-workspace' : ''}`}
      data-testid="markora-tabbar"
      data-multi-workspace={multiWorkspaceActive ? 'true' : 'false'}
      role="tablist"
      onWheel={(e) => {
        const el = barRef.current
        if (!el || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
        el.scrollLeft += e.deltaY
      }}
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget) {
          onNewTab()
        }
      }}
    >
      {tabs.map((tab, idx) => {
        const isActive = tab.id === activeTabId
        const tooltip = tab.filePath || tab.title
        return (
          <div
            key={tab.id}
            ref={isActive ? activeTabRef : undefined}
            role="tab"
            aria-selected={isActive}
            data-testid={`markora-tab-${tab.id}`}
            data-filepath={tab.filePath || ''}
            data-dir-prefix={tab.dirPrefix || ''}
            data-workspace-name={tab.workspaceName || ''}
            className={`markora-tab${isActive ? ' active' : ''}`}
            onClick={() => onSelectTab(tab.id)}
            onContextMenu={(e) => void openTabContextMenu(e, tab, idx)}
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault()
                onCloseTab(tab.id)
              }
            }}
            title={tooltip}
          >
            {renderTabIcon(tab.tabKind)}
            <span className="markora-tab-label">
              {tab.dirPrefix && (
                <span className="markora-tab-prefix" data-testid="tab-dir-prefix">
                  {tab.dirPrefix}
                </span>
              )}
              <span className="markora-tab-title">{tab.title}</span>
            </span>
            {tab.dirty && <span className="markora-tab-dirty" aria-label="Unsaved changes" />}
            <button
              type="button"
              className="markora-tab-close"
              data-testid="tab-close-btn"
              aria-label={`Close ${tab.title}`}
              onClick={(e) => {
                e.stopPropagation()
                onCloseTab(tab.id)
              }}
            >
              <X size={12} />
            </button>
          </div>
        )
      })}
      <button
        type="button"
        className="markora-tab-add"
        onClick={onNewTab}
        title="New Tab"
        data-testid="new-tab-btn"
      >
        <Plus size={14} />
      </button>
    </div>
  )
}
