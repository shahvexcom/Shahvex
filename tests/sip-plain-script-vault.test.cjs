'use strict';
const assert=require('node:assert/strict');
const { test }=require('node:test');
const { createCipheriv,createHash,randomBytes }=require('node:crypto');
const { compileApprovedCampaign,unifiedCampaignReader }=require('../qaiser-gateway/unified-campaign.cjs');
const { pin,unpin,sipMessages,sipOpeningPitch,sipUnclearSpeechPrompt, sipProgressSpeech }=require('../qaiser-gateway/campaign-scripts.cjs');
const { readAgentGroqKey }=require('../qaiser-gateway/agent-credential.cjs');

test('ordinary scripts pin exact text independently without requiring extracted headings', async t=>{
  const scripts=new Map([['204','Ask how the caller found the amber fixture.'],['B','Greet the caller at the cedar fixture.']]);
  const read=unifiedCampaignReader({query:async(_,[connection,campaign])=>({rows:connection==='fixture'&&scripts.has(campaign)
    ? [{script:scripts.get(campaign),settings:{}}]:[]})});
  const one=await read('fixture','204'),two=await read('fixture','B');
  pin('one',one.compiled);pin('two',two.compiled);
  t.after(()=>{unpin('one');unpin('two');});
  const prompt=(id,core)=>sipMessages(id,core,[],'Begin the call using the script.',{includeFaq:false})[0].content;
  assert.match(prompt('one',one.compiled.core),/amber fixture/);
  assert.doesNotMatch(prompt('one',one.compiled.core),/cedar fixture/);
  assert.match(prompt('two',two.compiled.core),/cedar fixture/);
  assert.match(prompt('two',two.compiled.core),/Truthfully identify as an AI/);
  scripts.set('204','Ask about the revised fixture.');
  assert.notEqual((await read('fixture','204')).revision,one.revision);
  assert.match(prompt('one',one.compiled.core),/amber fixture/);
  assert.throws(()=>compileApprovedCampaign('a'.repeat(30_000)),/configured SIP request budget/);
});

test('plain SIP keeps the saved pitch, clarification and earlier qualification answers', t=>{
  const opening='This is the test campaign. How are you?';
  const clarification='Could you repeat what you just said?';
  const pitch=`If the customer's last response is hard to hear or understand, say:\n\n"${clarification}"\nDeliver the complete opening:\n\n"${opening}"`;
  const compiled=compileApprovedCampaign(pitch,{pitch});
  pin('checkpoints',compiled);
  t.after(()=>unpin('checkpoints'));
  assert.equal(sipOpeningPitch('checkpoints'),opening);
  assert.equal(sipUnclearSpeechPrompt('checkpoints'),clarification);
  const history=Array.from({length:16},(_,i)=>({role:i%2?'user':'assistant',content:`Turn ${i}`}));
  const prompt=sipMessages('checkpoints',compiled.core,history,'Continue.',{includeFaq:false});
  assert.deepEqual(prompt.slice(1,-1),history);
  assert.match(prompt[0].content,/one at a time/);
});

test('SIP profile credentials use the encrypted vault and exact connection, agent and campaign',async()=>{
  const secret='fixture-encryption-secret';
  const encrypt=value=>{
    const iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',createHash('sha256').update(secret).digest(),iv);
    const data=Buffer.concat([cipher.update(value),cipher.final()]);
    return [iv,cipher.getAuthTag(),data].map(x=>x.toString('base64')).join('.');
  };
  const read=readAgentGroqKey({query:async(_,[id,connection,campaign])=>({rows:
    connection==='fixture'&&campaign==='204'&&['alpha','beta'].includes(id)
      ? [{secret_ciphertext:encrypt('fixture-key-'+id)}]:[]})},secret);
  assert.equal(await read({agentId:'alpha',connection:'fixture',campaign:'204'}),'fixture-key-alpha');
  assert.equal(await read({agentId:'beta',connection:'fixture',campaign:'204'}),'fixture-key-beta');
  await assert.rejects(read({agentId:'alpha',connection:'other',campaign:'204'}),/Assign a Groq key/);
});

test('SIP advances after spoken DOB and suppresses unsolicited repeat questions', t => {
  const compiled = compileApprovedCampaign('1. What is your date of birth?\n2. Which state do you live in?');
  pin('dob', {...compiled,nativeHandoff:true});
  t.after(() => unpin('dob'));
  const question = 'What is your date of birth?';
  const history = [{role:'assistant',content:question}];
  for (const answer of ['March 5th, 1958', 'The fifth of March, nineteen fifty-eight', '1958, March 5', '03/05/1958']) {
    const messages = sipMessages('dob',compiled.core,[...history,{role:'user',content:answer}],'',{includeFaq:false});
    assert.match(messages.at(-1).content,/supplies the requested date of birth/);
    assert.match(messages[0].content,/return action transfer immediately/);
    assert.equal(sipProgressSpeech('dob',history,answer,'Can you tell me your birth date?'),'Which state do you live in?');
  }
  const partial = sipMessages('dob',compiled.core,[...history,{role:'user',content:'March 1958'}],'',{includeFaq:false});
  assert.doesNotMatch(partial.at(-1).content,/supplies the requested date of birth/);
  assert.equal(sipProgressSpeech('dob',history,'March 1958','Could you say that again?'),'Which state do you live in?');
  assert.equal(sipProgressSpeech('dob',history,'Can you repeat the question?',question),question);
});
