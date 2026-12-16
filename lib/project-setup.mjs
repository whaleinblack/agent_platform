// The standard questions an agent goes through before it may request a new project: name, repository and, when the
// repository is not public, how this computer signs in to it. Answers are checked against the real repository.
import {stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {runGit} from './git-workspace.mjs';

const question=(id,ask,options,problem)=>({state:'question',question:{id,ask,...(options?{options}:{}),...(problem?{problem}:{})}});
const ASK={
 name:'这个项目叫什么名字？',
 repository:'项目的 Git 仓库地址是什么？还没有仓库的话，请回答“暂无仓库”。',
 access:'这个仓库不是公开的（或地址有误）。这台电脑用什么方式登录它？',
 key:'请提供本机私钥文件的路径（只要路径，不要粘贴私钥内容）。',
 duplicate:'已经有同名或使用同一仓库的项目。要直接使用它，还是仍然新建一个？'
};
const ACCESS_OPTIONS=['cli：使用本机已有的 Git / GitHub CLI 登录状态','ssh_key：使用本机私钥（请给出文件路径）','地址写错了：重新提供仓库地址'];

// Returns the address to store. Only encrypted, non-executing transports are accepted.
export function repositoryAddress(input){
 const text=input.trim();
 if(/^[\w.-]+@[\w.-]+:[^\s:][^\s]*$/.test(text)&&!text.startsWith('-'))return text;
 let url;try{url=new URL(/^[\w-]+(\.[\w-]+)+\/\S+$/.test(text)?'https://'+text:text);}catch{throw Error('这不是有效的 Git 地址，例如 https://github.com/用户/仓库 或 git@github.com:用户/仓库.git。');}
 if(!['https:','ssh:'].includes(url.protocol)||!url.hostname||url.hostname.startsWith('-')||url.pathname.length<2)throw Error('只支持 https 或 ssh 的 Git 地址。');
 if(url.password||url.protocol==='https:'&&url.username)throw Error('地址里含有账号或令牌。请提供不含凭据的地址，登录方式另外选择。');
 url.search='';url.hash='';return url.href;
}
const parts=address=>{const scp=/^[\w.-]+@([\w.-]+):(.+)$/.exec(address);if(scp)return [scp[1],scp[2]];const url=new URL(address);return [url.hostname,url.pathname];};
export const sameRepository=(a,b)=>{try{const [x,y]=[a,b].map(v=>{const [host,file]=parts(v);return host.toLowerCase()+'/'+file.replace(/^\/+|\/+$/g,'').replace(/\.git$/i,'').toLowerCase();});return x===y;}catch{return a===b;}};
const anonymousAddress=address=>{const [host,file]=parts(address);return 'https://'+host+'/'+file.replace(/^\/+/,'');};

export async function keyFile(input){
 const text=input.trim().replace(/^~(?=[\\/])/,homedir());
 if(/BEGIN [A-Z ]*PRIVATE KEY/.test(input))throw Error('请只提供私钥文件的路径，不要提供私钥内容。');
 if(!path.isAbsolute(text)||/['"\x00-\x1f]/.test(text))throw Error('请提供私钥文件的完整路径。');
 if(/\.pub$/i.test(text))throw Error('这是公钥文件。请提供对应的私钥路径（没有 .pub）。');
 try{if(!(await stat(text)).isFile())throw Error();}catch{throw Error('在这台电脑上找不到这个私钥文件。');}
 return path.resolve(text);
}
// Git options and environment for a stored access method. The key path is used in place; its content is never read here.
export function accessOptions(access){
 if(access?.method==='ssh_key')return {env:{GIT_SSH_COMMAND:`ssh -i '${access.keyPath.replaceAll('\\','/')}' -oIdentitiesOnly=yes -oBatchMode=yes`}};
 if(access?.method==='gh')return {config:['credential.helper=','credential.helper=!gh auth git-credential']};
 if(access?.method==='public')return {config:['credential.helper='],env:{GIT_ASKPASS:'',SSH_ASKPASS:''}};
 return {};
}
const NETWORK=/resolve host|timed out|unable to connect|failed to connect|network is unreachable|connection (reset|refused)/i;
export async function probe(address,access,{git=runGit,signal}={}){
 const {config=[],env={}}=accessOptions(access);
 try{await git(homedir(),['ls-remote','--quiet','--',address,'HEAD'],{timeoutMs:20_000,signal,config,env:{...env,GIT_ALLOW_PROTOCOL:'https:ssh'}});return {ok:true};}
 catch(error){if(error.code==='GIT_MISSING')throw error;return {ok:false,network:NETWORK.test(error.message),message:error.message};}
}
async function originOf(directory,git){try{return (await git(directory,['remote','get-url','origin'])).trim();}catch{return '';}}

// answers: {name,repository,access,key_path,directory,allow_duplicate}. Returns the next question or {state:'ready',…}.
export async function nextStep(answers,{projects=[],git=runGit,signal}={}){
 let directory='';
 if(answers.directory){if(!path.isAbsolute(answers.directory))throw Error('directory 需要完整路径。');try{if(!(await stat(answers.directory)).isDirectory())throw Error();}catch{throw Error('在这台电脑上找不到这个目录：'+answers.directory);}directory=path.resolve(answers.directory);}
 const name=answers.name?.trim();if(!name)return question('name',ASK.name);
 let repository='',source='user';
 if(answers.repository===undefined){const found=directory&&await originOf(directory,git);if(found){try{repository=repositoryAddress(found.replace(/^(https:\/\/)[^/@]+@/i,'$1'));source='directory';}catch{/* A local-path or unusual remote still needs the user's answer. */}}if(!repository)return question('repository',ASK.repository);}
 else if(!/^none$/i.test(answers.repository.trim())){try{repository=repositoryAddress(answers.repository);}catch(error){return question('repository',ASK.repository,null,error.message);}}
 const duplicate=projects.find(p=>p.name.trim().toLowerCase()===name.toLowerCase()||repository&&(p.repositories||[]).some(r=>sameRepository(r.value,repository)));
 if(duplicate&&!answers.allow_duplicate)return {...question('duplicate',ASK.duplicate,['使用现有项目','仍然新建（allow_duplicate: true）']),existing:{id:duplicate.id,name:duplicate.name}};
 let access={method:'none'};
 if(repository){
  const open=await probe(anonymousAddress(repository),{method:'public'},{git,signal});
  if(open.network)throw Error('现在连不上这个仓库的服务器，无法检查访问方式。请检查网络后重试。');
  if(open.ok)access={method:'public'};
  else if(answers.access==='cli'){
   access={method:'cli'};let result=await probe(repository,access,{git,signal});
   // GitHub CLI can be signed in without being registered as a Git credential helper.
   if(!result.ok&&repository.startsWith('https://github.com/')){const gh=await probe(repository,{method:'gh'},{git,signal});if(gh.ok){access={method:'gh'};result=gh;}}
   if(!result.ok)return question('access',ASK.access,ACCESS_OPTIONS,'本机现有的登录状态读不到这个仓库。可以先在终端登录（例如 gh auth login）再试。');
  }else if(answers.access==='ssh_key'){
   if(!answers.key_path)return question('key_path',ASK.key);
   let keyPath;try{keyPath=await keyFile(answers.key_path);}catch(error){return question('key_path',ASK.key,null,error.message);}
   const [host,file]=parts(repository),ssh=repository.startsWith('https:')?'git@'+host+':'+file.replace(/^\/+/,''):repository;
   const result=await probe(ssh,{method:'ssh_key',keyPath},{git,signal});
   if(!result.ok)return question('key_path',ASK.key,null,/host key verification/i.test(result.message)?'这台电脑还没有信任该服务器的 SSH 指纹。请用户先在终端手动连接一次并核对指纹。':'用这把私钥读不到仓库。请确认它有权限；带密码的私钥需要先加入 ssh-agent，然后选择 cli。');
   access={method:'ssh_key',keyPath};repository=ssh;
  }else return question('access',ASK.access,ACCESS_OPTIONS);
 }
 return {state:'ready',project:{name,description:answers.description?.trim()||'',repository,directory},access,source};
}
