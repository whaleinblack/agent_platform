#!/usr/bin/env python3
"""Builds the hosted release archive for deploy/publish-app.py from the working tree.

  python scripts/build-release.py RELEASE OUTPUT_FOLDER [--keep-signal-css LIVE_STYLES_CSS]

Files get LF endings and fixed metadata, so the same tree gives the same archive. --keep-signal-css takes the
.project-signal lines from the stylesheet that is live now, for as long as the wider status glow is not approved.
"""
import argparse,hashlib,io,os,shutil,tarfile
p=argparse.ArgumentParser();p.add_argument('release');p.add_argument('out');p.add_argument('--keep-signal-css');a=p.parse_args()
app=os.path.join(a.out,'app');shutil.rmtree(app,ignore_errors=True)
files=['AGENT_PROTOCOL.md','README.md','THIRD_PARTY_NOTICES.md','cli.mjs','mcp.mjs','online-server.mjs','server.mjs','package.json','docs/online-edition.md','docs/mcp.md','scripts/import-online-projects.mjs','scripts/desktop-dev-server.mjs','integrations/dsh-wake.mjs','integrations/chufa-identity-agents.patch','integrations/chufa-identity-manifest.json']
for folder in ('lib','public','public/avatars','deploy'):files+=[folder+'/'+f for f in os.listdir(folder) if os.path.isfile(folder+'/'+f)]
files+=['tests/'+f for f in os.listdir('tests') if f.endswith(('.mjs','.cjs'))]
data={}
for name in sorted(files):
    content=open(name,'rb').read()
    if not name.endswith('.jpg'):content=content.replace(b'\r\n',b'\n')
    if name=='public/styles.css' and a.keep_signal_css:
        signal=lambda line:'.project-signal' in line
        live=[l for l in open(a.keep_signal_css,encoding='utf8').read().replace('\r\n','\n').split('\n') if signal(l)];lines=content.decode().split('\n');at=[i for i,l in enumerate(lines) if signal(l)]
        if len(live)!=len(at):raise SystemExit(f'Status light rules differ in number: {len(live)} live, {len(at)} here.')
        for i,line in zip(at,live):lines[i]=line
        content='\n'.join(lines).encode()
    data[name]=content;path=os.path.join(app,name);os.makedirs(os.path.dirname(path),exist_ok=True);open(path,'wb').write(content)
target=os.path.join(a.out,f'agents-{a.release}.tar')
with tarfile.open(target,'w',format=tarfile.USTAR_FORMAT) as archive:
    for name,content in data.items():
        info=tarfile.TarInfo(name);info.size=len(content);info.mode=0o644;archive.addfile(info,io.BytesIO(content))
print(target,len(data),hashlib.sha256(open(target,'rb').read()).hexdigest())
