'use strict';

const { confirmsHangup, declinesHangup, explicitlyEndsCall, isDirectedAbuse, isHarassment } = require('../../gateway/customer-conduct.cjs');
const { affirmativeTransferConsent, configuredTransferAnnouncement, customerRequestsHuman, handoffDeclineReply, isTransferOffer } = require('../../gateway/handoff-intent.cjs');

function closingLine(script) {
  const lines = script.match(/["“][^"”\n]{1,500}["”]/g) || [];
  return lines.map(line=>line.slice(1,-1)).findLast(line=>
    /\b(?:goodbye|take care|have a (?:wonderful|good|nice|great) day)\b/i.test(line) &&
    !/\b(?:transfer|connect)\b|\?/.test(line)) || 'Thank you for your time. Goodbye.';
}

function transferDecision(text, history, script) {
  const last = history.at(-1);
  const currentOffer = isTransferOffer(last || {}) && !last.content.endsWith(' [interrupted]');
  const decline = handoffDeclineReply(text,history) ||
    (currentOffer && /^no (?:thanks|thank you)[.! ]*$/i.test(text)
      ? 'Of course. We can continue here.' : undefined);
  if (decline) return {kind:'decline', speech:decline};
  if (!customerRequestsHuman(text,history) &&
      !(currentOffer && affirmativeTransferConsent(text))) return;
  const unquoted = script.replace(/^\s*["“]([^"”\n]+)["”]\s*$/gm,'$1');
  return {kind:'accept',speech:configuredTransferAnnouncement(unquoted)};
}

/** @returns {{kind:'end', reason:'abusive_language'|'customer_request', speech:string}|{kind:'offer', speech:string}|{kind:'decline'}|undefined} */
function terminationDecision(text, awaiting, script) {
  if (isDirectedAbuse(text) || isHarassment(text))
    return {kind:'end',reason:'abusive_language',speech:closingLine(script)};
  if (awaiting && declinesHangup(text)) return {kind:'decline'};
  if (/^(?:do you want me to|should (?:i|we)|maybe (?:i|we) should) (?:hang[ -]?up|end (?:this|the) call)\b/i.test(text))
    return awaiting ? undefined : {kind:'offer',speech:'Would you like me to end the call now?'};
  if (explicitlyEndsCall(text) || (confirmsHangup(text) && (awaiting || !affirmativeTransferConsent(text))) ||
      /\b(?:take me off (?:your|the) list|do not contact me|don't contact me|stop contacting me|opt me out)\b/i.test(text))
    return {kind:'end',reason:'customer_request',speech:closingLine(script)};
}

module.exports = {closingLine, transferDecision, terminationDecision};
