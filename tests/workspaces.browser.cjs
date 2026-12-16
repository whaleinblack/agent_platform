// The web page shows every computer's reported Git state, in both themes and on a phone, and escapes reported text.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {chromium}=require('playwright');
(async()=>{
 const {Coordinator}=await import('../lib/coordinator.mjs'),{OnlineAccess}=await import('../lib/online-access.mjs'),{createHttpServer}=await import('../lib/http-server.mjs');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workspaces-web-')),c=await new Coordinator(dir,{metadataOnly:true}).init(),user={id:'u1',username:'ann'},cookie='a'.repeat(43);
 const identity={async session(h){return /chufa_session=a{43}/.test(h||'')?{user,sessionId:'s1'}:null;},async lookupUser(){return user;},async lookupInvitee(){return user;}};
 const online=new OnlineAccess(c,{identity,origin:'http://localhost:1'}),server=createHttpServer(c,path.resolve(__dirname,'../public'),{port:0,online});let browser;
 try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;online.origin=origin;
  const at=new Date().toISOString(),base={filesystemMode:'metadata',ownerUserId:'u1',ownerUsername:'ann',members:[],membershipRevision:0,root:'',description:'',settingsRevision:0,leaseMs:45000,idleMs:300000,createdAt:at,repositories:[],pageAddresses:[],plannedMembers:[],pageAddress:'',repositoryPath:''};
  await c.mutate(state=>{
   state.projects.push({...base,id:'p1',name:'One',localDirectories:[{id:'d1',deviceId:'pc',deviceName:'',path:'C:/one',note:''},{id:'d2',deviceId:'lap',deviceName:'',path:'D:/two',note:''}]},{...base,id:'p2',name:'Two',localDirectories:[]});
   state.devices=[{id:'pc',userId:'u1',name:'Desk <b>PC</b>',createdAt:at,tokenHash:'x'},{id:'lap',userId:'u1',name:'Laptop',createdAt:at,tokenHash:'y'}];
   const w={remote:'git@h:a/b.git',head:'a'.repeat(40),upstream:'origin/main',upstreamHead:'b'.repeat(40),changedFiles:[],fetchedAt:at,reportedAt:at,error:null};
   state.workspaces=[{...w,projectId:'p1',directoryId:'d1',deviceId:'pc',branch:'main<img src=x onerror=window.bad=1>',ahead:2,behind:3,changed:4},{...w,projectId:'p1',directoryId:'d2',deviceId:'lap',branch:'main',ahead:0,behind:0,changed:0}];
  });
  online.sync.touch({id:'pc'});
  browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'msedge',headless:true});const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN'});await context.addCookies([{name:'chufa_session',value:cookie,url:origin}]);
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(origin+'/agents/');
  await page.waitForSelector('.workspace-item');const items=await page.locator('.workspace-item').allInnerTexts();assert.equal(items.length,2);
  const desk=items.find(x=>x.includes('Desk')),laptop=items.find(x=>x.includes('Laptop'));assert.match(desk,/Desk <b>PC<\/b>/);assert.match(desk,/未推送 2 · 落后 3 · 4 个文件有改动/);assert.match(laptop,/电脑离线/);assert.match(laptop,/没有本地改动/);assert.equal(await page.evaluate(()=>window.bad),undefined);
  if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,'web-workspaces.png')});
  await page.setViewportSize({width:360,height:800});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal overflow on a phone');
  await page.setViewportSize({width:1280,height:900});await page.locator('#project-list button',{hasText:'Two'}).first().click();await page.waitForFunction(()=>document.getElementById('workspaces').hidden);
  // An agent's project request appears by itself, escapes its text, ignores Escape and creates only on the button.
  await c.mutate(state=>{state.projectRequests=[{id:'r1',userId:'u1',deviceId:'pc',deviceName:'Desk',agentId:'agent-a',authorization:'建项目 <img src=x onerror=window.bad=1>',name:'From agent',description:'',repository:'git@github.com:a/b.git',access:'ssh_key',directory:'C:/new',state:'pending',createdAt:at,expiresAt:new Date(Date.now()+600000).toISOString()}];});
  await page.waitForSelector('#request-dialog[open]');const summary=await page.locator('#request-dialog').innerText();assert.match(summary,/git@github.com:a\/b.git/);assert.match(summary,/本机私钥/);assert.match(summary,/<img src=x/);await page.keyboard.press('Escape');assert.ok(await page.locator('#request-dialog[open]').count());
  if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,'web-request.png')});
  await page.fill('#request-name','Approved');await page.click('#request-approve');await page.waitForFunction(()=>!document.getElementById('request-dialog').open);assert.equal(c.state.projects.at(-1).name,'Approved');assert.equal(await page.evaluate(()=>window.bad),undefined);
  assert.deepEqual(errors,[]);console.log('PASS workspaces');
 }finally{await browser?.close();await new Promise(r=>{server.close(r);server.closeAllConnections();});await fs.rm(dir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exit(1);});
