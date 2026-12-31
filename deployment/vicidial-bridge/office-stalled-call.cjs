'use strict';

const unclear = new Set(['low_confidence','empty_transcript','office_unclear_voice',
  'adaptive_sip_primary_confidence_below_floor','adaptive_sip_transcript_invalid']);

function stalledCall(start) {
  let lastReply, misses = 0, lastMiss = -Infinity;
  return {
    reply(now) { lastReply = now; misses = 0; },
    rejected(reason, now) {
      // Several recognition decisions can describe one stretch of audio.
      if (unclear.has(reason) && now - lastMiss >= 3000) {
        misses++;
        lastMiss = now;
      }
    },
    reason(call, now, enforceTotalLimit=true) {
      if (call.businessOutcome || call.transferred || call.handoffPending ||
          call.handoffAnnouncement || call.nativeTransferPending ||
          call.syncHandoffPending || call.prepareRequested) return;
      // Leave time for native dispatch and the bounded audio detach.
      if (enforceTotalLimit && now - start >= 117000) return 'no_outcome_deadline';
      if (call.hold || call.customerHolding) return;
      // Opening recovery can clear the normal timer on unclear speech.
      // Only a user transcript completes the opening, even during continuous decoding.
      if (lastReply === undefined) {
        if (now - start >= 20000) return 'no_opening_reply';
        return;
      }
      if (!call.writing && !call.queue.length &&
          (misses >= 4 || now - call.lastVoicedAt < 2000) && now - lastReply >= 45000) return 'repeated_unclear_audio';
    }
  };
}

// Only explicit, standalone language barriers. Names and accents are irrelevant.
function languageBarrier(text) {
  const phrase = String(text || '').normalize('NFD').replace(/\p{M}/gu,'')
    .toLowerCase().replace(/[¿?¡!.,]/g,'').replace(/\s+/g,' ').trim();
  return /^(?:no (?:hablo|entiendo) ingles|(?:yo )?solo hablo espanol|espanol solamente|spanish only|i (?:only speak spanish|don['’]?t speak english|do not speak english))$/.test(phrase);
}
module.exports = {stalledCall, languageBarrier};
