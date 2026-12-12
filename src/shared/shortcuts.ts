import { DEFAULT_KEY_BINDINGS } from './defaults'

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

export function normalizeShortcutString(shortcut: string): string {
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
      return part.length === 1 ? part.toUpperCase() : part
    })
    .join('+')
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
      parsed.key = lower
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
  const eventKey = e.key.toLowerCase()
  if (parsed.key === eventKey) return true
  if (parsed.key === '`' && (e.code === 'Backquote' || eventKey === '~')) return true
  if (parsed.key === '=' && (e.code === 'Equal' || eventKey === '+')) return true
  if (parsed.key === '-' && (e.code === 'Minus' || eventKey === '_')) return true
  if (parsed.key === '[' && (e.code === 'BracketLeft' || eventKey === '{')) return true
  if (parsed.key === ']' && (e.code === 'BracketRight' || eventKey === '}')) return true
  if (parsed.key === '\\' && (e.code === 'Backslash' || eventKey === '|')) return true
  if (parsed.key === '/' && (e.code === 'Slash' || e.code === 'NumpadDivide' || eventKey === '?')) return true
  if (parsed.key === ',' && e.code === 'Comma') return true
  if (parsed.key === '5' && e.code === 'Digit5') return true
  return false
}

export function toElectronAccelerator(shortcut: string): string | undefined {
  if (!shortcut) return undefined
  return shortcut
    .replace(/\bCtrl\b/gi, 'CommandOrControl')
    .replace(/\bMeta\b/gi, 'Super')
}
