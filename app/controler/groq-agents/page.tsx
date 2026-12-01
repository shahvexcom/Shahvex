import Link from "next/link";
import { notFound } from "next/navigation";
import { groqConsoleAdmin } from "@/lib/groq-console";
import { GroqConsole } from "./console";
import styles from "./page.module.css";

export const metadata = {
  title: "Groq Agents · Shahvex",
  robots: { index: false, follow: false },
};

export default async function GroqAgentsPage() {
  const admin = await groqConsoleAdmin();
  if (!admin?.console) notFound();
  return <main className={styles.page}>
    <Link href="/controler?tab=agents" className={styles.back}>← Control center</Link>
    <header className={styles.header}>
      <div><h1>Groq Agents</h1><p>VICIdial agents by connection</p></div>
      <span className={styles.badge}>{process.env.NODE_ENV === "development" ? "Test" : "Production"}</span>
    </header>
    <GroqConsole canManageKeys={admin.credentials} />
  </main>;
}
