import "server-only";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { db } from "@/lib/database";
import qaiserRoster from "../qaiser-gateway/qaiser-204-roster.json";

export const sipDisplayIds = ["qaiser-sip-2026", "qaiser-sip-2027", "qaiser-sip-2028", "qaiser-sip-2029", "qaiser-sip-2030"] as const;
type Id = typeof sipDisplayIds[number];
type Profile = { name: string; image?: string };
const names = ["Lauren Mitchell", "Emma Parker", "Sophia Bennett", "Olivia Morgan", "Amelia Brooks"];
const fallback = ["Lauren Hartley", "Emma Sinclair", "Sophia Westbrook", "Olivia Mercer", "Amelia Hayes"];
const root = join(process.cwd(), ".data", "qaiser-sip-runtime", "display-profiles");
const manifest = join(root, "profiles.json");
const normalize = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
let pendingWrite = Promise.resolve();

async function stored(): Promise<Partial<Record<Id, Profile>>> {
  try { return JSON.parse(await readFile(manifest, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
}

async function occupiedNames() {
  const { rows } = await (await db({ ensureSchema: false })).query<{ name: string }>(
    "SELECT name FROM agents WHERE role='AGENT' AND deleted_at IS NULL AND NOT (id=ANY($1::text[]))", [sipDisplayIds],
  );
  return new Set(rows.map(row => normalize(row.name)));
}

function display(id: Id, profile: Profile) {
  return { id, name: profile.name, avatar: profile.image
    ? `/api/admin/ready-agents/profile?id=${id}&image=${profile.image}`
    : `/avatars/agents/sip/${id.slice(-4)}.webp` };
}

async function resolved() {
  const [profiles, occupied] = await Promise.all([stored(), occupiedNames()]);
  for (const profile of Object.values(profiles)) occupied.add(normalize(profile.name));
  return sipDisplayIds.map((id, index) => {
    const item = profiles[id];
    if (item) return item;
    const base = occupied.has(normalize(names[index])) ? fallback[index] : names[index];
    let name = base;
    for (let suffix = 2; occupied.has(normalize(name)); suffix++) name = `${base} ${suffix}`;
    occupied.add(normalize(name));
    return { name };
  });
}

export async function readSipDisplayProfiles() {
  const expanded = qaiserRoster.agents.filter(agent => /^20(?:0[1-9]|10)$/.test(agent.remote));
  const [values, { rows }] = await Promise.all([
    resolved(),
    (await db({ ensureSchema: false })).query<{ id: string; name: string; avatar_url: string | null }>(
      "SELECT id,name,avatar_url FROM agents WHERE id::text=ANY($1::text[]) AND role='AGENT' AND deleted_at IS NULL",
      [expanded.map(agent => agent.id)],
    ),
  ]);
  const byId = new Map(rows.map(row => [row.id, row]));
  return [
    ...sipDisplayIds.map((id, index) => display(id, values[index])),
    ...expanded.flatMap(agent => {
      const row = byId.get(agent.id);
      return row ? [{ id: row.id, name: row.name, avatar: row.avatar_url || `/avatars/agents/qaiser/${agent.remote}.webp` }] : [];
    }),
  ];
}

export async function readSipPortrait(id: Id, image: string) {
  const value = (await stored())[id];
  if (value?.image !== image || !/^[a-f0-9]{64}$/.test(image)) return null;
  return await readFile(join(root, image + ".webp"));
}

export async function saveSipDisplayProfile(id: Id, name: string, portrait: Buffer | undefined, actor: string) {
  const operation = pendingWrite.then(async () => {
    const [values, occupied] = await Promise.all([resolved(), occupiedNames()]);
    const key = normalize(name);
    if (occupied.has(key) || values.some((p, i) => sipDisplayIds[i] !== id && normalize(p.name) === key))
      return null;
    const profiles = Object.fromEntries(sipDisplayIds.map((profileId, i) => [profileId, values[i]]));
    const previous = profiles[id];
    const next = { ...previous, name };
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (portrait) {
      next.image = createHash("sha256").update(portrait).digest("hex");
      try { await writeFile(join(root, next.image + ".webp"), portrait, { flag: "wx", mode: 0o600 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    const auditId = randomUUID();
    await writeFile(join(root, auditId + ".audit.json"), JSON.stringify({ actor, id, at: new Date().toISOString(), previous, next }), { flag:"wx", mode:0o600 });
    profiles[id] = next;
    const temp = manifest + "." + auditId;
    await writeFile(temp, JSON.stringify(profiles), { flag:"wx", mode:0o600, flush:true });
    await rename(temp, manifest);
    return display(id, next);
  });
  pendingWrite = operation.then(() => {}, () => {});
  return operation;
}
