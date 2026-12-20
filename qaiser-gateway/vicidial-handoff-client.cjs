'use strict';

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { decryptCredential } = require('../gateway/credential-decryption.cjs');
const { createNativeHandoff } = require('./native-handoff.cjs');

function loadVicidialClient() {
  const filename=path.join(__dirname,'../lib/vicidial.ts');
  const source=fs.readFileSync(filename,'utf8');
  const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}});
  const mod={exports:{}};
  new Function('require','module','exports',outputText)(name=>name==='server-only'?{}:require(name),mod,mod.exports);
  return mod.exports;
}

function pipeStatus(body) {
  const [header,line,...other]=body.trim().split(/\r?\n/);
  if (!line||other.length) return;
  const fields=header.split('|').map(value=>value.trim().toLowerCase());
  if (!fields.includes('lead_id') || !fields.includes('status')) return;
  const row=Object.fromEntries(line.split('|').map((value,index)=>[fields[index],value.trim()]));
  return {state:row.status,nativeCallId:row.call_id||row.callerid,leadId:row.lead_id,campaign:row.campaign_id||row.campaign};
}

async function loadVerifiedNativeHandoff(database, route, secret) {
  if (!secret||!route?.verified||!route.evidence||!route.host) throw Error('Verified native handoff configuration is required.');
  const {rows:[connection]}=await database.query(`
    SELECT v.server_url,v.username,v.secret_ciphertext,d.transfer_in_group
    FROM campaign_definitions d JOIN voip_connections v ON v.id=d.connection_id AND v.owner_id=d.owner_id
    WHERE v.id=$1 AND d.external_campaign_id=$2 AND d.enabled AND v.enabled
      AND d.deleted_at IS NULL AND v.deleted_at IS NULL
  `,[route.connection,route.campaign]);
  if(!connection||connection.transfer_in_group!==route.inGroup||new URL(connection.server_url).hostname!==route.host)
    throw Error('Verified native handoff differs from the saved dialer and campaign.');
  const {vicidialRequest}=loadVicidialClient();
  const key=decryptCredential(connection.secret_ciphertext,secret);
  return createNativeHandoff({route,
    async readStatus({agentUser}){
      return pipeStatus(await vicidialRequest(connection.server_url,connection.username,key,
        {function:'agent_status',agent_user:agentUser,stage:'pipe',header:'YES'},false,2500));
    },
    async submit({agentUser,nativeCallId,inGroup}){
      const reply=await vicidialRequest(connection.server_url,connection.username,key,
        {function:'ra_call_control',agent_user:agentUser,value:nativeCallId,stage:'INGROUPTRANSFER',ingroup_choices:inGroup},true,4000);
      if (reply.trim().startsWith('SUCCESS: ra_call_control ')) return 'accepted';
      if (/^ERROR(?:\s*[:|-]|\b)/i.test(reply.trim())) return 'rejected';
      return 'uncertain';
    },
  });
}

module.exports = { loadVerifiedNativeHandoff, loadVicidialClient, pipeStatus };
