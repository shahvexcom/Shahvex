'use strict';

const { withdrawsHumanRequest } = require('../gateway/handoff-intent.cjs');

/** Request one in-group handoff only for the exact authenticated live leg. */
function createNativeHandoff({ route, readStatus, submit }) {
  if (!route?.verified || !route.connection || !route.campaign || !/^[\w-]{2,20}$/.test(route.inGroup))
    throw Error('A verified SIP handoff destination is required.');
  return async function handoff(call, turn) {
    if (call.transferState === 'submitted') return { transferSubmitted:true };
    if (call.transferState === 'checking' || call.transferState === 'uncertain') return { transferUncertain:true };
    const { agent, metadata } = call;
    const latest = call.history?.transcript?.findLast(entry => entry.role==='user');
    if (call.closing || call.handoffTurn !== turn || agent.connectionId !== route.connection ||
        agent.campaignId !== route.campaign || agent.remoteAgent !== metadata.remote ||
        !metadata.nativeCallId || !metadata.leadId || !latest || withdrawsHumanRequest(latest.text)) {
      return { resumeVoice:true };
    }
    call.transferState = 'checking';
    let status;
    try {status=await readStatus({agentUser:metadata.remote});}
    catch {call.transferState='failed';return {resumeVoice:true};}
    if (call.closing || status?.state !== 'INCALL' || status.nativeCallId !== metadata.nativeCallId ||
        String(status.leadId) !== metadata.leadId || status.campaign !== route.campaign) {
      call.transferState='failed';
      return { resumeVoice:true };
    }
    // A timeout after dispatch is ambiguous. Do not retry or drop the caller.
    call.transferState = 'uncertain';
    try {
      const result = await submit({ agentUser:metadata.remote, nativeCallId:metadata.nativeCallId, inGroup:route.inGroup });
      if (result === 'accepted') {
        call.transferState='submitted';
        return {transferSubmitted:true};
      }
      if (result === 'rejected') {
        call.transferState='failed';
        return {resumeVoice:true};
      }
    } catch { /* Leave media attached until the native result is resolved. */ }
    return {transferUncertain:true};
  };
}

module.exports = { createNativeHandoff };
