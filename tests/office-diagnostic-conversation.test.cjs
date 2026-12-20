const test = require('node:test');
const assert = require('node:assert/strict');
const {transferDecision, terminationDecision} = require('../qaiser-gateway/office/conversation.cjs');

const offer = {role:'assistant', content:'Would you like me to transfer you?'};
const script = '“I will connect you with our specialist.”\n“Thank you. Have a good day.”';

test('Office handoff requires acceptance of the current offer or a direct request', () => {
  assert.deepEqual(transferDecision('Yes', [offer], script),
    {kind:'accept', speech:'I will connect you with our specialist.'});
  assert.equal(transferDecision('No thanks', [offer], script).kind, 'decline');
  assert.equal(transferDecision('Yes', [{...offer, content:offer.content+' [interrupted]'}], script), undefined);
  assert.equal(transferDecision('Yes', [{role:'assistant', content:'Are you over 65?'}], script), undefined);
  assert.equal(transferDecision('Please transfer me to a specialist', [], script).kind, 'accept');
});

test('Office hangup handles a clear request and confirmed abuse with the script closing', () => {
  for (const [text,reason] of [
    ['Please hang up','customer_request'], ['Goodbye','customer_request'],
    ['Take me off your list','customer_request'], ['You are an idiot','abusive_language'],
    ['Show me your nudes','abusive_language'],
  ]) assert.deepEqual(terminationDecision(text,false,script),
    {kind:'end',reason,speech:'Thank you. Have a good day.'});
  assert.equal(terminationDecision('Should I hang up?',false,script).kind,'offer');
  assert.equal(terminationDecision('Should I hang up?',true,script),undefined);
  assert.equal(terminationDecision('Yes',true,script).kind,'end');
  assert.equal(terminationDecision('Yes',false,script),undefined);
});
