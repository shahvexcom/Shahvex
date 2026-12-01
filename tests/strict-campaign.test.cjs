'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createTesterService } = require('../gateway/tester-service.cjs');
const { groqDialerAgentIds } = require('../gateway/dialer-reply-provider.cjs');
const { strictCampaign, parseStrictReply } = require('../gateway/strict-campaign.cjs');

const script = fs.readFileSync(require('node:path').join(__dirname, '../public/campaign-script-template.txt'), 'utf8');

test('strict rules are campaign excerpts and cannot be sourced from FAQs or a prohibited action', () => {
  const sections = strictCampaign(script);
  assert.ok(sections);
  assert.equal(strictCampaign('Goal: legacy campaign'), undefined);
  assert.throws(() => parseStrictReply({speech:'Working on it.',action:'transfer',rule:'I can connect you with the team to check availability.'}, sections));
  const rule = sections.transfer.split('\n')[0];
  assert.equal(parseStrictReply({speech:'I’ll connect you with the service team now.',action:'transfer',rule},sections).rule,rule);
});

test('structured Groq turns use saved script and Lauren, with grounded transfer events', async t => {
  const secret = 'strict-campaign-test-secret'.repeat(2);
  const {dispatch} = createTesterService({secret});
  const originalFetch = global.fetch;
  t.after(() => {global.fetch = originalFetch;});
  const rule = strictCampaign(script).transfer.split('\n')[0];
  let generated = 0;
  let rateLimitStatus;
  global.fetch = async (url, init) => {
    if (String(url).includes('api.groq.com')) {
      generated++;
      if(rateLimitStatus)return new Response('{"error":{"code":"rate_limit_exceeded"}}',{status:rateLimitStatus,headers:{"retry-after":"0.1"}});
      const {messages} = JSON.parse(init.body);
      const joined = messages.map(message => message.content).join('\n');
      assert.ok(joined.includes('this is Avery Monroe'));
      assert.ok(joined.includes(rule));
      assert.ok(!joined.includes('What’s the weather in Arizona'));
      assert.ok(!joined.includes('MUST NOT SPEAK LEGACY'));
      if(generated===1)return new Response('{}',{status:503});
      const content = JSON.stringify({speech:'I’ll connect you with the service team now.',action:'transfer',rule,delivery:'warm'});
      return Response.json({choices:[{finish_reason:'stop',message:{content}}],usage:{prompt_tokens:80,completion_tokens:12,total_tokens:92}}, {headers:{'x-ratelimit-remaining-tokens':'7000','x-ratelimit-remaining-requests':'900'}});
    }
    assert.equal(String(url),'http://127.0.0.1:8780/stream');
    const synthesis=JSON.parse(init.body);
    assert.equal(synthesis.voice_id,'lauren');
    if(synthesis.text.includes('service team now')) assert.equal(synthesis.delivery,undefined);
    return new Response(new Uint8Array(4800).fill(12), {
      headers:{'x-audio-format':'pcm_s16le','x-sample-rate':'24000','x-channels':'1'},
    });
  };
  const request = (action, body, id='none') => dispatch(new Request('http://localhost/tester/'+action,{
    method:'POST',headers:{'x-shahvex-ai-key':secret,'x-shahvex-owner':'vici-strict-fixture','x-shahvex-session':id,'content-type':'application/json'},body:JSON.stringify(body),
  }));
  const campaignScript = script.replace(rule, rule + '\nIf the customer answers yes to the age question, say “I’ll connect you with the service team now.” Then transfer.');
  const config = {name:'Avery Monroe',voice:'olivia',first:'ai',goal:'',task:'',instructions:'MUST NOT SPEAK LEGACY',script:campaignScript,knowledge:'MUST NOT SPEAK LEGACY',style:'Professional',replyProvider:'groq'};
  const prepared = await request('prepare-opening',{...config,voice:'lauren'});
  assert.equal(prepared.status,200);
  const response = await request('start',{agentId:groqDialerAgentIds[0],config,groqKey:'fixture-key'});
  assert.equal(response.status,200);
  const {id} = await response.json();
  const turn = async (text,extra={}) => (await (await request('turn',{text,...extra},id)).text()).trim().split('\n').map(JSON.parse);
  const opening = await turn('',{opening:true});
  assert.match(opening.find(event=>event.type==='delta').text,/^Hi, this is Avery Monroe/);
  assert.ok(opening.some(event=>event.type==='pcm'));
  const faq = await turn('How much will it cost?');
  assert.equal(faq.find(event=>event.type==='delta').text,'I don’t have a price to quote. The service team can explain the cost.');
  assert.equal(generated,0);
  const transfer = await turn('Please connect me to the service team.');
  assert.equal(transfer.find(event=>event.type==='handoff-announcement')?.strictRule,rule);
  assert.ok(transfer.some(event=>event.stage==='tts-cache-hit'));
  assert.ok(transfer.some(event=>event.type==='pcm'));
  assert.ok(transfer.some(event=>event.type==='done'));
  assert.equal(generated,2);
  const usage=transfer.find(event=>event.type==='groq-usage')?.samples;
  assert.equal(usage.length,2);
  assert.equal(usage[0].status,503);
  assert.equal(usage[1].total,92);
  assert.equal(usage[1].remainingTokens,7000);
  assert.equal(usage[1].remainingRequests,900);
  for (const [index,status] of [429,413].entries()) {
    rateLimitStatus=status;
    const fresh=await request('start',{agentId:groqDialerAgentIds[0],config,groqKey:'fixture-key'});
    const limited=await fresh.json();
    const response=await request('turn',{text:'Can you explain this differently?',handoffFailed:true},limited.id);
    const dropped=(await response.text()).trim().split('\n').map(JSON.parse);
    assert.equal(generated,3+index);
    assert.equal(dropped.find(event=>event.type==='groq-usage').samples[0].status,status);
    assert.equal(dropped.find(event=>event.type==='end_call').reason,'groq_rate_limit');
    assert.equal(dropped.find(event=>event.type==='end_call').immediate,true);
    assert.ok(!dropped.some(event=>event.type==='pcm'));
  }
  const fresh=await request('start',{agentId:groqDialerAgentIds[0],config,groqKey:'fixture-key'});
  const limited=await fresh.json();
  const recovery=await request('turn',{text:'Can you explain this differently?'},limited.id);
  const recovered=(await recovery.text()).trim().split('\n').map(JSON.parse);
  assert.ok(recovered.some(event=>event.type==='pcm'));
  assert.ok(recovered.some(event=>event.type==='done'));
  assert.ok(!recovered.some(event=>event.type==='end_call'));
  const clarify = await request('turn',{unclearSpeech:true},limited.id);
  const clarification = (await clarify.text()).trim().split('\n').map(JSON.parse);
  assert.equal(clarification.find(event=>event.type==='delta')?.text,'Could you say that again, please?');
  assert.ok(!clarification.some(event=>event.type==='user'));
});

test('saved purpose handles a wellbeing reply and a repeated purpose question locally', () => {
  const {scriptedPurposeReply,scriptedFaqContinuation} = require('../gateway/strict-campaign.cjs');
  const introduction='Hi there! How are you today?';
  const purpose="I'm calling about your consultation. Are you still interested?";
  const sections={pitch:`For a greeting, deliver the complete opening: says, “${introduction}” Wait for the customer's response. After customer reply then says, “${purpose}”`};
  const history=[{role:'assistant',content:introduction}];
  assert.equal(scriptedPurposeReply(sections,history,"I'm good and how about you?"),"I'm doing well, thank you for asking. "+purpose);
  assert.equal(scriptedPurposeReply(sections,history,"Uh, I am pretty good. What about you?"),"I'm doing well, thank you for asking. "+purpose);
  assert.equal(scriptedPurposeReply(sections,history,'Why are you calling me?'),purpose);
  history.push({role:'assistant',content:purpose});
  assert.equal(scriptedPurposeReply(sections,history,'Why are you calling me?'),"I'm calling about your consultation.");
  assert.equal(scriptedFaqContinuation(sections,history,'The consultation is by phone.'),'The consultation is by phone. Are you still interested?');
});

test('the saved opener, follow-up pitch, AI FAQ and maximum-duration branch use script text', () => {
 const {scriptedOpening,scriptedPitch,scriptedDeadline}=require('../gateway/strict-campaign.cjs');
 const {campaignFaqs,campaignFaqReply}=require('../gateway/dialer-qualification.cjs');
 const custom=script.replace(/PITCH\n[^\n]+/, 'PITCH\nOn connection, say only “Hello.” Then wait.\nAfter their first response, say, “Hi there, this is Lauren.” Then ask the first screening question.')
   .replace('OUT-OF-SCRIPT:', 'OUT-OF-SCRIPT:\nQ: Are you an AI? OR Are you a robot?\nA: “I’m an automated voice assistant.”\n')
   .replace('TRANSFER\n', 'TRANSFER\nIf the maximum call time is reached and at least one screening question has a clear answer, say “Thanks, I’ll connect you now.” Then transfer.\n');
 const sections=strictCampaign(custom);
 assert.equal(scriptedOpening(sections),'Hello.');
 assert.equal(scriptedPitch(sections),'Hi there, this is Lauren. Are you looking for help with a home repair?');
 const faqs=campaignFaqs({script:custom});
 assert.equal(campaignFaqReply(faqs,'Are you an AI?',true),'I’m an automated voice assistant.');
 assert.equal(campaignFaqReply(faqs,'Are you a real person?',true),'I’m an automated voice assistant.');
 const history=[{role:'assistant',content:scriptedPitch(sections)},{role:'user',content:'No'}];
 assert.equal(scriptedDeadline(sections,history).speech,'Thanks, I’ll connect you now.');
 assert.equal(scriptedDeadline(sections,[]),undefined);
});

test('large FAQ lists keep the full policy and prioritize matching FAQs in the Groq request', () => {
 const {focusedScript}=require('../gateway/strict-campaign.cjs');
 const large=script.replace('OUT-OF-SCRIPT:', 'OUT-OF-SCRIPT:\n'+Array.from({length:45},(_,i)=>`Q: Unrelated topic ${i}?\nA: Answer ${i}.`).join('\n'));
 const focus=focusedScript(large,[{role:'user',content:'What is the weather in Arizona today?'}]);
 assert.match(focus,/What’s the weather in Arizona/);
 assert.match(focus,/RESTRICTIONS/);
 assert.match(focus,/If the second answer is yes/);
 assert.match(focus,/Then trigger the campaign’s configured transfer/);
 assert.doesNotMatch(focus,/Unrelated topic/);
});

test('Groq receives relevant numbered FAQs and recent turns while retaining earlier screening answers', () => {
  const {strictMessages} = require('../gateway/strict-campaign.cjs');
  const numbered = script.replace('OUT-OF-SCRIPT:', 'OUT-OF-SCRIPT:\n1. What is the roofing warranty?\n\n"Ask the roofing team."\n\n2. Can I pay online?\n\n"Ask the billing team."\n');
  const history = [
    {role:'assistant',content:'Are you looking for help with a home repair?'},
    {role:'user',content:'Yes'},
    ...Array.from({length:8},(_,i)=>({role:'user',content:`Small talk ${i}`})),
    {role:'user',content:'What is the roofing warranty?'},
  ];
  const messages = strictMessages(numbered,history,'');
  assert.match(messages[0].content,/Ask the roofing team/);
  assert.doesNotMatch(messages[0].content,/Ask the billing team/);
  assert.ok(messages.some(message=>message.content==='Yes'));
  assert.ok(!messages.some(message=>message.content==='Small talk 0'));
  assert.doesNotMatch(strictMessages(numbered,history,'Silence',{includeFaq:false})[0].content,/Ask the roofing team/);
});

test('a compound answer is recognized without treating a bare unrelated statement as a screening answer',()=>{
 const {startsWithAnswerAndQuestion}=require('../gateway/strict-campaign.cjs');
 assert.ok(startsWithAnswerAndQuestion('No, but what is the weather in Arizona?'));
 assert.ok(startsWithAnswerAndQuestion('Yes. Are you an AI?'));
 assert.equal(startsWithAnswerAndQuestion('No, do not transfer me.'),false);
 assert.equal(startsWithAnswerAndQuestion('Yes.'),false);
});

test('the age question in Pitch routes directly to the saved hangup or transfer rule', () => {
 const {scriptedAgeDecision,scriptedDeadline}=require('../gateway/strict-campaign.cjs');
 const question='Are you between the ages of 50 and 80?';
 const sections={
  pitch:'After the rebate answer, say “Beautiful. And may I ask, '+question+'”',
  hangup:'If the customer answers no to the age question, say “Thank you for your time.” Then hang up.',
  transfer:'If the customer answers yes to the age question, say “Let me connect you with a specialist.” Then transfer.',
 };
 const history=[{role:'assistant',content:'Beautiful. And may I ask, '+question}];
 assert.equal(scriptedAgeDecision(sections,history,'No.').action,'hangup');
 assert.equal(scriptedAgeDecision(sections,history,'No.').speech,'');
 assert.equal(scriptedAgeDecision(sections,history,'Yes.').action,'transfer');
 assert.equal(scriptedAgeDecision(sections,history,'Yes.').speech,'Let me connect you with a specialist.');
 assert.equal(scriptedAgeDecision(sections,[{role:'assistant',content:'Do you receive a rebate?'}],'No.'),undefined);
 assert.equal(scriptedAgeDecision(sections,history,'Maybe'),undefined);
 assert.equal(scriptedDeadline(sections,[...history,{role:'user',content:'No'}]).action,'hangup');
});

test('the live campaign age question still qualifies after the agent rephrases it', () => {
 const {scriptedAgeDecision}=require('../gateway/strict-campaign.cjs');
 const speech='Got it. Let me connect you with a product specialist who can review your current plan and explain what benefits you may qualify for?';
 const sections={
  pitch:'Then say, “Beautiful. And may I ask, are you between the ages of 50 and 80?”',
  transfer:'If the customer answers yes to the age question, say warmly, “'+speech+'” Then transfer to the configured campaign destination.',
  hangup:'If the customer answers no to the age question, asks to end the call, or reaches the campaign time limit with neither question answered, say, “Thank you for your time. Have a good day.” Then hang up.',
 };
 const history=[{role:'assistant',content:"Got it. May I ask if you're between the ages of 50 and 80?"}];
 assert.deepEqual(scriptedAgeDecision(sections,history,'Yes.'),{speech,action:'transfer',rule:sections.transfer,delivery:'warm'});
 assert.equal(scriptedAgeDecision(sections,history,'No.').speech,'');
 assert.equal(scriptedAgeDecision(sections,history,'Okay.'),undefined);
 assert.equal(scriptedAgeDecision(sections,history,'Yes, but can you hang up?'),undefined);
 assert.equal(scriptedAgeDecision(sections,[{role:'assistant',content:speech}],'Yes.'),undefined);
 assert.equal(scriptedAgeDecision(sections,[{role:'assistant',content:'Are you between the ages of 55 and 80?'}],'Yes.'),undefined);
 const {liveScriptPlayback}=require('../gateway/lauren-playback.cjs');
 const engine=()=>{};
 const playback=liveScriptPlayback(engine,speech,true);
 assert.match(playback.fixedSpeech,/^Got it, let me connect/);
 assert.equal(playback.continuousFixedSpeech,true);
 assert.equal(playback.preparedAudio,true);
 assert.equal(playback.cacheRevision,liveScriptPlayback(engine,history[0].content).cacheRevision);
 const {isScriptedAgeQuestion}=require('../gateway/strict-campaign.cjs');
 assert.equal(isScriptedAgeQuestion(sections,history[0].content),true);
 assert.equal(isScriptedAgeQuestion(sections,speech),false);
 assert.match(liveScriptPlayback(engine,history[0].content,false,1.15).cacheRevision,/speed-1\.15$/);
});

test('a rebate answer advances to the next quoted pitch question before any handoff', () => {
 const {scriptedQuestionAdvance,scriptedAgeDecision,scriptedSilencePrompt}=require('../gateway/strict-campaign.cjs');
 const rebate='Are you currently getting any rebate or money back on a card each month?';
 const age='Beautiful. And may I ask, are you between the ages of 50 and 80?';
 const sections={
  pitch:`After customer reply then says, “I'm calling to explain the review. ${rebate}” Wait for the customer's response. If customer reply "Yes" or "No", or any other reply with FAQ or any other reply then says, “${age}”`,
  qualification:'- After a clear yes or no to the rebate question, ask the age question.',
  'strict agent instructions':"If a customer is not answering during conversation and stops replying, ask him twice if the customer can hear you or not and then leave the call if he still don’t answer.",
  transfer:'If the customer answers yes to the age question, say “Let me connect you with a specialist.” Then transfer.',
 };
 const history=[{role:'assistant',content:"I'm doing well, thanks for asking! " + rebate}];
 assert.equal(scriptedSilencePrompt(sections,history,1),'Can you hear me?');
 assert.equal(scriptedSilencePrompt(sections,[...history,{role:'assistant',content:'Can you hear me?'}],2),'Can you hear me?');
 assert.equal(scriptedSilencePrompt(sections,history,4),undefined);
 for (const answer of ['No.', 'Yes.', 'No, but what is this about?']) {
  const next=scriptedQuestionAdvance(sections,history,answer);
  assert.equal(next.action,'listen');
  assert.equal(next.speech,age);
 }
 assert.equal(scriptedQuestionAdvance(sections,history,'Yes, but please hang up.'),undefined);
 assert.equal(scriptedAgeDecision(sections,history,'Yes.'),undefined);
 assert.equal(scriptedAgeDecision(sections,[{role:'assistant',content:age}],'Yes.').action,'transfer');
});
