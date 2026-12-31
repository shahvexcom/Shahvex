'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {stalledCall,languageBarrier}=require('../deployment/vicidial-bridge/office-stalled-call.cjs');

test('continuous input or a blocked recognizer cannot postpone the two-minute deadline',()=>{
 const guard=stalledCall(1000),call={queue:[],frames:[1],recognizing:true,processing:true};
 guard.reply(117999);
 assert.equal(guard.reason(call,117999),undefined);
 assert.equal(guard.reason(call,118000),'no_outcome_deadline');
 for(const flag of ['businessOutcome','transferred','handoffPending','nativeTransferPending','handoffAnnouncement','prepareRequested','syncHandoffPending'])
   assert.equal(guard.reason({...call,[flag]:true},125000),undefined);
});
test('sustained unclear audio can end early, but one rejected utterance or a new answer cannot',()=>{
 const guard=stalledCall(0),call={queue:[]};
 guard.reply(0);
 for(let i=0;i<10;i++)guard.rejected('low_confidence',i);
 assert.equal(guard.reason(call,45000),undefined);
 for(const t of [10000,20000,30000])guard.rejected('office_unclear_voice',t);
 assert.equal(guard.reason(call,44999),undefined);
 assert.equal(guard.reason({...call,writing:true},45000),undefined);
 assert.equal(guard.reason(call,45000),'repeated_unclear_audio');
 guard.reply(45001);
 assert.equal(guard.reason(call,95000),undefined);
});
test('only clear statements of a language barrier qualify',()=>{
 for(const s of ['No hablo inglés.','Solo hablo español!','I only speak Spanish.'])assert.ok(languageBarrier(s));
 for(const s of ['Hola','Spanish?','I speak Spanish and English','Can you speak Spanish?'])assert.ok(!languageBarrier(s));
});
test('unclear opening and continuous audio cannot keep BOTS2 listening indefinitely',()=>{
 const guard=stalledCall(1000),call={queue:[],frames:[1],recognizing:true,processing:true};
 for(const t of [5000,6000,10000])guard.rejected('low_confidence',t);
 assert.equal(guard.reason(call,20999),undefined);
 assert.equal(guard.reason(call,21000),'no_opening_reply');
 for(const flag of ['hold','customerHolding','handoffPending','businessOutcome'])
   assert.equal(guard.reason({...call,[flag]:true},21000),undefined);
 guard.reply(20999);
 assert.equal(guard.reason(call,21000),undefined);
});
test('continuous audio after a real customer reply has an independent idle timeout',()=>{
 const g=stalledCall(0),call={queue:[],lastVoicedAt:45990};
 g.reply(1000);
 assert.equal(g.reason(call,45999,false),undefined);
 assert.equal(g.reason(call,46000,false),'repeated_unclear_audio');
 g.reply(46000);
 assert.equal(g.reason(call,46001,false),undefined);
 assert.equal(g.reason({...call,lastVoicedAt:149990,customerHolding:true},150000,false),undefined);
});
