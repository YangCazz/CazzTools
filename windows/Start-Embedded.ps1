#requires -Version 5.1

param(
    [ValidateSet('Start', 'Install', 'Remove')]
    [string]$Action = 'Start',
    [switch]$UseCodexAppearance,
    [switch]$Quiet
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$launcherPath = Join-Path $PSScriptRoot 'Start-Embedded.cjs'
$bundlePath = Join-Path $PSScriptRoot 'dist\embedded-rail.js'
$shellPath = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
$shellArguments = '-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + $PSCommandPath + '"'
$standardShortcutName = 'Codex + CazzTools.lnk'
$classicShortcutName = 'Codex.lnk'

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

    $visuals = $application.SelectSingleNode(".//*[local-name()='VisualElements']")
    $shellLogo = if ($visuals) { Join-Path $package.InstallLocation $visuals.GetAttribute('Square44x44Logo') }
    return @{ Alias = $alias; Binary = $binary; Cli = $cli; ShellLogo = $shellLogo }
}

function Copy-CodexShortcutIcon([string]$ShellLogo) {
    if (-not $ShellLogo) { throw '当前商店版没有提供可用于快捷方式的图标。' }
    $directory = Split-Path -Parent $ShellLogo
    $base = [IO.Path]::GetFileNameWithoutExtension($ShellLogo)
    $lightTaskbar = Get-ItemPropertyValue -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' `
        -Name SystemUsesLightTheme -ErrorAction SilentlyContinue
    $variant = if ($lightTaskbar) { 'lightunplated' } else { 'unplated' }
    $pattern = '^' + [regex]::Escape($base) + '\.targetsize-(\d+)_altform-' + $variant + '\.png$'
    $images = @(Get-ChildItem -LiteralPath $directory -File -Filter "$base.targetsize-*_altform-$variant.png" | ForEach-Object {
        if ($_.Name -match $pattern) {
            $size = [int]$Matches[1]
            if ($size -ge 16 -and $size -le 256) {
                [pscustomobject]@{ Size = $size; Bytes = [IO.File]::ReadAllBytes($_.FullName) }
            }
        }
    } | Sort-Object Size)
    if ($images.Count -eq 0) { throw '当前商店版没有提供任务栏图标文件。' }

    $assetDirectory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'CazzTools\Embedded'
    [void][IO.Directory]::CreateDirectory($assetDirectory)
    $iconPath = Join-Path $assetDirectory 'codex.ico'
    $stream = [IO.MemoryStream]::new()
    $writer = [IO.BinaryWriter]::new($stream)
    try {
        # ICO supports PNG payloads, so the signed package's logo sizes can be copied as-is.
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]$images.Count)
        $offset = 6 + 16 * $images.Count
        foreach ($image in $images) {
            $writer.Write([byte]($image.Size % 256))
            $writer.Write([byte]($image.Size % 256))
            $writer.Write([uint16]0)
            $writer.Write([uint16]1)
            $writer.Write([uint16]32)
            $writer.Write([uint32]$image.Bytes.Length)
            $writer.Write([uint32]$offset)
            $offset += $image.Bytes.Length
        }
        foreach ($image in $images) { $writer.Write([byte[]]$image.Bytes) }
        $writer.Flush()
        [IO.File]::WriteAllBytes($iconPath, $stream.ToArray())
    } finally {
        $writer.Dispose()
    }
    return $iconPath
}

function Test-EmbeddedShortcut($Shell, [string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    $shortcut = $Shell.CreateShortcut($Path)
    return $shortcut.TargetPath -ieq $shellPath -and $shortcut.Arguments -ceq $shellArguments
}

function Set-EmbeddedShortcuts([bool]$Enabled, [string]$ShellLogo) {
    $shell = New-Object -ComObject WScript.Shell
    $folders = @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('DesktopDirectory')) |
        Where-Object { $_ } | Select-Object -Unique
    $owned = @{}
    foreach ($folder in $folders) {
        foreach ($name in @($standardShortcutName, $classicShortcutName)) {
            $path = Join-Path $folder $name
            if (Test-EmbeddedShortcut $shell $path) { $owned[$path] = $name }
        }
    }

    if (-not $Enabled) {
        foreach ($path in $owned.Keys) { Remove-Item -LiteralPath $path }
        return
    }

    $name = $standardShortcutName
    if ($UseCodexAppearance -or $owned.Values -contains $classicShortcutName) { $name = $classicShortcutName }
    $destinations = @($folders | ForEach-Object { Join-Path $_ $name })
    foreach ($path in $destinations) {
        if ((Test-Path -LiteralPath $path) -and -not $owned.ContainsKey($path)) {
            throw "已存在同名快捷方式，请先移动它。`n$path"
        }
    }

    $cachedIcon = $null
    if ($name -eq $classicShortcutName) {
        $cachedIcon = Copy-CodexShortcutIcon $ShellLogo
    }

    foreach ($path in $destinations) {
        $shortcut = $shell.CreateShortcut($path)
        $shortcut.TargetPath = $shellPath
        $shortcut.Arguments = $shellArguments
        $shortcut.WorkingDirectory = $PSScriptRoot
        $shortcut.Description = 'Codex with the CazzTools embedded quota dial'
        if ($cachedIcon) { $shortcut.IconLocation = "$cachedIcon,0" }
        $shortcut.Save()
    }
    foreach ($path in $owned.Keys) {
        if ($owned[$path] -ne $name) { Remove-Item -LiteralPath $path }
    }
    return [IO.Path]::GetFileNameWithoutExtension($name)
}

function Get-EmbeddedPinId {
    try {
        $programs = [Environment]::GetFolderPath('Programs')
        $roaming = [Environment]::GetFolderPath('ApplicationData')
        if (-not $programs -or -not $roaming) { return }
        $pinned = Join-Path $roaming 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'
        $shell = New-Object -ComObject WScript.Shell
        foreach ($shortcutName in @($classicShortcutName, $standardShortcutName)) {
            if ((Test-EmbeddedShortcut $shell (Join-Path $programs $shortcutName)) -and
                (Test-EmbeddedShortcut $shell (Join-Path $pinned $shortcutName))) {
                $name = [IO.Path]::GetFileNameWithoutExtension($shortcutName)
                $entries = @(Get-StartApps -Name $name | Where-Object {
                    $_.Name -ceq $name -and $_.AppID -cmatch '^Microsoft\.AutoGenerated\.\{[0-9A-Fa-f-]{36}\}$'
                })
                if ($entries.Count -eq 1) { return $entries[0].AppID }
            }
        }
    } catch {
        Write-Verbose 'The launcher taskbar identity is unavailable.'
    }
}

function Start-EmbeddedSession([string]$Node, $Store) {
    $appId = Get-EmbeddedPinId
    if ($appId) {
        try {
            Add-Type -Path (Join-Path $PSScriptRoot 'TaskbarWindowGroup.cs')
        } catch {
            Write-Verbose 'The taskbar grouping helper could not be loaded.'
            $appId = $null
        }
    }
    if (-not $appId) {
        & $Node $launcherPath --app-executable $Store.Alias --codex-executable $Store.Cli | Out-Host
        return $LASTEXITCODE
    }

    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $Node
    $info.Arguments = '"' + $launcherPath + '" --app-executable "' + $Store.Alias + '" --codex-executable "' + $Store.Cli + '"'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.EnvironmentVariables['CAZZTOOLS_REPORT_DESKTOP_PID'] = '1'

    $process = [Diagnostics.Process]::Start($info)
    $desktop = $null
    $group = $null
    $reported = $false
    try {
        $reader = $process.StandardOutput.ReadLineAsync()
        do {
            while ($null -ne $reader -and $reader.IsCompleted) {
                $line = $reader.GetAwaiter().GetResult()
                $reader = if ($null -ne $line) { $process.StandardOutput.ReadLineAsync() }
                if ($reported -or $line -cnotmatch '^CazzTools desktop PID: (\d+)$') { continue }
                $reported = $true
                try {
                    $desktopId = [int]$Matches[1]
                    $desktopInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$desktopId"
                    if ($desktopInfo -and $desktopInfo.ParentProcessId -eq $process.Id -and
                        $desktopInfo.SessionId -eq $process.SessionId -and $desktopInfo.ExecutablePath -ieq $Store.Binary) {
                        $desktop = [Diagnostics.Process]::GetProcessById($desktopId)
                        [void]$desktop.Handle
                        $group = [CazzTools.Embedded.TaskbarWindowGroup]::new($desktop, $appId)
                    }
                } catch {
                    Write-Verbose 'The launched desktop could not be grouped.'
                }
            }
            if ($group) { $group.Refresh() }
        } until ($process.WaitForExit(400))
        return $process.ExitCode
    } finally {
        if ($group) { $group.Dispose() }
        if ($desktop) { $desktop.Dispose() }
        $process.Dispose()
    }
}

function Test-StoreDesktopRunning($Store) {
    $desktopName = [IO.Path]::GetFileName($Store.Binary)
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    $desktops = Get-CimInstance Win32_Process -Filter "Name='$desktopName' AND SessionId=$session" |
        Where-Object { $_.ExecutablePath -ieq $Store.Binary -and $_.CommandLine -notmatch '\s--type=' }
    foreach ($desktop in $desktops) {
        if ($desktop.CommandLine -notmatch '\s--remote-debugging-pipe(?:\s|$)') { return $true }

        $process = Get-Process -Id $desktop.ProcessId -ErrorAction SilentlyContinue
        if (-not $process) { continue }
        try {
            if ($process.MainWindowHandle -ne [IntPtr]::Zero) { return $true }
        } finally {
            $process.Dispose()
        }

        # An abandoned pipe process can outlive its launcher after all desktop windows close.
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($desktop.ParentProcessId) AND SessionId=$session"
        if ($owner -and $owner.CreationDate -le $desktop.CreationDate) { return $true }
    }
    return $false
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
        $shortcutName = Set-EmbeddedShortcuts -Enabled $true -ShellLogo $store.ShellLogo
        Show-EmbeddedMessage "已添加 $shortcutName 快捷方式。下次完全退出 Codex 后，从这个快捷方式打开即可。"
        return
    }

    $created = $false
    $mutex = [Threading.Mutex]::new($true, 'Local\CazzTools.CodexEmbedded', [ref]$created)
    try {
        if (-not $created) { return }
        if (Test-StoreDesktopRunning $store) { throw 'Codex 已在运行。请从应用菜单完全退出，再点任务栏或桌面的 Codex 内嵌版快捷方式。' }

        if ((Start-EmbeddedSession $node.Source $store) -ne 0) { throw '未能建立内嵌连接。请确认 Codex 已完全退出，再用内嵌版快捷方式重试。' }
    } finally {
        if ($created) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
} catch {
    Show-EmbeddedMessage $_.Exception.Message
    exit 1
}
