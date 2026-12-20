"use client";

import { useEffect, useState, type FormEvent } from "react";
import Image from "next/image";
import styles from "./page.module.css";

export type SipDisplay = { id: string; name: string; avatar: string };
export const displayEndpoint = "/api/admin/ready-agents/profile";

export function SipDisplayForm({ profile, onSave }: { profile: SipDisplay; onSave: (profile: SipDisplay) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [licensed, setLicensed] = useState(false);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    form.set("id", profile.id);
    setBusy(true); setStatus("");
    try {
      const response = await fetch(displayEndpoint,{ method:"POST",body:form });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || "Profile could not be saved");
      onSave(data.profile); setFile(null); setPreview(""); setLicensed(false); setStatus("Display profile saved");
    } catch (error) { setStatus(error instanceof Error ? error.message : "Profile could not be saved"); }
    finally { setBusy(false); }
  }
  return <form className={styles.displayForm} onSubmit={submit}>
    <Image unoptimized src={file ? preview || profile.avatar : profile.avatar} alt="AI agent portrait preview" width={88} height={88} />
    <div>
      <label>Display name<input name="name" defaultValue={profile.name} required minLength={2} maxLength={80} /></label>
      <label>Replace portrait<input type="file" name="portrait" accept="image/jpeg,image/png,image/webp" onChange={event => { const selected = event.target.files?.[0] ?? null; setFile(selected); setPreview(selected ? URL.createObjectURL(selected) : ""); }} /></label>
      {file && <label><span>I have permission to use this image as an AI agent portrait</span><input type="checkbox" name="licensed" checked={licensed} onChange={event => setLicensed(event.target.checked)} required /></label>}
      <button className="admin-primary" disabled={busy || !!file && !licensed}>Save display profile</button>
      {status && <p role="status">{status}</p>}
    </div>
  </form>;
}
