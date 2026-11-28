#requires -Version 5.1

$script:quotaOverlayAutoStartName = 'CazzTools Codex Quota Overlay.lnk'
$script:quotaOverlayAutoStartPowerShell = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
$script:quotaOverlayAutoStartLauncher = Join-Path $PSScriptRoot 'Start-Overlay.ps1'
$script:quotaOverlayAutoStartArguments = '-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' +
    $script:quotaOverlayAutoStartLauncher + '"'

function Test-QuotaOverlayAutoStart {
    param(
        [string]$StartupDirectory = [Environment]::GetFolderPath(
            [Environment+SpecialFolder]::Startup,
            [Environment+SpecialFolderOption]::DoNotVerify
        )
    )

    if ([string]::IsNullOrWhiteSpace($StartupDirectory)) { return $false }

    $shortcutPath = Join-Path $StartupDirectory $script:quotaOverlayAutoStartName
    if (-not (Test-Path -LiteralPath $shortcutPath -PathType Leaf)) { return $false }

    try {
        $shell = New-Object -ComObject WScript.Shell -ErrorAction Stop
        $shortcut = $shell.CreateShortcut($shortcutPath)
        return $shortcut.TargetPath -ieq $script:quotaOverlayAutoStartPowerShell -and
            $shortcut.Arguments -ceq $script:quotaOverlayAutoStartArguments
    } catch {
        return $false
    }
}

function Set-QuotaOverlayAutoStart {
    param(
        [Parameter(Mandatory = $true)]
        [bool]$Enabled,
        [string]$StartupDirectory = [Environment]::GetFolderPath(
            [Environment+SpecialFolder]::Startup,
            [Environment+SpecialFolderOption]::DoNotVerify
        )
    )

    if ([string]::IsNullOrWhiteSpace($StartupDirectory)) {
        throw 'The current user Startup folder is unavailable.'
    }

    $shortcutPath = Join-Path $StartupDirectory $script:quotaOverlayAutoStartName
    if (-not $Enabled) {
        if (Test-Path -LiteralPath $shortcutPath -PathType Leaf) {
            Remove-Item -LiteralPath $shortcutPath -ErrorAction Stop
        }
        return
    }

    if (-not (Test-Path -LiteralPath $script:quotaOverlayAutoStartLauncher -PathType Leaf)) {
        throw 'The CazzTools overlay launcher could not be found.'
    }

    [void][IO.Directory]::CreateDirectory($StartupDirectory)
    $shell = New-Object -ComObject WScript.Shell -ErrorAction Stop
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $script:quotaOverlayAutoStartPowerShell
    $shortcut.Arguments = $script:quotaOverlayAutoStartArguments
    $shortcut.WorkingDirectory = Split-Path -Parent $script:quotaOverlayAutoStartLauncher
    $shortcut.Description = 'Start the CazzTools Codex Quota Overlay'
    $shortcut.Save()
}
