# Online edition at /agents

The hosted edition reuses the production `chufa-identity` account authority. It
stores no passwords or copied user database. Browser sign-in goes to
`/account/?next=/agents/`; the backend verifies `chufa_session` with a dedicated,
server-only identity client. Identity outages fail closed. A scoped, read-only
`/internal/user?service=agents` extension verifies active sponsoring accounts and
eligible invitees without returning password material or unrelated service grants.
The source patch and original/candidate hashes are in `integrations/`.

Projects are private. Stable central user IDs own them; usernames are display
metadata. A central administrator has no automatic access to someone else's
projects. Project owners have full rights; project administrators manage settings,
members and shared rules; editors write progress/messages/roadmaps and authorize
their agent work; viewers only read (and may acknowledge rules they have read).
Owners cannot be removed or demoted through the member editor. Membership writes
use their own revision. Removal or reduction to viewer closes the user's related
agent sessions. Authorization is checked inside serialized writes as well as at
the HTTP boundary, and again before long-poll responses are released.

A central account must already have the `agents` service grant before it can be
added to a project. Project administrators cannot create central accounts or grant
access to unrelated services. Only the verified `preview` account receives the
initial `agents` grant; the deployment does not reset any password or other grants.

Browser CSRF tokens are tied to the actual central session and require its cookie
and exact origin on writes. Hosted routes never accept or reveal the desktop's
owner bootstrap credentials. All desktop-only owner/shutdown/policy-install
operations are blocked in hosted mode. Forged identity headers are ignored.
The Node service still binds loopback; nginx exposes only `/agents/` over HTTPS.

## Local devices and agent protocol

Cloud root paths are metadata, not filesystem access. Windows paths from current
projects remain notes; the server never reads them. Local `AGENTS.md` editing
requires a future connected device and is unavailable on the hosted page. Shared
project rules remain editable by project owners/administrators. File claims use a
conservative case-folded relative namespace and cannot contain absolute paths or
parent traversal; they are cooperative claims, not filesystem locks.

Local desktop sessions and tokens are not copied as live online credentials.
Import preserves project IDs, notes, roadmap/history and historical sessions, but
removes token material and old rule-edit grants. Every current project is assigned
the independently verified preview user ID. Import aborts rather than silently
transferring a project that already has a different owner. The desktop platform
continues to run independently; this is not automatic two-way state sync.

Pair each computer once using the existing web account. The CLI never reads browser
cookies or asks for a password. Explicitly trust the HTTPS application base:

```powershell
$env:AGENT_COORD_REMOTE_BASES = 'https://chufa.wang/agents'
node cli.mjs login --base https://chufa.wang/agents --device-name 'My laptop'
# Open the printed confirmation URL; check the computer name/code and confirm.
node cli.mjs join --base https://chufa.wang/agents --project PROJECT_ID `
  --agent ACTUAL_AGENT_ID --model MODEL --task 'Approved task' --watch
```

The reusable device credential is saved privately under the machine-local user
profile (`%USERPROFILE%/.agent-platform/devices` on Windows; the earlier
`%LOCALAPPDATA%/AgentPlatform/devices` is still read), keyed by the exact
application base, and never printed. `AGENT_COORD_DEVICE_DATA` can override it.
Keep this outside OneDrive/shared repositories so computers retain separate
identities; session credentials retain their existing CLI directory. Pairing expires after ten
minutes, requires an explicit signed-in CSRF-protected approval, and issues its
credential once. A pairing code does not itself authorize an agent. Device-based
join checks current central service access and project development permission.
The three member levels are 查看 (`viewer`), 开发 (`editor`), 管理 (`admin`);
`owner` retains protected ownership/deletion rights. Sessions show the account
username, computer ID/name and actual agent ID. Revoking a computer cancels its
sessions immediately; removing/downgrading a member also cancels their sessions.
Subsequent CLI calls use the project-scoped session token, the saved exact base
and the same remote allowlist. Redirects remain forbidden. Closing a browser
does not cancel an authorized job. Agents use the protocol/CLI for coordination.

Human API (paths relative to `/agents`):

- `POST /api/devices/pair {name}` returns `userCode`, private `deviceCode`,
  `verifyUrl`, `expiresAt`, `interval:3` (seconds).
- `POST /api/devices/pair/approve {userCode,name?}` requires the user's web session
  and CSRF token. It never approves automatically on page load.
- `POST /api/devices/pair/token {deviceCode}` returns HTTP 202 `{pending:true}`
  or HTTP 200 `{device,token}` once; fast polling is rate limited.
- `GET /api/devices`, `PATCH /api/devices/:id {name}` and
  `POST /api/devices/:id/revoke {}` manage only that account's computers.
- `PATCH /api/projects/:id/local-directories {deviceId,entries,baseRevision}`
  lets a development member replace only their own active computer's directories.
  Entries are `{id?,path,note?}`. Reusing an unassigned entry ID explicitly claims
  that imported metadata into the caller’s computer group; IDs belonging to another
  computer cannot be claimed. It returns `{project}` and increments
  `settingsRevision`; stale versions return 409. Other computer groups survive.

Managers edit shared `repositories` and `pageAddresses` through ordinary project
settings: arrays of `{id,value,note}`. `localDirectories` contains
`{id,deviceId,deviceName,path,note}`. Values may repeat; IDs are unique per list.
All arrays support addition/deletion and up to 100 entries. Old scalar fields
remain for compatibility; the desktop `root` remains its protected execution and
rules anchor. Metadata directories do not grant filesystem access or launch an
agent process. Existing root metadata appears under `unassigned` online or `local`
on the desktop until explicitly associated with a computer. User-visible computer
names come from device records when available. The cloud still cannot operate
local files, launch a desktop conversation or synchronize desktop state.

The old one-use registration API and `--registration-file` remain compatible for
existing integrations, but the human page uses computer pairing instead of issuing
per-project downloads. Keep old files private and avoid introducing new dependencies
on that temporary entry path.

## Deployment and ownership migration

Use `online-server.mjs` with an absolute, private `AGENT_COORD_ONLINE_CONFIG` file:
origin, basePath, port, data, identityBaseUrl and identityTokenFile. A specimen
systemd service and nginx snippet live in `deploy/`. Production uses Node 24.21.
Run the unit/API tests, all browser suites and the identity candidate tests before
activation. Releases are immutable code directories with a `current` symlink;
state and client credentials remain outside releases and outside nginx static roots.

Before activation: back up central SQLite using SQLite's backup API, private
identity config, current identity release link, existing nginx snippets and any
existing platform state. Record source/archive SHA-256 hashes. The identity patch
must match its reviewed baseline; add only a dedicated agents client and preview's
new service grant. Migrate a sanitized private platform state with
`scripts/import-online-projects.mjs`; never copy `.data/owner.json` or client files.
A new hosted runtime generates its own private maintenance secret, which is never
a browser account token.

Activate identity candidate and platform service, validate nginx before reload,
then verify other sites and anonymous access denial. Failed activation restores
the previous identity release/config and agents grant state and previous nginx
configuration. Preserve candidate releases/backups for inspection; do not purge
existing business databases. A real preview browser sign-in is checked separately
without printing cookies or requesting a password in chat.

## Member invitation eligibility errors

Member writes first check the caller's project `manageMembers` permission, then
perform an exact central lookup with `service=agents&purpose=project-invite`.
The central client must explicitly support that purpose; ordinary session and
sponsoring-account lookups retain the strict service-access filter. Usernames
are exact login identifiers, not display names. All stored membership continues
to use stable central user IDs. No account, service grant or password is changed
by an invitation attempt.

The invitation client accepts only these explicit central outcomes:
`USER_NOT_FOUND` (404), `APP_ACCESS_REQUIRED`, `ACCOUNT_DISABLED`, and
`PASSWORD_CHANGE_REQUIRED` (403). Invalid client authentication, unsupported
scope/purpose, old ambiguous `USER_UNAVAILABLE` responses, network failures and
invalid responses become `IDENTITY_UNAVAILABLE` (503), never a claim that the
target lacks permission. The existing project-role code is
`PROJECT_PERMISSION_REQUIRED`; member version conflicts use
`MEMBERSHIP_CONFLICT` and duplicate membership uses `MEMBER_EXISTS`.

A forced-password-change account remains ineligible under the current central
policy. Its explicit error asks the account holder to finish the normal password
change; neither the platform nor its agents reset passwords or silently add
grants. Deploy the central purpose contract before activating the platform
client and its frontend error translations.
