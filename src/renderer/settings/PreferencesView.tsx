import React, { useEffect, useState } from 'react'
import { Folder, Edit3, Image as ImageIcon, FileCode, Share2, Palette, Settings, Keyboard, RotateCcw } from 'lucide-react'
import { DEFAULT_KEY_BINDINGS } from '@shared/defaults'
import { t } from '@shared/i18n'
import {
  formatKeyboardEventToShortcut,
  mergeKeyBindings,
  normalizeShortcutString,
  SHORTCUT_CATALOG,
  type ShortcutCategory
} from '@shared/shortcuts'
import type { AppSettings, ExportProfile, ThemeDescriptor } from '@shared/types'

type PrefTab = 'general' | 'files' | 'appearance' | 'editor' | 'markdown' | 'image' | 'shortcuts' | 'export'

interface PreferencesViewProps {
  settings: AppSettings
  themes: ThemeDescriptor[]
  initialSection?: string
  embedded?: boolean
  pandocInfo: { available: boolean; version: string | null }
  onUpdate: (patch: Partial<AppSettings>) => void
  onOpenThemeFolder: () => void
}

export const PreferencesView: React.FC<PreferencesViewProps> = ({
  settings,
  themes,
  initialSection,
  embedded = false,
  pandocInfo,
  onUpdate,
  onOpenThemeFolder
}) => {
  const [tab, setTab] = useState<PrefTab>((initialSection as PrefTab) || 'general')
  const [uploaderTestOutput, setUploaderTestOutput] = useState<string | null>(null)
  const [testingUploader, setTestingUploader] = useState(false)
  const [winRegMsg, setWinRegMsg] = useState<string | null>(null)
  const [selectedProfileId, setSelectedProfileId] = useState<string>(settings.exportProfiles[0]?.id || 'pdf-default')
  const [shortcutFilter, setShortcutFilter] = useState('')
  const [recordingActionId, setRecordingActionId] = useState<string | null>(null)
  const loc = settings.locale
  const isZh = loc === 'zh-CN'

  useEffect(() => {
    if (initialSection) setTab(initialSection as PrefTab)
  }, [initialSection])

  const activeProfile =
    settings.exportProfiles.find((p) => p.id === selectedProfileId) || settings.exportProfiles[0]

  const updateProfile = (patch: Partial<ExportProfile>): void => {
    if (!activeProfile) return
    const next = settings.exportProfiles.map((p) => (p.id === activeProfile.id ? { ...p, ...patch } : p))
    onUpdate({ exportProfiles: next })
  }

  const addCustomProfile = (): void => {
    const id = `custom-${Date.now()}`
    const newProfile: ExportProfile = {
      ...settings.exportProfiles[0],
      id,
      name: `Custom Export ${settings.exportProfiles.length + 1}`,
      format: 'pdf'
    }
    onUpdate({ exportProfiles: [...settings.exportProfiles, newProfile] })
    setSelectedProfileId(id)
  }

  const navItems: Array<{ id: PrefTab; label: string; icon: React.ReactNode }> = [
    { id: 'general', label: t(loc, 'pref.tab.general'), icon: <Settings size={15} /> },
    { id: 'files', label: t(loc, 'pref.tab.files'), icon: <Folder size={15} /> },
    { id: 'appearance', label: t(loc, 'pref.tab.appearance'), icon: <Palette size={15} /> },
    { id: 'editor', label: t(loc, 'pref.tab.editor'), icon: <Edit3 size={15} /> },
    { id: 'markdown', label: t(loc, 'pref.tab.markdown'), icon: <FileCode size={15} /> },
    { id: 'image', label: t(loc, 'pref.tab.image'), icon: <ImageIcon size={15} /> },
    { id: 'shortcuts', label: t(loc, 'pref.tab.shortcuts'), icon: <Keyboard size={15} /> },
    { id: 'export', label: t(loc, 'pref.tab.export'), icon: <Share2 size={15} /> }
  ]

  const mergedShortcuts = mergeKeyBindings(settings.keyBinding)

  const updateShortcutBinding = (actionId: string, nextShortcut: string): void => {
    const nextMap = { ...(settings.keyBinding || {}) }
    const norm = normalizeShortcutString(nextShortcut)
    if (norm === normalizeShortcutString(DEFAULT_KEY_BINDINGS[actionId] || '')) {
      delete nextMap[actionId]
    } else {
      nextMap[actionId] = norm
    }
    onUpdate({ keyBinding: nextMap })
    setRecordingActionId(null)
  }

  const resetShortcutBinding = (actionId: string): void => {
    const nextMap = { ...(settings.keyBinding || {}) }
    delete nextMap[actionId]
    onUpdate({ keyBinding: nextMap })
    if (recordingActionId === actionId) setRecordingActionId(null)
  }

  const resetAllShortcuts = (): void => {
    onUpdate({ keyBinding: {} })
    setRecordingActionId(null)
  }

  const findShortcutConflict = (actionId: string, value: string): string | null => {
    const norm = normalizeShortcutString(value)
    if (!norm) return null
    for (const entry of SHORTCUT_CATALOG) {
      if (entry.id === actionId) continue
      const otherVal = normalizeShortcutString(mergedShortcuts[entry.id] || '')
      if (otherVal && otherVal === norm) {
        return isZh ? entry.labelZh : entry.labelEn
      }
    }
    return null
  }

  return (
    <div className={`preferences-shell${embedded ? ' is-embedded' : ''}`} data-testid="preferences-view">
      {embedded && (
        <div className="preferences-embedded-header">
          <h1>{t(loc, 'pref.title')}</h1>
          <p className="preferences-embedded-sub">
            {loc === 'zh-CN'
              ? '所有文件、编辑器、图像、Markdown 与外观偏好均实时自动保存生效'
              : 'All file, editor, image, Markdown, and appearance settings save automatically'}
          </p>
        </div>
      )}
      <nav className="preferences-nav" role="tablist">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            data-testid={`pref-nav-${item.id}`}
            className={`preferences-nav-item${tab === item.id ? ' active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <div key={tab} className="preferences-content">
        {tab === 'files' && (
          <>
            <div className="pref-group">
              <h3>{t(loc, 'pref.tab.files')}</h3>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.enableAutoSave}
                    onChange={(e) => onUpdate({ enableAutoSave: e.target.checked })}
                  />
                  {t(loc, 'pref.files.autoSave')}
                </label>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.saveFileOnSwitch}
                    onChange={(e) => onUpdate({ saveFileOnSwitch: e.target.checked })}
                  />
                  {t(loc, 'pref.files.saveOnSwitch')}
                </label>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.recoverUnsavedDrafts}
                    onChange={(e) => onUpdate({ recoverUnsavedDrafts: e.target.checked })}
                  />
                  {t(loc, 'pref.files.recoverDrafts')}
                </label>
              </div>
              <div className="pref-row">
                <span>{t(loc, 'pref.files.defaultExt')}</span>
                <select value={settings.defaultExtension} onChange={(e) => onUpdate({ defaultExtension: e.target.value })}>
                  <option value=".md">.md</option>
                  <option value=".markdown">.markdown</option>
                  <option value=".mmd">.mmd</option>
                  <option value=".txt">.txt</option>
                </select>
              </div>
              <div className="pref-row">
                <span>{t(loc, 'pref.files.lineEnding')}</span>
                <select
                  value={settings.preferCRLF ? 'crlf' : 'lf'}
                  onChange={(e) => onUpdate({ preferCRLF: e.target.value === 'crlf' })}
                >
                  <option value="crlf">CRLF (Windows)</option>
                  <option value="lf">LF (Unix / macOS)</option>
                </select>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.preferFinalNewline}
                    onChange={(e) => onUpdate({ preferFinalNewline: e.target.checked })}
                  />
                  {t(loc, 'pref.files.finalNewline')}
                </label>
              </div>
            </div>

            <div className="pref-group">
              <h3>{loc === 'zh-CN' ? '工作区与文件树' : 'Workspace & File Tree'}</h3>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.showHiddenFiles}
                    onChange={(e) => onUpdate({ showHiddenFiles: e.target.checked })}
                  />
                  {t(loc, 'pref.files.showHidden')}
                </label>
              </div>
              <div className="pref-hint">{t(loc, 'pref.files.customPatterns')}</div>
              <textarea
                className="pref-textarea"
                value={settings.fileTreeCustomPatterns.join('\n')}
                onChange={(e) => {
                  const lines = e.target.value.split('\n').map((l) => l.trim()).filter(Boolean)
                  onUpdate({ fileTreeCustomPatterns: lines, fileLibraryCustomPatterns: lines })
                }}
                placeholder={'*.csv\n!**/draft-*.md'}
              />
            </div>
          </>
        )}

        {tab === 'editor' && (
          <div className="pref-group">
            <h3>{t(loc, 'pref.tab.editor')}</h3>
            <div className="pref-row">
              <span>{t(loc, 'pref.editor.indentSize')}</span>
              <input
                type="number"
                min={2}
                max={8}
                value={settings.indentSize}
                onChange={(e) => onUpdate({ indentSize: Number(e.target.value) || 2 })}
              />
            </div>
            <div className="pref-row">
              <label>
                <input
                  type="checkbox"
                  checked={settings.autoPairBrackets}
                  onChange={(e) => onUpdate({ autoPairBrackets: e.target.checked })}
                />
                {t(loc, 'pref.editor.autoPairBrackets')}
              </label>
            </div>
            <div className="pref-row">
              <label>
                <input
                  type="checkbox"
                  checked={settings.autoPairMarkdown}
                  onChange={(e) => onUpdate({ autoPairMarkdown: e.target.checked })}
                />
                {t(loc, 'pref.editor.autoPairMarkdown')}
              </label>
            </div>
            <div className="pref-row">
              <label>
                <input
                  type="checkbox"
                  checked={settings.lineWiseCopyCut}
                  onChange={(e) => onUpdate({ lineWiseCopyCut: e.target.checked })}
                />
                {t(loc, 'pref.editor.lineWiseCopyCut')}
              </label>
            </div>
            <div className="pref-row">
              <label>
                <input
                  type="checkbox"
                  checked={settings.copyMarkdownByDefault}
                  onChange={(e) => onUpdate({ copyMarkdownByDefault: e.target.checked })}
                />
                {t(loc, 'pref.editor.copyMarkdown')}
              </label>
            </div>
            <div className="pref-row">
              <label>
                <input
                  type="checkbox"
                  checked={settings.expandSimpleBlock}
                  onChange={(e) => onUpdate({ expandSimpleBlock: e.target.checked })}
                />
                {t(loc, 'pref.editor.expandSimpleBlock')}
              </label>
            </div>
            <div className="pref-row">
              <label>
                <input
                  type="checkbox"
                  checked={settings.scrollWithCursor}
                  onChange={(e) => onUpdate({ scrollWithCursor: e.target.checked })}
                />
                {t(loc, 'pref.editor.typewriterCenter')}
              </label>
            </div>
            <div className="pref-row">
              <span>{t(loc, 'pref.editor.readingSpeed')}</span>
              <select
                value={settings.wordsPerMinute}
                onChange={(e) => onUpdate({ wordsPerMinute: Number(e.target.value) || 240 })}
              >
                <option value={120}>{isZh ? '120（慢速）' : '120 (Slow)'}</option>
                <option value={240}>{isZh ? '240（中速）' : '240 (Medium)'}</option>
                <option value={382}>{isZh ? '382（快速）' : '382 (Fast)'}</option>
              </select>
            </div>
          </div>
        )}

        {tab === 'image' && (
          <>
            <div className="pref-group">
              <h3>{t(loc, 'pref.image.whenInsert')}</h3>
              <div className="pref-row">
                <span>{t(loc, 'pref.image.whenInsert')}</span>
                <select
                  value={settings.imageInsertAction}
                  onChange={(e) => onUpdate({ imageInsertAction: e.target.value as AppSettings['imageInsertAction'] })}
                >
                  <option value="none">{t(loc, 'pref.image.action.none')}</option>
                  <option value="copy-current">{t(loc, 'pref.image.action.current')}</option>
                  <option value="copy-assets">{t(loc, 'pref.image.action.assets')}</option>
                  <option value="copy-filename-assets">{t(loc, 'pref.image.action.filenameAssets')}</option>
                  <option value="copy-custom">{t(loc, 'pref.image.action.custom')}</option>
                  <option value="upload">{t(loc, 'pref.image.action.upload')}</option>
                </select>
              </div>
              {settings.imageInsertAction === 'copy-custom' && (
                <div className="pref-row">
                  <span>{t(loc, 'pref.image.customPath')}</span>
                  <input
                    type="text"
                    style={{ width: 260 }}
                    value={settings.customImageStorage}
                    onChange={(e) => onUpdate({ customImageStorage: e.target.value })}
                  />
                </div>
              )}
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.applyImageMoveForLocal}
                    onChange={(e) => onUpdate({ applyImageMoveForLocal: e.target.checked })}
                  />
                  {t(loc, 'pref.image.applyLocal')}
                </label>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.useRelativePathForImg}
                    onChange={(e) => onUpdate({ useRelativePathForImg: e.target.checked })}
                  />
                  {t(loc, 'pref.image.useRelative')}
                </label>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.relativePathWithDot}
                    onChange={(e) => onUpdate({ relativePathWithDot: e.target.checked })}
                  />
                  {t(loc, 'pref.image.relativeDot')}
                </label>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.autoEscapeImageURL}
                    onChange={(e) => onUpdate({ autoEscapeImageURL: e.target.checked })}
                  />
                  {t(loc, 'pref.image.autoEscape')}
                </label>
              </div>
            </div>

            <div className="pref-group">
              <h3>{t(loc, 'pref.image.uploader')}</h3>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.allowImageUpload}
                    onChange={(e) => onUpdate({ allowImageUpload: e.target.checked })}
                  />
                  {isZh ? '允许自动上传图片' : 'Allow automatic image upload'}
                </label>
              </div>
              <div className="pref-row">
                <span>{t(loc, 'pref.image.uploader')}</span>
                <select
                  value={settings.imageUploader}
                  onChange={(e) => onUpdate({ imageUploader: e.target.value as AppSettings['imageUploader'] })}
                >
                  <option value="none">{t(loc, 'none')}</option>
                  <option value="picgo">PicGo CLI</option>
                  <option value="piclist">PicList CLI</option>
                  <option value="custom">{t(loc, 'custom')}</option>
                </select>
              </div>
              {settings.imageUploader === 'picgo' && (
                <div className="pref-row">
                  <span>{isZh ? 'PicGo 路径' : 'PicGo Path'}</span>
                  <input
                    type="text"
                    style={{ width: 280 }}
                    value={settings.picgoAppPath}
                    onChange={(e) => onUpdate({ picgoAppPath: e.target.value })}
                    placeholder="picgo"
                  />
                </div>
              )}
              {settings.imageUploader === 'piclist' && (
                <div className="pref-row">
                  <span>{isZh ? 'PicList 路径' : 'PicList Path'}</span>
                  <input
                    type="text"
                    style={{ width: 280 }}
                    value={settings.piclistAppPath}
                    onChange={(e) => onUpdate({ piclistAppPath: e.target.value })}
                    placeholder="piclist"
                  />
                </div>
              )}
              {settings.imageUploader === 'custom' && (
                <div className="pref-row">
                  <span>{t(loc, 'pref.image.customCmd')}</span>
                  <input
                    type="text"
                    style={{ width: 320 }}
                    value={settings.customImageUploader}
                    onChange={(e) => onUpdate({ customImageUploader: e.target.value })}
                    placeholder="node upload.js"
                  />
                </div>
              )}
              <div style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={testingUploader}
                  onClick={async () => {
                    setTestingUploader(true)
                    const res = await window.markoraApi.images.testUploader()
                    setUploaderTestOutput(
                      res.ok
                        ? `SUCCESS\nCommand: ${res.command}\nURL: ${res.url}\n${res.stdout}`
                        : `FAILED\nCommand: ${res.command}\nError: ${res.error}\n${res.stderr}`
                    )
                    setTestingUploader(false)
                  }}
                >
                  {testingUploader ? (isZh ? '测试中…' : 'Testing…') : t(loc, 'pref.image.testUploader')}
                </button>
              </div>
              {uploaderTestOutput && (
                <pre
                  style={{
                    marginTop: 10,
                    padding: 10,
                    background: 'var(--rawblock-edit-panel-bd)',
                    borderRadius: 6,
                    fontSize: 12,
                    whiteSpace: 'pre-wrap'
                  }}
                >
                  {uploaderTestOutput}
                </pre>
              )}
            </div>
          </>
        )}

        {tab === 'markdown' && (
          <>
            <div className="pref-group">
              <h3>{t(loc, 'pref.md.extensions')}</h3>
              {(
                [
                  ['enableInlineMath', 'pref.md.inlineMath'],
                  ['legacyInlineMathParse', 'pref.md.legacyMath'],
                  ['enableCodeBlockMath', 'pref.md.codeMath'],
                  ['enableSubscript', 'pref.md.sub'],
                  ['enableSuperscript', 'pref.md.sup'],
                  ['enableHighlight', 'pref.md.highlight'],
                  ['enableDiagram', 'pref.md.diagram'],
                  ['enableAlert', 'pref.md.alert'],
                  ['enableAutoLink', 'pref.md.autoLink'],
                  ['enableEmojiAutoComplete', 'pref.md.emoji']
                ] as const
              ).map(([key, labelKey]) => (
                <div key={key} className="pref-row">
                  <label>
                    <input
                      type="checkbox"
                      checked={Boolean(settings[key])}
                      onChange={(e) => onUpdate({ [key]: e.target.checked })}
                    />
                    {t(loc, labelKey)}
                  </label>
                </div>
              ))}
            </div>

            <div className="pref-group">
              <h3>{t(loc, 'pref.md.codeFences')}</h3>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.showLineNumbersForFence}
                    onChange={(e) => onUpdate({ showLineNumbersForFence: e.target.checked })}
                  />
                  {t(loc, 'pref.md.lineNumbers')}
                </label>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.noLineWrapping}
                    onChange={(e) => onUpdate({ noLineWrapping: e.target.checked })}
                  />
                  {t(loc, 'pref.md.noWrap')}
                </label>
              </div>
              <div className="pref-row">
                <span>{t(loc, 'pref.md.defaultLang')}</span>
                <input
                  type="text"
                  value={settings.defaultCodeLang}
                  onChange={(e) => onUpdate({ defaultCodeLang: e.target.value })}
                  placeholder="typescript"
                />
              </div>
            </div>

            <div className="pref-group">
              <h3>{t(loc, 'pref.md.mathOptions')}</h3>
              <div className="pref-row">
                <span>{t(loc, 'pref.md.mathNumbering')}</span>
                <select
                  value={settings.autoNumberingForMath}
                  onChange={(e) => onUpdate({ autoNumberingForMath: e.target.value as AppSettings['autoNumberingForMath'] })}
                >
                  <option value="none">{isZh ? '不自动编号' : 'None'}</option>
                  <option value="ams">{isZh ? 'AMS 规则' : 'AMS Rules'}</option>
                  <option value="all">{isZh ? '全部公式编号' : 'All Equations'}</option>
                </select>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.allowPhysicsConflict}
                    onChange={(e) => onUpdate({ allowPhysicsConflict: e.target.checked })}
                  />
                  {t(loc, 'pref.md.physics')}
                </label>
              </div>
            </div>

            <div className="pref-group">
              <h3>{t(loc, 'pref.md.smartPunct')}</h3>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.smartQuote}
                    onChange={(e) => onUpdate({ smartQuote: e.target.checked })}
                  />
                  {t(loc, 'pref.md.smartQuote')}
                </label>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.smartDash}
                    onChange={(e) => onUpdate({ smartDash: e.target.checked })}
                  />
                  {t(loc, 'pref.md.smartDash')}
                </label>
              </div>
            </div>
          </>
        )}

        {tab === 'export' && (
          <>
            <div className="pref-group">
              <h3>Pandoc</h3>
              <div className="pref-hint">
                {pandocInfo.available
                  ? `${isZh ? '已检测到：' : 'Detected: '}${pandocInfo.version}`
                  : t(loc, 'mega.pandocHint')}
              </div>
              <div className="pref-row">
                <input
                  type="text"
                  style={{ flex: 1 }}
                  value={settings.pandocPath}
                  onChange={(e) => onUpdate({ pandocPath: e.target.value })}
                  placeholder={t(loc, 'pref.export.pandocPath')}
                />
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    void window.markoraApi.export.selectPandocBinary().then((p) => p && onUpdate({ pandocPath: p }))
                  }
                >
                  {t(loc, 'browse')}
                </button>
              </div>
            </div>

            <div className="pref-group">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <h3 style={{ margin: 0 }}>{t(loc, 'pref.export.profiles')}</h3>
                <button type="button" className="btn" onClick={addCustomProfile}>
                  + {t(loc, 'pref.export.addProfile')}
                </button>
              </div>
              <div style={{ display: 'flex', gap: 16 }}>
                <div style={{ width: 170, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {settings.exportProfiles.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`preferences-nav-item${activeProfile?.id === p.id ? ' active' : ''}`}
                      onClick={() => setSelectedProfileId(p.id)}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
                {activeProfile && (
                  <div style={{ flex: 1 }}>
                    <div className="pref-row">
                      <span>{isZh ? '方案名称' : 'Name'}</span>
                      <input
                        type="text"
                        value={activeProfile.name}
                        onChange={(e) => updateProfile({ name: e.target.value })}
                      />
                    </div>
                    <div className="pref-row">
                      <span>{isZh ? '页面尺寸' : 'Page Size'}</span>
                      <select
                        value={activeProfile.pageSize}
                        onChange={(e) => updateProfile({ pageSize: e.target.value as ExportProfile['pageSize'] })}
                      >
                        <option value="A4">A4</option>
                        <option value="Letter">{isZh ? '信纸 (US Letter)' : 'US Letter'}</option>
                        <option value="Legal">{isZh ? '法律用纸 (US Legal)' : 'US Legal'}</option>
                        <option value="Tabloid">Tabloid</option>
                      </select>
                    </div>
                    <div className="pref-row">
                      <span>{isZh ? '页眉' : 'Header'}</span>
                      <input
                        type="text"
                        value={activeProfile.headerText}
                        onChange={(e) => updateProfile({ headerText: e.target.value })}
                      />
                    </div>
                    <div className="pref-row">
                      <span>{isZh ? '页脚' : 'Footer'}</span>
                      <input
                        type="text"
                        value={activeProfile.footerText}
                        onChange={(e) => updateProfile({ footerText: e.target.value })}
                      />
                    </div>
                    <div className="pref-row">
                      <label>
                        <input
                          type="checkbox"
                          checked={activeProfile.includeOutlineSidebar}
                          onChange={(e) => updateProfile({ includeOutlineSidebar: e.target.checked })}
                        />
                        {isZh ? '包含大纲侧边栏 / PDF 书签目录' : 'Include Outline Sidebar / PDF Bookmarks'}
                      </label>
                    </div>
                    <div className="pref-row">
                      <label>
                        <input
                          type="checkbox"
                          checked={activeProfile.pageBreakBetweenTopHeadings}
                          onChange={(e) => updateProfile({ pageBreakBetweenTopHeadings: e.target.checked })}
                        />
                        {isZh ? '一级标题前自动分页' : 'Page Break Between Top Headings'}
                      </label>
                    </div>
                    <div className="pref-row">
                      <span>{isZh ? '额外 Pandoc 参数' : 'Extra Pandoc Args'}</span>
                      <input
                        type="text"
                        value={activeProfile.extraArgs}
                        onChange={(e) => updateProfile({ extraArgs: e.target.value })}
                        placeholder="--toc --standalone"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {tab === 'appearance' && (
          <>
            <div className="pref-group">
              <h3>{t(loc, 'pref.tab.appearance')}</h3>
              <div className="pref-row">
                <span>{t(loc, 'pref.appearance.windowStyle')}</span>
                <select
                  value={settings.windowStyle}
                  onChange={(e) => onUpdate({ windowStyle: e.target.value as AppSettings['windowStyle'] })}
                >
                  <option value="unibody">{t(loc, 'pref.appearance.unibody')}</option>
                  <option value="classic">{t(loc, 'pref.appearance.classic')}</option>
                </select>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    data-testid="pref-show-toolbar"
                    checked={settings.showToolbar}
                    onChange={(e) => onUpdate({ showToolbar: e.target.checked })}
                  />
                  {t(loc, 'pref.editor.showToolbar')}
                </label>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.showStatusBar}
                    onChange={(e) => onUpdate({ showStatusBar: e.target.checked })}
                  />
                  {t(loc, 'pref.appearance.statusBar')}
                </label>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.canCollapseOutlinePanel}
                    onChange={(e) => onUpdate({ canCollapseOutlinePanel: e.target.checked })}
                  />
                  {t(loc, 'pref.appearance.collapsibleOutline')}
                </label>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.useCustomFontSize}
                    onChange={(e) => onUpdate({ useCustomFontSize: e.target.checked })}
                  />
                  {t(loc, 'pref.appearance.fontSize')}
                </label>
                {settings.useCustomFontSize && (
                  <input
                    type="number"
                    min={12}
                    max={28}
                    value={settings.customFontSize}
                    onChange={(e) => onUpdate({ customFontSize: Number(e.target.value) || 16 })}
                  />
                )}
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    data-testid="pref-indent-first-line"
                    checked={settings.indentFirstLine}
                    onChange={(e) => onUpdate({ indentFirstLine: e.target.checked })}
                  />
                  {t(loc, 'pref.md.indentFirst')}
                </label>
              </div>
            </div>

            <div className="pref-group">
              <h3>{t(loc, 'menu.themes')}</h3>
              <div className="pref-row">
                <span>{t(loc, 'pref.appearance.theme')}</span>
                <select value={settings.theme} onChange={(e) => onUpdate({ theme: e.target.value })}>
                  {themes.map((th) => (
                    <option key={th.id} value={th.id}>
                      {th.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.useSeparateDarkTheme}
                    onChange={(e) => onUpdate({ useSeparateDarkTheme: e.target.checked })}
                  />
                  {t(loc, 'pref.appearance.separateDark')}
                </label>
              </div>
              {settings.useSeparateDarkTheme && (
                <div className="pref-row">
                  <span>{t(loc, 'pref.appearance.darkTheme')}</span>
                  <select value={settings.darkTheme} onChange={(e) => onUpdate({ darkTheme: e.target.value })}>
                    {themes.map((th) => (
                      <option key={th.id} value={th.id}>
                        {th.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <button type="button" className="btn" style={{ marginTop: 8 }} onClick={onOpenThemeFolder}>
                {t(loc, 'mega.openThemeFolder')}
              </button>
            </div>
          </>
        )}

        {tab === 'general' && (
          <>
            <div className="pref-group">
              <h3>{loc === 'zh-CN' ? '基础与窗口行为' : 'General & Window Behavior'}</h3>
              <div className="pref-row">
                <span>{t(loc, 'pref.general.language')}</span>
                <select
                  data-testid="pref-locale-select"
                  value={settings.locale}
                  onChange={(e) => onUpdate({ locale: e.target.value as AppSettings['locale'] })}
                >
                  <option value="zh-CN">简体中文</option>
                  <option value="en-US">English</option>
                </select>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    data-testid="pref-enable-tabs"
                    checked={settings.enableTabs}
                    onChange={(e) => onUpdate({ enableTabs: e.target.checked })}
                  />
                  {t(loc, 'pref.appearance.enableTabs')}
                </label>
              </div>
              <div className="pref-row">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.zoomByMouse}
                    onChange={(e) => onUpdate({ zoomByMouse: e.target.checked })}
                  />
                  {t(loc, 'pref.general.zoomWheel')}
                </label>
              </div>
            </div>

            <div className="pref-group">
              <h3>{t(loc, 'pref.files.onLaunch')}</h3>
              <div className="pref-row">
                <span>{t(loc, 'pref.files.onLaunch')}</span>
                <select
                  value={settings.onLaunch}
                  onChange={(e) => onUpdate({ onLaunch: e.target.value as AppSettings['onLaunch'] })}
                >
                  <option value="new-file">{t(loc, 'pref.files.onLaunch.new')}</option>
                  <option value="restore-folders">{t(loc, 'pref.files.onLaunch.folders')}</option>
                  <option value="restore-files-and-folders">{t(loc, 'pref.files.onLaunch.all')}</option>
                  <option value="open-folder">{t(loc, 'pref.files.onLaunch.custom')}</option>
                </select>
              </div>
              {settings.onLaunch === 'open-folder' && (
                <div className="pref-row">
                  <input
                    type="text"
                    style={{ flex: 1 }}
                    value={settings.customLaunchFolder}
                    onChange={(e) => onUpdate({ customLaunchFolder: e.target.value })}
                    placeholder="C:\Users\...\Notes"
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      void window.markoraApi.library.selectFolderDialog().then((p) => p && onUpdate({ customLaunchFolder: p }))
                    }
                  >
                    {t(loc, 'browse')}
                  </button>
                </div>
              )}
            </div>

            <div className="pref-group">
              <h3>{t(loc, 'pref.general.winNewMenu')}</h3>
              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    const res = await window.markoraApi.system.registerExplorerNewMarkdown(true)
                    setWinRegMsg(res.message)
                  }}
                >
                  {t(loc, 'pref.general.addWinNew')}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    const res = await window.markoraApi.system.registerExplorerNewMarkdown(false)
                    setWinRegMsg(res.message)
                  }}
                >
                  {t(loc, 'pref.general.removeWinNew')}
                </button>
              </div>
              {winRegMsg && <div className="pref-hint" style={{ marginTop: 8 }}>{winRegMsg}</div>}
            </div>

            <div className="pref-group">
              <h3>{t(loc, 'pref.general.advanced')}</h3>
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="button" className="btn" onClick={() => void window.markoraApi.settings.openAdvancedConfig()}>
                  {t(loc, 'pref.general.openAdvanced')}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void window.markoraApi.settings.resetAdvancedConfig().then((s) => onUpdate(s))}
                >
                  {t(loc, 'pref.general.resetAdvanced')}
                </button>
              </div>
            </div>

            <div className="pref-group">
              <h3>{t(loc, 'pref.general.shortcuts')}</h3>
              <div className="pref-hint" style={{ marginBottom: 10 }}>
                {t(loc, 'pref.shortcuts.hint')}
              </div>
              <button type="button" className="btn" onClick={() => setTab('shortcuts')}>
                {isZh ? '前往快捷键设置 →' : 'Open Shortcuts Settings →'}
              </button>
            </div>
          </>
        )}

        {tab === 'shortcuts' && (
          <div className="shortcuts-pref-panel" data-testid="pref-shortcuts-panel">
            <div className="pref-group">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 8 }}>
                <h3 style={{ margin: 0 }}>{t(loc, 'pref.tab.shortcuts')}</h3>
                <button
                  type="button"
                  className="btn"
                  data-testid="shortcuts-reset-all-btn"
                  onClick={resetAllShortcuts}
                >
                  <RotateCcw size={13} style={{ marginRight: 5, verticalAlign: '-2px' }} />
                  {t(loc, 'pref.shortcuts.resetAll')}
                </button>
              </div>
              <div className="pref-hint" style={{ marginBottom: 12 }}>
                {t(loc, 'pref.shortcuts.hint')}
              </div>
              <input
                type="text"
                className="shortcuts-search-input"
                data-testid="shortcuts-search-input"
                value={shortcutFilter}
                onChange={(e) => setShortcutFilter(e.target.value)}
                placeholder={t(loc, 'pref.shortcuts.search')}
              />
            </div>

            {(['edit', 'paragraph', 'format', 'table', 'file', 'view'] as ShortcutCategory[]).map((cat) => {
              const q = shortcutFilter.trim().toLowerCase()
              const rows = SHORTCUT_CATALOG.filter((item) => {
                if (item.category !== cat) return false
                if (!q) return true
                const curKey = (mergedShortcuts[item.id] || '').toLowerCase()
                return (
                  item.labelZh.toLowerCase().includes(q) ||
                  item.labelEn.toLowerCase().includes(q) ||
                  item.id.toLowerCase().includes(q) ||
                  curKey.includes(q)
                )
              })
              if (rows.length === 0) return null
              return (
                <div key={cat} className="pref-group shortcuts-category-group">
                  <h3>{t(loc, `pref.shortcuts.cat.${cat}`)}</h3>
                  <div className="shortcuts-list">
                    {rows.map((entry) => {
                      const currentVal = mergedShortcuts[entry.id] ?? ''
                      const defaultVal = DEFAULT_KEY_BINDINGS[entry.id] ?? ''
                      const isCustomized = normalizeShortcutString(currentVal) !== normalizeShortcutString(defaultVal)
                      const isRecording = recordingActionId === entry.id
                      const conflictWith = findShortcutConflict(entry.id, currentVal)

                      return (
                        <div
                          key={entry.id}
                          className={`shortcut-item-row${isRecording ? ' is-recording' : ''}${conflictWith ? ' has-conflict' : ''}`}
                          data-testid={`shortcut-row-${entry.id}`}
                        >
                          <div className="shortcut-item-meta">
                            <span className="shortcut-item-label">{isZh ? entry.labelZh : entry.labelEn}</span>
                            {conflictWith && (
                              <span className="shortcut-conflict-badge">
                                {t(loc, 'pref.shortcuts.conflict').replace('{other}', conflictWith)}
                              </span>
                            )}
                          </div>
                          <div className="shortcut-item-controls">
                            <button
                              type="button"
                              className={`shortcut-recorder-btn${isRecording ? ' is-recording' : ''}${!currentVal ? ' is-unbound' : ''}`}
                              data-shortcut-recorder="true"
                              data-testid={`shortcut-record-${entry.id}`}
                              onClick={() => setRecordingActionId(isRecording ? null : entry.id)}
                              onBlur={() => {
                                if (isRecording) setRecordingActionId(null)
                              }}
                              onKeyDown={(e) => {
                                if (!isRecording) return
                                e.preventDefault()
                                e.stopPropagation()
                                if (e.key === 'Escape') {
                                  setRecordingActionId(null)
                                  return
                                }
                                if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
                                  updateShortcutBinding(entry.id, '')
                                  return
                                }
                                const recorded = formatKeyboardEventToShortcut(e.nativeEvent)
                                if (recorded) {
                                  updateShortcutBinding(entry.id, recorded)
                                }
                              }}
                            >
                              {isRecording
                                ? t(loc, 'pref.shortcuts.pressKey')
                                : currentVal || t(loc, 'pref.shortcuts.unbound')}
                            </button>
                            {isCustomized && (
                              <button
                                type="button"
                                className="shortcut-reset-btn"
                                data-testid={`shortcut-reset-${entry.id}`}
                                title={`${t(loc, 'reset')} (${defaultVal})`}
                                onClick={() => resetShortcutBinding(entry.id)}
                              >
                                <RotateCcw size={12} />
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
