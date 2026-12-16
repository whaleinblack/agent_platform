#!/usr/bin/env node
// MCP entry points for this computer:
//   node mcp.mjs stdio    one agent client over stdin/stdout (uses the shared local service when it is running)
//   node mcp.mjs serve    shared local service on http://127.0.0.1:48790/mcp, normally started by AgentDesk
//   node mcp.mjs status   state of the shared local service
//   node mcp.mjs config   connection settings for Claude Code and Codex (no credentials)
//   node mcp.mjs sidecar  started by Antigravity itself: delivers wake-ups to its conversations
//   node mcp.mjs link --agent ID   run in an agent's own shell: lets other agents wake that conversation
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {HELLO_MS,clientConfig,createLocalHub,loadConfig,localService,serveLocal} from './lib/local-service.mjs';
import {serveStdio} from './lib/mcp.mjs';
import {createMcpServer} from './lib/mcp-tools.mjs';
import {claudeChannel,linkFromEnvironment,sendToAntigravity} from './lib/wake.mjs';

const log=message=>process.stderr.write(new Date().toISOString()+' '+String(message).replace(/(device_|Bearer\s+)[\w-]+/g,'$1[redacted]')+'\n');

async function stdio(){
 const client='stdio-'+randomUUID(),config=await loadConfig(),inflight=new Map();
 let service=await localService(config),handle,close,program='';
 if(service){
  const failed=(message,text)=>message?.id===undefined?null:{jsonrpc:'2.0',id:message.id,error:{code:-32603,message:text}};
  // Also finds a restarted service again, so the next call after a restart works.
  // kept is the connection this client's agent shared for waking; a restarted service has lost it.
  let kept=null;const hello=async()=>{const response=await service.hello(client,program,kept);if(!response.ok)throw Error();kept=(await response.json()).link||kept;};
  const greet=async()=>{try{await hello();}catch{service=await localService(config).catch(()=>null)||service;await hello().catch(()=>{});}};
  setInterval(greet,HELLO_MS).unref();
  const channel=claudeChannel(),ended=new AbortController();
  if(channel)void(async()=>{
   while(!ended.signal.aborted)try{
    const response=await service.wakeNext(client,{kind:'claude',session:channel.session},ended.signal);if(response.status===204)continue;if(!response.ok)throw Error('HTTP '+response.status);
    const {id,text}=await response.json();let error;try{await channel.post(text);}catch(problem){error=problem.message;}await service.post('/wake/done',{id,...(error?{error}:{})});
   }catch{if(!ended.signal.aborted)await new Promise(r=>setTimeout(r,5000));}
  })();
  handle=async message=>{
   const info=message?.params?.clientInfo||message?.params?._meta?.['io.modelcontextprotocol/clientInfo'];if(typeof info?.name==='string'&&!program){program=info.title||info.name;void greet();}
   if(message?.id===undefined&&message?.method==='notifications/cancelled'){inflight.get(message.params?.requestId)?.abort();return null;}
   const controller=new AbortController();if(message?.id!==undefined)inflight.set(message.id,controller);
   try{return await service.forward(message,client,controller.signal);}
   catch{
    if(controller.signal.aborted)return failed(message,'Cancelled.');
    // The service may have restarted on another port. Reconnect for the next call; repeating this one could act twice.
    service=await localService(config)||service;
    return failed(message,'The local agent service did not answer. Check status, then retry; registered sessions resume after a restart.');
   }finally{if(message?.id!==undefined)inflight.delete(message.id);}
  };
  close=()=>{ended.abort();return service.disconnect(client);};
 }else{
  const hub=createLocalHub(config,{log,shared:false}),server=createMcpServer(hub,{local:true});await hub.start();
  handle=message=>server.handle(message,{client,inflight,log});close=()=>hub.close();
 }
 let closing;
 const stop=()=>closing??=(async()=>{for(const controller of inflight.values())controller.abort();setTimeout(()=>process.exit(1),8000).unref();await close().catch(error=>log(error.message));process.exit(0);})();
 process.on('SIGINT',stop);process.on('SIGTERM',stop);process.stdout.on('error',stop);
 serveStdio(handle,{onClose:stop});
}

// Antigravity and DeepSeek Harness give the conversation's identity only to commands the agent runs, not to MCP servers.
async function link(argv){
 const agentId=argv[argv.indexOf('--agent')+1],found=linkFromEnvironment();
 if(!argv.includes('--agent')||!agentId)throw Error('Usage: node mcp.mjs link --agent YOUR_AGENT_ID');
 if(!found)throw Error('This shell does not belong to a known agent client. Run the command with your own shell tool.');
 const service=await localService(await loadConfig());if(!service)throw Error('AgentDesk is not running on this computer.');
 const response=await service.post('/link',{agentId,...found}),result=await response.json();if(!response.ok)throw Error(result.error);return {...result,client:found.kind};
}
// Antigravity starts this with the app, restarts it when it fails and ends it with the app. Its connection stays in this
// process: the local service only hands over which conversation to continue and a fixed notice.
async function sidecar(){
 if(!process.env.ANTIGRAVITY_LS_ADDRESS)throw Error('This command is started by Antigravity.');
 const client='sidecar-'+randomUUID(),config=await loadConfig(),parent=process.ppid,pause=()=>new Promise(r=>setTimeout(r,5000));let service=null;
 for(;;){
  try{process.kill(parent,0);}catch{return;}// Antigravity has ended.
  try{
   service??=await localService(config);if(!service){await pause();continue;}// AgentDesk is not running yet.
   const response=await service.wakeNext(client,{kind:'antigravity'},new AbortController().signal);if(response.status===204)continue;if(!response.ok)throw Error('HTTP '+response.status);
   const {id,target,text}=await response.json();let error;try{await sendToAntigravity(target,text);}catch(problem){error=problem.message;}await service.post('/wake/done',{id,...(error?{error}:{})});
  }catch{service=null;await pause();}
 }
}
async function serve(){
 const service=await serveLocal(await loadConfig(),{log,onExit:()=>process.exit(0)});
 const stop=()=>{setTimeout(()=>process.exit(1),8000).unref();void service.close().then(()=>process.exit(0));};
 process.on('SIGINT',stop);process.on('SIGTERM',stop);
 // AgentDesk holds stdin open and may end unexpectedly; the service must not outlive it unnoticed.
 if(process.argv.includes('--with-parent')){process.stdin.on('end',stop);process.stdin.on('error',stop);process.stdin.resume();}
 process.stdout.write(JSON.stringify({ready:true,url:service.url,pid:process.pid})+'\n');
}

export async function main(argv=process.argv.slice(2)){
 const command=argv[0]||'stdio',print=value=>process.stdout.write(JSON.stringify(value,null,2)+'\n');
 if(command==='stdio')return stdio();
 if(command==='serve')return serve();
 if(command==='sidecar'){await sidecar();return process.exit(0);}
 if(command==='status'){const service=await localService(await loadConfig());return print(service?await service.status():{running:false});}
 if(command==='link')return print(await link(argv.slice(1)));
 if(command==='config')return print(clientConfig(await loadConfig()));
 process.stderr.write('Usage: node mcp.mjs stdio|serve|status|config|link|sidecar\n');process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{log(error.message);process.exit(1);});
