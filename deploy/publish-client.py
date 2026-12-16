#!/usr/bin/env python3
"""Publishes a packaged AgentDesk (desktop/Package.ps1) for the web page's download button and the app's own update.

  sudo python3 publish-client.py --zip AgentDesk-X.Y.Z-Portable.zip --manifest version.json

The package is checked against the manifest and replaced atomically; the manifest comes last, so nobody is offered a
file that is not there yet. The previous package stays for downloads that are already running.
"""
import argparse,hashlib,json,os,pathlib,re,zipfile
P=pathlib.Path;FOLDER=P('/srv/helper_sites/services/agents/downloads');BASE='https://chufa.wang/agents/downloads/'
def put(name,data):
 temporary=FOLDER/('.'+name+'.part');temporary.write_bytes(data);os.chmod(temporary,0o644);os.replace(temporary,FOLDER/name)
p=argparse.ArgumentParser();p.add_argument('--zip',required=True);p.add_argument('--manifest',required=True);a=p.parse_args()
if os.geteuid()!=0:raise SystemExit('Root is required.')
data=P(a.zip).read_bytes();raw=P(a.manifest).read_bytes();manifest=json.loads(raw.decode('utf-8-sig'));version=manifest['version'];name=f'AgentDesk-{version}-Portable.zip'
if not re.fullmatch(r'\d+\.\d+\.\d+',version) or manifest['downloadUrl']!=BASE+name or P(a.zip).name!=name:raise SystemExit('Name, version and address do not match.')
if hashlib.sha256(data).hexdigest()!=manifest['sha256'].lower():raise SystemExit('Package hash mismatch.')
with zipfile.ZipFile(a.zip) as z:
 names={n.replace('\\','/') for n in z.namelist()}
 if z.testzip() or not {'AgentDesk.exe','AgentDesk.Updater.exe','LET_AI_README.md','bridge/node.exe','bridge/mcp.mjs'}<=names:raise SystemExit('Incomplete package.')
old={}
if (FOLDER/'version.json').exists():old=json.loads((FOLDER/'version.json').read_text('utf-8-sig'))
if old and tuple(map(int,old['version'].split('.')))>tuple(map(int,version.split('.'))):raise SystemExit('A newer version is already published.')
FOLDER.mkdir(mode=0o755,exist_ok=True);os.chmod(FOLDER,0o755);put(name,data);put('version.json',raw)
for f in FOLDER.glob('AgentDesk-*-Portable.zip'):
 if f.name not in (name,f"AgentDesk-{old.get('version')}-Portable.zip"):f.unlink()
print(json.dumps({'version':version,'bytes':len(data),'sha256':manifest['sha256'],'previous':old.get('version')}))
