const {test}=require('node:test'),assert=require('node:assert/strict');
const {unifiedCampaignReader}=require('../qaiser-gateway/unified-campaign.cjs');
test('locked publication matches the active script and cannot cross connection or campaign',async()=>{
 let reads=0;
 const row={connection_id:'office',external_campaign_id:'demo',intake_state:'RUNNING',script:'Opening: Hello there.\nClosing: Goodbye.',settings:{transferGroups:['team']},transfer_in_group:'team'};
 const read=unifiedCampaignReader({async query(){reads++;return {rows:[row]}}},true);
 const fresh=await read('office','demo');
 assert.equal(await read('office','demo',undefined,row),fresh);
 for(const other of [{connection_id:'other'},{external_campaign_id:'different'},{intake_state:'STOPPED'}])
  assert.equal(await read('office','demo',undefined,{...row,...other}),undefined);
 const edited=await read('office','demo',undefined,{...row,script:row.script+'\nNote: changed.'});
 assert.notEqual(edited.revision,fresh.revision);
 assert.equal(reads,1);
});
