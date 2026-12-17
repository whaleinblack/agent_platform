# Dictation from end to end with spoken sentences instead of a microphone: the offer to download, the words appearing while
# they are spoken, Chinese, English and Japanese, ending by key, by sending and by leaving the project. Needs
# dist\AgentDesk-Speech-1.zip (Package-Speech.ps1) and Windows' voices for the three languages. Runs the window in this process.
#   powershell -ExecutionPolicy Bypass -File desktop\tests\run.ps1 speech
param([string]$Configuration = 'Package')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech, PresentationFramework, PresentationCore, WindowsBase
$desktop = Split-Path $PSScriptRoot; $work = Join-Path $env:TEMP 'agentdesk-speech-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
[IO.File]::WriteAllText((Join-Path $work 'settings.json'), '{"localService":false,"autoUpdate":false}')
$start = New-Object Diagnostics.ProcessStartInfo 'node', "`"$(Join-Path (Split-Path $desktop) 'tests\chat-fixture.cjs')`""
$start.EnvironmentVariables['DOWNLOADS'] = '1'; $start.EnvironmentVariables['SPEECH'] = Join-Path $desktop 'dist\AgentDesk-Speech-1.zip'; $start.UseShellExecute = $false; $start.CreateNoWindow = $true; $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true; $start.StandardOutputEncoding = [Text.Encoding]::UTF8
$server = [Diagnostics.Process]::Start($start); $script:failed = 0
$private = [Reflection.BindingFlags]'Instance,NonPublic'
function Check([bool]$condition, [string]$name) { if ($condition) { Write-Output "ok   $name" } else { $script:failed++; Write-Output "FAIL $name" } }
function Pump([int]$milliseconds) {
  $frame = New-Object Windows.Threading.DispatcherFrame; $timer = New-Object Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds($milliseconds); $timer.Add_Tick({ $timer.Stop(); $frame.Continue = $false }.GetNewClosure()); $timer.Start()
  [Windows.Threading.Dispatcher]::PushFrame($frame)
  [Threading.SynchronizationContext]::SetSynchronizationContext((New-Object Windows.Threading.DispatcherSynchronizationContext))
}
function Wait-For([scriptblock]$ready, [int]$seconds) { for ($i = 0; $i -lt $seconds * 5 -and -not (& $ready); $i++) { Pump 200 }; [bool](& $ready) }
function Texts($node) { if ($node -is [Windows.Controls.TextBlock]) { $node.Text }; for ($i = 0; $i -lt [Windows.Media.VisualTreeHelper]::GetChildrenCount($node); $i++) { Texts ([Windows.Media.VisualTreeHelper]::GetChild($node, $i)) } }
function Field { $window.FindName('MessageText') }
function Said { $window.FindName('MessageFeedback').Text }
function Busy { $null -ne $window.GetType().GetField('dictation', $private).GetValue($window) }
function Click { $window.FindName('SpeechButton').RaiseEvent((New-Object Windows.RoutedEventArgs ([Windows.Controls.Primitives.ButtonBase]::ClickEvent))) }
function Key([string]$key) {
  $press = New-Object Windows.Input.KeyEventArgs ([Windows.Input.Keyboard]::PrimaryDevice), ([Windows.PresentationSource]::FromVisual($window)), 0, ([Windows.Input.Key]$key)
  $press.RoutedEvent = [Windows.Input.Keyboard]::PreviewKeyDownEvent; (Field).RaiseEvent($press)
}
function Speak([string]$name, [string]$voice, [string[]]$phrases) {
  $path = Join-Path $work "$name.wav"; $speaker = New-Object Speech.Synthesis.SpeechSynthesizer; $speaker.SelectVoice("Microsoft $voice Desktop")
  $speaker.SetOutputToWaveFile($path, (New-Object Speech.AudioFormat.SpeechAudioFormatInfo 16000, ([Speech.AudioFormat.AudioBitsPerSample]::Sixteen), ([Speech.AudioFormat.AudioChannel]::Mono)))
  foreach ($phrase in $phrases) { $prompt = New-Object Speech.Synthesis.PromptBuilder $speaker.Voice.Culture; $prompt.AppendText($phrase); $prompt.AppendBreak([TimeSpan]::FromSeconds(1.2)); $speaker.Speak($prompt) }
  $speaker.Dispose(); $env:AGENTDESK_SPEECH_WAV = $path
}
function Save-Shot([string]$name) {
  $root = $window.Content; $bitmap = New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$root.ActualWidth), ([int]$root.ActualHeight), 96, 96, ([Windows.Media.PixelFormats]::Pbgra32); $bitmap.Render($root)
  $encoder = New-Object Windows.Media.Imaging.PngBitmapEncoder; $encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bitmap)); $file = [IO.File]::Create((Join-Path $work "$name.png")); $encoder.Save($file); $file.Close()
}
try {
  $dev = $server.StandardOutput.ReadLine() | ConvertFrom-Json
  $env:AGENTDESK_DATA = $work; $env:AGENTDESK_UPDATE_SOURCE = "$($dev.origin)/agents/downloads/version.json"
  $assembly = [Reflection.Assembly]::LoadFrom((Join-Path $desktop "bin\$Configuration\AgentDesk.exe"))
  [Windows.Application]::ResourceAssembly = $assembly
  $type = $assembly.GetType('AgentDesk.App'); $options = $type.GetProperty('Options').GetValue($null)
  $options['base'] = "$($dev.origin)/agents"; $options['dev-cookie'] = $dev.cookie; $options['lang'] = 'zh'; $options['theme'] = 'dark'
  $app = [Activator]::CreateInstance($type); $app.InitializeComponent()
  for ($i = 0; $i -lt 50 -and -not ($app.MainWindow -and $app.MainWindow.IsLoaded); $i++) { Pump 200 }
  $window = $app.MainWindow; Pump 4000
  $window.SelectTab('messages'); Pump 2000
  Click; Pump 800; Check ($window.FindName('DialogLayer').IsVisible -and -not (Busy)) 'the first use offers the download and does not listen yet'; Save-Shot 'offer'
  $button = $null; $open = New-Object Collections.Stack; $open.Push($window.FindName('DialogHost'))
  while ($open.Count) { $node = $open.Pop(); if ($node -is [Windows.Controls.Button] -and [Windows.Automation.AutomationProperties]::GetAutomationId($node) -eq 'SpeechDownload') { $button = $node }; for ($i = 0; $i -lt [Windows.Media.VisualTreeHelper]::GetChildrenCount($node); $i++) { $open.Push([Windows.Media.VisualTreeHelper]::GetChild($node, $i)) } }
  $button.RaiseEvent((New-Object Windows.RoutedEventArgs ([Windows.Controls.Primitives.ButtonBase]::ClickEvent)))
  Check (Wait-For { -not $window.FindName('DialogLayer').IsVisible } 90) 'it is downloaded, checked and unpacked'
  Check ((Test-Path (Join-Path $work 'Speech\1\ready.txt')) -and -not (Test-Path (Join-Path $work 'Speech\1\download.part')) -and -not (Busy)) "and waits for the next click ($(Said))"

  Speak 'zh' 'Huihui' '帮我检查一下为什么客户端会特别卡。', '修好以后先不要发布零点六点五。'
  (Field).Text = '你好，'; (Field).CaretIndex = 3; Click; Pump 300; Check ((Busy) -and (Field).IsReadOnly) "a click starts listening ($(Said))"
  Check (Wait-For { (Field).Text.Length -gt 6 } 8) "words appear while they are spoken ($((Field).Text))"; Save-Shot 'listening'
  [void](Wait-For { (Field).Text -match '0\.6\.5' } 12); Key 'Return'; Check (Wait-For { -not (Busy) } 8) 'Enter ends it'
  Check (((Field).Text -replace '，', '') -eq '你好帮我检查一下为什么客户端会特别卡。修好以后先不要发布0.6.5。') "Chinese: $((Field).Text)"
  Check (-not (Field).IsReadOnly -and (Field).CaretIndex -eq (Field).Text.Length) 'the text can be edited and nothing was sent'

  Speak 'ja' 'Haruka' 'クライアントの設定画面に、音声入力のボタンを追加してください。'
  (Field).Text = ''; Click; [void](Wait-For { (Field).Text -match 'ください' } 12); Click; [void](Wait-For { -not (Busy) } 8)
  Check ((Field).Text -match '^クライアントの設定画面に、?音声入力のボタンを追加してください。$') "Japanese: $((Field).Text)"
  Speak 'en' 'Zira' 'Please check why the build failed.', 'Then push the branch.'
  (Field).Text = ''; Click; [void](Wait-For { (Field).Text -match 'branch' } 14); Click; [void](Wait-For { -not (Busy) } 8)
  Check (((Field).Text -replace ',', '') -eq 'Please check why the build failed. Then push the branch.') "English: $((Field).Text)"

  Speak 'names' 'Huihui' '让 Codex 看一下 GitHub 上的提交。'
  (Field).Text = ''; Click; Pump 5500; $window.FindName('SendButton').RaiseEvent((New-Object Windows.RoutedEventArgs ([Windows.Controls.Primitives.ButtonBase]::ClickEvent)))
  Check (Wait-For { (Said) -match '已提交' } 10) 'sending waits for the last words'
  $server.StandardInput.WriteLine('messages'); $sent = ($server.StandardOutput.ReadLine() | ConvertFrom-Json)[0].text; Check ($sent -match '^让Codex' -and $sent -match 'GitHub' -and $sent -match '提交') "names are spelled right: $sent"

  [IO.File]::WriteAllBytes((Join-Path $work 'quiet.wav'), ([byte[]](,0 * 44) + [byte[]](,0 * 64000))); $bytes = [IO.File]::ReadAllBytes((Join-Path $work 'zh.wav')); $quiet = New-Object byte[] 64044; [Array]::Copy($bytes, $quiet, 44); [IO.File]::WriteAllBytes((Join-Path $work 'quiet.wav'), $quiet); $env:AGENTDESK_SPEECH_WAV = Join-Path $work 'quiet.wav'
  (Field).Text = ''; Click; Pump 5000; Click; [void](Wait-For { -not (Busy) } 8); Check ((Field).Text -eq '') 'silence gives no words'
  $env:AGENTDESK_SPEECH_WAV = Join-Path $work 'zh.wav'
  Click; Pump 2500; $window.Hide(); Pump 300; Check (-not (Busy) -and -not (Field).IsReadOnly) 'hiding the window closes the microphone'; $window.Show(); Pump 500
  (Field).Text = ''; Click; Pump 1500; Check (Busy) 'it starts again'; Key 'Escape'; [void](Wait-For { -not (Busy) } 8); (Field).Text = ''
  $window.GetType().GetMethod('OpenAppSettings', $private).Invoke($window, @()); Pump 600; Save-Shot 'settings'; [void]$window.CloseDialog($true)
  if ($script:failed) { throw "$script:failed checks failed" }
  Write-Output 'All checks passed.'
} finally {
  if (-not $server.HasExited) { $server.StandardInput.Close(); if (-not $server.WaitForExit(5000)) { $server.Kill() } }
}
[Environment]::Exit(0)
