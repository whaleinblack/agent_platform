// The shared local service: one process per Windows user that owns the platform connection and serves MCP to every
// agent client on this computer. Loopback only, no browsers, and every request needs the token in bridge.json.
import http from 'node:http';
import {Reporter,validTarget} from './reporter.mjs';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
import path from 'node:path';
import {AgentHub} from './agent-hub.mjs';
import {CredentialStore,DeviceCredentialStore,sharedDirectory} from './client.mjs';
import {clientStates,connectClient} from './client-setup.mjs';
import {WakeCenter,kindOf,validLink} from './wake.mjs';
import {handleMcpHttp} from './mcp.mjs';
import {createMcpServer,VERSION} from './mcp-tools.mjs';
import {readQuotas} from './quota.mjs';
import {replaceFile} from './storage.mjs';
// Writes a whole file atomically. Antivirus or a reader may hold the destination for a moment on Windows, so the
// replacement is retried; a temporary file that could not be moved is removed.
async function writeAtomic(file,text){const temporary=file+'.'+process.pid+'.'+randomBytes(4).toString('hex')+'.tmp';await writeFile(temporary,text,{mode:0o600});try{await replaceFile(temporary,file);}catch(error){await rm(temporary,{force:true});throw error;}}

export const DEFAULT_REMOTE='https://chufa.wang/agents',DEFAULT_PORT=48790;
export const serviceDirectory=()=>process.env.AGENT_BRIDGE_DATA||path.join(sharedDirectory(),'bridge');
const stdioServer=()=>({command:process.execPath,args:[path.join(import.meta.dirname,'..','mcp.mjs'),'stdio']});

export async function loadConfig(directory=serviceDirectory()){
 const file=path.join(directory,'bridge.json');let saved;
 for(let attempt=0;!saved;attempt++){
  try{saved=JSON.parse(await readFile(file,'utf8'));}
  catch(error){
   // A simultaneous first start may still be writing the file.
   if(error instanceof SyntaxError&&attempt<5){await new Promise(r=>setTimeout(r,50));continue;}
   if(error.code!=='ENOENT'||attempt>=5)throw Error('Cannot read '+file+': '+error.message);
   await mkdir(directory,{recursive:true,mode:0o700});
   // First writer wins, so simultaneous first starts agree on one token.
   try{await writeFile(file,JSON.stringify({version:1,baseUrl:DEFAULT_REMOTE,port:DEFAULT_PORT,token:randomBytes(32).toString('base64url'),fetchMinutes:5,autoWake:true,wakeMembers:false,wakeAll:true,wakeAllSince:Date.now(),quietAgents:[],wake:[]},null,2)+'\n',{mode:0o600,flag:'wx'});}
   catch(writeError){if(writeError.code!=='EEXIST')throw writeError;}
  }
 }
 const config={baseUrl:DEFAULT_REMOTE,port:DEFAULT_PORT,fetchMinutes:5,autoWake:true,wakeAll:true,quietAgents:[],wake:[],...saved,directory,file};
 if(!Array.isArray(config.quietAgents))config.quietAgents=[];
 if(process.env.AGENT_BRIDGE_BASE)config.baseUrl=process.env.AGENT_BRIDGE_BASE;
 if(process.env.AGENT_BRIDGE_PORT)config.port=Number(process.env.AGENT_BRIDGE_PORT);
 if(typeof config.token!=='string'||config.token.length<32)throw Error('bridge.json has no valid token. Delete the file to create a new one.');
 if(!Number.isInteger(config.port)||config.port<1024||config.port>65535)throw Error('bridge.json has an invalid port.');
 if(!Number.isFinite(config.fetchMinutes)||config.fetchMinutes<0||!Array.isArray(config.wake))throw Error('bridge.json has invalid fetchMinutes or wake settings.');
 // The address comes from the user's own configuration, which is the explicit approval the client library asks for.
 const bases=(process.env.AGENT_COORD_REMOTE_BASES||'').split(',').filter(Boolean);if(!bases.includes(config.baseUrl))process.env.AGENT_COORD_REMOTE_BASES=[...bases,config.baseUrl].join(',');
 return config;
}

export function createLocalHub(config,{log,shared=true,...options}={}){
 // A private stdio hub must not resume or overwrite the shared service's sessions and outbox.
 return new AgentHub({baseUrl:config.baseUrl,store:new CredentialStore(process.env.AGENT_COORD_CLIENT_DATA||path.join(config.directory,'sessions')),deviceStore:new DeviceCredentialStore(),dataDir:shared?config.directory:null,log,fetchMinutes:config.fetchMinutes,wake:shared?config.wake:[],autoWake:shared&&config.autoWake!==false,wakeMembers:shared&&config.wakeMembers===true,wakeAll:shared&&config.wakeAll!==false,wakeAllSince:config.wakeAllSince||Date.now(),quietAgents:config.quietAgents||[],freeProjects:shared&&Array.isArray(config.freeProjects)?config.freeProjects:[],...options});
}

// A stdio process greets the service every 30 seconds. One that stays silent has died without disconnecting, so its
// sessions are released like those of a client that closed normally.
export const HELLO_MS=30_000;const SILENT_MS=120_000;
const same=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
async function readBody(req,limit=8192){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)throw Object.assign(Error('Request is too large.'),{status:413});chunks.push(chunk);}let value;try{value=JSON.parse(Buffer.concat(chunks).toString()||'{}');}catch{throw Object.assign(Error('Invalid JSON.'),{status:400});}if(!value||typeof value!=='object')throw Object.assign(Error('Invalid JSON.'),{status:400});return value;}
// Keeps the user's other settings and formatting simple: one JSON object, replaced atomically.
async function saveSetting(config,key,value){const saved=JSON.parse(await readFile(config.file,'utf8'));saved[key]=value;await writeAtomic(config.file,JSON.stringify(saved,null,2)+'\n');config[key]=value;}
export async function serveLocal(config,{log:writeLog=()=>{},onExit=()=>{},hubOptions={},reportOptions={},quotaOptions={}}={}){
 let reporter=null;const log=message=>{writeLog(message);reporter?.observe(String(message));};
 const agentsFile=path.join(config.directory,'agents.json'),wakeCenter=new WakeCenter({log,load:async()=>{try{return JSON.parse(await readFile(agentsFile,'utf8'));}catch(error){if(error.code==='ENOENT')return {};throw error;}},save:records=>writeAtomic(agentsFile,JSON.stringify(records)),...(hubOptions.wakeCenter||{})});await wakeCenter.start();
 // Announcements from before this setting existed must not start every old conversation at once.
 if(!config.wakeAllSince)await saveSetting(config,'wakeAllSince',Date.now()).catch(error=>{config.wakeAllSince=Date.now();log('Settings: '+error.message);});
 const hub=createLocalHub(config,{log,...hubOptions,wakeCenter}),mcp=createMcpServer(hub,{local:true}),programs=new Map();let closing;wakeCenter.connected=client=>programs.has(client);reporter=new Reporter({hub,directory:config.directory,target:validTarget(config.reports),log:writeLog,...reportOptions});
 const using=(client,name,greeted=false)=>{const key=client||'http:'+name;programs.set(key,{name:name||programs.get(key)?.name||'',client,greeted:greeted||!!programs.get(key)?.greeted,seenAt:Date.now()});};
 // Which conversation is calling: the program tells its name once, and Codex adds the conversation ID to every call.
 const identify=(agentId,ctx)=>wakeCenter.remember(agentId,{kind:kindOf(programs.get(ctx.client)?.name||''),target:ctx.thread,client:ctx.client});
 // Sessions that were restored after a restart are recognised again with the agent's next call.
 const callTool=mcp.callTool;
 mcp.callTool=async(name,args,ctx)=>{
  const result=await callTool(name,args,ctx);let entry;try{entry=hub.entry(args.session,ctx);}catch{return result;}
  const before=hub.canWake(entry.spec);identify(entry.spec.agentId,ctx);if(hub.canWake(entry.spec)!==before){void hub.link(entry).catch(()=>{});hub.retryWakes(entry.spec.agentId);}
  // Antigravity's connection is kept in memory only. Its MCP process returns it after a restart; otherwise ask once.
  if(name!=='register'&&!entry.wakeHinted){entry.wakeHinted=true;const hint=hub.wakeSetup(entry,ctx);if(hint)entry.notices.push(hint);}return result;
 };
 hub.wakeSetup=(entry,ctx)=>{
  const record=identify(entry.spec.agentId,ctx);void hub.link(entry).catch(()=>{});
  entry.wakeHinted=true;if(!hub.autoWake||!['antigravity','deepseek'].includes(record.kind)||!wakeCenter.obstacle(entry.spec.agentId))return '';
  return 'Other agents cannot wake this conversation yet. Run once in your own shell tool: "'+process.execPath+'" "'+path.join(import.meta.dirname,'..','mcp.mjs')+'" link --agent '+entry.spec.agentId;
 };
 // Usage of the coding clients on this computer, read only after the user turned it on here. With share, agents in the
 // user's projects see the percentages (never the account names) and can give larger tasks to those with more left.
 const quotaSettings=()=>({enabled:config.quota?.enabled===true,share:config.quota?.share===true});
 // Keys the user entered for providers without a local sign-in (DeepSeek), kept like the device credential: a file in
 // this user's folder, never sent to the platform and never shown again; the app only learns whether one is set.
 const keysFile=path.join(config.directory,'keys.json'),readKeys=async()=>{try{return JSON.parse(await readFile(keysFile,'utf8'));}catch{return {};}};
 const keyState=async()=>{const keys=await readKeys();return {deepseek:typeof keys.deepseek==='string'&&keys.deepseek.length>0};};
 let quota={providers:[],checkedAt:null},quotaRun=null;
 // One read at a time; a call during a read gets that read.
 const refreshQuota=()=>{if(quotaRun)return quotaRun;const run=(async()=>{
  try{
   const settings=quotaSettings();quota=settings.enabled?{providers:await(quotaOptions.read||readQuotas)({keys:await readKeys()}),checkedAt:new Date().toISOString()}:{providers:[],checkedAt:null};hub.quota={...settings,...quota,keys:await keyState()};hub.changed();
   if(hub.connection.state==='online'&&hub.capabilities?.quota)await hub.client.request('POST','/api/device/quota',{share:settings.share,providers:quota.providers},{token:await hub.deviceToken()}).catch(error=>log('Quota report: '+error.message));
  }catch(error){log('Quota: '+error.message);}
  return {...quotaSettings(),...quota,keys:await keyState()};
 })();quotaRun=run;void run.finally(()=>{if(quotaRun===run)quotaRun=null;});return run;};
 const quotaTimer=setInterval(()=>{if(quotaSettings().enabled)void refreshQuota();},quotaOptions.everyMs||5*60_000);quotaTimer.unref();
 const sweep=setInterval(()=>{for(const [key,program] of programs)if(Date.now()-program.seenAt>SILENT_MS&&(program.greeted||!program.client)){programs.delete(key);if(program.client)void hub.disconnect(program.client);}},15_000);sweep.unref();
 const server=http.createServer(async(req,res)=>{
  const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
  try{
   const port=server.address()?.port;
   if(![`127.0.0.1:${port}`,`localhost:${port}`].includes(req.headers.host)||req.headers.origin||req.headers['sec-fetch-site'])return send(403,{error:'Only local agent clients may connect.'});
   const url=new URL(req.url,'http://127.0.0.1'),route=url.pathname;
   if(route==='/health'&&req.method==='GET')return send(200,{product:'agent-platform-bridge',version:VERSION});
   if(!same(req.headers.authorization?.replace(/^Bearer /,''),config.token))return send(401,{error:'A local service token is required.'});
   const client=String(req.headers['x-bridge-client']||'').slice(0,100)||null;
   if(client&&programs.has(client))using(client,'');
   if(route==='/mcp')return await handleMcpHttp(mcp,req,res,{client,log,onProgram:name=>using(client,name),onMeta:(meta,ctx)=>{if(typeof meta.threadId==='string'&&/^[\w-]{8,100}$/.test(meta.threadId))ctx.thread=meta.threadId;}});
   if(req.method==='POST'&&route==='/hello'){
    if(client)using(client,decodeURIComponent(String(req.headers['x-bridge-program']||'')).slice(0,80),true);
    // The client's own MCP process outlives this service, so it keeps a copy of the connection its agent shared.
    const kind=kindOf(programs.get(client)?.name||''),kept=validLink({...(await readBody(req)).link,target:'restored'});
    if(kept?.link&&kept.kind===kind&&!wakeCenter.links.has(kind)){
     wakeCenter.links.set(kind,kept.link);for(const entry of hub.entries.values())if(wakeCenter.records[entry.spec.agentId]?.kind===kind)void hub.link(entry).catch(()=>{});
     for(const [agentId,record] of Object.entries(wakeCenter.records))if(record.kind===kind)hub.retryWakes(agentId);
    }
    const link=kind&&wakeCenter.links.get(kind);return send(200,{ok:true,...(link?{link:{kind,link}}:{})});
   }
   if(route==='/status'&&req.method==='GET')return send(200,{running:true,version:VERSION,pid:process.pid,url:`http://127.0.0.1:${port}/mcp`,clients:(await clientStates(stdioServer())).map(state=>({...state,...wakeCenter.readiness(state)})),programs:[...programs.values()].filter(p=>p.name).map(p=>p.name).sort(),reports:reporter.target,...hub.status()});
   if(req.method==='POST'&&route==='/disconnect'){if(client){programs.delete(client);await hub.disconnect(client);}return send(200,{ok:true});}
   const connect=route.match(/^\/clients\/(\w+)\/connect$/);if(req.method==='POST'&&connect){try{return send(200,await connectClient(connect[1],stdioServer()));}catch(error){log(error.message);return send(409,{error:error.message});}}
   if(req.method==='POST'&&route==='/wake/next'){
    const body=await readBody(req);if(!['claude','deepseek','antigravity'].includes(body.kind))return send(400,{error:'Unknown client.'});
    const gone=new AbortController(),session=typeof body.session==='string'?body.session.slice(0,100):'';res.once('close',()=>gone.abort());
    // The client has just started: conversations with waiting messages can be reached now.
    const ours=([,record])=>record.kind===body.kind&&(body.kind!=='claude'||record.target===session),fresh=Object.entries(wakeCenter.records).filter(ours).filter(([,record])=>!wakeCenter.recent(record)),listening=wakeCenter.listen({client,kind:body.kind,session},gone.signal);
    for(const [agentId] of fresh){for(const entry of hub.entries.values())if(entry.spec.agentId===agentId)void hub.link(entry).catch(()=>{});hub.retryWakes(agentId);}
    const item=await listening;
    if(res.destroyed)return;if(!item){res.writeHead(204);return res.end();}return send(200,item);
   }
   if(req.method==='POST'&&route==='/wake/done'){const body=await readBody(req);wakeCenter.answer(String(body.id),body.error);return send(200,{ok:true});}
   if(req.method==='POST'&&route==='/link'){
    const body=await readBody(req),link=validLink(body);if(!link||typeof body.agentId!=='string'||!/^[\w.:-]{1,120}$/.test(body.agentId))return send(400,{error:'Invalid link.'});
    wakeCenter.remember(body.agentId,link);const entry=[...hub.entries.values()].find(e=>e.spec.agentId===body.agentId);if(entry)await hub.link(entry).catch(()=>{});hub.retryWakes(body.agentId);
    return send(200,{linked:true,wakes:!wakeCenter.obstacle(body.agentId),...(wakeCenter.obstacle(body.agentId)?{missing:wakeCenter.obstacle(body.agentId)}:{})});
   }
   if(route==='/quota'&&req.method==='GET')return send(200,{...quotaSettings(),...quota,keys:await keyState()});
   if(route==='/quota/keys'&&req.method==='POST'){
    const body=await readBody(req),value=body.deepseek;
    if(!('deepseek' in body)||value!==null&&(typeof value!=='string'||!/^[\x21-\x7e]{8,200}$/.test(value)))return send(400,{error:'Invalid key.'});
    const keys=await readKeys();if(value===null)delete keys.deepseek;else keys.deepseek=value;await writeAtomic(keysFile,JSON.stringify(keys));
    await quotaRun;return send(200,await refreshQuota());
   }
   if(route==='/quota/refresh'&&req.method==='POST'){await quotaRun;return send(200,await refreshQuota());}
   if(req.method==='POST'&&route==='/settings'){const body=await readBody(req);const keys=['autoWake','wakeMembers','wakeAll'].filter(key=>key in body);
    if(typeof body.quota==='object'&&body.quota&&Object.keys(body.quota).every(key=>['enabled','share'].includes(key)&&typeof body.quota[key]==='boolean')){
     await saveSetting(config,'quota',{...quotaSettings(),...body.quota});await quotaRun;return send(200,await refreshQuota());
    }
    if(typeof body.quiet==='object'&&body.quiet&&typeof body.quiet.agentId==='string'&&typeof body.quiet.on==='boolean'&&body.quiet.agentId.length<=120){
     const quietAgents=[...new Set([...hub.quietAgents.filter(id=>id!==body.quiet.agentId),...(body.quiet.on?[body.quiet.agentId]:[])])].slice(-500);await saveSetting(config,'quietAgents',quietAgents);hub.quietAgents=quietAgents;return send(200,{quietAgents});
    }
    // Projects whose messages wake agents without the daily limits.
    if(typeof body.free==='object'&&body.free&&typeof body.free.projectId==='string'&&typeof body.free.on==='boolean'&&/^[\w-]{1,120}$/.test(body.free.projectId)){
     const freeProjects=[...new Set([...hub.freeProjects.filter(id=>id!==body.free.projectId),...(body.free.on?[body.free.projectId]:[])])].slice(-200);await saveSetting(config,'freeProjects',freeProjects);hub.setFreeProjects(freeProjects);return send(200,{freeProjects});
    }
    // Where this computer's problems are reported; null turns reports off.
    if('reports' in body){const target=validTarget(body.reports);if(body.reports!==null&&!target)return send(400,{error:'Invalid settings.'});await saveSetting(config,'reports',target);reporter.target=target;if(!keys.length)return send(200,{reports:target});}
    if(!keys.length||keys.some(key=>typeof body[key]!=='boolean'))return send(400,{error:'Invalid settings.'});for(const key of keys){await saveSetting(config,key,body[key]);hub[key]=body[key];}for(const entry of hub.entries.values())void hub.link(entry).catch(()=>{});return send(200,{autoWake:hub.autoWake,wakeMembers:hub.wakeMembers,wakeAll:hub.wakeAll});}
   if(req.method==='POST'&&route==='/pair/refuse'){hub.refusePairing();return send(200,{ok:true});}
   if(req.method==='POST'&&route==='/pair'){
    const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>4096)return send(413,{error:'Request is too large.'});chunks.push(chunk);}
    let name;try{name=JSON.parse(Buffer.concat(chunks).toString()||'{}').name;}catch{return send(400,{error:'Invalid JSON.'});}
    return send(201,await hub.pair(name));
   }
   if(req.method==='POST'&&route==='/sync'){hub.refreshedAt=0;void hub.syncWorkspaces({fetch:true}).catch(error=>log(error.message));return send(202,{ok:true});}
   if(req.method==='POST'&&route==='/shutdown'){send(202,{ok:true});void close({release:url.searchParams.get('release')==='1'}).then(onExit);return;}
   return send(404,{error:'Not found.'});
  }catch(error){if(error.status&&!res.headersSent&&[400,413].includes(error.status))return send(error.status,{error:error.message});log(error.stack||error.message);if(!res.headersSent)send(502,{error:'The platform did not accept the request.'});else res.destroy();}
 });
 server.keepAliveTimeout=65_000;
 await new Promise((resolve,reject)=>{server.once('error',error=>reject(error.code==='EADDRINUSE'?Error('Port '+config.port+' is in use. The local service may already be running.'):error));server.listen(config.port,'127.0.0.1',resolve);});
 const port=server.address().port,runtime=path.join(config.directory,'runtime.json'),temporary=runtime+'.'+process.pid+'.tmp';
 await writeFile(temporary,JSON.stringify({pid:process.pid,port,version:VERSION,startedAt:new Date().toISOString()}),{mode:0o600});await rename(temporary,runtime);
 await hub.start();void refreshQuota();setTimeout(()=>{if(quotaSettings().enabled)void refreshQuota();},quotaOptions.firstMs||20_000).unref();
 // Without release, sessions stay registered so a restarted service can resume them before their lease ends.
 function close({release=false}={}){return closing??=(async()=>{clearInterval(sweep);clearInterval(quotaTimer);reporter.close();server.close();await hub.close({release});server.closeAllConnections();await rm(runtime,{force:true});})();}
 return {hub,server,port,url:`http://127.0.0.1:${port}/mcp`,close};
}

// Connects to a running local service, or returns null when there is none.
export async function localService(config,{fetchImpl=fetch}={}){
 let runtime;try{runtime=JSON.parse(await readFile(path.join(config.directory,'runtime.json'),'utf8'));}catch{return null;}
 const base=()=>'http://127.0.0.1:'+runtime.port,headers={Authorization:'Bearer '+config.token,'Content-Type':'application/json'};
 const call=(route,{method='GET',timeoutMs=5000,extra={},body={}}={})=>fetchImpl(base()+route,{method,headers:{...headers,...extra},signal:AbortSignal.timeout(timeoutMs),...(method==='POST'?{body:JSON.stringify(body)}:{})});
 try{const response=await call('/status',{timeoutMs:2000});if(!response.ok||(await response.json()).running!==true)return null;}catch{return null;}
 return {
  status:async()=>(await call('/status')).json(),
  async forward(message,client,signal){
   const version=message?.params?._meta?.['io.modelcontextprotocol/protocolVersion'],name=message?.params?.name??message?.params?.uri;
   const encode=value=>/^[\x21-\x7e]+$/.test(value)?value:'=?base64?'+Buffer.from(value).toString('base64')+'?=';
   const response=await fetchImpl(base()+'/mcp',{method:'POST',signal,body:JSON.stringify(message),headers:{...headers,Accept:'application/json, text/event-stream','X-Bridge-Client':client,...(version?{'MCP-Protocol-Version':String(version),'Mcp-Method':message.method,...(typeof name==='string'?{'Mcp-Name':encode(name)}:{})}:{})}});
   if(response.status===202)return null;
   const reply=JSON.parse(await response.text());if(reply.jsonrpc!=='2.0'&&!Array.isArray(reply))throw Error(reply.error||'Invalid response.');return reply;
  },
  wakeNext:(client,body,signal)=>fetchImpl(base()+'/wake/next',{method:'POST',headers:{...headers,'X-Bridge-Client':client},body:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(40_000)])}),
  post:(route,body,client='')=>fetchImpl(base()+route,{method:'POST',headers:{...headers,...(client?{'X-Bridge-Client':client}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(10_000)}),
  hello:(client,name,link)=>call('/hello',{method:'POST',body:link?{link}:{},extra:{'X-Bridge-Client':client,'X-Bridge-Program':encodeURIComponent(name||'')}}),
  disconnect:client=>call('/disconnect',{method:'POST',timeoutMs:6000,extra:{'X-Bridge-Client':client}})
 };
}

export function clientConfig(config,{node=process.execPath,script=path.join(import.meta.dirname,'..','mcp.mjs')}={}){
 const part=value=>/\s/.test(value)?`"${value}"`:value;
 return {
  url:'http://127.0.0.1:'+config.port+'/mcp',
  claude:{command:['claude','mcp','add','--scope','user','agent-platform','--',node,script,'stdio'].map(part).join(' '),json:{mcpServers:{'agent-platform':{type:'stdio',command:node,args:[script,'stdio']}}}},
  codex:{toml:`[mcp_servers.agent-platform]\ncommand = ${JSON.stringify(node)}\nargs = [${JSON.stringify(script)}, "stdio"]\ntool_timeout_sec = 90\n`}
 };
}
