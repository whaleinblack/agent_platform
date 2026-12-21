// Device-level synchronisation for paired computers: one event stream per computer, offline inboxes for the agents
// that run on it, Git workspace reports and idempotent delivery. A device credential never becomes a browser account:
// it reads what its owner may read and only writes facts about its own computer.
import {permissionsFor,projectRole,requirePermission} from './project-access.mjs';
const fail=(message,status=400,code='INVALID_DEVICE_SYNC')=>{throw Object.assign(Error(message),{status,details:{code}});};
const str=(value,label,max)=>{if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x1f\x7f]/.test(value))fail('Invalid '+label+'.');return value.trim();};
const optional=(value,label,max)=>value===undefined||value===null||value===''?null:str(value,label,max);
const count=(value,label)=>{if(value===undefined||value===null)return null;if(!Number.isSafeInteger(value)||value<0)fail('Invalid '+label+'.');return value;};
const commit=(value,label)=>{if(value===undefined||value===null||value==='')return null;if(typeof value!=='string'||!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value))fail('Invalid '+label+'.');return value;};
const agentOf=value=>{const id=str(value,'agent ID',120);if(!/^[\w.:-]+$/.test(id))fail('Invalid agent ID.');return id;};
const RUNTIMES=['claude','codex','antigravity','deepseek','copilot','cursor','devin','gemini','qwen','kiro','factory','opencode','other'],WAKES=['none','notify','command'];
const ONLINE_MS=90_000,live=s=>s.status==='working'||s.status==='waiting';

// Repository addresses are shown to every member, so credentials embedded in a remote URL must never be stored.
export function safeRemote(value){
 const text=optional(value,'repository address',2000);if(!text)return null;
 if(!/^[a-z][a-z0-9+.-]*:\/\//i.test(text))return text;
 let url;try{url=new URL(text);}catch{fail('Invalid repository address.');}
 url.password='';if(/^https?:$/.test(url.protocol))url.username='';url.search='';url.hash='';return url.href;
}
function reportOf(input){
 const files=input.changedFiles??[];if(!Array.isArray(files)||files.length>200)fail('Report at most 200 changed files.');
 const at=input.fetchedAt===undefined||input.fetchedAt===null?null:new Date(input.fetchedAt);if(at&&!Number.isFinite(at.getTime()))fail('Invalid fetch time.');
 return {remote:safeRemote(input.remote),branch:optional(input.branch,'branch',500),head:commit(input.head,'commit'),upstream:optional(input.upstream,'upstream',500),
  upstreamHead:commit(input.upstreamHead,'upstream commit'),ahead:count(input.ahead,'ahead count'),behind:count(input.behind,'behind count'),changed:count(input.changed,'changed count')??files.length,
  changedFiles:files.map(file=>str(file,'changed file',1000)),fetchedAt:at&&at.toISOString(),error:optional(input.error,'workspace error',500)};
}
const material=w=>JSON.stringify([w.remote,w.branch,w.head,w.upstreamHead,w.ahead,w.behind,w.changed>0,w.error]);
// Usage of the coding clients on a computer, as its local service reads it: percentages and reset times per window.
// The account name is shown to the owner only; with share, agents in the owner's projects see the rest.
const QUOTA_PROVIDERS=['claude','codex','gemini','antigravity','qwen','kimi','deepseek','grok','copilot','cursor'];
function quotaOf(input){
 const providers=input.providers??[];if(!Array.isArray(providers)||providers.length>10)fail('Report at most 10 providers.');
 if(input.share!==undefined&&typeof input.share!=='boolean')fail('share must be true or false.');
 return {share:input.share===true,providers:providers.map(p=>{
  if(!p||typeof p!=='object'||!QUOTA_PROVIDERS.includes(p.id))fail('Unknown quota provider.');
  const windows=p.windows??[];if(!Array.isArray(windows)||windows.length>6)fail('Report at most 6 windows.');
  // A prepaid balance (DeepSeek) or plain usage counts (Qwen Code) where a client has no percentage window.
  const balances=p.balances??[],totals=p.totals??[],money=v=>v===undefined?undefined:Number.isFinite(v)&&Math.abs(v)<1e9?v:fail('Invalid balance.'),count=v=>v===undefined?undefined:Number.isSafeInteger(v)&&v>=0?v:fail('Invalid usage count.');
  if(!Array.isArray(balances)||balances.length>4||!Array.isArray(totals)||totals.length>4)fail('Report at most 4 balances and 4 totals.');
  const at=value=>{if(value===undefined||value===null)return null;const date=new Date(value);if(typeof value!=='string'||!Number.isFinite(date.getTime()))fail('Invalid quota time.');return date.toISOString();};
  return {id:p.id,...(optional(p.plan,'plan',40)?{plan:optional(p.plan,'plan',40)}:{}),...(optional(p.account,'account',120)?{account:optional(p.account,'account',120)}:{}),...(optional(p.error,'quota error',60)?{error:optional(p.error,'quota error',60)}:{}),
   ...(at(p.observedAt)?{observedAt:at(p.observedAt)}:{}),checkedAt:at(p.checkedAt),windows:windows.map(w=>{if(!w||typeof w!=='object'||!Number.isFinite(w.usedPercent)||w.usedPercent<0||w.usedPercent>100)fail('Invalid quota window.');return {id:str(w.id,'window',20),usedPercent:w.usedPercent,...(at(w.resetsAt)?{resetsAt:at(w.resetsAt)}:{})};}),
   ...(balances.length?{balances:balances.map(b=>{if(!b||!/^[A-Z]{3}$/.test(b.currency))fail('Invalid balance.');return {currency:b.currency,total:money(b.total)??fail('Invalid balance.'),...(b.granted!==undefined?{granted:money(b.granted)}:{}),...(b.toppedUp!==undefined?{toppedUp:money(b.toppedUp)}:{})};})}:{}),
   ...(totals.length?{totals:totals.map(t=>({id:str(t?.id,'usage period',20),...(t.requests!==undefined?{requests:count(t.requests)}:{}),...(t.tokens!==undefined?{tokens:count(t.tokens)}:{})}))}:{})};
 })};
}
// Which client's usage belongs to an agent of a given runtime.
const QUOTA_OF_RUNTIME={claude:'claude',codex:'codex',gemini:'gemini',antigravity:'antigravity',qwen:'qwen',deepseek:'deepseek',copilot:'copilot',cursor:'cursor'};
const reported=p=>p.windows.length||p.balances?.length||p.totals?.length;

export class DeviceSync {
 constructor(online){this.online=online;this.c=online.coordinator;this.seen=new Map();}
 touch(device){this.seen.set(device.id,this.c.now());}
 isOnline(id){return this.c.now()-(this.seen.get(id)??-Infinity)<ONLINE_MS;}
 principal({device,user}){return {userId:user.id,username:user.username,deviceId:device.id};}
 readable(principal,state=this.c.state){return state.projects.filter(p=>!p.deletedAt&&permissionsFor(projectRole(p,principal)).read);}
 // Agents this account runs on this computer: current or past sessions, plus explicitly linked ones.
 agents(principal,projectId){
  const ids=new Set((this.c.state.agentLinks||[]).filter(l=>l.projectId===projectId&&l.deviceId===principal.deviceId).map(l=>l.agentId));
  for(const s of this.c.state.sessions)if(s.projectId===projectId&&s.deviceId===principal.deviceId)ids.add(s.agentId);
  return ids;
 }
 info(auth){
  const principal=this.principal(auth),{device,user}=auth;this.touch(device);
  return {device:{id:device.id,name:device.name},user:{id:user.id,username:user.username},cursor:this.c.state.sequence,projects:this.online.projects({userId:user.id}),
   links:(this.c.state.agentLinks||[]).filter(l=>l.deviceId===device.id&&this.readable(principal).some(p=>p.id===l.projectId)).map(l=>({...l}))};
 }
 read(principal,after){
  // Re-check access on every read: a removed member or revoked computer must not receive later events.
  const device=this.c.state.devices?.find(d=>d.id===principal.deviceId&&!d.revokedAt);if(!device)fail('Computer authorization was revoked. Log in again.',401,'DEVICE_REVOKED');
  const roles=new Map(this.readable(principal).map(p=>[p.id,permissionsFor(projectRole(p,principal)).manage])),agents=new Map();
  const visible=event=>{
   if(!roles.has(event.projectId))return false;
   if(!['message.sent','message.reacted'].includes(event.type)||roles.get(event.projectId)||event.data.toAgentId==='*')return true;
   if(!agents.has(event.projectId))agents.set(event.projectId,this.agents(principal,event.projectId));
   return [event.data.toAgentId,event.data.fromAgentId,...(event.data.mentions||[])].some(id=>agents.get(event.projectId).has(id));
  };
  const all=this.c.state.events;
  return {cursor:this.c.state.sequence,events:all.filter(e=>e.id>after&&visible(e)),gap:after>this.c.state.sequence||all.length>0&&after<all[0].id-1};
 }
 async events(auth,after,wait,signal){
  if(!Number.isSafeInteger(after)||after<0||!Number.isInteger(wait)||wait<0||wait>25000)fail('Invalid event cursor or wait.');
  const principal=this.principal(auth);this.touch(auth.device);
  const first=this.read(principal,after);if(first.events.length||first.gap||!wait||signal?.aborted)return first;
  await new Promise(resolve=>{
   let timer;const done=()=>{clearTimeout(timer);this.c.listeners.delete(check);signal?.removeEventListener('abort',done);resolve();};
   const check=()=>{try{if(this.read(principal,after).events.length)done();}catch{done();}};
   this.c.listeners.add(check);signal?.addEventListener('abort',done,{once:true});timer=setTimeout(done,wait);check();
  });
  if(!signal?.aborted)this.touch(auth.device);return this.read(principal,after);
 }
 // Unacknowledged messages for linked agents, including agents that are currently offline. Reading acknowledges nothing.
 inbox(auth){
  const principal=this.principal(auth),projects=new Set(this.readable(principal).map(p=>p.id));this.touch(auth.device);
  return {cursor:this.c.state.sequence,agents:(this.c.state.agentLinks||[]).filter(l=>l.deviceId===auth.device.id&&projects.has(l.projectId)).map(link=>{
   const pending=this.c.pendingMessages(this.c.state,link).filter(m=>m.fromAgentId!==link.agentId&&(m.toAgentId!=='*'||m.mentions?.includes(link.agentId)||m.createdAt>=link.linkedAt));
   return {projectId:link.projectId,agentId:link.agentId,active:this.c.state.sessions.some(s=>s.projectId===link.projectId&&s.agentId===link.agentId&&live(s)),unreadCount:pending.length,
    messages:pending.slice(-20).map(({id,fromAgentId,toAgentId,mentions,replyTo,attachments,text,kind,requests,createdAt})=>({id,fromAgentId,toAgentId,...(mentions?{mentions}:{}),...(replyTo?{replyTo}:{}),...(attachments?{attachments}:{}),text,kind,...(requests?{requests}:{}),createdAt}))};
  })};
 }
 async link(auth,input){
  const principal=this.principal(auth),projectId=str(input.projectId,'project ID',100),agentId=agentOf(input.agentId),runtime=input.runtime??'other',wake=input.wake??'none';
  if(!RUNTIMES.includes(runtime)||!WAKES.includes(wake))fail('Invalid agent runtime or wake mode.');
  requirePermission(this.c.project(projectId),principal,'edit');
  return this.c.mutate(state=>{
   requirePermission(this.c.project(projectId,state),principal,'edit');state.agentLinks??=[];
   const index=state.agentLinks.findIndex(l=>l.projectId===projectId&&l.agentId===agentId),existing=state.agentLinks[index];
   if(existing&&existing.userId!==principal.userId)fail('Another account already runs this agent.',409,'AGENT_LINKED');
   if(input.remove===true){if(existing){state.agentLinks.splice(index,1);this.c.event(state,projectId,'agent.unlinked',{agentId,deviceId:auth.device.id});}return {removed:!!existing};}
   if(!existing&&state.agentLinks.filter(l=>l.deviceId===auth.device.id).length>=500)fail('Too many linked agents on this computer.',409);
   const link={projectId,agentId,userId:principal.userId,deviceId:auth.device.id,runtime,wake};
   if(existing&&['deviceId','runtime','wake'].every(k=>existing[k]===link[k]))return {link:existing};
   link.linkedAt=new Date(this.c.now()).toISOString();if(existing)state.agentLinks[index]=link;else state.agentLinks.push(link);
   this.c.event(state,projectId,'agent.linked',{agentId,deviceId:link.deviceId,runtime,wake});return {link};
  });
 }
 async workspace(auth,input){
  const principal=this.principal(auth),projectId=str(input.projectId,'project ID',100),directoryId=str(input.directoryId,'directory ID',100),report=reportOf(input);this.touch(auth.device);
  return this.c.mutate(state=>{
   const project=this.c.project(projectId,state);requirePermission(project,principal,'edit');if(project.deletedAt)fail('Project was deleted.',410,'PROJECT_DELETED');
   if(!(project.localDirectories||[]).some(d=>d.id===directoryId&&d.deviceId===auth.device.id))fail('Add this directory to the project for your computer first.',404,'DIRECTORY_NOT_FOUND');
   state.workspaces??=[];let current=state.workspaces.find(w=>w.projectId===projectId&&w.directoryId===directoryId&&w.deviceId===auth.device.id);
   const before=current&&material(current);if(!current){current={projectId,directoryId,deviceId:auth.device.id};state.workspaces.push(current);}
   Object.assign(current,report,{reportedAt:new Date(this.c.now()).toISOString()});
   // Routine refreshes keep the report current without flooding the shared event history.
   if(material(current)!==before)this.c.event(state,projectId,'workspace.updated',{directoryId,deviceId:auth.device.id,deviceName:auth.device.name,branch:report.branch,head:report.head,ahead:report.ahead,behind:report.behind,changed:report.changed,error:report.error});
   return {workspace:{...current}};
  });
 }
 async quota(auth,input){
  const report=quotaOf(input);this.touch(auth.device);
  return this.c.mutate(state=>{state.quotas??={};state.quotas[auth.device.id]={userId:auth.user.id,...report,reportedAt:new Date(this.c.now()).toISOString()};return {quota:state.quotas[auth.device.id]};});
 }
 // The owner's own view of a computer's report, account names included.
 quotaFor(deviceId,userId){const q=this.c.state.quotas?.[deviceId];return q&&q.userId===userId?q:null;}
 // What agents and other members see: only shared reports, without account names.
 sharedQuota(deviceId,runtime){
  const q=this.c.state.quotas?.[deviceId],id=QUOTA_OF_RUNTIME[runtime];if(!q?.share||!id)return null;
  const p=q.providers.find(item=>item.id===id&&reported(item));if(!p)return null;
  const {account,...rest}=p;return {...rest,reportedAt:q.reportedAt};
 }
 directories(auth,input){return this.online.editDirectories(str(input.projectId,'project ID',100),this.principal(auth),{entries:input.entries,baseRevision:input.baseRevision,deviceId:auth.device.id});}
 // Shown in project snapshots to everyone who may read the project.
 view(projectId){
  const devices=new Map((this.c.state.devices||[]).map(d=>[d.id,d])),project=this.c.project(projectId);
  return {workspaces:(this.c.state.workspaces||[]).filter(w=>w.projectId===projectId&&!devices.get(w.deviceId)?.revokedAt&&(project.localDirectories||[]).some(d=>d.id===w.directoryId&&d.deviceId===w.deviceId)).map(w=>({...w,deviceName:devices.get(w.deviceId)?.name||'',path:project.localDirectories.find(d=>d.id===w.directoryId&&d.deviceId===w.deviceId).path,online:this.isOnline(w.deviceId)})),
   agentLinks:(this.c.state.agentLinks||[]).filter(l=>l.projectId===projectId&&!devices.get(l.deviceId)?.revokedAt).map(({agentId,deviceId,runtime,wake})=>{const quota=this.sharedQuota(deviceId,runtime);return {agentId,deviceId,deviceName:devices.get(deviceId)?.name||'',username:devices.get(deviceId)?.username,runtime,wake,online:this.isOnline(deviceId),...(quota?{quota}:{})};})};
 }
}
