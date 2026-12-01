'use strict';
const {strictCampaign} = require('./strict-campaign.cjs');
const {isPresenceCheck, hearingRecoveryIntent} = require('./conversation-flow.cjs');

function configuredAgeRange(question = '') {
  const match = /\b(?:age|aged|between|years old)\b[^?\d]{0,24}(\d{1,3})\s*(?:to|and|[-–])\s*(\d{1,3})\b/i.exec(question);
  if (!match) return;
  const [, lower, upper] = match.map(Number);
  if (lower > 0 && upper >= lower && upper <= 125) return { lower, upper };
}

function statedAge(text) {
  const value = text.replace(/’/g, "'").trim();
  const match = /\b(?:I(?:'m| am)|my age is|because I(?:'m| am)|to be)\s+(?:(?:uh|um)[ ,]+)?(\d{1,3}|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine))?)(?=\s+years? old\b|[.!?,;]\s*|\s*$)/i.exec(value)
    || /^(\d{1,3})(?: years old)?[.! ]*$/i.exec(value);
  if (!match) return;
  let age = Number(match[1]);
  if (!Number.isFinite(age)) {
    const [tens, ones] = match[1].toLowerCase().split(/[ -]/);
    age = (['twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'].indexOf(tens) + 2) * 10;
    if (ones) age += ['one','two','three','four','five','six','seven','eight','nine'].indexOf(ones) + 1;
  }
  if (age > 0 && age <= 125) return age;
}

function asksAutomation(text) {
  return /\b(?:are you (?:an? )?(?:robot|machine|automated|AI|real person|human)|is (?:this|your voice) (?:an? )?(?:robot|machine|automated|AI|real person|human))\b/i.test(text);
}

const faqTopics = [
  [/\b(?:how (?:much )?long|how much time|how many minutes|what(?:'s| is) the (?:wait|review) time)\b/i,
    /\b(?:how (?:much )?long|how much time|how many minutes|will this take)\b/i],
  [/\b(?:what (?:information |details )?(?:do you need|should i (?:give|tell|provide))|what (?:information|details) (?:are you asking for|do i need to (?:give|provide)))\b/i],
  [/\b(?:where (?:are you (?:from|located|based)|you (?:located|based|from)|(?:is|are) your (?:office|team|company))|where (?:do you|are you) (?:call|calling) from)\b/i],
  [/\b(?:under|below|older than|over|too old|too young)\b[^?]*\b(?:qualif\w*|eligib\w*)\b/i,
    /\b(?:too (?:old|young)|(?:under|below|over) \d{2})\b[^?]*\b(?:qualif\w*|eligib\w*)\b|\b(?:qualif\w*|eligib\w*)\b[^?]*\b(?:too (?:old|young)|(?:under|below|over) \d{2})\b/i],
];

function campaignFaqs({script, instructions, knowledge}) {
  const entries = new Map();
  const structuredCampaign = Boolean(strictCampaign(script));
  for (const source of structuredCampaign ? [script] : [script, instructions, knowledge]) {
    const lines = (source || '').split('\n').map(line => line.replace(/\*\*/g, '').trim());
    for (let i = 0; i < lines.length; i++) {
      const question = /^Q(?:uestion)?\s*\d*\s*[:.)-]\s*(.+)$/i.exec(lines[i])?.[1];
      if (!question || (!structuredCampaign && asksAutomation(question))) continue;
      let next = i + 1;
      while (next < lines.length && !lines[next]) next++;
      const raw = /^(?:Answer|A)\s*:\s*(.+)$/i.exec(lines[next] || '')?.[1];
      if (!raw || /\b(?:i(?:'m| am) (?:a real person|human|not (?:an? )?(?:ai|robot)))\b/i.test(raw)) continue;
      if (structuredCampaign) {
        const answer = raw.replace(/^["“](.*)["”]$/, '$1');
        if (!entries.has(question)) entries.set(question, {question, answer});
        continue;
      }
      const openingSentence = raw.match(/^.*?(?:[.!?](?=\s+[A-Z]|$)|$)/)?.[0] || raw;
      const short = openingSentence.replace(/^(?:sir\/ma'am[, ]*|ma'am[, ]*|sir[, ]*)/i, '')
        .replace(/^i (?:am )?from /i, 'Our team is based in ');
      if (!short) continue;
      const answer = short[0].toUpperCase() + short.slice(1) + (/[.!?]$/.test(short) ? '' : '.');
      if (!entries.has(question)) entries.set(question, {question, answer});
    }
  }
  return [...entries.values()];
}

function campaignFaqReply(entries, text, exactOnly = false) {
  const normalize = value => value.toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9' ]/g, ' ').trim().replace(/\s+/g, ' ');
  const input = normalize(text);
  if (!exactOnly && asksAutomation(text)) return;
  for (const {question, answer} of entries) {
    if (question.split(/\s+OR\s+/i).some(prompt => normalize(prompt) === input)) return answer;
    if (exactOnly) {
      if (asksAutomation(text) && asksAutomation(question)) return answer;
      continue;
    }
    const topic = faqTopics.find(([pattern]) => pattern.test(question));
    if (topic && (topic[1] || topic[0]).test(text) &&
        !(topic === faqTopics[0] && /\b(?:paperwork|receive my|until i (?:get|receive)|transfer wait|have you|did you|been waiting|already waiting)\b/i.test(text))) return answer;
  }
}

function rebatePolarity(question, text) {
  if (!/\b(?:receiving|getting|receive|get)\b[^?]*\b(?:rebate|money back|refund)\b/i.test(question)) return;
  const answer = text.trim().replace(/[’]/g, "'");
  if (/^(?:currently[ ,]+|right now[ ,]+)?i(?:'m| am) not(?: currently)?(?: (?:getting|receiving) (?:any|anything|(?:a |any )?(?:rebate|refund|money back)))?(?: (?:currently|right now|at the moment))?[.! ]*$/i.test(answer)) return 'no';
  if (/^(?:currently[ ,]+)?i (?:don't|do not) (?:currently )?(?:get|receive) (?:any|anything|(?:a |any )?(?:rebate|refund|money back))(?: (?:currently|right now|at the moment))?[.! ]*$/i.test(answer)) return 'no';
}

function qualificationRepair(text) {
  const value = text.toLowerCase().replace(/[’]/g, "'").replace(/[,.!?]+/g, ' ').replace(/\s+/g, ' ').trim();
  const hearing = hearingRecoveryIntent(text);
  if (isPresenceCheck(text) || hearing === 'check') return 'hearing';
  if (hearing === 'complaint' ||
      /^(?:(?:hello|sorry|well) )*(?:(?:i )?(?:don't|do not|didn't|did not|can't|cannot|couldn't|could not) understand(?: (?:you|that|the question|what (?:you (?:said|say|are saying)|you're saying)))?|(?:you )?(?:said|say) what(?: now)?|(?:see )?what now|what do you (?:mean|want me to do)(?: ma'am)?)(?: (?:you )?(?:said|say) what(?: now)?)?$/.test(value) ||
      /^do you want me to hang up or what do you want me to do(?: ma'am)?$/.test(value)) return 'clarification';
  if (/^(?:well )?so what$/.test(value)) return 'relevance';
}

const preparedReplies = {
  hearing: "I can hear you.",
  continuing: "I'm here. We can continue with the rebate review.",
  rebateClarification: "I was asking about any rebate you receive on a card each month.",
  clarification: "Let me repeat the question.",
  rebateRelevance: "That helps the specialist understand what you already receive.",
  transferPermission: "May I connect you with a licensed specialist?",
  clarifyCustomer: "Could you say that again?",
  review: "A licensed specialist can look up your plan and verify what applies.",
  timing: "I don't have a confirmed timeframe for the review.",
  callback: "I can't schedule a callback from this call. A specialist can explain the next steps.",
};

module.exports = { configuredAgeRange, statedAge, asksAutomation, campaignFaqs, campaignFaqReply, rebatePolarity, qualificationRepair, preparedReplies };
