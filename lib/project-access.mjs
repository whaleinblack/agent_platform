export function projectRole(project, principal) {
  if(principal?.owner)return 'owner';
  const userId=principal?.userId||principal?.issuedByUserId;
  if(!userId)return null;
  if(project.ownerUserId===userId)return 'owner';
  return project.members?.find(member=>member.userId===userId)?.role||null;
}
export function permissionsFor(role) {
  const read=['owner','admin','editor','viewer'].includes(role),manage=['owner','admin'].includes(role),edit=manage||role==='editor';
  return {read,edit,manage,delete:role==='owner',manageMembers:manage,manageRules:manage,issueAgents:edit};
}
export function requirePermission(project,principal,action) {
  const role=projectRole(project,principal),permissions=permissionsFor(role);
  if(!permissions.read)throw Object.assign(Error('Project not found.'),{status:404});
  if(!permissions[action])throw Object.assign(Error('Your project role does not allow this action.'),{status:403,details:{code:'PROJECT_PERMISSION_REQUIRED'}});
  return role;
}
export function onlineProject(project,principal) {const role=projectRole(project,principal);return {...project,role,permissions:permissionsFor(role)};}
export function metadataFiles(input) {
  if(!Array.isArray(input)||input.length>500)throw Object.assign(Error('Use up to 500 relative file declarations.'),{status:400});
  return [...new Set(input.map(value=>{
    if(typeof value!=='string'||!value.trim()||value.length>1000||/[\x00-\x1f\x7f]/.test(value))throw Object.assign(Error('Invalid file declaration.'),{status:400});
    const normalized=value.replaceAll('\\','/'),directory=normalized.endsWith('/**'),base=directory?normalized.slice(0,-3):normalized;
    if(base.startsWith('/')||/^[a-z]:/i.test(base)||base.split('/').some(part=>!part||part==='.'||part==='..')||/[?*]/.test(base))throw Object.assign(Error('File declarations must be relative and stay inside the workspace.'),{status:400});
    // A conservative shared claim namespace also detects Windows case aliases.
    return (base+(directory?'/**':'')).toLowerCase();
  }))].sort();
}
