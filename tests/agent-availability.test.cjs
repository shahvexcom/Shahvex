const test=require('node:test'),assert=require('node:assert/strict');
const {resolveTransfer}=require('../qaiser-gateway/office/native-roster.cjs');
const {prerequisites}=require('../qaiser-gateway/office/availability.cjs');
const row=(id,name,active)=>'<tr><td>'+id+'</td><td>'+name+'</td><td>1</td><td></td><td>'+active+' &nbsp; NA</td></tr>';
const client=(groups,checked='')=>({
 api:async()=> 'campaign_id|campaign_name|active\nSALES|Sales team|Y',
 view:async({ADD})=>ADD===1000?'ADMINISTRATION: In-Groups'+groups:'<input name=campaign_id value="SALES">'+checked
});
test('resolve exact active group or unambiguous native campaign, excluding inactive destinations',async()=>{
 const source=client(row('Team','Sales team','Y')+row('Old','Sales team','N'));
 assert.deepEqual(await resolveTransfer(source,'Team'),['Team']);
 assert.deepEqual(await resolveTransfer(source,'SALES'),['Team']);
 assert.deepEqual(await resolveTransfer(source,'Old'),[]);
 assert.deepEqual(await resolveTransfer(source,'team'),[]);
});
test('ambiguous names require selection and explicit native links take precedence',async()=>{
 const rows=row('One','Sales team','Y')+row('Two','Sales team','Y');
 assert.deepEqual(await resolveTransfer(client(rows),'SALES'),['One','Two']);
 assert.deepEqual(await resolveTransfer(client(rows,'<input name="groups[]" value="Two" checked>'),'SALES'),['Two']);
 assert.deepEqual(await resolveTransfer(client(rows,'<input name="groups[]" value="Other" checked>'),'SALES'),[]);
});
test('readiness requires verified assignment, script and credential',()=>{
 const ok={remote:'123',active:true,assigned:true,campaign:'AC',native_campaign:'AC',mapped:true,approved:true,connected:true,campaign_enabled:true,script:'Hello',keyed:true};
 assert.equal(prerequisites(ok),'');
 for(const key of Object.keys(ok))assert.ok(prerequisites({...ok,[key]:null}),key);
 assert.match(prerequisites({...ok,native_campaign:'BAD'}),/block/);
});
