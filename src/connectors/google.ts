import { env } from "@/lib/env";
import { readSecret, markOk, markError, updateSecret } from "./vault";

// Minimal Google client over plain fetch. Scopes in use:
// gmail.readonly, calendar, tasks, drive.readonly.

type GoogleSecret = { refresh_token: string; access_token?: string; expires_at?: number };

const cache = new Map<string, { token: string; exp: number }>();

export async function accessToken(connectionId: string): Promise<string> {
  const hit = cache.get(connectionId);
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;
  const s = await readSecret<GoogleSecret>(connectionId);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.googleClientId,
      client_secret: env.googleClientSecret,
      refresh_token: s.refresh_token,
      grant_type: "refresh_token",
    }),
  });
  const body = await res.json();
  if (!res.ok) {
    const msg = `${body.error}: ${body.error_description ?? ""}`;
    await markError(connectionId, msg);
    throw new Error(`Google token refresh failed for ${connectionId}: ${msg}`);
  }
  cache.set(connectionId, { token: body.access_token, exp: Date.now() + body.expires_in * 1000 });
  await markOk(connectionId);
  return body.access_token;
}

async function g<T>(connectionId: string, url: string, init?: RequestInit): Promise<T> {
  const token = await accessToken(connectionId);
  const res = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google ${res.status} ${url}: ${text.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

// Exchange a one-time auth code (from the localhost redirect) for tokens and store them.
export async function connectWithCode(code: string, redirectUri = "http://localhost") {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.googleClientId,
      client_secret: env.googleClientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`${body.error}: ${body.error_description ?? ""}`);
  if (!body.refresh_token) throw new Error("Google did not return a refresh token. Re-run the link with prompt=consent.");
  return body as { refresh_token: string; access_token: string };
}

export async function whoAmI(connectionId: string) {
  return g<{ emailAddress: string; messagesTotal: number }>(connectionId, "https://gmail.googleapis.com/gmail/v1/users/me/profile");
}

// ---- Gmail ----

export type GmailHeader = { name: string; value: string };
export type GmailPart = {
  partId?: string;
  mimeType: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { attachmentId?: string; size: number; data?: string };
  parts?: GmailPart[];
};
export type GmailMessage = {
  id: string;
  threadId: string;
  snippet: string;
  internalDate: string;
  payload: GmailPart;
};

export async function listMessageIds(connectionId: string, query: string, max = 50): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  while (ids.length < max) {
    const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
    url.searchParams.set("q", query);
    url.searchParams.set("maxResults", String(Math.min(100, max - ids.length)));
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const r = await g<{ messages?: { id: string }[]; nextPageToken?: string }>(connectionId, url.toString());
    ids.push(...(r.messages ?? []).map((m) => m.id));
    if (!r.nextPageToken) break;
    pageToken = r.nextPageToken;
  }
  return ids;
}

export async function getMessage(connectionId: string, id: string): Promise<GmailMessage> {
  return g<GmailMessage>(connectionId, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`);
}

export async function getAttachment(connectionId: string, messageId: string, attachmentId: string): Promise<Buffer> {
  const r = await g<{ data: string }>(
    connectionId,
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/attachments/${attachmentId}`,
  );
  return Buffer.from(r.data, "base64url");
}

export function header(m: GmailMessage, name: string): string {
  return m.payload.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
}

// Flatten the MIME tree into plain text + a list of attachments.
export function flatten(m: GmailMessage) {
  let text = "";
  let html = "";
  const attachments: { id: string; name: string; mime: string; size: number }[] = [];
  const walk = (p: GmailPart) => {
    if (p.filename && p.body?.attachmentId) {
      attachments.push({ id: p.body.attachmentId, name: p.filename, mime: p.mimeType, size: p.body.size });
    } else if (p.mimeType === "text/plain" && p.body?.data) {
      text += Buffer.from(p.body.data, "base64url").toString("utf8") + "\n";
    } else if (p.mimeType === "text/html" && p.body?.data) {
      html += Buffer.from(p.body.data, "base64url").toString("utf8") + "\n";
    }
    p.parts?.forEach(walk);
  };
  walk(m.payload);
  if (!text.trim() && html) text = htmlToText(html);
  return { text: text.trim(), attachments };
}

export function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function gmailLink(messageId: string): string {
  return `https://mail.google.com/mail/u/0/#all/${messageId}`;
}

// ---- Calendar ----

export type CalendarEventInput = {
  summary: string;
  description?: string;
  location?: string;
  start: { dateTime?: string; date?: string; timeZone?: string };
  end: { dateTime?: string; date?: string; timeZone?: string };
  // Our own id so a retry never creates a duplicate.
  extendedProperties?: { private: Record<string, string> };
};

export async function listCalendars(connectionId: string) {
  const r = await g<{ items: { id: string; summary: string; primary?: boolean; accessRole: string }[] }>(
    connectionId,
    "https://www.googleapis.com/calendar/v3/users/me/calendarList",
  );
  return r.items;
}

export async function findEventByKey(connectionId: string, calendarId: string, key: string) {
  const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
  url.searchParams.set("privateExtendedProperty", `ebmKey=${key}`);
  url.searchParams.set("maxResults", "1");
  const r = await g<{ items: { id: string; htmlLink: string }[] }>(connectionId, url.toString());
  return r.items[0];
}

export async function createEvent(connectionId: string, calendarId: string, ev: CalendarEventInput) {
  return g<{ id: string; htmlLink: string }>(
    connectionId,
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
    { method: "POST", body: JSON.stringify(ev) },
  );
}

export async function deleteEvent(connectionId: string, calendarId: string, eventId: string) {
  const token = await accessToken(connectionId);
  const res = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${eventId}`,
    { method: "DELETE", headers: { authorization: `Bearer ${token}` } },
  );
  if (!res.ok && res.status !== 404 && res.status !== 410) throw new Error(`Calendar delete ${res.status}`);
}

// ---- Tasks ----

export async function listTaskLists(connectionId: string) {
  const r = await g<{ items: { id: string; title: string }[] }>(connectionId, "https://tasks.googleapis.com/tasks/v1/users/@me/lists");
  return r.items ?? [];
}

export async function createTask(connectionId: string, listId: string, task: { title: string; notes?: string; due?: string }) {
  return g<{ id: string }>(connectionId, `https://tasks.googleapis.com/tasks/v1/lists/${listId}/tasks`, {
    method: "POST",
    body: JSON.stringify(task),
  });
}

export { updateSecret as _updateGoogleSecret };
