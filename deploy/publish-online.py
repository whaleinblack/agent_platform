#!/usr/bin/env python3
"""Owner-approved, reversible first rollout. Secrets stay on the server."""
import argparse,fcntl,hashlib,json,os,pathlib,pwd,secrets,shutil,sqlite3,subprocess,tarfile,time,urllib.request,urllib.error,re
P=pathlib.Path
ROOT=P('/srv/helper_sites/services/agents');IDENT=P('/srv/chufa-identity');CONFIG=IDENT/'private/config.json';NODE='/opt/travel-planner/node-v24/bin/node'
def run(*args,cwd=None,log=None):
 return subprocess.run(args,cwd=cwd,check=True,stdout=log or subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
def digest(path):return hashlib.sha256(P(path).read_bytes()).hexdigest()
def atomic(path,data,mode=0o600,uid=None,gid=None):
 path=P(path);tmp=path.with_name(path.name+'.deploy-'+secrets.token_hex(4));tmp.write_bytes(data if isinstance(data,bytes) else data.encode());os.chmod(tmp,mode)
 if uid is not None:os.chown(tmp,uid,gid)
 os.replace(tmp,path)
def config_write(data):
 st=CONFIG.stat();atomic(CONFIG,json.dumps(data,indent=2)+'\n',st.st_mode&0o777,st.st_uid,st.st_gid)
def extract(archive,target):
 target.mkdir(mode=0o755,parents=True,exist_ok=False)
 with tarfile.open(archive) as tar:
  for member in tar.getmembers():
   parts=P(member.name).parts
   if P(member.name).is_absolute() or '..' in parts or not(member.isdir() or member.isfile()) or member.size>10*1024*1024:raise RuntimeError('Unsafe release archive')
  tar.extractall(target,filter='data')
 for item in target.rglob('*'):os.chmod(item,0o755 if item.is_dir() else 0o644)
def link(path,target):
 tmp=P(str(path)+'.deploy-'+secrets.token_hex(4));tmp.symlink_to(target);os.replace(tmp,path)
def request(url,headers=None):
 try:
  with urllib.request.urlopen(urllib.request.Request(url,headers=headers or {}),timeout=10) as r:return r.status,r.read(),dict(r.headers)
 except urllib.error.HTTPError as e:return e.code,e.read(),dict(e.headers)
def wait(url):
 for _ in range(40):
  try:
   status,body,_=request(url)
   if status==200:return body
  except (OSError,urllib.error.URLError):pass
  time.sleep(.25)
 raise RuntimeError('Service health timed out')
def main():
 parser=argparse.ArgumentParser();
 for name in ['release','app','app-sha','identity','identity-sha','state','state-sha','owner-id']:parser.add_argument('--'+name,required=True)
 a=parser.parse_args()
 if os.geteuid()!=0 or not re.fullmatch(r'\d{8}T\d{6}JST',a.release):raise RuntimeError('Root operator and explicit release required')
 for file,sha in [(a.app,a.app_sha),(a.identity,a.identity_sha),(a.state,a.state_sha)]:
  if digest(file)!=sha:raise RuntimeError('Artifact checksum mismatch')
 ROOT.mkdir(parents=True,exist_ok=True);(ROOT/'releases').mkdir(exist_ok=True);(ROOT/'backups').mkdir(mode=0o700,exist_ok=True)
 backup=ROOT/'backups'/a.release;backup.mkdir(mode=0o700)
 old_identity=(IDENT/'current').resolve();old_app=(ROOT/'current').resolve() if (ROOT/'current').is_symlink() else None
 helper=P('/etc/nginx/snippets/helper-sites.conf');snippet=P('/etc/nginx/snippets/agents.conf');unit=P('/etc/systemd/system/chufa-agents.service')
 old_helper=helper.read_bytes();old_snippet=snippet.read_bytes() if snippet.exists() else None;old_unit=unit.read_bytes() if unit.exists() else None
 if old_snippet is not None and b'127.0.0.1:8794' not in old_snippet:raise RuntimeError('Existing agents route needs separate review')
 for name,data in [('helper-sites.conf',old_helper),('agents.conf',old_snippet),('chufa-agents.service',old_unit)]:
  if data is not None:atomic(backup/name,data)
 cfg=json.loads(CONFIG.read_text());shutil.copy2(CONFIG,backup/'identity-config.json');os.chmod(backup/'identity-config.json',0o600)
 db=sqlite3.connect(cfg['database'],timeout=10);db.execute('PRAGMA foreign_keys=ON')
 row=db.execute("SELECT id,username,status,role FROM users WHERE id=? AND lower(username)='preview'",(a.owner_id,)).fetchone()
 if not row or row[2:]!=('active','admin'):raise RuntimeError('Verified preview identity changed; aborting')
 previous_grant=bool(db.execute("SELECT 1 FROM identity_grants WHERE user_id=? AND service='agents'",(a.owner_id,)).fetchone())
 saved=sqlite3.connect(backup/'identity.sqlite');db.backup(saved);saved.close()
 app_release=ROOT/'releases'/a.release;identity_release=IDENT/'releases'/('agents-'+a.release)
 extract(a.app,app_release);extract(a.identity,identity_release)
 manifest=json.loads((app_release/'integrations/chufa-identity-manifest.json').read_text())
 for name,values in manifest.items():
  if digest(old_identity/name)!=values['before'] or digest(identity_release/name)!=values['after']:raise RuntimeError('Identity source no longer matches reviewed baseline')
 log=open(backup/'validation.log','w')
 run(NODE,'--test',*map(str,sorted((identity_release/'tests').glob('*.test.mjs'))),cwd=identity_release,log=log)
 run(NODE,'--test',*map(str,sorted((app_release/'tests').glob('*.test.mjs'))),cwd=app_release,log=log);log.close()
 imported=json.loads(P(a.state).read_text())
 if not imported.get('projects') or any(p.get('ownerUserId')!=a.owner_id or p.get('ownerUsername')!='preview' or p.get('filesystemMode')!='metadata' for p in imported['projects']):raise RuntimeError('Imported project ownership mismatch')
 if any('tokenHash' in s or 'token' in s or s.get('status') in ('working','waiting') for s in imported['sessions']):raise RuntimeError('Local credentials or active sessions in import')
 try:account=pwd.getpwnam('chufa-agents')
 except KeyError:run('useradd','--system','--home-dir',str(ROOT),'--shell','/usr/sbin/nologin','chufa-agents');account=pwd.getpwnam('chufa-agents')
 for directory in [ROOT/'state',ROOT/'private']:
  directory.mkdir(mode=0o700,exist_ok=True);os.chown(directory,account.pw_uid,account.pw_gid);os.chmod(directory,0o700)
 statefile=ROOT/'state/state.json'
 if statefile.exists():
  existing=json.loads(statefile.read_text())
  if old_app is None and {(p['id'],p.get('ownerUserId')) for p in existing['projects']}!={(p['id'],a.owner_id) for p in imported['projects']}:raise RuntimeError('Existing platform state needs an explicit migration review')
  shutil.copy2(statefile,backup/'platform-state.json')
 else:atomic(statefile,json.dumps(imported),uid=account.pw_uid,gid=account.pw_gid)
 client=next((c for c in cfg['clients'] if c.get('id')=='agent-platform'),None);added_client=client is None
 if client is None:client={'id':'agent-platform','token':secrets.token_hex(32),'services':['agents'],'userLookup':True};cfg['clients'].append(client)
 elif client.get('services')!=['agents'] or client.get('userLookup') is not True:raise RuntimeError('Existing client scope mismatch')
 atomic(ROOT/'private/identity-client.token',client['token']+'\n',uid=account.pw_uid,gid=account.pw_gid)
 appconfig={'origin':'https://chufa.wang','basePath':'/agents','port':8794,'data':str(ROOT/'state'),'identityBaseUrl':'http://127.0.0.1:4193','identityTokenFile':str(ROOT/'private/identity-client.token')}
 atomic(ROOT/'private/config.json',json.dumps(appconfig,indent=2)+'\n',uid=account.pw_uid,gid=account.pw_gid)
 changed_identity=False;changed_nginx=False;started_app=False
 try:
  config_write(cfg)
  with db:
   if not previous_grant:db.execute("INSERT INTO identity_grants(user_id,service) VALUES (?,'agents')",(a.owner_id,));db.execute('UPDATE identity_meta SET revision=revision+1 WHERE id=1')
  atomic(backup/'operation.json',json.dumps({'release':a.release,'ownerUserId':a.owner_id,'ownerUsername':'preview','addedServiceGrant':not previous_grant,'addedClient':added_client,'oldIdentity':str(old_identity),'oldApp':str(old_app) if old_app else None},indent=2)+'\n')
  link(IDENT/'current',identity_release);changed_identity=True;run('systemctl','restart','chufa-identity.service');wait('http://127.0.0.1:4193/account/api/session')
  status,body,_=request('http://127.0.0.1:4193/internal/user?service=agents&id='+a.owner_id,{'Authorization':'Bearer '+client['token']})
  if status!=200 or json.loads(body)['user']['username']!='preview':raise RuntimeError('Central preview access verification failed')
  link(ROOT/'current',app_release);atomic(unit,(app_release/'deploy/chufa-agents.service').read_bytes(),0o644)
  run('systemctl','daemon-reload');run('systemctl','enable','chufa-agents.service');started_app=True;run('systemctl','restart','chufa-agents.service');health=json.loads(wait('http://127.0.0.1:8794/agents/health'))
  if not health['capabilities'].get('online'):raise RuntimeError('Online service is not running')
  atomic(snippet,(app_release/'deploy/nginx-agents.conf').read_bytes(),0o644)
  include=b'include /etc/nginx/snippets/agents.conf;'
  if include not in old_helper:atomic(helper,old_helper.rstrip()+b'\n\n'+include+b'\n',0o644)
  run('nginx','-t');run('systemctl','reload','nginx');changed_nginx=True
  status,body,_=request('https://chufa.wang/agents/')
  if status!=200 or b'data-auth-mode="online"' not in body:raise RuntimeError('Hosted page verification failed')
  for route in ['/agents/api/projects','/agents/api/bootstrap']:
   if request('https://chufa.wang'+route)[0]!=401:raise RuntimeError('Anonymous data protection failed')
  if request('https://chufa.wang/agents/api/owner/ticket')[0]!=403:raise RuntimeError('Desktop owner endpoint exposed')
  from html.parser import HTMLParser
  from urllib.parse import urljoin
  class Assets(HTMLParser):
   def __init__(self):super().__init__();self.paths=[]
   def handle_starttag(self,tag,attrs):
    attrs=dict(attrs)
    if tag=='script' and attrs.get('src'):self.paths.append(attrs['src'])
    if tag=='link' and attrs.get('rel')=='stylesheet':self.paths.append(attrs['href'])
  assets=Assets();assets.feed(body.decode())
  for asset in assets.paths:
   if request(urljoin('https://chufa.wang/agents/',asset))[0]!=200:raise RuntimeError('Application asset failed')
  for url in ['https://chufa.wang/account/api/session','https://chufa.wang/creditcards/','https://chufa.wang/live/']:
   if request(url)[0]!=200:raise RuntimeError('Existing site regression: '+url)
  result={'status':'deployed','release':a.release,'url':'https://chufa.wang/agents/','owner':{'id':a.owner_id,'username':'preview'},'projects':len(imported['projects']),'buildId':health['buildId'],'anonymousProjectsDenied':True,'assetsVerified':len(assets.paths),'backup':str(backup)}
  atomic(backup/'result.json',json.dumps(result,indent=2)+'\n');print(json.dumps(result))
 except Exception:
  if changed_nginx:
   atomic(helper,old_helper,0o644)
   if old_snippet is not None:atomic(snippet,old_snippet,0o644)
   elif snippet.exists():snippet.unlink()
   run('nginx','-t');run('systemctl','reload','nginx')
  else:
   atomic(helper,old_helper,0o644)
   if old_snippet is not None:atomic(snippet,old_snippet,0o644)
   elif snippet.exists():snippet.unlink()
  if started_app:
   if old_app:link(ROOT/'current',old_app);run('systemctl','restart','chufa-agents.service')
   else:run('systemctl','disable','--now','chufa-agents.service')
  if old_unit is not None:atomic(unit,old_unit,0o644)
  if changed_identity:link(IDENT/'current',old_identity)
  current=json.loads(CONFIG.read_text())
  if added_client:current['clients']=[c for c in current['clients'] if c.get('id')!='agent-platform'];config_write(current)
  if not previous_grant:
   with db:db.execute("DELETE FROM identity_grants WHERE user_id=? AND service='agents'",(a.owner_id,));db.execute('UPDATE identity_meta SET revision=revision+1 WHERE id=1')
  if changed_identity:run('systemctl','restart','chufa-identity.service');wait('http://127.0.0.1:4193/account/api/session')
  raise
 finally:db.close()
if __name__=='__main__':
 with open('/run/lock/chufa-agents-deploy.lock','w') as lock:
  fcntl.flock(lock,fcntl.LOCK_EX);main()
