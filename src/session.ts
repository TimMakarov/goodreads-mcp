/**
 * The saved Goodreads login: cookies captured once by `bun run login`, stored in
 * ~/.goodreads-api/session.json (mode 600), and kept fresh from Set-Cookie headers.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const SESSION_FILE = process.env.GOODREADS_SESSION_FILE ?? join(homedir(), ".goodreads-api", "session.json");

type StoredCookie = { value: string; expires: number | null };
type SessionData = { cookies: Record<string, StoredCookie>; user_agent?: string; saved_at?: string };

let data: SessionData | null = null;
let dirty = false;

function load(): SessionData {
  if (data) return data;
  const env = process.env.GOODREADS_COOKIE;
  if (env) {
    data = { cookies: parseCookieHeader(env) };
    return data;
  }
  if (existsSync(SESSION_FILE)) {
    try {
      data = JSON.parse(readFileSync(SESSION_FILE, "utf8"));
    } catch {
      data = { cookies: {} };
    }
  } else data = { cookies: {} };
  return data!;
}

function parseCookieHeader(header: string): Record<string, StoredCookie> {
  const out: Record<string, StoredCookie> = {};
  for (const part of header.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = { value: part.slice(i + 1).trim(), expires: null };
  }
  return out;
}

export function hasSession() {
  const c = load().cookies;
  return Boolean(c["at-main"] || c["session-token"] || c["_session_id2"]);
}

export function cookieHeader(): string {
  const now = Date.now() / 1000;
  return Object.entries(load().cookies)
    .filter(([, c]) => !c.expires || c.expires > now)
    .map(([k, c]) => `${k}=${c.value}`)
    .join("; ");
}

export function cookie(name: string): string | null {
  return load().cookies[name]?.value ?? null;
}

export function userAgent(): string {
  return (
    load().user_agent ??
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
  );
}

/** Apply Set-Cookie headers from a goodreads.com response. */
export function absorb(res: Response) {
  const set = res.headers.getSetCookie?.() ?? [];
  if (!set.length) return;
  const d = load();
  for (const line of set) {
    const [pair, ...attrs] = line.split(/;\s*/);
    const i = pair.indexOf("=");
    if (i <= 0) continue;
    const name = pair.slice(0, i).trim();
    const value = pair.slice(i + 1).trim();
    let expires: number | null = null;
    for (const a of attrs) {
      const [k, v] = a.split("=");
      if (/^max-age$/i.test(k)) expires = Date.now() / 1000 + Number(v);
      else if (/^expires$/i.test(k) && expires == null) expires = Date.parse(v) / 1000 || null;
    }
    if (!value || (expires != null && expires < Date.now() / 1000)) delete d.cookies[name];
    else d.cookies[name] = { value, expires };
  }
  dirty = true;
  flushSoon();
}

let timer: ReturnType<typeof setTimeout> | null = null;
function flushSoon() {
  if (process.env.GOODREADS_COOKIE || timer) return;
  timer = setTimeout(() => {
    timer = null;
    if (dirty) save();
  }, 1000);
  (timer as any).unref?.();
}

export function save(next?: SessionData) {
  if (next) data = next;
  if (!data) return;
  mkdirSync(dirname(SESSION_FILE), { recursive: true, mode: 0o700 });
  writeFileSync(SESSION_FILE, JSON.stringify(data, null, 1), { mode: 0o600 });
  chmodSync(SESSION_FILE, 0o600);
  dirty = false;
}

export function saveCookies(cookies: { name: string; value: string; expires?: number }[], userAgent?: string) {
  const out: Record<string, StoredCookie> = {};
  for (const c of cookies) out[c.name] = { value: c.value, expires: c.expires && c.expires > 0 ? c.expires : null };
  save({ cookies: out, user_agent: userAgent, saved_at: new Date().toISOString() });
}

export function clear() {
  data = { cookies: {} };
  if (existsSync(SESSION_FILE)) rmSync(SESSION_FILE);
}

export function setCookie(name: string, value: string, expires: number | null = null) {
  load().cookies[name] = { value, expires };
  dirty = true;
  flushSoon();
}

export function savedAt() {
  return load().saved_at ?? null;
}
