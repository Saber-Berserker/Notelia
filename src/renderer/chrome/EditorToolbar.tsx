import React from 'react'
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Code,
  Highlighter,
  Link,
  Image,
  Table,
  Quote,
  List,
  ListOrdered,
  CheckSquare,
  Sigma,
  GitBranch,
  FileCode
} from 'lucide-react'

interface EditorToolbarProps {
  onCommand: (cmd: string, payload?: unknown) => void
}

export const EditorToolbar: React.FC<EditorToolbarProps> = ({ onCommand }) => {
  return (
    <div className="markora-editor-toolbar" data-testid="editor-toolbar">
      <button type="button" title="H1" onClick={() => onCommand('para:heading', 1)}>H1</button>
      <button type="button" title="H2" onClick={() => onCommand('para:heading', 2)}>H2</button>
      <button type="button" title="H3" onClick={() => onCommand('para:heading', 3)}>H3</button>
      <span className="toolbar-sep" />
      <button type="button" title="Bold (Ctrl+B)" onClick={() => onCommand('fmt:strong')}><Bold size={14} /></button>
      <button type="button" title="Italic (Ctrl+I)" onClick={() => onCommand('fmt:em')}><Italic size={14} /></button>
      <button type="button" title="Underline (Ctrl+U)" onClick={() => onCommand('fmt:underline')}><Underline size={14} /></button>
      <button type="button" title="Strikethrough" onClick={() => onCommand('fmt:strike')}><Strikethrough size={14} /></button>
      <button type="button" title="Highlight" onClick={() => onCommand('fmt:highlight')}><Highlighter size={14} /></button>
      <button type="button" title="Inline Code" onClick={() => onCommand('fmt:code')}><Code size={14} /></button>
      <span className="toolbar-sep" />
      <button type="button" title="Hyperlink (Ctrl+K)" onClick={() => onCommand('fmt:link')}><Link size={14} /></button>
      <button type="button" title="Insert Image" onClick={() => onCommand('image:insert-local')}><Image size={14} /></button>
      <button type="button" title="Insert Table (Ctrl+T)" onClick={() => onCommand('para:table')}><Table size={14} /></button>
      <span className="toolbar-sep" />
      <button type="button" title="Quote" onClick={() => onCommand('para:blockquote')}><Quote size={14} /></button>
      <button type="button" title="Bullet List" onClick={() => onCommand('para:bullet-list')}><List size={14} /></button>
      <button type="button" title="Ordered List" onClick={() => onCommand('para:ordered-list')}><ListOrdered size={14} /></button>
      <button type="button" title="Task List" onClick={() => onCommand('para:task-list')}><CheckSquare size={14} /></button>
      <span className="toolbar-sep" />
      <button type="button" title="Code Block" onClick={() => onCommand('para:code-block')}><FileCode size={14} /></button>
      <button type="button" title="Math Block" onClick={() => onCommand('para:math-block')}><Sigma size={14} /></button>
      <button type="button" title="Mermaid Diagram" onClick={() => onCommand('para:diagram', 'mermaid')}><GitBranch size={14} /></button>
    </div>
  )
}
