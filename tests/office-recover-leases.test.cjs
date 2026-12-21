const test=require('node:test'),assert=require('node:assert/strict');
const {idle,recover}=require('../qaiser-gateway/office/recover-leases.cjs');
const empty='ERROR: logged_in_agents NO LOGGED IN AGENTS: 6666|';
test('native absence must be confirmed',()=>{
 assert(idle(empty,'42'));
 const header='user|status|callerid\n';
 for(const s of ['','ERROR: timeout',header,header+'42|INCALL|id',header+'42|QUEUE|',header+'42|READY|id',header+'42|READY|\n42|READY|',header+'42|PAUSED'])assert(!idle(s,'42'));
 assert(idle(header+'42|READY|','42'));
});
test('skip owned calls and release only the observed lease',async()=>{
 const rows=Array.from({length:56},(_,i)=>({agent_id:i,call_id:'old'+i,remote_agent:String(i),connection_id:'a',server_url:'https://example.org'}));
 const deleted=[];
 const db={async query(sql,args){
  if(sql.startsWith('select'))return {rows};
  assert.match(sql,/agent_id=\$1 and call_id=\$2/);
  assert.match(sql,/ai_agent_runtime_states/);
  deleted.push(args);return {rowCount:0};
 }};
 let reads=0;
 await recover(db,{connection:'a'},id=>id!==3,async()=>({api:async()=>{reads++;return empty}}));
 assert.deepEqual(deleted,[[3,'old3']]);assert.equal(reads,1);
 await recover(db,{connection:'a'},()=>false,async()=>({api:async()=>'ERROR'}));
 assert.equal(deleted.length,1);
});
