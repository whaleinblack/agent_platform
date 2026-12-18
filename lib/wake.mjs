// Continues the conversation of an agent that has unread messages but is not listening. Each client is reached through
// its own documented entry point:
//   Claude Code       the conversation's own messaging channel, used by the MCP process that belongs to it
//   Codex             `codex queue`; a conversation that is not open anywhere is resumed until its queue is empty
//   Antigravity       `agentapi send-message`, run by the sidecar that Antigravity starts with itself (`mcp.mjs sidecar`),
//                     or here with the connection the agent shared through `mcp.mjs link`
//   DeepSeek Harness  integrations/dsh-wake.mjs, a small plugin inside the harness
// The text says only that messages are waiting. Their content is never passed on, because other agents wrote it.
import {execFile,spawn} from 'node:child_process';
import {readdir,stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LISTEN_MS=25_000,ANSWER_MS=20_000,CODEX_PICKUP_MS=20_000,CODEX_TURN_MS=20*60_000;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
// Codex takes no input for a sub-agent whose work is over; only the conversation that started it could continue it.
const SUB_AGENT=/spawned sub-?agent/i;
// One listener of these clients reaches all their conversations; a Claude listener reaches only its own.
const SHARED=['deepseek','antigravity'];
const KINDS=[['codex',/codex/i],['claude',/claude/i],['antigravity',/antigravity/i],['deepseek',/deepseek|\bdsh\b/i],['copilot',/copilot|visual studio code|vscode/i],['cursor',/cursor/i],['devin',/devin|windsurf/i],['gemini',/gemini/i],['qwen',/qwen/i],['kiro',/kiro/i],['factory',/factory|droid/i],['opencode',/opencode/i]];
export const kindOf=name=>KINDS.find(([,pattern])=>pattern.test(name))?.[0]||'';
const run=(file,args,options={})=>new Promise((resolve,reject)=>execFile(file,args,{windowsHide:true,timeout:30_000,maxBuffer:4*1024*1024,...options},(error,stdout,stderr)=>error?reject(Error(String(stderr||stdout||error.message).trim().slice(0,300))):resolve(stdout)));
const exists=async file=>{try{await stat(file);return true;}catch{return false;}};

// ---------- Codex ----------
let codexFile;
export async function findCodex(){
 if(codexFile&&await exists(codexFile))return codexFile;
 // The desktop app's own program matches the conversations' format; older copies may remain in the per-user folder.
 if(process.platform==='win32')try{const folder=(await run('powershell.exe',['-NoProfile','-NonInteractive','-Command','(Get-AppxPackage OpenAI.Codex).InstallLocation'])).trim().split(/\r?\n/)[0],file=folder&&path.join(folder,'app','resources','codex.exe');if(file&&await exists(file))return codexFile=file;}catch{/* Not the Store version. */}
 const base=path.join(process.env.LOCALAPPDATA||'','OpenAI','Codex','bin');
 try{const found=[];for(const name of await readdir(base)){const file=path.join(base,name,'codex.exe');if(await exists(file))found.push([(await stat(file)).mtimeMs,file]);}if(found.length)return codexFile=found.sort((a,b)=>b[0]-a[0])[0][1];}catch{/* Not installed there. */}
 for(const folder of (process.env.PATH||'').split(path.delimiter).filter(Boolean)){const file=path.join(folder,process.platform==='win32'?'codex.exe':'codex');if(await exists(file))return codexFile=file;}
 throw Error('Codex was not found on this computer.');
}
async function codexQueued(thread,like='%'){
 const {DatabaseSync}=await import('node:sqlite'),db=new DatabaseSync(path.join(homedir(),'.codex','queue_1.sqlite'),{readOnly:true});
 try{return db.prepare('SELECT count(*) AS n FROM queued_items WHERE thread_id=? AND payload_json LIKE ?').get(thread,like).n;}finally{db.close();}
}
// Loads the conversation in a private app server, which then works through its queue. Nobody is there to answer
// questions, so every approval request is declined and the conversation keeps its own sandbox settings.
function codexDrain(file,thread,log){
 return new Promise((resolve,reject)=>{
  const child=spawn(file,['app-server'],{stdio:['pipe','pipe','ignore'],windowsHide:true});let buffer='',started=false,settled=false;
  const finish=error=>{if(settled)return;settled=true;clearTimeout(limit);child.kill();error?reject(error):resolve();},limit=setTimeout(()=>finish(started?null:Error('Codex did not start the conversation.')),CODEX_TURN_MS);limit.unref();
  const send=value=>child.stdin.write(JSON.stringify(value)+'\n');child.stdin.on('error',()=>{});child.once('error',finish);child.once('exit',()=>finish(started?null:Error('Codex ended before the conversation started.')));
  child.stdout.setEncoding('utf8').on('data',chunk=>{
   buffer+=chunk;
   for(let end;(end=buffer.indexOf('\n'))>=0;){
    let message;try{message=JSON.parse(buffer.slice(0,end));}catch{message={};}buffer=buffer.slice(end+1);
    if(message.method&&message.id!==undefined){send({id:message.id,result:{decision:'decline'}});log('Codex asked for an approval in '+thread+'; declined.');}
    else if(message.id===1){send({method:'initialized'});send({id:2,method:'thread/resume',params:{threadId:thread}});}
    else if(message.id===2&&message.error)finish(Error('Codex: '+String(message.error.message).slice(0,200)));
    else if(message.method==='turn/started')started=true;
    else if(message.method==='turn/completed')codexQueued(thread).then(n=>{if(!n)setTimeout(()=>finish(),1500);},()=>finish());
   }
  });
  send({id:1,method:'initialize',params:{clientInfo:{name:'agent-platform',version:'1'},capabilities:{experimentalApi:true}}});
 });
}
// A busy conversation takes its queue when the current turn ends, and Codex lets no second process open it meanwhile.
export async function continueCodex({queued,drain,log,waitMs=60_000,tries=120}){
 for(let i=0;i<tries&&await queued();i++)try{return await drain();}catch(error){if(!/active writer/i.test(error.message)){log(error.message);return;}await sleep(waitMs);}
}
async function wakeCodex(record,text,{log}){
 if(!UUID.test(record.target))throw Error('The Codex conversation ID is not known yet.');
 // A busy conversation keeps its queue until the turn ends; one waiting notice covers all messages.
 if(await codexQueued(record.target,'%[Agent 协调台]%').catch(()=>0))return;
 const file=await findCodex();await run(file,['queue','--thread',record.target,'--message',text]);
 // An open conversation takes the message within seconds. Otherwise nobody would until the user opens it.
 for(const until=Date.now()+CODEX_PICKUP_MS;Date.now()<until;){await sleep(1000);if(!await codexQueued(record.target))return;}
 const note=message=>log('Wake '+record.target+': '+message);void continueCodex({queued:()=>codexQueued(record.target),drain:()=>codexDrain(file,record.target,log),log:note}).catch(error=>note(error.message));
}

// ---------- Antigravity ----------
async function wakeAntigravity(record,text){
 if(!record.link)throw Error('Antigravity has not shared its connection since it started.');
 await sendToAntigravity(record.target,text,{...process.env,...record.link});
}
// env holds the connection that Antigravity gives to its own sidecars and to its agents' shells.
export async function sendToAntigravity(target,text,env=process.env){
 const file=env.ANTIGRAVITY_AGENTAPI_EXE||path.join(env.LOCALAPPDATA||'','Programs','antigravity','resources','bin','language_server.exe');if(!await exists(file))throw Error('Antigravity was not found on this computer.');
 const output=await run(file,['agentapi','send-message','--title=Agent 协调台',target,text],{env});
 let problem='';try{problem=JSON.parse(output).error||'';}catch{/* Plain text means success. */}if(problem)throw Error(String(problem).slice(0,200));
}

export class WakeCenter{
 constructor({load=async()=>({}),save=async()=>{},log=()=>{},adapters={}}={}){
  Object.assign(this,{load,save,log});this.records={};this.links=new Map();this.connected=()=>false;this.listeners=new Set();this.pending=new Map();this.sequence=0;this.last=new Map();
  this.adapters={codex:wakeCodex,antigravity:wakeAntigravity,...adapters};
 }
 async start(){try{this.records=await this.load();}catch(error){this.log('Wake records could not be read: '+error.message);}}
 // Remembers which conversation an agent ID belongs to. The connection details in link stay in memory only: here, and in
 // the client's own MCP process, which hands them back after this service restarts.
 remember(agentId,{kind,target,client,link}){
  const record=this.records[agentId]||={};const before=JSON.stringify([record.kind,record.target,record.sub]);
  // A call from the conversation itself shows that it is open again.
  if(client)delete record.sub;
  if(kind)record.kind=kind;if(target)record.target=target;if(client)Object.defineProperty(record,'client',{value:client,writable:true,configurable:true,enumerable:false});
  if(link)this.links.set(kind,link);
  if(!record.target&&UUID.test(agentId))record.target=agentId;
  if(JSON.stringify([record.kind,record.target,record.sub])!==before)this.keep();
  return record;
 }
 keep(){void this.save(this.records).catch(error=>this.log('Wake records: '+error.message));}
 listenerFor(record){
  for(const listener of this.listeners)if(listener.kind===record.kind&&(SHARED.includes(record.kind)||listener.client===record.client||listener.session&&listener.session===record.target))return listener;
  return null;
 }
 // '' when the agent can be woken now, otherwise the reason it cannot.
 obstacle(agentId){
  const record=this.records[agentId];if(!record?.kind)return 'unknown conversation';
  if(record.kind==='codex')return record.sub?'sub-agent':record.target?'':'unknown conversation';
  if(record.kind==='antigravity')return record.target&&(this.links.has('antigravity')||this.recent(record))?'':'not linked';
  if(record.kind==='claude'||record.kind==='deepseek')return this.recent(record)?record.kind==='deepseek'&&!record.target?'not linked':'':
   // Its MCP process is here but never listens: started before waking existed, or by a client without a channel.
   record.kind==='claude'&&this.connected(record.client)?'restart needed':'conversation is closed';
  return 'client cannot be woken';
 }
 // Whether conversations of one client can be woken right now, for the list in AgentDesk.
 readiness({id,connected}){
  if(!connected||!['codex','claude','deepseek','antigravity'].includes(id))return {};
  const open=kind=>[...this.listeners].some(l=>l.kind===kind)||[...this.last].some(([key,at])=>key.split(':')[0]===kind&&Date.now()-at<10_000);
  return {ready:id==='codex'||open(id)||id==='antigravity'&&this.links.has(id)};
 }
 // A listener is absent for a moment between two polls.
 recent(record){if(this.listenerFor(record))return true;const key=SHARED.includes(record.kind)?record.kind:'claude:'+(record.client||record.target);return Date.now()-(this.last.get(key)||0)<10_000||record.kind==='claude'&&Date.now()-(this.last.get('claude:'+record.target)||0)<10_000;}
 // Long poll by a process that can reach its own conversations.
 listen({client,kind,session},signal){
  return new Promise(resolve=>{
   const listener={client,kind,session,give:null},done=value=>{clearTimeout(timer);this.listeners.delete(listener);for(const key of SHARED.includes(kind)?[kind]:[kind+':'+client,kind+':'+session])this.last.set(key,Date.now());resolve(value);};
   const timer=setTimeout(()=>done(null),LISTEN_MS);listener.give=done;signal?.addEventListener('abort',()=>done(null),{once:true});this.listeners.add(listener);
  });
 }
 answer(id,error){const waiting=this.pending.get(id);if(!waiting)return;this.pending.delete(id);error?waiting.reject(Error(String(error).slice(0,300))):waiting.resolve();}
 async wake(agentId,text){
  const record=this.records[agentId],problem=this.obstacle(agentId);if(problem)throw Error(problem);
  const adapter=this.adapters[record.kind],link=this.links.get(record.kind);
  if(adapter&&!(SHARED.includes(record.kind)&&this.recent(record)))try{return await adapter({...record,link},text,{log:this.log});}
  // The client has restarted on another port or with another token, so the old connection is of no more use.
  catch(error){
   // Remembered across restarts, so it is neither tried nor reported again. Its messages wait in its inbox.
   if(record.kind==='codex'&&SUB_AGENT.test(error.message)){record.sub=true;this.keep();throw Object.assign(Error('sub-agent'),{expected:true});}
   if(link&&this.links.get(record.kind)===link&&/refused|connectex|ECONN|unauth|csrf|forbidden|\b40[13]\b/i.test(error.message))this.links.delete(record.kind);throw error;
  }
  let listener;for(const until=Date.now()+10_000;!(listener=this.listenerFor(record))&&Date.now()<until;)await sleep(100);if(!listener)throw Error('conversation is closed');
  const id=String(++this.sequence);
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>this.answer(id,'no answer from the conversation'),ANSWER_MS);this.pending.set(id,{resolve:()=>{clearTimeout(timer);resolve();},reject:error=>{clearTimeout(timer);reject(error);}});listener.give({id,target:record.target,text});});
 }
}

// The connection an agent's own shell receives from its client. Only these names are ever read or passed on.
export function linkFromEnvironment(env=process.env){
 if(env.ANTIGRAVITY_LS_ADDRESS&&env.ANTIGRAVITY_CONVERSATION_ID)return {kind:'antigravity',target:env.ANTIGRAVITY_CONVERSATION_ID,link:{ANTIGRAVITY_LS_ADDRESS:env.ANTIGRAVITY_LS_ADDRESS,...(env.ANTIGRAVITY_CSRF_TOKEN?{ANTIGRAVITY_CSRF_TOKEN:env.ANTIGRAVITY_CSRF_TOKEN}:{})}};
 if(env.DSH_SESSION_ID)return {kind:'deepseek',target:env.DSH_SESSION_ID};
 if(env.CODEX_THREAD_ID)return {kind:'codex',target:env.CODEX_THREAD_ID};
 if(env.CLAUDE_CODE_SESSION_ID)return {kind:'claude',target:env.CLAUDE_CODE_SESSION_ID};
 return null;
}
export function validLink(value){
 const target=value?.target;if(!['antigravity','deepseek','codex','claude'].includes(value?.kind)||typeof target!=='string'||!/^[\w.-]{8,100}$/.test(target))return null;
 const result={kind:value.kind,target};
 if(value.kind==='antigravity'){const address=value.link?.ANTIGRAVITY_LS_ADDRESS,token=value.link?.ANTIGRAVITY_CSRF_TOKEN;if(typeof address!=='string'||!/^(127\.0\.0\.1|localhost):\d{2,5}$/.test(address)||token!==undefined&&(typeof token!=='string'||token.length>500))return null;result.link={ANTIGRAVITY_LS_ADDRESS:address,...(token?{ANTIGRAVITY_CSRF_TOKEN:token}:{})};}
 return result;
}

// Posts into the conversation that started this MCP process. Only that conversation's own channel is available here.
export function claudeChannel(env=process.env){
 const socket=env.CLAUDE_CODE_MESSAGING_SOCKET,token=env.CLAUDE_CODE_MESSAGING_TOKEN,session=env.CLAUDE_CODE_SESSION_ID;if(!socket||!token)return null;
 return {session,async post(text){
  const net=await import('node:net');
  await new Promise((resolve,reject)=>{const connection=net.connect(socket,()=>{connection.write(JSON.stringify({type:'auth',token})+'\n'+JSON.stringify({type:'user',message:{role:'user',content:text}})+'\n');setTimeout(()=>connection.end(),1000);});connection.setTimeout(10_000,()=>connection.destroy(Error('timed out')));connection.once('error',reject);connection.once('close',failed=>{if(!failed)resolve();});connection.resume();});
 }};
}
