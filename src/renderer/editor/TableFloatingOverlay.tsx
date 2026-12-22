import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  GripHorizontal,
  GripVertical,
  Grid2x2,
  MoreVertical,
  Trash2
} from 'lucide-react'
import type { EditorView } from 'prosemirror-view'
import { t } from '@shared/i18n'
import type { ContextMenuAnchor, LocaleCode } from '@shared/types'
import { markoraSchema } from './schema'
import { tableCommands, type ActiveTableInfo } from './commands'

interface TableFloatingOverlayProps {
  viewRef: React.RefObject<EditorView | null>
  contentScrollRef: React.RefObject<HTMLElement | null>
  readonly: boolean
  sourceMode: boolean
  locale: LocaleCode
  activeTableInfo: ActiveTableInfo | null
  selectionVersion: number
  onActionDone: () => void
  onOpenMoreMenu: (anchor: ContextMenuAnchor) => void
}

interface ToolbarRect {
  top: number
  left: number
  flipPopoverUp: boolean
  visible: boolean
}

interface HoverCellState {
  tableEl: HTMLTableElement
  tablePos: number
  rowEl: HTMLTableRowElement
  rowIdx: number
  colIdx: number
  tableRect: DOMRect
  rowRect: DOMRect
  colRect: DOMRect
}

interface DragState {
  kind: 'row' | 'col'
  tableEl: HTMLTableElement
  tablePos: number
  fromIdx: number
  insertIdx: number
  indicatorPos: number
  tableRect: DOMRect
}

const GRID_MAX = 8

function resolveTableElement(view: EditorView, tablePos: number): HTMLTableElement | null {
  try {
    const dom = view.nodeDOM(tablePos)
    if (!dom) return null
    if (dom instanceof HTMLTableElement) return dom
    if (dom instanceof HTMLElement) {
      const inner = dom.querySelector('table')
      if (inner instanceof HTMLTableElement) return inner
    }
  } catch {
    return null
  }
  return null
}

function resolveTablePosFromDom(view: EditorView, tableEl: HTMLTableElement): number | null {
  try {
    const rawPos = view.posAtDOM(tableEl, 0)
    const directNode = view.state.doc.nodeAt(rawPos)
    if (directNode && directNode.type === markoraSchema.nodes.table) {
      return rawPos
    }
    const $pos = view.state.doc.resolve(Math.max(0, Math.min(rawPos, view.state.doc.content.size)))
    for (let d = $pos.depth; d >= 1; d--) {
      if ($pos.node(d).type === markoraSchema.nodes.table) {
        return $pos.before(d)
      }
    }
  } catch {
    return null
  }
  return null
}

function getAllTableRows(tableEl: HTMLTableElement): HTMLTableRowElement[] {
  return Array.from(tableEl.querySelectorAll('tr')).filter(
    (tr) => tr.closest('table') === tableEl
  ) as HTMLTableRowElement[]
}

export const TableFloatingOverlay: React.FC<TableFloatingOverlayProps> = ({
  viewRef,
  contentScrollRef,
  readonly,
  sourceMode,
  locale,
  activeTableInfo,
  selectionVersion,
  onActionDone,
  onOpenMoreMenu
}) => {
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const resizeBtnRef = useRef<HTMLButtonElement | null>(null)
  const moreBtnRef = useRef<HTMLButtonElement | null>(null)

  const [toolbarRect, setToolbarRect] = useState<ToolbarRect>({
    top: 0,
    left: 0,
    flipPopoverUp: false,
    visible: false
  })
  const [resizeOpen, setResizeOpen] = useState(false)
  const [hoverGrid, setHoverGrid] = useState<{ rows: number; cols: number } | null>(null)
  const [inputRows, setInputRows] = useState(2)
  const [inputCols, setInputCols] = useState(2)

  const [hoverState, setHoverState] = useState<HoverCellState | null>(null)
  const [dragState, setDragState] = useState<DragState | null>(null)
  const dragStateRef = useRef<DragState | null>(null)
  dragStateRef.current = dragState

  const showToolbar = Boolean(activeTableInfo && !readonly && !sourceMode)

  // Close resize popover whenever table changes or toolbar hides
  useEffect(() => {
    setResizeOpen(false)
    setHoverGrid(null)
  }, [activeTableInfo?.tablePos, showToolbar])

  useEffect(() => {
    if (resizeOpen && activeTableInfo) {
      setInputRows(activeTableInfo.rows)
      setInputCols(activeTableInfo.cols)
      setHoverGrid(null)
    }
  }, [resizeOpen, activeTableInfo])

  // Real-time anchored & viewport-clamped toolbar measurement
  const recomputeToolbarPosition = useCallback(() => {
    const view = viewRef.current
    const container = contentScrollRef.current
    if (!view || !container || !activeTableInfo || readonly || sourceMode) {
      setToolbarRect((prev) => (prev.visible ? { ...prev, visible: false } : prev))
      return
    }
    const tableEl = resolveTableElement(view, activeTableInfo.tablePos)
    if (!tableEl) {
      setToolbarRect((prev) => (prev.visible ? { ...prev, visible: false } : prev))
      return
    }

    const cRect = container.getBoundingClientRect()
    const tRect = tableEl.getBoundingClientRect()
    const barH = toolbarRef.current?.offsetHeight || 34
    const barW = toolbarRef.current?.offsetWidth || 340
    const gap = 8

    // Hide cleanly when the table is completely scrolled outside <content> viewport
    if (tRect.bottom < cRect.top + barH + 8 || tRect.top > cRect.bottom - 8) {
      setToolbarRect((prev) => (prev.visible ? { ...prev, visible: false } : prev))
      return
    }

    const idealTop = tRect.top - barH - gap
    const clampedTop = Math.max(cRect.top + 6, Math.min(idealTop, tRect.bottom - barH - 4))
    const clampedLeft = Math.max(cRect.left + 8, Math.min(tRect.left, Math.max(cRect.left + 8, cRect.right - barW - 8)))
    const flipPopoverUp = window.innerHeight - (clampedTop + barH) < 280

    setToolbarRect({
      top: Math.round(clampedTop),
      left: Math.round(clampedLeft),
      flipPopoverUp,
      visible: true
    })
  }, [activeTableInfo, contentScrollRef, readonly, sourceMode, viewRef])

  useLayoutEffect(() => {
    recomputeToolbarPosition()
  }, [recomputeToolbarPosition, selectionVersion, activeTableInfo?.rows, activeTableInfo?.cols, activeTableInfo?.align])

  useEffect(() => {
    if (!showToolbar) return
    const container = contentScrollRef.current
    if (!container) return
    let rafId = 0
    const schedule = (): void => {
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        rafId = 0
        recomputeToolbarPosition()
      })
    }
    container.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule, { passive: true })
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      container.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
    }
  }, [contentScrollRef, recomputeToolbarPosition, showToolbar])

  // Close resize popover when clicking outside
  useEffect(() => {
    if (!resizeOpen) return
    const onDocDown = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.md-table-resize-popover') || target?.closest('[data-testid="table-resize-btn"]')) {
        return
      }
      setResizeOpen(false)
    }
    document.addEventListener('mousedown', onDocDown, true)
    return () => document.removeEventListener('mousedown', onDocDown, true)
  }, [resizeOpen])

  // Typora-style hover row-left / col-top drag handles
  useEffect(() => {
    if (readonly || sourceMode) {
      setHoverState(null)
      return
    }
    const container = contentScrollRef.current
    if (!container) return

    const onMouseMove = (e: MouseEvent): void => {
      if (dragStateRef.current) return
      const target = e.target as HTMLElement | null
      if (!target) {
        setHoverState(null)
        return
      }
      // Keep current handles alive while pointer sits on a handle itself
      if (target.closest('.table-drag-handle-row, .table-drag-handle-col')) {
        return
      }
      const cell = target.closest('td, th') as HTMLTableCellElement | null
      const tableEl = cell?.closest('table') as HTMLTableElement | null
      if (!cell || !tableEl || !tableEl.closest('#write')) {
        setHoverState(null)
        return
      }
      const rowEl = cell.closest('tr') as HTMLTableRowElement | null
      const view = viewRef.current
      if (!rowEl || !view) {
        setHoverState(null)
        return
      }
      const rows = getAllTableRows(tableEl)
      const rowIdx = rows.indexOf(rowEl)
      const colIdx = cell.cellIndex
      if (rowIdx < 0 || colIdx < 0) {
        setHoverState(null)
        return
      }
      const tablePos = resolveTablePosFromDom(view, tableEl)
      if (tablePos === null) {
        setHoverState(null)
        return
      }
      const tableRect = tableEl.getBoundingClientRect()
      const rowRect = rowEl.getBoundingClientRect()
      const colRect = cell.getBoundingClientRect()
      setHoverState({
        tableEl,
        tablePos,
        rowEl,
        rowIdx,
        colIdx,
        tableRect,
        rowRect,
        colRect
      })
    }

    const onMouseLeave = (): void => {
      if (!dragStateRef.current) setHoverState(null)
    }
    const onScroll = (): void => {
      if (!dragStateRef.current) setHoverState(null)
    }

    container.addEventListener('mousemove', onMouseMove, { passive: true })
    container.addEventListener('mouseleave', onMouseLeave)
    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      container.removeEventListener('mousemove', onMouseMove)
      container.removeEventListener('mouseleave', onMouseLeave)
      container.removeEventListener('scroll', onScroll)
    }
  }, [contentScrollRef, readonly, sourceMode, viewRef])

  const startDrag = (kind: 'row' | 'col', e: React.MouseEvent): void => {
    if (e.button !== 0 || !hoverState) return
    e.preventDefault()
    e.stopPropagation()

    const { tableEl, tablePos, rowIdx, colIdx, tableRect } = hoverState
    const initialFrom = kind === 'row' ? rowIdx : colIdx
    const initialInsert = initialFrom
    const rows = getAllTableRows(tableEl)
    const headerCells = rows[0] ? Array.from(rows[0].children) as HTMLElement[] : []
    const initialIndicator =
      kind === 'row'
        ? rows[initialFrom]?.getBoundingClientRect().top ?? tableRect.top
        : headerCells[initialFrom]?.getBoundingClientRect().left ?? tableRect.left

    const nextDrag: DragState = {
      kind,
      tableEl,
      tablePos,
      fromIdx: initialFrom,
      insertIdx: initialInsert,
      indicatorPos: initialIndicator,
      tableRect
    }
    setDragState(nextDrag)
    dragStateRef.current = nextDrag

    const onMove = (ev: MouseEvent): void => {
      const cur = dragStateRef.current
      if (!cur) return
      const curTableRect = cur.tableEl.getBoundingClientRect()
      if (cur.kind === 'row') {
        const curRows = getAllTableRows(cur.tableEl)
        if (curRows.length === 0) return
        let insertIdx = curRows.length
        let indicatorPos = curRows[curRows.length - 1].getBoundingClientRect().bottom
        for (let i = 0; i < curRows.length; i++) {
          const r = curRows[i].getBoundingClientRect()
          if (ev.clientY < r.top + r.height / 2) {
            insertIdx = i
            indicatorPos = r.top
            break
          }
        }
        const updated: DragState = { ...cur, insertIdx, indicatorPos, tableRect: curTableRect }
        dragStateRef.current = updated
        setDragState(updated)
      } else {
        const curRows = getAllTableRows(cur.tableEl)
        const curHeaders = curRows[0] ? (Array.from(curRows[0].children) as HTMLElement[]) : []
        if (curHeaders.length === 0) return
        let insertIdx = curHeaders.length
        let indicatorPos = curHeaders[curHeaders.length - 1].getBoundingClientRect().right
        for (let i = 0; i < curHeaders.length; i++) {
          const c = curHeaders[i].getBoundingClientRect()
          if (ev.clientX < c.left + c.width / 2) {
            insertIdx = i
            indicatorPos = c.left
            break
          }
        }
        const updated: DragState = { ...cur, insertIdx, indicatorPos, tableRect: curTableRect }
        dragStateRef.current = updated
        setDragState(updated)
      }
    }

    const onUp = (): void => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      const finished = dragStateRef.current
      dragStateRef.current = null
      setDragState(null)
      setHoverState(null)
      const view = viewRef.current
      if (!finished || !view) return
      const freshPos = resolveTablePosFromDom(view, finished.tableEl) ?? finished.tablePos
      const maxCount =
        finished.kind === 'row'
          ? getAllTableRows(finished.tableEl).length
          : (getAllTableRows(finished.tableEl)[0]?.children.length ?? 0)
      if (maxCount <= 1) return
      const rawTarget = finished.insertIdx > finished.fromIdx ? finished.insertIdx - 1 : finished.insertIdx
      const toIdx = Math.max(0, Math.min(rawTarget, maxCount - 1))
      if (toIdx === finished.fromIdx) return
      if (finished.kind === 'row') {
        tableCommands.reorderTableRow(freshPos, finished.fromIdx, toIdx)(view.state, view.dispatch)
      } else {
        tableCommands.reorderTableCol(freshPos, finished.fromIdx, toIdx)(view.state, view.dispatch)
      }
      view.focus()
      onActionDone()
    }

    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }

  const runTableCmd = (
    fn: (s: EditorView['state'], d?: EditorView['dispatch']) => boolean
  ): void => {
    const view = viewRef.current
    if (!view) return
    fn(view.state, view.dispatch)
    view.focus()
    onActionDone()
  }

  const applyResize = (rows: number, cols: number): void => {
    const safeRows = Math.max(1, Math.min(50, Math.round(rows) || 1))
    const safeCols = Math.max(1, Math.min(20, Math.round(cols) || 1))
    runTableCmd(tableCommands.resizeTable(safeRows, safeCols))
    setResizeOpen(false)
    setHoverGrid(null)
  }

  const preserveFocusOnToolbarDown = (e: React.MouseEvent): void => {
    const target = e.target as HTMLElement | null
    if (target && target.closest('input, textarea, select')) return
    e.preventDefault()
  }

  const activeRows = hoverGrid ? hoverGrid.rows : activeTableInfo?.rows ?? 2
  const activeCols = hoverGrid ? hoverGrid.cols : activeTableInfo?.cols ?? 2

  return (
    <>
      {showToolbar && activeTableInfo && toolbarRect.visible && (
        <div
          ref={toolbarRef}
          className="table-floating-toolbar"
          contentEditable={false}
          data-testid="table-floating-toolbar"
          style={{
            top: `${toolbarRect.top}px`,
            left: `${toolbarRect.left}px`
          }}
          onMouseDown={preserveFocusOnToolbarDown}
        >
          <div className="table-resize-anchor">
            <button
              ref={resizeBtnRef}
              type="button"
              className={`table-tb-btn table-resize-btn${resizeOpen ? ' active' : ''}`}
              data-testid="table-resize-btn"
              title={t(locale, 'table.resize')}
              onClick={() => setResizeOpen((v) => !v)}
            >
              <Grid2x2 size={13} />
              <span className="table-resize-dim">
                {activeTableInfo.rows}×{activeTableInfo.cols}
              </span>
            </button>
            {resizeOpen && (
              <div
                className={`md-table-resize-popover${toolbarRect.flipPopoverUp ? ' flip-up' : ''}`}
                data-testid="table-resize-popover"
                onMouseLeave={() => setHoverGrid(null)}
              >
                <div className="md-grid-board">
                  {Array.from({ length: GRID_MAX }, (_, rIdx) => (
                    <div key={rIdx} className="md-grid-row">
                      {Array.from({ length: GRID_MAX }, (_, cIdx) => {
                        const r = rIdx + 1
                        const c = cIdx + 1
                        const isExisting = r <= activeTableInfo.rows && c <= activeTableInfo.cols
                        const isHoverActive = hoverGrid ? r <= hoverGrid.rows && c <= hoverGrid.cols : false
                        return (
                          <button
                            key={cIdx}
                            type="button"
                            className={`md-grid-cell${isExisting ? ' md-grid-ext' : ''}${isHoverActive ? ' md-active' : ''}`}
                            data-grid-row={r}
                            data-grid-col={c}
                            onMouseEnter={() => {
                              setHoverGrid({ rows: r, cols: c })
                              setInputRows(r)
                              setInputCols(c)
                            }}
                            onClick={() => applyResize(r, c)}
                            aria-label={`${r}×${c}`}
                          />
                        )
                      })}
                    </div>
                  ))}
                </div>
                <div className="md-grid-inputs">
                  <label className="md-grid-input-label">
                    <span>{t(locale, 'table.cols')}</span>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      data-testid="table-resize-cols"
                      value={hoverGrid ? activeCols : inputCols}
                      onChange={(e) => {
                        setHoverGrid(null)
                        setInputCols(Number(e.target.value) || 1)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          applyResize(inputRows, inputCols)
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          setResizeOpen(false)
                          viewRef.current?.focus()
                        }
                      }}
                    />
                  </label>
                  <label className="md-grid-input-label">
                    <span>{t(locale, 'table.rows')}</span>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      data-testid="table-resize-rows"
                      value={hoverGrid ? activeRows : inputRows}
                      onChange={(e) => {
                        setHoverGrid(null)
                        setInputRows(Number(e.target.value) || 1)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          applyResize(inputRows, inputCols)
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          setResizeOpen(false)
                          viewRef.current?.focus()
                        }
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btn-primary md-grid-apply-btn"
                    data-testid="table-resize-apply"
                    onClick={() => applyResize(inputRows, inputCols)}
                  >
                    {t(locale, 'ok')}
                  </button>
                </div>
              </div>
            )}
          </div>

          <span className="table-tb-sep" />

          <button
            type="button"
            className={`table-tb-btn${activeTableInfo.align === 'left' ? ' active' : ''}`}
            data-testid="table-align-left"
            title={t(locale, 'table.alignLeft')}
            onClick={() => runTableCmd(tableCommands.setTableColumnAlignToggle('left'))}
          >
            <AlignLeft size={13} />
          </button>
          <button
            type="button"
            className={`table-tb-btn${activeTableInfo.align === 'center' ? ' active' : ''}`}
            data-testid="table-align-center"
            title={t(locale, 'table.alignCenter')}
            onClick={() => runTableCmd(tableCommands.setTableColumnAlignToggle('center'))}
          >
            <AlignCenter size={13} />
          </button>
          <button
            type="button"
            className={`table-tb-btn${activeTableInfo.align === 'right' ? ' active' : ''}`}
            data-testid="table-align-right"
            title={t(locale, 'table.alignRight')}
            onClick={() => runTableCmd(tableCommands.setTableColumnAlignToggle('right'))}
          >
            <AlignRight size={13} />
          </button>

          <span className="table-tb-sep" />

          <button
            type="button"
            className="table-tb-btn table-tb-text"
            data-testid="table-add-row-btn"
            title={t(locale, 'table.addRowBelow')}
            onClick={() => runTableCmd(tableCommands.addRowAfter)}
          >
            {locale === 'zh-CN' ? '+行' : '+R'}
          </button>
          <button
            type="button"
            className="table-tb-btn table-tb-text"
            data-testid="table-add-col-btn"
            title={t(locale, 'table.addColAfter')}
            onClick={() => runTableCmd(tableCommands.addColumnAfter)}
          >
            {locale === 'zh-CN' ? '+列' : '+C'}
          </button>
          <button
            type="button"
            className="table-tb-btn table-tb-text"
            data-testid="table-del-row-btn"
            title={t(locale, 'table.deleteRow')}
            disabled={activeTableInfo.rows <= 1}
            onClick={() => runTableCmd(tableCommands.deleteRow)}
          >
            {locale === 'zh-CN' ? '-行' : '-R'}
          </button>
          <button
            type="button"
            className="table-tb-btn table-tb-text"
            data-testid="table-del-col-btn"
            title={t(locale, 'table.deleteCol')}
            disabled={activeTableInfo.cols <= 1}
            onClick={() => runTableCmd(tableCommands.deleteColumn)}
          >
            {locale === 'zh-CN' ? '-列' : '-C'}
          </button>

          <span className="table-tb-sep" />

          <button
            ref={moreBtnRef}
            type="button"
            className="table-tb-btn"
            data-testid="table-more-btn"
            title={t(locale, 'table.moreActions')}
            onClick={() => {
              const r = moreBtnRef.current?.getBoundingClientRect()
              if (r) onOpenMoreMenu({ x: Math.round(r.left), y: Math.round(r.bottom + 4) })
            }}
          >
            <MoreVertical size={13} />
          </button>
          <button
            type="button"
            className="table-tb-btn table-tb-danger"
            data-testid="table-delete-btn"
            title={t(locale, 'table.deleteTable')}
            onClick={() => runTableCmd(tableCommands.deleteTable)}
          >
            <Trash2 size={13} />
          </button>
        </div>
      )}

      {/* Subtle Typora-style row-left & col-top drag-reorder handles */}
      {!readonly && !sourceMode && hoverState && !dragState && (
        <>
          <div
            className="table-drag-handle-row"
            data-testid="table-row-drag-handle"
            style={{
              top: `${Math.round(hoverState.rowRect.top)}px`,
              left: `${Math.round(hoverState.tableRect.left - 18)}px`,
              height: `${Math.round(hoverState.rowRect.height)}px`
            }}
            onMouseDown={(e) => startDrag('row', e)}
          >
            <GripVertical size={12} />
          </div>
          <div
            className="table-drag-handle-col"
            data-testid="table-col-drag-handle"
            style={{
              top: `${Math.round(hoverState.tableRect.top - 9)}px`,
              left: `${Math.round(hoverState.colRect.left + hoverState.colRect.width / 2 - 14)}px`,
              width: '28px'
            }}
            onMouseDown={(e) => startDrag('col', e)}
          >
            <GripHorizontal size={12} />
          </div>
        </>
      )}

      {/* Drag insertion guide line */}
      {dragState && dragState.kind === 'row' && (
        <div
          className="table-drop-indicator-row"
          style={{
            top: `${Math.round(dragState.indicatorPos)}px`,
            left: `${Math.round(dragState.tableRect.left)}px`,
            width: `${Math.round(dragState.tableRect.width)}px`
          }}
        />
      )}
      {dragState && dragState.kind === 'col' && (
        <div
          className="table-drop-indicator-col"
          style={{
            top: `${Math.round(dragState.tableRect.top)}px`,
            left: `${Math.round(dragState.indicatorPos)}px`,
            height: `${Math.round(dragState.tableRect.height)}px`
          }}
        />
      )}
    </>
  )
}
