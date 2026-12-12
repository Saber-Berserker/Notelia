import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export class WindowsRegistryService {
  async registerExplorerNewMarkdown(enable: boolean): Promise<{ ok: boolean; message: string }> {
    if (process.platform !== 'win32') {
      return { ok: false, message: 'Windows Explorer integration is only available on Windows.' }
    }
    try {
      if (enable) {
        await execFileAsync('reg', ['add', 'HKCU\\Software\\Classes\\.md\\ShellNew', '/v', 'NullFile', '/t', 'REG_SZ', '/d', '', '/f'], {
          windowsHide: true
        })
        await execFileAsync('reg', ['add', 'HKCU\\Software\\Classes\\.md', '/ve', '/t', 'REG_SZ', '/d', 'Notelia.md', '/f'], {
          windowsHide: true
        })
        await execFileAsync('reg', ['add', 'HKCU\\Software\\Classes\\Notelia.md', '/ve', '/t', 'REG_SZ', '/d', 'Markdown Document', '/f'], {
          windowsHide: true
        })
        return { ok: true, message: 'Added "Markdown Document" to Windows Explorer "New" context menu.' }
      } else {
        await execFileAsync('reg', ['delete', 'HKCU\\Software\\Classes\\.md\\ShellNew', '/f'], {
          windowsHide: true
        }).catch(() => undefined)
        return { ok: true, message: 'Removed Markdown item from Windows Explorer "New" context menu.' }
      }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  }
}
