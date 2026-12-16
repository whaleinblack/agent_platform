// Sign-in of the Windows client through the browser (authorization code with PKCE and a loopback redirect, RFC 8252).
// The signed-in web page confirms, the code goes to a port on that same computer, and only the program that started the
// sign-in can exchange it. The client gets its own credential, listed and revocable under "my computers".
import {createHash,randomBytes,randomUUID} from 'node:crypto';
const digest=value=>createHash('sha256').update(value).digest('hex'),challengeOf=value=>createHash('sha256').update(value).digest('base64url');
const fail=(message,status=400,code='INVALID_APP_SIGN_IN')=>{throw Object.assign(Error(message),{status,details:{code}});};
const CODE_MS=60_000,UNUSED_MS=30*24*3600_000,TOUCH_MS=600_000,MAX_PER_USER=20;
const view=({id,name,createdAt,lastSeenAt})=>({id,name,createdAt,lastSeenAt});
export class AppAccess{
 constructor(online){this.online=online;this.c=online.coordinator;this.codes=new Map();}
 live(session){return !!session&&this.c.now()-Date.parse(session.lastSeenAt)<UNUSED_MS;}
 approve(principal,input){
  const name=typeof input.name==='string'?input.name.trim():'';if(!name||name.length>100||/[\x00-\x1f\x7f]/.test(name))fail('Use a computer name of 1–100 characters.');
  if(typeof input.challenge!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(input.challenge))fail('Invalid sign-in request.');
  const now=this.c.now();for(const [key,entry] of this.codes)if(entry.expiresAt<=now||entry.userId===principal.userId)this.codes.delete(key);
  const code=randomBytes(32).toString('base64url');this.codes.set(digest(code),{userId:principal.userId,username:principal.username,challenge:input.challenge,name,expiresAt:now+CODE_MS});return {code};
 }
 async exchange(input){
  const key=typeof input.code==='string'?digest(input.code):'',entry=this.codes.get(key);this.codes.delete(key);
  if(!entry||entry.expiresAt<=this.c.now()||typeof input.verifier!=='string'||!/^[A-Za-z0-9_-]{43,128}$/.test(input.verifier)||challengeOf(input.verifier)!==entry.challenge)fail('The sign-in expired. Start again.',401,'APP_SIGN_IN_EXPIRED');
  const token='app_'+randomBytes(32).toString('base64url'),at=new Date(this.c.now()).toISOString();
  await this.c.mutate(state=>{
   const all=(state.appSessions||[]).filter(s=>this.live(s)),own=all.filter(s=>s.userId===entry.userId).sort((a,b)=>b.lastSeenAt.localeCompare(a.lastSeenAt)).slice(MAX_PER_USER-1);
   state.appSessions=[...all.filter(s=>!own.includes(s)),{id:randomUUID(),userId:entry.userId,username:entry.username,name:entry.name,createdAt:at,lastSeenAt:at,tokenHash:digest(token)}];
  });
  return {token};
 }
 find(raw){const session=(this.c.state.appSessions||[]).find(s=>s.tokenHash===digest(raw));return this.live(session)?session:null;}
 async authenticate(raw){
  const session=this.find(raw);if(!session)fail('Sign in again.',401,'AUTH_REQUIRED');
  // The central account service decides on every request whether the account may still use the platform.
  const user=await this.online.identity.lookupUser({id:session.userId});if(!user)fail('This account is not authorized for the collaboration platform.',403,'APP_ACCESS_REQUIRED');
  if(this.c.now()-Date.parse(session.lastSeenAt)>TOUCH_MS)await this.c.mutate(state=>{const current=state.appSessions?.find(s=>s.id===session.id);if(current)current.lastSeenAt=new Date(this.c.now()).toISOString();});
  return {session,user};
 }
 list(principal){return {sessions:(this.c.state.appSessions||[]).filter(s=>s.userId===principal.userId&&this.live(s)).map(view)};}
 async revoke(userId,id){
  if(!(this.c.state.appSessions||[]).some(s=>s.id===id&&s.userId===userId))fail('Sign-in not found.',404,'NOT_FOUND');
  await this.c.mutate(state=>{state.appSessions=state.appSessions.filter(s=>!(s.id===id&&s.userId===userId));});return {revoked:true};
 }
}
