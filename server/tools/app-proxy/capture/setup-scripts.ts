/**
 * 装、卸接管组件的 PowerShell 脚本：要管理员权限的事都在这里，一次确认做完。
 * 只写 ASCII（Windows 自带的 PowerShell 5.1 按本机编码读没有 BOM 的脚本），进度按「步骤、状态、说明」一行一条写进
 * progress.txt，面板翻译成页面上的步骤。
 *
 * 脚本所在的目录当前用户能写，所以安装包先拷到 Program Files 下，在那里核对 SHA256 再装，不给中途换包的机会。
 */

/** 以管理员身份跑 AP_SCRIPT 指的脚本，等它结束。用户在确认框里点「否」退出码是 223 */
export const RUN_AS_PS = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$i = New-Object Diagnostics.ProcessStartInfo
$i.FileName = Join-Path $PSHOME 'powershell.exe'
$i.Verb = 'runas'
$i.UseShellExecute = $true
$i.WindowStyle = 'Hidden'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$i.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $env:AP_SCRIPT + '" -Sid ' + $sid
try { $p = [Diagnostics.Process]::Start($i) }
catch {
  $e = $_.Exception
  while ($e.InnerException) { $e = $e.InnerException }
  if (($e -is [ComponentModel.Win32Exception]) -and ($e.NativeErrorCode -eq 1223)) { exit 223 }
  [Console]::Error.WriteLine($e.Message)
  exit 1
}
$p.WaitForExit()
exit $p.ExitCode
`

const COMMON = String.raw`
param([string]$Sid)
$ErrorActionPreference = 'Stop'
# a PowerShell 7 parent leaves its own module path behind and 5.1 cannot load those modules
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$enc = New-Object Text.UTF8Encoding $false
$log = Join-Path $here 'progress.txt'
$root = Join-Path $env:ProgramFiles 'AgentPanel\NetGuard'
$work = Join-Path $root 'setup'
$in = Join-Path $env:ProgramData 'AgentPanel\app-proxy'
$guard = 'AgentPanelNetGuard'
$engine = 'ProxiFyreService'
$core = 'AgentPanelProxyKernel'
$coreDir = Join-Path $env:ProgramData 'AgentPanel\kernel'
$exe = Join-Path $root 'AgentPanelNetGuard.exe'
$script:step = ''

function Say([string]$state, [string]$detail) {
  $clean = $detail -replace '[\r\n\t]+', ' '
  $line = $script:step + [char]9 + $state + [char]9 + $clean + [char]10
  [IO.File]::AppendAllText($log, $line, $enc)
}
function Step([string]$id) { $script:step = $id; Say 'run' '' }
function Has([string]$name) { return [bool](Get-Service -Name $name -ErrorAction SilentlyContinue) }
function Halt([string]$name) {
  if (Has $name) {
    Stop-Service -Name $name -Force -ErrorAction SilentlyContinue
    (Get-Service -Name $name).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
  }
}
function Msi([string]$verb, [string]$path) {
  $p = Start-Process -FilePath 'msiexec.exe' -ArgumentList @($verb, ('"' + $path + '"'), '/qn', '/norestart') -Wait -PassThru
  return $p.ExitCode
}
function EngineConf() {
  $image = (Get-ItemProperty -Path ('HKLM:\SYSTEM\CurrentControlSet\Services\' + $engine)).ImagePath
  if ($image -match '^"([^"]+)"') { $image = $Matches[1] } elseif ($image -match '^(.+?\.exe)') { $image = $Matches[1] }
  return (Join-Path (Split-Path -Parent $image) 'app-config.json')
}
$who = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$admin = $who.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
`

/** 旁边要有 setup.json（各安装包的文件名和 SHA256）和安装包、NetGuard.cs */
export const INSTALL_PS = String.raw`${COMMON}
try {
  if (-not $admin) { throw 'administrator rights are required' }
  $m = [IO.File]::ReadAllText((Join-Path $here 'setup.json'), $enc) | ConvertFrom-Json
  New-Item -ItemType Directory -Force -Path $work | Out-Null

  function Take($f) {
    $to = Join-Path $work $f.file
    Copy-Item -LiteralPath (Join-Path $here $f.file) -Destination $to -Force
    if ((Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash -ne $f.sha256) { throw ('SHA256 mismatch: ' + $f.file) }
    return $to
  }

  Step 'runtime'
  $k = Get-ItemProperty -Path ('HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\' + $m.vcArch) -ErrorAction SilentlyContinue
  $ready = $false
  if ($k -and ($k.Installed -eq 1)) {
    $have = New-Object Version ([int]$k.Major), ([int]$k.Minor), ([int]$k.Bld)
    $ready = $have -ge [Version]$m.vcMin
  }
  if ($ready) { Say 'skip' $have.ToString() }
  else {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $vc = Join-Path $work 'vc_redist.exe'
    (New-Object Net.WebClient).DownloadFile($m.vcUrl, $vc)
    $s = Get-AuthenticodeSignature -LiteralPath $vc
    if (($s.Status -ne 'Valid') -or ($s.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation')) { throw 'vc_redist signature is not valid' }
    $p = Start-Process -FilePath $vc -ArgumentList '/install', '/quiet', '/norestart' -Wait -PassThru
    if (@(0, 1638, 1641, 3010) -notcontains $p.ExitCode) { throw ('vc_redist exit ' + $p.ExitCode) }
    Say 'ok' ''
  }

  # what was there before us stays when we uninstall
  $noteFile = Join-Path $root 'installed.json'
  $note = @{ driver = -not (Has 'NDISRD'); proxifyre = -not (Has $engine); engineStart = ''; engineRan = $false }
  if (Has $engine) {
    $note.engineStart = [string](Get-Service -Name $engine).StartType
    $note.engineRan = (Get-Service -Name $engine).Status -eq 'Running'
  }
  if (Test-Path -LiteralPath $noteFile) {
    $old = [IO.File]::ReadAllText($noteFile, $enc) | ConvertFrom-Json
    $note.driver = [bool]$old.driver
    $note.proxifyre = [bool]$old.proxifyre
    $note.engineStart = [string]$old.engineStart
    $note.engineRan = [bool]$old.engineRan
  }

  Halt $guard
  Halt $core
  Halt $engine

  Step 'driver'
  $reboot = $false
  $code = Msi '/i' (Take $m.driver)
  if (@(0, 1638, 1641, 3010) -notcontains $code) { throw ('msiexec exit ' + $code) }
  if (($code -eq 3010) -or ($code -eq 1641)) { $reboot = $true }
  if (-not (Has 'NDISRD')) { throw 'the driver service is missing after install' }
  Say 'ok' ''

  Step 'proxifyre'
  $code = Msi '/i' (Take $m.proxifyre)
  if (@(0, 1638, 1641, 3010) -notcontains $code) { throw ('msiexec exit ' + $code) }
  if (-not (Has $engine)) { throw 'the service is missing after install' }
  Halt $engine
  & sc.exe config $engine start= demand | Out-Null
  $conf = EngineConf
  $bak = $conf + '.before-agent-panel'
  if ((-not $note.proxifyre) -and (Test-Path -LiteralPath $conf) -and (-not (Test-Path -LiteralPath $bak))) { Copy-Item -LiteralPath $conf -Destination $bak }
  Say 'ok' ''

  Step 'guard'
  $cs = Take $m.guard
  $csc = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'csc.exe'
  $refs = @('System.Core', 'System.Security', 'System.ServiceProcess', 'System.Web.Extensions') | ForEach-Object { '/r:' + $_ + '.dll' }
  $out = & $csc /nologo /target:exe /platform:anycpu /optimize+ /codepage:65001 ('/out:' + $exe) $refs $cs | Out-String
  if ($LASTEXITCODE -ne 0) { throw ('csc: ' + $out) }
  $out = & $exe --check | Out-String
  if ($LASTEXITCODE -ne 0) { throw ('check: ' + $out) }
  New-Item -ItemType Directory -Force -Path $in | Out-Null
  & icacls.exe $in /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' ('*' + $Sid + ':(OI)(CI)M') | Out-Null
  if ($LASTEXITCODE -ne 0) { throw ('icacls exit ' + $LASTEXITCODE) }
  if (-not (Has $guard)) {
    New-Service -Name $guard -BinaryPathName ('"' + $exe + '"') -DisplayName 'Agent Panel NetGuard' -Description 'Blocks the listed apps whenever their proxy is not in place.' -StartupType Automatic -DependsOn 'BFE' | Out-Null
  }
  & sc.exe failure $guard reset= 60 actions= restart/1000/restart/2000/restart/5000 | Out-Null
  Say 'ok' ''

  # the proxy kernel runs as LocalService with every spare privilege removed: it parses content from outside
  Step 'core'
  Copy-Item -LiteralPath (Take $m.kernel) -Destination (Join-Path $root 'mihomo.exe') -Force
  $image = '"' + $exe + '" --kernel ' + $Sid
  if (-not (Has $core)) {
    New-Service -Name $core -BinaryPathName $image -DisplayName 'Agent Panel Proxy Kernel' -Description 'Carries the listed apps through their proxy, also when Agent Panel is closed.' -StartupType Automatic | Out-Null
  }
  $r = Get-CimInstance -ClassName Win32_Service -Filter ("Name='" + $core + "'") | Invoke-CimMethod -MethodName Change -Arguments @{ PathName = $image; StartName = 'NT AUTHORITY\LocalService'; StartPassword = '' }
  if ($r.ReturnValue -ne 0) { throw ('service account not set: ' + $r.ReturnValue) }
  foreach ($a in @(@('sidtype', $core, 'unrestricted'), @('privs', $core, 'SeChangeNotifyPrivilege'), @('failure', $core, 'reset=', '60', 'actions=', 'restart/1000/restart/2000/restart/5000'))) {
    & sc.exe $a | Out-Null
    if ($LASTEXITCODE -ne 0) { throw ('sc ' + $a[0] + ' exit ' + $LASTEXITCODE) }
  }
  New-Item -ItemType Directory -Force -Path $coreDir | Out-Null
  & icacls.exe $coreDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' ('*' + $Sid + ':(OI)(CI)RX') ('NT SERVICE\' + $core + ':(OI)(CI)M') | Out-Null
  if ($LASTEXITCODE -ne 0) { throw ('icacls exit ' + $LASTEXITCODE) }
  $note.version = $m.version
  $note.guardVersion = $m.guardVersion
  $note.kernelVersion = $m.kernelVersion
  $note.reboot = $reboot
  [IO.File]::WriteAllText($noteFile, ($note | ConvertTo-Json), $enc)
  Say 'ok' ''

  Step 'start'
  Start-Service -Name $core
  (Get-Service -Name $core).WaitForStatus('Running', [TimeSpan]::FromSeconds(20))
  Start-Service -Name $guard
  (Get-Service -Name $guard).WaitForStatus('Running', [TimeSpan]::FromSeconds(20))
  Say 'ok' ''
  exit 0
}
catch {
  Say 'fail' $_.Exception.Message
  exit 1
}
`

export const UNINSTALL_PS = String.raw`${COMMON}
try {
  if (-not $admin) { throw 'administrator rights are required' }
  $noteFile = Join-Path $root 'installed.json'
  $note = $null
  if (Test-Path -LiteralPath $noteFile) { $note = [IO.File]::ReadAllText($noteFile, $enc) | ConvertFrom-Json }

  Step 'guard'
  Halt $guard
  if (Test-Path -LiteralPath $exe) {
    $out = & $exe --clear | Out-String
    if ($LASTEXITCODE -ne 0) { throw ('clear rules failed ' + $out) }
  }
  if (Has $guard) { & sc.exe delete $guard | Out-Null }
  Say 'ok' ''

  Step 'core'
  Halt $core
  if (Has $core) { & sc.exe delete $core | Out-Null }
  if (Test-Path -LiteralPath $coreDir) { Remove-Item -LiteralPath $coreDir -Recurse -Force }
  Say 'ok' ''

  Step 'proxifyre'
  Halt $engine
  $msi = Get-ChildItem -Path $work -Filter 'ProxiFyre*.msi' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($note -and $note.proxifyre -and $msi) {
    $code = Msi '/x' $msi.FullName
    if (@(0, 1605, 1641, 3010) -notcontains $code) { throw ('msiexec exit ' + $code) }
    Say 'ok' ''
  } elseif ($note -and (-not $note.proxifyre) -and (Has $engine)) {
    # it was here before us: put its own config and startup back
    $conf = EngineConf
    $bak = $conf + '.before-agent-panel'
    if (Test-Path -LiteralPath $bak) { Move-Item -LiteralPath $bak -Destination $conf -Force }
    if ($note.engineStart) { Set-Service -Name $engine -StartupType $note.engineStart }
    if ($note.engineRan) { Start-Service -Name $engine }
    Say 'skip' ''
  } else { Say 'skip' '' }

  Step 'driver'
  $msi = Get-ChildItem -Path $work -Filter 'Windows.Packet.Filter*.msi' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($note -and $note.driver -and $msi) {
    $code = Msi '/x' $msi.FullName
    if (@(0, 1605, 1641, 3010) -notcontains $code) { throw ('msiexec exit ' + $code) }
    Say 'ok' ''
  } else { Say 'skip' '' }

  Step 'clean'
  if (Test-Path -LiteralPath $in) { Remove-Item -LiteralPath $in -Recurse -Force }
  if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
  Say 'ok' ''
  exit 0
}
catch {
  Say 'fail' $_.Exception.Message
  exit 1
}
`
