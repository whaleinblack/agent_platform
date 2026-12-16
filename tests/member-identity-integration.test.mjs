import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {Coordinator} from '../lib/coordinator.mjs';
import {IdentityClient, OnlineAccess} from '../lib/online-access.mjs';
import {createHttpServer} from '../lib/http-server.mjs';

// Explicit opt-in: this suite never searches for an account DB or private config.
// CHUFA_IDENTITY_SOURCE must point to the reviewed sites/chufa-identity source.
const source = process.env.CHUFA_IDENTITY_SOURCE;
const skip = source ? false : 'NOT VERIFIED: set CHUFA_IDENTITY_SOURCE to run the real central HTTP/SQLite integration';
const origin = 'https://chufa.wang';
const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
async function fixture(t) {
  const {DatabaseSync} = await import('node:sqlite');
  const {IdentityStore, passwordHash} = await import(pathToFileURL(path.join(source, 'server/store.mjs')));
  const {createIdentityServer} = await import(pathToFileURL(path.join(source, 'server/server.mjs')));
  const dir = await mkdtemp(path.join(tmpdir(), 'member-central-integration-'));
  const database = path.join(dir, 'synthetic.sqlite');
  const db = new DatabaseSync(database);
  let store, central, platform;
  t.after(async () => {
    for (const server of [platform, central]) if (server) await new Promise(resolve => {server.close(resolve);server.closeAllConnections();});
    store?.close();db.close();await rm(dir, {recursive: true, force: true});
  });
  db.exec(`CREATE TABLE identity_meta(id INTEGER PRIMARY KEY,version INTEGER,revision INTEGER);INSERT INTO identity_meta VALUES(1,1,0);
    CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT,email TEXT,role TEXT,status TEXT,password_hash TEXT,password_change_required INTEGER,last_login_at TEXT,updated_at TEXT,profile_json TEXT);
    CREATE TABLE identity_grants(user_id TEXT,service TEXT,PRIMARY KEY(user_id,service));
    CREATE TABLE auth_sessions(id TEXT PRIMARY KEY,user_id TEXT,session_token_hash TEXT,created_at TEXT,expires_at TEXT,last_seen_at TEXT,ip TEXT,user_agent TEXT,meta_json TEXT);
    CREATE TABLE user_admin_audit_events(id TEXT,actor_user_id TEXT,target_user_id TEXT,action TEXT,details_json TEXT,created_at TEXT);`);
  const password = 'Synthetic-Test-123';
  const hash = await passwordHash(password);
  for (const [id, username, displayName] of [['owner', 'synthetic-owner', 'Owner label'], ['target', 'synthetic-target', 'Target label'], ['outsider', 'synthetic-outsider', 'Other label']]) {
    db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,0,NULL,NULL,?)').run(id, username, username + '@example.invalid', 'member', 'active', hash, JSON.stringify({displayName}));
    db.prepare('INSERT INTO identity_grants VALUES(?,?)').run(id, 'agents');
  }
  store = new IdentityStore(database);

  const key = 'synthetic-identity-client-'.padEnd(48, 'x');
  const strictKey = 'synthetic-strict-client-'.padEnd(48, 'y');
  const matrixKey = 'synthetic-matrix-client-'.padEnd(48, 'z');
  central = createIdentityServer({store, origin, clients: [
    {token: key, services: ['agents'], userLookup: true, inviteLookup: true},
    {token: strictKey, services: ['agents'], userLookup: true},
    {token: matrixKey, services: ['agents', 'drive', 'production', 'development', 'status', 'live-admin']},
  ]});
  await new Promise(resolve => central.listen(0, '127.0.0.1', resolve));

  const centralBase = 'http://127.0.0.1:' + central.address().port;
  const calls = [];
  const identity = new IdentityClient({baseUrl: centralBase, token: key, fetchImpl: (url, options) => {calls.push(new URL(url));return fetch(url, options);}});
  const c = await new Coordinator(path.join(dir, 'platform'), {metadataOnly: true}).init();
  const online = new OnlineAccess(c, {identity, origin});
  platform = createHttpServer(c, publicDir, {port: 0, online});
  await new Promise(resolve => platform.listen(0, '127.0.0.1', resolve));

  const base = 'http://127.0.0.1:' + platform.address().port + '/agents';
  const browsers = new Map();
  async function login(id, label = id) {
    const username = db.prepare('SELECT username FROM users WHERE id=?').get(id).username;
    const response = await fetch(centralBase + '/account/api/login', {method: 'POST', headers: {Origin: origin, 'Content-Type': 'application/json'}, body: JSON.stringify({identifier: username, password})});
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const session = await identity.session(cookie);
    browsers.set(label, {cookie, csrf: online.csrf(session)});
    return label;
  }
  async function call(route, {browser, token, method = 'GET', body} = {}) {
    const account = browsers.get(browser);
    const response = await fetch(base + route, {method, headers: {
      ...(account ? {Cookie: account.cookie} : {}),
      ...(token || account ? {Authorization: 'Bearer ' + (token || account.csrf)} : {}),
      ...(body === undefined ? {} : {Origin: origin, 'Content-Type': 'application/json'}),
    }, ...(body === undefined ? {} : {body: JSON.stringify(body)}), redirect: 'manual'});
    return {status: response.status, data: await response.json()};
  }
  for (const id of ['owner', 'target', 'outsider']) await login(id);
  const created = await call('/api/projects', {browser: 'owner', method: 'POST', body: {name: 'Synthetic project', root: 'C:/synthetic-workspace'}});
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const route = '/api/projects/' + created.data.project.id;
  const add = (username = 'synthetic-target', revision = 0, role = 'editor') => call(route + '/members', {browser: 'owner', method: 'POST', body: {username, role, baseRevision: revision}});
  async function join(browser = 'target', agentId = 'synthetic-agent') {
    const access = await call(route + '/agent-access', {browser, method: 'POST', body: {}});
    assert.equal(access.status, 200, JSON.stringify(access.data));
    const joined = await call('/api/agents/join', {method: 'POST', body: {projectId: created.data.project.id, agentId, task: 'Synthetic work', files: [], registrationToken: access.data.registration.token}});
    assert.equal(joined.status, 201, JSON.stringify(joined.data));
    return joined.data.session;
  }
  const grant = enabled => enabled ? db.prepare('INSERT INTO identity_grants VALUES(?,?)').run('target', 'agents') : db.prepare('DELETE FROM identity_grants WHERE user_id=? AND service=?').run('target', 'agents');
  return {db, identity, c, calls, call, add, join, grant, login, browsers, route, centralBase, strictKey, matrixKey};
}

const codeIs = (status, code) => error => error.status === status && error.details?.code === code;
test('real central eligibility distinguishes exact identity, account states and client scope without broadening strict lookup', {skip}, async t => {
  const f = await fixture(t);
  const byName = await f.identity.lookupInvitee({username: 'synthetic-target'});
  assert.equal(byName.id, 'target');
  assert.equal((await f.identity.lookupInvitee({id: 'target'})).username, 'synthetic-target');
  await assert.rejects(f.identity.lookupInvitee({username: 'Target label'}), codeIs(404, 'USER_NOT_FOUND'));
  await assert.rejects(f.identity.lookupInvitee({username: 'absent'}), codeIs(404, 'USER_NOT_FOUND'));
  f.grant(false);
  await assert.rejects(f.identity.lookupInvitee({id: 'target'}), codeIs(403, 'APP_ACCESS_REQUIRED'));
  assert.equal(await f.identity.lookupUser({id: 'target'}), null);
  f.grant(true);
  f.db.prepare("UPDATE users SET status='disabled' WHERE id='target'").run();
  await assert.rejects(f.identity.lookupInvitee({id: 'target'}), codeIs(403, 'ACCOUNT_DISABLED'));
  assert.equal(await f.identity.lookupUser({id: 'target'}), null);
  f.db.prepare("UPDATE users SET status='active',password_change_required=1 WHERE id='target'").run();
  await assert.rejects(f.identity.lookupInvitee({id: 'target'}), codeIs(403, 'PASSWORD_CHANGE_REQUIRED'));
  assert.equal(await f.identity.lookupUser({id: 'target'}), null);
  const response = await fetch(f.centralBase + '/internal/user?service=agents&purpose=project-invite&id=owner', {headers: {Authorization: 'Bearer ' + f.strictKey}});
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, 'CLIENT_SCOPE_REQUIRED');
});

test('real HTTP member management checks manager before eligibility lookup and removal cancels the old agent', {skip}, async t => {
  const f = await fixture(t);
  assert.equal((await f.add()).status, 200);
  f.calls.length = 0;
  for (const browser of [undefined, 'target', 'outsider']) {
    const response = await f.call(f.route + '/members', {browser, method: 'POST', body: {username: 'absent', role: 'viewer', baseRevision: 1}});
    assert.equal(response.status, browser === undefined ? 401 : browser === 'target' ? 403 : 404);
  }
  assert.equal(f.calls.filter(url => url.searchParams.get('purpose') === 'project-invite').length, 0);
  const agent = await f.join();
  const removed = await f.call(f.route + '/members/target/remove', {browser: 'owner', method: 'POST', body: {baseRevision: 1}});
  assert.equal(removed.status, 200);
  assert.equal(f.c.session(agent.id).status, 'cancelled');
  assert.equal((await f.call('/api/sessions/' + agent.id + '/heartbeat', {token: agent.token, method: 'POST', body: {state: 'working'}})).status, 404);
  assert.equal((await f.call(f.route, {browser: 'target'})).status, 404);
  assert.equal((await f.add('synthetic-target', 2)).status, 200);
  const replacement = await f.join('target', 'replacement-agent');
  assert.notEqual(replacement.id, agent.id);
});

test('real central grant revoke and restore affects old/new browser sessions, devices and agent sponsors', {skip}, async t => {
  const f = await fixture(t);
  assert.equal((await f.add()).status, 200);
  const pair = await f.call('/api/devices/pair', {method: 'POST', body: {name: 'Synthetic computer'}});
  assert.equal(pair.status, 201);
  assert.equal((await f.call('/api/devices/pair/approve', {browser: 'target', method: 'POST', body: {userCode: pair.data.userCode}})).status, 200);
  const device = await f.call('/api/devices/pair/token', {method: 'POST', body: {deviceCode: pair.data.deviceCode}});
  assert.equal(device.status, 200);
  const agent = await f.join();
  f.grant(false);
  assert.equal((await f.call(f.route, {browser: 'target'})).status, 403);
  assert.equal((await f.call('/api/projects', {token: device.data.token})).status, 403);
  assert.equal((await f.call('/api/sessions/' + agent.id + '/heartbeat', {token: agent.token, method: 'POST', body: {state: 'working'}})).status, 403);
  assert.equal(f.c.session(agent.id).status, 'cancelled');
  // A newly issued CENTRAL session must see current grants too; login itself remains legal.
  const response = await fetch(f.centralBase + '/account/api/login', {method: 'POST', headers: {Origin: origin, 'Content-Type': 'application/json'}, body: JSON.stringify({identifier: 'synthetic-target', password: 'Synthetic-Test-123'})});
  assert.equal(response.status, 200);
  const newCookie = response.headers.get('set-cookie').split(';')[0];
  await assert.rejects(f.identity.session(newCookie), codeIs(403, 'APP_ACCESS_REQUIRED'));
  f.grant(true);
  assert.equal((await f.call(f.route, {browser: 'target'})).status, 200);
  assert.equal((await f.identity.session(newCookie)).user.id, 'target');
  assert.equal((await f.call('/api/projects', {token: device.data.token})).status, 200);
  // Restoring a central grant cannot revive an explicitly cancelled platform lease.
  assert.equal((await f.call('/api/sessions/' + agent.id + '/heartbeat', {token: agent.token, method: 'POST', body: {state: 'working'}})).status, 409);
  assert.equal(f.c.session(agent.id).status, 'cancelled');
  await f.join('target', 'after-restoration');
});




// This verifies CENTRAL service eligibility, not downstream application ACLs,
// deployed reverse proxies, or real-account browser acceptance.
test('central HTTP contract applies live grant changes to every service and retains admin restrictions', {skip}, async t => {
  const f = await fixture(t);
  await f.login('target', 'target-new');
  const oldCookie = f.browsers.get('target').cookie;
  const newCookie = f.browsers.get('target-new').cookie;
  const check = async (service, cookie) => {
    const response = await fetch(f.centralBase + '/internal/session?service=' + service, {headers: {Authorization: 'Bearer ' + f.matrixKey, Cookie: cookie}});
    return {status: response.status, data: await response.json()};
  };
  for (const service of ['agents', 'drive', 'production', 'development', 'status', 'live-admin']) {
    f.db.prepare('INSERT OR IGNORE INTO identity_grants VALUES(?,?)').run('target', service);
    const requiresAdmin = ['status', 'live-admin'].includes(service);
    f.db.prepare("UPDATE users SET role='member' WHERE id='target'").run();
    if (requiresAdmin) {
      for (const cookie of [oldCookie, newCookie]) {
        const denied = await check(service, cookie);
        assert.equal(denied.status, 403, service + ': grant alone must not bypass admin restriction');
        assert.equal(denied.data.code, 'ACCESS_DENIED');
      }
      f.db.prepare("UPDATE users SET role='admin' WHERE id='target'").run();
    }
    for (const cookie of [oldCookie, newCookie]) assert.equal((await check(service, cookie)).status, 200, service);
    f.db.prepare('DELETE FROM identity_grants WHERE user_id=? AND service=?').run('target', service);
    for (const cookie of [oldCookie, newCookie]) {
      const denied = await check(service, cookie);
      assert.equal(denied.status, 403, service + ': even admin must retain the explicit grant');
      assert.equal(denied.data.code, 'ACCESS_DENIED');
    }
    f.db.prepare('INSERT INTO identity_grants VALUES(?,?)').run('target', service);
    for (const cookie of [oldCookie, newCookie]) assert.equal((await check(service, cookie)).status, 200, service);
    f.db.prepare("UPDATE users SET password_change_required=1 WHERE id='target'").run();
    for (const cookie of [oldCookie, newCookie]) {
      const denied = await check(service, cookie);
      assert.equal(denied.status, 403, service);
      assert.equal(denied.data.code, 'PASSWORD_CHANGE_REQUIRED');
    }
    f.db.prepare("UPDATE users SET password_change_required=0,status='disabled' WHERE id='target'").run();
    for (const cookie of [oldCookie, newCookie]) assert.equal((await check(service, cookie)).status, 401, service);
    f.db.prepare("UPDATE users SET status='active' WHERE id='target'").run();
    for (const cookie of [oldCookie, newCookie]) assert.equal((await check(service, cookie)).status, 200, service);
  }
});
