/** Find a Chromium-based browser and drive it briefly over the DevTools protocol. */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, platform, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function which(bin: string) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) if (dir && existsSync(join(dir, bin))) return join(dir, bin);
  return null;
}

export function findBrowser(explicit?: string): string | null {
  if (explicit) return explicit;
  if (process.env.GOODREADS_BROWSER) return process.env.GOODREADS_BROWSER;
  const home = homedir();
  const env = process.env;
  const candidates =
    platform() === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          `${home}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
        ]
      : platform() === "win32"
        ? [
            `${env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,
            `${env["PROGRAMFILES(X86)"]}\\Google\\Chrome\\Application\\chrome.exe`,
            `${env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
            `${env.PROGRAMFILES}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`,
            `${env["PROGRAMFILES(X86)"]}\\Microsoft\\Edge\\Application\\msedge.exe`,
          ]
        : (["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "brave-browser", "microsoft-edge"]
            .map((b) => which(b))
            .filter(Boolean) as string[]);
  return candidates.find((c) => c && existsSync(c)) ?? null;
}

export type Cdp = {
  send: (method: string, params?: Record<string, unknown>) => Promise<any>;
  close: () => void;
};

export async function connect(wsUrl: string): Promise<Cdp> {
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = fail;
  });
  let seq = 0;
  const pending = new Map<number, (v: any) => void>();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id == null) return;
    pending.get(m.id)?.(m.result ?? {});
    pending.delete(m.id);
  };
  return {
    send: (method, params = {}) =>
      new Promise((ok) => {
        const id = ++seq;
        pending.set(id, ok);
        ws.send(JSON.stringify({ id, method, params }));
      }),
    close: () => ws.close(),
  };
}

/** Launch a browser with remote debugging on a free port; resolves to its HTTP base URL. */
export async function launch(exe: string, profileDir: string, extraArgs: string[], url: string) {
  rmSync(join(profileDir, "DevToolsActivePort"), { force: true });
  const proc: ChildProcess = spawn(
    exe,
    ["--remote-debugging-port=0", `--user-data-dir=${profileDir}`, "--no-first-run", "--no-default-browser-check", ...extraArgs, url],
    { stdio: "ignore" },
  );
  let port: string | null = null;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    try {
      port = readFileSync(join(profileDir, "DevToolsActivePort"), "utf8").split("\n")[0].trim() || null;
    } catch {}
  }
  if (!port) {
    proc.kill();
    return null;
  }
  return { proc, base: `http://localhost:${port}` };
}

/**
 * Get a fresh AWS WAF token for goodreads.com from a throwaway headless browser.
 * No login involved: it just loads a public page and lets Goodreads' own challenge script run.
 */
export async function freshWafToken(): Promise<string | null> {
  const exe = findBrowser();
  if (!exe) return null;
  const profile = mkdtempSync(join(tmpdir(), "goodreads-waf-"));
  const b = await launch(exe, profile, ["--headless=new", "--disable-gpu"], "about:blank");
  if (!b) return null;
  try {
    const tab = ((await (await fetch(`${b.base}/json`)).json()) as any[]).find((t) => t.type === "page");
    const cdp = await connect(tab.webSocketDebuggerUrl);
    await cdp.send("Page.navigate", { url: "https://www.goodreads.com/book/show/3" });
    let token: string | null = null;
    for (let i = 0; i < 60 && !token; i++) {
      await sleep(250);
      const { cookies = [] } = await cdp.send("Network.getCookies", { urls: ["https://www.goodreads.com"] });
      token = cookies.find((c: any) => c.name === "aws-waf-token")?.value ?? null;
    }
    await cdp.send("Browser.close").catch(() => {});
    cdp.close();
    return token;
  } finally {
    b.proc.kill();
    setTimeout(() => rmSync(profile, { recursive: true, force: true }), 2000).unref?.();
  }
}
