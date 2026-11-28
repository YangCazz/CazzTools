#requires -Version 5.1

param(
    [ValidateSet('Start', 'Install', 'Remove')]
    [string]$Action = 'Start',
    [switch]$Quiet
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$launcherPath = Join-Path $PSScriptRoot 'Start-Embedded.cjs'
$bundlePath = Join-Path $PSScriptRoot 'dist\embedded-rail.js'
$shellPath = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
$shellArguments = '-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + $PSCommandPath + '"'

function Get-StoreCodex {
    $package = Get-AppxPackage -Name OpenAI.Codex | Where-Object PackageFamilyName -EQ 'OpenAI.Codex_2p2nqsd0c76g0' |
        Sort-Object Version -Descending | Select-Object -First 1
    if (-not $package) { throw '未找到微软商店版 Codex。' }

    $manifest = Get-AppxPackageManifest -Package $package.PackageFullName
    $application = $manifest.SelectSingleNode("//*[local-name()='Application' and @Id='App']")
    $aliasName = 'chatgpt-desktop.exe'
    if ($null -eq $application -or -not $application.SelectSingleNode(".//*[local-name()='ExecutionAlias' and @Alias='$aliasName']")) {
        throw '当前商店版没有提供可用的启动别名。'
    }

    $aliases = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Microsoft\WindowsApps'
    $alias = Join-Path (Join-Path $aliases $package.PackageFamilyName) $aliasName
    $binary = Join-Path $package.InstallLocation $application.GetAttribute('Executable')
    $cli = Join-Path (Split-Path -Parent $binary) 'resources\codex.exe'
    foreach ($file in @($alias, $binary, $cli)) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw '微软商店版 Codex 的启动文件不完整。' }
    }

    return @{ Alias = $alias; Binary = $binary; Cli = $cli }
}

function Set-EmbeddedShortcuts([bool]$Enabled) {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($folder in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('DesktopDirectory'))) {
        if ([string]::IsNullOrEmpty($folder)) { continue }
        $path = Join-Path $folder 'Codex + CazzTools.lnk'
        $shortcut = $shell.CreateShortcut($path)
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            if ($shortcut.TargetPath -ine $shellPath -or $shortcut.Arguments -cne $shellArguments) {
                if ($Enabled) { throw "已存在同名快捷方式，请先移动它。`n$path" }
                continue
            }
        }

        if ($Enabled) {
            $shortcut.TargetPath = $shellPath
            $shortcut.Arguments = $shellArguments
            $shortcut.WorkingDirectory = $PSScriptRoot
            $shortcut.Description = 'Codex with the CazzTools embedded quota dial'
            $shortcut.Save()
        } elseif (Test-Path -LiteralPath $path -PathType Leaf) {
            Remove-Item -LiteralPath $path
        }
    }
}

function Show-EmbeddedMessage([string]$Message) {
    if ($Quiet) { Write-Output $Message; return }
    Add-Type -AssemblyName PresentationFramework
    [Windows.MessageBox]::Show($Message, 'CazzTools') | Out-Null
}

try {
    if ($Action -eq 'Remove') {
        Set-EmbeddedShortcuts -Enabled $false
        return
    }

    if (-not (Test-Path -LiteralPath $bundlePath -PathType Leaf)) {
        throw '请先在 CazzTools 目录运行 npm ci 和 npm run build。'
    }
    $store = Get-StoreCodex
    $node = Get-Command -Name node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $node) { throw '请安装 Node.js 22 或更新版本，并把它加入 PATH。' }
    if ($Action -eq 'Install') {
        Set-EmbeddedShortcuts -Enabled $true
        Show-EmbeddedMessage '已添加 Codex + CazzTools 快捷方式。下次完全退出 Codex 后，从这个快捷方式打开即可。'
        return
    }

    $created = $false
    $mutex = [Threading.Mutex]::new($true, 'Local\CazzTools.CodexEmbedded', [ref]$created)
    try {
        if (-not $created) { return }
        $desktopName = [IO.Path]::GetFileName($store.Binary)
        $active = Get-CimInstance Win32_Process -Filter "Name='$desktopName'" |
            Where-Object { $_.ExecutablePath -ieq $store.Binary -and $_.CommandLine -notmatch '\s--type=' } |
            Select-Object -First 1
        if ($active) { throw 'Codex 已在运行。完全退出后，再用 Codex + CazzTools 打开。' }

        & $node.Source $launcherPath --app-executable $store.Alias --codex-executable $store.Cli
        if ($LASTEXITCODE -ne 0) { throw '未能建立内嵌连接。可用原 Codex 图标打开窗口浮层版。' }
    } finally {
        if ($created) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
} catch {
    Show-EmbeddedMessage $_.Exception.Message
    exit 1
}
