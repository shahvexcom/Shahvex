'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {Pool}=require('pg');
const {officeRequest}=require('./native-office.cjs');

async function main() {
  const [leadId,consent]=process.argv.slice(2);
  const runtime=process.env.SHAHVEX_SIP_AGENTS && path.dirname(process.env.SHAHVEX_SIP_AGENTS);
  const connectionString=process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL;
  if(!runtime||!connectionString||!/^[1-9]\d{0,9}$/.test(leadId||'')||consent!=='--consent-confirmed')
    throw Error('Supply the verified test lead ID and --consent-confirmed using the Office runtime environment.');
  const filename=path.join(runtime,'pilot-permit.json');
  if(fs.existsSync(filename+'.used')) throw Error('The one-call permit has already been used.');
  const database=new Pool({connectionString,connectionTimeoutMillis:2500,max:1});
  try {
    const dialer=await officeRequest(database);
    const list=await dialer.api({function:'lead_field_info',lead_id:leadId,field_name:'list_id'});
    if(list!=='1077') throw Error('VICIdial did not verify this exact lead in list 1077.');
    fs.writeFileSync(filename,JSON.stringify({leadId,recordingConsent:true,expiresAt:Date.now()+300000}),{flag:'wx',mode:0o600,flush:true});
    console.log('Office one-call recording permit armed for five minutes.');
  } finally {await database.end();}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
