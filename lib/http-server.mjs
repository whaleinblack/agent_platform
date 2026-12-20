import http from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {CoordinatorError} from './coordinator.mjs';
import {CHUNK,Uploads} from './uploads.mjs';
import {installProjectPolicy} from './policy.mjs';
import {OwnerAccess} from './owner-access.mjs';
import {readRules,writeRules,grantRules,confirmRules} from './rules.mjs';
import {roadmapPolicy,renderRoadmap} from './roadmap.mjs';

export function createHttpServer(coordinator, publicDirectory, {port = 8793, onShutdown, buildId = null, online = null, remoteMcp = null, downloads = null} = {}) {
  // The Windows client's package lies beside the releases: version.json names it, deploy/publish-client.py replaces both.
  const packageFile = version => 'AgentDesk-' + version + '-Portable.zip';
  const client = async () => {
    if (!downloads) return null;
    try {const {version,notes} = JSON.parse((await readFile(path.join(downloads, 'version.json'), 'utf8')).replace(/^\uFEFF/, ''));if (!/^\d+\.\d+\.\d+$/.test(version)) return null;return {version,size: (await stat(path.join(downloads, packageFile(version)))).size,file: packageFile(version),notes: typeof notes === 'string' ? notes.slice(0, 2000) : ''};} catch {return null;}
  };
  // Every synchronisation of a signed-in app names the published version, so a release reaches all of them within seconds
  // and a computer that was off learns of it with its first one. Read from the file: publishing needs no restart.
  const release = async () => {const found = await client();return found ? {client: {version: found.version,notes: found.notes}} : {};};
  const json = (res, value, status = 200) => {res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8','Cache-Control': 'no-store','X-Content-Type-Options': 'nosniff'});res.end(JSON.stringify(value));};
  const assets = {'/roadmap.js':['roadmap.js','text/javascript'],'/': ['index.html', 'text/html'],'/app.js': ['app.js', 'text/javascript'],'/layout.js': ['layout.js', 'text/javascript'],'/styles.css': ['styles.css', 'text/css'],'/icons.js': ['icons.js', 'text/javascript'],'/agent-icons.js': ['agent-icons.js', 'text/javascript'],'/agent-models.js': ['agent-models.js', 'text/javascript']};
  const uploads = coordinator.uploads = new Uploads(coordinator);
  setInterval(() => void uploads.clean().catch(() => {}), 3600_000).unref();
  const ownerAccess = new OwnerAccess(() => coordinator.ownerToken, () => coordinator.now());
  const server = http.createServer(async (req, res) => {
    try {
      const actualPort = server.address()?.port || port,hosts = [`127.0.0.1:${actualPort}`, `localhost:${actualPort}`, `agents:${actualPort}`];
      if (!hosts.includes(req.headers.host) || req.headers.origin && !(online?[online.origin]:hosts.map(host => 'http://' + host)).includes(req.headers.origin)) throw new CoordinatorError('Only the local coordinator origin is allowed.', 403);
      const url = new URL(req.url, 'http://127.0.0.1:' + actualPort),route = online ? url.pathname.slice(online.basePath.length)||'/' : url.pathname,rawToken = req.headers.authorization?.replace(/^Bearer /, '') || '';
      if(online&&url.pathname===online.basePath){res.writeHead(308,{Location:online.basePath+'/'});res.end();return;}
      if(online&&!url.pathname.startsWith(online.basePath+'/'))return json(res,{error:'Not found.'},404);
      if (!coordinator.ready) return json(res, {error: 'Coordinator is starting.'}, 503);
      if(online&&route==='/mcp'&&remoteMcp)return await remoteMcp.handle(req,res,{port:actualPort});
      let token = online ? '' : ownerAccess.resolveToken(rawToken, req.headers);
      let account = null;
      let input = {};
      let part = null;
      if (req.method === 'PUT') {
        // One part of an uploaded file; small, so that it passes the proxy's limit for ordinary requests.
        const chunks = [];let length = 0;for await (const chunk of req) {length += chunk.length;if (length > CHUNK) throw new CoordinatorError('Request is too large.', 413);chunks.push(chunk);}part = Buffer.concat(chunks);
      }
      if (['POST', 'PATCH'].includes(req.method)) {
        if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new CoordinatorError('Send application/json.', 415);
        const chunks = [];let length = 0;for await (const chunk of req) {length += chunk.length;if (length > 128 * 1024) throw new CoordinatorError('Request is too large.', 413);chunks.push(chunk);}
        try {input = JSON.parse(Buffer.concat(chunks).toString() || '{}');} catch {throw new CoordinatorError('Invalid JSON.');}
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CoordinatorError('Send a JSON object.');
      }
      await coordinator.sweep();
      if(online&&route==='/api/auth/session'&&req.method==='GET')return json(res,{...await online.sessionPayload(req),client:await client()});
      if(online&&route.startsWith('/api/')){
        if(route.startsWith('/api/owner/')||route==='/api/shutdown'||route.endsWith('/policy'))return json(res,{error:'This local administrator operation is not available online.',code:'LOCAL_ONLY'},403);
        if(route==='/api/devices/pair'&&req.method==='POST')return json(res,await online.devices.begin(input),201);
        if(route==='/api/devices/pair/token'&&req.method==='POST'){const result=await online.devices.poll(input);return json(res,result,result.pending?202:200);}
        if(route==='/api/app-sessions/token'&&req.method==='POST')return json(res,await online.apps.exchange(input),201);
        if(route==='/api/projects'&&req.method==='GET'&&rawToken.startsWith('device_')){const {user}=await online.devices.authenticate(rawToken);return json(res,{projects:online.projects({userId:user.id})});}
        if(route.startsWith('/api/device/')||route==='/api/device'){
          const auth=await online.devices.authenticate(rawToken),sync=online.sync,action=route.slice('/api/device'.length);
          if(req.method==='GET'&&!action)return json(res,sync.info(auth));
          if(req.method==='GET'&&action==='/inbox')return json(res,sync.inbox(auth));
          if(req.method==='GET'&&action==='/events'){
            const abort=new AbortController();res.once('close',()=>abort.abort());
            const result=await sync.events(auth,Number(url.searchParams.get('after')||0),Number(url.searchParams.get('wait')||0),abort.signal);
            // Central access may have been revoked while the poll was open.
            await online.devices.authenticate(rawToken);if(!res.destroyed)return json(res,result);return;
          }
          if(req.method==='POST'&&action==='/agents')return json(res,await sync.link(auth,input));
          if(req.method==='POST'&&action==='/workspaces')return json(res,await sync.workspace(auth,input));
          if(req.method==='POST'&&action==='/quota')return json(res,await sync.quota(auth,input));
          if(req.method==='POST'&&action==='/project-requests')return json(res,await online.requests.create(auth,input),201);
          const requested=action.match(/^\/project-requests\/([\w-]+)$/);if(req.method==='GET'&&requested)return json(res,online.requests.get(auth,requested[1]));
          if(req.method==='PATCH'&&action==='/directories')return json(res,await sync.directories(auth,input));
          return json(res,{error:'Not found.'},404);
        }
        const deviceRead=req.method==='GET'&&rawToken.startsWith('device_')&&/^\/api\/files\/[\w-]+$|^\/api\/projects\/[^/]+(?:\/(?:notes|roadmap|rules|messages))?$/.test(route);
        if(route==='/api/agents/join'&&req.method==='POST')Object.assign(input,await online.joinIdentity(req,input));
        else{account=deviceRead?await online.deviceReader(rawToken):await online.authenticate(req,{write:!['GET','HEAD'].includes(req.method)});token=account.token;res.once('close',account.release);res.once('finish',account.release);}
        if(route.startsWith('/api/app-sessions')){
          if(!account.user)return json(res,{error:'Account sign-in is required.'},401);
          // Only a person at the signed-in web page can let a program in, not another program.
          if(route==='/api/app-sessions/approve'&&req.method==='POST')return account.appSession?json(res,{error:'Confirm this in the browser.',code:'BROWSER_REQUIRED'},403):json(res,online.apps.approve(account.principal,input),201);
          if(route==='/api/app-sessions'&&req.method==='GET')return json(res,online.apps.list(account.principal));
          const target=route.match(/^\/api\/app-sessions\/([\w-]+)\/revoke$/);
          if(target&&req.method==='POST')return json(res,await online.apps.revoke(account.principal.userId,target[1]==='current'?account.appSession:target[1]));
          return json(res,{error:'Not found.'},404);
        }
        if(route.startsWith('/api/devices')){
          if(!account.user)return json(res,{error:'Account sign-in is required.'},401);
          if(route==='/api/devices/pair/approve'&&req.method==='POST')return json(res,await online.devices.approve(account.principal,input));
          if(route==='/api/devices'&&req.method==='GET'){const result=online.devices.list(account.principal);return json(res,{...result,devices:(result.devices||[]).map(d=>{const quota=online.sync.quotaFor(d.id,account.principal.userId);return quota?{...d,quota}:d;})});}
          const device=route.match(/^\/api\/devices\/([^/]+)(\/revoke)?$/);
          if(device&&(req.method==='PATCH'&&!device[2]||req.method==='POST'&&device[2]))return json(res,await online.devices.edit(account.principal,device[1],input,{revoke:!!device[2]}));
          return json(res,{error:'Not found.'},404);
        }
        if(route==='/api/bootstrap'&&req.method==='GET'){
          if(!account.user)return json(res,{error:'Account sign-in is required.',code:'AUTH_REQUIRED'},401);
          return json(res,{token:account.csrfToken,user:account.user,mode:'online',snapshot:{projects:online.projects(account.principal),cursor:coordinator.state.sequence}});
        }
        const answer=route.match(/^\/api\/project-requests\/([\w-]+)\/(approve|refuse)$/);
        if(answer&&req.method==='POST'){if(!account.user)return json(res,{error:'Account sign-in is required.'},401);return json(res,await online.requests.answer(account,answer[1],input,{approve:answer[2]==='approve'}));}
        const members=route.match(/^\/api\/projects\/([^/]+)\/members(?:\/([^/]+)(\/remove)?)?$/);
        if(members){
          const [,id,target,remove]=members;
          if(req.method==='GET'&&!target)return json(res,online.memberList(id,account.principal));
          if(!account.principal.userId)return json(res,{error:'A project manager account is required.'},403);
          if(req.method==='POST'&&!target)return json(res,await online.editMember(id,account.principal,input));
          if(req.method==='PATCH'&&target&&!remove)return json(res,await online.editMember(id,account.principal,input,decodeURIComponent(target)));
          if(req.method==='POST'&&target&&remove)return json(res,await online.editMember(id,account.principal,input,decodeURIComponent(target),{remove:true}));
        }
        const directories=route.match(/^\/api\/projects\/([^/]+)\/local-directories$/);
        if(directories&&req.method==='PATCH'){if(!account.user)return json(res,{error:'An account is required.'},403);return json(res,await online.editDirectories(directories[1],account.principal,input));}
        const registration=route.match(/^\/api\/projects\/([^/]+)\/agent-access$/);
        if(req.method==='POST'&&registration){if(!account.principal.userId)return json(res,{error:'An account is required.'},403);return json(res,await online.issueRegistration(registration[1],account.principal));}
      }
      if (req.method === 'GET' && route === '/health') return json(res, {product: 'local-agent-coordinator',version: '0.1.0',port: actualPort,buildId,capabilities: {ownerAccess: !online,online:!!online,heartbeatInbox: true,idleRestart: true,roadmap:true,idempotentWrites:true,reactions:true,agentModels:true,agentEffort:true,agentLeave:true,subagents:true,quota:!!online,avatarStyles:true,clientKinds:!!online,appSignIn:!!online,people:!!online,quotes:true,attachments:true,sessionLease:true,deviceSync:!!online,projectRequests:!!online,mcp:!!remoteMcp}});
      if (req.method === 'POST' && route === '/api/shutdown') {
        if (!coordinator.owner(token)) throw new CoordinatorError('Only the owner can stop the service.', 403);
        if (!onShutdown) throw new CoordinatorError('Shutdown is unavailable in this host.', 409);
        if (input.requireIdle === true) await coordinator.prepareIdleRestart();
        res.once('finish', () => {Promise.resolve(onShutdown()).catch(error => console.error(error.message));});return json(res, {accepted: true});
      }
      if (req.method === 'GET' && route === '/api/bootstrap') {
        if (!ownerAccess.canBootstrap(rawToken, req.headers)) throw new CoordinatorError('Owner sign-in required.', 401, {ownerSignInRequired: true});
        return json(res, {token: ownerAccess.bootstrapToken(rawToken, req.headers),snapshot: {projects: coordinator.visibleProjects(),cursor: coordinator.state.sequence}});
      }
      if (req.method === 'POST' && route === '/api/owner/ticket') {
        if (!coordinator.owner(token)) throw new CoordinatorError('Only the owner can create a sign-in ticket.', 403);
        return json(res, ownerAccess.issueTicket());
      }
      if (req.method === 'POST' && route === '/api/owner/session') {
        const session = typeof input.ticket === 'string' && ownerAccess.redeem(input.ticket);
        if (!session) throw new CoordinatorError('Sign-in ticket expired or already used. Open the launcher again.', 401, {ownerSignInRequired: true});
        res.setHeader('Set-Cookie', session.setCookie);return json(res, {token: session.token,snapshot: {projects: coordinator.visibleProjects(),cursor: coordinator.state.sequence}});
      }
      if (req.method === 'GET' && route === '/api/projects'&&online) return json(res,{projects:online.projects(account.principal),...(account.user?{...await release(),projectRequests:online.requests.pending(account.user.id),mentions:coordinator.mentionsFor(account.user.username,new Set(online.projects(account.principal).map(p=>p.id)))}:{})});
      if (req.method === 'GET' && route === '/api/projects') return json(res, {projects: coordinator.visibleProjects().map(project => {if (coordinator.owner(token)) return project;const {plannedMembers,pageAddress,repositoryPath,repositories,pageAddresses,localDirectories,...publicProject}=project;return publicProject;})});
      if (req.method === 'POST' && route === '/api/projects') {
        const created = await coordinator.createProject(input, token);let policy = null;
        if (!online&&input.installPolicy === true) try {policy = await installProjectPolicy(coordinator, created.id, token, `http://127.0.0.1:${actualPort}`, path.join(publicDirectory, '..', 'cli.mjs'));} catch (error) {policy = {installed: false,error: error.message};}
        return json(res, {project: online?online.projectView(created,account.principal):created,policy}, 201);
      }
      const rulesRoute = route.match(/^\/api\/projects\/([^/]+)\/rules(?:\/(grants|confirm))?$/);
      if (rulesRoute) {
        const [,id,action] = rulesRoute,platformFile = path.join(publicDirectory,'..','AGENT_PROTOCOL.md');
        if (req.method === 'GET' && !action) return json(res, await readRules(coordinator,id,token,platformFile));
        if (req.method === 'PATCH' && !action) return json(res, await writeRules(coordinator,id,input,token,platformFile));
        if (req.method === 'POST' && action === 'grants') return json(res, await grantRules(coordinator,id,input,token,platformFile));
        if (req.method === 'POST' && action === 'confirm') return json(res, await confirmRules(coordinator,id,input,token,platformFile));
      }
      const policy = route.match(/^\/api\/projects\/([^/]+)\/policy$/);
      if (req.method === 'POST' && policy) return json(res, await installProjectPolicy(coordinator, policy[1], token, `http://127.0.0.1:${actualPort}`, path.join(publicDirectory, '..', 'cli.mjs')));
      const project = route.match(/^\/api\/projects\/([^/]+)$/),notes = route.match(/^\/api\/projects\/([^/]+)\/notes$/),session = route.match(/^\/api\/sessions\/([^/]+)(?:\/(heartbeat|leave|events|inbox|ack))?$/);
      if (req.method === 'PATCH' && project) {const result=await coordinator.updateProject(project[1], input, token);return json(res,online?{project:online.projectView(result.project,account.principal)}:result);}
      // An agent leaves the project: by itself, or sent away by a manager or the person who runs it.
      const departure = route.match(/^\/api\/projects\/([^/]+)\/agents\/([^/]+)\/leave$/);
      if (req.method === 'POST' && departure) return json(res, await coordinator.depart(departure[1], decodeURIComponent(departure[2]), token));
      const deletion = route.match(/^\/api\/projects\/([^/]+)\/delete$/);
      if (req.method === 'POST' && deletion) return json(res, await coordinator.updateProject(deletion[1], input, token, {remove:true}));
      const roadmap=route.match(/^\/api\/projects\/([^/]+)\/roadmap(?:\/(claim|render))?$/);
      if(roadmap){
        const [,id,action]=roadmap;
        if(req.method==='GET'&&action==='render'){
          // Cookie authorization is read-only here; mutations still require the bound API token.
          const reader=!online&&ownerAccess.cookie(req.headers)?coordinator.ownerToken:token;
          const value=coordinator.roadmap(id,reader);
          res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':roadmapPolicy,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=()'});
          res.end(renderRoadmap(value.html,url.searchParams.get('theme')));return;
        }
        if(req.method==='GET'&&!action)return json(res,{roadmap:coordinator.roadmap(id,token)});
        if(req.method==='PATCH'&&!action)return json(res,await coordinator.updateRoadmap(id,input,token));
        if(req.method==='POST'&&action==='claim')return json(res,await coordinator.updateRoadmap(id,input,token,{claim:true}));
      }
      if (req.method === 'GET' && project) {
        coordinator.authorizeProject(project[1], token, {requireActive: false});const snapshot = coordinator.snapshot(project[1]);
        if(online)Object.assign(snapshot,{project:online.projectView(snapshot.project,account.principal)},online.sync.view(project[1]),{people:coordinator.people(project[1])});
        return json(res, snapshot);
      }
      const conversation = route.match(/^\/api\/projects\/([^/]+)\/messages$/);
      if (conversation && req.method === 'GET') {
        coordinator.authorizeProject(conversation[1], token, {requireActive: false});const q = url.searchParams;
        return json(res, coordinator.conversation(conversation[1], {after: q.get('after') || '',before: q.get('before') || '',search: (q.get('q') || '').slice(0, 200),limit: Number(q.get('limit')) || 30}));
      }
      if (notes && req.method === 'GET') {
        coordinator.authorizeProject(notes[1], token, {requireActive: false});const query = (url.searchParams.get('q') || '').toLowerCase();
        return json(res, {notes: coordinator.state.notes.filter(n => n.projectId === notes[1] && (!query || `${n.title}\n${n.text}\n${n.tags.join(' ')}`.toLowerCase().includes(query)))});
      }
      if (notes && req.method === 'POST') return json(res, await coordinator.postNote(notes[1], input, token), 201);
      if (req.method === 'POST' && route === '/api/uploads') return json(res, await uploads.begin(input, token), 201);
      const upload = route.match(/^\/api\/uploads\/([\w-]+)(\/remove)?$/),shared = route.match(/^\/api\/files\/([\w-]+)$/);
      if (upload && req.method === 'PUT' && !upload[2]) return json(res, await uploads.part(upload[1], Number(url.searchParams.get('offset')), part, token));
      if (upload && req.method === 'POST' && upload[2]) return json(res, await uploads.drop(upload[1], token));
      if (shared && ['GET', 'HEAD'].includes(req.method)) return await uploads.send(shared[1], token, req, res, url.searchParams.has('download'));
      if (req.method === 'POST' && route === '/api/messages/read') return json(res, await coordinator.readMessages(input, token));
      if (req.method === 'POST' && route === '/api/agents/join') return json(res, await coordinator.join(input), 201);
      if (req.method === 'POST' && route === '/api/messages') return json(res, await coordinator.sendMessage(input, token), 201);
      const reaction = route.match(/^\/api\/messages\/([\w-]+)\/reactions$/);if (req.method === 'POST' && reaction) return json(res, await coordinator.react(reaction[1], input, token));
      if (session) {
        const [, id, action] = session;
        if (req.method === 'PATCH' && !action) return json(res, await coordinator.update(id, input, token));
        if (req.method === 'POST' && action === 'heartbeat') return json(res, await coordinator.heartbeat(id, input, token));
        if (req.method === 'POST' && action === 'leave') return json(res, await coordinator.leave(id, input, token));
        if (req.method === 'GET' && action === 'inbox') return json(res, coordinator.inbox(id, token));
        if (req.method === 'POST' && action === 'ack') return json(res, await coordinator.acknowledge(id, input, token));
        if (req.method === 'GET' && action === 'events') {
          const abort = new AbortController();res.once('close', () => abort.abort());
          const result = await coordinator.waitEvents(id, Number(url.searchParams.get('after') || 0), Number(url.searchParams.get('wait') || 0), token, abort.signal);
          if(online)await online.authenticate(req);
          if (!res.destroyed) return json(res, result);return;
        }
      }
      const download = route.match(/^\/downloads\/(version\.json|AgentDesk-(?:\d+\.\d+\.\d+-Portable|Speech-\d+)\.zip)$/);
      if (downloads && ['GET', 'HEAD'].includes(req.method) && download) {
        const file = path.join(downloads, download[1]),zip = file.endsWith('.zip');let size;try {size = (await stat(file)).size;} catch {throw new CoordinatorError('Not found.', 404);}
        res.writeHead(200, {'Content-Type': zip ? 'application/zip' : 'application/json; charset=utf-8','Content-Length': size,'Cache-Control': zip ? 'public, max-age=86400' : 'no-store','X-Content-Type-Options': 'nosniff',...(zip ? {'Content-Disposition': 'attachment; filename="' + download[1] + '"'} : {})});
        if (req.method === 'HEAD') return res.end();
        return await pipeline(createReadStream(file), res).catch(() => res.destroy());
      }
      const picture = route.match(/^\/avatars\/([a-z0-9-]{1,40}\.jpg|NOTICE\.md)$/);
      if (req.method === 'GET' && picture) {
        let content;try {content = await readFile(path.join(publicDirectory, 'avatars', picture[1]));} catch {throw new CoordinatorError('Not found.', 404);}
        res.writeHead(200, {'Content-Type': picture[1].endsWith('.jpg') ? 'image/jpeg' : 'text/plain; charset=utf-8','Cache-Control': 'public, max-age=86400','X-Content-Type-Options': 'nosniff'});return res.end(content);
      }
      if (req.method === 'GET' && assets[route]) {
        const [file, mime] = assets[route];let content = await readFile(path.join(publicDirectory, file));
        if(online&&file==='index.html')content=Buffer.from(content.toString().replace('<html ',`<html data-base-path="${online.basePath}" data-auth-mode="online" `));
        res.writeHead(200, {'Content-Type': mime + '; charset=utf-8','Cache-Control': 'no-store','X-Content-Type-Options': 'nosniff','Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'"});res.end(content);return;
      }
      return json(res, {error: 'Not found.'}, 404);
    } catch (error) {
      if (res.destroyed) return;
      json(res, {error: error.message,...(error.details || {})}, error.status || 500);
    }
  });
  server.ownerAccess = ownerAccess;return server;
}
