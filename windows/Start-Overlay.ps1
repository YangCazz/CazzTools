#requires -Version 5.1

param([switch]$EnableAutoStart, [switch]$DisableAutoStart)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($EnableAutoStart -and $DisableAutoStart) { throw 'Choose one automatic startup option.' }
. (Join-Path $PSScriptRoot 'OverlayAutoStart.ps1')
if ($DisableAutoStart) {
    Set-QuotaOverlayAutoStart -Enabled $false
    return
}
if ($EnableAutoStart) { Set-QuotaOverlayAutoStart -Enabled $true }

# The dial center in DIPs from the Codex window's left and bottom edges.
$script:overlayDefaults = @{ X = 35.5; Bottom = 135.0 }
$script:overlayPosition = $script:overlayDefaults.Clone()
$script:overlaySettingsPath = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'CazzTools\QuotaOverlay\position.json'
$script:embeddedStatusDirectory = Join-Path (Split-Path -Parent $script:overlaySettingsPath) 'embedded'
$script:overlayReaderPath = Join-Path $PSScriptRoot 'read-quota.cjs'
$script:overlayReader = $null
$script:overlayNextRead = [DateTime]::MinValue
$script:overlayTarget = $null
$script:overlayExpanded = $false
$script:overlayDragOrigin = $null
$script:overlayBounds = ''
$script:overlayLayout = ''
$script:overlaySecond = -1

function Read-OverlayPosition {
    if (-not (Test-Path -LiteralPath $script:overlaySettingsPath -PathType Leaf)) { return }
    try {
        $position = Get-Content -LiteralPath $script:overlaySettingsPath -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($key in $script:overlayDefaults.Keys) {
            $value = [double]$position.$key
            if (-not [double]::IsNaN($value) -and -not [double]::IsInfinity($value) -and $value -ge $script:overlayRingRadius) {
                $script:overlayPosition[$key] = $value
            }
        }
    } catch {
        $script:overlayPosition = $script:overlayDefaults.Clone()
    }
}

function Save-OverlayPosition {
    try {
        $directory = Split-Path -Parent $script:overlaySettingsPath
        [IO.Directory]::CreateDirectory($directory) | Out-Null
        $script:overlayPosition | ConvertTo-Json -Compress | Set-Content -LiteralPath $script:overlaySettingsPath -Encoding UTF8
    } catch {
        $script:overlayView.RingButton.ToolTip = '当前的位置已调整，保存位置失败。'
    }
}

function Show-OverlayReadError([string]$Code, [string]$Message) {
    Set-QuotaOverlaySnapshot -View $script:overlayView -Snapshot ([pscustomobject]@{
        error = [pscustomobject]@{ code = $Code; message = $Message }
    })
}

function Stop-OverlayRead {
    if ($null -eq $script:overlayReader) { return }
    $process = $script:overlayReader.Process
    $script:overlayReader = $null
    try {
        if (-not $process.HasExited) { $process.Kill() }
    } catch [InvalidOperationException] {
        # The child exited before Kill.
    } finally {
        $process.Dispose()
        $script:overlayView.RefreshButton.IsEnabled = $true
    }
}

function Start-OverlayRead {
    if ($null -ne $script:overlayReader) { return }

    $script:overlayNextRead = [DateTime]::UtcNow.AddMinutes(1)
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $script:overlayNodePath
    $info.Arguments = '"' + $script:overlayReaderPath + '"'
    if ($script:overlayCliPath) {
        $info.Arguments += ' --codex-executable "' + $script:overlayCliPath + '"'
    }
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.StandardOutputEncoding = [Text.Encoding]::UTF8
    $info.RedirectStandardError = $true
    $info.StandardErrorEncoding = [Text.Encoding]::UTF8
    $process = New-Object Diagnostics.Process
    $process.StartInfo = $info
    try {
        if (-not $process.Start()) { throw 'Node.js could not start.' }
        $process.StandardError.ReadToEndAsync() | Out-Null
        $script:overlayReader = @{
            Process = $process
            Output = $process.StandardOutput.ReadToEndAsync()
            Deadline = [DateTime]::UtcNow.AddSeconds(20)
        }
        $script:overlayView.RefreshButton.IsEnabled = $false
    } catch {
        $process.Dispose()
        Show-OverlayReadError 'READER_START_FAILED' '无法启动额度查询。请检查本机 Node.js 安装。'
    }
}

function Update-OverlayRead {
    if ($null -eq $script:overlayReader) { return }
    $reader = $script:overlayReader
    if ($reader.Process.HasExited -and $reader.Output.IsCompleted) {
        try {
            if ($reader.Process.ExitCode -ne 0) { throw 'Quota reader exited with an error.' }
            $snapshot = $reader.Output.GetAwaiter().GetResult() | ConvertFrom-Json
            Set-QuotaOverlaySnapshot -View $script:overlayView -Snapshot $snapshot
        } catch {
            Show-OverlayReadError 'READER_FAILED' '暂时无法读取 Codex 用量。'
        } finally {
            Stop-OverlayRead
        }
    } elseif ([DateTime]::UtcNow -ge $reader.Deadline) {
        Stop-OverlayRead
        Show-OverlayReadError 'TIMEOUT' '读取用量超时，请稍后刷新。'
    }
}

function Update-OverlayPosition {
    $previous = [IntPtr]::Zero
    if ($null -ne $script:overlayTarget) { $previous = $script:overlayTarget.Handle }
    $target = [CazzTools.Overlay.WindowAnchor]::GetTarget($previous, $script:overlayHandle)
    $embedded = $false
    if ($null -ne $target) {
        $marker = Join-Path $script:embeddedStatusDirectory ($target.ProcessId.ToString() + '.json')
        $lastMounted = [IO.File]::GetLastWriteTimeUtc($marker)
        $now = [DateTime]::UtcNow
        $embedded = $lastMounted -gt $now.AddSeconds(-8) -and $lastMounted -le $now
    }
    if ($null -eq $target -or $embedded) {
        if ($script:overlayView.Window.IsVisible) { $script:overlayView.Window.Hide() }
        $script:overlayTarget = $null
        $script:overlayExpanded = $false
        $script:overlayBounds = ''
        return
    }

    $script:overlayTarget = $target
    $scale = $target.Dpi / 96.0
    $ringSize = [int][Math]::Ceiling($script:overlayRingSize * $scale)
    $workArea = [Windows.Forms.Screen]::FromHandle($target.Handle).WorkingArea
    $left = [Math]::Max($target.Left, $workArea.Left)
    $top = [Math]::Max($target.Top, $workArea.Top)
    $right = [Math]::Min($target.Right, $workArea.Right)
    $bottom = [Math]::Min($target.Bottom, $workArea.Bottom)
    if (($right - $left) -lt $ringSize -or ($bottom - $top) -lt $ringSize) {
        if ($script:overlayView.Window.IsVisible) { $script:overlayView.Window.Hide() }
        $script:overlayBounds = ''
        return
    }
    $desiredX = $target.Left + [int][Math]::Round(($script:overlayPosition.X - $script:overlayRingRadius) * $scale)
    $desiredY = $target.Bottom - [int][Math]::Round(($script:overlayPosition.Bottom + $script:overlayRingRadius) * $scale)
    $ringX = [Math]::Max($left, [Math]::Min($desiredX, $right - $ringSize))
    $ringY = [Math]::Max($top, [Math]::Min($desiredY, $bottom - $ringSize))

    $above = ($ringY + $ringSize - $top) -ge ($bottom - $ringY)
    $maxHeightPixels = $bottom - $ringY
    if ($above) { $maxHeightPixels = $ringY + $ringSize - $top }
    $maxPanelHeight = [int][Math]::Min(560, [Math]::Floor($maxHeightPixels / $scale))
    $panelOffset = $script:overlayRingSize + $script:overlayPanelGap
    $minimumPanelRight = $ringX + [int][Math]::Ceiling(($panelOffset + 220) * $scale)
    $panelRight = [Math]::Min($workArea.Right, [Math]::Max($target.Right, $minimumPanelRight))
    $maxPanelWidth = [int][Math]::Min(344, [Math]::Floor(($panelRight - $ringX) / $scale) - $panelOffset)
    $showPanel = $script:overlayExpanded -and $maxPanelWidth -ge 220 -and $maxPanelHeight -ge 100
    $layout = "$showPanel/$above/$maxPanelHeight/$maxPanelWidth"
    if ($layout -ne $script:overlayLayout) {
        if ($showPanel) {
            Set-QuotaOverlayExpanded -View $script:overlayView -Expanded $true -PanelAbove $above -MaxPanelHeight $maxPanelHeight -MaxPanelWidth $maxPanelWidth
        } else {
            Set-QuotaOverlayExpanded -View $script:overlayView -Expanded $false -PanelAbove $false
        }
        $script:overlayLayout = $layout
    }

    $desired = Get-QuotaOverlayDesiredSize -View $script:overlayView
    $width = [int][Math]::Ceiling($desired.Width * $scale)
    $height = [int][Math]::Ceiling($desired.Height * $scale)
    $y = $ringY
    if ($showPanel -and $above) { $y = $ringY + $ringSize - $height }
    $bounds = "$ringX/$y/$width/$height"
    if ($bounds -ne $script:overlayBounds) {
        if (-not [CazzTools.Overlay.WindowAnchor]::PlaceNoActivate($script:overlayHandle, $ringX, $y, $width, $height)) { return }
        $script:overlayBounds = $bounds
    }
    if (-not $script:overlayView.Window.IsVisible) { $script:overlayView.Window.Show() }
}

function Get-OverlayCodexExecutable {
    $cli = Get-Command -Name codex.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cli) { return $cli.Source }

    # Microsoft Store installs the CLI beside the desktop app without adding it to PATH.
    $packages = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Sort-Object -Property Version -Descending
    foreach ($package in $packages) {
        $candidate = Join-Path $package.InstallLocation 'app\resources\codex.exe'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    return $null
}

function Add-OverlayMenuItem($Menu, [string]$Label, [scriptblock]$Action) {
    $item = New-Object Windows.Controls.MenuItem
    $item.Header = $Label
    $item.Add_Click($Action)
    $Menu.Items.Add($item) | Out-Null
}

$isNewInstance = $false
$overlayMutex = [Threading.Mutex]::new($true, 'Local\CazzTools.CodexQuotaOverlay', [ref]$isNewInstance)
if (-not $isNewInstance) { $overlayMutex.Dispose(); return }

try {
    Add-Type -AssemblyName PresentationFramework, System.Windows.Forms
    Add-Type -Path (Join-Path $PSScriptRoot 'WindowAnchor.cs')
    [CazzTools.Overlay.WindowAnchor]::EnablePerMonitorDpi()
    . (Join-Path $PSScriptRoot 'OverlayView.ps1')

    $script:overlayNodePath = (Get-Command -Name node.exe -CommandType Application | Select-Object -First 1).Source
    $script:overlayCliPath = Get-OverlayCodexExecutable

    $script:overlayApp = New-Object Windows.Application
    $script:overlayApp.ShutdownMode = 'OnExplicitShutdown'
    $script:overlayView = New-QuotaOverlayView
    $script:overlayRingSize = $script:overlayView.RingButton.Width
    $script:overlayRingRadius = $script:overlayRingSize / 2
    $script:overlayPanelGap = $script:overlayView.DetailPanel.Margin.Left
    Read-OverlayPosition
    $script:overlayHandle = [Windows.Interop.WindowInteropHelper]::new($script:overlayView.Window).EnsureHandle()
    $script:overlayView.RingButton.Add_Click({
        $script:overlayExpanded = -not $script:overlayExpanded
        Update-OverlayPosition
    })
    $script:overlayView.RefreshButton.Add_Click({ Start-OverlayRead })
    $script:overlayView.ManageButton.Add_Click({ Start-Process -FilePath 'https://chatgpt.com/codex/settings/usage' })
    $script:overlayView.Window.Add_PreviewKeyDown({
        param($sender, $eventArgs)
        if ($eventArgs.Key -eq 'Escape' -and $script:overlayExpanded) {
            $script:overlayExpanded = $false
            Update-OverlayPosition
            $eventArgs.Handled = $true
        }
    })

    $script:overlayView.RingButton.Add_PreviewMouseLeftButtonDown({
        param($sender, $eventArgs)
        if (-not ([Windows.Input.Keyboard]::Modifiers -band [Windows.Input.ModifierKeys]::Shift) -or $null -eq $script:overlayTarget) { return }
        if (-not $sender.CaptureMouse()) { return }
        $script:overlayDragOrigin = @{ Pointer = [Windows.Forms.Cursor]::Position; Position = $script:overlayPosition.Clone() }
        $sender.Cursor = [Windows.Input.Cursors]::SizeAll
        $eventArgs.Handled = $true
    })
    $script:overlayView.RingButton.Add_PreviewMouseMove({
        param($sender, $eventArgs)
        if ($null -eq $script:overlayDragOrigin -or $null -eq $script:overlayTarget) { return }
        $pointer = [Windows.Forms.Cursor]::Position
        $scale = $script:overlayTarget.Dpi / 96.0
        $script:overlayPosition.X = [Math]::Max($script:overlayRingRadius, $script:overlayDragOrigin.Position.X + ($pointer.X - $script:overlayDragOrigin.Pointer.X) / $scale)
        $script:overlayPosition.Bottom = [Math]::Max($script:overlayRingRadius, $script:overlayDragOrigin.Position.Bottom - ($pointer.Y - $script:overlayDragOrigin.Pointer.Y) / $scale)
        Update-OverlayPosition
        $eventArgs.Handled = $true
    })
    $script:overlayView.RingButton.Add_PreviewMouseLeftButtonUp({
        param($sender, $eventArgs)
        if ($null -eq $script:overlayDragOrigin) { return }
        $sender.ReleaseMouseCapture()
        $eventArgs.Handled = $true
    })
    $script:overlayView.RingButton.Add_LostMouseCapture({
        param($sender, $eventArgs)
        if ($null -eq $script:overlayDragOrigin) { return }
        $script:overlayDragOrigin = $null
        $sender.Cursor = [Windows.Input.Cursors]::Hand
        Save-OverlayPosition
    })

    $menu = New-Object Windows.Controls.ContextMenu
    $movementHint = New-Object Windows.Controls.MenuItem
    $movementHint.Header = '按住 Shift 拖动可调整位置'
    $movementHint.IsEnabled = $false
    $menu.Items.Add($movementHint) | Out-Null
    Add-OverlayMenuItem $menu '恢复默认位置' {
        $script:overlayPosition = $script:overlayDefaults.Clone()
        Save-OverlayPosition
        Update-OverlayPosition
    }
    Add-OverlayMenuItem $menu '刷新用量' { Start-OverlayRead }
    $script:overlayAutoStartItem = New-Object Windows.Controls.MenuItem
    $script:overlayAutoStartItem.Header = '登录 Windows 后自动启动'
    $script:overlayAutoStartItem.IsCheckable = $true
    $script:overlayAutoStartItem.Add_Click({
        param($sender, $eventArgs)
        try {
            Set-QuotaOverlayAutoStart -Enabled $sender.IsChecked
        } catch {
            $sender.IsChecked = Test-QuotaOverlayAutoStart
            [Windows.MessageBox]::Show("无法更改自动启动设置。`n$($_.Exception.Message)", 'CazzTools') | Out-Null
        }
    })
    $menu.Items.Add($script:overlayAutoStartItem) | Out-Null
    $menu.Add_Opened({ $script:overlayAutoStartItem.IsChecked = Test-QuotaOverlayAutoStart })
    Add-OverlayMenuItem $menu '退出浮层' { $script:overlayView.Window.Close() }
    $script:overlayView.RingButton.ContextMenu = $menu

    $script:overlayTimer = New-Object Windows.Threading.DispatcherTimer
    $script:overlayActiveInterval = [TimeSpan]::FromMilliseconds(120)
    $script:overlayIdleInterval = [TimeSpan]::FromMilliseconds(500)
    $script:overlayTimer.Interval = $script:overlayActiveInterval
    $script:overlayTimer.Add_Tick({
        Update-OverlayRead
        Update-OverlayPosition
        $now = [DateTime]::UtcNow
        if ($script:overlayView.Window.IsVisible) {
            if ($now -ge $script:overlayNextRead) { Start-OverlayRead }
            if ($now.Second -ne $script:overlaySecond) {
                $script:overlaySecond = $now.Second
                Update-QuotaOverlayClocks -View $script:overlayView
            }
        }
        $interval = $script:overlayIdleInterval
        if ($script:overlayView.Window.IsVisible -or $null -ne $script:overlayReader) { $interval = $script:overlayActiveInterval }
        if ($script:overlayTimer.Interval -ne $interval) { $script:overlayTimer.Interval = $interval }
    })
    $script:overlayView.Window.Add_Closed({
        $script:overlayTimer.Stop()
        Stop-OverlayRead
        $script:overlayApp.Shutdown()
    })
    $script:overlayTimer.Start()
    $script:overlayApp.Run() | Out-Null
} catch {
    $message = "无法启动 Codex 用量浮层。`n$($_.Exception.Message)"
    [Windows.MessageBox]::Show($message, 'CazzTools') | Out-Null
    exit 1
} finally {
    $overlayMutex.ReleaseMutex()
    $overlayMutex.Dispose()
}
