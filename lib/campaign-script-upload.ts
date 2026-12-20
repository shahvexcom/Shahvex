import mammoth from "mammoth";
import { scriptCharacterCount } from "./script-length";
import { CAMPAIGN_SCRIPT_MAX_LENGTH } from "./campaign-config";

export const CAMPAIGN_FILE_MAX_BYTES = 4 * 1024 * 1024;

export async function readCampaignScriptFile(file: File) {
  if (!file.size || file.size > CAMPAIGN_FILE_MAX_BYTES) {
    throw Error("Choose a file up to 4 MB.");
  }
  let text: string;
  const name = file.name.toLowerCase();
  if (name.endsWith(".docx")) {
    const result = await mammoth.extractRawText({ buffer: Buffer.from(await file.arrayBuffer()) });
    text = result.value;
  } else if (name.endsWith(".pdf")) {
    const { PDFParse } = await import("pdf-parse");
    const parser = new PDFParse({ data: new Uint8Array(await file.arrayBuffer()) });
    try {
      text = (await parser.getText()).text;
    } finally {
      await parser.destroy();
    }
  } else if (/\.(txt|md)$/.test(name)) {
    text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } else {
    throw Error("Choose a TXT, MD, DOCX or PDF file.");
  }
  if (!text.trim()) throw Error("No readable text was found. For a scanned PDF, paste the text or upload a text-based file.");
  if (scriptCharacterCount(text) > CAMPAIGN_SCRIPT_MAX_LENGTH) {
    throw Error(`The extracted script exceeds ${CAMPAIGN_SCRIPT_MAX_LENGTH.toLocaleString("en-US")} characters.`);
  }
  return text;
}
