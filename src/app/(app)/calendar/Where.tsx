"use client";

import { useState } from "react";
import { whereAction } from "../actions";

const ZONES: [string, string][] = [
  ["Asia/Singapore", "Singapore"], ["Asia/Kuala_Lumpur", "Kuala Lumpur"], ["Asia/Hong_Kong", "Hong Kong / Macau"], ["Asia/Tokyo", "Tokyo"], ["Asia/Shanghai", "China"], ["Asia/Bangkok", "Bangkok"], ["Asia/Dubai", "Dubai"],
  ["Australia/Sydney", "Sydney / Melbourne"], ["Australia/Adelaide", "Adelaide"], ["Australia/Perth", "Perth"], ["Pacific/Auckland", "New Zealand"],
  ["Europe/London", "London"], ["Europe/Rome", "Italy"], ["Europe/Paris", "France"], ["Europe/Berlin", "Germany"], ["Europe/Madrid", "Spain"], ["Europe/Brussels", "Belgium (Spa)"],
  ["America/New_York", "US East (New York, Miami)"], ["America/Chicago", "US Central (Nashville)"], ["America/Denver", "US Mountain"], ["America/Los_Angeles", "US West (LA)"], ["America/Sao_Paulo", "São Paulo"],
];

// "Times in Nashville time, since you landed Sat 31 Oct. Change"
export default function Where({ place, zone, note, manual }: { place: string; zone: string; note: string; manual: boolean }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const pick = async (z: string) => { setBusy(true); try { await whereAction(z); setEditing(false); } finally { setBusy(false); } };
  return (
    <div className="text-[15px] text-neutral-600 flex flex-wrap items-center gap-2">
      <span>Times in <b>{place}</b> time ({note}).</span>
      {!editing ? (
        <button onClick={() => setEditing(true)} className="text-orange-600 font-semibold">Change</button>
      ) : (
        <select autoFocus disabled={busy} defaultValue={manual ? zone : ""} onChange={(e) => pick(e.target.value)} className="rounded-lg border border-neutral-300 px-2 py-1 bg-white">
          <option value="">Follow my flights</option>
          {ZONES.map(([z, label]) => <option key={z} value={z}>{label}</option>)}
        </select>
      )}
    </div>
  );
}
