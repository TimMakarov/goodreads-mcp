/**
 * Goodreads transport: a real, signed-in Chrome driven over the DevTools protocol.
 *
 * We keep one background tab on www.goodreads.com and inject src/page.js into it.
 * Every operation runs inside that tab, so requests carry the session cookies and
 * the AWS WAF token exactly like the website's own requests. Operations are
 * serialised and spaced out so traffic looks like one person browsing.
 */
import { join } from "node:path";

const CDP_URL = process.env.GOODREADS_CDP_URL ?? "http://localhost:9222";
const ORIGIN = "https://www.goodreads.com";
const WORKER_URL = `${ORIGIN}/robots.txt`;
const MIN_GAP_MS = Number(process.env.GOODREADS_MIN_GAP_MS ?? 300);
const PAGE_JS = await Bun.file(join(import.meta.dir, "page.js")).text();

export type ErrorCode =
  | "not_signed_in"
  | "waf"
  | "not_found"
  | "forbidden"
  | "browser_unavailable"
  | "upstream"
  | "bad_request";

const STATUS: Record<ErrorCode, number> = {
  not_signed_in: 401,
  waf: 503,
  not_found: 404,
  forbidden: 403,
  browser_unavailable: 503,
  upstream: 502,
  bad_request: 400,
};

export class GoodreadsError extends Error {
  status: number;
  constructor(
    message: string,
    public code: ErrorCode,
  ) {
    super(message);
    this.status = STATUS[code] ?? 502;
  }
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

class CdpSession {
  private ws!: WebSocket;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private ready: Promise<void>;
  closed = false;

  constructor(wsUrl: string) {
    this.ready = new Promise((resolve, reject) => {
      this.ws = new WebSocket(wsUrl);
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new GoodreadsError(`Could not connect to Chrome at ${wsUrl}`, "browser_unavailable"));
      this.ws.onclose = () => {
        this.closed = true;
        for (const p of this.pending.values()) p.reject(new GoodreadsError("Chrome connection closed", "browser_unavailable"));
        this.pending.clear();
      };
      this.ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id === undefined) return;
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new GoodreadsError(`CDP ${msg.error.message}`, "browser_unavailable"));
        else p.resolve(msg.result);
      };
    });
  }

  async send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    await this.ready;
    if (this.closed) throw new GoodreadsError("Chrome connection closed", "browser_unavailable");
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function cdpJson(path: string, method = "GET") {
  try {
    const res = await fetch(`${CDP_URL}${path}`, { method });
    return await res.json();
  } catch {
    throw new GoodreadsError(
      `Chrome is not reachable at ${CDP_URL}. Start it with \`bun run chrome\` and sign in to Goodreads.`,
      "browser_unavailable",
    );
  }
}

class Browser {
  private session: CdpSession | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private last = 0;

  private async connect(): Promise<CdpSession> {
    if (this.session && !this.session.closed) return this.session;
    const targets: any[] = await cdpJson("/json");
    let tab = targets.find((t) => t.type === "page" && t.url === WORKER_URL);
    if (!tab) tab = await cdpJson(`/json/new?${encodeURIComponent(WORKER_URL)}`, "PUT");
    this.session = new CdpSession(tab.webSocketDebuggerUrl);
    await this.session.send("Runtime.enable");
    await this.waitForLoad();
    return this.session;
  }

  private async eval<T>(expression: string, timeout = 120_000): Promise<T> {
    const s = await this.connect();
    const out = await s.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, timeout });
    if (out.exceptionDetails) {
      throw new GoodreadsError(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text, "upstream");
    }
    return out.result.value as T;
  }

  private async waitForLoad() {
    for (let i = 0; i < 40; i++) {
      const out = await this.session!.send("Runtime.evaluate", {
        expression: "location.origin + '|' + document.readyState",
        returnByValue: true,
      });
      if (out.result?.value === `${ORIGIN}|complete`) return;
      await Bun.sleep(250);
    }
  }

  /**
   * Load the challenged page in the worker tab. Goodreads' WAF challenge script runs,
   * solves itself and sets a fresh aws-waf-token cookie; then go back to the worker URL.
   */
  private async refreshWaf(path: string | null) {
    const s = await this.connect();
    await s.send("Page.navigate", { url: `${ORIGIN}${path && path.startsWith("/") ? path : "/book/show/3"}` });
    for (let i = 0; i < 40; i++) {
      await Bun.sleep(500);
      const out = await s.send("Runtime.evaluate", { expression: "document.readyState + '|' + document.title", returnByValue: true });
      if (/^complete\|.+/.test(out.result?.value ?? "")) break;
    }
    await s.send("Page.navigate", { url: WORKER_URL });
    await Bun.sleep(500);
    await this.waitForLoad();
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const wait = this.last + MIN_GAP_MS - Date.now();
      if (wait > 0) await Bun.sleep(wait);
      try {
        return await fn();
      } finally {
        this.last = Date.now();
      }
    });
    this.queue = run.catch(() => {});
    return run;
  }

  /** Run a page.js operation inside the signed-in tab. */
  call<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    return this.exclusive(async () => {
      const expr = `(async () => { ${PAGE_JS}\n return window.__gr.call(${JSON.stringify(op)}, ${JSON.stringify(args)}); })()`;
      let attempt = 0;
      for (;;) {
        let out: { ok?: T; error?: { code: ErrorCode; message: string; path?: string | null } };
        try {
          out = await this.eval(expr);
        } catch (e) {
          // Tab navigated away or crashed: reconnect once.
          if (attempt++ === 0 && e instanceof GoodreadsError && e.code === "browser_unavailable") {
            this.session = null;
            continue;
          }
          throw e;
        }
        if (out?.error) {
          if (out.error.code === "waf" && attempt++ < 2) {
            await this.refreshWaf(out.error.path ?? null);
            continue;
          }
          throw new GoodreadsError(out.error.message, out.error.code);
        }
        return out.ok as T;
      }
    });
  }

  async status() {
    try {
      const v = await cdpJson("/json/version");
      return { chrome: v.Browser as string, reachable: true };
    } catch {
      return { chrome: null, reachable: false };
    }
  }
}

export const browser = new Browser();
export { ORIGIN };
