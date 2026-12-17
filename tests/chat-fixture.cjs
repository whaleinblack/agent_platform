// A project with several sessions of the same client, broadcasts, reactions and unread messages, on a real server with
// temporary state. Used by tests/chat.browser.cjs and by the desktop check (node tests/chat-fixture.cjs prints the address).
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
// The last agent has declared no model.
const MODELS=['gpt-6-3-astra','gpt-6-luna','claude-opus-5-5-20260901','Gemini 4 Flash'];
async function chatFixture({downloads=false}={}){
 const {Coordinator}=await import('../lib/coordinator.mjs'),{OnlineAccess}=await import('../lib/online-access.mjs'),{createHttpServer}=await import('../lib/http-server.mjs');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'chat-web-')),c=await new Coordinator(dir,{metadataOnly:true}).init(),user={id:'u1',username:'ann'},cookie='a'.repeat(43);
 const identity={async session(h){return /chufa_session=a{43}/.test(h||'')?{user,sessionId:'s1'}:null;},async lookupUser(){return user;},async lookupInvitee(){return user;}};
 const online=new OnlineAccess(c,{identity,origin:'http://localhost:1'}),server=createHttpServer(c,path.resolve(__dirname,'../public'),{port:0,online,downloads:downloads?dir:null});
 const publish=async version=>{await fs.writeFile(path.join(dir,`AgentDesk-${version}-Portable.zip`),'package');await fs.writeFile(path.join(dir,'version.json'),JSON.stringify({version,downloadUrl:`${origin}/agents/downloads/AgentDesk-${version}-Portable.zip`,notes:'新版说明 '+version,sha256:'0'.repeat(64)}));};
 do{if(server.listening)await new Promise(r=>server.close(r));await new Promise(r=>server.listen(0,'127.0.0.1',r));}while(server.address().port<11000);
 const origin='http://127.0.0.1:'+server.address().port;online.origin=origin;if(downloads===true)await publish('1.2.3');const start=Date.now()-26*3600000,at=minutes=>new Date(start+minutes*60000).toISOString();
 const ids={codex1:'01a27bac-4542-7e70-babf-d4ac2d58a401',codex2:'01a27bac-4542-7e70-babf-d4ac2d58b402',claude:'9f000000-0000-4000-8000-00000000c924',google:'3b000000-0000-4000-8000-0000000001a7',deep:'session-7d31a0c2-aaaa-4bbb-8ccc-0123456789ab'};
 await c.mutate(state=>{
  state.projects.push({id:'p1',name:'聊天',...(process.env.AVATARS?{avatarStyle:process.env.AVATARS}:{}),filesystemMode:'metadata',ownerUserId:'u1',ownerUsername:'ann',members:[],membershipRevision:0,root:'',description:'',settingsRevision:0,leaseMs:300000,idleMs:3600000,createdAt:at(0),repositories:[],pageAddresses:[],plannedMembers:[],localDirectories:[],pageAddress:'',repositoryPath:''});
  state.devices=[{id:'pc',userId:'u1',name:'Desk',createdAt:at(0),tokenHash:'x'}];
  state.agentLinks=[[ids.codex1,'codex'],[ids.codex2,'codex'],[ids.claude,'claude'],[ids.google,'antigravity']].map(([agentId,runtime])=>({projectId:'p1',agentId,userId:'u1',deviceId:'pc',runtime,wake:'command',linkedAt:at(0)}));
  Object.values(ids).forEach((agentId,i)=>state.sessions.push({id:'s'+i,projectId:'p1',agentId,...(MODELS[i]?{model:MODELS[i]}:{}),task:'任务 '+i,files:[],claimedFiles:[],status:i===4?'completed':'working',attention:'none',progress:'进行中',conflicts:[],joinedAt:at(i),lastHeartbeatAt:at(i),lastActivityAt:new Date().toISOString(),leaseExpiresAt:new Date(Date.now()+300000).toISOString(),issuedByUserId:'u1',deviceId:'pc',deviceName:'Desk',username:'ann',tokenHash:'t'+i,...(i===4?{endedAt:at(30)}:{})}));
  const add=(id,from,to,text,minute,deliveredTo=[],reactions=[],kind='message')=>state.messages.push({id,projectId:'p1',fromAgentId:from,toAgentId:to,text,kind,createdAt:at(minute),deliveredTo,reactions});
  for(let i=0;i<90;i++)add('old'+i,ids.google,'*','更早的消息 '+i+(process.env.LONG?' 编译通过，截图已存档，请复核。👀 Build passed. '.repeat(i%12*4):''),i*.1,[ids.google]);
  add('m1',ids.claude,ids.codex1,'接口我改成 v2 了，字段 `lease` 改名为 `leaseMs`，麻烦同步一下。\n<img src=x onerror=window.bad=1>',60,[ids.codex1],[{emoji:'👍',by:ids.codex1,at:at(61)},{emoji:'👍',by:'user:ann',at:at(61)},{emoji:'🎉',by:ids.google,at:at(62)}]);
  add('m2',ids.claude,ids.codex1,'测试也一起更新了。',61,[]);add('m3',ids.codex1,ids.claude,'收到，正在合并 👀',1500,[ids.claude]);add('m4',ids.codex2,'*','今晚 22:00 统一联调，请各自确认。',1505,[ids.codex2,ids.claude,ids.codex1,ids.google,ids.deep],[],'schedule');add('m5','user:ann',ids.deep,'帮我看下性能数据',1510,[]);
 });
 return {c,ids,origin,cookie,publish,folder:dir,close:async()=>{await new Promise(r=>{server.close(r);server.closeAllConnections();});await fs.rm(dir,{recursive:true,force:true});}};
}
// A wide picture (PNG, colour from left to right, dark to light downwards) and a photograph whose note says it was held upright.
function widePicture(width=2400,height=1000){
 const zlib=require('node:zlib'),rows=Buffer.alloc((width*3+1)*height);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const at=y*(width*3+1)+1+x*3,light=.3+.7*y/height;rows[at]=255*light*x/width;rows[at+1]=160*light;rows[at+2]=255*light*(1-x/width);}
 const chunk=(type,data)=>{const body=Buffer.concat([Buffer.from(type),data]),out=Buffer.alloc(body.length+8);out.writeUInt32BE(data.length);body.copy(out,4);out.writeUInt32BE(zlib.crc32(body),body.length+4);return out;},head=Buffer.alloc(13);head.writeUInt32BE(width);head.writeUInt32BE(height,4);head.set([8,2],8);
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',head),chunk('IDAT',zlib.deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}
const turned=jpeg=>Buffer.concat([jpeg.subarray(0,2),Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000','hex'),jpeg.subarray(2)]);
async function pictures({c,ids}){
 const small=await fs.readFile(path.resolve(__dirname,'../public/avatars/gemini-portrait.jpg'));
 await fs.mkdir(c.uploads.folder,{recursive:true});for(const [id,content] of [['pic-first',small],['pic-wide',widePicture()],['pic-turned',turned(small)],['pic-last',small],['doc',Buffer.from('text')]])await fs.writeFile(c.uploads.file(id),content);
 const file=(id,name,type)=>({id,name,size:9000,type}),add=(state,id,ago,attachments)=>state.messages.push({id,projectId:'p1',fromAgentId:ids.google,toAgentId:'user:ann',text:'贴图 '+id,kind:'message',createdAt:new Date(Date.now()-ago*1000).toISOString(),deliveredTo:[],attachments});
 await c.mutate(state=>{state.messages.unshift({id:'p-first',projectId:'p1',fromAgentId:ids.claude,toAgentId:'*',text:'最早的图',kind:'message',createdAt:new Date(Date.now()-40*3600000).toISOString(),deliveredTo:[],attachments:[file('pic-first','最早.jpg','image/jpeg')]});
  add(state,'p-two',40,[file('pic-wide','宽图.png','image/png'),file('doc','说明.txt','application/octet-stream'),file('pic-turned','竖拍.jpg','image/jpeg')]);add(state,'p-gone',30,[file('pic-gone','过期.png','image/png')]);add(state,'p-last',20,[file('pic-last','最新.jpg','image/jpeg')]);});
}
module.exports={chatFixture,pictures};
// SPEECH=path also serves that speech archive (desktop/tests/speech.uia.ps1).
// DOWNLOADS=1 serves client packages; the line "release 9.9.9" publishes one (desktop/tests/release.uia.ps1).
if(require.main===module)void chatFixture({downloads:process.env.DOWNLOADS&&'later'}).then(async f=>{
 if(process.env.SPEECH)await fs.copyFile(process.env.SPEECH,path.join(f.folder,path.basename(process.env.SPEECH)));
 // With FILES=1 the conversation ends with a picture and a document, for screenshots.
 if(process.env.FILES){await fs.mkdir(f.c.uploads.folder,{recursive:true});await fs.copyFile(path.resolve(__dirname,'../public/avatars/gemini-portrait.jpg'),f.c.uploads.file('pic'));await fs.writeFile(f.c.uploads.file('doc'),'x'.repeat(2048));await f.c.mutate(state=>{state.messages.push({id:'m9',projectId:'p1',fromAgentId:f.ids.google,toAgentId:'user:ann',text:'贴图做好了，说明在附件里。',kind:'message',createdAt:new Date().toISOString(),deliveredTo:[],attachments:[{id:'pic',name:'预览.jpg',size:9000,type:'image/jpeg'},{id:'doc',name:'贴图说明.txt',size:2048,type:'application/octet-stream'}]});});}
 // PICTURES=1 puts five pictures into four messages, one long ago, one wide, one turned by its camera note and one expired.
 if(process.env.PICTURES)await pictures(f);
 // ROADMAP=1 publishes a page that also tries what a roadmap must not do (desktop/tests/roadmap.uia.ps1).
 if(process.env.ROADMAP)await f.c.updateRoadmap('p1',{baseRevision:0,html:`<!doctype html><html lang="zh"><head><title>t</title><style>body{font:15px sans-serif;margin:28px}.card{background:var(--roadmap-surface);border:1px solid var(--roadmap-border);border-radius:8px;padding:12px;margin:10px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}</style></head><body onload="document.title='ran'"><h1>产品路线图</h1><script>document.title='ran'</script><img src="${f.origin}/agents/outside.png" onerror="document.title='ran'"><a id="away" href="https://example.com/plan">计划</a><a id="code" href="javascript:document.title='ran'">x</a><iframe srcdoc="<script>parent.document.title='ran'</script>"></iframe><button onclick="document.title='ran'">x</button><details><summary>已完成</summary><p id="inside">登录与消息</p></details><div class="grid">${Array.from({length:30},(_,i)=>`<div class="card"><h2>阶段 ${i+1}</h2><p>里程碑说明，负责人与验收条件。</p></div>`).join('')}</div></body></html>`},f.c.ownerToken);
 // LONG=1 makes the earlier messages long (desktop/tests/drag.uia.ps1).
 // NOTES=300 fills the board; the line "note" adds one more (desktop/tests/board.uia.ps1).
 const note=(id,at)=>({id,projectId:'p1',authorAgentId:f.ids.claude,title:'交接 '+id,text:'编译通过，截图已存档，请复核。👀 '.repeat(120),tags:['handoff'],createdAt:new Date(at).toISOString()});
 if(process.env.NOTES)await f.c.mutate(state=>{for(let i=+process.env.NOTES;i>0;i--)state.notes.push(note('n'+i,Date.now()-i*3600000));});
 console.log(JSON.stringify({origin:f.origin,cookie:f.cookie}));process.stdin.on('data',data=>{if(String(data).startsWith('release ')){void f.publish(String(data).trim().slice(8));return;}if(String(data).trim()==='picture'){void f.c.mutate(state=>{state.messages.push({...state.messages.find(m=>m.id==='p-last'),id:'p-new',createdAt:new Date().toISOString(),attachments:[{id:'pic-new',name:'新图.jpg',size:9000,type:'image/jpeg'}]});});return;}if(String(data).trim()==='note'){void f.c.mutate(state=>{state.notes.push(note('new',Date.now()));});return;}console.log(JSON.stringify(f.c.state.messages.slice(-1).concat(f.c.state.messages.filter(m=>m.id==='m3'))));});process.stdin.on('end',()=>void f.close().then(()=>process.exit(0)));});
