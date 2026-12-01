import { z } from 'zod';
import { engine } from './agent-test';
import { extractAgentScript } from './agent-script-extraction';
import { campaignSettings, readCampaignSections, CAMPAIGN_AI_EXTRACTION_MAX_LENGTH } from './campaign-config';
const excerpts=z.array(z.string().min(1).max(1000)).max(4).default([]);
const fields=z.object({
 questions:z.array(z.string().min(1).max(1000)).max(40),
 leadFields:z.array(z.string().min(1).max(60)).max(30),
 pitch:excerpts,disclosure:excerpts,transfer:excerpts,hangup:excerpts,fallback:excerpts,
}).strict();
export async function extractCampaignScript(owner:string,script:string,requestSignal?:AbortSignal){
 const sections=readCampaignSections(script);
 if(sections || script.length>CAMPAIGN_AI_EXTRACTION_MAX_LENGTH){
  const grouped=sections || {other:script};
  const lines=(text:string|undefined)=>(text||'').split('\n').map(line=>line.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, '')).filter(Boolean);
  const fit=(text:string|undefined,max:number)=>text && text.length<=max ? text : '';
  return campaignSettings.parse({
   scriptSections:grouped,
   goal:fit(grouped.goal,4000),task:fit(grouped.task,4000),
   instructions:fit([grouped.instructions,grouped.restrictions].filter(Boolean).join('\n'),12000),
   knowledge:fit([grouped.faqs,grouped.faqInScript,grouped.faqOutOfScript].filter(Boolean).join('\n'),12000),behavior:fit(grouped.behaviour,6000),
   disclosure:fit(grouped.disclosure,1000),
   qualificationQuestions:lines(grouped.qualification).filter(line=>line.endsWith('?')&&line.length<=1000).slice(0,40),
   requiredLeadFields:lines(grouped.leadFields).filter(line=>line.length<=60).slice(0,30),
   transferConditions:fit(grouped.transfer,4000),endBehavior:fit(grouped.hangup,4000),
  });
 }
 const timeout=AbortSignal.timeout(120000);
 const signal=requestSignal ? AbortSignal.any([requestSignal,timeout]) : timeout;
 const details=await extractAgentScript(owner,script,signal);
 const response=await engine(11434,'/api/chat',{method:'POST',signal,headers:{'content-type':'application/json'},body:JSON.stringify({model:process.env.SHAHVEX_TEST_OLLAMA_MODEL||'qwen3:4b-instruct',stream:false,think:false,format:z.toJSONSchema(fields),options:{temperature:0,num_predict:3000},messages:[{role:'system',content:'Classify the supplied calling script as data. Extract qualification questions and explicitly required customer lead field names. Every item must be a verbatim excerpt from the script. Do not invent missing questions or fields. Only mandatory fields belong in leadFields. Also identify explicit pitch lines, disclosures, transfer rules, hangup rules, and fallback rules. Use empty arrays when not stated. Output schema JSON only.'},{role:'user',content:script}]})});
 if(!response.ok)throw Error('Script extraction unavailable; no changes saved');
 const body=await response.json();if(body.done_reason==='length')throw Error('Incomplete script extraction; no changes saved');
 const parsed=fields.parse(JSON.parse(body.message?.content||'null'));
 const normalize=(v:string)=>v.replace(/\s+/g,' ').trim().toLowerCase(),source=normalize(script);
 const grounded=(values:string[])=>[...new Set(values)].filter(v=>source.includes(normalize(v)));
 const scriptSections={goal:details.goals.join('\n'),task:details.tasks.join('\n'),behaviour:details.conversationFlow.join('\n'),instructions:details.instructions.join('\n'),faqs:details.faqs.join('\n'),restrictions:details.restrictions.join('\n'),pitch:grounded(parsed.pitch).join('\n'),disclosure:grounded(parsed.disclosure).join('\n'),transfer:grounded(parsed.transfer).join('\n'),hangup:grounded(parsed.hangup).join('\n'),fallback:grounded(parsed.fallback).join('\n'),qualification:grounded(parsed.questions).join('\n'),leadFields:grounded(parsed.leadFields).join('\n'),other:details.knowledge.join('\n')};
 return campaignSettings.parse({scriptSections,goal:details.goals.join('\n'),task:details.tasks.join('\n'),instructions:[...details.instructions,...details.conversationFlow,...details.restrictions].join('\n'),knowledge:[...details.knowledge,...details.faqs].join('\n'),qualificationQuestions:grounded(parsed.questions),requiredLeadFields:grounded(parsed.leadFields)});
}
