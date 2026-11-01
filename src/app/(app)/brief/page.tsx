import { buildBrief, briefHtml } from "@/jobs/brief";

export const dynamic = "force-dynamic";

export default async function BriefPage() {
  const b = await buildBrief();
  return <div className="rounded-xl bg-white border border-neutral-200" dangerouslySetInnerHTML={{ __html: briefHtml(b) }} />;
}
