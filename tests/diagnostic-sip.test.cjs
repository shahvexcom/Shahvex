const test = require('node:test');
const assert = require('node:assert/strict');
const {diagnosticStatus, resolveLive} = require('../qaiser-gateway/verified-worker.cjs');
const {pin, unpin, sipPlainGreeting} = require('../qaiser-gateway/campaign-scripts.cjs');
const {createBackend} = require('../qaiser-gateway/backend.cjs');

test('diagnostic status and admission require unambiguous native identity', () => {
  const scope = {externalExtension:'12345'};
  const agent = {remoteAgent:'3456', campaignId:'test'};
  const metadata = {remote:agent.remoteAgent,leadId:'77',nativeCallId:'TEST99'};
  const body = 'user|campaign_id|session_id|lead_id|callerid|status\n3456|test|12345|77|TEST99|INCALL';
  for (const [state,result] of Object.entries({READY:'READY',QUEUE:'BUSY',INCALL:'BUSY',PAUSED:'DISABLED'})) {
    const data = body.replace('INCALL',state);
    assert.equal(diagnosticStatus(data,scope,agent),result);
    assert.equal(resolveLive(data,scope,metadata,'test'),state==='INCALL'?'3456':undefined);
  }
  for (const data of [body.replace('12345','54321'),body.replace('test','other'),body+'\n'+body.split('\n')[1]]) {
    assert.equal(diagnosticStatus(data,scope,agent),'OFFLINE');
    assert.equal(resolveLive(data,scope,metadata,'test'),undefined);
  }
  assert.equal(diagnosticStatus('NO LOGGED IN AGENTS',scope,agent),'DISABLED');
});

test('a diagnostic greeting cannot leak to another call', () => {
  pin('test-one',{diagnosticGreeting:'Automated test'});
  try {
    assert.equal(sipPlainGreeting('test-one'),'Automated test');
    assert.equal(sipPlainGreeting('test-two'),'Hello');
  } finally { unpin('test-one'); }
});

test('diagnostic transport cannot start with unrestricted intake', () => {
  assert.throws(()=>createBackend({config:{connection:'diagnostic-sip',capacity:1,agents:[],sharedVault:true}}),/permit validator/);
});
