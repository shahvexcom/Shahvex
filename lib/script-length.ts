import { z } from "zod";

import { SCRIPT_MAX_CHARACTERS, scriptCharacterCount, isValidScriptText } from "../gateway/script-limit.cjs";
export { SCRIPT_MAX_CHARACTERS, scriptCharacterCount };
export const scriptText = z.string().refine(isValidScriptText,
  "Scripts must contain at most 200,000 Unicode characters.");
export const nonEmptyScriptText = scriptText.refine(source=>!!source.trim(),"Enter a script.");
