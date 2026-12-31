const test=require('node:test');
const assert=require('node:assert/strict');
const {hangupCause,sipBadge}=require('../app/controler/groq-agents/ready-outcomes.ts');

test('hangup badge explains the reason and preserves confirmation status',()=>{
 for(const [reason,evidence,label] of [
  ['customer_silence_timeout','no_opening_reply','Silent - DOG'],
  ['voicemail_detected',undefined,'Voicemail - DOG'],
  ['call_answer_detection','background_audio','TV - DOG'],
  ['customer_silence_timeout','ringback','Ringback'],
  ['customer_silence_timeout','language_barrier','Language Barrier'],
  ['customer_silence_timeout','repeated_unclear_audio','Unclear Audio']
 ]){
  const cause=hangupCause({endReason:'hangup_unconfirmed',hangupRequested:{reason,evidence}});
  const badge=sipBadge('hangup_unconfirmed',cause);
  assert.equal(badge.label,label);
  assert.equal(badge.title,'Hangup unconfirmed');
  assert.equal(badge.filter,'hangup_unconfirmed');
 }
});
test('only unanswered broadcast evidence changes an opening timeout to TV',()=>{
 const record={endReason:'native_hangup',hangupRequested:{reason:'customer_silence_timeout',evidence:'no_opening_reply'},speechDecisions:[{reason:'opening_broadcast',accepted:false}]};
 assert.equal(hangupCause(record),'tv');
 record.speechDecisions.push({accepted:true});
 assert.equal(hangupCause(record),'no_opening_reply');
 assert.equal(hangupCause({...record,endReason:'transferred'}),undefined);
 assert.equal(sipBadge('hangup_unconfirmed').label,'Hangup unconfirmed');
});
