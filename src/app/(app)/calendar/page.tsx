import { requireSession } from "@/lib/session";
import { env } from "@/lib/env";
import Calendar from "../Calendar";

export const dynamic = "force-dynamic";

// First page: his calendar, like Google shows it, with everything EBM OS found already in it.
export default async function HomePage() {
  await requireSession();
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Calendar</h1>
      <Calendar timezone={env.timezone} />
    </div>
  );
}
