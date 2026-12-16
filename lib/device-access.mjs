import {createHash,randomBytes,randomUUID} from 'node:crypto';
const digest=v=>createHash('sha256').update(v).digest('hex');
const fail=(message,status=400,code='INVALID_DEVICE')=>{throw Object.assign(Error(message),{status,details:{code}});};
const nameOf=v=>{if(typeof v!=='string'||!v.trim()||v.length>100||/[\x00-\x1f\x7f]/.test(v))fail('Use a computer name of 1–100 characters.');return v.trim();};
const view=({id,name,createdAt,lastSeenAt,revokedAt})=>({id,name,createdAt,lastSeenAt,...(revokedAt?{revokedAt}:{})});
export class DeviceAccess {
 constructor(online){this.online=online;this.c=online.coordinator;this.windowStart=0;this.starts=0;this.checks=0;}
 async begin(input){
  const now=this.c.now();if(now-this.windowStart>=60000){this.windowStart=now;this.starts=0;this.checks=0;}if(++this.starts>30)fail('Too many pairing requests. Try again in a minute.',429,'RATE_LIMITED');
  const name=nameOf(input.name||'My computer'),deviceCode=randomBytes(32).toString('base64url'),userCode=randomBytes(6).toString('hex').toUpperCase(),expiresAt=new Date(now+600000).toISOString();
  await this.c.mutate(state=>{state.devicePairings=(state.devicePairings||[]).filter(p=>Date.parse(p.expiresAt)>now&&!p.usedAt);if(state.devicePairings.length>=100)fail('Too many pending pairings.',429);state.devicePairings.push({deviceHash:digest(deviceCode),codeHash:digest(userCode),name,expiresAt,lastPollAt:0});});
  return {userCode,deviceCode,verifyUrl:this.online.origin+this.online.basePath+'/?pair='+userCode,expiresAt,interval:3};
 }
 async approve(principal,input){
  if(!principal.userId)fail('Sign in to approve a computer.',401,'AUTH_REQUIRED');
  const now=this.c.now();if(now-this.windowStart>=60000){this.windowStart=now;this.starts=0;this.checks=0;}if(++this.checks>60)fail('Too many confirmation attempts.',429,'RATE_LIMITED');
  const code=typeof input.userCode==='string'?input.userCode.replaceAll('-','').toUpperCase():'';if(!/^[0-9A-F]{12}$/.test(code))fail('Invalid pairing code.');
  return this.c.mutate(state=>{const p=state.devicePairings?.find(p=>p.codeHash===digest(code)&&!p.usedAt&&Date.parse(p.expiresAt)>this.c.now());if(!p)fail('Pairing expired. Start again.',404,'PAIR_EXPIRED');if(p.userId)fail('Pairing was already approved.',409,'PAIR_APPROVED');p.userId=principal.userId;p.username=principal.username;p.name=input.name===undefined?p.name:nameOf(input.name);return {approved:true,name:p.name};});
 }
 async poll(input){
  if(typeof input.deviceCode!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(input.deviceCode))fail('Invalid device code.',401);
  const token='device_'+randomBytes(32).toString('base64url');
  return this.c.mutate(state=>{const p=state.devicePairings?.find(p=>p.deviceHash===digest(input.deviceCode)&&!p.usedAt&&Date.parse(p.expiresAt)>this.c.now());if(!p)fail('Pairing expired or completed.',401,'PAIR_EXPIRED');if(p.lastPollAt&&this.c.now()-p.lastPollAt<2500)fail('Poll no faster than the supplied interval.',429,'SLOW_DOWN');p.lastPollAt=this.c.now();if(!p.userId)return {pending:true};
   p.usedAt=new Date(this.c.now()).toISOString();const device={id:randomUUID(),userId:p.userId,username:p.username,name:p.name,createdAt:p.usedAt,lastSeenAt:p.usedAt,tokenHash:digest(token)};(state.devices??=[]).push(device);return {device:view(device),token};});
 }
 async authenticate(raw){
  if(!raw.startsWith('device_'))fail('Run CLI login to pair this computer.',401,'DEVICE_REQUIRED');
  const device=this.c.state.devices?.find(d=>d.tokenHash===digest(raw)&&!d.revokedAt);if(!device)fail('Computer authorization was revoked. Log in again.',401,'DEVICE_REVOKED');
  const user=await this.online.identity.lookupUser({id:device.userId});if(!user)fail('The computer owner is no longer authorized.',403,'APP_ACCESS_REQUIRED');
  return {device,user};
 }
 list(principal){return {devices:(this.c.state.devices||[]).filter(d=>d.userId===principal.userId).map(view)};}
 async edit(principal,id,input,{revoke=false}={}){
  return this.c.mutate(state=>{const device=state.devices?.find(d=>d.id===id&&d.userId===principal.userId);if(!device)fail('Computer not found.',404,'NOT_FOUND');if(revoke){device.revokedAt??=new Date(this.c.now()).toISOString();for(const s of state.sessions.filter(s=>s.deviceId===id))this.c.close(state,s,'cancelled','Computer authorization was revoked.');}else{if(device.revokedAt)fail('Computer authorization was revoked.',409);device.name=nameOf(input.name);for(const s of state.sessions.filter(s=>s.deviceId===id)){s.deviceName=device.name;this.c.event(state,s.projectId,'agent.updated',Object.fromEntries(Object.entries(s).filter(([key])=>key!=='tokenHash')));}}return {device:view(device)};});
 }
}
