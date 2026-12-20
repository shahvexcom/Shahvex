'use strict';

const { createHash } = require('node:crypto');
const { SCRIPT_MAX_CHARACTERS, isValidScriptText } = require("./script-limit.cjs");
const appendixHeading = '## Reference FAQ (optional, non-binding)';
const words = value => new Set(value.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []);

function validateScript(source) {
  if (!isValidScriptText(source) || !source.trim())
    throw Error('Enter 1–200,000 Unicode characters.');
  return source;
}

/** Budgets are conservative byte ceilings after reserving room for actions, dialogue and model output. */
function compileCallingScript(source, { provider, mandatoryBytes, referenceBytes }) {
  validateScript(source);
  if (!['ollama', 'groq', 'cerebras'].includes(provider) ||
      !Number.isSafeInteger(mandatoryBytes) || mandatoryBytes < 1 ||
      !Number.isSafeInteger(referenceBytes) || referenceBytes < 0)
    throw Error('Supply the measured context budget for this provider and model.');
  const sections = source.split(new RegExp('(?:^|\\r?\\n)' + appendixHeading.replace(/[()]/g, '\\$&') + '\\r?\\n'));
  if (sections.length > 2) throw Error('Only one optional reference appendix is supported.');
  const [mandatory, appendix] = sections;
  if (!mandatory.trim() || Buffer.byteLength(mandatory) > mandatoryBytes)
    throw Error('The mandatory script exceeds the verified model context budget.');
  const index = [];
  if (appendix !== undefined) {
    const lines = appendix.split(/\r?\n/).filter(line => line.trim());
    if (!lines.length || lines.length % 2) throw Error('Optional reference entries require complete Q: and A: pairs.');
    for (let i = 0; i < lines.length; i += 2) {
      if (!/^Q: .+/.test(lines[i]) || !/^A: .+/.test(lines[i+1]))
        throw Error('Optional reference entries require complete Q: and A: pairs.');
      index.push({ question: lines[i], answer: lines[i+1], terms: words(lines[i]) });
    }
  }
  return {
    mandatory, index, revision: createHash('sha256').update(source).digest('hex'),
    references(utterance) {
      const query = words(utterance);
      const ranked = index.map(entry => ({entry, score: [...entry.terms].filter(term => query.has(term)).length}))
        .filter(item => item.score > 1).sort((left,right) => right.score - left.score);
      const selected = [];
      for (const {entry} of ranked) {
        const next = [...selected, {question:entry.question, answer:entry.answer}];
        if (Buffer.byteLength(JSON.stringify(next)) <= referenceBytes) selected.push(next.at(-1));
        if (selected.length === 2) break;
      }
      return selected;
    },
  };
}
module.exports = { SCRIPT_MAX_CHARACTERS, validateScript, compileCallingScript };
