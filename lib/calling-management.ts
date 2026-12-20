import officeInventory from "../qaiser-gateway/office/inventory.json";
import { z } from "zod";
import { SCRIPT_MAX_CHARACTERS, nonEmptyScriptText } from "./script-length";

export const integrations = {
  "audiosocket-ollama": { label:"AudioSocket Ollama", provider:"ollama", transport:"AudioSocket" },
  "audiosocket-groq": { label:"AudioSocket Groq", provider:"groq", transport:"AudioSocket" },
  "sip-cerebras": { label:"SIP Cerebras", provider:"cerebras", transport:"SIP" },
  "sip-groq": { label:"SIP Groq", provider:"groq", transport:"SIP" },
} as const;
export type Integration = keyof typeof integrations;
export const scriptLimit = SCRIPT_MAX_CHARACTERS;
export const scriptSource = nonEmptyScriptText;

export const callingProfile = z.strictObject({
  name:z.string().trim().min(2).max(80), portrait:z.string().max(1000).refine(value=>!value || /^\/avatars\/agents\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:webp|png|jpg|svg)$/i.test(value) ||
    /^https:\/\/res\.cloudinary\.com\/[a-z0-9_-]+\/image\/upload\/(?:v[0-9]+\/)?max7-ai\/avatars\/[a-z0-9_-]+\.(?:webp|png|jpe?g|gif|avif|heic)$/i.test(value),"Choose an approved agent portrait."),
  integration:z.enum(["audiosocket-ollama","audiosocket-groq","sip-groq","sip-cerebras"]),
  connectionId:z.string().uuid(), campaignId:z.string().uuid().or(z.literal("")),
  extension:z.string().trim().regex(/^[0-9A-Fa-f]{2,12}$/).transform(value=>value.toUpperCase()),
  remoteAgent:z.string().trim().regex(/^[A-Za-z0-9_-]{2,20}$/).transform(value=>value.toLowerCase()),
  model:z.string().trim().regex(/^[\w./:-]{1,120}$/), voice:z.string().trim().regex(/^[\w-]{1,64}$/),
  speed:z.number().min(.5).max(2), gainDb:z.number().min(-12).max(12), greeting:z.string().max(5000),
  scriptMode:z.enum(["inherit","override"]), script:z.union([z.literal(""),scriptSource]),
  enabled:z.boolean(), recording:z.enum(["off","consent"]), stt:z.enum(["parakeet","auto"]),
  silenceSeconds:z.number().int().min(5).max(180), interruptionMs:z.number().int().min(80).max(3000),
}).superRefine((value,ctx)=>{
  if(value.integration==="sip-cerebras" && !(value.model==="gpt-oss-120b" && /^[0-9]{4}$/.test(value.extension)) && (value.connectionId!==officeInventory.connection ||
      value.extension!=="9040" || value.model!=="qwen-3.8-27b"))
    ctx.addIssue({code:"custom",path:["integration"],message:"Select GPT-OSS 120B and a four-digit verified SIP destination."});
  if(value.scriptMode==="override" && !value.script) ctx.addIssue({code:"custom",path:["script"],message:"Enter the individual script."});
  if(integrations[value.integration].transport==="SIP" && (value.voice!=="lauren" || value.stt!=="parakeet"))
    ctx.addIssue({code:"custom",path:["voice"],message:"The current SIP adapter supports Lauren and Parakeet."});
  if(integrations[value.integration].transport==="AudioSocket" && !/^[0-9A-F]{4}$/.test(value.extension))
    ctx.addIssue({code:"custom",path:["extension"],message:"AudioSocket requires a four-character audio extension."});
});
export type CallingProfile = z.infer<typeof callingProfile>;
