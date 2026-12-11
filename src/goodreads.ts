/**
 * Goodreads operations over plain HTTP with the saved login.
 *  - Your library and other users' shelves: the My Books table (HTML).
 *  - Book details: the book page's embedded Next.js/Apollo JSON.
 *  - Reviews, similar, editions, series, author books/bio: Goodreads' AppSync GraphQL.
 *  - Writes: the same Rails endpoints the website posts to.
 */
import { parseHTML } from "linkedom";
import { GoodreadsError, ORIGIN, request } from "./http";

type Id = number | string;
type El = any;

// ------------------------------------------------------------------ helpers
const doc = (html: string): El => parseHTML(html).document;
const txt = (el: El) => (el ? String(el.textContent).replace(/\s+/g, " ").trim() : "");
const int = (s: unknown) => {
  const m = String(s ?? "").replace(/,/g, "").match(/-?\d+/);
  return m ? Number(m[0]) : null;
};
const num = (s: unknown) => {
  const m = String(s ?? "").replace(/,/g, "").match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
};
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, "0");
/** "May 06, 2016" -> 2016-05-06, "May 1998" -> 1998-05, "1998" -> 1998 */
function date(s: unknown): string | null {
  const v = String(s ?? "").replace(/\[edit\]/g, "").trim();
  if (!v || /not set|unknown/i.test(v)) return null;
  let m = v.match(/^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})$/);
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[1].toLowerCase()])}-${pad(Number(m[2]))}`;
  m = v.match(/^([A-Za-z]{3})[a-z]* (\d{4})$/);
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[2]}-${pad(MONTHS[m[1].toLowerCase()])}`;
  m = v.match(/^(\d{4})$/);
  return m ? m[1] : v;
}
const isoFromMs = (ms: unknown) => (typeof ms === "number" ? new Date(ms).toISOString().slice(0, 10) : null);
function stripHtml(h: unknown): string | null {
  if (!h) return null;
  const d = doc(`<div>${String(h).replace(/<br\s*\/?>/gi, "\n")}</div>`);
  return txt2(d.querySelector("div")) || null;
}
// Like txt() but keeps paragraph breaks.
const txt2 = (el: El) => (el ? String(el.textContent).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim() : "");
const idFrom = (s: unknown, re: RegExp) => {
  const m = String(s ?? "").match(re);
  return m ? Number(m[1]) : null;
};
const bigCover = (src: string | null | undefined) =>
  src ? src.replace(/\._S[XY]\d+_?(_S[XY]\d+_)?\./, ".").replace(/\/(\d+)[sm]\//, "/$1l/") : null;
/** "Rowling, J.K." -> "J.K. Rowling" */
const flipName = (s: string) => {
  s = s.replace(/\s*\*$/, "").trim();
  const m = s.match(/^([^,]+),\s*(.+)$/);
  return m ? `${m[2]} ${m[1]}` : s;
};
const abs = (href: string) => new URL(href, ORIGIN).href;
// Exclusive shelves link with ?shelf=, other custom shelves ("tags") with ?tag=.
const shelfOf = (href: string | null) => {
  if (!href) return null;
  const q = new URL(href, ORIGIN).searchParams;
  return q.get("shelf") ?? q.get("tag");
};
function nextData(html: string) {
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  return m ? JSON.parse(m[1]) : null;
}
const numericId = (id: Id, what = "id") => {
  const n = Number(String(id).match(/^\d+/)?.[0]);
  if (!n) throw new GoodreadsError(`${what} must be a numeric Goodreads id`, "bad_request");
  return n;
};
const SHELF_RE = /^[a-z0-9][a-z0-9_-]{0,60}$/i;
function checkShelf(shelf: string) {
  if (shelf !== "all" && !SHELF_RE.test(shelf)) throw new GoodreadsError(`Invalid shelf name: ${shelf}`, "bad_request");
}

// ------------------------------------------------------------------ identity
let meCache: { id: number; name: string | null; profile_url: string } | null = null;
export function forgetMe() {
  meCache = null;
}
export async function me() {
  if (meCache) return meCache;
  const r = await request("/review/list?shelf=read&per_page=1&print=true");
  const id = idFrom(r.url, /\/review\/list\/(\d+)/);
  if (!id) throw new GoodreadsError("The Goodreads login has expired. Call the login tool.", "not_signed_in");
  const name = (txt(doc(r.text).querySelector("title")).match(/^(.*?)[’']s\s/) || [])[1] ?? null;
  meCache = { id, name, profile_url: `${ORIGIN}/user/show/${id}` };
  return meCache;
}

async function csrf() {
  const r = await request("/review/list?shelf=read&per_page=1&print=true");
  const m = r.text.match(/<meta name="csrf-token" content="([^"]+)"/);
  if (!m) throw new GoodreadsError("No CSRF token; the Goodreads login may have expired. Call the login tool.", "not_signed_in");
  return m[1];
}

// ------------------------------------------------------------------ shelves
export async function shelves(userId?: Id) {
  const uid = userId != null ? numericId(userId, "user_id") : (await me()).id;
  const html = (await request(`/review/list/${uid}?per_page=1`)).text;
  const d = doc(html);
  // Your own list page carries the shelf chooser config, which names the exclusive shelves.
  const exclusiveJson = html.match(/exclusive:\s*(\[[^\]]*\])/)?.[1];
  const exclusive = new Set<string>(exclusiveJson ? JSON.parse(exclusiveJson) : ["to-read", "currently-reading", "read"]);
  const out: { name: string; display_name: string; book_count: number | null; exclusive: boolean }[] = [];
  const seen = new Set<string>();
  for (const a of d.querySelectorAll('a[href*="shelf="], a[href*="tag="]')) {
    const label = txt(a).replace(/\u200e/g, "");
    const m = label.match(/^(.*?)\s*\((\d[\d,]*)\)$/);
    if (!m) continue;
    const slug = shelfOf(a.getAttribute("href"));
    if (!slug || slug.includes(",") || seen.has(slug)) continue;
    seen.add(slug);
    if (slug === "all") continue; // a custom shelf literally named "all" clashes with the all-books alias
    out.push({ name: slug === "#ALL#" ? "all" : slug, display_name: m[1], book_count: int(m[2]), exclusive: exclusive.has(slug) });
  }
  if (!out.length) {
    if (/private|sign in to see/i.test(txt(d.body).slice(0, 4000))) throw new GoodreadsError("This user's shelves are private.", "forbidden");
    throw new GoodreadsError(`No Goodreads user ${uid}`, "not_found");
  }
  return { user_id: uid, shelves: out };
}

// ------------------------------------------------------------------ library
export const SORTS = [
  "date_added", "date_read", "date_started", "date_updated", "rating", "avg_rating", "title", "author",
  "num_pages", "date_pub", "num_ratings", "position", "random", "read_count", "review",
] as const;

function reviewText(td: El) {
  if (!td) return null;
  const spans = [...td.querySelectorAll('span[id^="freeText"]')] as El[];
  const full = spans.find((s) => !String(s.id).startsWith("freeTextContainer")) ?? spans[0];
  if (full) return stripHtml(full.innerHTML);
  const t = txt(td.querySelector(".value")).replace(/\.\.\.more$|\[edit\]/g, "").trim();
  return !t || /^write a review$/i.test(t) || /^none$/i.test(t) ? null : t;
}

const cell = (row: El, name: string) => row.querySelector(`td.field.${name} .value`);

function readingSessions(row: El) {
  // Each read-through is a "reading session" with its own started/read dates.
  const ids = new Map<string, { id: string; started: string | null; read: string | null }>();
  for (const kind of ["started_at", "read_at"] as const) {
    const col = kind === "read_at" ? "date_read" : "date_started";
    for (const a of row.querySelectorAll(`td.field.${col} a[onclick*="reading_session_id"]`)) {
      const on = a.getAttribute("onclick") ?? "";
      const sid = on.match(/reading_session_id: "([^"]+)"/)?.[1] ?? on.match(/reading_session_id: &quot;([^&]+)&quot;/)?.[1];
      if (!sid || sid === "new") continue;
      const val = on.match(/value: "(\d{4}-\d{2}-\d{2})"/)?.[1] ?? null;
      const s = ids.get(sid) ?? { id: sid, started: null, read: null };
      if (kind === "read_at") s.read = val ?? s.read;
      else s.started = val ?? s.started;
      ids.set(sid, s);
    }
  }
  if (!ids.size) {
    // Other users' rows show dates as plain text, one row per read-through.
    const started = ([...row.querySelectorAll("td.field.date_started .date_started_value")] as El[]).map((e) => date(txt(e)));
    const read = ([...row.querySelectorAll("td.field.date_read .date_read_value")] as El[]).map((e) => date(txt(e)));
    for (let i = 0; i < Math.max(started.length, read.length); i++) ids.set(String(i), { id: "", started: started[i] ?? null, read: read[i] ?? null });
  }
  return [...ids.values()];
}

function parseRow(row: El) {
  const titleA = row.querySelector('td.field.title a[href*="/book/show/"]');
  const authorA = row.querySelector('td.field.author a[href*="/author/show/"]');
  const stars = row.querySelector("td.field.rating .stars");
  let rating = stars ? num(stars.getAttribute("data-rating")) : null;
  const ro = row.querySelector("td.field.rating .readOnlyStars");
  if (!rating && ro) rating = ro.querySelectorAll(".readOnlyStar.full").length || null;
  // On other users' lists the "shelves" column is replaced by the viewer's own star widget.
  const shelvesTd = /shelves/i.test(txt(row.querySelector("td.field.shelves label"))) ? row.querySelector("td.field.shelves") : null;
  const shelvesList = ([...(shelvesTd?.querySelectorAll('a[href*="shelf="], a[href*="tag="]') ?? [])] as El[])
    .map((a) => shelfOf(a.getAttribute("href")))
    .filter(Boolean) as string[];
  const sessions = readingSessions(row);
  const notesCell = cell(row, "notes");
  const notesBox = notesCell?.querySelector(".floatingBox");
  const notes = (notesBox ? txt(notesBox).replace(/^\[close\]\s*/, "") : txt(notesCell).replace(/\[edit\]/g, "")).trim();
  const reviewId = idFrom(row.id, /review_(\d+)/);
  return {
    review_id: reviewId,
    book_id: idFrom(titleA?.getAttribute("href"), /\/book\/show\/(\d+)/),
    work_id: idFrom(row.querySelector('a[href*="/work/editions/"]')?.getAttribute("href"), /\/work\/editions\/(\d+)/),
    title: titleA ? txt(titleA) : txt(cell(row, "title")),
    author: authorA ? flipName(txt(authorA)) : null,
    author_id: idFrom(authorA?.getAttribute("href"), /\/author\/show\/(\d+)/),
    isbn: txt(cell(row, "isbn")) || null,
    isbn13: txt(cell(row, "isbn13")) || null,
    asin: txt(cell(row, "asin")) || null,
    pages: int(txt(cell(row, "num_pages"))),
    format: txt(cell(row, "format")).replace(/\[edit\]/g, "").trim() || null,
    published: date(txt(cell(row, "date_pub"))),
    edition_published: date(txt(cell(row, "date_pub_edition"))),
    average_rating: num(txt(cell(row, "avg_rating"))),
    ratings_count: int(txt(cell(row, "num_ratings"))),
    cover: bigCover(row.querySelector("td.field.cover img")?.getAttribute("src")),
    rating: rating ? Math.round(rating) : null,
    shelves: [...new Set(shelvesList)],
    review: reviewText(row.querySelector("td.field.review")),
    private_notes: !notes || /^none$|^notes are private!?$/i.test(notes) ? null : notes,
    date_added: date(txt(cell(row, "date_added"))),
    date_started: sessions.find((s) => s.started)?.started ?? null,
    date_read: sessions.find((s) => s.read)?.read ?? null,
    reading_sessions: sessions.filter((s) => s.id || s.started || s.read).map((s) => ({ id: s.id || null, started: s.started, read: s.read })),
    read_count: int(txt(cell(row, "read_count"))),
    url: titleA ? abs(titleA.getAttribute("href")) : null,
    review_url: reviewId ? `${ORIGIN}/review/show/${reviewId}` : null,
  };
}
export type LibraryBook = ReturnType<typeof parseRow>;

export type LibraryOptions = { userId?: Id; shelf?: string; page?: number; perPage?: number; sort?: string; order?: "a" | "d"; query?: string };

export async function library(o: LibraryOptions = {}) {
  const shelf = o.shelf ?? "all";
  checkShelf(shelf);
  const sort = o.sort ?? "date_added";
  if (!(SORTS as readonly string[]).includes(sort)) throw new GoodreadsError(`Unknown sort: ${sort}`, "bad_request");
  const uid = o.userId != null ? numericId(o.userId, "user_id") : (await me()).id;
  const perPage = Math.min(Math.max(o.perPage ?? 50, 1), 100);
  const page = Math.max(o.page ?? 1, 1);
  const p = new URLSearchParams({ shelf: shelf === "all" ? "#ALL#" : shelf, per_page: String(perPage), page: String(page), sort, order: o.order === "a" ? "a" : "d", view: "table", print: "true" });
  if (o.query) p.set("search[query]", o.query);
  const d = doc((await request(`/review/list/${uid}?${p}`)).text);
  const books = ([...d.querySelectorAll('tr[id^="review_"]')] as El[]).map(parseRow);
  if (shelf !== "all") for (const b of books) if (!b.shelves.length) b.shelves = [shelf];
  const total = int((txt(d.querySelector("title")).match(/\(([\d,]+) books?\)/) || [])[1]);
  if (!books.length && total == null && /private/i.test(txt(d.body).slice(0, 4000))) throw new GoodreadsError("This user's books are private.", "forbidden");
  return {
    user_id: uid,
    shelf,
    page,
    per_page: perPage,
    total: o.query ? books.length : (total ?? books.length),
    has_more: o.query ? false : total != null ? page * perPage < total : books.length === perPage,
    books,
  };
}

export async function libraryAll(o: { userId?: Id; shelf?: string; sort?: string; order?: "a" | "d"; maxBooks?: number } = {}) {
  const max = o.maxBooks ?? 5000;
  const books: LibraryBook[] = [];
  let total: number | null = null;
  let uid = 0;
  for (let page = 1; ; page++) {
    const r = await library({ ...o, page, perPage: 100 });
    uid = r.user_id;
    total = r.total;
    books.push(...r.books);
    if (!r.has_more || !r.books.length || books.length >= max) break;
  }
  return { user_id: uid, shelf: o.shelf ?? "all", total, books: books.slice(0, max) };
}

// ------------------------------------------------------------------ graphql
const gql = { endpoint: null as string | null, key: null as string | null };

async function graphqlConfig(force = false) {
  if (gql.endpoint && gql.key && !force) return gql as { endpoint: string; key: string };
  const page = await request("/book/show/3");
  const key = nextData(page.text)?.props?.pageProps?.apiKey;
  const chunk = page.text.match(/\/_next\/static\/chunks\/pages\/_app-[0-9a-f]+\.js/)?.[0];
  if (!key || !chunk) throw new GoodreadsError("Could not find Goodreads' GraphQL key", "upstream");
  const js = (await request(chunk, { anonymous: true })).text;
  const pairs = [...js.matchAll(/"oidcIssuer":"([^"]*)"\},"graphql":\{"apiKey":"[^"]*","endpoint":"(https:\/\/[a-z0-9.\-]+\.appsync-api\.[a-z0-9.\-]+\/graphql)"/g)];
  let eps = pairs.filter((m) => m[1] === ORIGIN).map((m) => m[2]);
  if (!eps.length) eps = [...js.matchAll(/https:\/\/[a-z0-9.\-]+\.appsync-api\.[a-z0-9.\-]+\/graphql/g)].map((m) => m[0]);
  for (const ep of [...new Set(eps)]) {
    gql.endpoint = ep;
    gql.key = key;
    try {
      const d = await graphqlRaw("query{getBookByLegacyId(legacyId:3){id}}", {});
      if (d?.getBookByLegacyId?.id) return gql as { endpoint: string; key: string };
    } catch {}
  }
  gql.endpoint = null;
  throw new GoodreadsError("Could not find a working Goodreads GraphQL endpoint", "upstream");
}

async function graphqlRaw(query: string, variables: Record<string, unknown>) {
  const headers: Record<string, string> = { "x-api-key": gql.key!, origin: ORIGIN, referer: `${ORIGIN}/` };
  const r = await request(gql.endpoint!, { method: "POST", json: { query, variables }, headers, anonymous: true, wafHeader: true }).catch((e) => {
    if (e instanceof GoodreadsError && e.code === "upstream" && /HTTP 40[13]/.test(e.message)) return null;
    throw e;
  });
  if (!r) return null;
  const j = JSON.parse(r.text || "{}");
  if (!j.data) throw new GoodreadsError(`GraphQL error: ${JSON.stringify(j.errors ?? j).slice(0, 300)}`, "upstream");
  return j.data;
}

async function graphql(query: string, variables: Record<string, unknown> = {}) {
  await graphqlConfig();
  let d = await graphqlRaw(query, variables);
  if (d === null) {
    await graphqlConfig(true); // key or endpoint rotated
    d = await graphqlRaw(query, variables);
    if (d === null) throw new GoodreadsError("Goodreads GraphQL refused the request", "upstream");
  }
  return d;
}

// Goodreads' GraphQL returns nothing at all for pages over 20.
async function paginate(query: string, field: string, variables: Record<string, unknown>, limit: number, pageSize = 20) {
  const edges: any[] = [];
  let after: string | null = null;
  let total: number | null = null;
  let hasMore = false;
  while (edges.length < limit) {
    const pagination: Record<string, unknown> = { limit: Math.min(pageSize, limit - edges.length) };
    if (after) pagination.after = after;
    const conn = (await graphql(query, { ...variables, pagination }))[field] ?? {};
    total ??= conn.totalCount ?? null;
    const page = (conn.edges ?? []).filter(Boolean);
    edges.push(...page);
    const next = conn.pageInfo?.nextPageToken ?? null;
    hasMore = Boolean(next) && page.length > 0;
    if (!hasMore || next === after) break;
    after = next;
  }
  return { edges: edges.slice(0, limit), total, has_more: hasMore || (total != null && edges.length < total) };
}

const BOOK_FIELDS = "legacyId title webUrl imageUrl primaryContributorEdge{node{name legacyId}}";
const summary = (n: any, stats?: any) => ({
  book_id: n?.legacyId ?? null,
  title: n?.title ?? null,
  author: n?.primaryContributorEdge?.node?.name ?? null,
  author_id: n?.primaryContributorEdge?.node?.legacyId ?? null,
  average_rating: (stats ?? n?.work?.stats)?.averageRating ?? null,
  ratings_count: (stats ?? n?.work?.stats)?.ratingsCount ?? null,
  cover: n?.imageUrl ?? null,
  url: n?.webUrl ?? null,
});

const resolved = new Map<number, any>();
async function resolve(bookId: Id) {
  const id = numericId(bookId, "book_id");
  if (resolved.has(id)) return resolved.get(id);
  const b = (
    await graphql(
      "query($id:Int!){getBookByLegacyId(legacyId:$id){id legacyId title titleComplete work{id legacyId} primaryContributorEdge{node{id legacyId name webUrl}} bookSeries{userPosition series{id title webUrl}}}}",
      { id },
    )
  ).getBookByLegacyId;
  if (!b) throw new GoodreadsError(`No book with id ${bookId}`, "not_found");
  resolved.set(id, b);
  return b;
}

// ------------------------------------------------------------------ books
function deref(apollo: any, x: any) {
  return x && typeof x === "object" && x.__ref ? (apollo[x.__ref] ?? {}) : (x ?? {});
}

export async function book(id: Id) {
  const want = numericId(id, "book_id");
  const r = await request(`/book/show/${want}`);
  const apollo = nextData(r.text)?.props?.pageProps?.apolloState;
  if (!apollo) throw new GoodreadsError("Book page had no embedded data", "upstream");
  const books = Object.entries<any>(apollo).filter(([k, v]) => k.startsWith("Book:") && v.title);
  const finalId = idFrom(r.url, /\/book\/show\/(\d+)/);
  const b = (books.find(([, v]) => v.legacyId === want) ?? books.find(([, v]) => v.legacyId === finalId) ?? books[0])?.[1];
  if (!b) throw new GoodreadsError(`No book with id ${id}`, "not_found");
  const work = deref(apollo, b.work);
  const stats = work.stats ?? {};
  const dist: number[] = stats.ratingsCountDist ?? [];
  const det = b.details ?? {};
  const contributor = (edge: any) => {
    const n = deref(apollo, edge?.node);
    return n.name ? { id: n.legacyId ?? idFrom(n.webUrl, /\/author\/show\/(\d+)/), name: n.name, role: edge.role ?? "Author" } : null;
  };
  const sh = deref(apollo, b.viewerShelving);
  const shelving = sh.shelf ? sh : deref(apollo, (work.viewerShelvings ?? [])[0]);
  const myReview = deref(apollo, shelving?.review);
  return {
    book_id: b.legacyId,
    work_id: work.legacyId ?? null,
    title: b.title,
    full_title: b.titleComplete ?? b.title,
    original_title: work.details?.originalTitle ?? null,
    authors: [contributor(b.primaryContributorEdge), ...(b.secondaryContributorEdges ?? []).map(contributor)].filter(Boolean),
    description: stripHtml(b.description),
    series: (b.bookSeries ?? []).map((s: any) => {
      const ser = deref(apollo, s.series);
      return { id: idFrom(ser.webUrl, /\/series\/(\d+)/), title: ser.title?.trim(), position: s.userPosition || null };
    }),
    genres: (b.bookGenres ?? []).map((g: any) => deref(apollo, g.genre).name ?? g.genre?.name).filter(Boolean),
    cover: b.imageUrl ?? null,
    format: det.format ?? null,
    pages: det.numPages ?? null,
    publisher: det.publisher ?? null,
    published: isoFromMs(det.publicationTime),
    first_published: isoFromMs(work.details?.publicationTime),
    language: det.language?.name ?? null,
    isbn: det.isbn ?? null,
    isbn13: det.isbn13 ?? null,
    asin: det.asin ?? null,
    average_rating: stats.averageRating ?? null,
    ratings_count: stats.ratingsCount ?? null,
    reviews_count: stats.textReviewsCount ?? null,
    rating_distribution: dist.length === 5 ? { 5: dist[4], 4: dist[3], 3: dist[2], 2: dist[1], 1: dist[0] } : null,
    awards: (work.details?.awardsWon ?? []).map((a: any) => ({ name: a.name, category: a.category ?? null, year: isoFromMs(a.awardedAt)?.slice(0, 4) ?? null, designation: a.designation ?? null })),
    places: (work.details?.places ?? []).map((p: any) => p.name).filter(Boolean),
    characters: (work.details?.characters ?? []).map((c: any) => c.name).filter(Boolean),
    my_shelving: shelving?.shelf
      ? { shelf: shelving.shelf.name, rating: myReview.rating || null, review: stripHtml(myReview.text), on_this_edition: Boolean(sh.shelf) }
      : null,
    url: b.webUrl,
  };
}

export async function search(query: string, limit = 10) {
  if (!query.trim()) throw new GoodreadsError("query is required", "bad_request");
  const ac = JSON.parse((await request(`/book/auto_complete?format=json&q=${encodeURIComponent(query)}`)).text) as any[];
  const results = ac.map((b) => ({
    book_id: Number(b.bookId),
    work_id: Number(b.workId) || null,
    title: b.title as string,
    author: b.author?.name ?? null,
    author_id: b.author?.id ?? null,
    average_rating: num(b.avgRating),
    ratings_count: b.ratingsCount ?? null,
    pages: b.numPages ?? null,
    cover: bigCover(b.imageUrl),
    url: b.bookUrl ? ORIGIN + String(b.bookUrl).split("?")[0] : null,
  }));
  if (results.length < limit) {
    // Autocomplete answers with ~5 matches; fill from the search results page.
    const d = doc((await request(`/search?q=${encodeURIComponent(query)}&search_type=books`)).text);
    const seen = new Set(results.map((r) => r.book_id));
    for (const tr of d.querySelectorAll('tr[itemtype="http://schema.org/Book"]')) {
      const a = tr.querySelector("a.bookTitle");
      const bid = idFrom(a?.getAttribute("href"), /\/book\/show\/(\d+)/);
      if (!bid || seen.has(bid)) continue;
      seen.add(bid);
      const mini = txt(tr.querySelector(".minirating"));
      const authorA = tr.querySelector("a.authorName");
      results.push({
        book_id: bid,
        work_id: idFrom(tr.querySelector('a[href*="/work/editions/"]')?.getAttribute("href"), /editions\/(\d+)/),
        title: txt(a),
        author: authorA ? txt(authorA) : null,
        author_id: idFrom(authorA?.getAttribute("href"), /\/author\/show\/(\d+)/),
        average_rating: num((mini.match(/([\d.]+) avg/) || [])[1]),
        ratings_count: int((mini.match(/([\d,]+) rating/) || [])[1]),
        pages: null,
        cover: bigCover(tr.querySelector("img.bookCover")?.getAttribute("src")),
        url: abs(a.getAttribute("href").split("?")[0]),
      });
    }
  }
  return { query, results: results.slice(0, limit) };
}

export async function isbn(isbn: string) {
  const clean = String(isbn).replace(/[^0-9Xx]/g, "");
  if (clean.length !== 10 && clean.length !== 13) throw new GoodreadsError("Invalid ISBN", "bad_request");
  const r = await request(`/book/isbn/${clean}`);
  const id = idFrom(r.url, /\/book\/show\/(\d+)/);
  if (!id) throw new GoodreadsError(`No Goodreads book for ISBN ${clean}`, "not_found");
  return book(id);
}

export async function reviews(bookId: Id, o: { limit?: number; minRating?: number; maxRating?: number; excludeSpoilers?: boolean } = {}) {
  const b = await resolve(bookId);
  const filters: Record<string, unknown> = { resourceType: "WORK", resourceId: b.work.id };
  if (o.minRating) filters.ratingMin = o.minRating;
  if (o.maxRating) filters.ratingMax = o.maxRating;
  const r = await paginate(
    "query($filters:BookReviewsFilterInput!,$pagination:PaginationInput){getReviews(filters:$filters,pagination:$pagination){totalCount pageInfo{nextPageToken} edges{node{rating text spoilerStatus likeCount commentCount createdAt creator{legacyId name webUrl textReviewsCount followersCount} shelving{webUrl shelf{name}}}}}}",
    "getReviews",
    { filters },
    Math.min(o.limit ?? 20, 200),
    30,
  );
  let list = r.edges.map(({ node: n }: any) => ({
    rating: n.rating || null,
    text: stripHtml(n.text),
    spoiler: Boolean(n.spoilerStatus),
    likes: n.likeCount ?? 0,
    comments: n.commentCount ?? 0,
    created_at: isoFromMs(n.createdAt),
    reviewer: { user_id: n.creator?.legacyId ?? null, name: n.creator?.name ?? null, reviews: n.creator?.textReviewsCount ?? null, followers: n.creator?.followersCount ?? null },
    shelf: n.shelving?.shelf?.name ?? null,
    url: n.shelving?.webUrl ?? null,
  }));
  if (o.excludeSpoilers) list = list.filter((x: any) => !x.spoiler);
  return { book_id: b.legacyId, work_id: b.work.legacyId, title: b.title, total: r.total, has_more: r.has_more, reviews: list };
}

export async function similar(bookId: Id, limit = 20) {
  const b = await resolve(bookId);
  const r = await paginate(
    `query($id:ID!,$pagination:PaginationInput){getSimilarBooks(id:$id,pagination:$pagination){pageInfo{nextPageToken} edges{node{${BOOK_FIELDS} work{stats{averageRating ratingsCount}}}}}}`,
    "getSimilarBooks",
    { id: b.id },
    Math.min(limit, 100),
  );
  return { book_id: b.legacyId, title: b.title, has_more: r.has_more, books: r.edges.map((e: any) => summary(e.node)) };
}

export async function editions(bookId: Id, limit = 30) {
  const b = await resolve(bookId);
  const r = await paginate(
    "query($id:ID!,$pagination:PaginationInput){getEditions(id:$id,pagination:$pagination){totalCount pageInfo{nextPageToken} edges{node{legacyId title webUrl imageUrl details{format publicationTime publisher isbn isbn13 asin numPages language{name}}}}}}",
    "getEditions",
    { id: b.work.id },
    Math.min(limit, 200),
  );
  return {
    work_id: b.work.legacyId,
    title: b.title,
    total: r.total,
    has_more: r.has_more,
    editions: r.edges.map(({ node: n }: any) => ({
      book_id: n.legacyId,
      title: n.title,
      format: n.details?.format ?? null,
      published: isoFromMs(n.details?.publicationTime),
      publisher: n.details?.publisher ?? null,
      language: n.details?.language?.name ?? null,
      pages: n.details?.numPages ?? null,
      isbn: n.details?.isbn ?? null,
      isbn13: n.details?.isbn13 ?? null,
      asin: n.details?.asin ?? null,
      cover: n.imageUrl ?? null,
      url: n.webUrl,
    })),
  };
}

export async function series(bookId: Id, seriesIndex = 0, limit = 50) {
  const b = await resolve(bookId);
  const s = (b.bookSeries ?? [])[seriesIndex];
  if (!s) return { book_id: b.legacyId, series: null, books: [], note: "This book isn't in a Goodreads series (or the index is out of range)." };
  const r = await paginate(
    `query($input:GetWorksForSeriesInput!,$pagination:PaginationInput){getWorksForSeries(getWorksForSeriesInput:$input,pagination:$pagination){pageInfo{nextPageToken} edges{seriesPlacement isPrimary node{stats{averageRating ratingsCount} bestBook{${BOOK_FIELDS}}}}}}`,
    "getWorksForSeries",
    { input: { id: s.series.id } },
    Math.min(limit, 100),
  );
  return {
    series: { id: idFrom(s.series.webUrl, /\/series\/(\d+)/), title: s.series.title?.trim(), url: s.series.webUrl },
    memberships: (b.bookSeries ?? []).map((x: any) => x.series.title?.trim()),
    books: r.edges.map((e: any) => ({ position: e.seriesPlacement ?? null, primary: Boolean(e.isPrimary), ...summary(e.node.bestBook, e.node.stats) })),
  };
}

// ------------------------------------------------------------------ authors
// /author/show/* sits behind a stricter bot check, so author data comes from the
// author's book list page plus the GraphQL contributor node.
async function authorContributor(authorId: number) {
  const d = doc((await request(`/author/list/${authorId}?per_page=10`)).text);
  const header = txt(d.querySelector(".leftContainer") ?? d.body).slice(0, 600);
  const name = (txt(d.querySelector("title")).match(/^Books by (.*?) \(/) || [])[1] ?? null;
  for (const a of [...d.querySelectorAll('tr[itemtype="http://schema.org/Book"] a.bookTitle')].slice(0, 10) as El[]) {
    const bid = idFrom(a.getAttribute("href"), /\/book\/show\/(\d+)/);
    if (!bid) continue;
    const node = (
      await graphql(
        "query($id:Int!){getBookByLegacyId(legacyId:$id){primaryContributorEdge{node{id legacyId name description webUrl profileImageUrl isGrAuthor works{totalCount} followers{totalCount}}} secondaryContributorEdges{node{id legacyId name description webUrl profileImageUrl isGrAuthor works{totalCount} followers{totalCount}}}}}",
        { id: bid },
      )
    ).getBookByLegacyId;
    const all = [node?.primaryContributorEdge?.node, ...(node?.secondaryContributorEdges ?? []).map((e: any) => e.node)];
    const hit = all.find((n) => n?.legacyId === authorId);
    if (hit) return { node: hit, name, header };
  }
  return { node: null, name, header };
}

export async function author(id: Id) {
  const authorId = numericId(id, "author_id");
  const { node, name, header } = await authorContributor(authorId);
  if (!node && !name) throw new GoodreadsError(`No author with id ${id}`, "not_found");
  return {
    author_id: authorId,
    name: node?.name ?? name,
    about: stripHtml(node?.description),
    photo: node?.profileImageUrl ?? null,
    goodreads_author: node?.isGrAuthor ?? null,
    works_count: node?.works?.totalCount ?? null,
    followers: node?.followers?.totalCount ?? null,
    average_rating: num((header.match(/Average rating\s*([\d.]+)/i) || [])[1]),
    ratings_count: int((header.match(/([\d,]+) ratings/) || [])[1]),
    reviews_count: int((header.match(/([\d,]+) reviews/) || [])[1]),
    url: node?.webUrl ?? `${ORIGIN}/author/show/${authorId}`,
  };
}

export async function authorBooks(o: { authorId?: Id; bookId?: Id; limit?: number }) {
  let contributor: any = null;
  if (o.bookId != null) contributor = (await resolve(o.bookId)).primaryContributorEdge?.node;
  else if (o.authorId != null) contributor = (await authorContributor(numericId(o.authorId, "author_id"))).node;
  else throw new GoodreadsError("author_id or book_id is required", "bad_request");
  if (!contributor) throw new GoodreadsError("Could not resolve that author", "not_found");
  const r = await paginate(
    `query($input:GetWorksByContributorInput!,$pagination:PaginationInput){getWorksByContributor(getWorksByContributorInput:$input,pagination:$pagination){totalCount pageInfo{nextPageToken} edges{node{stats{averageRating ratingsCount} bestBook{${BOOK_FIELDS}}}}}}`,
    "getWorksByContributor",
    { input: { id: contributor.id } },
    Math.min(o.limit ?? 30, 200),
  );
  return { author: contributor.name, author_id: contributor.legacyId, total: r.total, has_more: r.has_more, books: r.edges.map((e: any) => summary(e.node.bestBook, e.node.stats)) };
}

// ------------------------------------------------------------------ my book state
/** How the signed-in user has this book: shelves, rating, review, notes, dates. */
export async function myBook(bookId: Id) {
  const id = numericId(bookId, "book_id");
  const b = await resolve(id);
  const uid = (await me()).id;
  const title = String(b.title).replace(/[:(].*$/, "").trim();
  const found = await library({ userId: uid, query: title, perPage: 100 });
  const row = found.books.find((x) => x.book_id === id) ?? null;
  return { book_id: id, title: b.titleComplete ?? b.title, on_shelves: Boolean(row), state: row };
}

// ------------------------------------------------------------------ writes
async function post(path: string, form: Record<string, string>, xhr = true) {
  const token = await csrf();
  return request(path, { method: "POST", form: { authenticity_token: token, ...form }, headers: { "x-csrf-token": token }, xhr });
}

export async function shelve(bookId: Id, shelf: string) {
  const id = numericId(bookId, "book_id");
  checkShelf(shelf);
  if (shelf === "all") throw new GoodreadsError("Pick a real shelf", "bad_request");
  await post("/shelf/add_to_shelf", { book_id: String(id), name: shelf, a: "" });
  return myBook(id);
}

export async function unshelve(bookId: Id, shelf: string) {
  const id = numericId(bookId, "book_id");
  checkShelf(shelf);
  await post("/shelf/add_to_shelf", { book_id: String(id), name: shelf, a: "remove" });
  return myBook(id);
}

/** Remove a book from the library entirely (all shelves, rating, review, notes, dates). */
export async function removeBook(bookId: Id) {
  const id = numericId(bookId, "book_id");
  await post(`/review/destroy/${id}`, { _method: "delete" }, false);
  return myBook(id);
}

export async function rate(bookId: Id, rating: number) {
  const id = numericId(bookId, "book_id");
  if (!Number.isInteger(rating) || rating < 0 || rating > 5) throw new GoodreadsError("rating must be an integer 0-5 (0 clears)", "bad_request");
  await post(`/review/rate/${id}?redirect_edit=true&shelf=all&stars_click=true`, { format: "json", rating: String(rating) });
  return myBook(id);
}

export async function review(bookId: Id, o: { text: string; spoiler?: boolean; rating?: number }) {
  const id = numericId(bookId, "book_id");
  await post(
    `/review/update/${id}`,
    { utf8: "✓", "review[review]": o.text ?? "", "review[spoiler_flag]": o.spoiler ? "1" : "0", "review[sell_flag]": "0", next: "Post", source: "form" },
    false,
  );
  if (o.rating != null) return rate(id, o.rating);
  return myBook(id);
}

/** Inline-editor update used by the My Books table (notes, reading dates). */
async function inlineUpdate(id: number, fields: Record<string, string>, readingSessionId = "") {
  const r = await post(`/review/update/${id}`, { utf8: "✓", reading_session_id: readingSessionId, ...fields, view: "table", format: "json" });
  try {
    const j = JSON.parse(r.text);
    if (j.error_msg) throw new GoodreadsError(String(j.error_msg), "bad_request");
  } catch (e) {
    if (e instanceof GoodreadsError) throw e;
  }
}

export async function setNotes(bookId: Id, notes: string) {
  const id = numericId(bookId, "book_id");
  await inlineUpdate(id, { "review[notes]": notes ?? "" });
  return myBook(id);
}

const DATE_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;
/**
 * Set the started/finished dates of a read-through (defaults to the latest one).
 * Goodreads' web endpoints can set and change these dates but not clear them.
 */
export async function setDates(bookId: Id, o: { started?: string; read?: string; sessionId?: string }) {
  if (o.started === null || o.read === null || o.started === "" || o.read === "")
    throw new GoodreadsError("Goodreads can't clear reading dates through its web endpoints; set a different date or remove and re-add the book", "bad_request");
  if (o.started === undefined && o.read === undefined) throw new GoodreadsError("Pass date_started and/or date_read", "bad_request");
  const id = numericId(bookId, "book_id");
  const cur = await myBook(id);
  if (!cur.state) throw new GoodreadsError("That book isn't on your shelves; shelve it first", "bad_request");
  const sessionId = o.sessionId ?? cur.state.reading_sessions[0]?.id ?? "";
  for (const [key, value] of [["started_at", o.started], ["read_at", o.read]] as const) {
    if (value === undefined) continue;
    const mm = String(value).match(DATE_RE);
    if (!mm) throw new GoodreadsError("Dates must be YYYY, YYYY-MM or YYYY-MM-DD", "bad_request");
    const y = mm[1];
    const m = mm[2] ? String(Number(mm[2])) : "";
    const d = mm[3] ? String(Number(mm[3])) : "";
    await inlineUpdate(id, { [`review[${key}(1i)]`]: y, [`review[${key}(2i)]`]: m, [`review[${key}(3i)]`]: d }, sessionId);
  }
  return myBook(id);
}

// ------------------------------------------------------------------ shelf management
export async function createShelf(name: string) {
  const clean = name.trim().toLowerCase().replace(/\s+/g, "-");
  if (!SHELF_RE.test(clean) || clean === "all") throw new GoodreadsError("Shelf names are letters, digits, - and _", "bad_request");
  await post("/user_shelves", { "user_shelf[name]": clean });
  return shelves();
}

export async function deleteShelf(name: string) {
  const d = doc((await request("/shelf/edit")).text);
  let id: string | null = null;
  for (const a of d.querySelectorAll('a[onclick*="/user_shelves/"]')) {
    const on = a.getAttribute("onclick") ?? "";
    const m = on.match(/remove your \\?"(.+?)\\?" shelf[\s\S]*?\/user_shelves\/(\d+)/);
    if (m && m[1] === name) id = m[2];
  }
  if (!id) throw new GoodreadsError(`No custom shelf named ${name} (built-in shelves can't be deleted)`, "not_found");
  await post(`/user_shelves/${id}`, { _method: "delete" });
  return shelves();
}
