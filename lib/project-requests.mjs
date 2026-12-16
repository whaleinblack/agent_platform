// Projects an agent prepares for its user. A paired computer may only submit a request; the project is created when the
// same account answers it from a signed-in browser or desktop session.
import {randomUUID} from 'node:crypto';
import {safeRemote} from './device-sync.mjs';
const TTL_MS=15*60_000,KEEP_MS=3600_000,MAX_PENDING=5;
const fail=(message,status=400,code='INVALID_PROJECT_REQUEST')=>{throw Object.assign(Error(message),{status,details:{code}});};
const str=(value,label,max)=>{if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))fail('Invalid '+label+'.');return value.trim();};
const optional=(value,label,max)=>value===undefined||value===null||value===''?'':str(value,label,max);
// How this computer reads the repository. Key paths stay on the computer and are never accepted here.
const ACCESS=['public','cli','gh','ssh_key','none'];

export class ProjectRequests{
 constructor(online){this.online=online;this.c=online.coordinator;}
 state(request){return request.state==='pending'&&Date.parse(request.expiresAt)<=this.c.now()?'expired':request.state;}
 view(request){const {userId,...value}=request;return {...value,state:this.state(request)};}
 pending(userId){return (this.c.state.projectRequests||[]).filter(r=>r.userId===userId&&this.state(r)==='pending').map(r=>this.view(r));}
 get(auth,id){const request=this.c.state.projectRequests?.find(r=>r.id===id&&r.deviceId===auth.device.id&&r.userId===auth.user.id);if(!request)fail('Project request not found.',404,'NOT_FOUND');return {request:this.view(request)};}
 async create(auth,input){
  const agentId=str(input.agentId,'agent ID',120),access=input.access??'none';if(!/^[\w.:-]+$/.test(agentId)||!ACCESS.includes(access))fail('Invalid agent ID or repository access.');
  const value={agentId,authorization:str(input.authorization,'authorization',500),name:str(input.name,'project name',100),description:optional(input.description,'description',2000),repository:safeRemote(input.repository)||'',access,directory:optional(input.directory,'directory',2000)};
  return this.c.mutate(state=>{
   const now=this.c.now();state.projectRequests=(state.projectRequests||[]).filter(r=>now-Date.parse(r.createdAt)<KEEP_MS);
   if(state.projectRequests.filter(r=>r.deviceId===auth.device.id&&this.state(r)==='pending').length>=MAX_PENDING)fail('Too many project requests are waiting for an answer.',429,'RATE_LIMITED');
   const request={id:randomUUID(),userId:auth.user.id,deviceId:auth.device.id,deviceName:auth.device.name,...value,state:'pending',createdAt:new Date(now).toISOString(),expiresAt:new Date(now+TTL_MS).toISOString()};
   state.projectRequests.push(request);return {request:this.view(request)};
  });
 }
 async answer(account,id,input,{approve}){
  const userId=account.principal.userId,take=state=>{const r=state.projectRequests?.find(r=>r.id===id&&r.userId===userId);if(!r)fail('Project request not found.',404,'NOT_FOUND');return r;};
  const name=approve&&input.name!==undefined?str(input.name,'project name',100):undefined;
  const request=await this.c.mutate(state=>{
   const r=take(state);if(this.state(r)!=='pending')fail('This request was already answered or has expired.',409,'REQUEST_CLOSED');
   if(approve&&!state.devices?.some(d=>d.id===r.deviceId&&d.userId===userId&&!d.revokedAt))fail('Computer authorization was revoked.',409,'DEVICE_REVOKED');
   // Reserved before creation, so that two answers cannot create two projects.
   r.state=approve?'creating':'refused';if(name)r.name=name;return {...r};
  });
  if(!approve)return {request:this.view(request)};
  try{
   const project=await this.c.createProject({name:request.name,description:request.description,root:'',repositories:request.repository?[{value:request.repository}]:[],localDirectories:request.directory?[{deviceId:request.deviceId,deviceName:request.deviceName,path:request.directory}]:[]},account.token);
   await this.c.mutate(state=>{const r=take(state);r.state='approved';r.projectId=project.id;});
   return {project:this.online.projectView(project,account.principal)};
  }catch(error){await this.c.mutate(state=>{take(state).state='pending';});throw error;}
 }
}
