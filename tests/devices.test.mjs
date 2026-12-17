import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,readFile} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {Coordinator} from '../lib/coordinator.mjs';import {OnlineAccess} from '../lib/online-access.mjs';import {createHttpServer} from '../lib/http-server.mjs';
async function fixture(t){
 const dir=await mkdtemp(path.join(os.tmpdir(),'paired-platform-'));let now=Date.now();const c=await new Coordinator(dir,{metadataOnly:true,now:()=>now}).init();
 const users=[{id:'usr_preview',username:'preview'},{id:'usr_bob',username:'bob'}],disabled=new Set();const identity={async session(cookie){const user=users.find(u=>cookie==='chufa_session='+u.username);return user&&!disabled.has(user.id)?{user,sessionId:'sess_'+user.id}:null;},async lookupUser({id,username}){return users.find(u=>(id?u.id===id:u.username===username)&&!disabled.has(u.id))||null;}};
 const inviteLookups=[];identity.lookupInvitee=async function(query){inviteLookups.push(query);const user=await this.lookupUser(query);if(!user)throw Object.assign(Error('Account not found.'),{status:404,details:{code:'USER_NOT_FOUND'}});return user;};
 const online=new OnlineAccess(c,{identity,origin:'https://chufa.wang'}),server=createHttpServer(c,path.resolve('public'),{port:0,online});do{if(server.listening)await new Promise(r=>server.close(r));await new Promise(r=>server.listen(0,'127.0.0.1',r));}while(server.address().port<11000);// fetch refuses some lower ports
 const base='http://localhost:'+server.address().port+'/agents';
 t.after(async()=>{await new Promise(r=>{server.close(r);server.closeAllConnections();});await rm(dir,{recursive:true,force:true});});
 async function call(route,{user,token,method='GET',body,origin='https://chufa.wang'}={}){const session=user?{user:users.find(u=>u.username===user),sessionId:'sess_usr_'+user}:null;const res=await fetch(base+route,{method,headers:{...(user?{Cookie:'chufa_session='+user}:{}),...(token||user?{Authorization:'Bearer '+(token||online.csrf(session))}:{}),...(body===undefined?{}:{'Content-Type':'application/json',Origin:origin})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:res.status,data:await res.json()};}
 const create=async()=>{const r=await call('/api/projects',{user:'preview',method:'POST',body:{name:'Private',root:'C:/original'}});assert.equal(r.status,201);return r.data.project;};
 const pair=async(user='preview')=>{const p=await call('/api/devices/pair',{method:'POST',body:{name:'Laptop'}});assert.equal(p.status,201);assert.equal((await call('/api/devices/pair/approve',{user,method:'POST',body:{userCode:p.data.userCode}})).status,200);const result=await call('/api/devices/pair/token',{method:'POST',body:{deviceCode:p.data.deviceCode}});assert.equal(result.status,200);return result.data;};
 const join=(projectId,token,agentId='agent')=>call('/api/agents/join',{token,method:'POST',body:{projectId,agentId,task:'Work',files:[],_deviceId:'forged',_username:'forged'}});
 return {c,online,call,create,pair,join,dir,disabled,base,tick:ms=>now+=ms};
}
test('pairing requires human CSRF approval, hides secrets and issues once',async t=>{
 const f=await fixture(t),p=(await f.call('/api/devices/pair',{method:'POST',body:{name:'Laptop'}})).data;
 assert.match(p.verifyUrl,/https:\/\/chufa.wang\/agents\/\?pair=/);assert.equal((await f.call('/api/devices/pair/token',{method:'POST',body:{deviceCode:p.deviceCode}})).status,202);
 assert.equal((await f.call('/api/devices/pair/approve',{method:'POST',body:{userCode:p.userCode}})).status,401);
 assert.equal((await f.call('/api/devices/pair/approve',{user:'preview',token:'csrf_bad',method:'POST',body:{userCode:p.userCode}})).status,403);
 assert.equal((await f.call('/api/devices/pair/approve',{user:'preview',method:'POST',body:{userCode:p.userCode,name:'Work PC'}})).status,200);
 assert.equal((await f.call('/api/devices/pair/approve',{user:'bob',method:'POST',body:{userCode:p.userCode}})).status,409);
 f.tick(3000);const issued=(await f.call('/api/devices/pair/token',{method:'POST',body:{deviceCode:p.deviceCode}})).data;assert.match(issued.token,/^device_/);assert.equal(issued.device.name,'Work PC');
 assert.equal((await f.call('/api/devices/pair/token',{method:'POST',body:{deviceCode:p.deviceCode}})).status,401);
 const state=await readFile(f.c.filename,'utf8');assert.ok(!state.includes(issued.token));assert.ok(!state.includes(p.deviceCode));assert.ok(!state.includes(p.userCode));
 assert.ok(!JSON.stringify((await f.call('/api/devices',{user:'preview'})).data).includes('tokenHash'));
});
test('paired computer joins by current project permission and cannot act as browser manager',async t=>{
 const f=await fixture(t),p=await f.create(),d=await f.pair();const a=await f.join(p.id,d.token);assert.equal(a.status,201,JSON.stringify(a.data));assert.equal(a.data.session.username,'preview');assert.equal(a.data.session.deviceId,d.device.id);assert.equal(a.data.session.deviceName,'Laptop');assert.equal(a.data.session.userDisplayName,'preview');
 assert.equal((await f.call('/api/projects',{token:d.token})).data.projects.length,1);
 assert.equal((await f.call('/api/devices',{token:d.token})).status,401);assert.equal((await f.call('/api/projects/'+p.id,{token:d.token,method:'PATCH',body:{baseRevision:0,name:'No'}})).status,401);
 const b=await f.pair('bob');assert.equal((await f.join(p.id,b.token,'bob-agent')).status,404);
 await f.call('/api/projects/'+p.id+'/members',{user:'preview',method:'POST',body:{username:'bob',role:'viewer',baseRevision:0}});assert.equal((await f.join(p.id,b.token,'bob-agent')).status,403);
 await f.call('/api/projects/'+p.id+'/members/usr_bob',{user:'preview',method:'PATCH',body:{role:'editor',baseRevision:1}});assert.equal((await f.join(p.id,b.token,'bob-agent')).status,201);
 await f.call('/api/projects/'+p.id+'/members/usr_bob',{user:'preview',method:'PATCH',body:{role:'viewer',baseRevision:2}});assert.equal(f.c.state.sessions.find(s=>s.agentId==='bob-agent').status,'cancelled');assert.equal((await f.join(p.id,b.token,'bob-agent')).status,403);
});
test('computer owner alone can rename/revoke; revocation cancels sessions and pending polls',async t=>{
 const f=await fixture(t),p=await f.create(),d=await f.pair(),a=(await f.join(p.id,d.token)).data.session;
 assert.equal((await f.call('/api/devices',{user:'bob'})).data.devices.length,0);assert.equal((await f.call('/api/devices/'+d.device.id+'/revoke',{user:'bob',method:'POST',body:{}})).status,404);
 assert.equal((await f.call('/api/devices/'+d.device.id,{user:'preview',method:'PATCH',body:{name:'Desktop'}})).status,200);assert.equal(f.c.session(a.id).deviceName,'Desktop');
 const pending=f.call('/api/sessions/'+a.id+'/events?after='+f.c.state.sequence+'&wait=5000',{token:a.token});await new Promise(r=>setTimeout(r,25));
 assert.equal((await f.call('/api/devices/'+d.device.id+'/revoke',{user:'preview',method:'POST',body:{}})).status,200);assert.equal((await pending).status,401);assert.equal(f.c.session(a.id).status,'cancelled');assert.equal((await f.join(p.id,d.token)).status,401);assert.equal((await f.call('/api/sessions/'+a.id+'/heartbeat',{token:a.token,method:'POST',body:{}})).status,401);
});
test('central account revocation and pairing expiry are enforced',async t=>{
 const f=await fixture(t),p=await f.create(),d=await f.pair();f.disabled.add('usr_preview');assert.equal((await f.join(p.id,d.token)).status,403);
 const code=(await f.call('/api/devices/pair',{method:'POST',body:{name:'Expired'}})).data;f.tick(600001);assert.equal((await f.call('/api/devices/pair/token',{method:'POST',body:{deviceCode:code.deviceCode}})).status,401);
});
test('plural metadata preserves legacy fields and revision checks; validates lists',async t=>{
 const f=await fixture(t),p=await f.create(),d=await f.pair();assert.equal(p.localDirectories[0].deviceId,'unassigned');assert.equal(p.localDirectories[0].path,'C:/original');
 const route='/api/projects/'+p.id,body={baseRevision:0,repositories:[{id:'r1',value:'git@host:repo',note:'main'},{id:'r2',value:'git@host:repo',note:'mirror'}],pageAddresses:[{id:'p1',value:'chufa.wang/agents',note:'online'}],localDirectories:[{id:'d1',deviceId:d.device.id,path:'I:/checkout',note:'code'},{id:'d2',deviceId:d.device.id,path:'D:/checkout',note:'other'}]};
 let result=await f.call(route,{user:'preview',method:'PATCH',body});assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.project.repositories.length,2);assert.equal(result.data.project.localDirectories[0].deviceName,'Laptop');assert.equal(result.data.project.root,'C:/original');
 assert.equal((await f.call(route,{user:'preview',method:'PATCH',body})).status,409);
 assert.equal((await f.call(route,{user:'preview',method:'PATCH',body:{baseRevision:1,pageAddresses:[{value:'javascript:alert(1)'}]}})).status,400);
 assert.equal((await f.call(route,{user:'preview',method:'PATCH',body:{baseRevision:1,repositories:[{id:'same',value:'a'},{id:'same',value:'b'}]}})).status,400);
 assert.equal((await f.call(route,{user:'preview',method:'PATCH',body:{baseRevision:1,repositories:[],pageAddresses:[],localDirectories:[]}})).data.project.localDirectories.length,0);
});
test('CLI pairs once, stores credential privately and joins without registration files',async t=>{
 const f=await fixture(t),p=await f.create();const {main}=await import('../cli.mjs'),{CredentialStore,DeviceCredentialStore}=await import('../lib/client.mjs');const old=process.env.AGENT_COORD_REMOTE_BASES;process.env.AGENT_COORD_REMOTE_BASES='https://chufa.wang/agents';t.after(()=>{if(old===undefined)delete process.env.AGENT_COORD_REMOTE_BASES;else process.env.AGENT_COORD_REMOTE_BASES=old;});
 let output='',errors='';const store=new CredentialStore(path.join(f.dir,'cli'));const fetchImpl=async(url,options)=>{const res=await fetch(url.replace('https://chufa.wang/agents',f.base),options);if(url.endsWith('/api/devices/pair')){const pair=await res.clone().json();assert.equal((await f.call('/api/devices/pair/approve',{user:'preview',method:'POST',body:{userCode:pair.userCode}})).status,200);}return res;};const opts={store,deviceStore:new DeviceCredentialStore(path.join(f.dir,'devices')),fetchImpl,stdout:{write:s=>output+=s},stderr:{write:s=>errors+=s}};
 assert.equal(await main(['login','--base','https://chufa.wang/agents','--device-name','CLI PC'],opts),0,errors);assert.match(errors,/confirm computer/);assert.ok(!output.includes('device_'));
 output='';errors='';assert.equal(await main(['join','--base','https://chufa.wang/agents','--project',p.id,'--agent','cli-agent','--model', 'Test Model 1', '--task','Work'],opts),0,errors);assert.equal(f.c.state.sessions.at(-1).deviceName,'CLI PC');assert.ok(!output.includes('device_'));
});

test('developers maintain only their own computer directories with revision and revocation checks',async t=>{
 const f=await fixture(t),p=await f.create(),owner=await f.pair(),bob=await f.pair('bob'),route='/api/projects/'+p.id;
 await f.call(route+'/members',{user:'preview',method:'POST',body:{username:'bob',role:'editor',baseRevision:0}});
 const body={deviceId:bob.device.id,baseRevision:0,entries:[{id:'bob-root',path:'D:/checkout',note:'dev'}]};
 assert.equal((await f.call(route+'/local-directories',{user:'bob',method:'PATCH',body:{...body,deviceId:owner.device.id}})).status,403);
 const result=await f.call(route+'/local-directories',{user:'bob',method:'PATCH',body});assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.project.localDirectories.length,2);assert.equal(result.data.project.localDirectories[1].deviceName,'Laptop');
 assert.equal((await f.call(route+'/local-directories',{user:'bob',method:'PATCH',body})).status,409);
 assert.equal((await f.call(route,{user:'bob',method:'PATCH',body:{baseRevision:1,repositories:[]}})).status,403);
 await f.call('/api/devices/'+bob.device.id+'/revoke',{user:'bob',method:'POST',body:{}});
 assert.equal((await f.call(route+'/local-directories',{user:'bob',method:'PATCH',body:{...body,baseRevision:1}})).status,403);
});

test('an editor can claim unassigned metadata but cannot take another computer entry',async t=>{
 const f=await fixture(t),p=await f.create(),d=await f.pair(),other=await f.pair('bob');const route='/api/projects/'+p.id;
 let result=await f.call(route+'/local-directories',{user:'preview',method:'PATCH',body:{deviceId:d.device.id,baseRevision:0,entries:[{id:'legacy-root',path:'C:/original',note:'claimed'}]}});assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.project.localDirectories.length,1);assert.equal(result.data.project.localDirectories[0].deviceId,d.device.id);
 await f.call(route+'/members',{user:'preview',method:'POST',body:{username:'bob',role:'editor',baseRevision:0}});
 result=await f.call(route+'/local-directories',{user:'bob',method:'PATCH',body:{deviceId:other.device.id,baseRevision:1,entries:[{id:'legacy-root',path:'C:/stolen'}]}});assert.equal(result.status,400);assert.equal(f.c.project(p.id).localDirectories[0].deviceId,d.device.id);
});
