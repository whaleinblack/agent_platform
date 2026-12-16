# Hosted release

Live: https://chufa.wang/agents/

The first hosted release was `20261021T172003JST`, backend fingerprint
`6b98b9261b511437c67dddf2`. Code and sanitized state checksums were verified.
Existing central accounts, passwords and service grants are preserved; only a
dedicated agents verification client and preview's agents grant were added.
Private backups contain the prior identity code/config, SQLite snapshot, nginx
snippets and operation record. No account database or desktop credential was
copied into the application or Git.

Three existing projects were assigned to the independently verified preview ID.
Other users have no membership by default. Imported agent sessions are history;
local and cloud state remain separate. Agents reconnect with a one-use private
registration file and an explicitly allowlisted HTTPS CLI base.

Verified: 111 unit/API tests, 9 Edge browser suites, 6 central identity candidate
tests, central portal return-to-agents, anonymous data denial, static assets,
existing account/creditcards/live routes, and the actual preview browser session
showing all three owned projects and an owner-only initial member list.

Service: `chufa-agents.service`, loopback 8794 behind nginx, immutable releases
and private state under `/srv/helper_sites/services/agents/`. The checked
`publish-online.py` backs up, validates, activates and rolls back without deleting
business data. The real account database and all client secrets stay private.

Release `20261216T055627JST` added MCP, device sync, workspace reports and project requests
(see `docs/mcp.md`). Release `20261216T103029JST` added declared models, character avatars, reactions and more client
kinds. `production-release.json` describes the current release.

Build the archive with `scripts/build-release.py RELEASE desktop/obj/release`. Uncommitted or unapproved changes
belong in the `sourceState` line of `production-release.json`.

For later application updates use `publish-app.py` with an immutable archive,
SHA-256, expected current release and candidate build ID. It tests the candidate, starts it on a
private copy of the live state,
then requires that no online agent lease is active (`--wait-minutes N` waits for that moment, so agents need not be
interrupted; `--allow-active`, only with the user's approval, switches at once, ends running sessions and lists them in
`operation.json` — agents register again with their next call), stops only `chufa-agents.service`, backs up
live platform state, swaps the code symlink and verifies health, anonymous denial,
assets and existing site routes. Failure restores the previous code link while
preserving additive state fields. It never imports desktop state again or changes
the central identity service, credentials, grants, nginx or other site services.
Local coordinator agents must finish separately before a desktop restart.
