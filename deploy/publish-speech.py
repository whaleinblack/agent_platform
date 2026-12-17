#!/usr/bin/env python3
"""Publishes the speech recognition files of AgentDesk (desktop/Package-Speech.ps1) beside the client packages.

  sudo python3 publish-speech.py --zip AgentDesk-Speech-1.zip --sha SHA256

An archive never changes under the same name: installed clients expect its exact hash. Older numbers stay for them.
"""
import argparse,hashlib,os,pathlib,re,shutil
P=pathlib.Path;FOLDER=P('/srv/helper_sites/services/agents/downloads')
p=argparse.ArgumentParser();p.add_argument('--zip',required=True);p.add_argument('--sha',required=True);a=p.parse_args()
if os.geteuid()!=0:raise SystemExit('Root is required.')
def digest(path):
 h=hashlib.sha256()
 with open(path,'rb') as f:
  for part in iter(lambda:f.read(1<<20),b''):h.update(part)
 return h.hexdigest()
source=P(a.zip);target=FOLDER/source.name
if not re.fullmatch(r'AgentDesk-Speech-\d+\.zip',source.name):raise SystemExit('Unexpected name.')
if digest(source)!=a.sha.lower():raise SystemExit('Hash mismatch.')
if target.exists():
 if digest(target)!=a.sha.lower():raise SystemExit('Another file is already published under this name.')
else:
 temporary=FOLDER/('.'+source.name+'.part');shutil.copyfile(source,temporary);os.chmod(temporary,0o644);os.replace(temporary,target)
print(target,target.stat().st_size)
