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
Add-Type -Path (Join-Path $windows 'WindowAnchor.cs')
[CazzTools.Overlay.WindowAnchor]::EnablePerMonitorDpi()
$anchor = [CazzTools.Overlay.WindowAnchor]
$target = $anchor.GetMethod('GetTarget')
Assert-Equal $target.ReturnType.FullName 'CazzTools.Overlay.WindowTarget' 'Window target return type'
Assert-Equal ($target.GetParameters().ParameterType.Name -join ',') 'IntPtr,IntPtr' 'Window target parameters'
Assert-Equal ($target.ReturnType.GetProperty('Handle').PropertyType) ([IntPtr]) 'Window target handle type'
foreach ($property in @('Left', 'Top', 'Right', 'Bottom', 'Dpi')) {
    Assert-Equal ($target.ReturnType.GetProperty($property).PropertyType) ([int]) "Window target $property type"
}
Assert-Equal ([CazzTools.Overlay.WindowAnchor]::PlaceNoActivate([IntPtr]::Zero, 0, 0, 44, 44)) $false 'Invalid overlay handle'

Add-Type -AssemblyName PresentationFramework
$viewSource = Read-OverlayScript (Join-Path $windows 'OverlayView.ps1')
. ([scriptblock]::Create($viewSource))

$view = New-QuotaOverlayView
try {
    $compact = Get-QuotaOverlayDesiredSize -View $view
    Assert-Equal $compact.Width 44 'Compact width'
    Assert-Equal $compact.Height 44 'Compact height'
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

Write-Output 'Windows quota overlay smoke test passed.'
