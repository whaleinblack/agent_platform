import {readFile,writeFile,mkdir} from 'node:fs/promises';import path from 'node:path';import {fileURLToPath} from 'node:url';
export function importProjects(source,{ownerUserId,ownerUsername}){
 if(!/^usr_[A-Za-z0-9_-]+$/.test(ownerUserId||'')||ownerUsername!=='preview')throw Error('Use the independently verified preview account ID.');
 if(source.version!==1||!Array.isArray(source.projects)||!Array.isArray(source.sessions))throw Error('Invalid coordinator export.');
 const state=structuredClone(Object.fromEntries(['version','sequence','projects','sessions','messages','notes','events','roadmaps','projectRules'].filter(key=>source[key]!==undefined).map(key=>[key,source[key]])));state.sequence??=0;state.events??=[];
 for(const p of state.projects){if(p.ownerUserId&&p.ownerUserId!==ownerUserId)throw Error('An existing project has different ownership; review before transferring.');Object.assign(p,{ownerUserId,ownerUsername,filesystemMode:'metadata',members:[],membershipRevision:0});state.events.push({id:++state.sequence,projectId:p.id,type:'project.ownershipImported',at:new Date().toISOString(),data:{ownerUserId,ownerUsername,source:'local-platform'}});}
 for(const s of state.sessions){delete s.tokenHash;delete s.token;delete s.issuedByUserId;s.claimedFiles=[];if(['working','waiting'].includes(s.status)){s.status='timed_out';s.endedAt=new Date().toISOString();s.summary='Imported as history; reconnect using a new online registration authorization.';}}
 for(const r of state.projectRules||[]){r.grants=[];r.confirmations=[];}
 return state;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2);const get=flag=>args[args.indexOf(flag)+1];
 if(!args.includes('--source')||!args.includes('--output')||!args.includes('--owner-id'))throw Error('Use --source STATE --output PRIVATE_EXPORT --owner-id VERIFIED_ID.');
 const output=path.resolve(get('--output'));await mkdir(path.dirname(output),{recursive:true});const source=JSON.parse(await readFile(get('--source'),'utf8'));
 const state=importProjects(source,{ownerUserId:get('--owner-id'),ownerUsername:'preview'});await writeFile(output,JSON.stringify(state),{mode:0o600,flag:'wx'});
 console.log(JSON.stringify({projects:state.projects.map(({id,name,ownerUserId})=>({id,name,ownerUserId})),sessionsImportedAsHistory:state.sessions.length}));
}
