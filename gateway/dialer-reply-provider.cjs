'use strict';

const groqDialerAgentIds = Object.freeze([
  '5e9d699b-166a-435b-b52f-496e1df8b2cb',
  '26c8a843-f50b-4121-824a-2ebe72d9ae2c',
  '24f63dec-b79e-45f9-9bce-ae850eaacaaa',
  'a598c1e8-6417-4a5b-89ea-4be30fdd9dda',
  '8acce3ea-bea7-48d1-a4f3-e4162c76781f',
  '607b782e-0828-4ffb-ad46-411851d36ca0',
  'f83a1ac5-7c98-4df2-9382-cf2c180142c0',
  '5234782c-36a7-491f-9ce4-eb22315d70c0',
  'd2ef423f-ee95-42d1-a09e-bb52d7eef87f',
  '6f547ce7-c3ef-45da-8254-9cec3629dda8',
  '60f05b19-c659-4440-a193-a82282d6113b',
  'f64c2885-14b6-4651-950b-037847bb774d',
  '8f85d395-f0f9-4504-93dc-3fde736ea42b',
  '9e3da468-596c-47a6-9f53-d81cfafd3ebc',
  'f03d6a37-eeed-4fc9-8484-14a3769d4980',
  '9ac57378-b794-42c9-908b-dcc60c2c801b',
  '933a85f6-3745-4b35-9b66-3791072901b1',
  '6e86f724-472f-476c-b7be-c070130cc6c9',
  '8228bcad-c5f5-4679-b4e9-caffa1f4e0af',
  '48549a5b-e45d-4107-addb-9b9cbc899aef',
]);

const qaiserGroqAgentIds = Object.freeze([
  '8bf71fe7-095e-4f06-9418-d10fe615ddaa',
  '185619de-7f7c-4305-9156-e3729fe2fbea',
  'ed7662e7-d84c-4bba-8f94-08ae74d72f27',
  'c05f615e-83c0-49bb-ab97-f2b06802adfd',
  'a8086646-2c45-4c96-a200-d5e51cbb0e5a',
  'f56a6c0b-b199-4ab0-a5ee-fc30b30c0b4e',
  '2aec69f8-b22d-4430-8c82-b4cdf7552195',
  '6031aaf6-44b9-44cf-9126-3dd21d30ff47',
  'ce224afb-47b1-45a7-a51f-2a9fcde51720',
  'b0546d37-0eb4-49b3-ba82-73cc439cedf6',
]);

const groqDialerRoutes = Object.freeze(groqDialerAgentIds.map((agentId,index)=>Object.freeze({
  agentId, remoteUser:String(78621+index), prefix:String(3551+index),
})));

function dialerReplyProvider(owner, agentId, savedProvider) {
  return owner.startsWith('vici-') && (groqDialerAgentIds.includes(agentId) || qaiserGroqAgentIds.includes(agentId)) &&
    savedProvider === 'groq' ? 'groq' : 'ollama';
}

function personalizeDialerIdentity(config) {
  // The shared DIALER script was written for Lauren. Replace only its
  // first-person introduction, keeping her voice ID and the script steps.
  const identity = /\b(this is|my name is|your name is|introduce yourself as)\s+Lauren\b/gi;
  const replace = (text) => text.replace(identity, (_match, lead) => `${lead} ${config.name}`);
  return { ...config, script: replace(config.script), instructions: replace(config.instructions) };
}

function dialerScriptRevision(config) {
  return require('node:crypto').createHash('sha256').update(JSON.stringify([
    config.name, config.voice, config.script, config.style,
  ])).digest('hex');
}

module.exports = { groqDialerAgentIds, qaiserGroqAgentIds, groqDialerRoutes, dialerReplyProvider, personalizeDialerIdentity, dialerScriptRevision };
