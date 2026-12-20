import { redirect } from "next/navigation";

export const metadata = { title: "Ready Agents · Shahvex", robots: { index: false, follow: false } };

export default async function LegacyReadyAgentsPage({ searchParams }: {
  searchParams: Promise<{ integration?: string }>;
}) {
  const { integration } = await searchParams;
  redirect("/controler?tab=ready-agents" + (integration === "sip" ? "&integration=sip" : integration ? "&integration=audio" : ""));
}
