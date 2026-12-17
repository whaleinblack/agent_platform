// The hosted service tells every signed-in app which client version is published, without a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
const {chatFixture}=createRequire(import.meta.url)('./chat-fixture.cjs');

test('each synchronisation names the published client version',async()=>{
 const f=await chatFixture({downloads:'later'}),cookie='chufa_session='+f.cookie;
 try{
  const {token}=await (await fetch(f.origin+'/agents/api/bootstrap',{headers:{cookie}})).json();
  const list=async()=>(await fetch(f.origin+'/agents/api/projects',{headers:{cookie,authorization:'Bearer '+token}})).json();
  let now=await list();assert.equal(now.projects.length,1);assert.equal(now.client,undefined,'nothing published yet');
  await f.publish('1.2.3');assert.deepEqual((await list()).client,{version:'1.2.3',notes:'新版说明 1.2.3'});
  await f.publish('1.3.0');assert.equal((await list()).client.version,'1.3.0','the next release needs no restart');
  await writeFile(path.join(f.folder,'AgentDesk-Speech-1.zip'),'speech');assert.equal(await (await fetch(f.origin+'/agents/downloads/AgentDesk-Speech-1.zip')).text(),'speech','the speech archive is served beside it');assert.equal((await fetch(f.origin+'/agents/downloads/AgentDesk-Speech-x.zip')).status,404);
  assert.equal((await fetch(f.origin+'/agents/api/projects')).status,401,'only signed-in apps are told');
 }finally{await f.close();}
});
