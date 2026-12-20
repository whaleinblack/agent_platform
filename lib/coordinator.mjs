import {projectActivity} from './activity.mjs';
import {pluralMetadata} from './project-metadata.mjs';
import {projectRole,permissionsFor,requirePermission,metadataFiles} from './project-access.mjs';
import {replaceFile} from './storage.mjs';
import {randomUUID, randomBytes, createHash, timingSafeEqual} from 'node:crypto';
import {mkdir, readFile, writeFile, realpath, stat} from 'node:fs/promises';
import path from 'node:path';
import {emptyRoadmap,roadmapMeta,roadmapLimit} from './roadmap.mjs';

export class CoordinatorError extends Error {
  constructor(message, status = 400, details) {super(message);this.status = status;this.details = details;}
}
const fail = (message, status = 400, details) => {throw new CoordinatorError(message, status, details);};
const hash = token => createHash('sha256').update(String(token)).digest('hex');
const secret = () => randomBytes(32).toString('hex');
const active = session => ['working', 'waiting'].includes(session.status);
const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
// The model behind an agent, in the agent's own words: an ID such as vendor-model-1 or a product name.
// A message goes to one recipient or to everyone (*), and may mention more. A person is user:NAME, or user:NAME:DEVICE for
// one of their computers; whoever reads it there has read it for the person.
export const addressed = (message, id) => message.toAgentId === id || !!message.mentions?.includes(id);
// A request (kind schedule, 调度) asks its recipients to act and may wake them; any other message is a notice (@).
// requests names the recipients that were asked when only some of them were; without it every recipient was.
export const requested = (message, id) => message.kind === 'schedule' && (message.requests ? message.requests.includes(id) : id === '*' ? message.toAgentId === '*' : addressed(message, id));
export const personOf = id => /^user:([^:]+)(?::([\w-]+))?$/.exec(id);
// People see an agent as its model and four characters: the last of its own UUID, or a tag for an ID without one. The
// tag comes from the agent's conversation ID when its client reports that, otherwise from its first session.
export const GENERATED_ID = /[0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{16}/i;
const tagName = value => {
  if (value === undefined) return '';if (typeof value !== 'string' || !/^[0-9a-z]{4}$/i.test(value)) fail('A tag has four letters or digits.');return value.toLowerCase();
};
const modelName = value => {
  if (value === undefined || value === null || value === '') return '';
  const name = text(value, 'model', 80);if (!/^[\p{L}\p{N} ._:/()[\]+@-]+$/u.test(name)) fail('Use the model name with letters, digits, spaces, dots or hyphens.');return name;
};
// How hard the model thinks, as its client calls it: low, medium, high, xhigh, max, or a client's own word.
const effortName = value => {
  if (value === undefined || value === null || value === '') return '';
  const name = text(value, 'reasoning effort', 40);if (!/^[\p{L}\p{N} ._:/+-]+$/u.test(name)) fail('Use the reasoning effort with letters, digits, spaces, dots or hyphens.');return name;
};
// Every change of model or effort during a session, so that people can see when an agent switched, for example
// because its quota ran out.
const noteModel = (session, model, effort, at) => {
  const last = session.models?.at(-1);
  if (!model && !effort) return;
  const entry = {model: model || last?.model || session.model || '', ...(effort || last?.effort ? {effort: effort || last.effort} : {}), at};
  if (last && last.model === entry.model && (last.effort || '') === (entry.effort || '')) return;
  session.models = [...(session.models || []), entry].slice(-20);
};
export const AVATAR_STYLES = ['logo', 'chibi', 'portrait', 'scale'];
const text = (value, name, max, optional = false) => {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) fail(`Invalid ${name}.`);
  return value.trim();
};
const inside = (root, target) => {const relative = path.relative(root, target);return relative === '' || !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);};
const clientIdOf = value => {if (value === undefined) return undefined;if (typeof value !== 'string' || !/^[\w-]{8,100}$/.test(value)) fail('Invalid client request ID.');return value;};
const publicSession = session => {const {tokenHash, ...safe} = session;return safe;};
// A subagent works for a main agent of the same conversation: it may claim files and report progress, but it takes no
// part in the project's conversation, is not woken and is not listed on its own. It reports to its parent.
export const SUBAGENT_QUIET = 'Subagents take no part in the project conversation: report to your parent agent, which speaks for you.';
const subagentCount = value => {if (value === undefined) return undefined;if (!Number.isInteger(value) || value < 0 || value > 100) fail('subagents is the number of active subagents, 0 to 100.');return value;};

export function filesOverlap(a, b) {
  a = key(a);b = key(b);
  const folderA = a.endsWith('/**'),folderB = b.endsWith('/**');
  const baseA = folderA ? a.slice(0, -3) : a,baseB = folderB ? b.slice(0, -3) : b;
  return baseA === baseB || folderA && baseB.startsWith(baseA + '/') || folderB && baseA.startsWith(baseB + '/');
}

export async function normalizeFiles(root, input) {
  if (!Array.isArray(input) || input.length > 500) fail('Declare at most 500 file paths.');
  const result = new Map();
  for (let value of input) {
    value = text(value, 'file path', 1024);
    if (/[\x00-\x1f\x7f]/.test(value) || value.split(/[\\/]/).includes('..')) fail('File paths cannot contain control characters or parent traversal.');
    let folder = /[\\/]\*\*$/.test(value) || /[\\/]$/.test(value);
    value = value.replace(/[\\/]\*\*$|[\\/]$/, '');
    if (value.includes('*') || value.includes('?')) fail('Only a trailing directory/** claim is supported.');
    const target = path.resolve(root, value);
    if (!inside(root, target) || target === root) fail('File declarations must stay inside the project directory.');
    let ancestor = target,missing = [];
    let canonical;
    while (!canonical) {
      try {canonical = await realpath(ancestor);} catch (error) {
        if (error.code !== 'ENOENT') throw error;
        missing.unshift(path.basename(ancestor));ancestor = path.dirname(ancestor);
        if (!inside(root, ancestor)) fail('File path cannot be resolved inside the project.');
      }
    }
    if (!inside(root, canonical)) fail('Symlinked file paths cannot leave the project.');
    if (!missing.length && (await stat(canonical)).isDirectory()) folder = true;
    if (!missing.length && folder && !(await stat(canonical)).isDirectory()) fail('Directory claims must name a directory.');
    const resolved = path.join(canonical, ...missing);
    const relative = path.relative(root, resolved).split(path.sep).join('/') + (folder ? '/**' : '');
    result.set(key(relative), relative);
  }
  return [...result.values()].sort();
}

export class Coordinator {
  constructor(directory, {now = Date.now, metadataOnly = false} = {}) {
    this.directory = directory;this.now = now;this.metadataOnly = metadataOnly;this.requestActors = new Map();this.queue = Promise.resolve();this.listeners = new Set();
  }
  async init() {
    await mkdir(this.directory, {recursive: true});
    const ownerFile = path.join(this.directory, 'owner.json');
    try {
      const credentials = JSON.parse(await readFile(ownerFile, 'utf8'));
      if (credentials.ownerAccessVersion === 2) this.ownerToken = credentials.token;
      else {this.ownerToken = secret();await writeFile(ownerFile, JSON.stringify({token: this.ownerToken,ownerAccessVersion: 2}), {mode: 0o600});}
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.ownerToken = secret();await writeFile(ownerFile, JSON.stringify({token: this.ownerToken,ownerAccessVersion: 2}), {mode: 0o600});
    }
    if (typeof this.ownerToken !== 'string' || this.ownerToken.length !== 64) throw Error('Invalid owner credentials.');
    this.filename = path.join(this.directory, 'state.json');
    try {this.state = JSON.parse(await readFile(this.filename, 'utf8'));} catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.state = {version: 1, sequence: 0, projects: [], sessions: [], messages: [], notes: [], events: []};
    }
    if (this.state.version !== 1 || !['projects', 'sessions', 'messages', 'notes', 'events'].every(field => Array.isArray(this.state[field]))) throw Error('Unsupported or damaged coordinator state.');
    this.state.projectRules ??= [];
    if (!Array.isArray(this.state.projectRules)) throw Error("Invalid project rules state.");
    this.state.roadmaps ??= [];
    if(!Array.isArray(this.state.roadmaps))throw Error('Invalid roadmap state.');
    await this.mutate(state => {
      state.maintenance = false;
      for(const project of state.projects)Object.assign(project,pluralMetadata(project,{localDeviceId:this.metadataOnly?'unassigned':'local',localDeviceName:this.metadataOnly?'Imported computer':'Local computer'}));
      const tags = new Map();
      for (const session of state.sessions) if (!GENERATED_ID.test(session.agentId)) {const key = session.projectId + '\0' + session.agentId;session.tag ??= tags.get(key) ?? session.id.slice(-4);tags.set(key, session.tag);}
      for (const session of state.sessions.filter(active)) this.close(state, session, 'timed_out', 'Coordinator restarted; register again before editing.');
    });
    this.ready = true;return this;
  }
  owner(token) {
    const a = Buffer.from(hash(token)),b = Buffer.from(hash(this.ownerToken));return timingSafeEqual(a, b);
  }
  principal(token) {
    if(this.requestActors.has(token))return this.requestActors.get(token);
    if (this.owner(token)) return {owner: true};
    const session = this.state.sessions.find(s => s.tokenHash === hash(token));
    if (!session) fail('Invalid agent credentials.', 401);
    if(this.metadataOnly){if(session.deviceId&&!this.state.devices?.some(d=>d.id===session.deviceId&&d.userId===session.issuedByUserId&&!d.revokedAt))fail('Computer authorization was revoked.',401);if(!session.issuedByUserId)fail('Online agent access requires a current project sponsor.',401);requirePermission(this.project(session.projectId),{issuedByUserId:session.issuedByUserId},'edit');}
    return {owner: false, sessionId: session.id, projectId: session.projectId, agentId: session.agentId,issuedByUserId:session.issuedByUserId,...(session.parentAgentId?{subagent:true}:{})};
  }
  project(id, state = this.state) {const project = state.projects.find(p => p.id === id);if (!project) fail('Project not found.', 404);return project;}
  session(id, state = this.state) {const session = state.sessions.find(s => s.id === id);if (!session) fail('Agent session not found.', 404);return session;}
  authorizeSession(id, token, {allowOwner = false, requireActive = true} = {}) {
    const principal = this.principal(token),session = this.session(id);
    if (principal.userId) {
      const project=this.project(session.projectId);requirePermission(project,principal,'read');
      if(!allowOwner||!(permissionsFor(projectRole(project,principal)).manage||session.issuedByUserId===principal.userId))fail('This action needs a session credential or project manager.',403);
    } else if (principal.owner ? !allowOwner : principal.sessionId !== id) fail('This session belongs to another agent.', 403);
    if (requireActive && !active(session)) fail('Session is closed. Register again before working.', 409, {session: publicSession(session)});
    return principal;
  }
  authorizeProject(id, token, {requireActive = true} = {}) {
    const principal = this.principal(token);const project = this.project(id);
    if (requireActive && project.deletedAt) fail('Project was deleted.', 410);
    if(principal.userId){requirePermission(project,principal,'read');return principal;}
    if (!principal.owner && (principal.projectId !== id || requireActive && !active(this.session(principal.sessionId)))) fail('Agent access is limited to its project.', 403);
    return principal;
  }
  isProjectManager(id,token,state=this.state) {const principal=this.principal(token);return !!(principal.owner||principal.userId)&&permissionsFor(projectRole(this.project(id,state),principal)).manage;}
  requireProjectWrite(id,token,action='edit',state=this.state){const principal=this.principal(token);if(principal.userId)requirePermission(this.project(id,state),principal,action);return principal;}
  event(state, projectId, type, data) {
    const event = {id: ++state.sequence, projectId, type, at: new Date(this.now()).toISOString(), data};
    state.events.push(event);if (state.events.length > 4000) state.events.splice(0, state.events.length - 4000);return event;
  }
  close(state, session, reason, summary = '') {
    if (!active(session)) return;
    session.status = reason;session.endedAt = new Date(this.now()).toISOString();session.summary = summary;session.claimedFiles = [];session.attention='none';
    this.event(state, session.projectId, 'agent.left', publicSession(session));
    for (const child of state.sessions) if (child.parentSessionId === session.id && active(child)) this.close(state, child, 'cancelled', 'Its parent agent finished.');
    if (summary && reason === 'completed' && !session.parentAgentId) {
      const note = {id: randomUUID(),projectId: session.projectId,title: session.task.slice(0, 200),text: summary,tags: ['handoff'],authorAgentId: session.agentId,createdAt: session.endedAt};
      state.notes.push(note);this.event(state, session.projectId, 'note.posted', note);
    }
  }
  expire(state) {
    for (const session of state.sessions.filter(active)) {
      const project = this.project(session.projectId, state);
      if (this.now() >= Date.parse(session.leaseExpiresAt)) this.close(state, session, 'timed_out', 'Heartbeat lease expired.');
      else if (this.now() - Date.parse(session.lastActivityAt) >= project.idleMs) this.close(state, session, 'idle', 'No progress was declared before the idle timeout.');
    }
  }
  async mutate(fn) {
    const operation = this.queue.then(async () => {
      const state = structuredClone(this.state),before = state.sequence,result = await fn(state);
      const temporary = this.filename + '.tmp';
      await writeFile(temporary, JSON.stringify(state), {mode: 0o600});await replaceFile(temporary, this.filename);this.state = state;
      if (state.sequence !== before) for (const listener of [...this.listeners]) listener();
      return result;
    });
    this.queue = operation.catch(() => {});return operation;
  }
  async sweep() {if (!this.state.sessions.some(s => active(s) && (this.now() >= Date.parse(s.leaseExpiresAt) || this.now() - Date.parse(s.lastActivityAt) >= this.project(s.projectId).idleMs))) return;await this.mutate(state => this.expire(state));}
  projectMetadata(input) {
    const optional = (value, name, max) => value === undefined || value === '' ? '' : text(value, name, max);
    const pageAddress = optional(input.pageAddress, 'page address', 2000);
    if (pageAddress) {
      let url;try {url = new URL(pageAddress.includes('://') ? pageAddress : 'http://' + pageAddress);} catch {fail('Invalid page address.');}
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) fail('Use an HTTP(S) page address without credentials.');
    }
    const repositoryPath = optional(input.repositoryPath, 'repository location', 2000);
    const members = input.plannedMembers ?? [];
    if (!Array.isArray(members) || members.length > 100) fail('Use up to 100 planned members.');
    const plannedMembers = [...new Set(members.map(value => text(value, 'planned member', 200)))];
    return {pageAddress,repositoryPath,plannedMembers,...pluralMetadata(input,{localDeviceId:this.metadataOnly?'unassigned':'local',localDeviceName:this.metadataOnly?'Imported computer':'Local computer'})};
  }
  visibleProjects() {return this.state.projects.filter(p => !p.deletedAt).map(project=>({...project,activity:projectActivity(project.id,this.state.sessions,this.now())}));}
  async updateProject(id, input, token, {remove = false} = {}) {
    let manager=false;try{manager=this.isProjectManager(id,token);}catch(error){if(error.status!==401)throw error;}
    if (!manager) fail('Only a project owner or administrator can change settings.', 403);
    if(remove&&this.principal(token).userId)requirePermission(this.project(id),this.principal(token),'delete');
    const existing = this.project(id);
    if (existing.deletedAt) fail('Project was deleted.', 410);
    if (!Number.isInteger(input.baseRevision) || input.baseRevision !== (existing.settingsRevision || 0)) fail('Project settings changed. Reopen settings and retry.', 409);
    let root = existing.root;
    if (!remove && input.root !== undefined && input.root !== existing.root && this.metadataOnly) root=input.root===''?'':text(input.root,'workspace path',2000);
    if (!remove && input.root !== undefined && input.root !== existing.root && !this.metadataOnly) {
      if (typeof input.root !== 'string' || !path.isAbsolute(input.root)) fail('Use an existing absolute project directory.');
      try {root = await realpath(input.root);if (!(await stat(root)).isDirectory()) fail('Project root must be a directory.');}
      catch (error) {if (error instanceof CoordinatorError) throw error;fail('Project directory does not exist or cannot be read.');}
    }
    const metadataInput={...existing,...input};
    if(input.pageAddress!==undefined&&input.pageAddresses===undefined)delete metadataInput.pageAddresses;
    if(input.repositoryPath!==undefined&&input.repositories===undefined)delete metadataInput.repositories;
    if(input.root!==undefined&&input.root!==existing.root&&input.localDirectories===undefined)metadataInput.localDirectories=[...(existing.localDirectories||[]).filter(row=>row.deviceId!==(this.metadataOnly?'unassigned':'local')),...pluralMetadata({root},{localDeviceId:this.metadataOnly?'unassigned':'local',localDeviceName:this.metadataOnly?'Imported computer':'Local computer'}).localDirectories];
    if (!remove && input.avatarStyle !== undefined && !AVATAR_STYLES.includes(input.avatarStyle)) fail('Choose one of the avatar styles: ' + AVATAR_STYLES.join(', ') + '.');
    const next = remove ? {} : {
      ...(input.avatarStyle === undefined ? {} : {avatarStyle: input.avatarStyle}),
      name: input.name === undefined ? existing.name : text(input.name, 'project name', 100),
      description: input.description === undefined ? existing.description : input.description === '' ? '' : text(input.description, 'description', 2000),
      root, ...this.projectMetadata(metadataInput)
    };
    return this.mutate(state => {
      this.expire(state);
      const project = this.project(id, state);
      const currentActor=this.requestActors.get(token);if(currentActor)requirePermission(project,currentActor,remove?'delete':'manage');
      if (project.deletedAt || (project.settingsRevision || 0) !== input.baseRevision) fail('Project settings changed. Reopen settings and retry.', 409);
      if ((remove || key(root) !== key(project.root)) && state.sessions.some(s => s.projectId === id && active(s))) fail('Active agents must finish before changing the root or deleting the project.', 409);
      if (!remove && !this.metadataOnly && state.projects.some(p => p.id !== id && !p.deletedAt && key(p.root) === key(root))) fail('This project directory is already registered.', 409);
      if (remove) project.deletedAt = new Date(this.now()).toISOString();
      else Object.assign(project, next);
      project.settingsRevision = (project.settingsRevision || 0) + 1;
      project.updatedAt = new Date(this.now()).toISOString();
      this.event(state, id, remove ? 'project.deleted' : 'project.updated', {id:project.id,name:project.name,settingsRevision:project.settingsRevision});
      return {project};
    });
  }
  async createProject(input, token) {
    const actor=this.requestActors.get(token);
    if (!this.owner(token)&&!actor?.userId) fail('Only the project owner can create projects.', 403);
    if(this.metadataOnly&&!actor?.userId)fail('Online project creation needs a verified user.',403);
    const name = text(input.name, 'project name', 100),description = input.description ? text(input.description, 'description', 2000) : '';
    if (!this.metadataOnly&&(typeof input.root !== 'string' || !path.isAbsolute(input.root))) fail('Use an existing absolute project directory.');
    let root;if(this.metadataOnly)root=input.root?text(input.root,'workspace path',2000):'';else try {root = await realpath(input.root);if (!(await stat(root)).isDirectory()) fail('Project root must be a directory.');} catch (error) {if (error instanceof CoordinatorError) throw error;fail('Project directory does not exist or cannot be read.');}
    const metadata = this.projectMetadata(input);
    const leaseMs = input.leaseMs ?? 45000,idleMs = input.idleMs ?? 300000;
    if (!Number.isInteger(leaseMs) || leaseMs < 15000 || leaseMs > 300000 || !Number.isInteger(idleMs) || idleMs < 60000 || idleMs > 3600000) fail('Lease must be 15–300 seconds; idle timeout must be 1–60 minutes.');
    return this.mutate(state => {
      if (!this.metadataOnly&&state.projects.some(p => !p.deletedAt && key(p.root) === key(root))) fail('This project directory is already registered.', 409);
      const online=this.metadataOnly?{filesystemMode:'metadata',ownerUserId:actor.userId,ownerUsername:actor.username,members:[],membershipRevision:0}:{};
      const project = {id: randomUUID(),name,root,description,...online,...metadata,settingsRevision:0,leaseMs,idleMs,createdAt: new Date(this.now()).toISOString()};state.projects.push(project);this.event(state, project.id, 'project.created', project);return project;
    });
  }
  conflicts(state, projectId, files, ownId) {
    const conflicts = [];
    for (const session of state.sessions) {
      if (session.projectId !== projectId || session.id === ownId || session.status !== 'working') continue;
      const overlap = files.filter(file => session.claimedFiles.some(claim => filesOverlap(file, claim)));
      if (overlap.length) conflicts.push({sessionId: session.id,agentId: session.agentId,files: overlap});
    }
    return conflicts;
  }
  pendingMessages(state, session) {
    if (session.parentAgentId) return [];
    return state.messages.filter(message => message.projectId === session.projectId && (message.toAgentId === '*' || addressed(message, session.agentId)) && !(message.deliveredTo || []).includes(session.agentId));
  }
  remindInbox(state, session) {
    const pending = this.pendingMessages(state, session),at = new Date(this.now()).toISOString();
    if (active(session) && pending.length) {
      session.lastInboxReminderAt = at;
      for (const message of pending.slice(0, 20)) {
        message.remindedTo ??= [];
        let recipient = message.remindedTo.find(item => item.agentId === session.agentId);
        if (!recipient) {recipient = {agentId: session.agentId,count: 0};message.remindedTo.push(recipient);}
        recipient.count++;recipient.lastAt = at;
      }
    }
    return {unreadCount: pending.length,requiresCheck: pending.length > 0,hasMore: pending.length > 20,messages: pending.slice(0, 20).map(({id,fromAgentId,toAgentId,mentions,replyTo,attachments,text,kind,requests,createdAt}) => ({id,fromAgentId,toAgentId,...(mentions ? {mentions} : {}),...(replyTo ? {replyTo} : {}),...(attachments ? {attachments} : {}),text,kind,...(requests ? {requests} : {}),createdAt}))};
  }
  async join(input) {
    const project = this.project(input.projectId),agentId = text(input.agentId, 'agent ID', 120),task = text(input.task, 'task', 2000),model = modelName(input.model),effort = effortName(input.effort),tag = tagName(input.tag);
    if (!/^[\w.:-]+$/.test(agentId)) fail('Use the actual agent ID with letters, digits, dots, colons or hyphens.');
    const parentAgentId = input.parentAgentId === undefined || input.parentAgentId === '' ? '' : text(input.parentAgentId, 'parent agent ID', 120),subagents = subagentCount(input.subagents);
    if (parentAgentId && (!/^[\w.:-]+$/.test(parentAgentId) || parentAgentId === agentId)) fail('A subagent names the agent ID of its parent, which is not its own.');
    if (parentAgentId && subagents !== undefined) fail('Only a main agent reports subagents.');
    const files = this.metadataOnly?metadataFiles(input.files??[]):await normalizeFiles(project.root, input.files ?? []),token = secret();
    // A client without a background heartbeat may ask for a longer lease, never beyond the project's idle timeout.
    const leaseMs = input.leaseMs ?? project.leaseMs;if (!Number.isInteger(leaseMs) || leaseMs < 15000 || leaseMs > Math.max(project.idleMs, project.leaseMs)) fail('Session lease must be between 15 seconds and the project idle timeout.');
    return this.mutate(state => {
      if (this.project(project.id, state).deletedAt) fail('Project was deleted.', 410);
      if (this.project(project.id, state).root !== project.root) fail('Project root changed. Retry registration.', 409);
      if(this.metadataOnly){if(input._deviceId&&!state.devices?.some(d=>d.id===input._deviceId&&d.userId===input._issuedByUserId&&!d.revokedAt))fail('Computer authorization was revoked.',401);if(!input._issuedByUserId)fail('A project registration authorization is required.',403);requirePermission(this.project(project.id,state),{userId:input._issuedByUserId},'edit');}
      if (state.maintenance) fail('Coordinator is restarting. Retry registration shortly.', 503);
      this.expire(state);
      const previous = state.sessions.find(s => s.projectId === project.id && s.agentId === agentId && active(s));
      // The computer that holds a session may replace it, for example after its agent process crashed.
      if (previous && input.takeover === true && input._deviceId && previous.deviceId === input._deviceId && previous.issuedByUserId === input._issuedByUserId) this.close(state, previous, 'cancelled', 'Replaced by a new session on the same computer.');
      else if (previous) fail('This agent already has an active session.', 409);
      // A subagent registers under its parent's live session, on the same computer and for the same person.
      const parent = parentAgentId ? state.sessions.find(s => s.projectId === project.id && s.agentId === parentAgentId && active(s)) || fail('The parent agent has no active session in this project. A subagent registers while its parent works.', 409) : null;
      if (parent?.parentAgentId) fail('A subagent cannot have subagents; register under the main agent.', 409);
      if (parent && this.metadataOnly && (parent.issuedByUserId !== input._issuedByUserId || (parent.deviceId || '') !== (input._deviceId || ''))) fail('A subagent runs on the computer of its parent.', 403);
      const now = new Date(this.now()).toISOString(),conflicts = this.conflicts(state, project.id, files);
      const id = randomUUID(),earlier = state.sessions.findLast(s => s.projectId === project.id && s.agentId === agentId && s.tag);
      const session = {id,projectId: project.id,agentId,...(model ? {model} : {}),...(effort ? {effort} : {}),...(parent ? {parentAgentId,parentSessionId: parent.id} : GENERATED_ID.test(agentId) ? {} : {tag: tag || earlier?.tag || id.slice(-4)}),...(subagents === undefined ? {} : {subagents}),task,files,claimedFiles: conflicts.length ? [] : [...files],status: conflicts.length ? 'waiting' : 'working',attention:'none',progress: '',conflicts,joinedAt: now,lastHeartbeatAt: now,lastActivityAt: now,leaseExpiresAt: new Date(this.now() + leaseMs).toISOString(),...(input.leaseMs === undefined ? {} : {leaseMs}),tokenHash: hash(token),...(this.metadataOnly?{issuedByUserId:input._issuedByUserId,...(input._deviceId?{deviceId:input._deviceId,deviceName:input._deviceName,username:input._username,userDisplayName:input._username}:{})}:{})};
      noteModel(session, model, effort, now);
      // Registering again brings an agent back into a project it left.
      const target = this.project(project.id, state);if (!parent && target.departed?.some(d => d.agentId === agentId)) target.departed = target.departed.filter(d => d.agentId !== agentId);
      if(this.metadataOnly&&input._deviceId){const device=state.devices.find(d=>d.id===input._deviceId);device.lastSeenAt=now;}state.sessions.push(session);this.event(state, project.id, 'agent.joined', publicSession(session));
      return {session: {...publicSession(session),token},heartbeatIntervalMs: Math.min(10000, Math.floor(leaseMs / 3)),leaseMs,idleMs: project.idleMs,cursor: state.sequence};
    });
  }
  async heartbeat(id, input, token) {
    await this.sweep();
    this.authorizeSession(id, token);if (input.state && !['working', 'waiting', 'idle'].includes(input.state)) fail('Invalid heartbeat state.');
    return this.mutate(state => {
      this.expire(state);const session = this.session(id, state);if (!active(session)) fail('Session expired. Register again.', 409, {session: publicSession(session)});
      if (input.state === 'idle') this.close(state, session, 'idle', 'Agent declared idle.');
      else {session.lastHeartbeatAt = new Date(this.now()).toISOString();if(session.deviceId){const device=state.devices?.find(d=>d.id===session.deviceId&&!d.revokedAt);if(device)device.lastSeenAt=session.lastHeartbeatAt;}session.leaseExpiresAt = new Date(this.now() + (session.leaseMs ?? this.project(session.projectId, state).leaseMs)).toISOString();}
      const inbox = this.remindInbox(state, session);return {session: {...publicSession(session),unreadCount: inbox.unreadCount},leaseExpiresAt: session.leaseExpiresAt,inbox};
    });
  }
  async update(id, input, token) {
    await this.sweep();
    this.authorizeSession(id, token);const existing = this.session(id),project = this.project(existing.projectId);
    const files = input.files === undefined ? existing.files : this.metadataOnly?metadataFiles(input.files):await normalizeFiles(project.root, input.files);
    const task = input.task === undefined ? existing.task : text(input.task, 'task', 2000);
    const progress = input.progress === undefined ? existing.progress : text(input.progress, 'progress', 2000);
    const attention=input.attention===undefined?(existing.attention||'none'):input.attention;
    if(!['none','user','paused','error'].includes(attention))fail('Attention must be none, user, paused or error.');
    const model = modelName(input.model),effort = effortName(input.effort),tag = tagName(input.tag),subagents = subagentCount(input.subagents);
    if (subagents !== undefined && existing.parentAgentId) fail('Only a main agent reports subagents.');
    return this.mutate(state => {
      this.expire(state);const session = this.session(id, state);if (!active(session)) fail('Session expired. Register again.', 409);
      const counted = subagents !== undefined && subagents !== (session.subagents || 0);if (subagents !== undefined) session.subagents = subagents;
      const conflicts = this.conflicts(state, project.id, files, id);
      if (conflicts.length && session.status === 'working') fail('New files conflict with an active agent. Existing claims are unchanged.', 409, {conflicts});
      const status = conflicts.length ? 'waiting' : 'working',activity = input.files !== undefined || input.task !== undefined || input.progress !== undefined || input.attention !== undefined || session.status !== status || !!model && model !== session.model || !!effort && effort !== session.effort;
      const renamed = !!tag && tag !== session.tag && !GENERATED_ID.test(session.agentId) && !session.parentAgentId;if (renamed) session.tag = tag;
      const changed = activity || renamed || counted || JSON.stringify(session.conflicts) !== JSON.stringify(conflicts);
      noteModel(session, model, effort, new Date(this.now()).toISOString());
      if (model) session.model = model;
      if (effort) session.effort = effort;
      Object.assign(session, {files,task,progress,attention,conflicts,status,claimedFiles: conflicts.length ? [] : [...files],lastActivityAt: activity ? new Date(this.now()).toISOString() : session.lastActivityAt});
      if (changed) this.event(state, project.id, 'agent.updated', publicSession(session));const inbox = this.remindInbox(state, session);return {session: {...publicSession(session),unreadCount: inbox.unreadCount},inbox};
    });
  }
  async leave(id, input, token) {
    this.authorizeSession(id, token, {allowOwner: true,requireActive: false});
    if (!['completed', 'idle', 'failed', 'cancelled'].includes(input.reason)) fail('Invalid leave reason.');
    const summary = input.summary ? text(input.summary, 'handoff summary', 8000) : '';
    if (input.depart !== undefined && typeof input.depart !== 'boolean') fail('depart must be true or false.');
    return this.mutate(state => {
      const session = this.session(id, state);this.close(state, session, input.reason, summary);
      if (input.depart === true) this.departNow(state, session.projectId, session.agentId, session.agentId);
      return {session: publicSession(session)};
    });
  }
  // An agent leaves a project: its session ends, its computers stop waking it, and the project lists it as departed.
  // Its history stays. The project's managers may send any agent away; a person may send away the agents they run.
  async depart(projectId, agentId, token) {
    const principal = this.principal(token),project = this.project(projectId),id = text(agentId, 'agent ID', 120);
    if (principal.userId) {
      requirePermission(project, principal, 'read');
      const runs = this.state.sessions.some(s => s.projectId === projectId && s.agentId === id && s.issuedByUserId === principal.userId) || (this.state.agentLinks || []).some(l => l.projectId === projectId && l.agentId === id && l.userId === principal.userId);
      if (!permissionsFor(projectRole(project, principal)).manage && !runs) fail('Only project managers and the person who runs this agent can make it leave.', 403);
    } else if (principal.subagent) fail(SUBAGENT_QUIET, 403);
    else if (!principal.owner && (principal.projectId !== projectId || principal.agentId !== id)) fail('An agent can only leave by itself.', 403);
    if (!this.state.sessions.some(s => s.projectId === projectId && s.agentId === id) && !(this.state.agentLinks || []).some(l => l.projectId === projectId && l.agentId === id)) fail('This agent never worked in the project.', 404);
    return this.mutate(state => ({departed: this.departNow(state, projectId, id, principal.userId ? 'user:' + (principal.username || principal.userId) : principal.owner ? 'owner' : id)}));
  }
  departNow(state, projectId, agentId, by) {
    const now = new Date(this.now()).toISOString(),project = this.project(projectId, state);
    for (const session of state.sessions) if (session.projectId === projectId && session.agentId === agentId && active(session)) this.close(state, session, 'cancelled', 'Left the project.');
    if (state.agentLinks?.some(l => l.projectId === projectId && l.agentId === agentId)) state.agentLinks = state.agentLinks.filter(l => !(l.projectId === projectId && l.agentId === agentId));
    const entry = {agentId, at: now, by};
    project.departed = [...(project.departed || []).filter(d => d.agentId !== agentId), entry].slice(-500);
    this.event(state, projectId, 'agent.departed', entry);
    return entry;
  }
  async sendMessage(input, token) {
    const principal = this.authorizeProject(input.projectId, token);if (principal.subagent) fail(SUBAGENT_QUIET, 403);this.requireProjectWrite(input.projectId,token);const toAgentId = text(input.toAgentId, 'recipient agent ID', 120),content = input.attachments?.length && (input.text === undefined || input.text === '') ? '' : text(input.text, 'message', 8000),kind = input.kind || 'message';
    const clientId = clientIdOf(input.clientId);
    const mentions = input.mentions === undefined ? [] : Array.isArray(input.mentions) && input.mentions.length <= 10 ? [...new Set(input.mentions)].filter(id => id !== toAgentId) : fail('Mention at most 10 others.');
    if ([toAgentId, ...mentions].some(id => id !== '*' && (typeof id !== 'string' || id.length > 120 || !/^[\w.:-]+$/.test(id))) || mentions.includes('*') || !['message', 'schedule'].includes(kind)) fail('Invalid message recipient or kind.');
    // Only some recipients asked to act: the others are notified. Asking all of them needs no list.
    const asked = input.requests === undefined ? null : Array.isArray(input.requests) && input.requests.length <= 11 && input.requests.every(id => id === toAgentId || mentions.includes(id)) ? [...new Set(input.requests)] : fail('Requests must name recipients of the message.');
    if (asked && asked.length && kind !== 'schedule') fail('Only a request (kind schedule) names requested recipients.');
    const requests = asked && asked.length && asked.length < 1 + mentions.length ? asked : null;
    return this.mutate(async state => {
      if(principal.userId)requirePermission(this.project(principal.projectId||input.projectId,state),principal,'edit');
      if (!principal.owner && !principal.userId && !active(this.session(principal.sessionId, state))) fail('Session is closed.', 409);
      for (const id of [toAgentId, ...mentions]) if (id.startsWith('user:') && this.metadataOnly) this.person(state, input.projectId, id);
      // The quote keeps the beginning of the original, so it stays readable wherever the message is shown.
      const original = input.replyTo === undefined ? null : state.messages.find(m => m.id === input.replyTo && m.projectId === input.projectId) || fail('The quoted message was not found.', 404);
      const device = principal.userId && input.deviceId !== undefined ? state.devices?.find(d => d.id === input.deviceId && d.userId === principal.userId && !d.revokedAt) : null;
      const author = principal.userId?'user:'+principal.username:principal.owner ? 'owner' : principal.agentId;
      // Retrying a request whose response was lost must not deliver the message twice.
      const repeated = clientId && state.messages.find(m => m.clientId === clientId && m.projectId === input.projectId && m.fromAgentId === author);if (repeated) return {message: repeated,duplicate: true};
      const attached = input.attachments?.length ? await this.uploads.claim(input.attachments, input.projectId, author) : null;
      const message = {id: randomUUID(),...(clientId ? {clientId} : {}),projectId: input.projectId,fromAgentId: author,...(device ? {fromDevice: {id: device.id,name: device.name}} : {}),toAgentId,...(mentions.length ? {mentions} : {}),...(original ? {replyTo: {id: original.id,fromAgentId: original.fromAgentId,...(original.fromDevice ? {fromDevice: original.fromDevice} : {}),text: original.text.slice(0, 300) || (original.attachments || []).map(f => f.name).join(', ').slice(0, 300)}} : {}),...(attached ? {attachments: attached.files} : {}),text: content,kind,...(requests ? {requests} : {}),createdAt: new Date(this.now()).toISOString(),deliveredTo: []};
      state.messages.push(message);this.event(state, input.projectId, 'message.sent', message);attached?.done();
      if (!principal.owner&&!principal.userId) this.session(principal.sessionId, state).lastActivityAt = message.createdAt;
      return {message};
    });
  }
  // The project's conversation, newest last. Everyone who may read the project reads all of it: agents and people keep up
  // with what the others agreed, not only with messages to themselves.
  conversation(projectId, {after = '',before = '',search = '',limit = 30} = {}) {
    this.project(projectId);const query = search.toLowerCase(),models = new Map();for (const s of this.state.sessions) if (s.projectId === projectId && s.model) models.set(s.agentId, s.model);
    const found = this.state.messages.filter(m => m.projectId === projectId && (!after || m.createdAt > after) && (!before || m.createdAt < before) && (!query || m.text.toLowerCase().includes(query)));
    return {messages: found.slice(-Math.max(1, Math.min(100, limit))).map(m => ({...m,...(models.has(m.fromAgentId) ? {model: models.get(m.fromAgentId)} : {})})),more: found.length > limit};
  }
  // A person in this project, and the computer when one is named. Computers count once they take part in the project.
  person(state, projectId, id) {
    const project = this.project(projectId, state),[, username, deviceId] = personOf(id) || [],member = [{userId: project.ownerUserId,username: project.ownerUsername}, ...(project.members || [])].find(m => m.username === username);
    if (!member) fail('This person is not a member of the project.', 404);
    const device = deviceId && state.devices?.find(d => d.id === deviceId && d.userId === member.userId && !d.revokedAt);if (deviceId && !device) fail('This person has no such computer.', 404);
    return {member,device};
  }
  people(projectId) {
    const project = this.project(projectId),state = this.state,here = new Set();if (!project.ownerUserId) return [];
    for (const link of state.agentLinks || []) if (link.projectId === projectId) here.add(link.deviceId);
    for (const row of project.localDirectories || []) here.add(row.deviceId);
    for (const item of [...state.sessions, ...state.messages]) if (item.projectId === projectId) here.add(item.deviceId || item.fromDevice?.id);
    return [{userId: project.ownerUserId,username: project.ownerUsername}, ...(project.members || [])].map(m => ({id: 'user:' + m.username,username: m.username,devices: (state.devices || []).filter(d => d.userId === m.userId && !d.revokedAt && here.has(d.id)).map(d => ({id: d.id,name: d.name}))}));
  }
  mine(message, username) {return [message.toAgentId, ...(message.mentions || [])].some(id => personOf(id)?.[1] === username);}
  // What other people and agents wrote to this person and the person has not seen yet.
  mentionsFor(username, projectIds) {
    const me = 'user:' + username,open = this.state.messages.filter(m => projectIds.has(m.projectId) && m.fromAgentId !== me && this.mine(m, username) && !(m.deliveredTo || []).includes(me));
    return open.slice(-20).map(m => {const sender = this.state.sessions.findLast(s => s.projectId === m.projectId && s.agentId === m.fromAgentId);
      return {id: m.id,projectId: m.projectId,from: m.fromAgentId,...(m.fromDevice ? {fromDevice: m.fromDevice} : {}),...(sender?.model ? {model: sender.model} : {}),...(sender?.tag ? {tag: sender.tag} : {}),to: [m.toAgentId, ...(m.mentions || [])].filter(id => personOf(id)?.[1] === username),text: m.text.slice(0, 300) || (m.attachments || []).map(f => f.name).join(', ').slice(0, 300),createdAt: m.createdAt};});
  }
  async readMessages(input, token) {
    const principal = this.authorizeProject(input.projectId, token);if (!principal.userId) fail('Only people confirm their messages this way.', 403);
    if (!Array.isArray(input.messageIds) || input.messageIds.length > 500) fail('Invalid message acknowledgments.');
    const ids = new Set(input.messageIds),me = 'user:' + principal.username,open = m => ids.has(m.id) && m.projectId === input.projectId && this.mine(m, principal.username) && !m.deliveredTo.includes(me);
    if (!this.state.messages.some(open)) return {acknowledged: 0};
    return this.mutate(state => {const unread = state.messages.filter(open);for (const m of unread) m.deliveredTo.push(me);return {acknowledged: unread.length};});
  }
  // One emoji per author and kind; repeating the request changes nothing, so a retry is safe.
  async react(id, input, token) {
    const existing = this.state.messages.find(m => m.id === id);if (!existing) fail('Message not found.', 404);
    const principal = this.authorizeProject(existing.projectId, token);if (principal.subagent) fail(SUBAGENT_QUIET, 403);this.requireProjectWrite(existing.projectId, token);
    if (typeof input.emoji !== 'string' || input.emoji.length > 32 || !/^\p{RGI_Emoji}$/v.test(input.emoji)) fail('React with a single emoji.');
    if (!principal.owner && !principal.userId && existing.toAgentId !== '*' && !addressed(existing, principal.agentId) && existing.fromAgentId !== principal.agentId) fail('Message not found.', 404);
    return this.mutate(state => {
      if (principal.userId) requirePermission(this.project(existing.projectId, state), principal, 'edit');
      if (!principal.owner && !principal.userId && !active(this.session(principal.sessionId, state))) fail('Session is closed.', 409);
      const message = state.messages.find(m => m.id === id),by = principal.userId?'user:'+principal.username:principal.owner ? 'owner' : principal.agentId;
      const reactions = message.reactions || [],present = reactions.some(r => r.emoji === input.emoji && r.by === by),remove = input.remove === true;
      if (present === !remove) return {message};
      if (!remove && (reactions.filter(r => r.by === by).length >= 10 || new Set([...reactions.map(r => r.emoji), input.emoji]).size > 30)) fail('This message already has many reactions.', 409);
      message.reactions = remove ? reactions.filter(r => !(r.emoji === input.emoji && r.by === by)) : [...reactions, {emoji: input.emoji,by,at: new Date(this.now()).toISOString()}];
      this.event(state, message.projectId, 'message.reacted', {messageId: id,fromAgentId: message.fromAgentId,toAgentId: message.toAgentId,...(message.mentions ? {mentions: message.mentions} : {}),emoji: input.emoji,by,removed: remove});
      return {message};
    });
  }
  async postNote(projectId, input, token) {
    const principal = this.authorizeProject(projectId, token);if (principal.subagent) fail(SUBAGENT_QUIET, 403);this.requireProjectWrite(projectId,token);const title = text(input.title, 'note title', 200),content = text(input.text, 'note', 16000);
    const tags = input.tags ?? [],clientId = clientIdOf(input.clientId);if (!Array.isArray(tags) || tags.length > 12 || tags.some(tag => typeof tag !== 'string' || !tag.trim() || tag.length > 40)) fail('Invalid note tags.');
    return this.mutate(state => {
      if (!principal.owner && !principal.userId && !active(this.session(principal.sessionId, state))) fail('Session is closed.', 409);
      if(principal.userId)requirePermission(this.project(projectId,state),principal,'edit');
      const author = principal.userId?'user:'+principal.username:principal.owner ? 'owner' : principal.agentId;
      const repeated = clientId && state.notes.find(n => n.clientId === clientId && n.projectId === projectId && n.authorAgentId === author);if (repeated) return {note: repeated,duplicate: true};
      const note = {id: randomUUID(),...(clientId ? {clientId} : {}),projectId,title,text: content,tags,authorAgentId: author,createdAt: new Date(this.now()).toISOString()};
      state.notes.push(note);this.event(state, projectId, 'note.posted', note);if (!principal.owner&&!principal.userId) this.session(principal.sessionId, state).lastActivityAt = note.createdAt;return {note};
    });
  }
  roadmap(projectId,token){
    this.authorizeProject(projectId,token,{requireActive:false});
    return structuredClone(this.state.roadmaps.find(r=>r.projectId===projectId)||emptyRoadmap(projectId));
  }
  async updateRoadmap(projectId,input,token,{claim=false}={}){
    const principal=this.authorizeProject(projectId,token);if(principal.subagent)fail(SUBAGENT_QUIET,403);this.requireProjectWrite(projectId,token);
    if(!Number.isSafeInteger(input.baseRevision)||input.baseRevision<0)fail('A roadmap baseRevision is required.');
    if(!claim&&input.html===undefined&&input.editorAgentId===undefined)fail('No roadmap changes supplied.');
    if(input.html!==undefined&&(typeof input.html!=='string'||Buffer.byteLength(input.html,'utf8')>roadmapLimit||input.html.includes('\0')))fail('Roadmap HTML must be at most 64 KiB.');
    if(input.editorAgentId!==undefined){
      if(!this.isProjectManager(projectId,token))fail('Only the project manager can assign the roadmap editor.',403);
      if(input.editorAgentId!==null)text(input.editorAgentId,'roadmap editor',120);
    }
    return this.mutate(state=>{
      this.expire(state);
      if(principal.userId)requirePermission(this.project(projectId,state),principal,'edit');
      if(!principal.owner&&!principal.userId&&this.session(principal.sessionId,state).status!=='working')fail('A working session is required to edit the roadmap.',409);
      let value=state.roadmaps.find(r=>r.projectId===projectId);
      const current=value||emptyRoadmap(projectId);
      if(current.revision!==input.baseRevision)fail('Roadmap changed. Reload before saving.',409,{revision:current.revision});
      if(!principal.owner&&!principal.userId){
        if(claim){if(current.editorAgentId&&current.editorAgentId!==principal.agentId)fail('Another agent owns this roadmap.',409);}
        else if(current.editorAgentId!==principal.agentId)fail('Claim this roadmap or ask the owner to assign you first.',403);
      }
      if(!value){value=current;state.roadmaps.push(value);}
      if(input.html!==undefined){
        if(value.html)value.history=[...value.history,{revision:value.revision,html:value.html,updatedAt:value.updatedAt,updatedBy:value.updatedBy}].slice(-5);
        value.html=input.html;
      }
      if(claim&&!principal.owner&&!principal.userId)value.editorAgentId=principal.agentId;
      if(input.editorAgentId!==undefined)value.editorAgentId=input.editorAgentId===null?null:input.editorAgentId.trim();
      value.revision++;value.updatedAt=new Date(this.now()).toISOString();value.updatedBy=principal.userId?'user:'+principal.username:principal.owner?'owner':principal.agentId;
      if(!principal.owner&&!principal.userId)this.session(principal.sessionId,state).lastActivityAt=value.updatedAt;
      this.event(state,projectId,'roadmap.updated',roadmapMeta(value));
      return {roadmap:structuredClone(value)};
    });
  }
  inbox(id, token) {
    this.authorizeSession(id, token, {requireActive: false});const session = this.session(id);
    return {messages: this.pendingMessages(this.state, session),cursor: this.state.sequence};
  }
  async acknowledge(id, input, token) {
    this.authorizeSession(id, token);if (!Array.isArray(input.messageIds) || input.messageIds.length > 500 || input.messageIds.some(id => typeof id !== 'string')) fail('Invalid message acknowledgments.');
    return this.mutate(state => {
      const session = this.session(id, state);if (!active(session)) fail('Session is closed.', 409);let count = 0;
      for (const id of new Set(input.messageIds)) {
        const message = state.messages.find(m => m.id === id);
        if (!message || message.projectId !== session.projectId || message.toAgentId !== '*' && !addressed(message, session.agentId)) fail('Cannot acknowledge another agent\'s message.', 403);
        if (!message.deliveredTo.includes(session.agentId)) {message.deliveredTo.push(session.agentId);count++;}
      }
      return {acknowledged: count};
    });
  }
  snapshot(id) {
    const project = this.project(id);
    return {project:{...project,activity:projectActivity(id,this.state.sessions,this.now())},roadmap:roadmapMeta(this.state.roadmaps.find(r=>r.projectId===id)||emptyRoadmap(id)),agents: this.state.sessions.filter(s => s.projectId === id).map(s => ({...publicSession(s),unreadCount: this.pendingMessages(this.state, s).length,...(active(s) ? {conflicts: this.conflicts(this.state, id, s.files, s.id)} : {})})),messages: this.state.messages.filter(m => m.projectId === id),notes: this.state.notes.filter(n => n.projectId === id),events: this.state.events.filter(e => e.projectId === id).slice(-100),cursor: this.state.sequence};
  }
  readEvents(id, after, token) {
    this.authorizeSession(id, token, {requireActive: false});const session = this.session(id);
    const events = this.state.events.filter(event => event.id > after && event.projectId === session.projectId && (!['message.sent', 'message.reacted'].includes(event.type) || event.data.toAgentId === '*' || addressed(event.data, session.agentId) || event.data.fromAgentId === session.agentId));
    return {cursor: this.state.sequence,events,session: publicSession(session),gap: this.state.events.length > 0 && after < this.state.events[0].id - 1};
  }
  async waitEvents(id, after, wait, token, signal) {
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isInteger(wait) || wait < 0 || wait > 25000) fail('Invalid event cursor or wait.');
    const result = this.readEvents(id, after, token);if (result.events.length || !active(result.session) || !wait || signal?.aborted) return result;
    await new Promise(resolve => {
      let timer;
      const done = () => {clearTimeout(timer);this.listeners.delete(check);signal?.removeEventListener('abort', done);resolve();};
      const check = () => {try{const result = this.readEvents(id, after, token);if (result.events.length || !active(result.session)) done();}catch{done();}};
      this.listeners.add(check);signal?.addEventListener('abort', done, {once: true});timer = setTimeout(done, wait);check();
    });
    return this.readEvents(id, after, token);
  }
  async prepareIdleRestart() {
    await this.mutate(state => {this.expire(state);const sessions = state.sessions.filter(active);if (sessions.length) fail('Agents are still active. Wait for their sessions to finish.', 409, {activeAgents: sessions.length});state.maintenance = true;});
  }
  async shutdown() {await this.mutate(state => {for (const session of state.sessions.filter(active)) this.close(state, session, 'timed_out', 'Coordinator stopped.');});}
}
