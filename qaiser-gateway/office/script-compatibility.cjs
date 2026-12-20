'use strict';

const { compile } = require('../campaign-scripts.cjs');
const { validateScript } = require('../../gateway/script-budget.cjs');
const { strictCampaign } = require('../../gateway/strict-campaign.cjs');

const headings = {
  goal: 'Goal', goals: 'Goal', objective: 'Goal', objectives: 'Goal',
  task: 'Task', tasks: 'Task',
  behaviour: 'Behaviour', behavior: 'Behaviour', tone: 'Behaviour',
  instructions: 'Strict agent instructions', 'strict agent instructions': 'Strict agent instructions',
  knowledge: 'Strict agent instructions',
  opening: 'Pitch', greeting: 'Pitch', pitch: 'Pitch',
  disclosure: 'Disclosure', disclosures: 'Disclosure',
  faqs: 'FAQs', faq: 'FAQs',
  restrictions: 'Restrictions', limitations: 'Restrictions',
  'conversation flow': 'Qualification', qualification: 'Qualification',
  'eligibility rules': 'Qualification', 'required lead fields': 'Required lead fields',
  transfer: 'Transfer', hangup: 'Hangup', fallback: 'Fallback',
};
const required = ['Goal', 'Task', 'Behaviour', 'Pitch', 'Disclosure', 'Strict agent instructions', 'FAQs', 'Restrictions'];
const optional = ['Qualification', 'Required lead fields', 'Transfer', 'Hangup', 'Fallback'];
const reviewMarker = /\[\[REVIEW:[^\]]+\]\]/;

function validateExecution(execution) {
  if (reviewMarker.test(execution)) throw Error('Complete each REVIEW item before approving execution.');
  const compiled = compile(execution);
  const sections = strictCampaign(compiled.core);
  const missing = required.filter(heading => {
    const text = sections[heading.toLowerCase()]?.trim();
    return !text || (heading !== 'FAQs' && /^(?:none|n\/a|tbd|unknown)[.!]?$/i.test(text));
  });
  if (missing.length) throw Error('Supply explicit campaign instructions for '+missing.join(', ')+'.');
  return compiled;
}

/** Make a review draft. Only explicit headings determine their meaning. */
function prepareExecution(source) {
  validateScript(source);
  try {
    validateExecution(source);
    return {execution:source,issues:[],requiresApproval:false};
  } catch { /* Adapt ordinary scripts for review. */ }

  const sections = new Map();
  let heading = 'Strict agent instructions';
  for (const line of source.split(/\r?\n/)) {
    const label = line.trim().replace(/^#{1,6}\s*/, '').replace(/\*\*/g, '');
    const match = /^([a-z ]+)(?:\s*:\s*(.*))?$/i.exec(label);
    const recognized = match && Object.hasOwn(headings,match[1].trim().toLowerCase()) && headings[match[1].trim().toLowerCase()];
    if (recognized) heading = recognized;
    if (!sections.has(heading)) sections.set(heading,[]);
    if (!recognized || match[2]) sections.get(heading).push(recognized ? match[2] : line);
  }
  const issues = [];
  const textFor = heading => sections.get(heading)?.join('\n').trim() ?? '';
  function reviewed(heading) {
    const text = textFor(heading);
    if (heading === 'Pitch') {
      if (/^On connection, say only [“"][^”"\n]+[”"]$/i.test(text)) return text;
      if (/^[“"][^”"\n]+[”"]$/.test(text)) return 'On connection, say only '+text;
      issues.push('Confirm the exact greeting before the first qualification question.');
      return ['[[REVIEW: Supply the exact opening words using On connection, say only "…".]]',text].filter(Boolean).join('\n');
    }
    if (text) return text;
    issues.push('Supply the campaign’s '+heading.toLowerCase()+'.');
    return '[[REVIEW: Confirm the '+heading.toLowerCase()+'.]]';
  }
  const pieces = required.map(heading=>`${heading}:\n${reviewed(heading)}`);
  for (const heading of optional) {
    const text = textFor(heading);
    if (text) pieces.push(`${heading}:\n${text}`);
  }
  issues.push('Review eligibility decisions, disclosures, opt-out handling, and transfer permissions against the original script.');
  issues.push('The Office SIP route has no verified licensed-agent transfer. Approve an alternative closing or verify the native handoff before piloting.');
  if (!/\b(?:opt[ -]?out|do not call|stop calling)\b/i.test(source)) {
    pieces.push('Hangup:\n[[REVIEW: Confirm how to respond to an opt-out and end the call.]]');
    issues.push('The source does not explicitly describe opt-out handling.');
  }
  if (/\b(?:eligibility|qualif(?:y|ication))\b/i.test(source) &&
      !/\b(?:ineligible|disqualif\w*|eligible if|qualif(?:y|ies|ied) if|(?:minimum|maximum) age)\b/i.test(source)) {
    pieces.push('Qualification:\n[[REVIEW: Confirm eligibility outcomes and the action for each outcome.]]');
    issues.push('The source describes qualification without explicit outcome rules.');
  }
  if (/\b(?:transferr?ing|transfer|connect)\b/i.test(source) && !textFor('Transfer')) {
    pieces.push('Transfer:\n[[REVIEW: Confirm the permitted handoff or an approved closing for this route.]]');
  }
  const execution = pieces.join('\n\n');
  if (Buffer.byteLength(execution)>16000) {
    issues.push('The mandatory draft exceeds the context budget. Separate only confirmed optional facts into the reference appendix.');
  }
  return {execution,issues,requiresApproval:true};
}

module.exports = {prepareExecution,validateExecution};
