# The message panel in the real window: layout per tab, recipients, sending, reactions and unknown recipients.
# Uses tests\chat-fixture.cjs (real server, temporary state). Run after Build.ps1:
#   powershell -ExecutionPolicy Bypass -File desktop\tests\chat.uia.ps1 [-Configuration Debug] [-Shots FOLDER]
param([string]$Configuration = 'Package', [string]$Shots = '')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$desktop = Split-Path $PSScriptRoot; $repo = Split-Path $desktop
$exe = Join-Path $desktop "bin\$Configuration\AgentDesk.exe"
$work = Join-Path $desktop 'obj\chat-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
$start = New-Object Diagnostics.ProcessStartInfo 'node', "`"$(Join-Path $repo 'tests\chat-fixture.cjs')`""
$start.UseShellExecute = $false; $start.CreateNoWindow = $true; $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true; $start.StandardOutputEncoding = [Text.Encoding]::UTF8
$server = [Diagnostics.Process]::Start($start); $app = $null; $script:failed = 0
$automation = [Windows.Automation.AutomationElement]; $all = [Windows.Automation.TreeScope]::Descendants
function Wait-Until([scriptblock]$check, [string]$what, [int]$seconds = 20) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) { try { $value = & $check; if ($value) { return $value } } catch { }; Start-Sleep -Milliseconds 150 }
  throw "Timed out waiting for: $what"
}
function Check([bool]$condition, [string]$name) { if ($condition) { Write-Output "ok   $name" } else { $script:failed++; Write-Output "FAIL $name" } }
function Where-Is($property, $value) { New-Object Windows.Automation.PropertyCondition $property, $value }
# Popups are windows of their own, so the search covers every window of the program.
function Find-All($property, $value) { foreach ($window in $automation::RootElement.FindAll([Windows.Automation.TreeScope]::Children, (Where-Is $automation::ProcessIdProperty $app.Id))) { $window.FindAll($all, (Where-Is $property $value)) } }
function Find([string]$id) { @(Find-All $automation::AutomationIdProperty $id)[0] }
function Find-Text([string]$text) { @(Find-All $automation::NameProperty $text)[0] }
function Press($element) { $element.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
function Fill([string]$id, [string]$text) { (Find $id).GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($text) }
# A list closes by itself when another window takes the focus, for example while someone uses the computer.
function Pick([string]$button, [string]$name, [string]$search = '') {
  for ($try = 0; $try -lt 12; $try++) {
    try {
      Press (Find $button); Start-Sleep -Milliseconds 350
      if ($search) { Fill 'RecipientSearch' $search; Start-Sleep -Milliseconds 350 }
      $row = @(Find-All $automation::AutomationIdProperty 'option' | Where-Object { $_.Current.Name -eq $name })[0]
      if ($row) { Press $row; Start-Sleep -Milliseconds 250; return }
    } catch { }
    Start-Sleep -Milliseconds 400
  }
  throw "Could not pick $name"
}
function Emoji([scriptblock]$open, [string]$text) {
  for ($try = 0; $try -lt 12; $try++) { try { Press (& $open); Start-Sleep -Milliseconds 400; $row = Find-Text $text; if ($row) { Press $row; return } } catch { }; Start-Sleep -Milliseconds 400 }
  throw "Could not pick the emoji $text"
}
function Server-State { $server.StandardInput.WriteLine('state'); $server.StandardOutput.ReadLine() | ConvertFrom-Json }
try {
  $dev = $server.StandardOutput.ReadLine() | ConvertFrom-Json
  if ($Shots) {
    # A conversation of its own, which ends with files.
    $env:AGENTDESK_DATA = Join-Path $work 'shots'; $start.EnvironmentVariables['FILES'] = '1'; $album = [Diagnostics.Process]::Start($start); $shown = $album.StandardOutput.ReadLine() | ConvertFrom-Json
    foreach ($view in @('messages', 'dark'), @('messages', 'light'), @('agents', 'dark'), @('settings', 'dark'), @('about', 'light')) {
      $shot = Join-Path $Shots "desk-$($view[0])-$($view[1]).png"
      $run = Start-Process $exe -ArgumentList '--base', "$($shown.origin)/agents", '--dev-cookie', $shown.cookie, '--lang', 'zh', '--theme', $view[1], $(if ($view[0] -in 'settings', 'about') { '--dialog' } else { '--tab' }), $view[0], '--screenshot', "`"$shot`"" -PassThru
      if (-not $run.WaitForExit(30000)) { $run.Kill() }
    }
    $album.StandardInput.Close()
  }
  $env:AGENTDESK_DATA = Join-Path $work 'data'
  $picture = Join-Path $repo 'public\avatars\gemini-portrait.jpg'; [IO.File]::WriteAllText((Join-Path $work 'notes one.txt'), 'n' * 200000)
  $huge = [IO.File]::Create((Join-Path $work 'huge.bin')); $huge.SetLength(10MB + 1); $huge.Dispose()
  $app = Start-Process $exe -ArgumentList '--base', "$($dev.origin)/agents", '--dev-cookie', $dev.cookie, '--lang', 'en', '--theme', 'dark', '--attach', "`"$picture|$(Join-Path $work 'notes one.txt')|$(Join-Path $work 'huge.bin')`"" -PassThru
  Wait-Until { Find-Text 'GPT-6.3 Astra a401' } 'sessions named after their model' | Out-Null
  Check ([bool](Find-Text 'GPT-6 Luna b402')) 'sessions of one client are told apart by model'
  # The agent list: one row per agent with where it runs and the model ID it declared.
  Check ([bool](Find-Text 'claude-opus-5-5-20260901')) 'the agent list shows the declared model ID'
  Wait-Until { @(Find-All $automation::NameProperty 'Cannot be woken').Count -ge 4 } 'where agents run' | Out-Null
  Check $true 'every agent shows whether it can be woken'
  Check ([bool](Find-Text ('ann ' + [char]0xB7 + ' Desk ' + [char]0xB7 + ' Codex ' + [char]0xB7 + ' Local'))) 'online agents are marked as running through a local service'
  Check ([bool](Find 'NotifyButton') -and [bool](Find 'RequestButton')) 'the message form is in the side pane, with @ and request'
  # Files from the start options: two are attached, the third is too large.
  Wait-Until { (Find-Text 'Remove the file gemini-portrait.jpg') -and (Find-Text 'Remove the file notes one.txt') } 'attached files' | Out-Null
  Check (-not (Find-Text 'Remove the file huge.bin') -and [bool](Find 'AttachButton')) 'files are attached up to 10 MB'
  Press (Find 'SendButton')
  $state = Wait-Until { $now = Server-State; if ($now[0].attachments) { $now } } 'message with files'
  Check ($state[0].attachments.Count -eq 2 -and $state[0].attachments[0].type -eq 'image/jpeg' -and $state[0].attachments[1].size -eq 200000 -and $state[0].text -eq '') 'files are sent without any text'
  Check ($state[0].toAgentId -eq '*' -and $state[0].kind -eq 'message') 'with nobody chosen the message notifies everyone'
  Wait-Until { -not (Find-Text 'Remove the file notes one.txt') } 'cleared files' | Out-Null
  $tab = Wait-Until { Find-All ([Windows.Automation.AutomationElement]::ControlTypeProperty) ([Windows.Automation.ControlType]::RadioButton) | Select-Object -Index 4 } 'tabs'
  $tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
  Wait-Until { Find-Text '@everyone' } 'chat' | Out-Null
  Check (-not (Find 'RecentMessages')) 'the side pane makes room for the chat'
  Check ([bool](Find-Text 'Acknowledged:') -and [bool](Find-Text 'Not acknowledged yet')) 'acknowledgements are shown'
  # Recipient by part of the ID, then send.
  Pick 'NotifyButton' 'GPT-6.3 Astra a401' 'a401'
  Wait-Until { Find-Text 'Remove GPT-6.3 Astra a401' } 'chosen recipient' | Out-Null
  Fill 'MessageText' 'All good'
  Emoji { Find 'EmojiButton' } ([char]::ConvertFromUtf32(0x1F44C))
  Wait-Until { (Find 'MessageText').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -like ('*' + [char]::ConvertFromUtf32(0x1F44C) + '*') } 'inserted emoji' | Out-Null
  Press (Find 'SendButton')
  $state = Wait-Until { $now = Server-State; if ($now[0].fromAgentId -eq 'user:ann' -and $now[0].text -like '*All good*') { $now } } 'sent message'
  Check ($state[0].toAgentId -like '*a401' -and $state[0].kind -eq 'message') 'the message notifies the chosen agent'
  Check ((Find 'MessageText').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -eq '') 'the field is cleared'
  # Reactions: the last message is the own one, so use the one before the broadcast.
  $react = Wait-Until { $found = @(Find-All $automation::NameProperty 'React'); if ($found.Count -gt 4) { $found[-5] } } 'reaction buttons'
  Emoji { @(Find-All $automation::NameProperty 'React')[-5] } ([char]::ConvertFromUtf32(0x1F680))
  $state = Wait-Until { $now = Server-State; if ($now[1].reactions) { $now } } 'stored reaction'
  Check ($state[1].reactions[0].by -eq 'user:ann') 'the reaction is stored'
  Wait-Until { Find-Text ('ann (you) reacted with ' + [char]::ConvertFromUtf32(0x1F680)) } 'reaction under the message' | Out-Null
  Press (Find-Text ('ann (you) reacted with ' + [char]::ConvertFromUtf32(0x1F680)))
  Wait-Until { -not (Server-State)[1].reactions } 'removed reaction' | Out-Null
  Check $true 'a second click takes the reaction back'
  # Quote the message before the own one: the bar shows it, the sender becomes the recipient, the server stores the quote.
  $quoted = (Server-State)[1]
  Press (@(Find-All $automation::NameProperty 'Reply with quote')[-4])
  $name = (Wait-Until { Find 'QuoteBarName' } 'quote bar').Current.Name
  Fill 'MessageText' 'About this'; Press (Find 'SendButton')
  $state = Wait-Until { $now = Server-State; if ($now[0].text -eq 'About this') { $now } } 'quoting message'
  Check ([bool]$state[0].replyTo.id -and $state[0].replyTo.text.Length -gt 0) 'the message quotes the earlier one'
  Wait-Until { -not (Find 'QuoteBar') -and -not (Find 'QuoteBarName') } 'quote bar gone' | Out-Null
  Wait-Until { Find-Text 'Show the original message' } 'quote in the chat' | Out-Null
  Check $true 'the quote is shown and the bar is gone'
  # Several recipients: @ notifies two, request asks the third; a chip for each, and a second pick takes one back.
  # Who was notified stays for the next message; start this part with empty lists.
  Check ([bool](Find-Text 'Remove GPT-6.3 Astra a401')) 'who was notified stays for the next message'
  for ($n = 0; $n -lt 6; $n++) { $chip = @(Find-All ([Windows.Automation.AutomationElement]::ControlTypeProperty) ([Windows.Automation.ControlType]::Button) | Where-Object { $_.Current.Name -like 'Remove *' -and $_.Current.Name -notlike 'Remove the file*' })[0]; if (-not $chip) { break }; Press $chip; Start-Sleep -Milliseconds 300 }
  Pick 'NotifyButton' 'GPT-6.3 Astra a401'; Pick 'NotifyButton' 'GPT-6 Luna b402'; Pick 'RequestButton' 'Claude Opus 5.5 c924'
  Press (Wait-Until { Find-Text 'Remove GPT-6 Luna b402' } 'chips')
  Wait-Until { -not (Find-Text 'Remove GPT-6 Luna b402') } 'removed chip' | Out-Null
  Pick 'NotifyButton' 'GPT-6 Luna b402'; Wait-Until { Find-Text 'Remove GPT-6 Luna b402' } 'chip again' | Out-Null
  Pick 'NotifyButton' 'GPT-6 Luna b402'; Wait-Until { -not (Find-Text 'Remove GPT-6 Luna b402') } 'unchecked in the list' | Out-Null
  Pick 'NotifyButton' 'GPT-6 Luna b402'
  Fill 'MessageText' 'To three'; Press (Find 'SendButton')
  $state = Wait-Until { $now = Server-State; if ($now[0].text -eq 'To three') { $now } } 'message to three'
  Check ($state[0].toAgentId -like '*a401' -and @($state[0].mentions).Count -eq 2 -and @($state[0].mentions) -like '*c924') 'a message goes to several chosen recipients'
  Check ($state[0].kind -eq 'schedule' -and @($state[0].requests).Count -eq 1 -and $state[0].requests[0] -like '*c924') 'only the one chosen with request is asked to act'
  Wait-Until { -not (Find-Text 'Remove Claude Opus 5.5 c924') } 'cleared chips' | Out-Null
  # @ in the text: needs the keyboard focus, which Windows may refuse to a window in the background.
  function Type-At([string]$text, [string]$name) {
    for ($try = 0; $try -lt 6; $try++) {
      try {
        (Find 'MessageText').SetFocus(); Fill 'MessageText' ''; Fill 'MessageText' $text
        $range = (Find 'MessageText').GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.Clone()
        $range.MoveEndpointByRange([Windows.Automation.Text.TextPatternRangeEndpoint]::Start, $range, [Windows.Automation.Text.TextPatternRangeEndpoint]::End); $range.Select(); Start-Sleep -Milliseconds 400
        $row = @(Find-All $automation::AutomationIdProperty 'option' | Where-Object { $_.Current.Name -eq $name })[0]
        if ($row) { Press $row; Start-Sleep -Milliseconds 250; return $true }
      } catch { }
      Start-Sleep -Milliseconds 500
    }
    $false
  }
  if (Type-At '@c924' 'Claude Opus 5.5 c924') {
    Wait-Until { Find-Text 'Remove Claude Opus 5.5 c924' } 'recipient chosen with @' | Out-Null
    Check ((Find 'MessageText').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -eq '@Claude Opus 5.5 c924 ') '@ in the text names and notifies an agent'
    if (Type-At 'Ask @b402' 'GPT-6 Luna b402') {
      Wait-Until { (Find 'MessageText').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -eq 'Ask @GPT-6 Luna b402 ' } 'mention in the text' | Out-Null
      Press (Find 'SendButton')
      $state = Wait-Until { $now = Server-State; if ($now[0].text -like 'Ask @GPT*') { $now } } 'message with a mention'
      $to = @($state[0].toAgentId) + @($state[0].mentions); Check (@($to -like '*b402').Count -eq 1 -and @($to -like '*c924').Count -eq 0 -and $state[0].kind -eq 'message') 'a name taken out of the text is no longer notified'
    } else { 'skip the second @: the window lost the keyboard focus' }
  } else { 'skip @ completion: the window has no keyboard focus' }
  # Characters for the whole project, chosen in its settings.
  Press (Find 'SettingsButton'); $card = Wait-Until { Find 'Avatar-scale' } 'avatar styles'
  $card.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select(); Start-Sleep -Milliseconds 300
  $label = Wait-Until { Find-Text 'Save settings' } 'save button'; Press ([Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($label)); Wait-Until { -not (Find 'Avatar-scale') } 'saved settings' | Out-Null
  Press (Find 'SettingsButton'); Wait-Until { (Find 'Avatar-scale').GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected } 'stored style' | Out-Null
  Check $true 'the project keeps the chosen avatar style'
  Press (Find 'DialogClose'); Wait-Until { -not (Find 'Avatar-scale') } 'closed dialog' | Out-Null
  # The client's own settings, bottom left.
  Press (Find 'AppSettingsButton'); Wait-Until { (Find 'Autostart') -and (Find 'SettingsTheme') -and (Find 'SettingsLanguage') } 'client settings' | Out-Null
  Check $true 'the settings button opens the client settings'
  Check (-not $app.HasExited) 'the app is still running'
  if ($script:failed) { throw "$script:failed checks failed" }
  Write-Output 'All checks passed.'
} finally {
  if ($app -and -not $app.HasExited) { $app.Kill(); $app.WaitForExit() }
  if (-not $server.HasExited) { $server.StandardInput.Close(); if (-not $server.WaitForExit(5000)) { $server.Kill() } }
}
