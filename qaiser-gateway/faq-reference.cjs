'use strict';

const words = value => new Set(value.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
const response = /^[“"].+[”"]$/u;
const category = /^category\s+\d+\s*:/i;

/** Extract complete FAQ dialogue pairs. Keep unrecognized text in the mandatory prompt. */
function splitFaq(text = '') {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const retained = [];
  const references = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = lines[i + 1] ?? '';
    if (category.test(line)) continue;
    if (!response.test(line) && response.test(next)) {
      references.push({ question: line, answer: next, terms: words(line) });
      i++;
    } else {
      retained.push(line);
    }
  }
  return { retained, references };
}

function selectFaqReferences(index, utterance, maxBytes = 2500) {
  const query = words(utterance);
  const normalized = utterance.trim().toLowerCase().replace(/[.?!]+$/, '');
  const ranked = index.map(entry => ({
    entry,
    exact: entry.question.trim().toLowerCase().replace(/[.?!]+$/, '') === normalized,
    score: [...entry.terms].filter(term => query.has(term)).length,
  })).filter(match => match.exact || match.score >= 2)
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score);
  const selected = [];
  for (const { entry } of ranked) {
    const next = { question: entry.question, answer: entry.answer };
    if (Buffer.byteLength(JSON.stringify([...selected, next])) <= maxBytes) selected.push(next);
    if (selected.length === 2) break;
  }
  return selected;
}

function prepareFaqContext(sections) {
  const index = [];
  const mandatory = [];
  for (const [name, value] of Object.entries(sections)) {
    if (!/^faq/i.test(name)) {
      mandatory.push(name + ':\n' + value.replace(/\n{2,}/g, '\n'));
      continue;
    }
    const { retained, references } = splitFaq(value);
    if (retained.length) mandatory.push(name + ':\n' + retained.join('\n'));
    index.push(...references);
  }
  return { mandatory: mandatory.join('\n'), index };
}

module.exports = { prepareFaqContext, selectFaqReferences, splitFaq };
