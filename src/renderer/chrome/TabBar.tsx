import React from 'react'
import { File, FileCode2, FileText, Image as ImageIcon, Plus, X } from 'lucide-react'
import type { SidebarFileKind } from '@shared/types'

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
  multiWorkspaceActive?: boolean
  onSelectTab: (id: string) => void
  onCloseTab: (id: string) => void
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
  multiWorkspaceActive = false,
  onSelectTab,
  onCloseTab,
  onNewTab
}) => {
  return (
    <div
      className={`markora-tabbar${multiWorkspaceActive ? ' is-multi-workspace' : ''}`}
      data-testid="markora-tabbar"
      data-multi-workspace={multiWorkspaceActive ? 'true' : 'false'}
      role="tablist"
    >
      {tabs.map((tab) => {
        const isActive = tab.id === activeTabId
        const tooltip = tab.filePath || tab.title
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={isActive}
            data-testid={`markora-tab-${tab.id}`}
            data-filepath={tab.filePath || ''}
            data-dir-prefix={tab.dirPrefix || ''}
            data-workspace-name={tab.workspaceName || ''}
            className={`markora-tab${isActive ? ' active' : ''}`}
            onClick={() => onSelectTab(tab.id)}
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
