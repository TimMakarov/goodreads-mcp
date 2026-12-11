/**
 * Goodreads MCP server. Exposed as Streamable HTTP at /mcp and over stdio (src/mcp-stdio.ts).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { GoodreadsError } from "./http";
import * as auth from "./auth";
import * as gr from "./goodreads";

const INSTRUCTIONS = `Live access to Goodreads through the user's own signed-in account.
- If a tool says the user isn't signed in, call login. It opens a browser window on the Goodreads sign-in page; tell the user to sign in there.
- The user's library: list_shelves and list_books (shelves, ratings, review text, private notes, dates read). get_my_book shows how the user has shelved, rated and reviewed one book.
- Changing the library: shelve_book, unshelve_book, remove_book, rate_book, review_book, set_notes, set_dates, create_shelf, delete_shelf. These write to the user's real Goodreads account; only call them when the user asks for that change.
- Catalog: search_books, lookup_isbn, get_book, get_reviews (other readers' reviews), similar_books, get_editions, get_series, get_author, author_books.
- Other users: pass user_id (the number in goodreads.com/user/show/<id>) to list_shelves / list_books. Private profiles return a forbidden error.
- Book ids are Goodreads numeric book ids (goodreads.com/book/show/<id>). Shelf names are slugs: to-read, currently-reading, read, or custom shelves from list_shelves.
- Link to a book's 'url' when citing it.`;

const READ = { readOnlyHint: true, openWorldHint: true } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

// Drop nulls, empty arrays and empty strings to save tokens.
function compact(v: any): any {
  if (Array.isArray(v)) return v.map(compact);
  if (v && typeof v === "object") {
    const out: Record<string, any> = {};
    for (const [k, x] of Object.entries(v)) {
      if (x == null || x === "" || (Array.isArray(x) && !x.length)) continue;
      out[k] = compact(x);
    }
    return out;
  }
  return v;
}

// The library rows carry a lot of edition metadata; agents mostly need the reader's side.
const REVIEW_PREVIEW = 400;
function slimBook(b: any) {
  const long = typeof b.review === "string" && b.review.length > REVIEW_PREVIEW;
  return {
    book_id: b.book_id,
    title: b.title,
    author: b.author,
    rating: b.rating,
    shelves: b.shelves,
    review: long ? `${b.review.slice(0, REVIEW_PREVIEW)}…` : b.review,
    review_truncated: long || undefined,
    private_notes: b.private_notes,
    date_started: b.date_started,
    date_read: b.date_read,
    date_added: b.date_added,
    read_count: b.read_count || undefined,
    average_rating: b.average_rating,
    pages: b.pages,
    published: b.published,
  };
}
const slimLibrary = (r: any, full: boolean) => (full ? r : { ...r, books: r.books.map(slimBook) });

const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(compact(data)) }] });
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: e instanceof GoodreadsError ? `${e.code}: ${e.message}` : `error: ${String((e as Error)?.message ?? e)}` }],
});
const run = (fn: () => Promise<unknown>) => fn().then(ok, fail);

const bookId = z.union([z.number().int(), z.string().regex(/^\d+/)]).describe("Goodreads book id, e.g. 54493401");
const userId = z.union([z.number().int(), z.string().regex(/^\d+/)]).optional().describe("Another user's numeric id. Omit for the signed-in user.");

export function createMcpServer() {
  const server = new McpServer({ name: "goodreads", version: "0.1.1" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "whoami",
    { title: "Signed-in account", description: "Whether Goodreads is signed in, and as whom.", inputSchema: {}, annotations: READ },
    () => run(() => auth.status()),
  );

  server.registerTool(
    "login",
    {
      title: "Sign in to Goodreads",
      description:
        "Sign in to the user's Goodreads account. Opens a browser window on the Goodreads sign-in page and waits for the user to sign in there; the window closes by itself. If it is still waiting when this returns, ask the user to finish signing in and call login again. Does nothing if already signed in unless switch_account is true.",
      inputSchema: {
        switch_account: z.boolean().default(false).describe("Sign in again even if already signed in"),
        cookie: z.string().optional().describe("Only when no browser is available: a Cookie request header copied from a signed-in goodreads.com tab"),
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    (a) => run(() => auth.login({ cookie: a.cookie, force: a.switch_account })),
  );

  server.registerTool(
    "logout",
    { title: "Sign out", description: "Forget the saved Goodreads login on this machine.", inputSchema: {}, annotations: { readOnlyHint: false, destructiveHint: true } },
    () => run(async () => auth.logout()),
  );

  server.registerTool(
    "list_shelves",
    { title: "List shelves", description: "Shelves with book counts, for the signed-in user or another user.", inputSchema: { user_id: userId }, annotations: READ },
    ({ user_id }) => run(() => gr.shelves(user_id)),
  );

  server.registerTool(
    "list_books",
    {
      title: "List books on shelves",
      description:
        "Books in a Goodreads library: the owner's rating, review, private notes (own account only), shelves, dates read/added. Reviews over 400 characters are cut short; get_my_book or full=true returns them whole. Paginated; all=true fetches the whole shelf.",
      inputSchema: {
        user_id: userId,
        shelf: z.string().default("all").describe('Shelf slug: "all", "read", "to-read", "currently-reading" or a custom shelf'),
        sort: z
          .enum(["date_added", "date_read", "date_started", "date_updated", "rating", "avg_rating", "title", "author", "num_pages", "date_pub", "num_ratings", "read_count", "review", "position", "random"])
          .default("date_added"),
        order: z.enum(["a", "d"]).default("d").describe("a = ascending, d = descending"),
        query: z.string().optional().describe("Search within the library by title/author"),
        page: z.number().int().min(1).default(1),
        per_page: z.number().int().min(1).max(100).default(50),
        all: z.boolean().default(false).describe("Fetch every page (up to max_books)"),
        max_books: z.number().int().min(1).max(20000).default(2000),
        full: z.boolean().default(false).describe("Full review text plus edition metadata (ISBNs, format, cover, URLs, reading sessions)"),
      },
      annotations: READ,
    },
    (a) =>
      run(async () =>
        slimLibrary(
          a.all
            ? await gr.libraryAll({ userId: a.user_id, shelf: a.shelf, sort: a.sort, order: a.order, maxBooks: a.max_books })
            : await gr.library({ userId: a.user_id, shelf: a.shelf, sort: a.sort, order: a.order, query: a.query, page: a.page, perPage: a.per_page }),
          a.full,
        ),
      ),
  );

  server.registerTool(
    "get_my_book",
    { title: "My shelving of a book", description: "How the signed-in user has shelved, rated and reviewed one book.", inputSchema: { book_id: bookId }, annotations: READ },
    ({ book_id }) => run(() => gr.myBook(book_id)),
  );

  server.registerTool(
    "search_books",
    {
      title: "Search Goodreads",
      description: "Search Goodreads books by title, author or ISBN.",
      inputSchema: { query: z.string(), limit: z.number().int().min(1).max(30).default(10) },
      annotations: READ,
    },
    ({ query, limit }) => run(() => gr.search(query, limit)),
  );

  server.registerTool(
    "lookup_isbn",
    { title: "Look up ISBN", description: "Full book details for an ISBN-10 or ISBN-13.", inputSchema: { isbn: z.string() }, annotations: READ },
    ({ isbn }) => run(() => gr.isbn(isbn)),
  );

  server.registerTool(
    "get_book",
    {
      title: "Get book",
      description:
        "Full details for a book: description, authors, series, genres, edition details, ISBNs, average rating and distribution, awards, and the signed-in user's own shelf/rating/review of it.",
      inputSchema: { book_id: bookId },
      annotations: READ,
    },
    ({ book_id }) => run(() => gr.book(book_id)),
  );

  server.registerTool(
    "get_reviews",
    {
      title: "Reader reviews",
      description: "Other readers' reviews of a book (text, stars, likes, date, reviewer). Filter by star range.",
      inputSchema: {
        book_id: bookId,
        limit: z.number().int().min(1).max(200).default(20),
        min_rating: z.number().int().min(1).max(5).optional(),
        max_rating: z.number().int().min(1).max(5).optional(),
        exclude_spoilers: z.boolean().default(false),
      },
      annotations: READ,
    },
    (a) => run(() => gr.reviews(a.book_id, { limit: a.limit, minRating: a.min_rating, maxRating: a.max_rating, excludeSpoilers: a.exclude_spoilers })),
  );

  server.registerTool(
    "similar_books",
    { title: "Readers also enjoyed", description: "Goodreads' 'readers also enjoyed' list for a book.", inputSchema: { book_id: bookId, limit: z.number().int().min(1).max(100).default(20) }, annotations: READ },
    ({ book_id, limit }) => run(() => gr.similar(book_id, limit)),
  );

  server.registerTool(
    "get_editions",
    { title: "Editions", description: "Editions of a book: format, publisher, date, language, ISBNs.", inputSchema: { book_id: bookId, limit: z.number().int().min(1).max(200).default(30) }, annotations: READ },
    ({ book_id, limit }) => run(() => gr.editions(book_id, limit)),
  );

  server.registerTool(
    "get_series",
    {
      title: "Series",
      description: "Books in the series a book belongs to, in reading order. series_index picks among multiple series (see get_book's series list).",
      inputSchema: { book_id: bookId, series_index: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(50) },
      annotations: READ,
    },
    ({ book_id, series_index, limit }) => run(() => gr.series(book_id, series_index, limit)),
  );

  server.registerTool(
    "get_author",
    { title: "Author", description: "Author profile: bio, born/died, genres, influences, rating totals.", inputSchema: { author_id: z.union([z.number().int(), z.string()]) }, annotations: READ },
    ({ author_id }) => run(() => gr.author(author_id)),
  );

  server.registerTool(
    "author_books",
    {
      title: "Author's books",
      description: "An author's books, most popular first. Pass author_id, or book_id to use that book's primary author.",
      inputSchema: { author_id: z.union([z.number().int(), z.string()]).optional(), book_id: bookId.optional(), limit: z.number().int().min(1).max(200).default(30) },
      annotations: READ,
    },
    ({ author_id, book_id, limit }) => run(() => gr.authorBooks({ authorId: author_id, bookId: book_id, limit })),
  );

  server.registerTool(
    "shelve_book",
    {
      title: "Add to shelf",
      description:
        "Put a book on a shelf in the user's Goodreads account. Exclusive shelves (see list_shelves: to-read, currently-reading, read, and any custom exclusive ones like did-not-finish) replace each other; other custom shelves are tags added on top. Rating a book also marks it read.",
      inputSchema: { book_id: bookId, shelf: z.string().describe('e.g. "to-read", "currently-reading", "read" or a custom shelf') },
      annotations: WRITE,
    },
    ({ book_id, shelf }) => run(() => gr.shelve(book_id, shelf)),
  );

  server.registerTool(
    "unshelve_book",
    { title: "Remove from shelf", description: "Remove a book from a shelf in the user's account. Removing it from its exclusive shelf (e.g. to-read) removes it from the library.", inputSchema: { book_id: bookId, shelf: z.string() }, annotations: { ...WRITE, destructiveHint: true } },
    ({ book_id, shelf }) => run(() => gr.unshelve(book_id, shelf)),
  );

  server.registerTool(
    "rate_book",
    { title: "Rate book", description: "Set the user's star rating (1-5) for a book; 0 clears it.", inputSchema: { book_id: bookId, rating: z.number().int().min(0).max(5) }, annotations: WRITE },
    ({ book_id, rating }) => run(() => gr.rate(book_id, rating)),
  );

  server.registerTool(
    "review_book",
    {
      title: "Write review",
      description: "Write or replace the user's review text for a book (empty text removes it). Optionally set the rating and spoiler flag.",
      inputSchema: { book_id: bookId, text: z.string(), rating: z.number().int().min(0).max(5).optional(), spoiler: z.boolean().default(false) },
      annotations: WRITE,
    },
    (a) => run(() => gr.review(a.book_id, { text: a.text, rating: a.rating, spoiler: a.spoiler })),
  );

  server.registerTool(
    "set_notes",
    { title: "Private notes", description: "Set the user's private notes on a book (empty string clears them).", inputSchema: { book_id: bookId, notes: z.string() }, annotations: WRITE },
    ({ book_id, notes }) => run(() => gr.setNotes(book_id, notes)),
  );

  const dateArg = z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/).optional();
  server.registerTool(
    "set_dates",
    {
      title: "Reading dates",
      description: "Set when the user started and/or finished a book (YYYY-MM-DD, YYYY-MM or YYYY). Applies to the latest read-through unless reading_session_id is given (see get_my_book). Goodreads doesn't allow clearing dates this way.",
      inputSchema: { book_id: bookId, date_started: dateArg, date_read: dateArg, reading_session_id: z.string().optional() },
      annotations: WRITE,
    },
    (a) => run(() => gr.setDates(a.book_id, { started: a.date_started, read: a.date_read, sessionId: a.reading_session_id })),
  );

  server.registerTool(
    "create_shelf",
    { title: "Create shelf", description: "Create a custom (non-exclusive) shelf in the user's account.", inputSchema: { name: z.string() }, annotations: WRITE },
    ({ name }) => run(() => gr.createShelf(name)),
  );

  server.registerTool(
    "delete_shelf",
    { title: "Delete shelf", description: "Delete one of the user's custom shelves. Books stay in the library; only the shelf label goes.", inputSchema: { name: z.string() }, annotations: { ...WRITE, destructiveHint: true } },
    ({ name }) => run(() => gr.deleteShelf(name)),
  );

  server.registerTool(
    "remove_book",
    { title: "Remove from library", description: "Remove a book from the user's Goodreads library entirely (shelves, rating, review, dates).", inputSchema: { book_id: bookId }, annotations: { ...WRITE, destructiveHint: true } },
    ({ book_id }) => run(() => gr.removeBook(book_id)),
  );

  return server;
}

export async function handleMcpRequest(req: Request): Promise<Response> {
  const server = createMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    void transport.close();
    void server.close();
  }
}
