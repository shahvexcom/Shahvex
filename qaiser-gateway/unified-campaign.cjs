'use strict';

const { createHash } = require('node:crypto');
const {compileHybrid,enabled:hybridEnabled}=require('./hybrid-reply.cjs');
const { validateScript, compileCallingScript } = require('../gateway/script-budget.cjs');

const labels = [
  ['goal','Goal'], ['task','Task'], ['behaviour','Behaviour'], ['pitch','Pitch'],
  ['disclosure','Disclosure'], ['instructions','Strict agent instructions'],
  ['faqs','FAQs'], ['restrictions','Restrictions'], ['qualification','Qualification'],
  ['leadFields','Required lead fields'], ['transfer','Transfer'], ['hangup','Hangup'], ['fallback','Fallback'],
];

function compileApprovedCampaign(source, sections, officeCerebras = false) {
  validateScript(source);
  // Ordinary scripts do not need extractable headings. Use the full source within the
  // request budget. Approved extractions can separate FAQ reference data for long scripts.
  if (officeCerebras) {
    const {mandatory,index}=compileCallingScript(source,{provider:'cerebras',mandatoryBytes:800_000,referenceBytes:2500});
    // The dedicated worker pins the actual script server-side. The small envelope
    // selects its existing strict turn dispatcher without copying the script into session JSON.
    const core=labels.map(([,name])=>name+':').join('\n');
    return {core,index,unified:true,plain:true,mandatory};
  }
  const limit = Number(process.env.SHAHVEX_SIP_MANDATORY_BYTES || 16000);
  if (!Number.isInteger(limit) || limit < 16000 || limit > 48000)
    throw Error('Invalid SIP request budget.');
  let mandatory = source;
  let index = [];
  if (Buffer.byteLength(source) > limit && sections) {
    const prepared=require('./faq-reference.cjs').prepareFaqContext(sections);
    // Keep any original content the extractor did not classify.
    const covered=new Set(Object.values(sections).flatMap(section=>section.split(/\r?\n/)).map(line=>line.trim()));
    const uncategorized=source.split(/\r?\n/).filter(line=>line.trim()&&!covered.has(line.trim()));
    mandatory=[prepared.mandatory,...uncategorized].join('\n');
    index=prepared.index;
  }
  const escaped=mandatory.split(/\r?\n/).map(line=>'│ '+line).join('\n');
  const core=labels.map(([key,name])=>`${name}:\n${key==='instructions'?escaped:''}`).join('\n\n');
  if(Buffer.byteLength(core)>limit)
    throw Error('This campaign’s mandatory script exceeds the configured SIP request budget. Its full source is still saved.');
  const openingPitch = /deliver the complete opening:\s*[“"]([^”"\n]+)[”"]/i.exec(sections?.pitch || '')?.[1] ?? (hybridEnabled() ? /deliver the complete opening[^\r\n]{0,180}:\s*[“"]([^”"\n]{1,240})[”"]/i.exec(sections?.pitch ?? source)?.[1] : undefined);
  const greeting = /(?:^|\n)\s*(?:(?:on connection,?\s*)?(?:greet with|say(?: only)?)|if you say)\s+[“"]([^”"\r\n]{1,500})[”"]/i
    .exec(sections?.pitch ?? source)?.[1];
  const unclearSpeechPrompt = /response is hard to hear or understand, say:\s*[“"]([^”"\n]+)[”"]/i.exec(sections?.pitch || '')?.[1];
  return {core,index,unified:true,plain:true,mandatory,openingPitch,greeting,unclearSpeechPrompt,hybridRules:compileHybrid(mandatory,sections?.pitch)};
}

function campaignControls(settings={}) {
  const controls=settings.callControls??{};
  const duration=controls.maxDurationSeconds;
  const silence=controls.silenceSeconds;
  return {
    ...(Number.isInteger(duration)&&duration>0&&{maxCallDurationSeconds:Math.min(duration,900)}),
    ...(Number.isInteger(silence)&&silence>0&&silence<=600&&{silenceSeconds:silence}),
  };
}

function unifiedCampaignReader(database, officeCerebras = false) {
  let lastPublication;
  return async (connection,campaign,executor=database,locked)=>{
    if(locked&&(locked.connection_id!==connection||locked.external_campaign_id!==campaign||locked.intake_state!=='RUNNING'))return;
    const {rows:[row]}=locked?{rows:[locked]}:await executor.query(`
      SELECT d.script,d.settings,d.transfer_in_group,d.intake_state
      FROM campaign_definitions d
      JOIN voip_connections v ON v.id=d.connection_id AND v.owner_id=d.owner_id AND v.enabled AND v.deleted_at IS NULL
      WHERE d.connection_id=$1 AND d.external_campaign_id=$2 AND d.enabled AND d.deleted_at IS NULL
        AND d.intake_state='RUNNING'`,[connection,campaign]);
    if (!row) return;
    const revision=createHash('sha256').update(JSON.stringify([connection,campaign,row.script,row.settings,row.transfer_in_group])).digest('hex');
    if(lastPublication?.revision===revision) return lastPublication;
    const compiled=compileApprovedCampaign(row.script,row.settings?.scriptSections, officeCerebras);
    if(officeCerebras){
      compiled.faqInterruptions=row.settings?.interruptionsEnabled===true;
      compiled.transferGroup=row.transfer_in_group;
      if(row.settings?.transferGroups)compiled.transferGroups=Object.freeze([...row.settings.transferGroups]);
    }
    lastPublication = { connection,campaign,source:row.script,executionSource:compiled.core,compiled,revision,
      callControls:campaignControls(row.settings) };
    return lastPublication;
  };
}

module.exports={compileApprovedCampaign,campaignControls,unifiedCampaignReader};
