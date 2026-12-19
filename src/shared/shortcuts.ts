import { DEFAULT_KEY_BINDINGS } from './defaults'

export type ShortcutCategory = 'file' | 'edit' | 'paragraph' | 'format' | 'table' | 'view'

export interface ShortcutCatalogEntry {
  id: string
  category: ShortcutCategory
  labelZh: string
  labelEn: string
  command: string
  payload?: unknown
  scope: 'app' | 'editor'
}

export const SHORTCUT_CATALOG: ShortcutCatalogEntry[] = [
  // File
  { id: 'New', category: 'file', labelZh: '新建文档', labelEn: 'New Document', command: 'file:new', scope: 'app' },
  { id: 'New Window', category: 'file', labelZh: '新建窗口', labelEn: 'New Window', command: 'file:new-window', scope: 'app' },
  { id: 'Open', category: 'file', labelZh: '打开文件', labelEn: 'Open File', command: 'file:open', scope: 'app' },
  { id: 'Open Quickly', category: 'file', labelZh: '快速打开', labelEn: 'Open Quickly', command: 'file:quick-open', scope: 'app' },
  { id: 'Save', category: 'file', labelZh: '保存', labelEn: 'Save', command: 'file:save', scope: 'app' },
  { id: 'Save As', category: 'file', labelZh: '另存为', labelEn: 'Save As', command: 'file:save-as', scope: 'app' },
  { id: 'Close', category: 'file', labelZh: '关闭当前标签页/窗口', labelEn: 'Close Tab / Window', command: 'file:close', scope: 'app' },
  { id: 'Preferences', category: 'file', labelZh: '打开偏好设置', labelEn: 'Preferences', command: 'app:preferences', scope: 'app' },

  // Edit & Selection
  { id: 'Undo', category: 'edit', labelZh: '撤销', labelEn: 'Undo', command: 'edit:undo', scope: 'editor' },
  { id: 'Redo', category: 'edit', labelZh: '重做', labelEn: 'Redo', command: 'edit:redo', scope: 'editor' },
  { id: 'Select All', category: 'edit', labelZh: '全选', labelEn: 'Select All', command: 'edit:select-all', scope: 'editor' },
  { id: 'Select Line', category: 'edit', labelZh: '选中当前行 / 段落', labelEn: 'Select Line / Block', command: 'edit:select-line', scope: 'editor' },
  { id: 'Select Word', category: 'edit', labelZh: '选中当前词', labelEn: 'Select Word', command: 'edit:select-word', scope: 'editor' },
  { id: 'Delete Block', category: 'edit', labelZh: '删除当前行 / 块', labelEn: 'Delete Block / Line', command: 'edit:delete-block', scope: 'editor' },
  { id: 'Move Block Up', category: 'edit', labelZh: '上移当前段落 / 列表项 / 代码行', labelEn: 'Move Block / Line Up', command: 'edit:move-up', scope: 'editor' },
  { id: 'Move Block Down', category: 'edit', labelZh: '下移当前段落 / 列表项 / 代码行', labelEn: 'Move Block / Line Down', command: 'edit:move-down', scope: 'editor' },
  { id: 'Copy as Markdown', category: 'edit', labelZh: '复制为 Markdown', labelEn: 'Copy as Markdown', command: 'edit:copy-markdown', scope: 'app' },
  { id: 'Paste as Plain Text', category: 'edit', labelZh: '粘贴为纯文本', labelEn: 'Paste as Plain Text', command: 'edit:paste-plain', scope: 'app' },
  { id: 'Find', category: 'edit', labelZh: '页内查找', labelEn: 'Find', command: 'edit:find', scope: 'app' },
  { id: 'Find and Replace', category: 'edit', labelZh: '查找和替换', labelEn: 'Find and Replace', command: 'edit:replace', scope: 'app' },
  { id: 'Search in Files', category: 'edit', labelZh: '全局搜索所有项目', labelEn: 'Global Search in Files', command: 'sidebar:search', scope: 'app' },

  // Paragraph & Lists
  { id: 'Heading 1', category: 'paragraph', labelZh: '一级标题', labelEn: 'Heading 1', command: 'para:heading', payload: 1, scope: 'editor' },
  { id: 'Heading 2', category: 'paragraph', labelZh: '二级标题', labelEn: 'Heading 2', command: 'para:heading', payload: 2, scope: 'editor' },
  { id: 'Heading 3', category: 'paragraph', labelZh: '三级标题', labelEn: 'Heading 3', command: 'para:heading', payload: 3, scope: 'editor' },
  { id: 'Heading 4', category: 'paragraph', labelZh: '四级标题', labelEn: 'Heading 4', command: 'para:heading', payload: 4, scope: 'editor' },
  { id: 'Heading 5', category: 'paragraph', labelZh: '五级标题', labelEn: 'Heading 5', command: 'para:heading', payload: 5, scope: 'editor' },
  { id: 'Heading 6', category: 'paragraph', labelZh: '六级标题', labelEn: 'Heading 6', command: 'para:heading', payload: 6, scope: 'editor' },
  { id: 'Paragraph', category: 'paragraph', labelZh: '普通段落', labelEn: 'Paragraph', command: 'para:paragraph', scope: 'editor' },
  { id: 'Increase Heading Level', category: 'paragraph', labelZh: '提升标题级别', labelEn: 'Increase Heading Level', command: 'para:increase-heading', scope: 'editor' },
  { id: 'Decrease Heading Level', category: 'paragraph', labelZh: '降低标题级别', labelEn: 'Decrease Heading Level', command: 'para:decrease-heading', scope: 'editor' },
  { id: 'Quote', category: 'paragraph', labelZh: '引用块', labelEn: 'Blockquote', command: 'para:blockquote', scope: 'editor' },
  { id: 'Ordered List', category: 'paragraph', labelZh: '有序列表（可取消 / 互转）', labelEn: 'Ordered List', command: 'para:ordered-list', scope: 'editor' },
  { id: 'Unordered List', category: 'paragraph', labelZh: '无序列表（可取消 / 互转）', labelEn: 'Unordered List', command: 'para:bullet-list', scope: 'editor' },
  { id: 'Task List', category: 'paragraph', labelZh: '任务列表（可取消 / 互转）', labelEn: 'Task List', command: 'para:task-list', scope: 'editor' },
  { id: 'Code Fences', category: 'paragraph', labelZh: '插入代码块', labelEn: 'Code Fences', command: 'para:code-block', scope: 'editor' },
  { id: 'Math Block', category: 'paragraph', labelZh: '插入公式块', labelEn: 'Math Block', command: 'para:math-block', scope: 'editor' },

  // Format
  { id: 'Strong', category: 'format', labelZh: '加粗', labelEn: 'Bold (Strong)', command: 'fmt:strong', scope: 'editor' },
  { id: 'Emphasis', category: 'format', labelZh: '斜体', labelEn: 'Italic (Emphasis)', command: 'fmt:em', scope: 'editor' },
  { id: 'Underline', category: 'format', labelZh: '下划线', labelEn: 'Underline', command: 'fmt:underline', scope: 'editor' },
  { id: 'Code', category: 'format', labelZh: '行内代码', labelEn: 'Inline Code', command: 'fmt:code', scope: 'editor' },
  { id: 'Inline Math', category: 'format', labelZh: '行内数学公式', labelEn: 'Inline Math', command: 'fmt:inline-math', scope: 'editor' },
  { id: 'Strike', category: 'format', labelZh: '删除线', labelEn: 'Strikethrough', command: 'fmt:strike', scope: 'editor' },
  { id: 'Highlight', category: 'format', labelZh: '高亮', labelEn: 'Highlight', command: 'fmt:highlight', scope: 'editor' },
  { id: 'Hyperlink', category: 'format', labelZh: '插入超链接', labelEn: 'Hyperlink', command: 'fmt:link', scope: 'app' },
  { id: 'Image', category: 'format', labelZh: '插入本地图像', labelEn: 'Insert Image', command: 'fmt:image', scope: 'app' },
  { id: 'Clear Format', category: 'format', labelZh: '清除行内格式', labelEn: 'Clear Format', command: 'fmt:clear', scope: 'editor' },

  // Table
  { id: 'Table', category: 'table', labelZh: '插入表格', labelEn: 'Insert Table', command: 'para:table', scope: 'app' },
  { id: 'Table Line Break', category: 'table', labelZh: '表格单元格内换行', labelEn: 'Table Cell Line Break', command: 'table:line-break', scope: 'editor' },
  { id: 'Table Add Row Below', category: 'table', labelZh: '表格下方插入行', labelEn: 'Add Table Row Below', command: 'table:add-row-after', scope: 'editor' },

  // View
  { id: 'Source Code Mode', category: 'view', labelZh: '切换源代码模式', labelEn: 'Source Code Mode', command: 'view:source-mode', scope: 'app' },
  { id: 'Focus Mode', category: 'view', labelZh: '专注模式', labelEn: 'Focus Mode', command: 'view:focus-mode', scope: 'app' },
  { id: 'Typewriter Mode', category: 'view', labelZh: '打字机模式', labelEn: 'Typewriter Mode', command: 'view:typewriter-mode', scope: 'app' },
  { id: 'Toggle Sidebar', category: 'view', labelZh: '显示 / 隐藏侧边栏', labelEn: 'Toggle Sidebar', command: 'view:toggle-sidebar', scope: 'app' },
  { id: 'Outline', category: 'view', labelZh: '大纲面板', labelEn: 'Outline', command: 'view:outline', scope: 'app' },
  { id: 'Articles', category: 'view', labelZh: '文档列表', labelEn: 'Articles', command: 'view:articles', scope: 'app' },
  { id: 'File Tree', category: 'view', labelZh: '工作区文件树', labelEn: 'File Tree', command: 'view:file-tree', scope: 'app' },
  { id: 'Full Screen', category: 'view', labelZh: '全屏切换', labelEn: 'Full Screen', command: 'view:fullscreen', scope: 'app' },
  { id: 'Zoom In', category: 'view', labelZh: '放大页面', labelEn: 'Zoom In', command: 'view:zoom-in', scope: 'app' },
  { id: 'Zoom Out', category: 'view', labelZh: '缩小页面', labelEn: 'Zoom Out', command: 'view:zoom-out', scope: 'app' },
  { id: 'Actual Size', category: 'view', labelZh: '恢复实际大小', labelEn: 'Actual Size', command: 'view:zoom-reset', scope: 'app' }
]

export interface ParsedShortcut {
  ctrl: boolean
  shift: boolean
  alt: boolean
  meta: boolean
  key: string
}

export function mergeKeyBindings(custom: Record<string, string> | undefined): Record<string, string> {
  return { ...DEFAULT_KEY_BINDINGS, ...(custom || {}) }
}

function normalizeKeyName(rawKey: string): string {
  const lower = rawKey.trim().toLowerCase()
  if (lower === 'arrowup' || lower === 'up') return 'Up'
  if (lower === 'arrowdown' || lower === 'down') return 'Down'
  if (lower === 'arrowleft' || lower === 'left') return 'Left'
  if (lower === 'arrowright' || lower === 'right') return 'Right'
  if (lower === 'enter' || lower === 'return') return 'Enter'
  if (lower === 'backspace') return 'Backspace'
  if (lower === 'delete' || lower === 'del') return 'Delete'
  if (lower === 'tab') return 'Tab'
  if (lower === ' ' || lower === 'space' || lower === 'spacebar') return 'Space'
  if (/^f\d{1,2}$/.test(lower)) return lower.toUpperCase()
  return rawKey.length === 1 ? rawKey.toUpperCase() : rawKey
}

export function normalizeShortcutString(shortcut: string): string {
  if (!shortcut || !shortcut.trim()) return ''
  return shortcut
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase()
      if (lower === 'ctrl' || lower === 'control' || lower === 'commandorcontrol' || lower === 'cmdorctrl') return 'Ctrl'
      if (lower === 'shift') return 'Shift'
      if (lower === 'alt' || lower === 'option') return 'Alt'
      if (lower === 'meta' || lower === 'cmd' || lower === 'command') return 'Meta'
      return normalizeKeyName(part)
    })
    .join('+')
}

export function formatKeyboardEventToShortcut(e: KeyboardEvent): string | null {
  const key = e.key
  if (!key) return null
  if (['Control', 'Shift', 'Alt', 'Meta', 'Dead', 'Process', 'Unidentified'].includes(key)) {
    return null
  }
  const parts: string[] = []
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl')
  if (e.shiftKey) parts.push('Shift')
  if (e.altKey) parts.push('Alt')

  // Resolve shifted punctuation back to canonical physical key when modifiers are held
  let mainKey = key
  if (e.code === 'Backquote') mainKey = '`'
  else if (e.code === 'Equal') mainKey = '='
  else if (e.code === 'Minus') mainKey = '-'
  else if (e.code === 'BracketLeft') mainKey = '['
  else if (e.code === 'BracketRight') mainKey = ']'
  else if (e.code === 'Backslash') mainKey = '\\'
  else if (e.code === 'Slash' || e.code === 'NumpadDivide') mainKey = '/'
  else if (e.code === 'Comma') mainKey = ','
  else if (e.code === 'Period') mainKey = '.'
  else if (/^Digit([0-9])$/.test(e.code)) mainKey = e.code.slice(5)
  else if (/^Key([A-Z])$/.test(e.code)) mainKey = e.code.slice(3)

  const normKey = normalizeKeyName(mainKey)
  const isFunctionKey = /^F\d{1,2}$/.test(normKey)
  // Require at least one modifier unless it's a function key (F1-F12)
  if (parts.length === 0 && !isFunctionKey) {
    return null
  }
  parts.push(normKey)
  return parts.join('+')
}

export function parseShortcut(shortcut: string): ParsedShortcut | null {
  if (!shortcut || !shortcut.trim()) return null
  const parts = shortcut.split('+').map((p) => p.trim()).filter(Boolean)
  if (parts.length === 0) return null
  const parsed: ParsedShortcut = { ctrl: false, shift: false, alt: false, meta: false, key: '' }
  for (const part of parts) {
    const lower = part.toLowerCase()
    if (lower === 'ctrl' || lower === 'control' || lower === 'commandorcontrol' || lower === 'cmdorctrl') {
      parsed.ctrl = true
    } else if (lower === 'shift') {
      parsed.shift = true
    } else if (lower === 'alt' || lower === 'option') {
      parsed.alt = true
    } else if (lower === 'meta' || lower === 'cmd' || lower === 'command') {
      parsed.meta = true
    } else {
      parsed.key = normalizeKeyName(part).toLowerCase()
    }
  }
  return parsed.key ? parsed : null
}

export function matchesKeyboardEvent(e: KeyboardEvent, shortcut: string): boolean {
  const parsed = parseShortcut(shortcut)
  if (!parsed) return false
  const ctrlPressed = e.ctrlKey || e.metaKey
  if (parsed.ctrl !== ctrlPressed) return false
  if (parsed.shift !== e.shiftKey) return false
  if (parsed.alt !== e.altKey) return false
  const eventKey = normalizeKeyName(e.key).toLowerCase()
  if (parsed.key === eventKey) return true
  if (parsed.key === '`' && (e.code === 'Backquote' || e.key === '~')) return true
  if (parsed.key === '=' && (e.code === 'Equal' || e.key === '+')) return true
  if (parsed.key === '-' && (e.code === 'Minus' || e.key === '_')) return true
  if (parsed.key === '[' && (e.code === 'BracketLeft' || e.key === '{')) return true
  if (parsed.key === ']' && (e.code === 'BracketRight' || e.key === '}')) return true
  if (parsed.key === '\\' && (e.code === 'Backslash' || e.key === '|')) return true
  if (parsed.key === '/' && (e.code === 'Slash' || e.code === 'NumpadDivide' || e.key === '?')) return true
  if (parsed.key === ',' && e.code === 'Comma') return true
  if (parsed.key === '.' && e.code === 'Period') return true
  if (/^[0-9]$/.test(parsed.key) && e.code === `Digit${parsed.key}`) return true
  if (/^[a-z]$/.test(parsed.key) && e.code === `Key${parsed.key.toUpperCase()}`) return true
  return false
}

export function toElectronAccelerator(shortcut: string): string | undefined {
  if (!shortcut || !shortcut.trim()) return undefined
  return normalizeShortcutString(shortcut)
    .replace(/\bCtrl\b/gi, 'CommandOrControl')
    .replace(/\bMeta\b/gi, 'Super')
}
