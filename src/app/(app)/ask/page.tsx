import { requireSession } from "@/lib/session";
import Chat from "./Chat";

export const dynamic = "force-dynamic";

export default async function AskPage() {
  await requireSession();
  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-bold">Ask</h1>
      <Chat />
    </div>
  );
}
