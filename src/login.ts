#!/usr/bin/env bun
/**
 * One-time login. Opens a Chromium-based browser (Chrome, Brave, Edge, Chromium) on the
 * Goodreads sign-in page in its own profile, waits for you to sign in, saves the cookies
 * to ~/.goodreads-api/session.json and closes the browser. After that the API needs no browser.
 *
 *   bun run login                       open a browser and sign in
 *   bun run login --cookie "<header>"   save a Cookie header copied from your browser's devtools
 *   bun run login --cdp http://localhost:9222   take the cookies from a browser that is already signed in
 *   bun run login --status | --logout
 */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { connect, findBrowser, launch } from "./browsers";
import { join } from "node:path";
import { parseArgs } from "node:util";
import * as session from "./session";

const ORIGIN = "https://www.goodreads.com";
const { values: args } = parseArgs({
  options: {
    cookie: { type: "string" },
    cdp: { type: "string" },
    browser: { type: "string" },
    status: { type: "boolean" },
    logout: { type: "boolean" },
  },
});

async function whoIs(cookieHeader: string, ua?: string) {
  const r = await fetch(`${ORIGIN}/review/list?shelf=read&per_page=1&print=true`, {
    headers: { cookie: cookieHeader, "user-agent": ua ?? session.userAgent() },
  });
  const id = r.url.match(/\/review\/list\/(\d+)/)?.[1];
  if (!id) return null;
  const name = (await r.text()).match(/<title>\s*(.*?)[’']s /)?.[1] ?? null;
  return { id: Number(id), name };
}

type CdpCookie = { name: string; value: string; domain: string; expires: number };

async function cdpBrowserSocket(httpBase: string) {
  const v = await (await fetch(`${httpBase}/json/version`)).json();
  const cdp = await connect(v.webSocketDebuggerUrl);
  return { ...cdp, ua: String(v["User-Agent"] ?? "").replace("HeadlessChrome", "Chrome") };
}

async function grab(httpBase: string) {
  const b = await cdpBrowserSocket(httpBase);
  const { cookies = [] } = (await b.send("Storage.getCookies")) as { cookies: CdpCookie[] };
  const gr = cookies.filter((c) => c.domain.replace(/^\./, "").endsWith("goodreads.com"));
  return { b, gr, header: gr.map((c) => `${c.name}=${c.value}`).join("; ") };
}

async function done(cookies: { name: string; value: string; expires?: number }[], ua: string | undefined, who: { id: number; name: string | null }) {
  session.saveCookies(cookies, ua);
  console.log(`Signed in as ${who.name ?? "?"} (${who.id}). Saved to ${session.SESSION_FILE}`);
}

// ------------------------------------------------------------------ commands
if (args.logout) {
  session.clear();
  console.log("Logged out (session file deleted).");
  process.exit(0);
}

if (args.status) {
  if (!session.hasSession()) {
    console.log("No login saved. Run `bun run login`.");
    process.exit(1);
  }
  const who = await whoIs(session.cookieHeader());
  console.log(who ? `Signed in as ${who.name} (${who.id}), saved ${session.savedAt() ?? "?"}` : "Saved login has expired. Run `bun run login`.");
  process.exit(who ? 0 : 1);
}

if (args.cookie) {
  const who = await whoIs(args.cookie);
  if (!who) {
    console.error("That cookie header isn't signed in to Goodreads.");
    process.exit(1);
  }
  const cookies = args.cookie.split(/;\s*/).map((p) => {
    const i = p.indexOf("=");
    return { name: p.slice(0, i), value: p.slice(i + 1) };
  });
  await done(cookies, undefined, who);
  process.exit(0);
}

if (args.cdp) {
  const { b, gr, header } = await grab(args.cdp);
  b.close();
  const who = await whoIs(header, b.ua);
  if (!who) {
    console.error("That browser isn't signed in to Goodreads.");
    process.exit(1);
  }
  await done(gr, b.ua, who);
  process.exit(0);
}

// Open a browser in its own profile and wait for the user to sign in.
const exe = findBrowser(args.browser);
if (!exe) {
  console.error('No Chrome, Brave, Edge or Chromium found. Pass --browser <path>, or use --cookie "<Cookie header>".');
  process.exit(1);
}
const profile = process.env.GOODREADS_BROWSER_PROFILE ?? join(homedir(), ".goodreads-api", "browser-profile");
mkdirSync(profile, { recursive: true });
const launched = await launch(exe, profile, ["--new-window"], `${ORIGIN}/user/sign_in`);
if (!launched) {
  console.error("The browser did not start with remote debugging. Try --browser <path> or --cookie.");
  process.exit(1);
}
const { proc, base } = launched;
console.log(`Opened ${exe.split(/[\\/]/).pop()}. Sign in to Goodreads in that window; it closes by itself when you're done.`);

const deadline = Date.now() + 15 * 60_000;
while (Date.now() < deadline) {
  await Bun.sleep(2000);
  if (proc.exitCode !== null) {
    console.error("The browser was closed before sign-in finished.");
    process.exit(1);
  }
  let snapshot;
  try {
    snapshot = await grab(base);
  } catch {
    continue;
  }
  const { b, gr, header } = snapshot;
  if (!gr.some((c) => c.name === "at-main" || c.name === "session-token")) {
    b.close();
    continue;
  }
  const who = await whoIs(header, b.ua);
  if (!who) {
    b.close();
    continue;
  }
  await done(gr, b.ua, who);
  await b.send("Browser.close").catch(() => {});
  b.close();
  process.exit(0);
}
console.error("Timed out waiting for sign-in.");
proc.kill();
process.exit(1);
