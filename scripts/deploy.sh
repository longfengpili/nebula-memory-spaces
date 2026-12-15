#!/bin/sh
set -eu

case "$#" in
    2|3) ;;
    *) printf '%s\n' '用法：deploy.sh <配置文件> <current|deploy|health|rollback> [提交号]' >&2; exit 1 ;;
esac
case "$2:$#" in
    current:2|deploy:3|health:3|rollback:3) ;;
    *) printf '%s\n' 'current 只接收配置文件，其他操作还需要提交号。' >&2; exit 1 ;;
esac

script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
DEPLOY_SCRIPT_DIR=$(cygpath -aw -- "$script_dir")
DEPLOY_PROFILE=$(cygpath -aw -- "$1")
DEPLOY_OPERATION=$2
DEPLOY_COMMIT=${3-}
export DEPLOY_SCRIPT_DIR DEPLOY_PROFILE DEPLOY_OPERATION DEPLOY_COMMIT

# Git Bash supplies the entry point. Windows still owns process and port management.
MSYS2_ARG_CONV_EXCL='*' exec powershell.exe -NoLogo -NoProfile -NonInteractive -Command '
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
    & ([scriptblock]::Create([Console]::In.ReadToEnd())) $env:DEPLOY_PROFILE $env:DEPLOY_OPERATION $env:DEPLOY_COMMIT
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
' <<'POWERSHELL'
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)][string]$Profile,
    [Parameter(Mandatory, Position = 1)]
    [ValidateSet('current', 'deploy', 'health', 'rollback')][string]$Operation,
    [Parameter(Position = 2)][string]$Commit
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Resolve-ProfilePath([string]$Value) {
    if ($Value -notmatch '^(?:[A-Za-z]:[\\/]|\\\\)' -or $Value.Contains('"')) {
        throw '发布配置中的目录必须是绝对路径。'
    }
    return [IO.Path]::GetFullPath($Value).TrimEnd('\', '/')
}

function Test-Overlap([string]$Left, [string]$Right) {
    return ($Left + '\').StartsWith($Right + '\', [StringComparison]::OrdinalIgnoreCase) -or
        ($Right + '\').StartsWith($Left + '\', [StringComparison]::OrdinalIgnoreCase)
}

function Invoke-Git {
    $result = & git -C $repository @args
    if ($LASTEXITCODE -ne 0) { throw "Git 命令失败，退出码 $LASTEXITCODE。" }
    return $result
}

function Get-ReleasePath([string]$Revision) {
    if ($Revision -cnotmatch '^[0-9a-f]{40}$') { throw '需要完整的小写 Git 提交号。' }
    return Join-Path $releaseDir $Revision
}

function Get-PackageVersion([string]$Folder) {
    $manifest = Get-Content -LiteralPath (Join-Path $Folder 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if (!$manifest.version -or !(Test-Path -LiteralPath (Join-Path $Folder 'bin/nebula.mjs') -PathType Leaf)) {
        throw '发布目录缺少版本信息或星域启动入口。'
    }
    return $manifest.version
}

function Install-Release([string]$Revision) {
    $folder = Get-ReleasePath $Revision
    if ((Invoke-Git rev-parse --verify "$Revision^{commit}") -cne $Revision) {
        throw '目标必须是完整的 Git 提交。'
    }
    & git -C $repository merge-base --is-ancestor $Revision $ref
    if ($LASTEXITCODE -ne 0) { throw "目标提交不在配置的发布分支 $ref 上。" }
    if (Test-Path -LiteralPath $folder) { return Get-PackageVersion $folder }
    if (Invoke-Git ls-tree -r $Revision | Where-Object { $_ -match '^(120000|160000) ' }) {
        throw '发布版本包含符号链接或子模块。'
    }
    $staging = Join-Path $releaseDir ('stage-' + [Guid]::NewGuid().ToString('N'))
    $archive = "$staging.zip"
    $null = New-Item -ItemType Directory -Path $staging
    Invoke-Git archive --format=zip --output=$archive $Revision
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $staging)
    $version = Get-PackageVersion $staging
    [IO.Directory]::Move($staging, $folder)
    [IO.File]::Delete($archive)
    return $version
}

function Save-State {
    $temporary = "$statePath.tmp"
    [IO.File]::WriteAllText($temporary, ($state | ConvertTo-Json -Depth 5))
    if ([IO.File]::Exists($statePath)) { [IO.File]::Replace($temporary, $statePath, [NullString]::Value) }
    else { [IO.File]::Move($temporary, $statePath) }
}

function Get-OwnedProcess($Record) {
    if (!$Record -or !$Record.pid -or !$Record.started) { return }
    $process = Get-Process -Id $Record.pid -ErrorAction SilentlyContinue
    if ($process -and $process.StartTime.ToUniversalTime().Ticks.ToString() -ceq $Record.started) {
        return $process
    }
}

function Test-PortInUse {
    return @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
        Where-Object Port -eq $port).Count -gt 0
}

function Wait-FreePort {
    $deadline = [DateTime]::UtcNow.AddSeconds(7)
    while (Test-PortInUse) {
        if ([DateTime]::UtcNow -ge $deadline) { throw "端口 $port 已被占用。" }
        Start-Sleep -Milliseconds 150
    }
}

function Test-ReleaseHealth($Record) {
    if (!(Get-OwnedProcess $Record) -or !(Test-PortInUse)) { return $false }
    try {
        $result = Invoke-RestMethod "http://127.0.0.1:$port/api/runtime/state" -TimeoutSec 2
        if ($result.service -cne 'dsh-nebula-memory' -or $result.ok -ne $true -or
            $result.ready -ne $true -or $result.version -cne $Record.version) { return $false }
    } catch { return $false }

    # The standalone supervisor may start a separate HTTP worker.
    $owners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
        Where-Object { $_.LocalAddress -in '127.0.0.1', '0.0.0.0' } |
        Select-Object -ExpandProperty OwningProcess -Unique)
    if ($owners.Count -ne 1) { return $false }
    if ($owners[0] -eq $Record.pid) { return $true }
    $listener = Get-CimInstance Win32_Process -Filter "ProcessId = $($owners[0])"
    return $listener.ParentProcessId -eq $Record.pid -and [bool](Get-OwnedProcess $Record)
}

function Stop-Release($Record) {
    $process = Get-OwnedProcess $Record
    if ($process) {
        $process.Kill()
        if (!$process.WaitForExit(5000)) { throw "星域发布进程 $($Record.pid) 未退出。" }
    }
    Wait-FreePort
}

function Start-Release([string]$Revision, [string]$Version, [Nullable[bool]]$Restoring = $false) {
    if (Test-PortInUse) { throw "端口 $port 已被占用，无法启动发布版本。" }
    $folder = Get-ReleasePath $Revision
    $log = Join-Path $releaseDir ('serve-' + [Guid]::NewGuid().ToString('N'))
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    $launcher = Join-Path $env:DEPLOY_SCRIPT_DIR 'lib/start-standalone.mjs'
    $command = '"' + $node + '" "' + $launcher + '" "' + $folder + '" "' + $log + '" "' + $dataDir + '" ' + $port
    # Persist the pending release before a supervisor can be created.
    $state.pending = @{ commit = $Revision; version = $Version; log = $log; restoring = $Restoring }
    Save-State
    # A WMI-created launcher does not inherit the caller's redirected handles.
    $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
    $launch = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = $command; CurrentDirectory = $folder; ProcessStartupInformation = $startup
    }
    if ($launch.ReturnValue -ne 0) { throw "无法启动星域，Windows 返回 $($launch.ReturnValue)。" }
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    while (!(Test-Path -LiteralPath "$log.pid") -and [DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 100
    }
    if (!(Test-Path -LiteralPath "$log.pid")) { throw "无法获得星域启动回执。诊断日志：$log.err.log" }
    $processId = Get-Content -LiteralPath "$log.pid" -Raw
    if ($processId -notmatch '^\d+$') { throw "星域启动回执无效：$log.pid" }
    $process = Get-Process -Id ([int]$processId)
    $details = Get-CimInstance Win32_Process -Filter "ProcessId = $processId"
    $marker = [regex]::Escape('--title=nebula-' + (Split-Path -Leaf $log))
    if (!$details -or $details.CommandLine -cnotmatch "(?:^|\s)$marker(?:\s|$)") {
        throw "星域启动回执无法核对进程归属。诊断日志：$log.err.log"
    }
    $state.pending.pid = $process.Id
    $state.pending.started = $process.StartTime.ToUniversalTime().Ticks.ToString()
    Save-State
    [IO.File]::WriteAllText("$log.start.tmp", [string]$process.Id)
    [IO.File]::Move("$log.start.tmp", "$log.start")
    $deadline = [DateTime]::UtcNow.AddSeconds($timeout)
    do {
        if (Test-ReleaseHealth $state.pending) { return $state.pending }
        Start-Sleep -Milliseconds 250
    } while (!$process.HasExited -and [DateTime]::UtcNow -lt $deadline)
    throw "星域 $Revision 未通过就绪检查。诊断日志：$log.err.log"
}

function Confirm-Release($Record) {
    if ($state.active -and $state.active.commit -cne $Record.commit) {
        $state.previous = $state.active.commit
    }
    $state.active = $Record
    $state.pending = $null
    Save-State
}

function Switch-Release([string]$Revision, [string]$Version, $Unconfirmed) {
    $old = $state.active
    if ($old -and $old.commit -ceq $Revision -and (Test-ReleaseHealth $old)) { return }

    $previous = $state.previous
    $candidate = $null
    Stop-Release $old
    try {
        $restoring = if ($Unconfirmed) { $null } else { $false }
        $candidate = Start-Release $Revision $Version $restoring
        Confirm-Release $candidate
    } catch {
        $failure = $_.Exception.Message
        try {
            if (!$candidate) { $candidate = $state.pending }
            Stop-Release $candidate
            $state.pending = $Unconfirmed
            # Retain the last active identity in state.json during a restoration attempt.
            $state.active = $old
            $state.previous = $previous
            if ($old) {
                $state.active = Start-Release $old.commit $old.version $true
                $state.pending = $null
            }
            Save-State
        } catch {
            throw "$failure 自动回滚失败：$($_.Exception.Message)"
        }
        if ($old) { throw "$failure 已恢复上一版本 $($old.commit)。" }
        throw $failure
    }
}

$config = Get-Content -LiteralPath $Profile -Raw -Encoding UTF8 | ConvertFrom-Json
$repository = Resolve-ProfilePath $config.repository
$releaseDir = Resolve-ProfilePath $config.releaseDir
$dataDir = Resolve-ProfilePath $config.dataDir
$port = [int]$config.port
$ref = if ($config.ref) { [string]$config.ref } else { 'refs/heads/main' }
$timeout = if ($config.startupTimeoutSeconds) { [int]$config.startupTimeoutSeconds } else { 25 }
if ($port -lt 1 -or $port -gt 65535 -or $timeout -lt 1 -or $timeout -gt 120 -or
    $ref -cnotmatch '^refs/heads/[a-zA-Z0-9._/-]+$') { throw '发布端口、超时或分支配置无效。' }
if ((Test-Overlap $releaseDir $repository) -or (Test-Overlap $releaseDir $dataDir) -or
    (Test-Overlap $repository $dataDir)) { throw '源码、发布和数据目录必须分别配置。' }
if ($Operation -eq 'current') {
    if ($Commit) { throw 'current 不接受提交号。' }
} else { $null = Get-ReleasePath $Commit }
if (!(Test-Path -LiteralPath $releaseDir)) { $null = New-Item -ItemType Directory -Force -Path $releaseDir }
$statePath = Join-Path $releaseDir 'state.json'
try { $lock = [IO.File]::Open((Join-Path $releaseDir 'release.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
catch [IO.IOException] { throw '已有发布操作占用此目录，稍后重试。' }
try {
    $state = @{ port = $port; dataDir = $dataDir; active = $null; pending = $null; previous = $null }
    if (Test-Path -LiteralPath $statePath) {
        $saved = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($saved.port -ne $port -or $saved.dataDir -ine $dataDir) { throw '发布目录已绑定到其他端口或数据目录。' }
        $state.active = $saved.active
        $state.pending = $saved.pending
        $state.previous = $saved.previous
    }
    # Older scripts could persist a restoration with no active record.
    $unregisteredPending = !$state.active -and $state.pending
    $legacyPending = $unregisteredPending -and $null -eq $state.pending.restoring
    $samePending = $state.pending -and $Commit -ceq $state.pending.commit
    $pendingHealthy = $false
    if ($Operation -eq 'rollback') {
        $pendingHealthy = $samePending -and (Test-ReleaseHealth $state.pending)
        $resumeRestore = $unregisteredPending -and $samePending -and ($state.pending.restoring -ne $false -or $pendingHealthy)
        if (!$resumeRestore -and $Commit -cne $state.previous -and $Commit -cne $state.active.commit) {
            throw '回滚目标必须是上一发布版本或当前登记版本。'
        }
        $rollbackVersion = Get-PackageVersion (Get-ReleasePath $Commit)
    }
    $deployVersion = $null
    if ($Operation -eq 'deploy' -and $state.pending) {
        # Validate and stage the requested release before stopping an owned recovery process.
        $deployVersion = Install-Release $Commit
    }
    $unconfirmedRetry = $null
    if ($state.pending) {
        if ($Operation -in 'current', 'health') { throw '检测到未完成的发布，重新执行 deploy 或 rollback 以恢复。' }
        if (!$pendingHealthy -and ($samePending -or $unregisteredPending)) {
            $pendingHealthy = Test-ReleaseHealth $state.pending
        }
        if ($samePending -and $pendingHealthy) {
            Confirm-Release $state.pending
            return
        }

        # A fresh launch without a health check cannot become the last good version.
        $knownRestore = $state.pending.restoring -eq $true -or ($legacyPending -and $state.previous)
        if ($unregisteredPending -and ($pendingHealthy -or $knownRestore)) {
            $restoreVersion = Get-PackageVersion (Get-ReleasePath $state.pending.commit)
            if ($restoreVersion -cne $state.pending.version) { throw '待恢复版本与已登记的版本不一致。' }
            $state.active = $state.pending
        } elseif ($legacyPending) {
            if (!$samePending) { throw "旧版登记缺少发布阶段。请先恢复待处理版本 $($state.pending.commit)。" }
            # Retain an unverified record until the requested retry passes its health check.
            $unconfirmedRetry = $state.pending
        }
        Stop-Release $state.pending
        if (!$unconfirmedRetry) {
            $state.pending = $null
            Save-State
        }
    }
    switch ($Operation) {
        'current' {
            if (!$state.active) { throw '尚未登记当前发布版本。' }
            Write-Output $state.active.commit
        }
        'health' {
            if (!$state.active -or $state.active.commit -cne $Commit -or !(Test-ReleaseHealth $state.active)) {
                throw "星域健康检查失败，预期版本 $Commit。"
            }
        }
        'deploy' {
            if (!$state.active -and (Test-PortInUse)) { throw "端口 $port 已被占用，拒绝接管现有服务。" }
            if (!$deployVersion) { $deployVersion = Install-Release $Commit }
            Switch-Release $Commit $deployVersion $unconfirmedRetry
        }
        'rollback' {
            Switch-Release $Commit $rollbackVersion $unconfirmedRetry
        }
    }
} finally { $lock.Dispose() }
POWERSHELL
