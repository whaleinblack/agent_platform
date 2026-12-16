import {randomUUID} from 'node:crypto';
const fail=message=>{throw Object.assign(Error(message),{status:400});};
const str=(value,label,max=2000)=>{if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x1f\x7f]/.test(value))fail('Invalid '+label+'.');return value.trim();};
function rows(input,label,local=false){if(!Array.isArray(input)||input.length>100)fail('Use up to 100 '+label+'.');const ids=new Set();return input.map(row=>{if(!row||typeof row!=='object'||Array.isArray(row))fail('Invalid '+label+'.');const id=row.id===undefined?randomUUID():str(row.id,'entry ID',100);if(ids.has(id))fail('Duplicate entry ID.');ids.add(id);const note=row.note===undefined||row.note===''?'':str(row.note,'note');return local?{id,deviceId:str(row.deviceId,'computer ID',100),deviceName:row.deviceName?str(row.deviceName,'computer name',100):'',path:str(row.path,'directory'),note}:{id,value:str(row.value,label),note};});}
export function pluralMetadata(input,{localDeviceId='local',localDeviceName='Local computer'}={}){
 const repositories=rows(input.repositories??(input.repositoryPath?[{id:'legacy-repository',value:input.repositoryPath,note:''}]:[]),'repositories');
 const pageAddresses=rows(input.pageAddresses??(input.pageAddress?[{id:'legacy-page',value:input.pageAddress,note:''}]:[]),'page addresses');
 for(const entry of pageAddresses){let u;try{u=new URL(entry.value.includes('://')?entry.value:'http://'+entry.value);}catch{fail('Invalid page address.');}if(!['http:','https:'].includes(u.protocol)||!u.hostname||u.username||u.password)fail('Use an HTTP(S) page address without credentials.');}
 const localDirectories=rows(input.localDirectories??(input.root?[{id:'legacy-root',deviceId:localDeviceId,deviceName:localDeviceName,path:input.root,note:''}]:[]),'local directories',true);
 return {repositories,pageAddresses,localDirectories};
}
