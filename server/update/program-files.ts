/**
 * 换程序文件：面板更新、退回上一个版本、用本地安装包更新都走这里。只动包里的程序文件，数据目录一概不碰
 * （连数据一起换回去的那一步在 data-choice.ts）
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { chmod, cp, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import { moveDir, retryBusy as retry } from '../disk/busy-retry.ts'
import { capture } from '../exec/process.ts'
import { appDir, currentVersion } from '../paths/app.ts'
import { CACHE_DIR } from '../store.ts'

/** 包里会被替换的文件；data/ 等其他内容不动 */
const FILES = ['server.mjs', 'package.json', 'start.sh', 'install-service.sh', 'README.md', '使用说明.txt']
/** Windows 托盘启动程序：正在运行时不能覆盖，但可以改名，所以先挪开再放新的 */
const TRAY_EXE = 'AgentPanel.exe'
/** 更新前把当前版本整个留在这里：新版本起不来时自动退回，设置里也可以手动回到上一个版本 */
export const PREVIOUS = () => path.join(CACHE_DIR, 'updates', 'previous')
const VERSION_FILE = 'version.txt'

/** 上一个版本的版本号；没有留下时为空 */
export function previousVersion() {
  try {
    return readFileSync(path.join(PREVIOUS(), VERSION_FILE), 'utf8').trim()
  } catch {
    return ''
  }
}

/** 把当前的程序文件（dist、server.mjs 等，不含数据）复制到 to，记下版本号 */
export async function backup(dir: string, to: string) {
  await rm(to, { recursive: true, force: true })
  await mkdir(to, { recursive: true })
  if (existsSync(path.join(dir, 'dist'))) await cp(path.join(dir, 'dist'), path.join(to, 'dist'), { recursive: true })
  for (const f of [...FILES, TRAY_EXE]) if (existsSync(path.join(dir, f))) await cp(path.join(dir, f), path.join(to, f))
  await writeFile(path.join(to, VERSION_FILE), currentVersion())
}

/** 两个文件内容一样（托盘程序大多数版本没有变化，不用换） */
async function sameFile(a: string, b: string) {
  if (!existsSync(a) || !existsSync(b)) return false
  return (await sha256(a)) === (await sha256(b))
}

/**
 * 换托盘程序：它正在运行，不能覆盖，但可以改名，所以先挪开再放新的。
 * 托盘重启服务时自己不退出，上次挪开的 AgentPanel.exe.old 可能就是正在运行的那个，删不掉也不能被覆盖，
 * 这时挪到一个新名字（AgentPanel.exe.old-时间），下次启动时再清理
 */
async function replaceTray(src: string, exe: string) {
  if (await sameFile(src, exe)) return
  if (existsSync(exe)) {
    const old = `${exe}.old`
    await rm(old, { force: true }).catch(() => {})
    const moved = existsSync(old) ? `${old}-${Date.now()}` : old
    await retry(() => rename(exe, moved))
  }
  await retry(() => cp(src, exe))
}

/** 用 src 里的程序文件替换 dir 里的：先放好新的 dist 再换名，data/ 不动 */
export async function apply(src: string, dir: string) {
  const dist = path.join(dir, 'dist')
  const next = path.join(dir, 'dist.next')
  const old = path.join(dir, 'dist.old')
  await rm(next, { recursive: true, force: true, maxRetries: 5 })
  await rm(old, { recursive: true, force: true, maxRetries: 5 })
  await retry(() => cp(path.join(src, 'dist'), next, { recursive: true }))
  if (existsSync(dist)) await moveDir(dist, old)
  await moveDir(next, dist)
  for (const f of FILES) if (existsSync(path.join(src, f))) await retry(() => cp(path.join(src, f), path.join(dir, f)))
  // 浏览器扩展（UI 设计用网页生图）：浏览器是从这个目录加载的，原地覆盖文件，目录不换
  if (existsSync(path.join(src, 'extension')))
    await retry(() => cp(path.join(src, 'extension'), path.join(dir, 'extension'), { recursive: true, force: true }))
  if (existsSync(path.join(src, TRAY_EXE))) await replaceTray(path.join(src, TRAY_EXE), path.join(dir, TRAY_EXE))
  // 换成托盘程序后不再需要命令行启动文件
  if (existsSync(path.join(dir, TRAY_EXE))) await rm(path.join(dir, 'start.cmd'), { force: true }).catch(() => {})
  for (const sh of ['start.sh', 'install-service.sh'])
    if (existsSync(path.join(dir, sh))) await chmod(path.join(dir, sh), 0o755).catch(() => {})
  await rm(old, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
}

/** 新的 server.mjs 能不能在这台电脑的 Node 上加载：只加载模块就退出，不监听端口 */
export async function selfCheck(dir: string) {
  const r = await capture(process.execPath, [path.join(dir, 'server.mjs'), '--self-check'], dir, process.env, 60_000)
  if (r.spawnError || r.code !== 0) {
    const lines = (r.spawnError ?? r.stderr).trim().split('\n').filter(Boolean)
    throw new Error(lines.find((l) => /Error/.test(l)) ?? lines.at(-1) ?? t('退出码 {code}', { code: r.code ?? '' }))
  }
}

export const sha256 = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject)
  })

/** 上次更新时挪开的旧托盘程序：托盘重新启动后就不再占用，可以删掉 */
export function cleanupOldTray(dir = appDir()) {
  // 包括换不了名时挪到的 AgentPanel.exe.old-时间；还在运行的那个删不掉，下次再试
  void readdir(dir)
    .then((names) =>
      Promise.all(
        names
          .filter((n) => n.startsWith(`${TRAY_EXE}.old`))
          .map((n) => rm(path.join(dir, n), { force: true }).catch(() => {})),
      ),
    )
    .catch(() => {})
  void rm(path.join(dir, 'dist.old'), { recursive: true, force: true }).catch(() => {})
}
