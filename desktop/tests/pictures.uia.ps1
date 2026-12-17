# A picture of the chat opens inside the window: the arrow keys and buttons go through all pictures of the project, the
# wheel zooms, Escape or a click beside the picture closes it. Runs the window inside this process (see dialogs.uia.ps1).
#   powershell -ExecutionPolicy Bypass -File desktop\tests\run.ps1 pictures
param([string]$Configuration = 'Package')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
$desktop = Split-Path $PSScriptRoot; $work = Join-Path $desktop 'obj\pictures-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
[IO.File]::WriteAllText((Join-Path $work 'settings.json'), '{"localService":false,"autoUpdate":false}')
$start = New-Object Diagnostics.ProcessStartInfo 'node', "`"$(Join-Path (Split-Path $desktop) 'tests\chat-fixture.cjs')`""
$start.EnvironmentVariables['PICTURES'] = '1'; $start.UseShellExecute = $false; $start.CreateNoWindow = $true; $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true
$server = [Diagnostics.Process]::Start($start); $script:failed = 0
$private = [Reflection.BindingFlags]'Instance,NonPublic'
function Check([bool]$condition, [string]$name) { if ($condition) { Write-Output "ok   $name" } else { $script:failed++; Write-Output "FAIL $name" } }
function Pump([int]$milliseconds) {
  $frame = New-Object Windows.Threading.DispatcherFrame; $timer = New-Object Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds($milliseconds); $timer.Add_Tick({ $timer.Stop(); $frame.Continue = $false }.GetNewClosure()); $timer.Start()
  [Windows.Threading.Dispatcher]::PushFrame($frame)
  # As in a real event, what the window awaits continues on its own thread.
  [Threading.SynchronizationContext]::SetSynchronizationContext((New-Object Windows.Threading.DispatcherSynchronizationContext))
}
function Viewer { $window.FindName('PictureLayer').Content }
function Part([string]$name) { (Viewer).GetType().GetField($name, $private).GetValue((Viewer)) }
function State { "$((Part 'name').Text) $((Part 'count').Text)" }
function Key([string]$key) {
  $press = New-Object Windows.Input.KeyEventArgs ([Windows.Input.Keyboard]::PrimaryDevice), ([Windows.PresentationSource]::FromVisual($window)), 0, ([Windows.Input.Key]$key)
  $press.RoutedEvent = [Windows.Input.Keyboard]::PreviewKeyDownEvent
  $window.RaiseEvent($press); Pump 900
}
function Press([string]$part) { (Part $part).RaiseEvent((New-Object Windows.RoutedEventArgs ([Windows.Controls.Primitives.ButtonBase]::ClickEvent))); Pump 900 }
function Find($node, [string]$id) {
  if ($node -is [Windows.Controls.Button] -and $node.DataContext -and $node.DataContext.GetType().Name -eq 'AttachmentItem' -and $node.DataContext.Id -eq $id) { return $node }
  for ($i = 0; $i -lt [Windows.Media.VisualTreeHelper]::GetChildrenCount($node); $i++) { $found = Find ([Windows.Media.VisualTreeHelper]::GetChild($node, $i)) $id; if ($found) { return $found } }
}
function Open([string]$id) {
  $button = Find $window.FindName('MessageList') $id; if (-not $button) { throw "The chat shows no file $id." }
  $button.RaiseEvent((New-Object Windows.RoutedEventArgs ([Windows.Controls.Primitives.ButtonBase]::ClickEvent))); Pump 1500
}
function At($element, [double]$x, [double]$y) { $element.TranslatePoint((New-Object Windows.Point $x, $y), $window) }
function Mouse([Windows.Point]$at, [int]$wheel) {
  $hit = $window.InputHitTest($at)
  if ($wheel) { $event = New-Object Windows.Input.MouseWheelEventArgs ([Windows.Input.Mouse]::PrimaryDevice), 0, $wheel; $event.RoutedEvent = [Windows.Input.Mouse]::MouseWheelEvent }
  else { $event = New-Object Windows.Input.MouseButtonEventArgs ([Windows.Input.Mouse]::PrimaryDevice), 0, ([Windows.Input.MouseButton]::Left); $event.RoutedEvent = [Windows.Input.Mouse]::MouseDownEvent }
  $hit.RaiseEvent($event); Pump 300
}
function Save-Shot([string]$name) {
  $root = $window.Content; $bitmap = New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$root.ActualWidth), ([int]$root.ActualHeight), 96, 96, ([Windows.Media.PixelFormats]::Pbgra32)
  $bitmap.Render($root); $encoder = New-Object Windows.Media.Imaging.PngBitmapEncoder; $encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
  $file = [IO.File]::Create((Join-Path $work "$name.png")); $encoder.Save($file); $file.Close()
}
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
  $window.SelectTab('messages'); Pump 2500
  Check ($null -eq (Viewer)) 'no picture is open at first'
  Open 'pic-wide'
  Check ((State) -eq '宽图.png 2 / 5') "a click opens the picture in the window ($(State))"
  Check ($window.FindName('PictureLayer').IsVisible -and (Viewer).IsKeyboardFocusWithin) 'it covers the window and has the keyboard'
  Check ((Part 'picture').Source.PixelWidth -eq 2400) 'it is shown in full detail'
  Check ((Part 'picture').ActualWidth -le (Part 'stage').ActualWidth) 'it fits the window'
  Save-Shot 'wide'
  $stage = Part 'stage'; $middle = At $stage ($stage.ActualWidth / 2) ($stage.ActualHeight / 2)
  Mouse $middle 120; Mouse $middle 120; Check ([Math]::Abs((Viewer).Scale - 1.44) -lt .01) "the wheel enlarges it ($((Viewer).Scale))"
  Save-Shot 'zoomed'
  Mouse $middle 0; Check ($null -ne (Viewer)) 'a click on the picture keeps it open'
  Mouse $middle (-1200); Check ((Viewer).Scale -eq 1) 'the wheel takes it back to fitting'
  Key 'Right'; Check ((State) -eq '竖拍.jpg 3 / 5') "the right key shows the next picture, past the document ($(State))"
  Check ((Part 'picture').Source.Rotation -eq 'Rotate90') 'a photograph stands the way it was taken'
  Press 'next'; Check ((State) -eq '过期.png 4 / 5' -and (Part 'status').Text -eq '文件已过期' -and -not (Part 'picture').Source) "an expired picture says so ($(Part 'status' | ForEach-Object Text))"
  Check (-not (Part 'save').IsEnabled) 'and cannot be saved'
  Save-Shot 'expired'
  Press 'next'; Check ((State) -eq '最新.jpg 5 / 5' -and (Part 'picture').Source -and (Part 'save').IsEnabled) 'the next one is shown again'
  Check ((Part 'next').Visibility -eq 'Hidden') 'the last picture has no next one'
  Key 'Right'; Check ((State) -eq '最新.jpg 5 / 5') 'the right key stays at the last one'
  1..4 | ForEach-Object { Key 'Left' }; Check ((State) -eq '最早.jpg 1 / 5' -and (Part 'previous').Visibility -eq 'Hidden') "the left key goes back to the first one, which the chat had not loaded ($(State))"
  [string]$target = [IO.Path]::Combine($work, 'saved.png'); $viewer = Viewer
  $stored = $window.GetType().GetMethod('Store', $private).Invoke($window, [object[]]@([string]$target, [Func[Threading.Tasks.Task[byte[]]]] { $viewer.Content('pic-wide') })); Pump 1000
  Check ($stored.Result -and (Get-Item $target).Length -gt 10000) 'a picture can be saved'
  $server.StandardInput.WriteLine('picture'); Pump 6000
  Check ((State) -eq '最早.jpg 1 / 6') "a new picture joins while one is open ($(State))"
  Key 'Escape'; Check ($null -eq (Viewer) -and -not $window.FindName('PictureLayer').IsVisible) 'Escape closes it'
  Open 'pic-last'; Mouse (At (Part 'stage') 120 40) 0; Check ($null -eq (Viewer)) 'a click beside the picture closes it'
  Open 'pic-last'; $window.GetType().GetMethod('OpenAppSettings', $private).Invoke($window, @()); Pump 500
  Check ($null -eq (Viewer) -and $window.FindName('DialogLayer').IsVisible) 'a dialog takes its place'
  if ($script:failed) { throw "$script:failed checks failed" }
  Write-Output 'All checks passed.'
} finally {
  if (-not $server.HasExited) { $server.StandardInput.Close(); if (-not $server.WaitForExit(5000)) { $server.Kill() } }
}
[Environment]::Exit(0)
