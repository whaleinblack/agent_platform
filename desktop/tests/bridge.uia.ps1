# End-to-end check of the local service: the real window pairs a computer, an MCP client joins through stdio, Git state
# reaches the platform, and the service recovers from a crash. Uses the local dev server and temporary data only.
# Run after Build.ps1:  powershell -ExecutionPolicy Bypass -File desktop\tests\bridge.uia.ps1
param([string]$Configuration = 'Package')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$desktop = Split-Path $PSScriptRoot
$repo = Split-Path $desktop
$exe = Join-Path $desktop "bin\$Configuration\AgentDesk.exe"
$work = Join-Path $desktop 'obj\bridge-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
$port = 48795; $bridgePort = 48796
$server = Start-Process node -ArgumentList "`"$(Join-Path $repo 'scripts\desktop-dev-server.mjs')`"", '--port', $port -RedirectStandardOutput (Join-Path $work 'server.out') -RedirectStandardError (Join-Path $work 'server.err') -PassThru -WindowStyle Hidden
$app = $null; $client = $null; $script:failed = 0

function Wait-Until([scriptblock]$check, [string]$what, [int]$seconds = 25) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) { try { $value = & $check; if ($value) { return $value } } catch { }; Start-Sleep -Milliseconds 200 }
  throw "Timed out waiting for: $what"
}
function Check([bool]$condition, [string]$name) { if ($condition) { Write-Output "ok   $name" } else { $script:failed++; Write-Output "FAIL $name" } }
function Find([string]$id) { $script:root.FindFirst([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::AutomationIdProperty), $id)) }
function Find-Text([string]$text) { $script:root.FindFirst([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty), $text)) }
function Invoke-Control([string]$id) { (Find $id).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
$data = Join-Path $work 'data'
function Service-Status {
  $config = Get-Content (Join-Path $data 'bridge\bridge.json') -Raw | ConvertFrom-Json
  Invoke-RestMethod "http://127.0.0.1:$bridgePort/status" -Headers @{ Authorization = 'Bearer ' + $config.token } -TimeoutSec 3
}
function As-User([string]$route, [string]$method = 'GET', $body) {
  # Windows PowerShell ignores a Cookie header, so the cookie goes through a web session.
  $web = New-Object Microsoft.PowerShell.Commands.WebRequestSession
  $web.Cookies.Add((New-Object Net.Cookie 'chufa_session', $dev.cookie, '/', '127.0.0.1'))
  $headers = @{ Origin = $dev.base -replace '/agents$', '' }
  $headers.Authorization = 'Bearer ' + (Invoke-RestMethod "$($dev.base)/api/auth/session" -WebSession $web).token
  $more = if ($body) { @{ ContentType = 'application/json'; Body = ($body | ConvertTo-Json -Depth 6) } } else { @{} }
  Invoke-RestMethod "$($dev.base)$route" -Method $method -Headers $headers -WebSession $web @more
}
$script:rpc = 0
function Call-Tool([string]$name, $arguments) {
  $script:rpc++
  $client.StandardInput.WriteLine((@{ jsonrpc = '2.0'; id = $script:rpc; method = 'tools/call'; params = @{ name = $name; arguments = $arguments } } | ConvertTo-Json -Depth 8 -Compress))
  $reply = $client.StandardOutput.ReadLine() | ConvertFrom-Json
  if ($reply.error) { throw $reply.error.message }
  if ($reply.result.isError) { throw $reply.result.content[0].text }
  $reply.result.content[0].text | ConvertFrom-Json
}

try {
  $dev = (Wait-Until { $text = Get-Content (Join-Path $work 'server.out') -TotalCount 1 -ErrorAction SilentlyContinue; if ($text -like '{*') { $text } } 'dev server' 40) | ConvertFrom-Json
  $env:AGENTDESK_DATA = $data
  New-Item -ItemType Directory -Force (Join-Path $data 'home\.codex') | Out-Null
  [IO.File]::WriteAllText((Join-Path $data 'home\.codex\config.toml'), "model = `"keep`"`n")
  $app = Start-Process $exe -ArgumentList '--base', $dev.base, '--dev-cookie', $dev.cookie, '--lang', 'en', '--theme', 'dark', '--bridge-port', $bridgePort -PassThru
  $script:root = Wait-Until { [Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Children, (New-Object Windows.Automation.AndCondition (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ProcessIdProperty), $app.Id), (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ClassNameProperty), 'Window'))) } 'main window'

  Wait-Until { (Find 'BridgeText').Current.Name -eq 'This computer is not paired' } 'unpaired state' | Out-Null
  Check $true 'the app starts the service and reports that this computer is not paired'
  $info = New-Object Diagnostics.ProcessStartInfo 'node', "`"$(Join-Path $repo 'mcp.mjs')`" stdio"
  $info.UseShellExecute = $false; $info.CreateNoWindow = $true; $info.RedirectStandardInput = $true; $info.RedirectStandardOutput = $true; $info.StandardOutputEncoding = [Text.Encoding]::UTF8
  $info.EnvironmentVariables['AGENT_BRIDGE_DATA'] = Join-Path $data 'bridge'; $info.EnvironmentVariables['AGENT_BRIDGE_BASE'] = $dev.base
  $client = [Diagnostics.Process]::Start($info)
  $asked = Call-Tool 'sign_in' @{ agent_id = 'uia-agent'; authorization = 'Yes, sign in for me' }
  Wait-Until { Find 'PairAllow' } 'agent sign-in dialog' | Out-Null
  Check ([bool](Find-Text 'Yes, sign in for me')) 'the app shows which words the agent quoted'
  Invoke-Control 'PairRefuse'
  Wait-Until { -not (Find 'PairAllow') } 'dialog closed' | Out-Null
  Check ((Call-Tool 'sign_in' @{ agent_id = 'uia-agent'; authorization = 'Yes, sign in for me' }).state -eq 'refused') 'a refusal reaches the agent'
  $asked = Call-Tool 'sign_in' @{ agent_id = 'uia-agent-2'; authorization = 'Yes, go ahead' }
  Wait-Until { Find 'PairAllow' } 'second sign-in dialog' | Out-Null
  Invoke-Control 'PairAllow'
  Check ((Call-Tool 'sign_in' @{ agent_id = 'uia-agent-2'; authorization = 'Yes, go ahead' }).signed_in) 'the user allows it once and the agent is signed in'
  $client.StandardInput.Close(); [void]$client.WaitForExit(10000)
  Wait-Until { (Find 'BridgeText').Current.Name -like 'Local service connected*' } 'connection' | Out-Null
  Invoke-Control 'BridgeButton'
  Wait-Until { (Find 'BridgeText').Current.Name -like 'Local service connected*' } 'paired connection' | Out-Null
  Check $true 'the paired service connects'
  $settings = Join-Path $data 'settings.json'
  Check (-not (Test-Path $settings) -or -not (Select-String -Path $settings -Pattern 'device_' -Quiet)) 'the device credential is not in the app settings'

  $device = (As-User '/api/devices').devices | Where-Object name -eq $env:COMPUTERNAME | Sort-Object createdAt | Select-Object -Last 1
  $project = (As-User '/api/projects').projects | Where-Object { $_.repositories.Count -gt 0 } | Select-Object -First 1
  As-User "/api/projects/$($project.id)/local-directories" 'PATCH' @{ deviceId = $device.id; baseRevision = $project.settingsRevision; entries = @(@{ id = 'this-repo'; path = $repo }) } | Out-Null
  Wait-Until { (As-User "/api/projects/$($project.id)").workspaces.Count -eq 1 } 'workspace report' 60 | Out-Null
  $workspace = (As-User "/api/projects/$($project.id)").workspaces[0]
  Check ($workspace.head -eq (git -C $repo rev-parse HEAD) -and $workspace.online) 'the bound repository reaches the platform with its real commit'

  $info = New-Object Diagnostics.ProcessStartInfo 'node', "`"$(Join-Path $repo 'mcp.mjs')`" stdio"
  $info.UseShellExecute = $false; $info.CreateNoWindow = $true; $info.RedirectStandardInput = $true; $info.RedirectStandardOutput = $true; $info.StandardOutputEncoding = [Text.Encoding]::UTF8
  $info.EnvironmentVariables['AGENT_BRIDGE_DATA'] = Join-Path $data 'bridge'
  $info.EnvironmentVariables['AGENT_BRIDGE_BASE'] = $dev.base
  $client = [Diagnostics.Process]::Start($info)
  $joined = Call-Tool 'register' @{ project = $project.id; agent_id = 'uia-agent'; model = 'Test Model 1'; task = 'UI check'; files = @('evidence/**'); runtime = 'claude' }
  Check ($joined.status -eq 'working') 'an MCP client registers through stdio'
  Wait-Until { Find-Text ('Test Model 1 ' + $joined.session.Substring($joined.session.Length - 4)) } 'agent in dialog' | Out-Null
  Check $true 'the app lists the connected agent by its client name'
  Wait-Until { (Find-Text ('in ' + $project.name)) -or (Find-Text ([string][char]0x5728 + ' ' + $project.name)) } 'project beside the agent' | Out-Null
  Check $true 'the project an agent works in stands beside its name'
  # A Codex agent of this computer: the Codex row names the project it works in. Here the Codex row exists in every test environment.
  $codexAgent = Call-Tool 'register' @{ project = $project.id; agent_id = 'uia-codex'; model = 'Test Model 2'; task = 'Row check'; files = @(); runtime = 'codex' }
  $names = { @($script:root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)) | ForEach-Object { $_.Current.Name } }
  Wait-Until { @(& $names | Where-Object { $_ -like ('*Working in ' + $project.name + '*') -or $_ -like ('*' + (-join ([char[]](0x6B63,0x5728,0x5DE5,0x4F5C,0xFF1A))) + $project.name + '*') }).Count -gt 0 } 'project in the client row' | Out-Null
  Check $true 'the client row says where its agents work'
  Call-Tool 'finish' @{ session = $codexAgent.session; reason = 'completed'; summary = 'Row check done.' } | Out-Null
  Check ([bool](Find 'ReportTarget') -and -not (Service-Status).reports) 'problem reports are off until an agent is chosen'
  # Messages to everyone: on for the computer, and the bell turns them off for one agent.
  Check ((Service-Status).wakeAll -eq $true -and (Find 'WakeAll').GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -eq 'On') 'messages to everyone wake by default'
  Invoke-Control 'Quiet-uia-agent'
  Wait-Until { @((Service-Status).quietAgents) -contains 'uia-agent' } 'quiet agent' | Out-Null
  Wait-Until { (Find 'Quiet-uia-agent').Current.Name -like '@everyone does not*' -or (Find 'Quiet-uia-agent').Current.Name -like '*不唤起它*' } 'struck-out bell' | Out-Null
  Invoke-Control 'Quiet-uia-agent'
  Wait-Until { @((Service-Status).quietAgents) -notcontains 'uia-agent' } 'agent no longer quiet' | Out-Null
  Check $true 'the bell turns messages to everyone off and on for one agent'
  # A project can be freed from the daily wake limits, and put back.
  $freeId = 'Free-' + $project.id
  $toggle = [Windows.Automation.TogglePattern]::Pattern
  Wait-Until { Find $freeId } 'switch for the project' | Out-Null
  Check ((Find $freeId).GetCurrentPattern($toggle).Current.ToggleState -eq 'Off' -and (Service-Status).wakeLimits.agent -eq 40 -and (Service-Status).wakeLimits.computer -eq 150) 'projects keep the daily wake limits by default'
  (Find $freeId).GetCurrentPattern($toggle).Toggle()
  Wait-Until { @((Service-Status).freeProjects) -contains $project.id } 'project without wake limits' | Out-Null
  Start-Sleep -Seconds 3
  Check ((Find $freeId).GetCurrentPattern($toggle).Current.ToggleState -eq 'On') 'the switch stays on after the page refreshes'
  (Find $freeId).GetCurrentPattern($toggle).Toggle()
  Wait-Until { @((Service-Status).freeProjects) -notcontains $project.id } 'limits back' | Out-Null
  Check $true 'a project can be freed from the daily wake limits and put back'

  Invoke-Control 'Connect-codex'
  Wait-Until { -not (Find 'Connect-codex') } 'codex connected' | Out-Null
  $toml = Get-Content (Join-Path $data 'home\.codex\config.toml') -Raw
  Check ($toml -like 'model = "keep"*' -and $toml -match '\[mcp_servers\.agent-platform\]') 'one click connects Codex and keeps its other settings'

  # The user's clipboard text is put back afterwards, also when the check fails.
  $saved = Get-Clipboard -Raw
  try {
    Invoke-Control 'CopyMcp'
    Wait-Until { Find-Text 'Copied.' } 'copy confirmation' | Out-Null
    Check ((Get-Clipboard -Raw) -match 'mcpServers') 'copying the MCP settings succeeds without a false clipboard error'
  }
  finally { if ($saved) { Set-Clipboard -Value $saved } }

  # The local-service dialog is open, so the request waits until it is closed.
  $asked = Call-Tool 'create_project' @{ agent_id = 'uia-agent'; authorization = 'Create a project for me' }
  Check ($asked.question.id -eq 'name') 'the agent is told to ask for the project name first'
  $answers = @{ agent_id = 'uia-agent'; authorization = 'Create a project for me'; name = 'UIA project'; repository = 'none' }
  Check ((Call-Tool 'create_project' $answers).state -eq 'pending') 'complete answers wait for the user'
  [void](Add-Type -AssemblyName System.Windows.Forms)
  $close = $script:root.FindAll([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::AutomationIdProperty), 'DialogClose'))
  foreach ($button in $close) { $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
  Wait-Until { Find 'RequestApprove' } 'project request dialog' | Out-Null
  Check (-not ((As-User '/api/projects').projects | Where-Object name -eq 'UIA project')) 'nothing is created before the answer'
  Invoke-Control 'RequestApprove'
  Check ((Call-Tool 'create_project' $answers).state -eq 'created') 'the user confirms and the project is created'

  # The control panel opens from the account picture at the top left: account, this computer's usage switch (off until
  # the user turns it on), its agent clients and the paired computers.
  Invoke-Control 'ControlPanelButton'
  Wait-Until { Find 'PanelAccountName' } 'control panel' | Out-Null
  Check ([bool](Find 'PanelAccountName').Current.Name) 'the control panel shows the account'
  $quotaSwitch = Wait-Until { Find 'QuotaEnabled' } 'usage switch'
  Check ($quotaSwitch.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -eq 'Off') 'usage monitoring is off until the user turns it on'
  Check (-not (Service-Status).quota.enabled) 'the service reads no usage by default'
  Wait-Until { Find-Text 'Manage connections and waking' } 'agent clients' | Out-Null
  Check $true 'the agent clients of this computer are listed with a way to manage them'
  Check ([bool](Find 'PanelSignOut')) 'the control panel offers sign-out'
  foreach ($button in $script:root.FindAll([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::AutomationIdProperty), 'DialogClose'))) { $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }

  # A service that is silent for a few seconds (a busy computer) keeps running; only a longer silence replaces it.
  Add-Type -Namespace Native -Name Pause -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr process); [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr process);'
  $paused = Get-Process -Id (Service-Status).pid
  [void][Native.Pause]::NtSuspendProcess($paused.Handle)
  try { Start-Sleep -Seconds 9 } finally { [void][Native.Pause]::NtResumeProcess($paused.Handle) }
  Start-Sleep -Seconds 4
  Check ((Service-Status).pid -eq $paused.Id) 'a service that does not answer for a few seconds is not replaced'
  [void][Native.Pause]::NtSuspendProcess($paused.Handle)
  $after = Wait-Until { try { $status = Service-Status; if ($status.pid -ne $paused.Id) { $status } } catch { } } 'replacement of a silent service' 60
  Check (-not (Get-Process -Id $paused.Id -ErrorAction SilentlyContinue)) 'a service that stays silent is replaced'
  Wait-Until { (Service-Status).connection.state -eq 'online' } 'service online again' 40 | Out-Null
  $before = (Service-Status).pid
  Stop-Process -Id $before -Force
  $after = Wait-Until { $status = Service-Status; if ($status.pid -ne $before -and $status.connection.state -eq 'online') { $status } } 'service restart' 40
  Check ($after.agents[0].agentId -eq 'uia-agent' -and $after.agents[0].status -eq 'working') 'a crashed service restarts and resumes the session with its claims'
  try { Call-Tool 'update' @{ session = $joined.session; progress = 'After restart' } | Out-Null } catch { Start-Sleep 1 }
  $again = Call-Tool 'update' @{ session = $joined.session; progress = 'After restart' }
  Check ($again.status -eq 'working' -and -not $again.notice) 'the same MCP client continues without registering again'

  $client.StandardInput.Close()
  Check ($client.WaitForExit(10000)) 'closing the client ends its process'
  Wait-Until { (Service-Status).agents.Count -eq 0 } 'session released' | Out-Null
  Check $true 'a closed client releases its claims'
  $service = (Service-Status).pid
  Stop-Process -Id $app.Id -Force; $app.WaitForExit()
  Wait-Until { -not (Get-Process -Id $service -ErrorAction SilentlyContinue) } 'service exit' | Out-Null
  Check $true 'the service does not outlive the app'

  foreach ($shot in @(@('bridge-dialog-zh', 'zh', 'dark', 'bridge'), @('bridge-dialog-en', 'en', 'light', 'bridge'), @('bridge-project-zh', 'zh', 'dark', ''), @('control-panel-zh', 'zh', 'dark', 'devices'))) {
    $arguments = @('--base', $dev.base, '--dev-cookie', $dev.cookie, '--lang', $shot[1], '--theme', $shot[2], '--bridge-port', $bridgePort, '--screenshot-delay', 9000, '--screenshot', "`"$(Join-Path $work ($shot[0] + '.png'))`"")
    if ($shot[3]) { $arguments += '--dialog', $shot[3] }
    $run = Start-Process $exe -ArgumentList $arguments -PassThru
    if (-not $run.WaitForExit(40000)) { Stop-Process -Id $run.Id -Force }
    Check (Test-Path (Join-Path $work ($shot[0] + '.png'))) "screenshot $($shot[0])"
  }
}
catch { $script:failed++; Write-Output "FAIL $($_.Exception.Message)"; Get-Content (Join-Path $data 'bridge\service.log') -Tail 15 -ErrorAction SilentlyContinue }
finally {
  if ($client -and -not $client.HasExited) { $client.Kill() }
  if ($app -and -not $app.HasExited) { Stop-Process -Id $app.Id -Force }
  Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
  Remove-Item Env:AGENTDESK_DATA -ErrorAction SilentlyContinue
}
if ($script:failed) { Write-Output "$($script:failed) check(s) failed"; exit 1 } else { Write-Output 'All checks passed' }
