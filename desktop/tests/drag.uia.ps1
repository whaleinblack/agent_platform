# Changing a size by dragging must stay smooth with long messages and a large board: each step lays out only the rows in or
# near view, the others follow when the window is idle, and what is being read stays in its place. Runs the window inside
# this process to measure each step. Uses tests\chat-fixture.cjs. After Build.ps1:
#   powershell -ExecutionPolicy Bypass -File desktop\tests\run.ps1 drag
param([string]$Configuration = 'Package', [int]$Limit = 150)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
$desktop = Split-Path $PSScriptRoot; $work = Join-Path $desktop 'obj\drag-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
[IO.File]::WriteAllText((Join-Path $work 'settings.json'), '{"localService":false,"autoUpdate":false}')
$start = New-Object Diagnostics.ProcessStartInfo 'node', "`"$(Join-Path (Split-Path $desktop) 'tests\chat-fixture.cjs')`""
$start.UseShellExecute = $false; $start.CreateNoWindow = $true; $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true
$start.EnvironmentVariables['NOTES'] = '300'; $start.EnvironmentVariables['LONG'] = '1'
$server = [Diagnostics.Process]::Start($start); $script:failed = 0
$private = [Reflection.BindingFlags]'Instance,NonPublic'
function Check([bool]$condition, [string]$name) { if ($condition) { Write-Output "ok   $name" } else { $script:failed++; Write-Output "FAIL $name" } }
function Pump([int]$milliseconds) {
  $frame = New-Object Windows.Threading.DispatcherFrame; $timer = New-Object Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds($milliseconds); $timer.Add_Tick({ $timer.Stop(); $frame.Continue = $false }.GetNewClosure()); $timer.Start()
  [Windows.Threading.Dispatcher]::PushFrame($frame)
}
function Open-Tab([string]$name) { $window.SelectTab($name); Pump 4000 }
# One step of a drag with everything it causes, as dragging does it: the next step comes after the window is idle again.
function Drag([string]$part, [double]$from) {
  $longest = 0
  for ($i = 0; $i -lt 12; $i++) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    [void]$resize.Invoke($window, @($part, [double]($from + 8 * $i))); $window.UpdateLayout()
    $window.Dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::ApplicationIdle)
    $longest = [Math]::Max($longest, $watch.ElapsedMilliseconds)
  }
  $longest
}
function Panels($element) {
  if ($element.GetType().Name -eq 'RowsPanel') { $element }
  for ($i = 0; $i -lt [Windows.Media.VisualTreeHelper]::GetChildrenCount($element); $i++) { Panels ([Windows.Media.VisualTreeHelper]::GetChild($element, $i)) }
}
# Waits until all rows have followed. Returns the longest time the window was busy at a stretch.
function Settle($list) {
  $longest = 0; $watch = [Diagnostics.Stopwatch]::StartNew(); $all = @(Panels $list)
  while ($watch.ElapsedMilliseconds -lt 30000 -and @($all | Where-Object IsLate).Count) {
    $one = [Diagnostics.Stopwatch]::StartNew(); Pump 1; $longest = [Math]::Max($longest, $one.ElapsedMilliseconds)
  }
  $longest
}
# Every row has the width of its list and the height its text needs there.
function Complete($list) {
  foreach ($panel in @(Panels $list)) {
    foreach ($row in $panel.Children) {
      if (-not $row.IsVisible) { continue }
      $height = $row.DesiredSize.Height
      if ([Math]::Abs($row.RenderSize.Width - $panel.ActualWidth) -gt 1) { Write-Host "width $($row.RenderSize.Width) of $($panel.ActualWidth) laid"; return $false }
      $given = [double]$panel.GetType().GetField('width', $private).GetValue($panel)
      $row.InvalidateMeasure(); $row.Measure((New-Object Windows.Size $given, ([double]::PositiveInfinity)))
      if ([Math]::Abs($row.DesiredSize.Height - $height) -gt 1) { Write-Host "row $($panel.Children.IndexOf($row)) height $height, needs $($row.DesiredSize.Height), given $given of $($panel.ActualWidth)"; return $false }
    }
  }
  $true
}
function Top($element) { $element.TranslatePoint((New-Object Windows.Point 0, 0), $window).Y }
try {
  $dev = $server.StandardOutput.ReadLine() | ConvertFrom-Json
  $env:AGENTDESK_DATA = $work
  $assembly = [Reflection.Assembly]::LoadFrom((Join-Path $desktop "bin\$Configuration\AgentDesk.exe"))
  [Windows.Application]::ResourceAssembly = $assembly
  $type = $assembly.GetType('AgentDesk.App'); $options = $type.GetProperty('Options').GetValue($null)
  $options['base'] = "$($dev.origin)/agents"; $options['dev-cookie'] = $dev.cookie; $options['lang'] = 'zh'; $options['theme'] = 'dark'
  $app = [Activator]::CreateInstance($type); $app.InitializeComponent()
  for ($i = 0; $i -lt 50 -and -not ($app.MainWindow -and $app.MainWindow.IsLoaded); $i++) { Pump 200 }
  $window = $app.MainWindow; Pump 4000
  $resize = $window.GetType().GetMethod('Resize', $private)

  Open-Tab 'messages'; $list = $window.FindName('MessageList'); $scroll = $window.FindName('ChatScroll')
  foreach ($part in @(@('sidebar', 200), @('above', 40), @('compose', 60))) { $longest = Drag $part[0] $part[1]; Check ($longest -lt $Limit) "messages: dragging '$($part[0])' is smooth (longest step $longest ms)" }
  $longest = Settle $list; Check ($longest -lt $Limit) "messages: the other rows follow in short steps (longest $longest ms)"
  Check ($scroll.ScrollableHeight - $scroll.VerticalOffset -lt 2) 'messages: the chat stays at its end'
  Check (Complete $list) 'messages: every row fits the new width'

  # Reading in the middle: the row at the top of the view may not move while the rows above it follow.
  $scroll.ScrollToVerticalOffset($scroll.ScrollableHeight / 2); Pump 500
  [void](Drag 'sidebar' 180); $panel = @(Panels $list)[0]; $edge = Top $scroll
  $row = $panel.Children | Where-Object { (Top $_) -ge $edge } | Select-Object -First 1; $was = Top $row
  Check ($panel.IsLate) 'messages: rows outside the view are still waiting'
  [void](Settle $list); $moved = [Math]::Round([Math]::Abs((Top $row) - $was), 1)
  Check ($moved -lt 2) "messages: the row being read stays in its place (moved $moved)"

  Open-Tab 'board'; $list = $window.FindName('NoteWeeks')
  foreach ($part in @(@('sidebar', 200), @('pane', 260))) { $longest = Drag $part[0] $part[1]; Check ($longest -lt $Limit) "board: dragging '$($part[0])' is smooth (longest step $longest ms)" }
  $longest = Settle $list; Check ($longest -lt $Limit) "board: the other notes follow in short steps (longest $longest ms)"
  Check (Complete $list) 'board: every note fits the new width'
  if ($script:failed) { throw "$script:failed checks failed" }
  Write-Output 'All checks passed.'
} finally {
  if (-not $server.HasExited) { $server.StandardInput.Close(); if (-not $server.WaitForExit(5000)) { $server.Kill() } }
}
[Environment]::Exit(0)
