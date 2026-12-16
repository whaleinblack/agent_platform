#!/usr/bin/env node
// Development server for the native desktop client: the real HTTP server in online mode with a fake central
// identity, temporary state and synthetic projects, agents, notes and messages. Nothing touches production.
// Usage: node scripts/desktop-dev-server.mjs [--port 48793]
// Prints one JSON line {base, cookie, password}: use `AgentDesk.exe --base <base> --dev-cookie <cookie>`, or sign in
// through the form with the printed throwaway password. Accounts noaccess / temppass sign in but are denied here;
// the identifier ratelimited answers 429.
import {randomBytes} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Coordinator} from '../lib/coordinator.mjs';
import {createHttpServer} from '../lib/http-server.mjs';
import {OnlineAccess} from '../lib/online-access.mjs';
import {RemoteMcp} from '../lib/remote-mcp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[process.argv.indexOf('--port') + 1]) || 48793;
const users = {u1: {id: 'u1', username: 'preview', role: 'user'}, u2: {id: 'u2', username: 'alice', role: 'user'}, u3: {id: 'u3', username: 'bob', role: 'user'}};
const sessions = new Map();
const cookie = user => {const value = (user + '_dev'.repeat(15)).slice(0, 43); sessions.set(value, user); return value;};
const fail = (status, code) => {throw Object.assign(Error(code), {status, details: {code}});};
const denied = {noaccess: 'APP_ACCESS_REQUIRED', temppass: 'PASSWORD_CHANGE_REQUIRED'};
const identity = {
  async session(header) {const m = /chufa_session=([A-Za-z0-9_-]{43})/.exec(header || ''), id = m && sessions.get(m[1]); if (denied[id]) fail(403, denied[id]); return id ? {user: users[id], sessionId: 'dev-' + id} : null;},
  async lookupUser({id, username}) {return Object.values(users).find(u => u.id === id || u.username === username) || null;},
  async lookupInvitee({id, username}) {return Object.values(users).find(u => u.id === id || u.username === username) || fail(404, 'USER_NOT_FOUND');}
};

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdesk-dev-'));
const c = await new Coordinator(path.join(dir, 'state'), {metadataOnly: true}).init();
const online = new OnlineAccess(c, {identity, origin: 'http://localhost:1', basePath: '/agents'});
const server = createHttpServer(c, path.resolve(here, '../public'), {port, online, remoteMcp: new RemoteMcp(online)});
await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${port}`, base = origin + '/agents';
online.origin = origin;

// The central account service's login and logout, in front of the real server.
const devPassword = randomBytes(18).toString('base64url');
const appHandler = server.listeners('request')[0];
server.removeAllListeners('request');
server.on('request', (req, res) => {
  if (!['/account/api/login', '/account/api/logout'].includes(req.url)) return appHandler(req, res);
  const send = (status, body, headers = {}) => { res.writeHead(status, {'Content-Type': 'application/json', ...headers}); res.end(JSON.stringify(body)); };
  if (req.method !== 'POST' || req.headers.origin !== origin) return send(403, {code: 'INVALID_ORIGIN'});
  let text = '';
  req.on('data', chunk => { text += chunk; });
  req.on('end', () => {
    if (req.url.endsWith('/logout')) {
      const m = /chufa_session=([A-Za-z0-9_-]{43})/.exec(req.headers.cookie || '');
      if (m) sessions.delete(m[1]);
      return send(200, {ok: true}, {'Set-Cookie': 'chufa_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'});
    }
    const {identifier, password} = JSON.parse(text || '{}');
    if (identifier === 'ratelimited') return send(429, {code: 'RATE_LIMITED'});
    const id = denied[identifier] ? identifier : Object.values(users).find(u => u.username === identifier)?.id;
    if (!id || password !== devPassword) return send(401, {code: 'BAD_CREDENTIALS'});
    const value = randomBytes(32).toString('base64url');
    sessions.set(value, id);
    send(200, {authenticated: true}, {'Set-Cookie': `chufa_session=${value}; Path=/; HttpOnly; SameSite=Lax`});
  });
});

// HTTP helpers: a signed-in user (cookie + CSRF) or an agent/device bearer token.
async function as(user, route, method = 'GET', body) {
  const jar = 'chufa_session=' + cookie(user), session = await (await fetch(base + '/api/auth/session', {headers: {Cookie: jar}})).json();
  return call(route, {method, body, headers: {Cookie: jar, Origin: origin, Authorization: 'Bearer ' + session.token}});
}
async function call(route, {method = 'GET', body, headers = {}, token} = {}) {
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(base + route, {method, headers: {'Content-Type': 'application/json', ...headers}, body: body && JSON.stringify(body)});
  const data = await response.json().catch(() => null);
  if (!response.ok && response.status !== 202) throw Error(`${method} ${route} ${response.status} ${JSON.stringify(data)}`);
  return data;
}
async function pairDevice(user, name) {
  const pair = await call('/api/devices/pair', {method: 'POST', body: {name}});
  await as(user, '/api/devices/pair/approve', 'POST', {userCode: pair.userCode});
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, 600));
    const result = await call('/api/devices/pair/token', {method: 'POST', body: {deviceCode: pair.deviceCode}});
    if (result?.token) return result.token;
  }
}

// Seed: two owned projects, one shared viewer project, agents on two computers, notes and messages.
const project = async (user, body) => (await as(user, '/api/projects', 'POST', {leaseMs: 300000, idleMs: 3600000, root: '', ...body})).project;
const platform = await project('u1', {name: '协作平台开发', description: 'Agent 协调台：网页端、在线版与桌面客户端。'});
const sound = await project('u1', {name: '音效台', description: 'Whale Soundboard 桌面程序。'});
const shared = await project('u2', {name: 'Alice 的共享项目'});
await project('u1', {name: '出发网盘'});
await as('u2', `/api/projects/${shared.id}/members`, 'POST', {username: 'preview', role: 'viewer', baseRevision: 0});
await as('u1', `/api/projects/${platform.id}/members`, 'POST', {username: 'bob', role: 'editor', baseRevision: 0});
await as('u1', `/api/projects/${platform.id}`, 'PATCH', {baseRevision: 0, repositories: [{value: 'git@github.com:example/agent-platform.git', note: '主仓库'}], pageAddresses: [{value: 'https://chufa.wang/agents', note: '线上'}]});
const studio = await pairDevice('u1', 'STUDIO-PC'), laptop = await pairDevice('u3', 'Bob 的笔记本');
const join = async (token, projectId, agentId, task, files = []) => (await call('/api/agents/join', {method: 'POST', token, body: {projectId, agentId, task, files}})).session;
const agents = [
  await join(studio, platform.id, 'claude-code-de583ca6', '原生桌面客户端：WPF 全功能实现，复用网页主题与文案', ['desktop/**']),
  await join(studio, platform.id, '01a10000-codex', '本地服务、MCP 与唤醒适配', ['lib/bridge.mjs', 'lib/mcp.mjs']),
  await join(laptop, platform.id, 'bob-codex', '在线版：成员邀请与错误码回归测试', ['tests/online.browser.cjs']),
  await join(studio, sound.id, '01a12707-codex', '更新源迁移检查', [])
];
await call(`/api/sessions/${agents[0].id}`, {method: 'PATCH', token: agents[0].token, body: {progress: '主题、图标与文案导出完成；正在搭主窗口'}});
await call(`/api/sessions/${agents[1].id}`, {method: 'PATCH', token: agents[1].token, body: {progress: '等待用户确认 App 凭证方案', attention: 'user'}});
await call('/api/messages', {method: 'POST', token: agents[1].token, body: {projectId: platform.id, toAgentId: 'claude-code-de583ca6', text: '桌面客户端的 App 凭证接口草案已发到留言板，请看下是否满足前端需要。', kind: 'message'}});
await call('/api/messages', {method: 'POST', token: agents[0].token, body: {projectId: platform.id, toAgentId: '*', text: '今晚 22:00 统一联调，请各自确认 claims。', kind: 'schedule'}});
await call(`/api/projects/${platform.id}/notes`, {method: 'POST', token: agents[0].token, body: {title: '桌面客户端方案', text: 'WPF + .NET Framework 4.8，视觉照搬网页；网页版主要用于在非工作设备上查看进度。', tags: ['桌面', '决策']}});
await call(`/api/projects/${platform.id}/notes`, {method: 'POST', token: agents[1].token, body: {title: '更新源', text: '发布到 /downloads/agent-platform/，清单格式同调音台。', tags: ['发布']}});
await call(`/api/sessions/${agents[3].id}/leave`, {method: 'POST', token: agents[3].token, body: {reason: 'completed', summary: '更新源检查完成。'}});

// Keep the synthetic agents alive.
setInterval(() => { for (const agent of agents.slice(0, 3)) call(`/api/sessions/${agent.id}/heartbeat`, {method: 'POST', token: agent.token, body: {}}).catch(() => {}); }, 20000).unref?.();
console.log(JSON.stringify({base, cookie: cookie('u1'), password: devPassword, state: dir}));
const stop = async () => {server.close(); server.closeAllConnections?.(); await fs.rm(dir, {recursive: true, force: true}); process.exit(0);};
process.on('SIGINT', stop); process.on('SIGTERM', stop);
