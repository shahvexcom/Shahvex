import { z } from "zod";
import { SCRIPT_MAX_CHARACTERS, scriptText } from "./script-length";
export const CAMPAIGN_SCRIPT_MAX_LENGTH = SCRIPT_MAX_CHARACTERS;
export const ENABLED_CAMPAIGN_SCRIPT_MAX_LENGTH = SCRIPT_MAX_CHARACTERS;
export const CAMPAIGN_AI_EXTRACTION_MAX_LENGTH = 16_000;

export const campaignScriptSections = [
 ['goal', 'Goal'], ['task', 'Task'], ['behaviour', 'Behaviour'], ['pitch', 'Pitch'],
 ['disclosure', 'Disclosure'], ['instructions', 'Strict agent instructions'], ['faqs', 'FAQs'],
 ['faqInScript', 'In-script FAQs'], ['faqOutOfScript', 'Out-of-script FAQs'],
 ['restrictions', 'Restrictions'], ['qualification', 'Qualification'], ['leadFields', 'Required lead fields'],
 ['transfer', 'Transfer'], ['hangup', 'Hangup'], ['fallback', 'Fallback'], ['other', 'Other script content'],
] as const;

type SectionKey = typeof campaignScriptSections[number][0];
const sectionAliases = new Map<string, SectionKey>([
 ...campaignScriptSections.map(([key, label]) => [label.toLowerCase(), key] as const),
 ['opening', 'pitch'], ['greeting', 'pitch'], ['goals', 'goal'], ['objectives', 'goal'], ['tasks', 'task'],
 ['conversation flow', 'qualification'], ['knowledge', 'other'],
 ['behavior', 'behaviour'], ['instructions', 'instructions'], ['strict instructions', 'instructions'],
 ['qualification questions', 'qualification'], ['qualification scenarios', 'qualification'],
 ['script faqs', 'faqInScript'], ['out of script faqs', 'faqOutOfScript'],
 ['in script faqs', 'faqInScript'], ['out-of-topic faqs', 'faqOutOfScript'], ['faq', 'faqs'], ['frequently asked questions', 'faqs'], ['lead fields', 'leadFields'],
 ['transfer conditions', 'transfer'], ['transfer scenarios', 'transfer'],
 ['hang up', 'hangup'], ['hangup scenarios', 'hangup'], ['fallback rules', 'fallback'],
]);

export function readCampaignSections(script: string) {
 const sections: Partial<Record<SectionKey, string>> = {};
 let current: SectionKey = 'other';
 let lines: string[] = [];
 let found = false;
 const flush = () => {
  const content = lines.join('\n').trim();
  if (content) sections[current] = [sections[current], content].filter(Boolean).join('\n\n');
  lines = [];
 };
 for (const line of script.split(/\r?\n/)) {
  const heading = line.trim().replace(/^#{1,6}\s*/, '').replace(/^\d{1,2}\s*[.):]\s*/, '').replace(/\*\*/g, '');
  const [, label, inline = ''] = /^([^:]{1,65})(?::(.*))?$/.exec(heading) || [];
  const normalizedLabel = label?.trim().replace(/[’']/g, '').replace(/\s+\([^)]*\)$/, '').toLowerCase();
  const inFaq: boolean = current === 'faqs' || current === 'faqInScript' || current === 'faqOutOfScript';
  const faqCategory: SectionKey | undefined = inFaq && /^(?:in|out(?:[ -]of)?)[ -](?:the[ -])?script$/.test(normalizedLabel || '')
   ? normalizedLabel?.startsWith('in') ? 'faqInScript' : 'faqOutOfScript'
   : undefined;
  const key: SectionKey | undefined = faqCategory || sectionAliases.get(normalizedLabel || '');
  if (!key) {
   lines.push(line);
   continue;
  }
  flush();
  current = key;
  found = true;
  if (inline.trim()) lines.push(inline.trim());
 }
 flush();
 return found ? sections : null;
}

export const campaignCallControls=z.object({
 maxDurationSeconds:z.number().int().min(1).max(86400).nullable().default(null),
 silenceSeconds:z.number().int().min(1).max(600).nullable().default(null),
}).strict();

export const campaignSettings=z.object({
 transferGroups:z.array(z.string().regex(/^[\w-]{2,20}$/)).max(20).optional(),
 callControls:campaignCallControls.optional(),
 interruptionsEnabled:z.boolean().optional(),
 companyName:z.string().max(100).default(''),goal:z.string().max(4000).default(''),task:z.string().max(4000).default(''),
 instructions:z.string().max(12000).default(''),knowledge:z.string().max(12000).default(''),behavior:z.string().max(6000).default(''),
 qualificationQuestions:z.array(z.string().max(1000)).max(40).default([]),requiredLeadFields:z.array(z.string().min(1).max(60)).max(30).default([]),
 transferConditions:z.string().max(4000).default(''),refusalHandling:z.string().max(4000).default(''),endBehavior:z.string().max(4000).default(''),
 disclosure:z.string().max(1000).default(''),recordingNotice:z.string().max(1000).default(''),
 scriptSections:z.partialRecord(z.enum(campaignScriptSections.map(([key])=>key)),scriptText).optional(),
 leadFieldMap:z.record(z.string().max(60),z.string().regex(/^[a-zA-Z][\w]{0,63}$/)).default({}),
 commentLimit:z.number().int().min(80).max(65535).default(255),
 speed:z.literal(1).default(1),pitch:z.literal(0).default(0), // Installed TTS does not advertise these controls.
}).strict();
export type CampaignSettings=z.infer<typeof campaignSettings>;
export function campaignInstructionText(c:CampaignSettings) {
 return [c.companyName?`Configured company name: ${c.companyName}`:'',c.instructions,c.behavior,
 c.qualificationQuestions.length?`Qualification questions: ${c.qualificationQuestions.join('\n')}`:'',
 c.requiredLeadFields.length?`Required lead fields: ${c.requiredLeadFields.join(', ')}`:'',
 c.transferConditions,c.refusalHandling,c.endBehavior,c.disclosure?`Required truthful AI disclosure: ${c.disclosure}`:'',
 c.recordingNotice?`Required recording notice/consent: ${c.recordingNotice}`:''].filter(Boolean).join('\n');
}
export function parseVicidialTable(body:string) {
 if(/^\s*(?:ERROR:|<!|<html)/i.test(body))throw Error('Dialer rejected the operation; verify API version and permissions');
 const lines=body.replace(/^\uFEFF/,'').replace(/(?:\r?\n)+$/,'').split(/\r?\n/);if(!lines[0])throw Error('Empty dialer response');
 const heads=lines.shift()!.split('|').map(v=>v.trim());
 if(new Set(heads).size!==heads.length||heads.some(h=>!h))throw Error('Unsupported Native table header');
 return lines.filter(Boolean).map(line=>{const cells=line.split('|');if(cells.length!==heads.length)throw Error('Unsupported Native table encoding; engineer verification required');return Object.fromEntries(cells.map((v,i)=>[heads[i],v]));});
}
