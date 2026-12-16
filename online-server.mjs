import path from 'node:path';import {readFile} from 'node:fs/promises';
import {Coordinator} from './lib/coordinator.mjs';import {IdentityClient,OnlineAccess} from './lib/online-access.mjs';import {createHttpServer} from './lib/http-server.mjs';import {coreBuildId} from './lib/build-id.mjs';import {RemoteMcp} from './lib/remote-mcp.mjs';
const configPath=process.env.AGENT_COORD_ONLINE_CONFIG;
if(!configPath||!path.isAbsolute(configPath))throw Error('Set an absolute private AGENT_COORD_ONLINE_CONFIG file.');
const config=JSON.parse(await readFile(configPath,'utf8'));
if(!path.isAbsolute(config.data||'')||!path.isAbsolute(config.identityTokenFile||'')||!Number.isInteger(config.port)||config.port<1024||config.port>65535)throw Error('Invalid online service paths or port.');
if(new URL(config.origin).protocol!=='https:')throw Error('Hosted mode requires HTTPS.');
const identity=new IdentityClient({baseUrl:config.identityBaseUrl,token:(await readFile(config.identityTokenFile,'utf8')).trim()});
const coordinator=new Coordinator(config.data,{metadataOnly:true});const online=new OnlineAccess(coordinator,{identity,origin:config.origin,basePath:config.basePath||'/agents'});
const server=createHttpServer(coordinator,path.join(import.meta.dirname,'public'),{port:config.port,online,downloads:config.downloads||path.join(path.dirname(config.data),'downloads'),remoteMcp:config.remoteMcp===false?null:new RemoteMcp(online),buildId:await coreBuildId(import.meta.dirname)});
let sweep;
try{
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(config.port,'127.0.0.1',resolve);});
 await coordinator.init();
 if(coordinator.state.projects.some(p=>!p.ownerUserId||p.filesystemMode!=='metadata'))throw Error('Import projects with verified ownership before starting the hosted service.');
 sweep=setInterval(()=>coordinator.sweep().catch(()=>console.error('Session sweep failed.')),1000);sweep.unref();
 console.log('Hosted Agent Platform ready at '+config.origin+online.basePath+'/');
}catch(error){server.close();throw error;}
async function shutdown(){clearInterval(sweep);await coordinator.shutdown();server.close();server.closeIdleConnections();setTimeout(()=>server.closeAllConnections(),3000).unref();}
process.on('SIGTERM',()=>shutdown().catch(()=>{process.exitCode=1;}));process.on('SIGINT',()=>shutdown().catch(()=>{process.exitCode=1;}));
