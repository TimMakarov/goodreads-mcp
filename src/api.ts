/** REST API: Goodreads as a clean JSON API, backed by your signed-in browser session. */
import { Hono } from "hono";
import type { Context } from "hono";
import { GoodreadsError } from "./http";
import * as session from "./session";
import * as auth from "./auth";
import * as gr from "./goodreads";
import { handleMcpRequest } from "./mcp";

export const app = new Hono();
const TOKEN = process.env.GOODREADS_API_TOKEN || null;

// Optional bearer auth. Without a token the server only listens on localhost (see server.ts).
app.use("*", async (c, next) => {
  if (!TOKEN || c.req.path === "/" || c.req.path === "/v1/status") return next();
  const auth = c.req.header("authorization") ?? "";
  if (auth !== `Bearer ${TOKEN}`) return c.json({ error: { code: "unauthorized", message: "Missing or invalid bearer token" } }, 401);
  return next();
});

app.onError((err, c) => {
  if (err instanceof GoodreadsError) return c.json({ error: { code: err.code, message: err.message } }, err.status as any);
  console.error(err);
  return c.json({ error: { code: "internal", message: String(err.message ?? err) } }, 500);
});

const int = (v: string | undefined, def: number, min = 1, max = 1000) => {
  const n = v == null || v === "" ? def : Number(v);
  if (!Number.isFinite(n)) throw new GoodreadsError(`Expected a number, got ${v}`, "bad_request");
  return Math.min(Math.max(Math.trunc(n), min), max);
};
const optInt = (v: string | undefined) => (v == null || v === "" ? undefined : int(v, 0, 0, 5));
const bool = (v: string | undefined) => v === "1" || v === "true";
async function body(c: Context): Promise<Record<string, any>> {
  try {
    return (await c.req.json()) ?? {};
  } catch {
    throw new GoodreadsError("Expected a JSON body", "bad_request");
  }
}

function listBooks(c: Context, userId?: string) {
  const q = c.req.query();
  if (bool(q.all)) {
    return gr.libraryAll({ userId, shelf: q.shelf ?? "all", sort: q.sort ?? "date_added", order: q.order === "a" ? "a" : "d", maxBooks: int(q.max, 5000, 1, 20000) });
  }
  return gr.library({
    userId,
    shelf: q.shelf ?? "all",
    page: int(q.page, 1),
    perPage: int(q.per_page, 50, 1, 100),
    sort: q.sort ?? "date_added",
    order: q.order === "a" ? "a" : "d",
    query: q.q,
  });
}

app.get("/", (c) =>
  c.json({
    name: "Goodreads API (unofficial)",
    mcp: "/mcp",
    endpoints: [
      "GET /v1/status",
      "GET /v1/me",
      "GET /v1/me/shelves",
      "POST /v1/me/shelves {name}",
      "DELETE /v1/me/shelves/{name}",
      "GET /v1/me/books?shelf=&page=&per_page=&sort=&order=&q=&all=true",
      "GET /v1/me/books/{book_id}",
      "PUT /v1/me/books/{book_id}/shelf {shelf}",
      "DELETE /v1/me/books/{book_id}/shelf/{shelf}",
      "PUT /v1/me/books/{book_id}/rating {rating}",
      "DELETE /v1/me/books/{book_id}/rating",
      "PUT /v1/me/books/{book_id}/review {text, rating?, spoiler?}",
      "PUT /v1/me/books/{book_id}/notes {notes}",
      "PUT /v1/me/books/{book_id}/dates {date_started?, date_read?, reading_session_id?} (set/change only)",
      "DELETE /v1/me/books/{book_id}",
      "GET /v1/users/{user_id}/shelves",
      "GET /v1/users/{user_id}/books",
      "GET /v1/books/search?q=&limit=",
      "GET /v1/books/isbn/{isbn}",
      "GET /v1/books/{book_id}",
      "GET /v1/books/{book_id}/reviews?limit=&min_rating=&max_rating=&exclude_spoilers=",
      "GET /v1/books/{book_id}/similar?limit=",
      "GET /v1/books/{book_id}/editions?limit=",
      "GET /v1/books/{book_id}/series?index=&limit=",
      "GET /v1/authors/{author_id}",
      "GET /v1/authors/{author_id}/books?limit=",
    ],
  }),
);

app.post("/v1/login", async (c) => {
  const body: any = await c.req.json().catch(() => ({}));
  return c.json(await auth.login({ cookie: body.cookie, force: body.switch_account }));
});
app.post("/v1/logout", (c) => c.json(auth.logout()));

app.get("/v1/status", async (c) => {
  if (!session.hasSession()) return c.json({ ok: false, signed_in: false, message: "Not signed in. Call the MCP login tool or POST /v1/login." }, 503);
  try {
    return c.json({ ok: true, signed_in: true, account: await gr.me(), login_saved_at: session.savedAt() });
  } catch (e) {
    return c.json({ ok: false, signed_in: false, message: (e as Error).message }, 503);
  }
});

// --------------------------------------------------------------- me
app.get("/v1/me", async (c) => c.json(await gr.me()));
app.get("/v1/me/shelves", async (c) => c.json(await gr.shelves()));
app.post("/v1/me/shelves", async (c) => {
  const { name } = await body(c);
  if (typeof name !== "string") throw new GoodreadsError("Body must include a shelf name", "bad_request");
  return c.json(await gr.createShelf(name));
});
app.delete("/v1/me/shelves/:name", async (c) => c.json(await gr.deleteShelf(c.req.param("name"))));
app.get("/v1/me/books", async (c) => c.json(await listBooks(c)));
app.get("/v1/me/books/:id", async (c) => c.json(await gr.myBook(c.req.param("id"))));
app.put("/v1/me/books/:id/shelf", async (c) => {
  const { shelf } = await body(c);
  if (typeof shelf !== "string") throw new GoodreadsError("Body must include a shelf name", "bad_request");
  return c.json(await gr.shelve(c.req.param("id"), shelf));
});
app.delete("/v1/me/books/:id/shelf/:shelf", async (c) => c.json(await gr.unshelve(c.req.param("id"), c.req.param("shelf"))));
app.put("/v1/me/books/:id/rating", async (c) => {
  const { rating } = await body(c);
  return c.json(await gr.rate(c.req.param("id"), Number(rating)));
});
app.delete("/v1/me/books/:id/rating", async (c) => c.json(await gr.rate(c.req.param("id"), 0)));
app.put("/v1/me/books/:id/review", async (c) => {
  const b = await body(c);
  if (typeof b.text !== "string") throw new GoodreadsError("Body must include review text (empty string clears it)", "bad_request");
  return c.json(await gr.review(c.req.param("id"), { text: b.text, rating: b.rating, spoiler: Boolean(b.spoiler) }));
});
app.put("/v1/me/books/:id/notes", async (c) => {
  const { notes } = await body(c);
  if (typeof notes !== "string") throw new GoodreadsError("Body must include notes (empty string clears them)", "bad_request");
  return c.json(await gr.setNotes(c.req.param("id"), notes));
});
app.put("/v1/me/books/:id/dates", async (c) => {
  const b = await body(c);
  return c.json(await gr.setDates(c.req.param("id"), { started: b.date_started, read: b.date_read, sessionId: b.reading_session_id }));
});
app.delete("/v1/me/books/:id", async (c) => c.json(await gr.removeBook(c.req.param("id"))));

// --------------------------------------------------------------- users
app.get("/v1/users/:uid/shelves", async (c) => c.json(await gr.shelves(c.req.param("uid"))));
app.get("/v1/users/:uid/books", async (c) => c.json(await listBooks(c, c.req.param("uid"))));

// --------------------------------------------------------------- books
app.get("/v1/books/search", async (c) => {
  const q = c.req.query("q");
  if (!q) throw new GoodreadsError("q is required", "bad_request");
  return c.json(await gr.search(q, int(c.req.query("limit"), 10, 1, 30)));
});
app.get("/v1/books/isbn/:isbn", async (c) => c.json(await gr.isbn(c.req.param("isbn"))));
app.get("/v1/books/:id", async (c) => c.json(await gr.book(c.req.param("id"))));
app.get("/v1/books/:id/reviews", async (c) => {
  const q = c.req.query();
  return c.json(
    await gr.reviews(c.req.param("id"), {
      limit: int(q.limit, 20, 1, 200),
      minRating: optInt(q.min_rating),
      maxRating: optInt(q.max_rating),
      excludeSpoilers: bool(q.exclude_spoilers),
    }),
  );
});
app.get("/v1/books/:id/similar", async (c) => c.json(await gr.similar(c.req.param("id"), int(c.req.query("limit"), 20, 1, 100))));
app.get("/v1/books/:id/editions", async (c) => c.json(await gr.editions(c.req.param("id"), int(c.req.query("limit"), 30, 1, 200))));
app.get("/v1/books/:id/series", async (c) =>
  c.json(await gr.series(c.req.param("id"), int(c.req.query("index"), 0, 0, 20), int(c.req.query("limit"), 50, 1, 100))),
);

// --------------------------------------------------------------- authors
app.get("/v1/authors/:id", async (c) => c.json(await gr.author(c.req.param("id"))));
app.get("/v1/authors/:id/books", async (c) => c.json(await gr.authorBooks({ authorId: c.req.param("id"), limit: int(c.req.query("limit"), 30, 1, 200) })));

// --------------------------------------------------------------- mcp
app.all("/mcp", (c) => handleMcpRequest(c.req.raw));

app.notFound((c) => c.json({ error: { code: "not_found", message: `No route ${c.req.method} ${c.req.path}` } }, 404));
