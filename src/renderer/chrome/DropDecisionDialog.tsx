import React, { useEffect } from 'react'
import { FileText, FolderSync, FolderPlus, AppWindow } from 'lucide-react'
import type { LocaleCode } from '@shared/types'
import type { WorkspaceCoveragePlan } from '@shared/workspacePaths'

export interface DropDecisionState {
  step: 'open-target' | 'workspace-update'
  fileName: string
  filePath: string
  currentFolders: string[]
  coveragePlan: WorkspaceCoveragePlan
}

export type DropDecisionResult =
  | { action: 'cancel' }
  | { action: 'new-window' }
  | { action: 'current-tab'; workspaceUpdate: 'keep' | 'common' | 'add-root' }

interface DropDecisionDialogProps {
  state: DropDecisionState | null
  locale: LocaleCode
  onChooseCurrentTabStep1: () => void
  onResolve: (result: DropDecisionResult) => void
}

export const DropDecisionDialog: React.FC<DropDecisionDialogProps> = ({
  state,
  locale,
  onChooseCurrentTabStep1,
  onResolve
}) => {
  const isZh = locale === 'zh-CN'

  useEffect(() => {
    if (!state) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onResolve({ action: 'cancel' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [state, onResolve])

  if (!state) return null

  const isMultiRoot = state.coveragePlan.strategy === 'multi-root'

  const getStep2Title = (): string => {
    if (isMultiRoot) {
      return isZh ? '将新目录加入当前工作区？' : 'Add Folder to Multi-Root Workspace?'
    }
    return isZh ? '是否更新工作空间范围？' : 'Expand Workspace Folder?'
  }

  const getStep2Desc = (): string => {
    const { reason, commonDir } = state.coveragePlan
    if (reason === 'drive-root') {
      return isZh
        ? `已有工作区与新文档的共同父目录为磁盘根目录（${commonDir || ''}）。为避免引入整个磁盘的无关文件夹，建议采用多根目录工作区同时挂载两个目录。`
        : `The common ancestor is a drive root (${commonDir || ''}). Add the dropped folder as a parallel workspace root to avoid loading unrelated drive folders.`
    }
    if (reason === 'cross-drive') {
      return isZh
        ? '新拖入的文档与当前工作空间位于不同磁盘驱动器，采用多根目录工作区即可同时在左侧浏览两个目录。'
        : 'The dropped document is on a different drive. Add its folder as a parallel root in the current workspace.'
    }
    if (reason === 'multi-root-active') {
      return isZh
        ? '当前窗口已启用多根目录工作区，是否将新文档所在目录并列加入左侧工作区？'
        : 'Add the dropped document folder as another root in your multi-root workspace?'
    }
    return isZh
      ? '新拖入的文档不在当前工作空间目录内。是否将工作空间更新为共同父目录，以同时覆盖已有文档与新文档？'
      : 'The dropped document is outside the current workspace. Expand the workspace to their common parent folder so both documents are visible?'
  }

  return (
    <div
      className="markora-drop-dialog-backdrop"
      data-testid="drop-decision-dialog"
      data-step={state.step}
      data-strategy={state.coveragePlan.strategy}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onResolve({ action: 'cancel' })
      }}
    >
      <div className="markora-drop-dialog" role="dialog" aria-modal="true">
        {state.step === 'open-target' ? (
          <>
            <div className="markora-drop-dialog-head">
              <FileText size={18} color="var(--primary-color)" />
              <h3>{isZh ? '打开拖入的文档' : 'Open Dropped Document'}</h3>
            </div>
            <p className="markora-drop-dialog-desc">
              {isZh
                ? '当前窗口已有打开的文档，您希望在当前窗口的新标签页中打开，还是新建一个软件窗口打开？'
                : 'This window already has an open document. Open the dropped file in a new tab here or in a new window?'}
            </p>
            <div className="markora-drop-path-box">
              <div className="markora-drop-path-row">
                <span className="markora-drop-path-label">{isZh ? '文件名' : 'File'}</span>
                <span className="markora-drop-path-val highlight">{state.fileName}</span>
              </div>
              <div className="markora-drop-path-row">
                <span className="markora-drop-path-label">{isZh ? '路径' : 'Path'}</span>
                <span className="markora-drop-path-val">{state.filePath}</span>
              </div>
            </div>
            <div className="markora-drop-dialog-actions">
              <button
                type="button"
                className="markora-empty-btn"
                data-testid="drop-cancel-btn"
                onClick={() => onResolve({ action: 'cancel' })}
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="button"
                className="markora-empty-btn"
                data-testid="drop-open-new-window-btn"
                onClick={() => onResolve({ action: 'new-window' })}
              >
                <AppWindow size={14} />
                <span>{isZh ? '新开软件窗口' : 'Open in New Window'}</span>
              </button>
              <button
                type="button"
                className="markora-empty-btn primary"
                data-testid="drop-open-current-btn"
                onClick={onChooseCurrentTabStep1}
              >
                <FileText size={14} />
                <span>{isZh ? '在当前窗口新标签页打开' : 'Open in New Tab Here'}</span>
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="markora-drop-dialog-head">
              {isMultiRoot ? (
                <FolderPlus size={18} color="var(--primary-color)" />
              ) : (
                <FolderSync size={18} color="var(--primary-color)" />
              )}
              <h3>{getStep2Title()}</h3>
            </div>
            <p className="markora-drop-dialog-desc">{getStep2Desc()}</p>
            <div className="markora-drop-path-box">
              <div className="markora-drop-path-row">
                <span className="markora-drop-path-label">{isZh ? '当前工作空间' : 'Current Workspace'}</span>
                <span className="markora-drop-path-val">
                  {state.currentFolders.length > 0 ? state.currentFolders.join(' ; ') : isZh ? '未打开' : 'None'}
                </span>
              </div>
              <div className="markora-drop-path-row">
                <span className="markora-drop-path-label">
                  {isMultiRoot ? (isZh ? '新增根目录' : 'Folder to Add') : isZh ? '新文档所在目录' : 'Dropped Folder'}
                </span>
                <span
                  className={`markora-drop-path-val${isMultiRoot ? ' highlight' : ''}`}
                  data-testid="drop-added-root-dir"
                >
                  {state.coveragePlan.droppedDir}
                </span>
              </div>
              {!isMultiRoot && state.coveragePlan.commonDir && (
                <div className="markora-drop-path-row">
                  <span className="markora-drop-path-label">{isZh ? '合并后工作空间' : 'Common Workspace'}</span>
                  <span className="markora-drop-path-val highlight" data-testid="drop-common-dir">
                    {state.coveragePlan.commonDir}
                  </span>
                </div>
              )}
            </div>
            <div className="markora-drop-dialog-actions">
              <button
                type="button"
                className="markora-empty-btn"
                data-testid="drop-cancel-btn"
                onClick={() => onResolve({ action: 'cancel' })}
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="button"
                className="markora-empty-btn"
                data-testid="drop-ws-keep-btn"
                onClick={() => onResolve({ action: 'current-tab', workspaceUpdate: 'keep' })}
              >
                {isZh ? '保持原工作空间并打开' : 'Keep Current Workspace'}
              </button>
              {isMultiRoot ? (
                <button
                  type="button"
                  className="markora-empty-btn primary"
                  data-testid="drop-ws-add-root-btn"
                  onClick={() => onResolve({ action: 'current-tab', workspaceUpdate: 'add-root' })}
                >
                  <FolderPlus size={14} />
                  <span>{isZh ? '加入工作区并打开' : 'Add to Workspace & Open'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="markora-empty-btn primary"
                  data-testid="drop-ws-update-btn"
                  onClick={() => onResolve({ action: 'current-tab', workspaceUpdate: 'common' })}
                >
                  <FolderSync size={14} />
                  <span>{isZh ? '更新工作空间并打开' : 'Update Workspace & Open'}</span>
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
