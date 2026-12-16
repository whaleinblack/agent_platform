#!/usr/bin/env python3
"""Incremental application-only update; leaves identity, nginx and live state in place."""
import argparse,tempfile,fcntl,hashlib,json,os,pathlib,secrets,shutil,subprocess,tarfile,time,urllib.request,urllib.error,re
P=pathlib.Path;ROOT=P('/srv/helper_sites/services/agents');NODE='/opt/travel-planner/node-v24/bin/node';UNIT='chufa-agents.service'
def run(*args,cwd=None,log=None):return subprocess.run(args,cwd=cwd,check=True,stdout=log or subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
def request(path):
 try:
  with urllib.request.urlopen('https://chufa.wang'+path,timeout=10) as r:return r.status,r.read()
 except urllib.error.HTTPError as e:return e.code,e.read()
def link(target):
 tmp=ROOT/('current.deploy-'+secrets.token_hex(4));tmp.symlink_to(target);os.replace(tmp,ROOT/'current')
def active():
 state=json.loads((ROOT/'state/state.json').read_text());now=time.time()
 from datetime import datetime
 return [s for s in state['sessions'] if s['status'] in ('working','waiting') and datetime.fromisoformat(s['leaseExpiresAt'].replace('Z','+00:00')).timestamp()>now]
def idle():
 if active():raise RuntimeError('Online agents are active; coordinate their completion before updating.')
# Validation disturbs nobody, so only the switch waits until no agent has been active for a few seconds.
def wait_idle(minutes):
 end=time.time()+minutes*60;quiet=0
 while True:
  try:idle();quiet+=1
  except (RuntimeError,ValueError):
   quiet=0
   if time.time()>=end:raise
  if quiet>=3:return
  time.sleep(2)
# Starts the candidate's state code on a private copy of the live state; a release that cannot read it never goes live.
def rehearse(target):
 work=P(tempfile.mkdtemp(prefix='agents-rehearsal-',dir=ROOT/'backups'))
 try:
  shutil.copy2(ROOT/'state/state.json',work/'state.json')
  code="""import {readFile} from 'node:fs/promises';import {Coordinator} from './lib/coordinator.mjs';
const dir=process.argv[1],names=['projects','messages','notes','sessions','devices','roadmaps','projectRules'],count=s=>names.map(n=>(s[n]||[]).length).join();
const before=count(JSON.parse(await readFile(dir+'/state.json','utf8')));const c=await new Coordinator(dir,{metadataOnly:true}).init();
if(count(c.state)!==before)throw Error('Record counts changed: '+before+' -> '+count(c.state));for(const p of c.state.projects)c.snapshot(p.id);console.log('rehearsal ok '+before);"""
  print(run(NODE,'--input-type=module','-e',code,str(work),cwd=target).stdout.strip(),flush=True)
 finally:shutil.rmtree(work)
def main():
 p=argparse.ArgumentParser()
 for name in ['release','app','sha','previous','build-id']:p.add_argument('--'+name,required=True)
 p.add_argument('--wait-minutes',type=float,default=0)
 p.add_argument('--allow-active',action='store_true',help='Only with the user\'s approval: ends running sessions; agents register again with their next call.')
 a=p.parse_args()
 if os.geteuid()!=0 or not re.fullmatch(r'\d{8}T\d{6}JST',a.release):raise RuntimeError('Root and an explicit release are required.')
 if not re.fullmatch(r'[a-f0-9]{64}',a.sha) or hashlib.sha256(P(a.app).read_bytes()).hexdigest()!=a.sha:raise RuntimeError('Archive hash mismatch.')
 old=(ROOT/'current').resolve()
 if old.name!=a.previous:raise RuntimeError('Current release changed. Re-review before activation.')
 target=ROOT/'releases'/a.release;target.mkdir(mode=0o755)
 with tarfile.open(a.app) as tar:
  for m in tar.getmembers():
   path=P(m.name)
   if path.is_absolute() or '..' in path.parts or not(m.isdir() or m.isfile()) or m.size>10*1024*1024 or any(part.startswith('.') for part in path.parts):raise RuntimeError('Unsafe application archive.')
  tar.extractall(target,filter='data')
 for f in target.rglob('*'):os.chmod(f,0o755 if f.is_dir() else 0o644)
 backup=ROOT/'backups'/a.release;backup.mkdir(mode=0o700)
 with open(backup/'validation.log','w') as log:run(NODE,'--test',*map(str,sorted((target/'tests').glob('*.test.mjs'))),cwd=target,log=log)
 rehearse(target)
 result={'release':a.release,'previous':a.previous,'archiveSha256':a.sha,'expectedBuildId':a.build_id,'scope':'application-only','identityChanged':False,'nginxChanged':False}
 (backup/'operation.json').write_text(json.dumps(result,indent=2)+'\n')
 print('validated',flush=True)
 if not a.allow_active:wait_idle(a.wait_minutes)
 if (ROOT/'current').resolve()!=old:raise RuntimeError('Current release changed. Re-review before activation.')
 if not a.allow_active:idle()
 interrupted=[{k:s[k] for k in ('projectId','agentId','status','claimedFiles')} for s in active()];result['interruptedSessions']=interrupted
 (backup/'operation.json').write_text(json.dumps(result,indent=2)+'\n');stopped=False
 try:
  run('systemctl','stop',UNIT);stopped=True
  state=ROOT/'state/state.json';shutil.copy2(state,backup/'platform-state.json');os.chmod(backup/'platform-state.json',0o600)
  link(target);run('systemctl','start',UNIT)
  health=None
  for _ in range(40):
   try:
    status,body=request('/agents/health')
    if status==200 and json.loads(body).get('buildId')==a.build_id:health=json.loads(body);break
   except (OSError,ValueError,urllib.error.URLError):pass
   time.sleep(.25)
  if not health:raise RuntimeError('Candidate health/build verification failed.')
  missing=[c for c in ('deviceSync','projectRequests','mcp','idempotentWrites','sessionLease','reactions','clientKinds','agentModels','avatarStyles','appSignIn','people','quotes','attachments') if not health.get('capabilities',{}).get(c)]
  if missing:raise RuntimeError('Candidate lacks capabilities: '+', '.join(missing))
  status,body=request('/agents/')
  if status!=200 or b'data-auth-mode="online"' not in body:raise RuntimeError('Hosted shell failed.')
  for path in ['/agents/api/projects','/agents/api/bootstrap','/agents/api/devices','/agents/api/device','/agents/mcp']:
   if request(path)[0]!=401:raise RuntimeError('Anonymous data protection failed.')
  for path in ['/account/api/session','/creditcards/','/live/','/agents/app.js','/agents/styles.css','/agents/roadmap.js']:
   if request(path)[0]!=200:raise RuntimeError('Existing route or asset regression: '+path)
  result.update(status='deployed',buildId=health['buildId'],url='https://chufa.wang/agents/',backup=str(backup))
  (backup/'result.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result))
 except Exception:
  if stopped:link(old);run('systemctl','restart',UNIT)
  # Keep live state and backups: an old release ignores additive metadata fields.
  raise
if __name__=='__main__':
 with open('/run/lock/chufa-agents-deploy.lock','w') as lock:fcntl.flock(lock,fcntl.LOCK_EX);main()
