import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronRight,
  ChevronDown,
  ChevronsDown,
  File,
  FileCode2,
  FileText,
  FoldVertical,
  Folder,
  FolderOpen,
  FolderKanban,
  FolderTree,
  FilePlus,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  List,
  LocateFixed,
  Maximize2,
  RefreshCw,
  Search,
  MoreVertical,
  UnfoldVertical,
  X
} from 'lucide-react'
import { t } from '@shared/i18n'
import { isPathInsideFolder, normalizeFsPath } from '@shared/workspacePaths'
import { renderHighlightedText } from '../panels/searchHighlight'
import type {
  AppSettings,
  FileSearchResult,
  FileTreeNode,
  OutlineItem,
  SidebarFileKind,
  SidebarTab,
  WorkspaceViewMode
} from '@shared/types'

export function dirKey(dirPath: string): string {
  const norm = normalizeFsPath(dirPath)
  return norm.includes('\\') || /^[a-zA-Z]:/.test(norm) ? norm.toLowerCase() : norm
}

export function dirCacheKey(mode: WorkspaceViewMode, dirPath: string): string {
  return `${mode}:${dirKey(dirPath)}`
}

function folderDisplayName(dirPath: string): string {
  const norm = normalizeFsPath(dirPath)
  if (/^[a-zA-Z]:\\$/.test(norm) || norm === '/') return norm
  return norm.split(/[\\/]/).pop() || norm
}

function renderFileKindIcon(kind: SidebarFileKind = 'markdown'): React.ReactNode {
  if (kind === 'image') return <ImageIcon size={13} className="file-kind-icon is-image" />
  if (kind === 'text') return <FileCode2 size={13} className="file-kind-icon is-text" />
  if (kind === 'binary') return <File size={13} className="file-kind-icon is-binary" />
  return <FileText size={13} className="file-kind-icon is-markdown" />
}

interface SidebarProps {
  settings: AppSettings
  workspaceFolders: string[]
  activeWorkspaceRoot: string | null
  openFilePaths: string[]
  locatedFilePath: string | null
  collapsedRoots: Record<string, boolean>
  workspaceViewMode: WorkspaceViewMode
  directoryDriveRoots: string[]
  showAllDrives: boolean
  activeFilePath: string | null
  dirChildrenMap: Record<string, FileTreeNode[]>
  loadingDirs: Record<string, boolean>
  expandedDirs: Record<string, boolean>
  flatFiles: FileTreeNode[]
  outline: OutlineItem[]
  activeHeadingIndex?: number
  onChangeWorkspaceViewMode: (mode: WorkspaceViewMode) => void
  onToggleShowAllDrives: () => void
  onToggleDirExpand: (dirPath: string) => void
  onToggleRootCollapse: (rootPath: string) => void
  onLocateActiveFile: () => void
  onExpandCurrentProject: () => void
  onExpandAllProjects: () => void
  onCollapseAll: () => void
  onOpenGlobalSearch: () => void
  onChangeTab: (tab: SidebarTab) => void
  onToggleTreeStyle: () => void
  onOpenFolder: () => void
  onAddFolderToWorkspace: () => void
  onRemoveWorkspaceFolder: (folderPath: string) => void
  onSwitchFolder: (folderPath: string) => void
  onRefreshFolder: () => void
  onOpenFile: (filePath: string) => void
  onJumpToOutline: (pos: number) => void
  onJumpToSearchMatch: (filePath: string, line: number) => void
  onCreateFile: (dirPath: string) => void
  onCreateFolder: (dirPath: string) => void
  onContextMenuFile: (node: FileTreeNode) => void
  onUpdateSettings: (patch: Partial<AppSettings>) => void
}

export const Sidebar: React.FC<SidebarProps> = ({
  settings,
  workspaceFolders,
  activeWorkspaceRoot,
  openFilePaths,
  locatedFilePath,
  collapsedRoots,
  workspaceViewMode,
  directoryDriveRoots,
  showAllDrives,
  activeFilePath,
  dirChildrenMap,
  loadingDirs,
  expandedDirs,
  flatFiles,
  outline,
  activeHeadingIndex = -1,
  onChangeWorkspaceViewMode,
  onToggleShowAllDrives,
  onToggleDirExpand,
  onToggleRootCollapse,
  onLocateActiveFile,
  onExpandCurrentProject,
  onExpandAllProjects,
  onCollapseAll,
  onOpenGlobalSearch,
  onChangeTab,
  onToggleTreeStyle,
  onOpenFolder,
  onAddFolderToWorkspace,
  onRemoveWorkspaceFolder,
  onSwitchFolder,
  onRefreshFolder,
  onOpenFile,
  onJumpToOutline,
  onJumpToSearchMatch,
  onCreateFile,
  onCreateFolder,
  onContextMenuFile,
  onUpdateSettings
}) => {
  const loc = settings.locale
  const isZh = loc === 'zh-CN'
  const primaryFolder = workspaceFolders[0] ?? null
  const isMultiRoot = workspaceFolders.length > 1

  const [outlineFilter, setOutlineFilter] = useState('')
  const [collapsedHeadings, setCollapsedHeadings] = useState<Record<string, boolean>>({})
  const [searchQuery, setSearchQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [useRegexp, setUseRegexp] = useState(false)
  const [searchResults, setSearchResults] = useState<FileSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [footerMenuOpen, setFooterMenuOpen] = useState(false)
  const footerMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!footerMenuOpen) return
    const onDocDown = (e: MouseEvent): void => {
      if (footerMenuRef.current && !footerMenuRef.current.contains(e.target as Node)) {
        setFooterMenuOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setFooterMenuOpen(false)
    }
    window.addEventListener('mousedown', onDocDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDocDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [footerMenuOpen])

  const workspaceRootKeySet = useMemo(() => {
    const s = new Set<string>()
    for (const root of workspaceFolders) s.add(dirKey(root))
    return s
  }, [workspaceFolders])

  const activeWorkspaceKey = useMemo(
    () => (activeWorkspaceRoot ? dirKey(activeWorkspaceRoot) : null),
    [activeWorkspaceRoot]
  )

  const locatedFileKey = useMemo(
    () => (locatedFilePath ? dirKey(locatedFilePath) : null),
    [locatedFilePath]
  )

  const executeSidebarSearch = useCallback(
    async (q: string, cs: boolean, ww: boolean, re: boolean): Promise<void> => {
      if ((workspaceFolders.length === 0 && openFilePaths.length === 0) || !q.trim()) {
        setSearchResults([])
        return
      }
      setSearching(true)
      try {
        const res = await window.markoraApi.library.searchInFolder({
          folderPath: workspaceFolders[0] || '',
          folderPaths: workspaceFolders,
          extraFilePaths: openFilePaths,
          includeFileNames: true,
          query: q,
          caseSensitive: cs,
          wholeWord: ww,
          useRegexp: re
        })
        setSearchResults(res)
      } finally {
        setSearching(false)
      }
    },
    [openFilePaths, workspaceFolders]
  )

  useEffect(() => {
    if (settings.sidebarTab !== 'search') return
    if (!searchQuery.trim()) {
      setSearchResults([])
      return
    }
    const timer = window.setTimeout(() => {
      void executeSidebarSearch(searchQuery, caseSensitive, wholeWord, useRegexp)
    }, 140)
    return () => window.clearTimeout(timer)
  }, [caseSensitive, executeSidebarSearch, searchQuery, settings.sidebarTab, useRegexp, wholeWord])

  const fileNameMatches = useMemo(() => searchResults.filter((r) => r.fileNameMatched), [searchResults])
  const contentMatches = useMemo(() => searchResults.filter((r) => r.matches.length > 0), [searchResults])

  const filteredOutline = useMemo(() => {
    const q = outlineFilter.trim().toLowerCase()
    const visible: OutlineItem[] = []
    let skipLevel = 99
    for (const item of outline) {
      if (q) {
        if (item.text.toLowerCase().includes(q)) visible.push(item)
        continue
      }
      if (item.level > skipLevel) continue
      skipLevel = 99
      visible.push(item)
      if (settings.canCollapseOutlinePanel && collapsedHeadings[item.id]) {
        skipLevel = item.level
      }
    }
    return visible
  }, [outline, outlineFilter, collapsedHeadings, settings.canCollapseOutlinePanel])

  const renderTreeNodes = (nodes: FileTreeNode[], mode: WorkspaceViewMode, depth = 0): React.ReactNode => {
    return nodes.map((node) => {
      const nodeKey = dirKey(node.path)
      const cacheKey = dirCacheKey(mode, node.path)
      const isExpanded = Boolean(expandedDirs[cacheKey])
      const isLoading = Boolean(loadingDirs[cacheKey])
      const childNodes = dirChildrenMap[cacheKey] ?? node.children
      const isActive = !node.isDirectory && activeFilePath?.toLowerCase() === node.path.toLowerCase()
      const isLocated = !node.isDirectory && Boolean(locatedFileKey && nodeKey === locatedFileKey)

      // In Directory mode, prominently distinguish:
      // 1) Active document's project folder (vivid blue card + "当前项目" badge)
      // 2) Other mounted workspace project folders (emerald card + "项目" badge)
      // 3) Ancestor folders leading to active/other projects (blue/emerald trail dots)
      const isWorkspaceRootNode = mode === 'directory' && node.isDirectory && workspaceRootKeySet.has(nodeKey)
      const isActiveWorkspaceNode = isWorkspaceRootNode && Boolean(activeWorkspaceKey && nodeKey === activeWorkspaceKey)
      const isActiveWorkspaceAncestor =
        mode === 'directory' &&
        node.isDirectory &&
        !isWorkspaceRootNode &&
        Boolean(activeWorkspaceRoot && isPathInsideFolder(activeWorkspaceRoot, node.path))
      const isWorkspaceAncestor =
        mode === 'directory' &&
        node.isDirectory &&
        !isWorkspaceRootNode &&
        !isActiveWorkspaceAncestor &&
        workspaceFolders.some((root) => isPathInsideFolder(root, node.path))

      const rowPaddingLeft = isWorkspaceRootNode ? Math.max(6, 10 + depth * 16 - 6) : 10 + depth * 16

      return (
        <div key={node.path}>
          <div
            className={`file-tree-node-row${isActive ? ' active' : ''}${isLocated ? ' is-located-flash' : ''}${isWorkspaceRootNode ? ' is-workspace-folder' : ''}${isActiveWorkspaceNode ? ' is-active-workspace' : ''}${isActiveWorkspaceAncestor ? ' is-active-workspace-ancestor' : isWorkspaceAncestor ? ' is-workspace-ancestor' : ''}`}
            data-filepath={nodeKey}
            data-file-kind={node.isDirectory ? 'directory' : node.fileKind || 'markdown'}
            data-workspace-match={
              isActiveWorkspaceNode
                ? 'active-root'
                : isWorkspaceRootNode
                  ? 'root'
                  : isActiveWorkspaceAncestor
                    ? 'active-ancestor'
                    : isWorkspaceAncestor
                      ? 'ancestor'
                      : ''
            }
            data-active-workspace={isActiveWorkspaceNode ? 'true' : undefined}
            style={{ paddingLeft: rowPaddingLeft }}
            title={node.path}
            onClick={() => {
              if (node.isDirectory) onToggleDirExpand(node.path)
              else onOpenFile(node.path)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              onContextMenuFile(node)
            }}
          >
            {node.isDirectory ? (
              <>
                {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                {isExpanded ? (
                  <FolderOpen
                    size={14}
                    className={
                      isActiveWorkspaceNode
                        ? 'dir-workspace-folder-icon is-active'
                        : isWorkspaceRootNode
                          ? 'dir-workspace-folder-icon'
                          : isActiveWorkspaceAncestor
                            ? 'dir-ancestor-folder-icon is-active'
                            : isWorkspaceAncestor
                              ? 'dir-ancestor-folder-icon'
                              : ''
                    }
                  />
                ) : (
                  <Folder
                    size={14}
                    className={
                      isActiveWorkspaceNode
                        ? 'dir-workspace-folder-icon is-active'
                        : isWorkspaceRootNode
                          ? 'dir-workspace-folder-icon'
                          : isActiveWorkspaceAncestor
                            ? 'dir-ancestor-folder-icon is-active'
                            : isWorkspaceAncestor
                              ? 'dir-ancestor-folder-icon'
                              : ''
                    }
                  />
                )}
                <span className="file-tree-node-name">{node.name}</span>
                {isWorkspaceRootNode && (
                  <span
                    className={`dir-workspace-badge${isActiveWorkspaceNode ? ' is-active' : ''}`}
                    data-testid="dir-workspace-badge"
                    data-active-workspace={isActiveWorkspaceNode ? 'true' : 'false'}
                  >
                    {isActiveWorkspaceNode ? (isZh ? '当前项目' : 'Active') : isZh ? '项目' : 'Project'}
                  </span>
                )}
                {isActiveWorkspaceAncestor && (
                  <span
                    className="dir-ancestor-dot is-active"
                    title={isZh ? '包含当前选中文档的项目' : 'Contains active document project'}
                  />
                )}
                {isWorkspaceAncestor && (
                  <span className="dir-ancestor-dot" title={isZh ? '包含已打开项目' : 'Contains open project'} />
                )}
              </>
            ) : (
              <>
                <span style={{ width: 13 }} />
                {renderFileKindIcon(node.fileKind)}
                <span className="file-tree-node-name">
                  {node.baseName}
                  <span className="file-node-title-ext-part">{node.ext}</span>
                </span>
              </>
            )}
          </div>
          {node.isDirectory && isExpanded && (
            isLoading && !childNodes ? (
              <div className="file-tree-status-row" style={{ paddingLeft: 26 + depth * 16 }}>
                {isZh ? '加载中…' : 'Loading…'}
              </div>
            ) : childNodes && childNodes.length > 0 ? (
              renderTreeNodes(childNodes, mode, depth + 1)
            ) : childNodes ? (
              <div className="file-tree-status-row" style={{ paddingLeft: 26 + depth * 16 }}>
                {isZh ? '（空目录）' : '(Empty)'}
              </div>
            ) : null
          )}
        </div>
      )
    })
  }

  const folderLabel = isMultiRoot
    ? isZh
      ? `工作区 (${workspaceFolders.length} 个项目)`
      : `Workspace (${workspaceFolders.length})`
    : primaryFolder
      ? folderDisplayName(primaryFolder)
      : t(loc, 'sidebar.openFolder')

  return (
    <aside id="typora-sidebar" data-testid="typora-sidebar" style={{ width: settings.sidebarWidth }}>
      <div className="info-panel-tab-wrapper">
        <div
          id="info-panel-tab-file"
          data-testid="sidebar-tab-files"
          className={`info-panel-tab${settings.sidebarTab === 'files' ? ' active' : ''}`}
          onClick={() => onChangeTab('files')}
        >
          {t(loc, 'sidebar.files')}
        </div>
        <div
          id="info-panel-tab-outline"
          data-testid="sidebar-tab-outline"
          className={`info-panel-tab${settings.sidebarTab === 'outline' ? ' active' : ''}`}
          onClick={() => onChangeTab('outline')}
        >
          {t(loc, 'sidebar.outline')}
        </div>
        <div
          id="info-panel-tab-search"
          data-testid="sidebar-tab-search"
          className={`info-panel-tab${settings.sidebarTab === 'search' ? ' active' : ''}`}
          onClick={() => onChangeTab('search')}
        >
          <Search size={14} />
        </div>
      </div>

      <div className="sidebar-content" id="sidebar-content">
        {settings.sidebarTab === 'files' && (
          <div id="file-library">
            {settings.useTreeStyle && (
              <div className="workspace-sticky-header">
                <div className="workspace-mode-bar" data-testid="workspace-mode-bar">
                  <button
                    type="button"
                    className={`workspace-mode-btn${workspaceViewMode === 'project' ? ' active' : ''}`}
                    data-testid="workspace-mode-project"
                    title={isZh ? '仅展示可读文档与图片，自动隐藏无可读内容的目录' : 'Show readable documents and images only'}
                    onClick={() => onChangeWorkspaceViewMode('project')}
                  >
                    <FolderKanban size={13} />
                    <span>{isZh ? '项目' : 'Project'}</span>
                  </button>
                  <button
                    type="button"
                    className={`workspace-mode-btn${workspaceViewMode === 'directory' ? ' active' : ''}`}
                    data-testid="workspace-mode-directory"
                    title={isZh ? '从磁盘根盘逐层展开浏览全部目录与文件' : 'Browse from drive roots down through all directories and files'}
                    onClick={() => onChangeWorkspaceViewMode('directory')}
                  >
                    <FolderTree size={13} />
                    <span>{isZh ? '目录' : 'Directory'}</span>
                  </button>
                </div>

                <div className="workspace-actions-bar" data-testid="workspace-actions-bar">
                  <div
                    className="workspace-actions-left"
                    data-testid={workspaceViewMode === 'directory' ? 'dir-drives-toolbar' : 'project-scope-caption'}
                  >
                    {workspaceViewMode === 'directory' ? (
                      <button
                        type="button"
                        className={`dir-all-drives-btn${showAllDrives ? ' active' : ''}`}
                        data-testid="toggle-all-drives-btn"
                        onClick={onToggleShowAllDrives}
                        title={isZh ? '切换仅显示当前涉及根盘 / 本机全部磁盘' : 'Toggle active drives vs all local drives'}
                      >
                        <HardDrive size={12} />
                        <span>
                          {showAllDrives
                            ? isZh
                              ? `全部(${directoryDriveRoots.length})`
                              : `All(${directoryDriveRoots.length})`
                            : isZh
                              ? `全部磁盘`
                              : `All Drives`}
                        </span>
                      </button>
                    ) : (
                      <span className="workspace-actions-caption">
                        {workspaceFolders.length > 1
                          ? isZh
                            ? `${workspaceFolders.length} 个项目`
                            : `${workspaceFolders.length} Projects`
                          : isZh
                            ? '当前项目'
                            : 'Project'}
                      </span>
                    )}
                  </div>

                  <div className="workspace-actions-group">
                    <button
                      type="button"
                      className="workspace-action-btn"
                      data-testid="ws-locate-active-btn"
                      disabled={!activeFilePath}
                      title={isZh ? '定位当前文档（自动展开途中目录）' : 'Select Opened File'}
                      onClick={onLocateActiveFile}
                    >
                      <LocateFixed size={13} />
                    </button>
                    <button
                      type="button"
                      className="workspace-action-btn"
                      data-testid="ws-expand-current-btn"
                      title={
                        workspaceViewMode === 'directory'
                          ? isZh
                            ? '展开当前项目目录'
                            : 'Expand Current Project Directory'
                          : isZh
                            ? '展开当前项目'
                            : 'Expand Current Project'
                      }
                      onClick={onExpandCurrentProject}
                    >
                      <ChevronsDown size={13} />
                    </button>
                    <button
                      type="button"
                      className="workspace-action-btn"
                      data-testid="ws-expand-all-btn"
                      title={
                        workspaceViewMode === 'directory'
                          ? isZh
                            ? '展开所有项目目录'
                            : 'Expand All Project Directories'
                          : isZh
                            ? '展开所有项目'
                            : 'Expand All Projects'
                      }
                      onClick={onExpandAllProjects}
                    >
                      <UnfoldVertical size={13} />
                    </button>
                    <button
                      type="button"
                      className="workspace-action-btn"
                      data-testid="ws-collapse-all-btn"
                      title={isZh ? '全部折叠' : 'Collapse All'}
                      onClick={onCollapseAll}
                    >
                      <FoldVertical size={13} />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {settings.useTreeStyle && workspaceViewMode === 'directory' ? (
              <div
                id="file-library-tree"
                data-testid="file-library-tree"
                data-view-mode="directory"
              >
                {directoryDriveRoots.length === 0 ? (
                  <div className="sidebar-empty">{isZh ? '未检测到可用磁盘根目录' : 'No drive roots available'}</div>
                ) : (
                  directoryDriveRoots.map((drive) => {
                    const cacheKey = dirCacheKey('directory', drive)
                    const isExpanded = Boolean(expandedDirs[cacheKey])
                    const isLoading = Boolean(loadingDirs[cacheKey])
                    const childNodes = dirChildrenMap[cacheKey]
                    const projectsOnDriveCount = workspaceFolders.filter((root) => isPathInsideFolder(root, drive)).length
                    const isActiveDrive = Boolean(
                      (activeWorkspaceRoot && isPathInsideFolder(activeWorkspaceRoot, drive)) ||
                        (!activeWorkspaceRoot && activeFilePath && isPathInsideFolder(activeFilePath, drive))
                    )
                    const hasOpenProject = projectsOnDriveCount > 0
                    const driveState = isActiveDrive ? 'active' : hasOpenProject ? 'has-project' : 'plain'
                    const driveBadgeText = isActiveDrive
                      ? hasOpenProject
                        ? isZh
                          ? `当前 · ${projectsOnDriveCount}项目`
                          : `Active · ${projectsOnDriveCount}`
                        : isZh
                          ? '当前文档'
                          : 'Active'
                      : hasOpenProject
                        ? isZh
                          ? `${projectsOnDriveCount} 项目`
                          : `${projectsOnDriveCount} Proj`
                        : isZh
                          ? '根盘'
                          : 'Drive'
                    return (
                      <div
                        key={drive}
                        className="dir-drive-section"
                        data-testid="dir-drive-section"
                        data-drive={drive}
                        data-drive-state={driveState}
                      >
                        <div
                          className={`dir-drive-root-header${isExpanded ? ' is-expanded' : ''}${isActiveDrive ? ' is-active-drive' : hasOpenProject ? ' has-open-project' : ' is-plain-drive'}`}
                          data-testid="dir-drive-root"
                          data-drive={drive}
                          data-drive-state={driveState}
                          title={
                            isActiveDrive
                              ? `${drive} (${isZh ? '当前选中文档所在磁盘' : 'Contains active document'})`
                              : hasOpenProject
                                ? `${drive} (${isZh ? `包含 ${projectsOnDriveCount} 个已打开项目` : `Contains ${projectsOnDriveCount} open project(s)`})`
                                : drive
                          }
                          onClick={() => onToggleDirExpand(drive)}
                        >
                          {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          <HardDrive size={14} className="dir-drive-icon" />
                          <span className="dir-drive-label">{drive}</span>
                          <span
                            className={`dir-drive-badge${isActiveDrive ? ' is-active-drive' : hasOpenProject ? ' has-open-project' : ''}`}
                            data-testid="dir-drive-badge"
                          >
                            {driveBadgeText}
                          </span>
                        </div>
                        {isExpanded && (
                          isLoading && !childNodes ? (
                            <div className="file-tree-status-row" style={{ paddingLeft: 26 }}>
                              {isZh ? '加载中…' : 'Loading…'}
                            </div>
                          ) : childNodes && childNodes.length > 0 ? (
                            renderTreeNodes(childNodes, 'directory', 1)
                          ) : childNodes ? (
                            <div className="file-tree-status-row" style={{ paddingLeft: 26 }}>
                              {isZh ? '（空目录）' : '(Empty)'}
                            </div>
                          ) : null
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            ) : workspaceFolders.length === 0 ? (
              <div className="sidebar-empty">
                <div>{t(loc, 'sidebar.noFolder')}</div>
                <button type="button" className="btn btn-primary" onClick={onOpenFolder}>
                  {t(loc, 'sidebar.openFolder')}
                </button>
              </div>
            ) : settings.useTreeStyle ? (
              <div
                id="file-library-tree"
                data-testid="file-library-tree"
                data-view-mode="project"
              >
                {isMultiRoot ? (
                  workspaceFolders.map((root) => {
                    const key = dirKey(root)
                    const cacheKey = dirCacheKey('project', root)
                    const isCollapsed = Boolean(collapsedRoots[key])
                    const nodes = dirChildrenMap[cacheKey] || []
                    const isLoading = Boolean(loadingDirs[cacheKey])
                    const isActiveRoot = Boolean(activeWorkspaceKey && key === activeWorkspaceKey)
                    return (
                      <div
                        key={root}
                        className={`workspace-root-section${isActiveRoot ? ' is-active-workspace' : ''}`}
                        data-testid="workspace-root-section"
                        data-root={root}
                        data-active-workspace={isActiveRoot ? 'true' : 'false'}
                      >
                        <div
                          className={`workspace-root-header${isActiveRoot ? ' is-active-workspace' : ''}`}
                          data-testid="workspace-root-header"
                          data-active-workspace={isActiveRoot ? 'true' : 'false'}
                          title={root}
                          onClick={() => onToggleRootCollapse(root)}
                        >
                          {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                          {isCollapsed ? (
                            <Folder size={14} className={isActiveRoot ? 'workspace-root-active-icon' : ''} />
                          ) : (
                            <FolderOpen size={14} className={isActiveRoot ? 'workspace-root-active-icon' : ''} />
                          )}
                          <span className="workspace-root-title">{folderDisplayName(root)}</span>
                          {isActiveRoot && (
                            <span
                              className="project-active-badge"
                              data-testid="project-active-workspace-badge"
                            >
                              {isZh ? '当前' : 'Active'}
                            </span>
                          )}
                          <div className="workspace-root-actions" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              className="workspace-root-action-btn"
                              title={t(loc, 'sidebar.newFile')}
                              onClick={() => onCreateFile(root)}
                            >
                              <FilePlus size={12} />
                            </button>
                            <button
                              type="button"
                              className="workspace-root-action-btn"
                              data-testid="remove-workspace-root-btn"
                              title={isZh ? '从工作区移除' : 'Remove from Workspace'}
                              onClick={() => onRemoveWorkspaceFolder(root)}
                            >
                              <X size={12} />
                            </button>
                          </div>
                        </div>
                        {!isCollapsed && (
                          isLoading && nodes.length === 0 ? (
                            <div className="file-tree-status-row" style={{ paddingLeft: 24 }}>
                              {isZh ? '加载中…' : 'Loading…'}
                            </div>
                          ) : nodes.length === 0 ? (
                            <div className="file-tree-status-row" style={{ paddingLeft: 24 }}>
                              {isZh ? '（无可读文档或图片）' : '(No readable docs or images)'}
                            </div>
                          ) : (
                            renderTreeNodes(nodes, 'project', 1)
                          )
                        )}
                      </div>
                    )
                  })
                ) : (
                  (() => {
                    const rootCacheKey = dirCacheKey('project', workspaceFolders[0])
                    const rootNodes = dirChildrenMap[rootCacheKey] || []
                    const isLoading = Boolean(loadingDirs[rootCacheKey])
                    if (isLoading && rootNodes.length === 0) {
                      return <div className="sidebar-empty">{isZh ? '加载中…' : 'Loading…'}</div>
                    }
                    if (rootNodes.length === 0) {
                      return (
                        <div className="sidebar-empty">
                          {isZh ? '当前目录暂无可读文档或图片' : 'No readable docs or images'}
                        </div>
                      )
                    }
                    return renderTreeNodes(rootNodes, 'project', 0)
                  })()
                )}
              </div>
            ) : (
              <div id="file-library-list" data-testid="file-library-list">
                {flatFiles.length === 0 ? (
                  <div className="sidebar-empty">{t(loc, 'sidebar.noFiles')}</div>
                ) : (
                  flatFiles.map((file) => {
                    const isActive = activeFilePath?.toLowerCase() === file.path.toLowerCase()
                    return (
                      <div
                        key={file.path}
                        className={`file-list-item${isActive ? ' active' : ''}`}
                        onClick={() => onOpenFile(file.path)}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          onContextMenuFile(file)
                        }}
                      >
                        <div className="file-list-item-file-name">
                          {file.baseName}
                          <span className="file-node-title-ext-part">{file.ext}</span>
                        </div>
                        {file.summary && <div className="file-list-item-summary">{file.summary}</div>}
                        <div className="file-list-item-meta">
                          <span>{file.parentPath}</span>
                          <span>{new Date(file.mtimeMs).toLocaleDateString()}</span>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            )}
          </div>
        )}

        {settings.sidebarTab === 'outline' && (
          <div id="outline-content" data-testid="outline-content">
            <input
              type="text"
              className="outline-filter-input"
              placeholder={t(loc, 'sidebar.filterOutline')}
              value={outlineFilter}
              onChange={(e) => setOutlineFilter(e.target.value)}
            />
            {filteredOutline.length === 0 ? (
              <div className="sidebar-empty">{t(loc, 'sidebar.outlineEmpty')}</div>
            ) : (
              filteredOutline.map((item, idx) => {
                const hasChildren =
                  settings.canCollapseOutlinePanel &&
                  idx + 1 < filteredOutline.length &&
                  filteredOutline[idx + 1].level > item.level
                const collapsed = Boolean(collapsedHeadings[item.id])
                const isActiveHeading =
                  activeHeadingIndex >= 0 && outline[activeHeadingIndex]?.id === item.id
                return (
                  <div
                    key={item.id}
                    className={`outline-item${isActiveHeading ? ' active' : ''}`}
                    style={{ paddingLeft: 8 + (item.level - 1) * 14 }}
                    onClick={() => onJumpToOutline(item.pos)}
                  >
                    {hasChildren ? (
                      <span
                        onClick={(e) => {
                          e.stopPropagation()
                          setCollapsedHeadings((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                        }}
                      >
                        {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                      </span>
                    ) : (
                      <span style={{ width: 12 }} />
                    )}
                    <span>{item.text}</span>
                  </div>
                )
              })
            )}
          </div>
        )}

        {settings.sidebarTab === 'search' && (
          <div id="file-library-search">
            <div className="sidebar-search-box">
              <div className="sidebar-search-input-row">
                <input
                  type="text"
                  data-testid="sidebar-search-input"
                  placeholder={isZh ? '搜索全部项目的文件名与正文…' : t(loc, 'sidebar.searchPlaceholder')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if (e.key === 'Enter') void executeSidebarSearch(searchQuery, caseSensitive, wholeWord, useRegexp)
                  }}
                />
                <button
                  type="button"
                  className={`search-opt-btn${caseSensitive ? ' active' : ''}`}
                  title={t(loc, 'search.caseSensitive')}
                  onClick={() => setCaseSensitive((v) => !v)}
                >
                  Aa
                </button>
                <button
                  type="button"
                  className={`search-opt-btn${wholeWord ? ' active' : ''}`}
                  title={t(loc, 'search.wholeWord')}
                  onClick={() => setWholeWord((v) => !v)}
                >
                  W
                </button>
                <button
                  type="button"
                  className={`search-opt-btn${useRegexp ? ' active' : ''}`}
                  title={t(loc, 'search.regexp')}
                  onClick={() => setUseRegexp((v) => !v)}
                >
                  .*
                </button>
              </div>
              <div className="sidebar-search-subbar">
                <span className="sidebar-search-scope">
                  {isZh
                    ? `范围：${workspaceFolders.length > 0 ? `${workspaceFolders.length} 个项目` : '已打开文档'}`
                    : `Scope: ${workspaceFolders.length > 0 ? `${workspaceFolders.length} projects` : 'Open files'}`}
                </span>
                <button
                  type="button"
                  className="sidebar-open-modal-btn"
                  data-testid="sidebar-open-global-search-btn"
                  title={isZh ? '打开全局搜索弹窗 (Ctrl+Shift+F)' : 'Open Global Search Modal (Ctrl+Shift+F)'}
                  onClick={onOpenGlobalSearch}
                >
                  <Maximize2 size={11} />
                  <span>{isZh ? '弹窗预览' : 'Modal'}</span>
                </button>
              </div>
            </div>
            <div>
              {workspaceFolders.length === 0 && openFilePaths.length === 0 ? (
                <div className="sidebar-empty">{t(loc, 'sidebar.noFolder')}</div>
              ) : searching ? (
                <div className="sidebar-empty">{isZh ? '正在搜索全部项目…' : 'Searching…'}</div>
              ) : searchResults.length === 0 && searchQuery.trim() ? (
                <div className="sidebar-empty">{t(loc, 'sidebar.noSearchResult')}</div>
              ) : (
                <>
                  {fileNameMatches.length > 0 && (
                    <div className="search-section-block" data-testid="sidebar-search-filenames">
                      <div className="search-section-header">
                        {isZh ? `文件名命中 (${fileNameMatches.length})` : `Files (${fileNameMatches.length})`}
                      </div>
                      {fileNameMatches.map((group) => (
                        <div
                          key={`fn-${group.filePath}`}
                          className="search-filename-hit"
                          title={group.filePath}
                          onClick={() => onOpenFile(group.filePath)}
                        >
                          <FileText size={13} className="search-hit-icon" />
                          <span className="search-filename-hit-text">
                            {renderHighlightedText(group.fileName, searchQuery, { caseSensitive, useRegexp })}
                          </span>
                          {group.projectName && (
                            <span className="search-project-badge">{group.projectName}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {contentMatches.length > 0 && (
                    <div className="search-section-block" data-testid="sidebar-search-content">
                      <div className="search-section-header">
                        {isZh
                          ? `文档内容命中 (${contentMatches.reduce((acc, g) => acc + g.matches.length, 0)})`
                          : `Content (${contentMatches.reduce((acc, g) => acc + g.matches.length, 0)})`}
                      </div>
                      {contentMatches.map((group) => (
                        <div key={group.filePath} className="search-result-group">
                          <div className="search-result-file" title={group.filePath} onClick={() => onOpenFile(group.filePath)}>
                            <span className="search-result-file-name">{group.fileName}</span>
                            <span className="search-result-file-meta">
                              {group.projectName && (
                                <span className="search-project-badge">{group.projectName}</span>
                              )}
                              <span style={{ opacity: 0.6 }}>{group.matches.length}</span>
                            </span>
                          </div>
                          {group.matches.map((m, i) => (
                            <div
                              key={`${m.line}-${i}`}
                              className="search-result-line"
                              onClick={() => onJumpToSearchMatch(group.filePath, m.line)}
                            >
                              <span className="search-result-linenum">L{m.line}:</span>
                              <span>
                                {renderHighlightedText(m.lineText, searchQuery, {
                                  caseSensitive,
                                  wholeWord,
                                  useRegexp
                                })}
                              </span>
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>

      <div id="ty-sidebar-footer">
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          {primaryFolder && (
            <>
              <button
                type="button"
                className="sidebar-footer-btn"
                title={t(loc, 'sidebar.newFile')}
                onClick={() => onCreateFile(primaryFolder)}
              >
                <FilePlus size={14} />
              </button>
              <button
                type="button"
                className="sidebar-footer-btn"
                title={t(loc, 'sidebar.newFolder')}
                onClick={() => onCreateFolder(primaryFolder)}
              >
                <FolderPlus size={14} />
              </button>
            </>
          )}
        </div>

        <div ref={footerMenuRef} style={{ position: 'relative' }}>
          <button
            type="button"
            className="sidebar-footer-btn"
            onClick={() => setFooterMenuOpen((v) => !v)}
            title={workspaceFolders.join('\n') || t(loc, 'sidebar.openFolder')}
          >
            <span>{folderLabel}</span>
            <MoreVertical size={13} />
          </button>

          {footerMenuOpen && (
            <div
              style={{
                position: 'absolute',
                bottom: 36,
                left: -60,
                width: 230,
                background: 'var(--bg-color)',
                color: 'var(--text-color)',
                border: '1px solid var(--window-border-color)',
                borderRadius: 7,
                boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
                padding: '6px 0',
                zIndex: 70,
                fontSize: 12.5
              }}
            >
              <div
                style={{ padding: '6px 12px', cursor: 'pointer' }}
                onClick={() => {
                  setFooterMenuOpen(false)
                  onOpenFolder()
                }}
              >
                {t(loc, 'sidebar.openFolder')}
              </div>
              {workspaceFolders.length > 0 && (
                <div
                  style={{ padding: '6px 12px', cursor: 'pointer' }}
                  onClick={() => {
                    setFooterMenuOpen(false)
                    onAddFolderToWorkspace()
                  }}
                >
                  {isZh ? '将文件夹添加到工作区…' : 'Add Folder to Workspace…'}
                </div>
              )}
              {primaryFolder && (
                <>
                  <div
                    style={{ padding: '6px 12px', cursor: 'pointer' }}
                    onClick={() => {
                      setFooterMenuOpen(false)
                      onRefreshFolder()
                    }}
                  >
                    {t(loc, 'sidebar.refresh')}
                  </div>
                  <div
                    style={{ padding: '6px 12px', cursor: 'pointer' }}
                    onClick={() => {
                      setFooterMenuOpen(false)
                      void window.markoraApi.system.revealInExplorer(primaryFolder)
                    }}
                  >
                    {t(loc, 'sidebar.revealExplorer')}
                  </div>
                  <div style={{ borderTop: '1px solid rgba(128,128,128,0.18)', margin: '5px 0' }} />
                  <div style={{ padding: '4px 12px', opacity: 0.6, fontSize: 11 }}>Sort</div>
                  {(['natural', 'name', 'mtime', 'ctime'] as const).map((sortKey) => (
                    <div
                      key={sortKey}
                      style={{
                        padding: '5px 12px',
                        cursor: 'pointer',
                        fontWeight: settings.treeSortType === sortKey ? 600 : 400
                      }}
                      onClick={() => {
                        onUpdateSettings({
                          treeSortType: sortKey,
                          listSortType: sortKey,
                          treeSortDir: settings.treeSortType === sortKey && settings.treeSortDir === 'asc' ? 'desc' : 'asc'
                        })
                        setFooterMenuOpen(false)
                      }}
                    >
                      {sortKey === 'natural'
                        ? t(loc, 'sidebar.sortNatural')
                        : sortKey === 'name'
                          ? t(loc, 'sidebar.sortName')
                          : sortKey === 'mtime'
                            ? t(loc, 'sidebar.sortMtime')
                            : t(loc, 'sidebar.sortCtime')}
                    </div>
                  ))}
                </>
              )}
              {settings.recentFolders.length > 0 && (
                <>
                  <div style={{ borderTop: '1px solid rgba(128,128,128,0.18)', margin: '5px 0' }} />
                  <div style={{ padding: '4px 12px', opacity: 0.6, fontSize: 11 }}>{t(loc, 'sidebar.recentLocations')}</div>
                  {settings.recentFolders.slice(0, 6).map((rf) => (
                    <div
                      key={rf}
                      title={rf}
                      style={{
                        padding: '5px 12px',
                        cursor: 'pointer',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap'
                      }}
                      onClick={() => {
                        setFooterMenuOpen(false)
                        onSwitchFolder(rf)
                      }}
                    >
                      {folderDisplayName(rf)}
                    </div>
                  ))}
                </>
              )}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          {primaryFolder && (
            <button type="button" className="sidebar-footer-btn" title={t(loc, 'sidebar.refresh')} onClick={onRefreshFolder}>
              <RefreshCw size={13} />
            </button>
          )}
          <button
            type="button"
            id="switch-file-list-btn"
            className="sidebar-footer-btn"
            title={settings.useTreeStyle ? t(loc, 'sidebar.switchList') : t(loc, 'sidebar.switchTree')}
            onClick={onToggleTreeStyle}
          >
            {settings.useTreeStyle ? <List size={14} /> : <FolderTree size={14} />}
          </button>
        </div>
      </div>
    </aside>
  )
}
