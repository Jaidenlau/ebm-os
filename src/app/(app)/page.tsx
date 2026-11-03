import { requireSession } from "@/lib/session";
import { feed } from "@/jobs/feed";
import { checkNowAction } from "./actions";
import Feed from "./Feed";

export const dynamic = "force-dynamic";

// The first page: everything that needs him, across calendar, emails, team, cars and bills, most
// urgent first. Tick something to take it off the list.
export default async function ComingUp() {
  await requireSession();
  const items = await feed();
  return (
    <div className="space-y-7">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-bold">Coming up</h1>
        <form action={checkNowAction}>
          <button className="text-[15px] text-neutral-500 hover:text-orange-600">Check mail now</button>
        </form>
      </div>
      {items.length === 0 ? <p className="text-neutral-500 py-10 text-center">Nothing coming up.</p> : <Feed items={items} />}
    </div>
  );
}
