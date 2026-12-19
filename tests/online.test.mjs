import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {Coordinator} from '../lib/coordinator.mjs';import {OnlineAccess} from '../lib/online-access.mjs';import {createHttpServer} from '../lib/http-server.mjs';
async function fixture(t){
 const dir=await mkdtemp(path.join(os.tmpdir(),'online-platform-'));const c=await new Coordinator(dir,{metadataOnly:true}).init();
 const users=new Map([['preview',{id:'usr_preview',username:'preview',role:'admin'}],['bob',{id:'usr_bob',username:'bob',role:'admin'}],['viewer',{id:'usr_viewer',username:'viewer',role:'member'}]]),disabled=new Set();
 const identity={async session(cookie){const name=[...users.keys()].find(n=>cookie==='chufa_session='+n[0].repeat(43));return name&&!disabled.has(name)?{user:users.get(name),sessionId:'sess_'+name}:null;},async lookupUser(query){return [...users.values()].find(u=>(query.id?u.id===query.id:u.username===query.username)&&!disabled.has(u.username))||null;}};
 const inviteLookups=[];identity.lookupInvitee=async function(query){inviteLookups.push(query);const user=await this.lookupUser(query);if(!user)throw Object.assign(Error('Account not found.'),{status:404,details:{code:'USER_NOT_FOUND'}});return user;};
 const online=new OnlineAccess(c,{identity,origin:'https://chufa.wang'}),server=createHttpServer(c,path.resolve('public'),{port:0,online});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://localhost:'+server.address().port+'/agents';
 t.after(async()=>{await new Promise(r=>{server.close(r);server.closeAllConnections();});await rm(dir,{recursive:true,force:true});});
 const tokens=new Map();const cookie=name=>'chufa_session='+name[0].repeat(43);
 async function call(route,{user,token,method='GET',body,origin='https://chufa.wang',headers={}}={}){const response=await fetch(base+route,{method,headers:{...(user?{Cookie:cookie(user)}:{}),...((token||tokens.get(user))?{Authorization:'Bearer '+(token||tokens.get(user))}:{}),...(body===undefined?{}:{'Content-Type':'application/json',Origin:origin}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'manual'});let data;try{data=await response.json();}catch{data=null;}return {response,status:response.status,data};}
 for(const user of users.keys()){const r=await call('/api/auth/session',{user});assert.equal(r.data.authenticated,true);tokens.set(user,r.data.token);}
 const create=async(user,name='Private')=>{const r=await call('/api/projects',{user,method:'POST',body:{name,root:'I:\\unavailable\\repo',installPolicy:true}});assert.equal(r.status,201,JSON.stringify(r.data));return r.data.project;};
 return {c,online,call,create,tokens,cookie,base,users,disabled,identity,inviteLookups};
}
test('online shell and sign-in are public, project list is private and owner bootstrap never escapes',async t=>{
 const f=await fixture(t);assert.equal((await f.call('/')).status,200);assert.equal((await f.call('/api/auth/session')).data.authenticated,false);
 assert.equal((await f.call('/api/projects')).status,401);assert.equal((await f.call('/api/bootstrap',{token:f.c.ownerToken})).status,401);
 assert.equal((await f.call('/api/owner/ticket',{user:'preview',method:'POST',body:{}})).status,403);
 const p=await f.create('preview');assert.equal(p.ownerUserId,'usr_preview');assert.equal(p.ownerUsername,'preview');assert.equal(p.filesystemMode,'metadata');assert.equal(p.role,'owner');
 assert.equal((await f.call('/api/projects',{user:'preview'})).data.projects.length,1);assert.equal((await f.call('/api/projects',{user:'bob'})).data.projects.length,0);
 assert.equal((await f.call('/api/projects/'+p.id,{user:'bob',headers:{'X-Identity-User':'preview'}})).status,404);
 const boot=await f.call('/api/bootstrap',{user:'preview'});assert.notEqual(boot.data.token,f.c.ownerToken);assert.equal(boot.data.user.username,'preview');
 assert.equal((await f.call('/api/projects',{user:'preview',method:'POST',body:{name:'Bad'},origin:'https://evil.invalid'})).status,403);
 assert.equal((await f.call('/api/projects',{user:'preview',token:'csrf_wrong',method:'POST',body:{name:'Bad'}})).status,403);
});
test('project roles and membership revisions protect private data, owner and mutations',async t=>{
 const f=await fixture(t),p=await f.create('preview'),route='/api/projects/'+p.id;
 let r=await f.call(route+'/members',{user:'preview',method:'POST',body:{username:'bob',role:'viewer',baseRevision:0}});assert.equal(r.status,200);assert.equal(r.data.revision,1);
 assert.equal((await f.call(route,{user:'bob'})).data.project.role,'viewer');assert.equal((await f.call(route+'/notes',{user:'bob',method:'POST',body:{title:'No',text:'No'}})).status,403);
 assert.equal((await f.call(route,{user:'bob',method:'PATCH',body:{baseRevision:0,name:'No'}})).status,403);
 assert.equal((await f.call(route+'/delete',{user:'bob',method:'POST',body:{baseRevision:0}})).status,403);
 assert.equal((await f.call(route+'/members',{user:'preview',method:'POST',body:{username:'viewer',role:'editor',baseRevision:0}})).status,409);
 r=await f.call(route+'/members/usr_bob',{user:'preview',method:'PATCH',body:{role:'editor',baseRevision:1}});assert.equal(r.status,200);
 assert.equal((await f.call(route+'/notes',{user:'bob',method:'POST',body:{title:'Work',text:'Done'}})).status,201);
 assert.equal((await f.call(route+'/members/usr_preview/remove',{user:'bob',method:'POST',body:{baseRevision:2}})).status,403);
 r=await f.call(route+'/members/usr_bob',{user:'preview',method:'PATCH',body:{role:'admin',baseRevision:2}});assert.equal(r.status,200);
 assert.equal((await f.call(route,{user:'bob',method:'PATCH',body:{baseRevision:0,name:'Admin update'}})).status,200);
 assert.equal((await f.call(route+'/delete',{user:'bob',method:'POST',body:{baseRevision:1}})).status,403);
 assert.equal((await f.call(route+'/members/usr_preview/remove',{user:'bob',method:'POST',body:{baseRevision:3}})).data.code,'PROTECTED_OWNER');
 assert.equal((await f.call(route+'/members',{user:'preview',method:'POST',body:{username:'unknown',role:'viewer',baseRevision:3}})).status,404);
});
test('online agent registration is explicit, single-use and cannot cross projects or manage users',async t=>{
 const f=await fixture(t),p=await f.create('preview'),other=await f.create('preview','Other'),route='/api/projects/'+p.id;
 assert.equal((await f.call('/api/agents/join',{method:'POST',body:{projectId:p.id,agentId:'rogue',task:'No',files:[],_issuedByUserId:'usr_preview'}})).status,401);
 const issued=await f.call(route+'/agent-access',{user:'preview',method:'POST',body:{}});assert.equal(issued.status,200);const registrationToken=issued.data.registration.token;
 const joined=await f.call('/api/agents/join',{method:'POST',body:{projectId:p.id,agentId:'agent',task:'Work',files:['src/A.mjs'],registrationToken}});assert.equal(joined.status,201,JSON.stringify(joined.data));const a=joined.data.session;assert.equal(a.issuedByUserId,'usr_preview');assert.deepEqual(a.claimedFiles,['src/a.mjs']);
 assert.equal((await f.call('/api/agents/join',{method:'POST',body:{projectId:p.id,agentId:'reuse',task:'No',files:[],registrationToken}})).status,401);
 assert.deepEqual((await f.call('/api/projects',{token:a.token})).data.projects.map(x=>x.id),[p.id]);assert.equal((await f.call('/api/projects/'+other.id,{token:a.token})).status,403);
 assert.equal((await f.call(route,{token:a.token,method:'PATCH',body:{baseRevision:0,name:'No'}})).status,403);
 assert.equal((await f.call(route+'/members',{token:a.token,method:'POST',body:{username:'bob',role:'admin',baseRevision:0}})).status,403);
 assert.equal((await f.call('/api/sessions/'+a.id+'/heartbeat',{token:a.token,method:'POST',body:{state:'working'}})).status,200);
});
test('removal revokes active agent access and wakes long polls without leaking later events',async t=>{
 const f=await fixture(t),p=await f.create('preview'),route='/api/projects/'+p.id;
 await f.call(route+'/members',{user:'preview',method:'POST',body:{username:'bob',role:'editor',baseRevision:0}});
 const registrationToken=(await f.call(route+'/agent-access',{user:'bob',method:'POST',body:{}})).data.registration.token;
 const a=(await f.call('/api/agents/join',{method:'POST',body:{projectId:p.id,agentId:'bob-agent',task:'Work',files:[],registrationToken}})).data.session;
 const pending=f.call('/api/sessions/'+a.id+'/events?after='+f.c.state.sequence+'&wait=5000',{token:a.token});
 await new Promise(r=>setTimeout(r,30));const removed=await f.call(route+'/members/usr_bob/remove',{user:'preview',method:'POST',body:{baseRevision:1}});assert.equal(removed.status,200,JSON.stringify(removed.data));
 assert.equal(f.c.session(a.id).status,'cancelled');assert.equal((await pending).status,404);assert.equal((await f.call(route,{user:'bob'})).status,404);
 assert.equal((await f.call('/api/sessions/'+a.id+'/heartbeat',{token:a.token,method:'POST',body:{state:'working'}})).status,404);
});
test('online rules stay role-scoped, local paths cannot access server files and iframe requires membership',async t=>{
 const f=await fixture(t),p=await f.create('preview'),route='/api/projects/'+p.id;
 await f.call(route+'/members',{user:'preview',method:'POST',body:{username:'bob',role:'viewer',baseRevision:0}});
 let r=await f.call(route+'/rules',{user:'preview'});assert.equal(r.status,200);assert.equal(r.data.rules.local.available,false);assert.equal(r.data.rules.permissions.editLocal,false);
 assert.equal((await f.call(route+'/rules',{user:'preview',method:'PATCH',body:{scope:'project',baseRevision:0,text:'Shared'}})).status,200);
 assert.equal((await f.call(route+'/rules',{user:'bob',method:'PATCH',body:{scope:'project',baseRevision:1,text:'No'}})).status,403);
 r=await f.call(route+'/rules',{user:'bob'});const rules=r.data.rules;
 const confirmed=await f.call(route+'/rules/confirm',{user:'bob',method:'POST',body:{revisions:{project:rules.project.revision,local:rules.local.revision,platform:rules.platform.revision}}});assert.equal(confirmed.status,200,JSON.stringify(confirmed.data));assert.equal(confirmed.data.rules.confirmation.confirmedBy,'usr_bob');
 assert.equal((await f.call(route+'/rules',{user:'preview',method:'PATCH',body:{scope:'local',baseRevision:rules.local.revision,text:'Never'}})).status,403);
 assert.equal((await f.call(route+'/roadmap',{user:'bob',method:'PATCH',body:{baseRevision:0,html:'No'}})).status,403);
 assert.equal((await f.call(route+'/roadmap/render')).status,401);assert.equal((await f.call(route+'/roadmap/render',{user:'bob'})).status,200);
});

test('a previously authorized queued writer cannot mutate after membership removal',async t=>{
 const f=await fixture(t),p=await f.create('preview');await f.call('/api/projects/'+p.id+'/members',{user:'preview',method:'POST',body:{username:'bob',role:'admin',baseRevision:0}});
 const token='trusted-test-actor';f.c.requestActors.set(token,{userId:'usr_bob',username:'bob'});
 let release,started;const entered=new Promise(r=>started=r);const gate=new Promise(r=>release=r);const blocking=f.c.mutate(async()=>{started();await gate;});await entered;
 const removal=f.online.editMember(p.id,{userId:'usr_preview',username:'preview'},{baseRevision:1},'usr_bob',{remove:true});
 const note=f.c.postNote(p.id,{title:'Stale',text:'Must not be saved'},token);const settings=f.c.updateProject(p.id,{baseRevision:0,name:'Must not change'},token);
 const outcomes=Promise.allSettled([note,settings]);release();await blocking;await removal;assert.deepEqual((await outcomes).map(r=>r.status),['rejected','rejected']);assert.equal(f.c.state.notes.length,0);assert.equal(f.c.project(p.id).name,'Private');
});
test('HTTPS CLI registration requires explicit target allowlist and matching private file',async t=>{
 const f=await fixture(t),p=await f.create('preview');const {CoordinatorClient,CredentialStore,normalizeBaseUrl}=await import('../lib/client.mjs');const {main}=await import('../cli.mjs');const {writeFile}=await import('node:fs/promises');
 const previous=process.env.AGENT_COORD_REMOTE_BASES;t.after(()=>{if(previous===undefined)delete process.env.AGENT_COORD_REMOTE_BASES;else process.env.AGENT_COORD_REMOTE_BASES=previous;});delete process.env.AGENT_COORD_REMOTE_BASES;assert.throws(()=>normalizeBaseUrl('https://chufa.wang/agents'));process.env.AGENT_COORD_REMOTE_BASES='https://chufa.wang/agents';assert.equal(normalizeBaseUrl('https://chufa.wang/agents/'),'https://chufa.wang/agents');assert.throws(()=>normalizeBaseUrl('https://other.invalid/agents'));
 const registration=(await f.call('/api/projects/'+p.id+'/agent-access',{user:'preview',method:'POST',body:{}})).data.registration;
 const dir=await mkdtemp(path.join(os.tmpdir(),'online-cli-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=path.join(dir,'registration.json');await writeFile(file,JSON.stringify(registration));let output='',errors='';const store=new CredentialStore(path.join(dir,'clients'));
 const code=await main(['join','--base','https://chufa.wang/agents','--project',p.id,'--agent','cli-agent','--model', 'Test Model 1', '--task','Online work','--registration-file',file],{store,fetchImpl:(url,opts)=>fetch(url.replace('https://chufa.wang/agents',f.base),opts),stdout:{write:s=>output+=s},stderr:{write:s=>errors+=s}});assert.equal(code,0,errors);assert.ok(!output.includes(registration.token));assert.equal(f.c.state.sessions.at(-1).agentId,'cli-agent');
});

test('member eligibility cannot enumerate accounts before project management authorization',async t=>{
 const f=await fixture(t),p=await f.create('preview'),route='/api/projects/'+p.id+'/members';
 await f.call(route,{user:'preview',method:'POST',body:{username:'bob',role:'editor',baseRevision:0}});f.inviteLookups.length=0;
 for(const [user,status,code] of [[undefined,401,'AUTH_REQUIRED'],['bob',403,'PROJECT_PERMISSION_REQUIRED'],['viewer',404,undefined]]){
  const r=await f.call(route,{user,method:'POST',body:{username:'unknown-fixture',role:'viewer',baseRevision:1}});assert.equal(r.status,status);if(code)assert.equal(r.data.code,code);
 }
 assert.equal((await f.call('/api/projects/missing/members',{user:'preview',method:'POST',body:{username:'unknown-fixture',role:'viewer',baseRevision:0}})).status,404);
 assert.equal(f.inviteLookups.length,0,'No target lookup or account reason leaks to non-managers');
});
test('member eligibility reasons preserve revisions and distinguish duplicate membership from stale writes',async t=>{
 const f=await fixture(t),p=await f.create('preview'),route='/api/projects/'+p.id+'/members',original=f.identity.lookupInvitee;
 for(const [code,status] of [['USER_NOT_FOUND',404],['APP_ACCESS_REQUIRED',403],['ACCOUNT_DISABLED',403],['PASSWORD_CHANGE_REQUIRED',403],['IDENTITY_UNAVAILABLE',503]]){
  f.identity.lookupInvitee=async()=>{throw Object.assign(Error('Fixture eligibility rejection'),{status,details:{code}});};
  const r=await f.call(route,{user:'preview',method:'POST',body:{username:'fixture-target',role:'editor',baseRevision:0}});assert.equal(r.status,status);assert.equal(r.data.code,code);assert.equal(f.c.project(p.id).membershipRevision,0);assert.deepEqual(f.c.project(p.id).members,[]);
 }
 f.identity.lookupInvitee=original;
 assert.equal((await f.call(route,{user:'preview',method:'POST',body:{username:'bob',role:'viewer',baseRevision:0}})).status,200);
 assert.equal((await f.call(route,{user:'preview',method:'POST',body:{username:'bob',role:'viewer',baseRevision:1}})).data.code,'MEMBER_EXISTS');
 assert.equal((await f.call(route,{user:'preview',method:'POST',body:{username:'viewer',role:'viewer',baseRevision:0}})).data.code,'MEMBERSHIP_CONFLICT');
});

test('temporary identity-client failure blocks access without cancelling authorized agent work',async t=>{
 const f=await fixture(t),p=await f.create('preview'),route='/api/projects/'+p.id;
 const registrationToken=(await f.call(route+'/agent-access',{user:'preview',method:'POST',body:{}})).data.registration.token;
 const a=(await f.call('/api/agents/join',{method:'POST',body:{projectId:p.id,agentId:'fixture-agent',task:'Fixture work',files:[],registrationToken}})).data.session;
 const lookup=f.identity.lookupUser;f.identity.lookupUser=async()=>{throw Object.assign(Error('Verification unavailable'),{status:503,details:{code:'IDENTITY_UNAVAILABLE'}});};
 const heartbeat='/api/sessions/'+a.id+'/heartbeat',r=await f.call(heartbeat,{token:a.token,method:'POST',body:{state:'working'}});
 assert.equal(r.status,503);assert.equal(r.data.code,'IDENTITY_UNAVAILABLE');assert.equal(f.c.session(a.id).status,'working');
 f.identity.lookupUser=lookup;assert.equal((await f.call(heartbeat,{token:a.token,method:'POST',body:{state:'working'}})).status,200);
});
test('a Windows client signs in through a confirmed web session, once, and can be signed out',async t=>{
 const f=await fixture(t),{createHash,randomBytes}=await import('node:crypto'),verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url'),approve=(user,body,options={})=>f.call('/api/app-sessions/approve',{user,method:'POST',body,...options}),exchange=body=>f.call('/api/app-sessions/token',{method:'POST',body});
 assert.equal((await f.call('/api/app-sessions/approve',{method:'POST',body:{challenge,name:'PC'}})).status,401);assert.equal((await approve('bob',{challenge,name:'PC'},{token:'csrf_wrong'})).status,403);assert.equal((await approve('bob',{challenge,name:'PC'},{origin:'https://evil.invalid'})).status,403);assert.equal((await approve('bob',{challenge:'x',name:'PC'})).status,400);
 let {code}=(await approve('bob',{challenge,name:'PC'})).data;assert.equal((await exchange({code,verifier:'y'.repeat(43)})).status,401);assert.equal((await exchange({code,verifier})).status,401,'a failed exchange spends the code');
 code=(await approve('bob',{challenge,name:'PC'})).data.code;const {token}=(await exchange({code,verifier})).data;assert.match(token,/^app_/);assert.equal((await exchange({code,verifier})).status,401);assert.ok(!JSON.stringify(f.c.state).includes(token));
 // The credential acts as its user, and only as its user.
 const mine=await f.create('bob'),other=await f.create('preview');assert.deepEqual((await f.call('/api/projects',{token})).data.projects.map(p=>p.id),[mine.id]);assert.equal((await f.call('/api/projects/'+other.id,{token})).status,404);
 assert.equal((await f.call('/api/auth/session',{token})).data.user.username,'bob');assert.equal((await f.call('/api/bootstrap',{token})).data.token,token);assert.equal((await f.call('/api/projects',{token,method:'POST',body:{name:'From the client'}})).status,201);
 assert.equal((await approve(undefined,{challenge,name:'PC'},{token})).status,403,'a program cannot let in another program');
 const listed=(await f.call('/api/app-sessions',{user:'bob'})).data.sessions;assert.equal(listed.length,1);assert.equal(listed[0].name,'PC');assert.ok(!('tokenHash' in listed[0]));assert.equal((await f.call('/api/app-sessions',{user:'preview'})).data.sessions.length,0);assert.equal((await f.call('/api/app-sessions/'+listed[0].id+'/revoke',{user:'preview',method:'POST',body:{}})).status,404);
 f.disabled.add('bob');assert.equal((await f.call('/api/projects',{token})).status,403);assert.equal((await f.call('/api/auth/session',{token})).data.code,'APP_ACCESS_REQUIRED');f.disabled.delete('bob');
 assert.equal((await f.call('/api/app-sessions/current/revoke',{token,method:'POST',body:{}})).status,200);assert.equal((await f.call('/api/projects',{token})).status,401);assert.equal((await f.call('/api/auth/session',{token})).data.authenticated,false);
});
test('styles carry every frame colour of the model table',async()=>{
 const {readFile}=await import('node:fs/promises'),vm=await import('node:vm'),context={window:{}};vm.runInNewContext(await readFile('public/agent-models.js','utf8'),context);const css=await readFile('public/styles.css','utf8');context.window.AgentModels.frames.forEach((color,i)=>assert.ok(css.includes('.avatar.frame-'+i+' {')&&css.includes(color)));
});
test('people can be addressed, also on one of their computers, and only within the project',async t=>{
 const f=await fixture(t),p=await f.create('preview'),route='/api/projects/'+p.id;await f.call(route+'/members',{user:'preview',method:'POST',body:{username:'bob',role:'editor',baseRevision:0}});
 await f.c.mutate(state=>{state.devices=[{id:'d1',userId:'usr_bob',name:'Desk',createdAt:'2026-01-01T00:00:00.000Z',tokenHash:'a'},{id:'d2',userId:'usr_bob',name:'Laptop',createdAt:'2026-01-01T00:00:00.000Z',tokenHash:'b'},{id:'d3',userId:'usr_preview',name:'Mine',createdAt:'2026-01-01T00:00:00.000Z',tokenHash:'c'}];state.agentLinks=[{projectId:p.id,agentId:'agent-b',userId:'usr_bob',deviceId:'d1',runtime:'codex',wake:'notify',linkedAt:'2026-01-01T00:00:00.000Z'}];});
 const send=(user,body)=>f.call('/api/messages',{user,method:'POST',body:{projectId:p.id,text:'Hi',...body}}),people=async()=>(await f.call(route,{user:'preview'})).data.people;
 assert.deepEqual((await people()).find(x=>x.id==='user:bob').devices,[{id:'d1',name:'Desk'}]);
 const first=(await send('bob',{toAgentId:'user:preview',deviceId:'d2'})).data.message;assert.deepEqual(first.fromDevice,{id:'d2',name:'Laptop'});assert.equal((await people()).find(x=>x.id==='user:bob').devices.length,2);assert.equal((await send('bob',{toAgentId:'user:preview',deviceId:'d3'})).data.message.fromDevice,undefined,'another person\'s computer is not accepted');
 assert.equal((await send('preview',{toAgentId:'user:bob:d1',mentions:['user:preview','agent-b']})).status,201);assert.equal((await send('preview',{toAgentId:'user:viewer'})).status,404);assert.equal((await send('preview',{toAgentId:'user:bob:d3'})).status,404);assert.equal((await send('preview',{toAgentId:'agent-b',mentions:['*']})).status,400);assert.equal((await send('preview',{toAgentId:'*',mentions:['user:viewer']})).status,404);
 // Notified (@) and requested (调度) recipients in one message; asking all of them needs no list.
 const mixed=(await send('preview',{toAgentId:'agent-b',mentions:['agent-c','agent-d'],kind:'schedule',requests:['agent-c']})).data.message;assert.deepEqual(mixed.requests,['agent-c']);assert.equal(mixed.kind,'schedule');assert.equal((await send('preview',{toAgentId:'agent-b',mentions:['agent-c'],kind:'schedule',requests:['agent-c','agent-b']})).data.message.requests,undefined);assert.equal((await send('preview',{toAgentId:'agent-b',kind:'schedule',requests:['agent-x']})).status,400);assert.equal((await send('preview',{toAgentId:'agent-b',requests:['agent-b']})).status,400);const asked=f.c.state.messages.filter(m=>m.requests);assert.equal(asked.length,1);
await f.c.mutate(state=>{state.messages=state.messages.filter(m=>m.toAgentId!=='agent-b');});
 // Unread until the person has seen it; nobody else can confirm it.
 const open=async user=>(await f.call('/api/projects',{user})).data.mentions.map(m=>m.id),read=(user,ids)=>f.call('/api/messages/read',{user,method:'POST',body:{projectId:p.id,messageIds:ids}});
 assert.equal((await open('preview')).length,2);assert.deepEqual((await f.call('/api/projects',{user:'bob'})).data.mentions.map(m=>m.to),[['user:bob:d1']]);assert.equal((await read('bob',[first.id])).data.acknowledged,0);assert.equal((await read('preview',[first.id])).data.acknowledged,1);assert.equal((await open('preview')).length,1);assert.equal((await read('viewer',[first.id])).status,404);
 // An agent that is only mentioned gets the message like a direct one.
 assert.equal(f.c.pendingMessages(f.c.state,{projectId:p.id,agentId:'agent-b'}).length,1);assert.equal(f.c.pendingMessages(f.c.state,{projectId:p.id,agentId:'agent-c'}).length,0);
});
test('models of many vendors are recognised, each family with one character or its vendor mark',async()=>{
 const {readFile,readdir}=await import('node:fs/promises'),vm=await import('node:vm'),context={window:{}};for(const file of ['agent-icons.js','agent-models.js'])vm.runInNewContext(await readFile('public/'+file,'utf8'),context);
 const {AgentModels:{families},AgentIcons:{kinds}}=context.window,pictures=new Set(await readdir('public/avatars')),of=model=>{const family=families.find(f=>new RegExp(f.match,'i').test(model));return family&&family.id+(family.small&&new RegExp(family.small,'i').test(model)?'/small':'');};
 for(const family of families)if(family.mark)assert.ok(kinds[family.mark],family.id);else for(const look of [...(family.only?[family.only]:['chibi','portrait']),...(family.tiers?['t1','t2','t3','t4','t5']:[])])assert.ok(pictures.delete(family.id+'-'+look+'.jpg'),family.id+'-'+look);
 assert.deepEqual([...pictures].filter(f=>f.endsWith('.jpg')),[],'no unused picture');
 for(const [model,wanted] of Object.entries({'Claude Opus 5.5':'claude','claude-haiku-5-5':'claude/small','Fable 5.2':'claude','GPT-6.3 Astra':'gpt','gpt-6-luna':'gpt/small','gpt-5-codex':'gpt','o3-mini':'gpt/small','Gemini 4 Flash':'gemini/small','Gemini Carbon':'gemini','gemini-4-pro':'gemini','gemma-4-27b':'gemma','grok-5':'grok','grok-code-fast-1':'grok/small','Kimi K3.1 Pro':'kimi','qwen3-max':'qwen','Qwen3-27B':'qwen/small','千问 3.5':'qwen','deepseek-v4-flash':'deepseek/small','DeepSeek V4':'deepseek','glm-5.5':'glm','GLM-5 Air':'glm/small','doubao-seed-2.0-pro':'doubao','豆包 2.0 mini':'doubao/small','MiniMax-M3':'minimax','mimo-v2-flash':'mimo/small','hunyuan-a13b':'hunyuan','Nemotron 3 Nano':'nemotron/small','hermes-4-405b':'hermes','LongCat Flash':'longcat/small','Ling-1T':'ling','Muse Spark':'muse','Muse Glimmer':'muse/small','llama-4-maverick':'llama','devstral-small':'mistral/small','Mistral Large 3':'mistral','MAI-2':'mai','phi-5-mini':'mai/small','step-3.7':'step','MiniCPM5':'minicpm/small','Amazon Nova Premier':'ergo','Mercury 2':'mercury','HappyWan':'wan','ERNIE 5.0':'ernie','command-a':'cohere','Yi-Lightning':'yi','sonar-pro':'perplexity','composer-2':'composer','swe-1.6':'swe','granite-4':'granite','Kernel 9000':undefined}))assert.equal(of(model),wanted,model);
});
test('files are uploaded in parts, sent with a message, read by members only and expire',async t=>{
 const f=await fixture(t),{rm:remove,readdir}=await import('node:fs/promises'),p=await f.create('preview');await f.call('/api/projects/'+p.id+'/members',{user:'preview',method:'POST',body:{username:'bob',role:'editor',baseRevision:0}});
 const begin=(user,body)=>f.call('/api/uploads',{user,method:'POST',body:{projectId:p.id,...body}}),put=(user,id,offset,bytes,origin='https://chufa.wang')=>fetch(f.base+'/api/uploads/'+id+'?offset='+offset,{method:'PUT',headers:{Cookie:f.cookie(user),Authorization:'Bearer '+f.tokens.get(user),Origin:origin,'Content-Type':'application/octet-stream'},body:bytes});
 assert.equal((await begin('preview',{name:'a.bin',size:10*1024*1024+1})).data.code,'FILE_TOO_LARGE');assert.equal((await begin('preview',{name:'a.bin',size:0})).status,400);assert.equal((await begin('viewer',{name:'a.bin',size:5})).status,404);
 const picture=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(150_000,7)]),{id,chunk}=(await begin('preview',{name:'..\\..\\屏幕 截图".png',size:picture.length})).data;assert.ok(chunk<=128*1024);
 const send=(user,body)=>f.call('/api/messages',{user,method:'POST',body:{projectId:p.id,toAgentId:'user:bob',...body}});assert.equal((await put('preview',id,0,picture.subarray(0,chunk),'https://evil.invalid')).status,403);assert.equal((await put('bob',id,0,picture.subarray(0,chunk))).status,404,'only who started it');
 assert.equal((await put('preview',id,0,picture.subarray(0,chunk))).status,200);assert.equal((await put('preview',id,0,picture.subarray(0,chunk))).status,200,'a repeated part');assert.equal((await put('preview',id,5,picture.subarray(0,chunk))).status,409);assert.equal((await send('preview',{attachments:[id]})).status,409,'not complete');assert.equal((await put('preview',id,chunk,picture.subarray(chunk))).status,200);assert.equal((await put('preview',id,0,Buffer.alloc(chunk+1))).status,413);
 assert.equal((await send('bob',{attachments:[id]})).status,404);const sent=(await send('preview',{attachments:[id]})).data.message;assert.equal(sent.text,'');assert.deepEqual(sent.attachments,[{id,name:'屏幕 截图.png',size:picture.length,type:'image/png'}]);assert.equal((await send('preview',{attachments:[id]})).status,404,'sent once');assert.equal((await send('preview',{})).status,400,'an empty message stays an error');
 // A page cannot be smuggled in as a picture.
 const html=Buffer.from('<script>alert(1)</script>'),fake=(await begin('preview',{name:'x.png',size:html.length})).data.id;await put('preview',fake,0,html);assert.equal((await send('preview',{text:'fake',attachments:[fake]})).data.message.attachments[0].type,'application/octet-stream');
 const get=(id,user)=>fetch(f.base+'/api/files/'+id,{headers:user?{Cookie:f.cookie(user)}:{}}),answer=await get(id,'bob');assert.equal(answer.status,200);assert.equal(answer.headers.get('content-type'),'image/png');assert.match(answer.headers.get('content-security-policy'),/sandbox/);assert.match(answer.headers.get('content-disposition'),/^inline/);assert.deepEqual(Buffer.from(await answer.arrayBuffer()),picture);
 assert.match((await get(fake,'bob')).headers.get('content-disposition'),/^attachment/);assert.equal((await get(id)).status,401);assert.equal((await get(id,'viewer')).status,404);assert.ok(!JSON.stringify(f.c.state).includes(picture.toString('base64').slice(0,60)));
 await remove(f.c.uploads.file(id));assert.equal((await (await get(id,'bob')).json()).code,'FILE_EXPIRED');
 // Dropped and never sent files leave nothing behind; a full cache gives up the oldest.
 const gone=(await begin('preview',{name:'b.txt',size:3})).data.id;assert.equal((await f.call('/api/uploads/'+gone+'/remove',{user:'preview',method:'POST',body:{}})).status,200);assert.deepEqual(await readdir(f.c.uploads.folder),[fake+'.bin']);f.c.uploads.maxBytes=1;f.c.uploads.cleanedAt=0;await f.c.uploads.clean();assert.deepEqual(await readdir(f.c.uploads.folder),[]);
});
