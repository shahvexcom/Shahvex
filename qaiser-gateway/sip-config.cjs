'use strict';
const {isIPv4}=require('node:net');
function validate(input){
 const settings={};
 for(const key of ['server','signalingSource','rtpSource','publicAddress']){
  if(!isIPv4(input[key]))throw Error('Invalid address');
  settings[key]=input[key];
 }
 for(const key of ['destination','externalExtension','peer']){
  const pattern=key==='peer'?/^[a-zA-Z0-9_-]{1,64}$/:/^\d{2,20}$/;
  if(typeof input[key]!=='string'||!pattern.test(input[key]))throw Error('Invalid routing value');
  settings[key]=input[key];
 }
 if(!Number.isInteger(input.port)||input.port<1||input.port>65535)throw Error('Invalid port');
 return {...settings,port:input.port};
}
async function settingsFor(db,connection,owner){
 const {rows:[row]}=await db.query(`select v.server_url,s.settings,s.origin,s.verified_at from voip_connections v
 left join sip_connection_settings s on s.connection_id=v.id where v.id=$1 and ($2::text is null or v.owner_id=$2)
 and v.enabled and v.status='CONNECTED' and v.deleted_at is null`,[connection,owner??null]);
 return checkedProfile(row,connection);
}
function checkedProfile(row,connection){
 if(!row)throw Error('Connection unavailable');
 const origin=new URL(row.server_url).origin;
 if(!origin.startsWith('https://')||(row.origin&&row.origin!==origin))throw Error('Connection changed');
 return {connection,origin,settings:row.settings&&validate(row.settings),verifiedAt:row.verified_at};
}
function generate(input){
 const s=validate(input);
 const peer=['['+s.peer+']','type=peer','host='+s.publicAddress,'port='+s.port,'transport=udp','context=from-shahvex-reject','qualify=yes','disallow=all','allow=ulaw','dtmfmode=rfc2833','directmedia=no','nat=force_rport,comedia'];
 const dialplan=['exten => '+s.externalExtension+',1,Set(SV_NATIVE_CALL_ID=${CALLERID(name)})',' same => n,AGI(agi://127.0.0.1:4577/call_log)',' same => n,AGI(agi-set_variables.agi)'];
 const fields=[['campaign_id','Campaign-Id','[A-Za-z0-9_-]{2,80}'],['lead_id','Lead-Id','[1-9][0-9]*'],['list_id','List-Id','[1-9][0-9]*'],['phone_number','Phone-Number','[0-9]{4,20}'],['SV_NATIVE_CALL_ID','Native-Call-Id','[A-Za-z0-9_-]{3,64}']];
 for(const [key,,pattern] of fields)dialplan.push(' same => n,GotoIf($[${REGEX("^'+pattern+'$" ${'+key+'})} = 0]?forbidden)');
 for(const [key,name] of fields)dialplan.push(' same => n,SIPAddHeader(X-VICIdial-'+name+': ${'+key+'})');
 dialplan.push(' same => n,Dial(SIP/'+s.peer+'/'+s.destination+',30)',' same => n,Hangup()',' same => n(forbidden),Hangup(21)');
 return {peer:peer.join('\n'),dialplan:dialplan.join('\n')};
}
// Resolve ownership, destination uniqueness and current settings in one snapshot.
async function destinationProfile(db,ownerConnection,destination,onVerified){
 const {rows}=await db.query(`select cfg.connection_id,v.server_url,${onVerified?"v.username,v.secret_ciphertext,":""}cfg.settings,cfg.origin,cfg.verified_at,
    v.enabled and v.status='CONNECTED' and v.deleted_at is null as available
    from sip_connection_settings cfg join voip_connections v on v.id=cfg.connection_id
    where cfg.verified_at is not null and cfg.settings->>'destination'=$1
    and v.owner_id=(select owner_id from voip_connections where id=$2)`,[destination,ownerConnection]);
 if(rows.length!==1||!rows[0].available)return;
 const profile=checkedProfile(rows[0],rows[0].connection_id);
 if(profile.verifiedAt&&profile.settings?.destination===destination){
   onVerified?.(rows[0]);
   return profile;
 }
}
module.exports={destinationProfile,settingsFor,validate,generate};
