const live = s => s.status === 'working' || s.status === 'waiting';
export function projectActivity(projectId, sessions, now = Date.now()) {
  const selected = sessions.filter(s => s.projectId === projectId);
  let working=0,waiting=0,attention=0,alerts=0;
  const recovered=new Map();
  for(const s of selected)if(live(s)||s.status==='completed')recovered.set(s.agentId,Math.max(recovered.get(s.agentId)||0,Date.parse(s.joinedAt)||0));
  for(const s of selected){
    if(live(s)){
      if(Date.parse(s.leaseExpiresAt)<=now){alerts++;continue;}
      if(s.status==='working')working++;else waiting++;
      if(s.attention==='error')alerts++;
      else if(['user','paused'].includes(s.attention))attention++;
    }else if(['failed','timed_out'].includes(s.status)){
      const ended=Date.parse(s.endedAt);
      if(Number.isFinite(ended)&&ended<=now&&now-ended<30*60000&&!(s.status==='timed_out'&&(recovered.get(s.agentId)||0)>ended))alerts++;
    }
  }
  return {signal:alerts?'red':waiting||attention?'yellow':working?'green':'off',working,waiting,attention,alerts};
}
