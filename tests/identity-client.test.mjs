import test from 'node:test';import assert from 'node:assert/strict';import {IdentityClient,identityCookie} from '../lib/online-access.mjs';
const credential='t'.repeat(48),cookie='chufa_session='+'c'.repeat(43);
test('identity client forwards only the exact central cookie to a fixed loopback authority',async()=>{
 const calls=[];const client=new IdentityClient({token:credential,fetchImpl:async(url,options)=>{calls.push({url,options});return new Response(JSON.stringify({user:{id:'usr_p',username:'preview',role:'admin',passwordChangeRequired:false},sessionId:'session'}),{status:200});}});
 assert.equal((await client.session(cookie+'; other=PRIVATE')).user.id,'usr_p');assert.equal(calls[0].options.headers.Cookie,cookie);assert.equal(calls[0].options.headers.Authorization,'Bearer '+credential);assert.equal(calls[0].options.redirect,'error');assert.match(calls[0].url,/internal\/session\?service=agents$/);
 assert.equal(await client.session(cookie+'; '+cookie),null);assert.equal(calls.length,1);assert.equal(identityCookie('chufa_session=bad'),'');
 assert.throws(()=>new IdentityClient({baseUrl:'https://evil.invalid',token:credential}),/local/);assert.throws(()=>new IdentityClient({baseUrl:'http://127.0.0.1:4193/secret',token:credential}),/local/);
});
test('identity outage and invalid responses fail closed without exposing client credentials',async()=>{
 for(const [reply,status]of [[()=>new Response('{}',{status:503}),503],[()=>new Response('{}',{status:403}),403],[()=>new Response('not json',{status:200}),503],[()=>{throw Error('contains '+credential);},503]]){
 const client=new IdentityClient({token:credential,fetchImpl:async()=>reply()});await assert.rejects(client.session(cookie),error=>error.status===status&&!error.message.includes(credential));
 }
 const client=new IdentityClient({token:credential,fetchImpl:async()=>new Response('{}',{status:404})});assert.equal(await client.lookupUser({id:'usr_missing'}),null);await assert.rejects(client.lookupUser({username:'x'.repeat(321)}),error=>error.status===400);
});

test('invite lookup separates exact eligibility reasons from broken client authentication',async()=>{
 const targetCodes=new Map([['USER_NOT_FOUND',404],['APP_ACCESS_REQUIRED',403],['ACCOUNT_DISABLED',403],['PASSWORD_CHANGE_REQUIRED',403]]);
 for(const [code,status] of targetCodes){
  const client=new IdentityClient({token:credential,fetchImpl:async()=>new Response(JSON.stringify({code}),{status})});
  await assert.rejects(client.lookupInvitee({username:'fixture'}),e=>e.status===status&&e.details?.code===code);
 }
 for(const [status,code] of [[401,'AUTH_REQUIRED'],[403,'CLIENT_SCOPE_REQUIRED'],[403,'FORBIDDEN'],[404,'USER_UNAVAILABLE'],[500,'INTERNAL_ERROR']]){
  const client=new IdentityClient({token:credential,fetchImpl:async()=>new Response(JSON.stringify({code}),{status})});
  await assert.rejects(client.lookupInvitee({username:'fixture'}),e=>e.status===503&&e.details?.code==='IDENTITY_UNAVAILABLE');
 }
});
test('invite lookup requests an exact manager-only eligibility purpose and validates the returned identity',async()=>{
 const calls=[];const client=new IdentityClient({token:credential,fetchImpl:async(url)=>{calls.push(new URL(url));return new Response(JSON.stringify({user:{id:'usr_fixture',username:'renamed',passwordChangeRequired:false}}),{status:200});}});
 assert.equal((await client.lookupInvitee({username:'fixture'})).id,'usr_fixture');
 assert.equal(calls[0].searchParams.get('purpose'),'project-invite');assert.equal(calls[0].searchParams.get('service'),'agents');assert.equal(calls[0].searchParams.get('username'),'fixture');
 await assert.rejects(client.lookupInvitee({id:'a',username:'b'}),e=>e.status===400);
 await assert.rejects(client.lookupInvitee({}),e=>e.status===400);
 const malformed=new IdentityClient({token:credential,fetchImpl:async()=>new Response(JSON.stringify({user:{id:'usr_fixture',username:'fixture',passwordChangeRequired:true}}),{status:200})});
 await assert.rejects(malformed.lookupInvitee({id:'usr_fixture'}),e=>e.details?.code==='PASSWORD_CHANGE_REQUIRED');
});

test('sponsoring-account client authentication failures stay unavailable rather than looking like revoked users',async()=>{
 for(const [status,code] of [[401,'UNAUTHORIZED'],[403,'CLIENT_SCOPE_REQUIRED'],[403,'FORBIDDEN']]){
  const client=new IdentityClient({token:credential,fetchImpl:async()=>new Response(JSON.stringify({code}),{status})});
  await assert.rejects(client.lookupUser({id:'usr_fixture'}),e=>e.status===503&&e.details?.code==='IDENTITY_UNAVAILABLE');
 }
 const client=new IdentityClient({token:credential,fetchImpl:async()=>new Response(JSON.stringify({code:'PASSWORD_CHANGE_REQUIRED'}),{status:403})});
 await assert.rejects(client.session(cookie),e=>e.status===403&&e.details?.code==='PASSWORD_CHANGE_REQUIRED');
});
