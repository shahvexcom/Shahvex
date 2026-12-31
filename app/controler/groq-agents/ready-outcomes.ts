const reasons: Record<string, {label:string; tone:string; filter:string}> = {
  transferred: {label:"Transferred",tone:"completed",filter:"transferred"},
  native_hangup: {label:"Native hangup confirmed",tone:"hangup",filter:"native_hangup"},
  hangup_unconfirmed: {label:"Hangup unconfirmed",tone:"failed",filter:"hangup_unconfirmed"},
  transfer_unconfirmed: {label:"Transfer unconfirmed",tone:"transfer_unconfirmed",filter:"transfer_unconfirmed"},
  transfer_failed: {label:"Transfer rejected",tone:"failed",filter:"transfer_failed"},
  completed: {label:"Completed",tone:"completed",filter:"completed"},
  customer_silence_timeout: {label:"Silence Timeout",tone:"silence",filter:"customer_silence_timeout"},
  no_customer_speech_deadline: {label:"No Response",tone:"silence",filter:"no_customer_speech_deadline"},
  customer_request: {label:"Customer Ended",tone:"hangup",filter:"customer_request"},
  sip_leg_closed: {label:"Call Disconnected",tone:"hangup",filter:"sip_leg_closed"},
  administrator_hangup: {label:"Ended by Admin",tone:"hangup",filter:"administrator_hangup"},
  voice_start_failed: {label:"Voice Startup Failed",tone:"failed",filter:"failed"},
  audio_bridge_failure: {label:"Audio Bridge Failed",tone:"failed",filter:"failed"},
  audio_link_timeout: {label:"Audio Link Timeout",tone:"failed",filter:"failed"},
  media_pipeline_failure: {label:"Media Pipeline Failed",tone:"failed",filter:"failed"},
  bridge_recovery: {label:"Bridge Recovery",tone:"failed",filter:"failed"},
  groq_rate_limit: {label:"Model Rate Limit",tone:"failed",filter:"failed"},
};
export const sipOutcomeFilters = Object.entries(reasons).filter(([key])=>reasons[key].filter===key)
  .map(([key,value])=>[key,value.label] as const).concat([["failed","Failed"]]);
export function sipOutcome(reason?:string) {
  return (reason && Object.hasOwn(reasons,reason) ? reasons[reason] : null)
    ?? {label:reason ? reason.replaceAll("_"," ").replace(/^./,letter=>letter.toUpperCase()) : "Outcome not recorded",tone:"",filter:""};
}

// Keep the dialer's confirmation separate from the reason the AI stopped.
export function hangupCause(record:{speechDecisions?:{reason?:string;accepted?:boolean}[];endReason?:string;hangupRequested?:{reason?:string;evidence?:string};actions?:{type:string;reason?:string}[]}) {
  const {endReason,hangupRequested:request}=record;
  if (!endReason || /^(transferred|transfer_failed|transfer_unconfirmed)$/.test(endReason)) return;
  const evidence=request?.evidence;
  if(request?.reason==="customer_silence_timeout" && (!evidence || evidence==="no_opening_reply" || evidence==="repeated_unclear_audio")
    && Array.isArray(record.speechDecisions) && record.speechDecisions.some(d=>d?.reason==="opening_broadcast")
    && !record.speechDecisions.some(d=>d?.accepted))return "tv";
  if(request?.reason==="call_answer_detection"){
    if(evidence==="background_audio")return "tv";
    if(evidence==="no_speech"||evidence==="inactive_after_speech")return "silent";
    if(["beep_detected","keyword_matched","long_utterance"].includes(evidence||""))return "voicemail";
  }
  if(evidence && /^(ringback|dial_tone|busy|fax|greeting_beep|no_opening_reply|no_outcome_deadline|repeated_unclear_audio|language_barrier|tv|tv_detected|background_tv|television|voicemail_detected)$/.test(evidence)) return evidence;
  const reason=request?.reason;
  if(reason && reason!=="ai_hangup" && /^[a-z0-9_]{1,64}$/.test(reason)) return reason;
  if(["native_hangup","hangup_unconfirmed","ai_hangup"].includes(endReason)){
    const action=Array.isArray(record.actions)?record.actions.findLast(a=>a?.type==="end_call")?.reason:undefined;
    if(action && /^[a-z0-9_]{1,64}$/.test(action))return action;
  }
}

export function sipBadge(reason?:string,cause?:string) {
  const status=sipOutcome(reason);
  const code=cause||reason||"";
  const silent=/^(customer_silence_timeout|no_customer_speech_deadline|no_opening_reply|no_response|no_speech_timeout|silence|silent)$/.test(code);
  const voicemail=/^(voicemail|voicemail_detected|greeting_beep|answering_machine)$/.test(code);
  const tv=/^(tv|tv_detected|background_tv|television)$/.test(code);
  if(!cause&&!silent&&!voicemail&&!tv)return status;
  const label=silent?"Silent - DOG":voicemail?"Voicemail - DOG":tv?"TV - DOG":
    code==="repeated_unclear_audio"?"Unclear Audio":code==="no_outcome_deadline"?"No Outcome Timeout":
    sipOutcome(code).label.replace(/\b[a-z]/g,c=>c.toUpperCase());
  return {...status,label,title:status.label,tone:silent?"silence":"hangup"};
}
