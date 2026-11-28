#requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($PSVersionTable.PSEdition -ne 'Desktop' -or
    [Threading.Thread]::CurrentThread.GetApartmentState() -ne 'STA') {
    throw 'Run this smoke test in Windows PowerShell 5.1 with -STA.'
}

function Assert-Equal($Actual, $Expected, [string]$Description) {
    if ($Actual -cne $Expected) {
        throw "${Description}: expected '$Expected', received '$Actual'."
    }
}

function Read-OverlayScript([string]$Path) {
    $source = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)
    $tokens = $null
    $parseErrors = $null
    [void][Management.Automation.Language.Parser]::ParseInput($source, $Path, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count -gt 0) {
        throw ($parseErrors | ForEach-Object { $_.ToString() } | Out-String)
    }
    return $source
}

$windows = Join-Path (Split-Path -Parent $PSScriptRoot) 'windows'
[void](Read-OverlayScript (Join-Path $windows 'Start-Overlay.ps1'))
$embeddedScript = Read-OverlayScript (Join-Path $windows 'Start-Embedded.ps1')
& {
    $tokens = $null
    $parseErrors = $null
    $ast = [Management.Automation.Language.Parser]::ParseInput($embeddedScript, [ref]$tokens, [ref]$parseErrors)
    $guard = $ast.Find({
        param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Test-StoreDesktopRunning'
    }, $false)
    . ([scriptblock]::Create($guard.Extent.Text))

    $store = @{ Binary = 'C:\Codex\ChatGPT.exe' }
    $testStart = [DateTime]::UtcNow
    $testDesktop = [pscustomobject]@{
        ExecutablePath = $store.Binary; ProcessId = 1234; ParentProcessId = 4321
        CommandLine = 'ChatGPT.exe --remote-debugging-pipe'; CreationDate = $testStart
    }
    $testWindow = [pscustomobject]@{ MainWindowHandle = [IntPtr]::Zero }
    $testWindow | Add-Member ScriptMethod Dispose {}
    $testOwner = $null
    function Get-CimInstance($ClassName, $Filter) {
        if ($Filter -like 'Name=*') { return $testDesktop }
        return $testOwner
    }
    function Get-Process($Id, $ErrorAction) { return $testWindow }

    Assert-Equal (Test-StoreDesktopRunning $store) $false 'A windowless pipe process with no launcher does not block startup'
    $testOwner = [pscustomobject]@{ CreationDate = $testStart.AddSeconds(1) }
    Assert-Equal (Test-StoreDesktopRunning $store) $false 'A reused parent PID does not block startup'
    $testOwner.CreationDate = $testStart.AddSeconds(-1)
    Assert-Equal (Test-StoreDesktopRunning $store) $true 'A running launcher protects its hidden Codex process'
    $testOwner = $null
    $testWindow.MainWindowHandle = [IntPtr]1
    Assert-Equal (Test-StoreDesktopRunning $store) $true 'A visible pipe process blocks a second launch'
    $testWindow.MainWindowHandle = [IntPtr]::Zero
    $testDesktop.CommandLine = 'ChatGPT.exe'
    Assert-Equal (Test-StoreDesktopRunning $store) $true 'Stock Codex may remain active with its window hidden'
}
Add-Type -Path (Join-Path $windows 'TaskbarWindowGroup.cs')
$testProcess = [Diagnostics.Process]::GetCurrentProcess()
$group = [CazzTools.Embedded.TaskbarWindowGroup]::new($testProcess, 'CazzTools.Tests.Embedded')
try {
    $group.Refresh()
    Assert-Equal $group.AppliedCount 0 'Non-Codex windows are ignored by the taskbar group'
} finally {
    $group.Dispose()
    $testProcess.Dispose()
}
Add-Type -Path (Join-Path $windows 'WindowAnchor.cs')
[CazzTools.Overlay.WindowAnchor]::EnablePerMonitorDpi()
$anchor = [CazzTools.Overlay.WindowAnchor]
$target = $anchor.GetMethod('GetTarget')
Assert-Equal $target.ReturnType.FullName 'CazzTools.Overlay.WindowTarget' 'Window target return type'
Assert-Equal ($target.GetParameters().ParameterType.Name -join ',') 'IntPtr,IntPtr' 'Window target parameters'
Assert-Equal ($target.ReturnType.GetProperty('Handle').PropertyType) ([IntPtr]) 'Window target handle type'
Assert-Equal ($target.ReturnType.GetProperty('ProcessId').PropertyType) ([uint32]) 'Window target process identity'
foreach ($property in @('Left', 'Top', 'Right', 'Bottom', 'Dpi')) {
    Assert-Equal ($target.ReturnType.GetProperty($property).PropertyType) ([int]) "Window target $property type"
}
Assert-Equal ([CazzTools.Overlay.WindowAnchor]::PlaceNoActivate([IntPtr]::Zero, 0, 0, 36, 36)) $false 'Invalid overlay handle'

Add-Type -AssemblyName PresentationFramework
$viewSource = Read-OverlayScript (Join-Path $windows 'OverlayView.ps1')
. ([scriptblock]::Create($viewSource))

$view = New-QuotaOverlayView
try {
    $compact = Get-QuotaOverlayDesiredSize -View $view
    Assert-Equal $compact.Width 36 'Compact width'
    Assert-Equal $compact.Height 36 'Compact height'
    Assert-Equal $view.DetailPanel.Visibility 'Collapsed' 'Initial detail visibility'

    $now = [DateTimeOffset]::UtcNow
    $snapshot = [pscustomobject]@{
        buckets = @([pscustomobject]@{
            id = 'codex'
            name = 'Codex'
            windows = @(
                [pscustomobject]@{ kind = 'primary'; usedPercent = 25; durationMinutes = 300; resetsAt = $now.AddHours(3).ToUnixTimeSeconds() }
                [pscustomobject]@{ kind = 'secondary'; usedPercent = 42; durationMinutes = 10080; resetsAt = $now.AddDays(5).ToUnixTimeSeconds() }
            )
        })
        planType = 'plus'
        availableResetCount = 2
        nextResetCreditExpiresAt = $now.AddDays(1).ToUnixTimeSeconds()
        fetchedAt = $now.ToUnixTimeMilliseconds()
    }

    Set-QuotaOverlaySnapshot -View $view -Snapshot $snapshot
    Assert-Equal $view.ResetBadgeValue.Text '2' 'Positive reset badge'
    Assert-Equal $view.QuotaGroups.Children.Count 2 'Rendered quota windows'

    Set-QuotaOverlayExpanded -View $view -Expanded $true -PanelAbove $true
    Assert-Equal $view.DetailPanel.Visibility 'Visible' 'Expanded detail visibility'
    Assert-Equal $view.RingButton.VerticalAlignment 'Bottom' 'Ring alignment for expansion above the anchor'
    $expanded = Get-QuotaOverlayDesiredSize -View $view
    if ($expanded.Width -le $compact.Width -or $expanded.Height -le $compact.Height) {
        throw "Expanded view did not measure larger than the compact dial: $expanded."
    }

    $snapshot.availableResetCount = 0
    $snapshot.nextResetCreditExpiresAt = $null
    Set-QuotaOverlaySnapshot -View $view -Snapshot $snapshot
    Assert-Equal $view.ResetBadgeValue.Text '0' 'Zero reset badge'

    $snapshot.PSObject.Properties.Remove('availableResetCount')
    Set-QuotaOverlaySnapshot -View $view -Snapshot $snapshot
    Assert-Equal $view.ResetBadgeValue.Text ([string][char]0x2014) 'Missing reset badge'

    Set-QuotaOverlayExpanded -View $view -Expanded $false -PanelAbove $false
    Assert-Equal $view.DetailPanel.Visibility 'Collapsed' 'Re-collapsed detail visibility'
    Assert-Equal (Get-QuotaOverlayDesiredSize -View $view) $compact 'Re-collapsed size'
    Assert-Equal $view.Window.IsVisible $false 'Test window stayed hidden'
} finally {
    $view.Window.Close()
}

$tempParent = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).ProviderPath.TrimEnd([IO.Path]::DirectorySeparatorChar)
$tempRoot = Join-Path $tempParent ('cazztools-overlay-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tempRoot)
try {
    $installDirectory = Join-Path $tempRoot 'Overlay install with spaces'
    $startupDirectory = Join-Path $tempRoot 'Test Startup'
    [void][IO.Directory]::CreateDirectory($installDirectory)
    $autoStartHelper = Join-Path $installDirectory 'OverlayAutoStart.ps1'
    $launcher = Join-Path $installDirectory 'Start-Overlay.ps1'
    Copy-Item -LiteralPath (Join-Path $windows 'OverlayAutoStart.ps1') -Destination $autoStartHelper
    Copy-Item -LiteralPath (Join-Path $windows 'Start-Overlay.ps1') -Destination $launcher
    . $autoStartHelper

    Assert-Equal (Test-QuotaOverlayAutoStart -StartupDirectory $startupDirectory) $false 'Initially disabled autostart'
    Set-QuotaOverlayAutoStart -Enabled $false -StartupDirectory $startupDirectory
    Assert-Equal (Test-Path -LiteralPath $startupDirectory) $false 'Checking or disabling autostart creates no folder'

    Set-QuotaOverlayAutoStart -Enabled $true -StartupDirectory $startupDirectory
    Assert-Equal (Test-QuotaOverlayAutoStart -StartupDirectory $startupDirectory) $true 'Autostart enabled'
    Set-QuotaOverlayAutoStart -Enabled $true -StartupDirectory $startupDirectory
    Assert-Equal @(Get-ChildItem -LiteralPath $startupDirectory -Filter '*.lnk').Count 1 'Enabling twice creates one shortcut'

    $shortcutPath = Join-Path $startupDirectory 'CazzTools Codex Quota Overlay.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $target = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
    Assert-Equal ($shortcut.TargetPath -ieq $target) $true 'Shortcut targets Windows PowerShell'
    $arguments = '-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + $launcher + '"'
    Assert-Equal $shortcut.Arguments $arguments 'Shortcut launcher path is quoted'
    Assert-Equal ($shortcut.WorkingDirectory -ieq $installDirectory) $true 'Shortcut working directory'

    $unrelated = Join-Path $startupDirectory 'other startup entry.txt'
    [IO.File]::WriteAllText($unrelated, 'unrelated')
    Set-QuotaOverlayAutoStart -Enabled $false -StartupDirectory $startupDirectory
    Assert-Equal (Test-QuotaOverlayAutoStart -StartupDirectory $startupDirectory) $false 'Autostart disabled'
    Assert-Equal (Test-Path -LiteralPath $shortcutPath) $false 'Shortcut removed'
    Assert-Equal (Test-Path -LiteralPath $unrelated -PathType Leaf) $true 'Unrelated file retained'
} finally {
    $resolved = (Resolve-Path -LiteralPath $tempRoot).ProviderPath
    if ([IO.Path]::GetDirectoryName($resolved) -ine $tempParent -or $resolved -ine $tempRoot) {
        throw 'Refusing to remove a path outside the autostart test folder.'
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}

Write-Output 'Windows quota overlay smoke test passed.'
