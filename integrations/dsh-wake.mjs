// DeepSeek Harness plugin: lets AgentDesk continue a session of this harness when its agent has unread messages.
// It only talks to the local service on this computer and only queues the notice that service sends.
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import path from 'node:path';

export const name='agent-platform-wake';
export const inject=['sessionController'];

const folder=()=>process.env.AGENT_BRIDGE_DATA||(process.platform==='win32'?path.join(homedir(),'.agent-platform','bridge'):path.join(homedir(),'.local','share','agent-platform','bridge'));
const json=async file=>JSON.parse(await readFile(path.join(folder(),file),'utf8'));

export function apply(ctx){
 const stop=new AbortController(),client='dsh-'+randomUUID();
 const call=async(route,body)=>{
  const [config,runtime]=[await json('bridge.json'),await json('runtime.json')];
  return fetch('http://127.0.0.1:'+runtime.port+route,{method:'POST',signal:AbortSignal.any([stop.signal,AbortSignal.timeout(40_000)]),headers:{Authorization:'Bearer '+config.token,'Content-Type':'application/json','X-Bridge-Client':client},body:JSON.stringify(body)});
 };
 const pause=ms=>new Promise(resolve=>{const timer=setTimeout(resolve,ms);stop.signal.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});});
 const loop=async()=>{
  while(!stop.signal.aborted){
   try{
    const response=await call('/wake/next',{kind:'deepseek'});if(response.status===204)continue;if(!response.ok){await pause(10_000);continue;}
    const {id,target,text}=await response.json();let error;
    try{await ctx.sessionController.prompt({requestId:'agent-platform-'+randomUUID(),sessionId:target,mode:'queue',content:[{type:'text',text}]},stop.signal);}catch(problem){error=String(problem?.message||problem).slice(0,200);}
    await call('/wake/done',{id,...(error?{error}:{})});
   }catch{await pause(10_000);}// AgentDesk is not running; look again later.
  }
 };
 ctx.effect(()=>{void loop();return()=>stop.abort();},'agent-platform wake listener');
}
