import {DeviceAccess} from './device-access.mjs';
import {AppAccess} from './app-access.mjs';
import {DeviceSync} from './device-sync.mjs';
import {ProjectRequests} from './project-requests.mjs';
import {pluralMetadata} from './project-metadata.mjs';
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {projectRole,permissionsFor,requirePermission,onlineProject} from './project-access.mjs';
const error=(message,status=403,code='FORBIDDEN')=>Object.assign(Error(message),{status,details:{code}});
const hash=value=>createHash('sha256').update(value).digest('hex');
const equal=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y);};
export function identityCookie(header=''){
 const values=header.split(';').map(s=>s.trim()).filter(s=>s.startsWith('chufa_session='));
 return values.length===1&&/^chufa_session=[A-Za-z0-9_-]{43}$/.test(values[0])?values[0]:'';
}
export class IdentityClient {
 constructor({baseUrl='http://127.0.0.1:4193',token,fetchImpl=fetch}){
  const url=new URL(baseUrl);if(url.protocol!=='http:'||!['127.0.0.1','localhost'].includes(url.hostname)||url.pathname!=='/'||url.username||url.password||url.search||url.hash)throw Error('Identity authority must be a local HTTP origin.');
  if(typeof token!=='string'||token.length<32)throw Error('A dedicated identity client credential is required.');
  this.base=url.origin;this.token=token;this.fetch=fetchImpl;
 }
 async request(path,cookie='',{eligibility=false}={}){
  let response;try{response=await this.fetch(this.base+path,{headers:{Authorization:'Bearer '+this.token,...(cookie?{Cookie:cookie}:{})},redirect:'error',signal:AbortSignal.timeout(3000)});}catch{throw error('Account verification is temporarily unavailable.',503,'IDENTITY_UNAVAILABLE');}
  if(eligibility&&!response.ok){
   let code;try{code=(await response.json()).code;}catch{}
   const reasons={USER_NOT_FOUND:[404,'Account not found. Use the exact login username.'],APP_ACCESS_REQUIRED:[403,'This account has no collaboration platform service access.'],ACCOUNT_DISABLED:[403,'This account is disabled.'],PASSWORD_CHANGE_REQUIRED:[403,'This account must change its temporary password before joining.']};
   const reason=reasons[code];if(reason&&response.status===reason[0])throw error(reason[1],reason[0],code);
   throw error('Account verification is temporarily unavailable.',503,'IDENTITY_UNAVAILABLE');
  }
  if(response.status===401){if(path.startsWith('/internal/session?'))return null;throw error('Account verification is temporarily unavailable.',503,'IDENTITY_UNAVAILABLE');}
  if(response.status===404)return null;
  if(response.status===403){let code;try{code=(await response.json()).code;}catch{}if(code==='PASSWORD_CHANGE_REQUIRED')throw error('This account must change its temporary password.',403,code);if(['FORBIDDEN','CLIENT_SCOPE_REQUIRED','AUTH_REQUIRED'].includes(code))throw error('Account verification is temporarily unavailable.',503,'IDENTITY_UNAVAILABLE');throw error('This account is not authorized for the collaboration platform.',403,'APP_ACCESS_REQUIRED');}
  if(!response.ok)throw error('Account verification is temporarily unavailable.',503,'IDENTITY_UNAVAILABLE');
  try{return await response.json();}catch{throw error('Account verification returned invalid data.',503,'IDENTITY_UNAVAILABLE');}
 }
 checkUser(user){if(!user||typeof user.id!=='string'||!user.id||typeof user.username!=='string'||!user.username)throw error('Account verification returned invalid data.',503,'IDENTITY_UNAVAILABLE');if(user.passwordChangeRequired)throw error('This account must change its temporary password.',403,'PASSWORD_CHANGE_REQUIRED');return {id:user.id,username:user.username,role:user.role};}
 async session(cookie){const safe=identityCookie(cookie);if(!safe)return null;const value=await this.request('/internal/session?service=agents',safe);if(!value)return null;if(typeof value.sessionId!=='string'||!value.sessionId)throw error('Account verification returned invalid data.',503,'IDENTITY_UNAVAILABLE');return {...value,user:this.checkUser(value.user)};}
 async lookupInvitee({id,username}){
  if((id!==undefined)===(username!==undefined))throw error('Supply exactly one account identifier.',400,'INVALID_IDENTITY');
  const identifier=id??username;if(typeof identifier!=='string'||!identifier||identifier.length>320||/[\x00-\x1f\x7f]/.test(identifier))throw error('Invalid account identifier.',400,'INVALID_IDENTITY');
  const query=new URLSearchParams({service:'agents',purpose:'project-invite',...(id!==undefined?{id}:{username})});
  const value=await this.request('/internal/user?'+query,'',{eligibility:true});const user=this.checkUser(value?.user);
  if(id!==undefined&&user.id!==id)throw error('Account verification returned invalid data.',503,'IDENTITY_UNAVAILABLE');return user;
 }
 async lookupUser({id,username}){
  const identifier=id||username;if(typeof identifier!=='string'||!identifier||identifier.length>320||/[\x00-\x1f\x7f]/.test(identifier))throw error('Invalid account identifier.',400,'INVALID_IDENTITY');
  const query=new URLSearchParams({service:'agents',...(id?{id}:{username})});const value=await this.request('/internal/user?'+query);
  return value?.user?this.checkUser(value.user):null;
 }
}
export class OnlineAccess {
 constructor(coordinator,{identity,origin='https://chufa.wang',basePath='/agents'}){
  const url=new URL(origin);if(url.origin!==origin||!['https:','http:'].includes(url.protocol))throw Error('Use an exact public origin.');
  if(!/^\/[a-z0-9-]+$/.test(basePath))throw Error('Invalid application base path.');
  this.coordinator=coordinator;this.identity=identity;this.origin=origin;this.basePath=basePath;this.devices=new DeviceAccess(this);this.apps=new AppAccess(this);this.sync=new DeviceSync(this);this.requests=new ProjectRequests(this);
 }
 csrf(session){return 'csrf_'+createHmac('sha256',this.coordinator.ownerToken).update(session.user.id+'\0'+session.sessionId).digest('base64url');}
 async sessionPayload(req){
  const raw=req.headers.authorization?.replace(/^Bearer /,'')||'',links={loginUrl:'/account/?next='+this.basePath+'/',logoutUrl:'/account/api/logout'};
  if(raw.startsWith('app_')&&!req.headers.cookie)try{const {user}=await this.apps.authenticate(raw);return {mode:'online',authenticated:true,user,token:raw,...links};}catch(e){if([401,403].includes(e.status))return {mode:'online',authenticated:false,...(e.status===403?{code:e.details?.code||'APP_ACCESS_REQUIRED'}:{}),...links};throw e;}
  try{const session=await this.identity.session(req.headers.cookie||'');return {mode:'online',authenticated:!!session,...(session?{user:session.user,token:this.csrf(session)}:{}),loginUrl:'/account/?next='+this.basePath+'/',logoutUrl:'/account/api/logout'};}
  catch(e){if(e.status===403)return {mode:'online',authenticated:false,code:e.details?.code||'APP_ACCESS_REQUIRED',loginUrl:'/account/?next='+this.basePath+'/',logoutUrl:'/account/api/logout'};throw e;}
 }
 async authenticate(req,{write=false,allowAgent=true}={}){
  const raw=req.headers.authorization?.replace(/^Bearer /,'')||'';
  // The Windows client's own credential. Browsers never hold one, so it needs no protection against forged requests.
  if(raw.startsWith('app_')){
   const {session,user}=await this.apps.authenticate(raw),token='request_'+randomBytes(32).toString('hex'),principal={userId:user.id,username:user.username,accountRole:user.role};
   this.coordinator.requestActors.set(token,principal);return {token,principal,user,csrfToken:raw,appSession:session.id,release:()=>this.coordinator.requestActors.delete(token)};
  }
  if(allowAgent&&raw&&!raw.startsWith('csrf_')){
   if(this.coordinator.owner(raw))throw error('Account sign-in is required.',401,'AUTH_REQUIRED');
   const principal=this.coordinator.principal(raw);if(principal.owner||principal.userId||!principal.issuedByUserId)throw error('An online agent credential is required.',401,'AUTH_REQUIRED');
   if(!await this.identity.lookupUser({id:principal.issuedByUserId})){
    await this.coordinator.mutate(state=>{for(const session of state.sessions.filter(s=>s.issuedByUserId===principal.issuedByUserId))this.coordinator.close(state,session,'cancelled','Central account access was revoked.');});
    throw error('The sponsoring account is no longer authorized.',403,'APP_ACCESS_REQUIRED');
   }
   return {token:raw,principal,release(){}};
  }
  const session=await this.identity.session(req.headers.cookie||'');if(!session)throw error('Account sign-in is required.',401,'AUTH_REQUIRED');
  if(write&&(req.headers.origin!==this.origin||req.headers['sec-fetch-site']==='cross-site'||!equal(raw,this.csrf(session))))throw error('Reload the page before submitting changes.',403,'INVALID_CSRF');
  const token='request_'+randomBytes(32).toString('hex'),principal={userId:session.user.id,username:session.user.username,accountRole:session.user.role};
  this.coordinator.requestActors.set(token,principal);
  return {token,principal,user:session.user,csrfToken:this.csrf(session),release:()=>this.coordinator.requestActors.delete(token)};
 }
 // A paired computer reads its owner's projects with a request-scoped actor; callers must restrict it to GET routes.
 async deviceReader(raw){const {device,user}=await this.devices.authenticate(raw);this.sync.touch(device);const token='request_'+randomBytes(32).toString('hex'),principal={userId:user.id,username:user.username};this.coordinator.requestActors.set(token,principal);return {token,principal,release:()=>this.coordinator.requestActors.delete(token)};}
 projectView(project,principal){const plural=pluralMetadata(project,{localDeviceId:'unassigned',localDeviceName:'Imported computer'});plural.localDirectories=plural.localDirectories.map(row=>({...row,deviceName:this.coordinator.state.devices?.find(d=>d.id===row.deviceId)?.name||row.deviceName}));return onlineProject({...project,...plural},principal);}
 projects(principal){return this.coordinator.visibleProjects().filter(p=>(principal.userId||p.id===principal.projectId)&&permissionsFor(projectRole(p,principal)).read).map(p=>this.projectView(p,principal));}
 check(id,principal,action='read'){if(!principal.userId&&principal.projectId!==id)throw error('Project not found.',404,'NOT_FOUND');return requirePermission(this.coordinator.project(id),principal,action);}
 memberList(id,principal){const project=this.coordinator.project(id);this.check(id,principal);return {members:[{userId:project.ownerUserId,username:project.ownerUsername,role:'owner'},...(project.members||[])],revision:project.membershipRevision||0};}
 async editMember(id,principal,input,targetId=null,{remove=false}={}){
  this.check(id,principal,'manageMembers');let target;
  if(!remove){if(!['admin','editor','viewer'].includes(input.role))throw error('Choose administrator, editor or viewer.',400,'INVALID_ROLE');target=await this.identity.lookupInvitee(targetId?{id:targetId}:{username:input.username});if(!target)throw error('Account verification returned invalid data.',503,'IDENTITY_UNAVAILABLE');}
  await this.coordinator.mutate(state=>{
   this.coordinator.expire(state);const project=this.coordinator.project(id,state);requirePermission(project,principal,'manageMembers');if(project.deletedAt)throw error('Project was deleted.',410,'PROJECT_DELETED');
   if(!Number.isInteger(input.baseRevision)||input.baseRevision!==(project.membershipRevision||0))throw error('Project members changed. Reload before saving.',409,'MEMBERSHIP_CONFLICT');
   const userId=targetId||target?.id;if(userId===project.ownerUserId)throw error('The project owner cannot be removed or demoted.',403,'PROTECTED_OWNER');
   project.members??=[];const index=project.members.findIndex(m=>m.userId===userId);
   if(remove){if(index<0)throw error('Project member not found.',404,'MEMBER_NOT_FOUND');project.members.splice(index,1);}
   else{if(targetId&&index<0)throw error('Project member not found.',404,'MEMBER_NOT_FOUND');if(!targetId&&index>=0)throw error('This user is already a member.',409,'MEMBER_EXISTS');const member={userId:target.id,username:target.username,role:input.role,addedAt:new Date(this.coordinator.now()).toISOString(),addedBy:principal.userId};if(index<0)project.members.push(member);else project.members[index]=member;}
   project.membershipRevision=(project.membershipRevision||0)+1;
   if(remove||input.role==='viewer')for(const session of state.sessions.filter(s=>s.projectId===id&&s.issuedByUserId===userId))this.coordinator.close(state,session,'cancelled','Project access was removed or reduced to read-only.');
   this.coordinator.event(state,id,'project.membersUpdated',{userId,role:remove?null:input.role,by:principal.userId,revision:project.membershipRevision});
  });return this.memberList(id,principal);
 }
 async editDirectories(id,principal,input){
  this.check(id,principal,'edit');
  if(!Array.isArray(input.entries)||input.entries.length>100)throw error('Use up to 100 local directories.',400,'INVALID_DIRECTORIES');
  const entries=pluralMetadata({localDirectories:input.entries.map(row=>({...row,deviceId:input.deviceId}))}).localDirectories;
  await this.coordinator.mutate(state=>{
   const project=this.coordinator.project(id,state);requirePermission(project,principal,'edit');if(project.deletedAt)throw error('Project was deleted.',410,'PROJECT_DELETED');
   const device=state.devices?.find(d=>d.id===input.deviceId&&d.userId===principal.userId&&!d.revokedAt);if(!device)throw error('Choose one of your authorized computers.',403,'DEVICE_PERMISSION_REQUIRED');
   if(!Number.isInteger(input.baseRevision)||input.baseRevision!==(project.settingsRevision||0))throw error('Project settings changed. Reload before saving.',409,'SETTINGS_CONFLICT');
   const others=pluralMetadata(project,{localDeviceId:'unassigned',localDeviceName:'Imported computer'}).localDirectories.filter(row=>row.deviceId!==device.id&&!(row.deviceId==='unassigned'&&entries.some(entry=>entry.id===row.id)));
   const next=pluralMetadata({localDirectories:[...others,...entries.map(row=>({...row,deviceName:device.name}))]}).localDirectories;
   project.localDirectories=next;project.settingsRevision=(project.settingsRevision||0)+1;project.updatedAt=new Date(this.coordinator.now()).toISOString();
   this.coordinator.event(state,id,'project.updated',{id,settingsRevision:project.settingsRevision,deviceId:device.id});
  });return {project:this.projectView(this.coordinator.project(id),principal)};
 }
 async issueRegistration(id,principal){
  this.check(id,principal,'issueAgents');const token='join_'+randomBytes(32).toString('hex'),at=this.coordinator.now(),expiresAt=new Date(at+15*60000).toISOString();
  await this.coordinator.mutate(state=>{const project=this.coordinator.project(id,state);requirePermission(project,principal,'issueAgents');state.agentRegistrations??=[];state.agentRegistrations.push({hash:hash(token),projectId:id,userId:principal.userId,expiresAt});this.coordinator.event(state,id,'agent.registrationIssued',{by:principal.userId,expiresAt});});
  return {registration:{token,projectId:id,baseUrl:this.origin+this.basePath,expiresAt}};
 }
 async joinIdentity(req,input){
  delete input._issuedByUserId;delete input._deviceId;delete input._username;delete input._deviceName;
  const raw=req.headers.authorization?.replace(/^Bearer /,'')||'';
  if(raw.startsWith('device_')){const {device,user}=await this.devices.authenticate(raw);requirePermission(this.coordinator.project(input.projectId),{userId:user.id},'edit');return {_issuedByUserId:user.id,_deviceId:device.id,_username:user.username,_deviceName:device.name};}
  return {_issuedByUserId:await this.registration(input)};
 }
 async registration(input){
  if(typeof input.registrationToken!=='string')throw error('A registration authorization is required.',401,'REGISTRATION_REQUIRED');
  const digest=hash(input.registrationToken),grant=this.coordinator.state.agentRegistrations?.find(g=>g.hash===digest&&g.projectId===input.projectId&&!g.usedAt&&Date.parse(g.expiresAt)>this.coordinator.now());
  if(!grant)throw error('Registration authorization expired or was already used.',401,'REGISTRATION_REQUIRED');
  if(!await this.identity.lookupUser({id:grant.userId}))throw error('The sponsoring account is unavailable.',403,'APP_ACCESS_REQUIRED');
  requirePermission(this.coordinator.project(input.projectId),{userId:grant.userId},'issueAgents');
  // Reserve before asynchronous join so a capability cannot create two sessions.
  await this.coordinator.mutate(state=>{const current=state.agentRegistrations.find(g=>g.hash===digest);if(current.usedAt||Date.parse(current.expiresAt)<=this.coordinator.now())throw error('Registration authorization was already used.',409,'REGISTRATION_USED');requirePermission(this.coordinator.project(input.projectId,state),{userId:current.userId},'issueAgents');current.usedAt=new Date(this.coordinator.now()).toISOString();});
  return grant.userId;
 }
}
