import sharp from "sharp";
import { groqConsoleAdmin } from "@/lib/groq-console";
import { isSameRequestOrigin } from "@/lib/request-origin";
import { readSipDisplayProfiles, readSipPortrait, saveSipDisplayProfile, sipDisplayIds } from "@/lib/sip-display-profiles";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const json = (data: unknown, status = 200) => Response.json(data,{ status, headers });
const maxUpload = 2 * 1024 * 1024;
const profileId = (id: unknown) => sipDisplayIds.find(value => value === id);

export async function GET(request: Request) {
  if (!(await groqConsoleAdmin())?.superAdmin) return json({ error:"SIP administrator access required" },403);
  const query = new URL(request.url).searchParams;
  const image = query.get("image");
  if (!image) return json({ profiles: await readSipDisplayProfiles() });
  const id = profileId(query.get("id"));
  const data = id ? await readSipPortrait(id,image).catch(() => null) : null;
  return data ? new Response(new Uint8Array(data), { headers: { ...headers, "Content-Type":"image/webp" } }) :
    json({ error:"Portrait unavailable" },404);
}

export async function POST(request: Request) {
  const admin = await groqConsoleAdmin();
  if (!admin?.superAdmin || !isSameRequestOrigin(request)) return json({ error:"SIP administrator access required" },403);
  if (!request.headers.get("content-type")?.startsWith("multipart/form-data;")) return json({ error:"Invalid profile form" },400);
  const reader = request.body?.getReader();
  if (!reader) return json({ error:"Profile required" },400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxUpload + 8192) { await reader.cancel(); return json({ error:"Portrait must be 2 MB or smaller" },413); }
      chunks.push(value);
    }
    const form = await new Response(new Uint8Array(Buffer.concat(chunks)), { headers: request.headers }).formData();
    const id = profileId(form.get("id"));
    const raw = form.get("name");
    const name = typeof raw === "string" ? raw.normalize("NFKC").trim().replace(/\s+/g," ") : "";
    if (!id || name.length < 2 || name.length > 80 || !/^[\p{L}\p{M}][\p{L}\p{M} .’'-]*$/u.test(name))
      return json({error:"Enter a valid display name"},400);
    const file = form.get("portrait");
    let portrait: Buffer | undefined;
    if (file instanceof File && file.size) {
      if (form.get("licensed") !== "on") return json({error:"Confirm you have permission to use this portrait"},400);
      if (file.size > maxUpload || !["image/jpeg","image/png","image/webp"].includes(file.type))
        return json({error:"Use a JPEG, PNG, or WebP portrait of 2 MB or less"},400);
      const decoder = sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 12000000, failOn: "warning" });
      const info = await decoder.metadata();
      if (!info.format || !["jpeg","png","webp"].includes(info.format) || (info.pages ?? 1) !== 1 ||
          (info.width ?? 0) < 96 || (info.height ?? 0) < 96)
        return json({error:"Use a still portrait of at least 96 × 96 pixels"},400);
      portrait = await decoder.rotate().resize(400,400,{ fit:"cover", position:"attention" }).webp({ quality:84 }).toBuffer();
    }
    const profile = await saveSipDisplayProfile(id,name,portrait,admin.id);
    return profile ? json({profile}) : json({error:"This display name is already in use"},409);
  } catch { return json({error:"The profile could not be saved. Verify the image and try again."},400); }
}
