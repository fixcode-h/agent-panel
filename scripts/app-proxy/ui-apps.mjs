/** 界面检查里假装「这台电脑上装了、正在跑的程序」：写成文件给 AGENT_PANEL_FAKE_APPS，跑着也能改 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const PF = 'C:\\Program Files'
const APPS = {
  installed: {
    windir: 'C:\\Windows',
    uninstall: [
      { name: 'Google Chrome', publisher: 'Google LLC', icon: `${PF}\\Google\\Chrome\\Application\\chrome.exe,0` },
      { name: 'Discord 1.0.9', publisher: 'Discord Inc.', icon: `${PF}\\Discord\\Discord.exe` },
      { name: 'Microsoft Visual Studio Code', publisher: 'Microsoft Corporation', icon: `${PF}\\VS Code\\Code.exe` },
      { name: 'Microsoft Edge', publisher: 'Microsoft Corporation', icon: `${PF} (x86)\\Microsoft\\Edge\\msedge.exe` },
      { name: 'Microsoft Visual C++ 2022 X64 Runtime', publisher: 'Microsoft', icon: `${PF}\\vc\\x.exe` },
    ],
    shortcuts: [{ name: '记事本', target: 'C:\\Windows\\System32\\notepad.exe' }],
    store: [],
  },
  running: [
    { exe: 'D:\\Tools\\Everything\\Everything.exe', name: 'Everything' },
    { exe: 'C:\\Windows\\explorer.exe', name: 'Windows 资源管理器' },
  ],
}
export const CHROME = `${PF}\\Google\\Chrome\\Application\\chrome.exe`
export const DISCORD = `${PF}\\Discord\\Discord.exe`

/** running 加在原来那几个后面，gone 是文件已经不在的 */
export function fakeApps() {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'fake-apps-')), 'apps.json')
  const set = ({ running = [], gone = [] } = {}) =>
    writeFileSync(file, JSON.stringify({ ...APPS, running: [...APPS.running, ...running], gone }))
  set()
  return { file, set }
}
