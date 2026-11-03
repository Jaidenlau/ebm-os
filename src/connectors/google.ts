import { env } from "@/lib/env";
import { readSecret, markOk, markError } from "./vault";

// Google client over plain fetch. Scopes in use:
// gmail.readonly (+ gmail.send on the Autoploy sender account), calendar, tasks, drive.readonly.
//
// Reliability rules:
// - Every call retries on rate limits (429, 403 quota), server errors (5xx) and network drops,
//   with exponential backoff, honouring Retry-After. Google's per-user quota is easy to hit.
// - Calls are paced (a small gap between requests) so bursts don't trip the quota at all.
// - A dead refresh token (invalid_grant) is NOT retried: it is reported straight away.

type GoogleSecret = { refresh_token: string };

const cache = new Map<string, { token: string; exp: number }>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class GoogleAuthError extends Error {}

let lastCall = 0;
const MIN_GAP_MS = 120;
async function pace() {
  const wait = lastCall + MIN_GAP_MS - Date.now();
  lastCall = Math.max(Date.now(), lastCall + MIN_GAP_MS);
  if (wait > 0) await sleep(wait);
}

function retryable(status: number, body: string) {
  if (status === 429 || status >= 500) return true;
  if (status === 403 && /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|Quota exceeded|backendError/i.test(body)) return true;
  return false;
}

// fetch with retries. Returns the Response for the caller to read.
export async function fetchRetry(url: string, init: RequestInit, label: string, attempts = 7): Promise<Response> {
  let delay = 1500;
  for (let i = 1; ; i++) {
    await pace();
    let res: Response | null = null;
    let netErr: unknown = null;
    try {
      res = await fetch(url, init);
    } catch (e) {
      netErr = e;
    }
    if (res && res.ok) return res;
    const body = res ? await res.clone().text() : String(netErr);
    const canRetry = netErr !== null || (res !== null && retryable(res.status, body));
    if (!canRetry || i >= attempts) {
      if (res) return res; // caller turns it into an error with the body
      throw new Error(`${label}: network error after ${i} tries: ${String(netErr).slice(0, 200)}`);
    }
    const ra = res?.headers.get("retry-after");
    const wait = ra && /^\d+$/.test(ra) ? Number(ra) * 1000 : delay + Math.random() * 500;
    await sleep(Math.min(wait, 60_000));
    delay = Math.min(delay * 2, 60_000);
  }
}

export async function accessToken(connectionId: string): Promise<string> {
  const hit = cache.get(connectionId);
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;
  const s = await readSecret<GoogleSecret>(connectionId);
  const res = await fetchRetry(
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.googleClientId,
        client_secret: env.googleClientSecret,
        refresh_token: s.refresh_token,
        grant_type: "refresh_token",
      }),
    },
    "Google token",
  );
  const body = await res.json();
  if (!res.ok) {
    const msg = `${body.error}: ${body.error_description ?? ""}`;
    await markError(connectionId, msg);
    if (body.error === "invalid_grant") throw new GoogleAuthError(`Google access for ${connectionId} has been revoked or expired (${msg}). It must be reconnected.`);
    throw new Error(`Google token refresh failed for ${connectionId}: ${msg}`);
  }
  cache.set(connectionId, { token: body.access_token, exp: Date.now() + body.expires_in * 1000 });
  await markOk(connectionId);
  return body.access_token;
}

async function g<T>(connectionId: string, url: string, init?: RequestInit): Promise<T> {
  const token = await accessToken(connectionId);
  const res = await fetchRetry(
    url,
    { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init?.headers ?? {}) } },
    `Google ${url.split("?")[0]}`,
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google ${res.status} ${url.split("?")[0]}: ${text.slice(0, 300)}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// Exchange a one-time auth code (from the localhost redirect) for tokens.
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
  return body as { refresh_token: string; access_token: string; scope: string };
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
  labelIds?: string[];
  payload: GmailPart;
};

// All message ids matching the query (newest first). Paginates until done or `max` reached.
export async function listMessageIds(connectionId: string, query: string, max = 5000): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  while (ids.length < max) {
    const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
    url.searchParams.set("q", query);
    url.searchParams.set("maxResults", String(Math.min(500, max - ids.length)));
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

export type Attachment = { id: string; name: string; mime: string; size: number };

// Flatten the MIME tree into plain text + a list of attachments.
export function flatten(m: GmailMessage) {
  let text = "";
  let html = "";
  const attachments: Attachment[] = [];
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
  // Some emails carry a stub plain-text part ("view this email in your browser") next to the real HTML.
  if (html) {
    const fromHtml = htmlToText(html);
    if (text.trim().length < 300 && fromHtml.length > text.trim().length) text = fromHtml;
  }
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

// Send an email from a connected account (needs gmail.send).
export async function sendEmail(connectionId: string, msg: { to: string; subject: string; text: string; html?: string }) {
  const enc = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`);
  const boundary = "ebm" + Date.now();
  const raw = msg.html
    ? [
        `To: ${msg.to}`,
        `Subject: ${enc(msg.subject)}`,
        "MIME-Version: 1.0",
        `Content-Type: multipart/alternative; boundary="${boundary}"`,
        "",
        `--${boundary}`,
        "Content-Type: text/plain; charset=UTF-8",
        "",
        msg.text,
        `--${boundary}`,
        "Content-Type: text/html; charset=UTF-8",
        "",
        msg.html,
        `--${boundary}--`,
      ].join("\r\n")
    : [`To: ${msg.to}`, `Subject: ${enc(msg.subject)}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "", msg.text].join("\r\n");
  return g<{ id: string }>(connectionId, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    body: JSON.stringify({ raw: Buffer.from(raw).toString("base64url") }),
  });
}

// Forward an email with its attachments re-attached (for Hubdoc, which reads the attachment).
export async function sendWithAttachments(connectionId: string, msg: { to: string; subject: string; text: string; files: { name: string; mime: string; data: Buffer }[] }) {
  const enc = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`);
  const b = "ebmfwd" + Date.now();
  const parts = [
    `To: ${msg.to}`,
    `Subject: ${enc(msg.subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${b}"`,
    "",
    `--${b}`,
    "Content-Type: text/plain; charset=UTF-8",
    "",
    msg.text,
  ];
  for (const f of msg.files) {
    parts.push(`--${b}`, `Content-Type: ${f.mime || "application/octet-stream"}; name="${f.name.replace(/"/g, "")}"`, "Content-Transfer-Encoding: base64", `Content-Disposition: attachment; filename="${f.name.replace(/"/g, "")}"`, "", f.data.toString("base64").replace(/(.{76})/g, "$1\r\n"));
  }
  parts.push(`--${b}--`);
  return g<{ id: string }>(connectionId, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    body: JSON.stringify({ raw: Buffer.from(parts.join("\r\n")).toString("base64url") }),
  });
}

// ---- Calendar ----

export type CalendarEventInput = {
  summary: string;
  description?: string;
  location?: string;
  start: { dateTime?: string; date?: string; timeZone?: string };
  end: { dateTime?: string; date?: string; timeZone?: string };
  // Our own key so a retry (or a second copy of the system) never creates a duplicate.
  extendedProperties?: { private: Record<string, string> };
};

export type CalendarEvent = {
  id: string;
  summary?: string;
  htmlLink: string;
  status?: string;
  start: { dateTime?: string; date?: string };
  end: { dateTime?: string; date?: string };
  location?: string;
};

export async function listCalendars(connectionId: string) {
  const r = await g<{ items: { id: string; summary: string; primary?: boolean; accessRole: string }[] }>(
    connectionId,
    "https://www.googleapis.com/calendar/v3/users/me/calendarList",
  );
  return r.items;
}

export async function getCalendar(connectionId: string, calendarId: string) {
  return g<{ id: string; summary: string }>(connectionId, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}`);
}

export async function createCalendar(connectionId: string, summary: string, timeZone: string, description: string) {
  const cal = await g<{ id: string }>(connectionId, "https://www.googleapis.com/calendar/v3/calendars", {
    method: "POST",
    body: JSON.stringify({ summary, timeZone, description }),
  });
  // Orange, so it stands apart from his own events. Cosmetic: ignore failures.
  try {
    await g(connectionId, `https://www.googleapis.com/calendar/v3/users/me/calendarList/${encodeURIComponent(cal.id)}?colorRgbFormat=true`, {
      method: "PATCH",
      body: JSON.stringify({ backgroundColor: "#FF741F", foregroundColor: "#ffffff" }),
    });
  } catch {}
  return cal;
}

export async function listEvents(connectionId: string, calendarId: string, timeMin: Date, timeMax: Date): Promise<CalendarEvent[]> {
  const out: CalendarEvent[] = [];
  let pageToken: string | undefined;
  do {
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
    url.searchParams.set("timeMin", timeMin.toISOString());
    url.searchParams.set("timeMax", timeMax.toISOString());
    url.searchParams.set("singleEvents", "true");
    url.searchParams.set("orderBy", "startTime");
    url.searchParams.set("maxResults", "250");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const r = await g<{ items?: CalendarEvent[]; nextPageToken?: string }>(connectionId, url.toString());
    out.push(...(r.items ?? []).filter((e) => e.status !== "cancelled"));
    pageToken = r.nextPageToken;
  } while (pageToken);
  return out;
}

export async function findEventByKey(connectionId: string, calendarId: string, key: string) {
  const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
  url.searchParams.set("privateExtendedProperty", `ebmKey=${key}`);
  url.searchParams.set("maxResults", "1");
  url.searchParams.set("showDeleted", "false");
  const r = await g<{ items: CalendarEvent[] }>(connectionId, url.toString());
  return r.items.find((e) => e.status !== "cancelled");
}

export async function createEvent(connectionId: string, calendarId: string, ev: CalendarEventInput) {
  return g<{ id: string; htmlLink: string }>(
    connectionId,
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
    { method: "POST", body: JSON.stringify(ev) },
  );
}

export async function patchEvent(connectionId: string, calendarId: string, eventId: string, patch: Partial<CalendarEventInput>) {
  return g<CalendarEvent>(connectionId, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${eventId}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export async function deleteEvent(connectionId: string, calendarId: string, eventId: string) {
  const token = await accessToken(connectionId);
  const res = await fetchRetry(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${eventId}`,
    { method: "DELETE", headers: { authorization: `Bearer ${token}` } },
    "Calendar delete",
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

// ---------- Drive (read only) ----------

export type DriveFile = { id: string; name: string; mimeType: string; modifiedTime: string; lastModifyingUser?: { displayName?: string; emailAddress?: string } };

export async function driveFile(connectionId: string, fileId: string): Promise<DriveFile> {
  return g<DriveFile>(connectionId, `https://www.googleapis.com/drive/v3/files/${fileId}?fields=id,name,mimeType,modifiedTime,lastModifyingUser(displayName,emailAddress)&supportsAllDrives=true`);
}

// A Google Sheet as .xlsx (every tab), or any other file as it is.
export async function driveDownload(connectionId: string, file: Pick<DriveFile, "id" | "mimeType">): Promise<Buffer> {
  const url =
    file.mimeType === "application/vnd.google-apps.spreadsheet"
      ? `https://www.googleapis.com/drive/v3/files/${file.id}/export?mimeType=${encodeURIComponent("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}`
      : `https://www.googleapis.com/drive/v3/files/${file.id}?alt=media&supportsAllDrives=true`;
  const r = await fetchRetry(url, { headers: { authorization: `Bearer ${await accessToken(connectionId)}` } }, "drive download");
  if (!r.ok) throw new Error(`Google ${r.status} drive download: ${(await r.text()).slice(0, 200)}`);
  return Buffer.from(await r.arrayBuffer());
}
