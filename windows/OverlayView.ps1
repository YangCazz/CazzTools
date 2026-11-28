function Get-QuotaOverlayField {
    param($Object, [string]$Name)

    if ($null -eq $Object) { return $null }
    if ($Object -is [System.Collections.IDictionary]) { return $Object[$Name] }
    $property = $Object.PSObject.Properties[$Name]
    if ($null -ne $property) { return $property.Value }
    return $null
}

function Get-QuotaOverlayTime {
    param($Seconds)

    if ($null -eq $Seconds -or $Seconds -le 0 -or $Seconds -gt 253402300799) { return $null }
    return [DateTimeOffset]::FromUnixTimeSeconds([long]$Seconds)
}

function Get-QuotaOverlayWindowName {
    param($RateWindow)

    $minutes = Get-QuotaOverlayField $RateWindow 'durationMinutes'
    if ($minutes -eq 10080) { return '每周额度' }
    if ($minutes -gt 0 -and $minutes % 1440 -eq 0) { return ('{0} 天额度' -f ($minutes / 1440)) }
    if ($minutes -gt 0 -and $minutes % 60 -eq 0) { return ('{0} 小时额度' -f ($minutes / 60)) }
    if ($minutes -gt 0) { return ('{0} 分钟额度' -f $minutes) }
    if ((Get-QuotaOverlayField $RateWindow 'kind') -eq 'secondary') { return '次要额度' }
    return '主要额度'
}

function Get-QuotaOverlayPlan {
    param($Plan)

    switch (([string]$Plan).ToLowerInvariant() -replace '[^a-z]', '') {
        free { 'ChatGPT Free' }
        go { 'ChatGPT Go' }
        plus { 'ChatGPT Plus' }
        pro { 'ChatGPT Pro' }
        prolite { 'ChatGPT Pro Lite' }
        team { 'ChatGPT Business' }
        business { 'ChatGPT Business' }
        enterprise { 'ChatGPT Enterprise' }
        edu { 'ChatGPT Edu' }
        api { 'OpenAI API' }
        default { 'ChatGPT' }
    }
}

function Get-QuotaOverlayCredits {
    param($Credits)

    if ((Get-QuotaOverlayField $Credits 'unlimited') -eq $true) { return '不限量' }
    $balance = Get-QuotaOverlayField $Credits 'balance'
    if ($balance -is [string] -and -not [string]::IsNullOrWhiteSpace($balance)) { return $balance }
    if ((Get-QuotaOverlayField $Credits 'hasCredits') -eq $false) { return '0' }
    return '未提供'
}

function Get-QuotaOverlayClockText {
    param([DateTimeOffset]$Deadline, [DateTimeOffset]$Now)

    $seconds = [Math]::Ceiling(($Deadline - $Now).TotalSeconds)
    if ($seconds -le 0) { return '已到时间' }
    if ($seconds -lt 60) { return ('{0} 秒后' -f $seconds) }
    $minutes = [Math]::Ceiling($seconds / 60)
    $days = [Math]::Floor($minutes / 1440)
    $hours = [Math]::Floor($minutes / 60) % 24
    if ($days -gt 0) {
        if ($hours -eq 0) { return ('{0} 天后' -f $days) }
        return ('{0} 天 {1} 小时后' -f $days, $hours)
    }
    if ($hours -gt 0) {
        $remainingMinutes = $minutes % 60
        if ($remainingMinutes -eq 0) { return ('{0} 小时后' -f $hours) }
        return ('{0} 小时 {1} 分后' -f $hours, $remainingMinutes)
    }
    return ('{0} 分后' -f $minutes)
}

function New-QuotaOverlayBrush {
    param([string]$Color)

    $brush = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.ColorConverter]::ConvertFromString($Color))
    $brush.Freeze()
    return $brush
}

function New-QuotaOverlayView {
    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Codex 用量" WindowStyle="None" ResizeMode="NoResize"
        AllowsTransparency="True" Background="Transparent" Topmost="True"
        ShowInTaskbar="False" ShowActivated="False" WindowStartupLocation="Manual"
        SizeToContent="WidthAndHeight" FontFamily="Segoe UI, Microsoft YaHei UI"
        Foreground="#EFEFF0" UseLayoutRounding="True">
  <Window.Resources>
    <Style x:Key="QuotaAction" TargetType="Button">
      <Setter Property="Padding" Value="9,4" />
      <Setter Property="Background" Value="#303539" />
      <Setter Property="Foreground" Value="#EFEFF0" />
      <Setter Property="BorderBrush" Value="#42494E" />
      <Setter Property="BorderThickness" Value="1" />
      <Setter Property="Cursor" Value="Hand" />
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="Surface" Padding="{TemplateBinding Padding}" Background="{TemplateBinding Background}"
                    BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="6">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center" />
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Surface" Property="Background" Value="#41494F" /></Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="Surface" Property="BorderBrush" Value="#73CABB" /></Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter TargetName="Surface" Property="Opacity" Value="0.55" /></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="QuotaMeter" TargetType="ProgressBar">
      <Setter Property="Height" Value="4" />
      <Setter Property="Background" Value="#424646" />
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ProgressBar">
            <Grid>
              <Border x:Name="PART_Track" Background="{TemplateBinding Background}" CornerRadius="2" />
              <Border x:Name="PART_Indicator" HorizontalAlignment="Left" Background="{TemplateBinding Foreground}" CornerRadius="2" />
            </Grid>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>
  <Grid x:Name="Root">
    <Grid.ColumnDefinitions><ColumnDefinition Width="36" /><ColumnDefinition Width="Auto" /></Grid.ColumnDefinitions>
    <Button x:Name="RingButton" Width="36" Height="36" VerticalAlignment="Top" Cursor="Hand"
            AutomationProperties.Name="展开 Codex 用量详情" ToolTip="Codex 用量">
      <Button.Template>
        <ControlTemplate TargetType="Button">
          <Grid>
            <Border x:Name="Disc" CornerRadius="18" Background="#212528" BorderBrush="Transparent" BorderThickness="1" />
            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center" />
          </Grid>
          <ControlTemplate.Triggers>
            <Trigger Property="IsMouseOver" Value="True">
              <Setter TargetName="Disc" Property="Background" Value="#30383D" />
              <Setter TargetName="Disc" Property="BorderBrush" Value="#50585C" />
            </Trigger>
            <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="Disc" Property="BorderBrush" Value="#73CABB" /></Trigger>
          </ControlTemplate.Triggers>
        </ControlTemplate>
      </Button.Template>
      <Grid Width="36" Height="36" IsHitTestVisible="False">
        <Canvas x:Name="DialCanvas" />
        <Border x:Name="ResetBadge" Width="15" Height="15" CornerRadius="8" BorderThickness="1"
                Background="#333D47" BorderBrush="#656F79" HorizontalAlignment="Center" VerticalAlignment="Center">
          <TextBlock x:Name="ResetBadgeValue" Text="—" FontWeight="Bold" Foreground="#FFFFFF" FontSize="9.5"
                     HorizontalAlignment="Center" VerticalAlignment="Center" />
        </Border>
      </Grid>
    </Button>

    <Border x:Name="DetailPanel" Grid.Column="1" Width="344" MaxHeight="560" Margin="6,0,0,0"
            Background="#212121" BorderBrush="#424646" BorderThickness="1" CornerRadius="12" Visibility="Collapsed">
      <ScrollViewer HorizontalScrollBarVisibility="Disabled" VerticalScrollBarVisibility="Auto" Padding="12">
        <StackPanel>
          <TextBlock Text="Codex 用量" FontSize="16" FontWeight="SemiBold" />
          <Border x:Name="StatusPanel" Margin="0,9,0,0" Padding="8,6" Background="#2C3032" CornerRadius="6">
            <TextBlock x:Name="StatusLabel" Text="正在读取 Codex 用量…" TextWrapping="Wrap" Foreground="#C5C9CA" />
          </Border>
          <StackPanel x:Name="QuotaGroups" Margin="0,3,0,0" />
          <Border x:Name="AccountPanel" Visibility="Collapsed" Margin="0,10,0,0" Padding="9,4"
                  BorderBrush="#424646" BorderThickness="1" CornerRadius="8">
            <StackPanel x:Name="AccountRows" />
          </Border>
          <Grid Margin="0,10,0,0">
            <Grid.ColumnDefinitions><ColumnDefinition Width="*" /><ColumnDefinition Width="Auto" /></Grid.ColumnDefinitions>
            <TextBlock x:Name="UpdatedLabel" VerticalAlignment="Center" Foreground="#B7BCBD" FontSize="11" TextTrimming="CharacterEllipsis" />
            <StackPanel Grid.Column="1" Orientation="Horizontal" Margin="6,0,0,0">
              <Button x:Name="RefreshButton" Content="刷新" Style="{StaticResource QuotaAction}" />
              <Button x:Name="ManageButton" Content="管理用量 ↗" Margin="5,0,0,0" Style="{StaticResource QuotaAction}" />
            </StackPanel>
          </Grid>
        </StackPanel>
      </ScrollViewer>
    </Border>
  </Grid>
</Window>
'@
    $window = [System.Windows.Markup.XamlReader]::Parse($xaml)
    $ringButton = $window.FindName('RingButton')
    $view = [pscustomobject]@{
        Window = $window
        Root = $window.FindName('Root')
        RingButton = $ringButton
        DetailPanel = $window.FindName('DetailPanel')
        DialCanvas = $window.FindName('DialCanvas')
        ResetBadge = $window.FindName('ResetBadge')
        ResetBadgeValue = $window.FindName('ResetBadgeValue')
        StatusPanel = $window.FindName('StatusPanel')
        StatusLabel = $window.FindName('StatusLabel')
        QuotaGroups = $window.FindName('QuotaGroups')
        AccountPanel = $window.FindName('AccountPanel')
        AccountRows = $window.FindName('AccountRows')
        UpdatedLabel = $window.FindName('UpdatedLabel')
        RefreshButton = $window.FindName('RefreshButton')
        ManageButton = $window.FindName('ManageButton')
        Countdowns = [System.Collections.Generic.List[object]]::new()
        RingColors = @('#73CABB', '#C1A9DF', '#90B8DF', '#E6BD74' | ForEach-Object { New-QuotaOverlayBrush $_ })
        TrackBrush = New-QuotaOverlayBrush '#424646'
        NeutralRimBrush = New-QuotaOverlayBrush '#656F79'
        ActiveRimBrush = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.ColorConverter]::ConvertFromString('#86AED3'))
        ResetExpiry = $null
        ResetCount = $null
        HasSnapshot = $false
        Expanded = $false
        RingSummary = ''
    }
    Set-QuotaOverlayRings -View $view -RateWindows @()
    return $view
}

function Get-QuotaOverlayDesiredSize {
    param($View)

    $View.Root.InvalidateMeasure()
    $View.Root.Measure([System.Windows.Size]::new([double]::PositiveInfinity, [double]::PositiveInfinity))
    return $View.Root.DesiredSize
}

function Set-QuotaOverlayExpanded {
    param($View, [bool]$Expanded, [bool]$PanelAbove, [double]$MaxPanelHeight = 560, [double]$MaxPanelWidth = 344)

    $View.Expanded = $Expanded
    $View.DetailPanel.MaxHeight = [Math]::Max($View.RingButton.Height, $MaxPanelHeight)
    $View.DetailPanel.Width = [Math]::Max(220, [Math]::Min(344, $MaxPanelWidth))
    $View.DetailPanel.Visibility = if ($Expanded) { 'Visible' } else { 'Collapsed' }
    $View.RingButton.VerticalAlignment = if ($Expanded -and $PanelAbove) { 'Bottom' } else { 'Top' }
    Update-QuotaOverlayRingLabel -View $View
}

function Update-QuotaOverlayRingLabel {
    param($View)

    $action = if ($View.Expanded) { '收起' } else { '展开' }
    $label = '{0} Codex 用量详情' -f $action
    if ($View.RingSummary) { $label += '。' + $View.RingSummary }
    [System.Windows.Automation.AutomationProperties]::SetName($View.RingButton, $label)
    $View.RingButton.ToolTip = $label + ' 按住 Shift 拖动可调整位置。'
}

function Set-QuotaOverlayRings {
    param($View, [object[]]$RateWindows)

    $View.DialCanvas.Children.Clear()
    $ringCount = [Math]::Max(2, $RateWindows.Count)
    $center = $View.RingButton.Width / 2
    $outerRadius = $center - 2.2
    $radialSpace = $outerRadius - ($View.ResetBadge.Width / 2) - 2.9
    $step = [Math]::Min(3.45, $radialSpace / ($ringCount - 1))
    $stroke = [Math]::Min(2.15, $step * 0.74)
    for ($index = 0; $index -lt $ringCount; $index++) {
        $radius = $outerRadius - $index * $step
        $track = [System.Windows.Shapes.Ellipse]::new()
        $track.Width = 2 * $radius
        $track.Height = 2 * $radius
        $track.StrokeThickness = $stroke
        $track.Stroke = $View.TrackBrush
        if ($index -lt $RateWindows.Count -and $RateWindows[$index].Remaining -ge 100) {
            $track.Stroke = $RateWindows[$index].Color
        }
        [System.Windows.Controls.Canvas]::SetLeft($track, $center - $radius)
        [System.Windows.Controls.Canvas]::SetTop($track, $center - $radius)
        [void]$View.DialCanvas.Children.Add($track)

        if ($index -ge $RateWindows.Count) { continue }
        $rate = $RateWindows[$index]
        if ($null -eq $rate.Remaining -or $rate.Remaining -le 0 -or $rate.Remaining -ge 100) { continue }

        $arcRadius = $radius - ($stroke / 2)
        $angle = $rate.Remaining * 2 * [Math]::PI / 100
        $end = [System.Windows.Point]::new($center + $arcRadius * [Math]::Sin($angle), $center - $arcRadius * [Math]::Cos($angle))
        $geometry = [System.Windows.Media.StreamGeometry]::new()
        $context = $geometry.Open()
        try {
            $context.BeginFigure([System.Windows.Point]::new($center, $center - $arcRadius), $false, $false)
            $context.ArcTo($end, [System.Windows.Size]::new($arcRadius, $arcRadius), 0,
                ($rate.Remaining -gt 50), [System.Windows.Media.SweepDirection]::Clockwise, $true, $false)
        } finally {
            $context.Dispose()
        }
        $geometry.Freeze()
        $arc = [System.Windows.Shapes.Path]::new()
        $arc.Data = $geometry
        $arc.Stroke = $rate.Color
        $arc.StrokeThickness = $stroke
        [void]$View.DialCanvas.Children.Add($arc)
    }
}

function Add-QuotaOverlayAccountRow {
    param($View, [string]$Label, [string]$Value, $Deadline = $null)

    $row = [System.Windows.Markup.XamlReader]::Parse(@'
<Grid xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Margin="0,4">
  <Grid.ColumnDefinitions><ColumnDefinition Width="Auto" /><ColumnDefinition Width="*" /></Grid.ColumnDefinitions>
  <TextBlock Name="Label" Foreground="#B7BCBD" VerticalAlignment="Top" />
  <TextBlock Name="Value" Grid.Column="1" Margin="8,0,0,0" TextAlignment="Right" TextWrapping="Wrap" Foreground="#EFEFF0" FontWeight="SemiBold" />
</Grid>
'@)
    $row.FindName('Label').Text = $Label
    $valueLabel = $row.FindName('Value')
    $valueLabel.Text = $Value
    if ($null -ne $Deadline) {
        $valueLabel.ToolTip = $Deadline.LocalDateTime.ToString('yyyy/M/d HH:mm:ss zzz')
        $View.Countdowns.Add([pscustomobject]@{ Label = $valueLabel; Deadline = $Deadline; Prefix = ($Value + ' · ') })
    }
    [void]$View.AccountRows.Children.Add($row)
}

function Add-QuotaOverlayWindowCard {
    param($View, $Rate)

    $card = [System.Windows.Markup.XamlReader]::Parse(@'
<Border xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Margin="0,7,0,0" Padding="9,7"
        BorderBrush="#424646" BorderThickness="1" Background="#292929" CornerRadius="8">
  <StackPanel>
    <Grid>
      <Grid.ColumnDefinitions><ColumnDefinition Width="*" /><ColumnDefinition Width="Auto" /></Grid.ColumnDefinitions>
      <StackPanel Orientation="Horizontal">
        <Ellipse Name="Dot" Width="6" Height="6" VerticalAlignment="Center" Margin="0,0,6,0" />
        <TextBlock Name="WindowName" FontWeight="SemiBold" TextTrimming="CharacterEllipsis" />
      </StackPanel>
      <TextBlock Name="Used" Grid.Column="1" Margin="6,0,0,0" Foreground="#B7BCBD" />
    </Grid>
    <TextBlock Name="Remaining" Margin="0,3,0,4" FontSize="17" FontWeight="SemiBold" />
    <ProgressBar Name="Meter" Margin="0,1,0,0" />
    <Grid Margin="0,6,0,0">
      <Grid.ColumnDefinitions><ColumnDefinition Width="*" /><ColumnDefinition Width="Auto" /></Grid.ColumnDefinitions>
      <TextBlock Name="ResetTime" Foreground="#B7BCBD" />
      <TextBlock Name="Countdown" Grid.Column="1" Foreground="#B7BCBD" />
    </Grid>
  </StackPanel>
</Border>
'@)
    $card.FindName('Dot').Fill = $Rate.Color
    $card.FindName('WindowName').Text = $Rate.Name
    $used = $card.FindName('Used')
    $remaining = $card.FindName('Remaining')
    $meter = $card.FindName('Meter')
    if ($null -eq $Rate.Remaining) {
        $used.Text = '消耗未提供'
        $remaining.Text = '剩余额度未提供'
        $remaining.FontSize = 13
        $meter.Visibility = 'Collapsed'
    } else {
        $used.Text = '已用 {0:0.##}%' -f $Rate.Used
        $remaining.Text = '剩余 {0:0.##}%' -f $Rate.Remaining
        $meter.Style = $View.Window.Resources['QuotaMeter']
        $meter.Foreground = $Rate.Color
        $meter.Maximum = 100
        $meter.Value = $Rate.Remaining
    }
    $resetTime = $card.FindName('ResetTime')
    $resetTime.Text = '重置时间未提供'
    if ($null -ne $Rate.ResetTime) {
        $resetTime.Text = '重置 ' + $Rate.ResetTime.LocalDateTime.ToString('M/d HH:mm')
        $resetTime.ToolTip = $Rate.ResetTime.LocalDateTime.ToString('yyyy/M/d HH:mm:ss zzz')
        $View.Countdowns.Add([pscustomobject]@{ Label = $card.FindName('Countdown'); Deadline = $Rate.ResetTime; Prefix = '' })
    }
    [void]$View.QuotaGroups.Children.Add($card)
}

function Set-QuotaOverlaySnapshot {
    param($View, $Snapshot)

    $failure = Get-QuotaOverlayField $Snapshot 'error'
    if ($null -eq $Snapshot -or $null -ne $failure) {
        $message = [string](Get-QuotaOverlayField $failure 'message')
        if (-not $message) { $message = '暂时无法读取 Codex 用量。' }
        if ($View.HasSnapshot) { $message += ' 当前显示上次读取的数据。' }
        $View.StatusLabel.Text = $message
        $View.StatusPanel.Visibility = 'Visible'
        return
    }

    $View.HasSnapshot = $true
    $View.QuotaGroups.Children.Clear()
    $View.AccountRows.Children.Clear()
    $View.Countdowns.Clear()
    $windows = [System.Collections.Generic.List[object]]::new()
    $buckets = @(Get-QuotaOverlayField $Snapshot 'buckets' | Where-Object { $null -ne $_ })
    foreach ($bucket in $buckets) {
        $bucketName = [string](Get-QuotaOverlayField $bucket 'name')
        if (-not $bucketName) { $bucketName = [string](Get-QuotaOverlayField $bucket 'id') }
        foreach ($window in @(Get-QuotaOverlayField $bucket 'windows' | Where-Object { $null -ne $_ })) {
            $used = Get-QuotaOverlayField $window 'usedPercent'
            $remaining = $null
            if ($null -ne $used -and $used -ge 0) { $remaining = [Math]::Max(0.0, 100.0 - [double]$used) }
            $name = Get-QuotaOverlayWindowName $window
            if ($buckets.Count -gt 1 -and $bucketName) { $name = $bucketName + ' · ' + $name }
            $windows.Add([pscustomobject]@{
                Name = $name
                Duration = Get-QuotaOverlayField $window 'durationMinutes'
                Used = $used
                Remaining = $remaining
                ResetTime = Get-QuotaOverlayTime (Get-QuotaOverlayField $window 'resetsAt')
                Color = $null
            })
        }
    }
    $sorted = @($windows | Sort-Object -Property Duration -Descending)
    $summary = [System.Collections.Generic.List[string]]::new()
    for ($index = 0; $index -lt $sorted.Count; $index++) {
        $rate = $sorted[$index]
        $rate.Color = $View.RingColors[$index % $View.RingColors.Count]
        Add-QuotaOverlayWindowCard -View $View -Rate $rate
        if ($null -ne $rate.Remaining) { $summary.Add(('{0}剩余 {1:0.##}%' -f $rate.Name, $rate.Remaining)) }
    }
    Set-QuotaOverlayRings -View $View -RateWindows $sorted
    $View.StatusPanel.Visibility = 'Collapsed'
    if ($sorted.Count -eq 0) {
        $View.StatusLabel.Text = '当前账户暂无可显示的额度窗口。'
        $View.StatusPanel.Visibility = 'Visible'
    }

    Add-QuotaOverlayAccountRow -View $View -Label '用量来源' -Value (Get-QuotaOverlayPlan (Get-QuotaOverlayField $Snapshot 'planType'))
    Add-QuotaOverlayAccountRow -View $View -Label '积分余额' -Value (Get-QuotaOverlayCredits (Get-QuotaOverlayField $Snapshot 'credits'))
    $View.ResetCount = Get-QuotaOverlayField $Snapshot 'availableResetCount'
    $View.ResetExpiry = Get-QuotaOverlayTime (Get-QuotaOverlayField $Snapshot 'nextResetCreditExpiresAt')
    $countLabel = '未提供'
    $View.ResetBadgeValue.Text = '—'
    if ($null -ne $View.ResetCount) {
        $countLabel = '{0} 次' -f $View.ResetCount
        $View.ResetBadgeValue.Text = [string]$View.ResetCount
    }
    $View.ResetBadgeValue.FontSize = if ($View.ResetBadgeValue.Text.Length -gt 2) { 7 } else { 9.5 }
    Add-QuotaOverlayAccountRow -View $View -Label '可用重置次数' -Value $countLabel
    $summary.Add(('可用重置次数 {0}' -f $countLabel))
    $View.RingSummary = $summary -join '，'
    if ($null -ne $View.ResetExpiry) {
        $date = $View.ResetExpiry.LocalDateTime.ToString('M/d HH:mm')
        Add-QuotaOverlayAccountRow -View $View -Label '重置机会最早到期' -Value $date -Deadline $View.ResetExpiry
    }
    $View.AccountPanel.Visibility = 'Visible'

    $fetchedAt = Get-QuotaOverlayField $Snapshot 'fetchedAt'
    $View.UpdatedLabel.Text = ''
    $View.UpdatedLabel.ToolTip = $null
    if ($fetchedAt -gt 0 -and $fetchedAt -le 253402300799999) {
        $last = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$fetchedAt).LocalDateTime
        $View.UpdatedLabel.Text = '更新于 ' + $last.ToString('M/d HH:mm')
        $View.UpdatedLabel.ToolTip = $last.ToString('yyyy/M/d HH:mm:ss zzz')
    }
    Update-QuotaOverlayRingLabel -View $View
    Update-QuotaOverlayClocks -View $View
}

function Update-QuotaOverlayClocks {
    param($View)

    $now = [DateTimeOffset]::UtcNow
    foreach ($clock in $View.Countdowns) {
        $text = $clock.Prefix + (Get-QuotaOverlayClockText -Deadline $clock.Deadline -Now $now)
        if ($clock.Label.Text -ne $text) { $clock.Label.Text = $text }
    }
    if ($View.ResetCount -gt 0) {
        $opacity = 0.9
        if ($null -ne $View.ResetExpiry) {
            $fraction = [Math]::Max(0.0, [Math]::Min(1.0, ($View.ResetExpiry - $now).TotalDays))
            $opacity = 0.33 + 0.57 * $fraction
        }
        $View.ActiveRimBrush.Opacity = $opacity
        $View.ResetBadge.BorderBrush = $View.ActiveRimBrush
    } else {
        $View.ResetBadge.BorderBrush = $View.NeutralRimBrush
    }
}
