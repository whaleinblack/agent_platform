# Remote jobs: cloud agents working on a local computer (design contract, draft 1)

Status: design, not implemented (draft 2: isolation). Branch `feature/remote-jobs`. This file is the contract between the server part and
the client part; change it first, in one commit, when the interface has to change.

## Goal

An agent that runs in the cloud (for example Muse through `https://chufa.wang/agents/mcp`) can read files, use Git
(including sync and merge) and, if allowed, run commands in a project directory on one of the user's computers. Nothing
happens until the person at that computer turns it on in AgentDesk, for chosen projects and for a limited time. The
local service carries out each job and stays the final authority; the server only relays, limits and records.

## Principles

1. **Off by default, switched on locally.** Only AgentDesk on the computer itself (or `bridge.json`, which only the
   local user can edit) enables remote jobs. No tool, message or web page can turn it on or widen it.
2. **Scoped.** Per project, inside that project's bound local directories only (`PATCH /api/device/directories`).
   Paths are resolved and checked after following links; nothing outside, no files that usually hold secrets (the same
   rules as attachments), no environment dumps.
3. **Levels.** `read` < `git` < `write` < `shell` (`shell-vm` is `shell` inside Windows Sandbox), chosen per project.
   Each level includes the ones before it. See Isolation for where each level runs.
4. **Approval.** Mode per project: `ask` (every job is shown in AgentDesk with allow / refuse), `reads` (read and
   status jobs run, everything else asks), `trusted` (runs everything within the level; `shell` still asks unless the
   user ticked "trust this agent for N minutes"). An unanswered job is refused after 5 minutes.
5. **Time-limited.** Enabled for 1 hour, 8 hours or until switched off. Expiry, the switch, AgentDesk exiting, a
   revoked computer or a removed member stop new jobs and cancel running ones.
6. **Same account.** By default only agents whose session belongs to the account that paired the computer may send
   jobs to it. A second switch may allow agents of other project members (like `wakeMembers`).
7. **Recorded.** Every job (who, which computer, directory, kind, arguments without secrets, status, size of output)
   is kept on the server for 30 days and shown to the project's managers; AgentDesk keeps a local log.
8. **Not authorization.** A job is a request by an agent, never the user's consent. Pushes, merges into shared
   branches, deletions and commands follow the level and the approval mode, whatever the job text says.

## Isolation

Path checks and approvals stop jobs from leaving their scope; isolation limits the damage when an approved job does
something unexpected. The level decides how much isolation a job gets.

- **`read` and `git` without writes:** run in the bound directory itself. Nothing is executed apart from Git.
- **Writes, commits and merges (phase 2):** run in a separate Git worktree per requesting agent, under
  `%USERPROFILE%\.agent-platform\remote\<project>\<agent>`, on a branch `remote/<agent>/<name>` created from the
  current branch. The user's own working copy is never touched. AgentDesk shows the diff against the user's branch and
  offers **合并到我的分支** (a local merge by the user, not by the agent) or **丢弃** (removes the worktree and branch).
  `git.push` pushes that branch only. A per-project switch may allow direct writes to the bound directory instead; it
  is off by default and AgentDesk marks it as riskier.
- **Commands (phase 3):** run in the agent's worktree, in a restricted process:
  - a Windows job object: time limit, memory limit (default 4 GB), at most 64 processes, the whole tree ends with the
    job, also when AgentDesk exits or the user presses stop-all;
  - a low-privilege token: an AppContainer profile per project whose only file access is the worktree (plus read access
    to the Git and Node installations it needs), no network unless the user allows it per project, no access to the
    user's profile, documents, browser data or credential stores. A small helper (`AgentDesk.Sandbox.exe`, .NET)
    creates the container and starts the process; the local service talks to it over standard input and output;
  - a minimal environment: no tokens or keys from the user's environment, `HOME`/`USERPROFILE` pointing to a folder
    inside the worktree's container.
- **Windows Sandbox (optional, phase 3):** for commands the user does not trust at all. A disposable virtual machine
  (Windows 11 Pro/Enterprise) that gets a copy of the worktree and returns only the output and a patch. Slow to start
  (10–20 seconds), no GPU, no shared credentials; offered as the level `shell-vm`, never chosen automatically.
- Isolation does not replace approval: the level, the approval mode, the time limit and stop-all stay in force.

## Job kinds (version 1)

| Kind | Level | Arguments | Result |
| --- | --- | --- | --- |
| `fs.list` | read | `path`, `depth` (≤3) | entries with type, size, mtime; ≤2000 |
| `fs.read` | read | `path`, `offset`, `length` (≤256 KB) | text or base64, total size |
| `git.status` | read | – | same shape as workspace reports |
| `git.diff` | read | `ref?`, `paths?`, `staged?` | unified diff, ≤512 KB |
| `git.log` | read | `ref?`, `limit` (≤200) | commits |
| `git.fetch` | git | – | updated refs |
| `git.pull` | git | – | fast-forward only; refuses with claimed incoming files |
| `git.branch` | git | `name`, `from?`, `switch` | new head |
| `git.commit` | git | `message`, `paths` (explicit, no `-a`) | commit id |
| `git.push` | git | `branch`, `setUpstream?` | never `--force`; refuses protected branches set locally |
| `git.merge` | git | `from`, `noFastForward?`, `keepConflicts?` | merged head, or conflict file list (aborted unless `keepConflicts`) |
| `fs.write` | write | `path`, `content` or `base64`, `expectSha?` (≤1 MB) | new sha |
| `fs.delete` | write | `path` (file only) | – |
| `shell.run` | shell | `command` (string) or `argv`, `timeoutSec` (≤600), `stdin?` | exit code, stdout/stderr tails ≤64 KB each |

All paths are relative to the bound directory. Git runs with the user's own credentials and no prompts
(`GIT_TERMINAL_PROMPT=0`), like the workspace reports. Claims still apply: a write, commit or merge that touches files
another working agent claims is refused, and the requesting agent must hold claims for the paths it changes.

## Server (part S)

State: `state.remoteJobs[]` and `device.remote`.

```text
job = {id, projectId, deviceId, directoryId, kind, args, status, result?, error?, code?,
       requester: {userId, agentId, sessionId, deviceId?}, createdAt, claimedAt?, endedAt?, expiresAt}
status: queued | running | done | failed | refused | expired | cancelled
device.remote = {projects: [{projectId, level, approval, until, members}], updatedAt}
```

Agent side (session credential, same checks as other agent writes; `editor` or higher):

- `GET /api/projects/:id/remote` → `{computers: [{deviceId, name, online, level, approval, until, directories: [{id, name}]}], jobs: [recent of this agent]}`
  Lists only computers that advertise remote jobs for this project and accept this requester.
- `POST /api/remote/jobs {projectId, sessionId, deviceId, directoryId, kind, args}` → `201 {job}`.
  Refused with `REMOTE_OFF`, `REMOTE_LEVEL`, `REMOTE_OFFLINE`, `REMOTE_RATE` (60 jobs per agent per hour, 4 running per
  computer), `REMOTE_ARGS` (validation of the table above; arguments ≤ 1.5 MB).
- `GET /api/remote/jobs/:id?wait=25000` → `{job}`; long poll until it leaves `queued`/`running` or the wait ends.
- `POST /api/remote/jobs/:id/cancel` → `{job}` (requester or project manager).

Device side (device credential):

- `POST /api/device/remote {projects: [...]}` advertises the current local settings (empty list = off). Sent at start,
  on every change and every 10 minutes; ignored after `until`.
- The event stream delivers `remote.job` (`{jobId, projectId, kind}`) only to the target device, and
  `remote.job.updated` to the requester's devices and project managers.
- `POST /api/device/remote/jobs/:id/claim` → `{job}` with full arguments; moves `queued` → `running`, once.
- `POST /api/device/remote/jobs/:id/result {status: done|failed|refused, result?, error?, code?}`; result ≤ 1.5 MB.
- `GET /api/device/remote/jobs` → `{jobs}`: queued jobs for this device, so that a computer that was offline or saw a
  gap in the event stream still finds them.
- Queued jobs expire after 10 minutes. A claimed job may first wait up to 5 minutes for the user's approval, so running
  jobs expire after 15 minutes, or `timeoutSec` + 6 minutes for kinds that have one.
- `until` in `device.remote.projects[]` is an ISO time or `null` (until switched off).
- Error codes besides those above: `REMOTE_KIND` (kind not available in this phase), `REMOTE_STATE` (claim or result in
  the wrong state), `REMOTE_SIZE` (result too large), `SESSION_CLOSED`. The local service refuses with `REMOTE_PATH`,
  `REMOTE_SECRET`, `REMOTE_DIRECTORY`, `REMOTE_REQUESTER`, `REMOTE_DENIED` (the user refused or did not answer),
  `REMOTE_CLAIMED` (files claimed by another working agent) and `REMOTE_PROTECTED` (protected branch).
- Limits count queued and running jobs together (4 per computer); 60 per hour per requesting `(userId, agentId)`.

Also: `remoteJobs` in `/health` capabilities; jobs pruned after 30 days or beyond 5000; a revoked device or removed
member cancels its jobs; audit list `GET /api/projects/:id/remote/jobs?before=&limit=` for managers.

MCP tools (shared by local and hosted servers, through `lib/client.mjs`):

- `computers {project}` → the list above.
- `remote {project?, computer, directory, kind, args, wait?}` → creates the job and waits up to 25 seconds (default);
  returns the finished job, or `{job, status}` to check later.
- `remote_result {job, wait?}` and `remote_cancel {job}`.

## Client (part C)

- `lib/remote-runner.mjs` in the local service: follows `remote.job` events, applies the local policy, asks AgentDesk
  when approval is needed (`GET /remote/pending`, `POST /remote/decide {jobId, allow, trustMinutes?}` on the local
  API), runs the job with the scope checks above and reports the result. Runs at most 2 jobs at a time.
- `lib/git-workspace.mjs`: branch, commit of listed paths, push without force, merge with conflict report and abort.
- `bridge.json`: `remote: {projects: [{projectId, level, approval, until}], members: false}`; never written by tools.
- AgentDesk: **远程操作** in 本地服务: a switch per project with level, approval mode and duration; a prompt for each
  job that needs approval (agent, project, directory, kind, arguments, a diff for writes); a stop-all button; the local
  log.
- Web page: the project's remote job log for managers.

## Phases

1. **Read and Git (0.7.0).** `fs.list`, `fs.read`, `git.*` except `merge`; approval modes; server relay; audit.
2. **Write and merge (0.7.x).** `fs.write`, `fs.delete`, `git.merge` with conflict handling, all in per-agent worktrees;
   diff preview and the user's own merge in AgentDesk.
3. **Commands (0.8.0).** `shell.run` in the worktree inside a job object and an AppContainer (`AgentDesk.Sandbox.exe`),
   per-command approval and time-limited trust; `shell-vm` through Windows Sandbox; output streaming later.

## Tests

- Server: validation of every kind, level and approval checks, same-account rule, rate limits, expiry, claim once,
  result size, revoked device and removed member, event visibility (only the target device sees `remote.job`).
- Client: path escapes (`..`, links, junctions, absolute paths), secret files, levels, approval timeouts, claims,
  Git operations on synthetic repositories in temporary folders, stop-all, expiry of `until`.
- End to end: hosted MCP tool → server → local service (test port) → result, with AgentDesk approval in the window test.
