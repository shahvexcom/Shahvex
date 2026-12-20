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
