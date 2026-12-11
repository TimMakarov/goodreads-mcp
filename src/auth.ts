/**
 * Sign-in. Opens Chrome/Brave/Edge/Chromium on the Goodreads sign-in page in its own profile,
 * waits for the user to sign in, saves the cookies and closes the browser.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { connect, findBrowser, launch, sleep } from "./browsers";
import { forgetMe, me } from "./goodreads";
import { GoodreadsError, ORIGIN } from "./http";
import * as session from "./session";

type Who = { id: number; name: string | null };
type CdpCookie = { name: string; value: string; domain: string; expires: number };

async function whoIs(cookieHeader: string, ua?: string): Promise<Who | null> {
  const r = await fetch(`${ORIGIN}/review/list?shelf=read&per_page=1&print=true`, {
    headers: { cookie: cookieHeader, "user-agent": ua ?? session.userAgent() },
  });
  const id = r.url.match(/\/review\/list\/(\d+)/)?.[1];
  if (!id) return null;
  const name = (await r.text()).match(/<title>\s*(.*?)[’']s /)?.[1] ?? null;
  return { id: Number(id), name };
}

async function grab(httpBase: string) {
  const v = await (await fetch(`${httpBase}/json/version`)).json();
  const b = await connect(v.webSocketDebuggerUrl);
  const ua = String(v["User-Agent"] ?? "").replace("HeadlessChrome", "Chrome");
  const { cookies = [] } = (await b.send("Storage.getCookies")) as { cookies: CdpCookie[] };
  const gr = cookies.filter((c) => c.domain.replace(/^\./, "").endsWith("goodreads.com"));
  return { b, ua, gr, header: gr.map((c) => `${c.name}=${c.value}`).join("; ") };
}

function saved(cookies: { name: string; value: string; expires?: number }[], ua: string | undefined) {
  session.saveCookies(cookies, ua);
  forgetMe();
}

let pending: Promise<Who | null> | null = null;

/** Has the user signed in? Reads cookie names (values are encrypted) from the profile's cookie store. */
async function signedInOnDisk(profile: string) {
  const file = join(profile, "Default", "Cookies");
  if (!existsSync(file)) return false;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const row = db
        .prepare("select 1 from cookies where host_key like '%goodreads.com' and name in ('at-main', 'session-token') limit 1")
        .get();
      return Boolean(row);
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

const exited = (p: ChildProcess) => p.exitCode !== null || p.signalCode !== null;
async function quit(p: ChildProcess) {
  if (exited(p)) return;
  const gone = new Promise((r) => p.once("exit", r));
  p.kill("SIGTERM");
  await Promise.race([gone, sleep(10_000)]);
}

/** Read the profile's Goodreads cookies with a headless instance of the same browser, then save them. */
async function harvest(exe: string, profile: string): Promise<Who | null> {
  const b = await launch(exe, profile, ["--headless=new", "--disable-gpu"], "about:blank");
  if (!b) return null;
  try {
    const { b: cdp, ua, gr, header } = await grab(b.base);
    const who = gr.some((c) => c.name === "at-main" || c.name === "session-token") ? await whoIs(header, ua) : null;
    if (who) saved(gr, ua);
    await cdp.send("Browser.close").catch(() => {});
    cdp.close();
    return who;
  } finally {
    await quit(b.proc);
  }
}

/**
 * Open the browser and resolve once the user has signed in (null if they quit it or 15 minutes pass).
 * The window is a plain browser with no remote debugging: Google refuses "Sign in with Google" in
 * browsers it can tell are being driven. Cookies are read afterwards by a headless run on the same profile.
 */
async function browserLogin(): Promise<Who | null> {
  const exe = findBrowser();
  if (!exe)
    throw new GoodreadsError(
      "No Chrome, Brave, Edge or Chromium found. Sign in to goodreads.com in any browser, copy the Cookie request header from its dev tools, and pass it to login as `cookie`.",
      "bad_request",
    );
  const profile = process.env.GOODREADS_BROWSER_PROFILE ?? join(homedir(), ".goodreads-api", "browser-profile");
  mkdirSync(profile, { recursive: true });
  // A profile left signed in from before: no window needed.
  if (await signedInOnDisk(profile)) {
    const who = await harvest(exe, profile);
    if (who) return who;
  }
  const proc = spawn(exe, [`--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--new-window", `${ORIGIN}/user/sign_in`], {
    stdio: "ignore",
  });
  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    await sleep(2000);
    const closed = exited(proc);
    if (closed || (await signedInOnDisk(profile))) {
      await quit(proc);
      const who = await harvest(exe, profile);
      if (who || closed) return who;
      return null;
    }
  }
  await quit(proc);
  return null;
}

export async function status() {
  if (!session.hasSession()) return { signed_in: false, login_window_open: Boolean(pending) };
  try {
    return { signed_in: true, account: await me() };
  } catch (e) {
    if (e instanceof GoodreadsError && e.code === "not_signed_in") return { signed_in: false, login_window_open: Boolean(pending) };
    throw e;
  }
}

/**
 * Sign in. With a cookie header, saves it directly. Otherwise opens the browser (or reuses the
 * one already open) and waits up to `waitMs` for the user to finish.
 */
export async function login(opts: { cookie?: string; waitMs?: number; force?: boolean } = {}) {
  if (opts.cookie) {
    const who = await whoIs(opts.cookie);
    if (!who) throw new GoodreadsError("That cookie header isn't signed in to Goodreads.", "bad_request");
    saved(
      opts.cookie.split(/;\s*/).map((p) => ({ name: p.slice(0, p.indexOf("=")), value: p.slice(p.indexOf("=") + 1) })),
      undefined,
    );
    return { signed_in: true, account: await me() };
  }
  if (!opts.force && !pending) {
    const s = await status();
    if (s.signed_in) return s;
  }
  if (!pending) {
    const p = browserLogin().finally(() => {
      if (pending === p) pending = null;
    });
    pending = p;
  }
  const p = pending;
  const who = await Promise.race([p, sleep(opts.waitMs ?? 45_000).then(() => "waiting" as const)]);
  if (who === "waiting")
    return {
      signed_in: false,
      login_window_open: true,
      message: "A browser window is open on the Goodreads sign-in page. Once the user signs in there it closes by itself (this can take up to 30 seconds after signing in); call login again to confirm.",
    };
  if (!who) return { signed_in: false, login_window_open: false, message: "The browser was closed before sign-in finished." };
  return { signed_in: true, account: await me() };
}

export function logout() {
  session.clear();
  forgetMe();
  return { signed_in: false };
}
