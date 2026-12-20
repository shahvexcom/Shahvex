'use strict';

const SCRIPT_MAX_CHARACTERS = 200000;
const scriptCharacterCount = source => [...source].length;
const isValidScriptText = source => typeof source === 'string' &&
  !/\p{Surrogate}/u.test(source) && scriptCharacterCount(source) <= SCRIPT_MAX_CHARACTERS;
module.exports = {SCRIPT_MAX_CHARACTERS,scriptCharacterCount,isValidScriptText};
