// Hosted MCP endpoint (/agents/mcp) for paired computers and cloud agents that cannot run the local service.
// The caller authenticates with its device credential. Session tokens stay in this process and never reach the model;
// each tool call renews the lease, which is bounded by the project's idle timeout.
import {AgentHub} from './agent-hub.mjs';
import {handleMcpHttp} from './mcp.mjs';
import {createMcpServer} from './mcp-tools.mjs';
const IDLE_ENTRY_MS=6*3600_000,MAX_ENTRIES=1000,MAX_CONCURRENT=16;

export class RemoteMcp{
 constructor(online,{now=Date.now}={}){this.online=online;this.now=now;this.active=new Map();this.hub=null;this.server=null;}
 // Tools reuse the public HTTP API through loopback, so every authorization check stays in one place.
 connect(port){
  if(this.server)return;
  const loopback='http://127.0.0.1:'+port,inner=loopback+this.online.basePath;
  this.hub=new AgentHub({baseUrl:loopback,store:{save:async()=>{}},background:false,now:this.now,fetchImpl:(url,options)=>fetch(inner+url.slice(loopback.length),options)});
  this.server=createMcpServer(this.hub,{local:false});
 }
 prune(){for(const [alias,entry] of this.hub.entries)if(entry.ended||this.now()-entry.usedAt>IDLE_ENTRY_MS)this.hub.entries.delete(alias);}
 async handle(req,res,{port}){
  const refuse=(status,message)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',Connection:'close',...(status===401?{'WWW-Authenticate':'Bearer'}:{})});res.end(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32600,message}}));};
  // Browsers must not reach this endpoint, even from the platform's own origin.
  if(req.headers.origin)return refuse(403,'Browser requests are not allowed.');
  const raw=req.headers.authorization?.replace(/^Bearer /,'')||'';let auth;
  try{auth=await this.online.devices.authenticate(raw);}catch(error){return refuse(error.status||500,error.status?error.message:'Account verification failed.');}
  const id=auth.device.id,count=this.active.get(id)||0;
  if(count>=MAX_CONCURRENT)return refuse(429,'Too many concurrent requests from this computer.');
  this.connect(port);this.prune();
  if(this.hub.entries.size>=MAX_ENTRIES)return refuse(503,'The service is busy. Try again later.');
  this.active.set(id,count+1);this.online.sync.touch(auth.device);
  try{await handleMcpHttp(this.server,req,res,{owner:id,deviceToken:raw,log:message=>console.error('Remote MCP: '+String(message).split('\n')[0].slice(0,300))});}
  finally{const left=this.active.get(id)-1;if(left>0)this.active.set(id,left);else this.active.delete(id);}
 }
}
