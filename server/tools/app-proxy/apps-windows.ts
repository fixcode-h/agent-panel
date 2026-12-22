/**
 * 读 Windows 上装了哪些程序、哪些正在运行，取它们的图标。用系统自带的 PowerShell，不要管理员权限；
 * 怎么挑（去掉 Windows 自带的、运行库、卸载程序）在 shared/tools/app-proxy/installed.ts。
 */
import type { RawApps } from '../../../shared/tools/app-proxy/installed.ts'
import type { Proc } from '../../../shared/tools/app-proxy/strays.ts'
import { runPowerShell } from '../../exec/powershell.ts'
import { log } from '../../log.ts'

async function read<T>(script: string, stdin = '', timeoutMs = 30_000): Promise<T | null> {
  const r = await runPowerShell(`$ErrorActionPreference='SilentlyContinue'\n${script}`, { stdin, timeoutMs })
  try {
    return JSON.parse(r.stdout.trim()) as T
  } catch {
    log.warn('app-proxy', '读本机程序没读出来', { code: r.code, error: (r.stderr || r.spawnError || '').slice(-300) })
    return null
  }
}

/** 卸载项（64 位、32 位、只给当前用户装的）、开始菜单快捷方式、应用商店的程序 */
export const INSTALLED_PS = String.raw`
$un = foreach ($k in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*') {
  Get-ItemProperty -Path $k | Where-Object { $_.DisplayName -and -not $_.SystemComponent -and -not $_.ParentKeyName } | ForEach-Object {
    @{ name = [string]$_.DisplayName; publisher = [string]$_.Publisher; icon = [string]$_.DisplayIcon; dir = [string]$_.InstallLocation }
  }
}
$sh = New-Object -ComObject WScript.Shell
$links = foreach ($d in [Environment]::GetFolderPath('CommonPrograms'), [Environment]::GetFolderPath('Programs')) {
  Get-ChildItem -LiteralPath $d -Recurse -Filter *.lnk | ForEach-Object {
    $t = $sh.CreateShortcut($_.FullName).TargetPath
    if ($t -like '*.exe') { @{ name = $_.BaseName; target = $t } }
  }
}
$names = @{}
Get-StartApps | ForEach-Object { $names[$_.AppID] = $_.Name }
$store = Get-AppxPackage | Where-Object { -not $_.IsFramework -and -not $_.IsResourcePackage } | ForEach-Object {
  $p = $_
  $m = [xml](Get-Content -LiteralPath (Join-Path $p.InstallLocation 'AppxManifest.xml') -Raw -Encoding UTF8)
  foreach ($a in $m.Package.Applications.Application) {
    $n = $names[$p.PackageFamilyName + '!' + $a.Id]
    if ($a.Executable -and $n) {
      @{ name = $n; exe = Join-Path $p.InstallLocation $a.Executable; publisher = ''; system = ($p.SignatureKind -eq 'System') -or ($p.Publisher -like 'CN=Microsoft Windows,*') -or ($p.Name -like 'Microsoft.*' -and $p.Name -notlike 'Microsoft.VisualStudio*') }
    }
  }
}
@{ windir = $env:windir; uninstall = @($un); shortcuts = @($links); store = @($store) } | ConvertTo-Json -Depth 4 -Compress
`

/** 正在运行、当前用户看得到路径的程序；名字用文件说明（「微信」而不是 WeChat） */
export const RUNNING_PS = String.raw`
$me = (Get-Process -Id $PID).SessionId
$rows = Get-Process | Where-Object { $_.Path -and $_.SessionId -eq $me } | Sort-Object Path -Unique | ForEach-Object {
  @{ exe = $_.Path; name = [string]$_.MainModule.FileVersionInfo.FileDescription }
}
@{ windir = $env:windir; rows = @($rows) } | ConvertTo-Json -Depth 3 -Compress
`

/**
 * 全部进程和它们的父进程（看是不是名单里的程序启动的）。标准输入一行一个文件名：
 * 只给这几个名字的查文件说明，全查要好几秒
 */
export const PROCS_PS = String.raw`
$want = @{}
foreach ($n in ((New-Object IO.StreamReader ([Console]::OpenStandardInput()), ([Text.Encoding]::UTF8)).ReadToEnd() -split [char]10)) {
  if ($n.Trim()) { $want[$n.Trim().ToLower()] = 1 }
}
$rows = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,ExecutablePath,CreationDate | ForEach-Object {
  $exe = [string]$_.ExecutablePath
  $at = 0
  if ($_.CreationDate) { $at = [long][math]::Floor($_.CreationDate.ToFileTimeUtc() / 10000) }
  $r = @{ id = [long]$_.ProcessId; parent = [long]$_.ParentProcessId; at = $at; exe = $exe }
  if ($exe -and $want[[IO.Path]::GetFileName($exe).ToLower()]) { $r.name = [string](Get-Item -LiteralPath $exe).VersionInfo.FileDescription }
  $r
}
@{ rows = @($rows) } | ConvertTo-Json -Depth 3 -Compress
`

/** 一次取一批图标：路径从标准输入给，一行一个，回 { 路径: base64 的 PNG } */
export const ICONS_PS = String.raw`
Add-Type -AssemblyName System.Drawing
$out = @{}
foreach ($f in ((New-Object IO.StreamReader ([Console]::OpenStandardInput()), ([Text.Encoding]::UTF8)).ReadToEnd() -split [char]10)) {
  $f = $f.Trim()
  if (-not $f) { continue }
  try {
    $i = [Drawing.Icon]::ExtractAssociatedIcon($f)
    $b = $i.ToBitmap()
    $s = New-Object IO.MemoryStream
    $b.Save($s, [Drawing.Imaging.ImageFormat]::Png)
    $out[$f] = [Convert]::ToBase64String($s.ToArray())
    $s.Dispose(); $b.Dispose(); $i.Dispose()
  } catch {}
}
$out | ConvertTo-Json -Compress
`

export const readInstalled = () => read<RawApps>(INSTALLED_PS, '', 60_000)
export const readRunning = () => read<{ windir: string; rows: { exe: string; name?: string }[] }>(RUNNING_PS)
export const readIcons = (files: string[]) => read<Record<string, string>>(ICONS_PS, files.join('\n'), 60_000)
export const readProcesses = (names: string[]) => read<{ rows: Proc[] }>(PROCS_PS, names.join('\n'))
