// Read-only Git inspection for bound directories, plus two deliberate actions: fetch and a clean fast-forward.
// Nothing here commits, pushes, merges, stashes or discards work.
import {execFile} from 'node:child_process';
import {stat} from 'node:fs/promises';
import path from 'node:path';
export const MAX_CHANGED_FILES=200;
const ENV={GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',GCM_INTERACTIVE:'never',GIT_SSH_COMMAND:process.env.GIT_SSH_COMMAND||'ssh -oBatchMode=yes',LC_ALL:'C'};
const scrub=text=>String(text).replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi,'$1').replace(/[\x00-\x1f\x7f]+/g,' ').trim();

export function runGit(directory,args,{timeoutMs=20_000,signal,config=[],env={}}={}){
 return new Promise((resolve,reject)=>{
  execFile('git',['-C',directory,...config.flatMap(item=>['-c',item]),...args],{timeout:timeoutMs,signal,windowsHide:true,maxBuffer:16*1024*1024,env:{...process.env,...ENV,...env}},(error,stdout,stderr)=>{
   if(!error)return resolve(stdout);
   if(error.code==='ENOENT')return reject(Object.assign(Error('Git is not installed or not on PATH.'),{code:'GIT_MISSING'}));
   const detail=error.killed?'timed out':scrub(stderr||error.message).slice(0,400);
   reject(Object.assign(Error('git '+args[0]+' failed: '+detail),{code:'GIT_FAILED'}));
  });
 });
}

// Porcelain v2 with NUL separators: file names arrive unquoted, and a rename carries its old path as the next field.
export function parseStatus(output){
 const result={branch:null,head:null,upstream:null,ahead:null,behind:null,files:[]},fields=output.split('\0');
 for(let i=0;i<fields.length;i++){
  const line=fields[i];
  if(line.startsWith('# branch.oid ')){const value=line.slice(13);if(value!=='(initial)')result.head=value;}
  else if(line.startsWith('# branch.head ')){const value=line.slice(14);result.branch=value==='(detached)'?null:value;}
  else if(line.startsWith('# branch.upstream '))result.upstream=line.slice(18);
  else if(line.startsWith('# branch.ab ')){const match=/^# branch\.ab \+(\d+) -(\d+)$/.exec(line);if(match){result.ahead=Number(match[1]);result.behind=Number(match[2]);}}
  else if(line.startsWith('1 '))result.files.push(line.split(' ').slice(8).join(' '));
  else if(line.startsWith('2 ')){result.files.push(line.split(' ').slice(9).join(' '));const from=fields[++i];if(from)result.files.push(from);}
  else if(line.startsWith('u '))result.files.push(line.split(' ').slice(10).join(' '));
  else if(line.startsWith('? '))result.files.push(line.slice(2));
 }
 return result;
}

export async function inspectWorkspace(directory,options){
 try{if(!(await stat(directory)).isDirectory())return {error:'Not a directory.'};}catch{return {error:'Directory not found on this computer.'};}
 let top;try{top=await runGit(directory,['rev-parse','--show-prefix'],options);}catch(error){return {error:error.code==='GIT_MISSING'?error.message:'Not a Git working tree.'};}
 const prefix=top.replace(/\r?\n$/,'');
 let parsed;try{parsed=parseStatus(await runGit(directory,['status','--porcelain=v2','--branch','--untracked-files=all','-z'],options));}catch(error){return {error:error.message};}
 const value=async args=>{try{return (await runGit(directory,args,options)).trim()||null;}catch{return null;}};
 const name=parsed.upstream?.split('/')[0];
 const [remote,upstreamHead]=await Promise.all([value(['remote','get-url',name||'origin']),parsed.upstream?value(['rev-parse','--verify','--quiet','@{upstream}']):null]);
 // Claims are relative to the bound directory, which may be a subfolder of the repository.
 const files=[...new Set(parsed.files.filter(file=>file.startsWith(prefix)).map(file=>file.slice(prefix.length)))].sort();
 return {remote:remote&&scrub(remote),branch:parsed.branch,head:parsed.head,upstream:parsed.upstream,upstreamHead,ahead:parsed.ahead,behind:parsed.behind,changed:files.length,changedFiles:files.slice(0,MAX_CHANGED_FILES)};
}
export async function newestChange(directory,files){
 let newest=0;for(const file of files){try{newest=Math.max(newest,(await stat(path.join(directory,file))).mtimeMs);}catch{/* Deleted files have no time. */}}
 return newest;
}
export const fetchWorkspace=(directory,options={})=>runGit(directory,['fetch','--quiet','--no-tags','--no-recurse-submodules'],{timeoutMs:60_000,...options});
export async function incomingFiles(directory,options){return (await runGit(directory,['diff','--name-only','-z','--relative','HEAD','@{upstream}'],options)).split('\0').filter(Boolean);}
export const fastForward=(directory,options={})=>runGit(directory,['merge','--ff-only','--quiet','@{upstream}'],{timeoutMs:60_000,...options});
