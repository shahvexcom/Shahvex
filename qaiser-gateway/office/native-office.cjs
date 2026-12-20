'use strict';
const {createHash,createDecipheriv}=require('node:crypto');
const inventory=require('./inventory.json');

async function officeRequest(database) {
  const {rows:[row]}=await database.query(
    'SELECT server_url,username,secret_ciphertext FROM voip_connections WHERE id=$1 AND enabled AND deleted_at IS NULL',
    [inventory.connection]);
  const origin=new URL(row?.server_url).origin;
  if(origin!=='https://nsbpo.srws.cc') throw Error('Unexpected Office dialer');
  const [iv,tag,data]=row.secret_ciphertext.split('.').map(value=>Buffer.from(value,'base64'));
  const key=createHash('sha256').update(process.env.CREDENTIAL_ENCRYPTION_KEY||process.env.AUTH_SECRET).digest();
  const decipher=createDecipheriv('aes-256-gcm',key,iv);
  decipher.setAuthTag(tag);
  const pass=Buffer.concat([decipher.update(data),decipher.final()]).toString('utf8');
  return {
    async api(fields) {
      const endpoint=fields.function==='ra_call_control'?'/agc/api.php':'/vicidial/non_agent_api.php';
      const response=await fetch(origin+endpoint,{method:'POST',redirect:'error',
        signal:AbortSignal.timeout(2300),body:new URLSearchParams({...fields,source:'shahvex-office',user:row.username,pass})});
      if(!response.ok) throw Error('Office API unavailable');
      return (await response.text()).trim();
    },
    async leadHistory(id) {
      if(!/^[1-9]\d*$/.test(id))throw Error('Invalid lead');
      const response=await fetch(origin+'/vicidial/admin_modify_lead.php?lead_id='+id+'&CIDdisplay=Yes',{
        redirect:'error',signal:AbortSignal.timeout(3500),headers:{authorization:'Basic '+Buffer.from(row.username+':'+pass).toString('base64')}});
      if(!response.ok)throw Error('Office history unavailable');
      return response.text();
    },
    async view(fields) {
      const response=await fetch(origin+'/vicidial/admin.php?'+new URLSearchParams(fields),{redirect:'error',
        signal:AbortSignal.timeout(5000),headers:{authorization:'Basic '+Buffer.from(row.username+':'+pass).toString('base64')}});
      if(!response.ok) throw Error('Office admin readback unavailable');
      return response.text();
    },
  };
}
function nativeRow(text) {
  const [header,...rows]=text.split(/\r?\n/);
  if (rows.length!==1) return {};
  const keys=header.split('|').map(value=>value.trim().toLowerCase());
  const values=rows[0].split('|');
  if(values.length!==keys.length||new Set(keys).size!==keys.length) return {};
  return Object.fromEntries(keys.map((key,i)=>[key,values[i].trim()]));
}
module.exports={officeRequest,nativeRow};
