'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {publication,admitShared}=require('../qaiser-gateway/shared-sip.cjs');
test('SIP publication pins 200,000 Unicode code points and separates connection, campaign and revisions',()=>{
 const row={script:'🙂'.repeat(200000),settings:{}};
 const pin=publication('one','clinic',row);
 assert.equal(pin.mandatory,row.script);
 assert.notEqual(pin.revision,publication('two','clinic',row).revision);
 assert.notEqual(pin.revision,publication('one','other',row).revision);
 row.script+='!';
 assert.throws(()=>publication('one','clinic',row));
 assert.equal([...pin.mandatory].length,200000);
 row.script='New source';
 assert.notEqual(pin.revision,publication('one','clinic',row).revision);
});
test('SIP rejects mismatched native identities before taking a lease',async()=>{
 const route={id:'a',connection:'one',remote:'100',campaign:'A',extension:'9876',nativeCallId:'test'};
 const native={connection:'one',remote:'100',campaign:'A',destination:'9876',callId:'test',status:'INCALL'};
 for(const field of Object.keys(native))
   await assert.rejects(admitShared({},'',route,{...native,[field]:'other'}),/allocation mismatch/);
});
test('scoped roster distinguishes native presence, leases, empty results and disabled profiles',async()=>{
 const ts=require('typescript'),fs=require('fs'),out={};
 const deps={'../qaiser-gateway/office/availability.cjs':{...require('../qaiser-gateway/office/availability.cjs'),usableKey:Boolean},'./credential-crypto':{decryptCredential:x=>x},
   './campaign-config':{parseVicidialTable:JSON.parse},
   './vicidial':{vicidialRequest:async server=>JSON.stringify([
     {user:'42',campaign_id:'example',active:'Y',session_id:'7000',status:server==='one'?'READY':'INCALL'}])}};
 new Function('exports','require',ts.transpileModule(fs.readFileSync('lib/sip-roster.ts','utf8'),
   {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(out,k=>deps[k]);
 const row={eligible:true,active:true,credentials:true,connected:true,approved:true,configured:true,assigned:true,
   native_campaign:'example',mapped:true,external_extension:'7000',verified_at:'verified',intake_state:'RUNNING',campaign_enabled:true,script:'Hello',remote:'42',campaign:'example',connection:'one',server_url:'one'};
 const rows=[row,{...row,connection:'two',server_url:'two'},{...row,remote:'43'},
   {...row,configured:false},{...row,credentials:false},{...row,active:false},{...row,eligible:false,call_id:'active'}];
 const result=await out.sipRoster({query:async()=>({rows})},'test');
 assert.deepEqual(result.map(x=>x.state),['READY','BUSY','NOT_READY','DISABLED','NOT_READY','PENDING','BUSY']);
});
test('native readback rejects duplicate, missing, inactive or cross-campaign legs',()=>{
 const {resolveLive}=require('../qaiser-gateway/verified-worker.cjs');
 const scope={externalExtension:'12345'},m={remote:'123',nativeCallId:'abc',leadId:'7'};
 const header='user|lead_id|callerid|campaign_id|status|conf_exten\n';
 const row='123|7|abc|A|INCALL|12345';
 assert.equal(resolveLive(header+row,scope,m,'A'),'123');
 for(const bad of [row+'\n'+row,row.replace('INCALL','READY'),row.replace('12345','45678'),row.replace('|A|','|B|'),row.replace('abc','def'),''])
  assert.equal(resolveLive(header+bad,scope,m,'A'),undefined);
});

test('live Office SIP assignments record across roster reloads without changing diagnostic settings',async()=>{
 const {adapter}=require('../qaiser-gateway/verified-worker.cjs');
 const db={query:async()=>({rows:['a','b'].map(agent_id=>({agent_id,eligible:true}))})};
 for(const multi of [true,false]){
  const worker=adapter(db,{multi},true);
  for(let i=0;i<2;i++){
   const rows=await worker.loadAssignments();
   assert.deepEqual(rows.map(row=>JSON.parse(row.config).recording),multi?[true,true]:[undefined,undefined]);
  }
 }
});
