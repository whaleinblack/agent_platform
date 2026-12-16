import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {projectActivity} from '../lib/activity.mjs';import {Coordinator} from '../lib/coordinator.mjs';import {CoordinatorClient,CredentialStore,registerSession} from '../lib/client.mjs';import {createHttpServer} from '../lib/http-server.mjs';
const now=Date.now(),iso=n=>new Date(n).toISOString(),session=(extra={})=>({projectId:'p',agentId:'a',status:'working',joinedAt:iso(now-1000),leaseExpiresAt:iso(now+45000),...extra});
test('project signals rank alerts, human attention, conflicts, work and quiet without mixing projects',()=>{
 assert.deepEqual(projectActivity('p',[],now),{signal:'off',working:0,waiting:0,attention:0,alerts:0});
 assert.equal(projectActivity('p',[session()],now).signal,'green');
 for(const attention of ['user','paused'])assert.equal(projectActivity('p',[session({attention})],now).signal,'yellow');
 assert.equal(projectActivity('p',[session(),session({status:'waiting'})],now).signal,'yellow');
 assert.equal(projectActivity('p',[session({attention:'user'}),session({attention:'error'})],now).signal,'red');
 assert.equal(projectActivity('p',[session({leaseExpiresAt:iso(now-1)})],now).signal,'red');
 assert.equal(projectActivity('p',[session({status:'failed',endedAt:iso(now-1)})],now).signal,'red');
 assert.equal(projectActivity('p',[session({status:'timed_out',endedAt:iso(now-31*60000)})],now).signal,'off');
 assert.equal(projectActivity('p',[session({projectId:'other',attention:'error'})],now).signal,'off');
 assert.equal(projectActivity('p',[session({status:'timed_out',endedAt:iso(now-500)}),session({joinedAt:iso(now-100)})],now).signal,'green');
});
test('CLI client transports attention, snapshots aggregate it, close clears it and history survives restart',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'activity-'));const c=await new Coordinator(path.join(root,'state')).init();const p=await c.createProject({name:'P',root},c.ownerToken);
 const server=createHttpServer(c,path.resolve('public'),{port:0});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{await new Promise(r=>{server.close(r);server.closeAllConnections();});await rm(root,{recursive:true,force:true});});
 const client=new CoordinatorClient({baseUrl:'http://127.0.0.1:'+server.address().port}),h=await registerSession(client,new CredentialStore(path.join(root,'clients')),{projectId:p.id,agentId:'actual-agent',task:'Work',files:[]});
 assert.equal(c.visibleProjects()[0].activity.signal,'green');
 await h.update({attention:'user'});assert.equal(c.snapshot(p.id).project.activity.signal,'yellow');
 await h.update({attention:'error'});assert.equal((await client.projects()).projects[0].activity.signal,'red');
 await assert.rejects(h.update({attention:'bad'}),/400/);
 await h.update({attention:'none'});assert.equal(c.visibleProjects()[0].activity.signal,'green');
 await h.leave('completed');assert.equal(c.session(h.session.id).attention,'none');assert.equal(c.visibleProjects()[0].activity.signal,'off');
 const loaded=await new Coordinator(c.directory).init();assert.equal(loaded.visibleProjects()[0].activity.signal,'off');
});
