// Injected into a signed-in www.goodreads.com tab. Defines window.__gr.
// Everything here runs as the user's browser: same cookies, same WAF token, same-origin fetches.
(() => {
  if (window.__gr && window.__gr.version === 9) return;

  class GrError extends Error {
    constructor(code, message, path) {
      super(message);
      this.code = code;
      this.path = path;
    }
  }

  const wafToken = () => (document.cookie.match(/(?:^|; )aws-waf-token=([^;]+)/) || [])[1] || null;

  // ---------------------------------------------------------------- transport
  async function get(path) {
    const r = await fetch(path, { credentials: "include" });
    const t = await r.text();
    checkResponse(r, t, path);
    return { res: r, text: t };
  }

  function checkResponse(r, t, path) {
    if (r.status === 202 && (r.headers.get("x-amzn-waf-action") || !t.trim() || /awsWafCookieDomainList|challenge-container|AwsWafIntegration/.test(t.slice(0, 4000))))
      throw new GrError("waf", "Goodreads served a bot challenge for " + path, path);
    const finalPath = new URL(r.url).pathname;
    if (finalPath.startsWith("/user/sign_in") || finalPath.startsWith("/ap/signin"))
      throw new GrError("not_signed_in", "Not signed in to Goodreads. Sign in in the API's Chrome window.");
    if (r.status === 404) throw new GrError("not_found", "Not found: " + path);
    if (r.status === 403) throw new GrError("forbidden", "Goodreads refused access to " + path + " (private profile?)");
    if (r.status >= 400) throw new GrError("upstream", "Goodreads returned HTTP " + r.status + " for " + path);
  }

  const parseHtml = (t) => new DOMParser().parseFromString(t, "text/html");
  const txt = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : "");
  const int = (s) => {
    const m = String(s ?? "").replace(/,/g, "").match(/-?\d+/);
    return m ? Number(m[0]) : null;
  };
  const num = (s) => {
    const m = String(s ?? "").replace(/,/g, "").match(/-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : null;
  };
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const pad = (n) => String(n).padStart(2, "0");
  // "May 06, 2016" -> 2016-05-06, "May 1998" -> 1998-05, "1998" -> 1998
  function date(s) {
    s = String(s ?? "").replace(/\[edit\]/g, "").trim();
    if (!s || /not set|unknown/i.test(s)) return null;
    let m = s.match(/^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})$/);
    if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[1].toLowerCase()])}-${pad(m[2])}`;
    m = s.match(/^([A-Za-z]{3})[a-z]* (\d{4})$/);
    if (m && MONTHS[m[1].toLowerCase()]) return `${m[2]}-${pad(MONTHS[m[1].toLowerCase()])}`;
    m = s.match(/^(\d{4})$/);
    return m ? m[1] : s;
  }
  const isoFromMs = (ms) => (typeof ms === "number" ? new Date(ms).toISOString().slice(0, 10) : null);
  const stripHtml = (h) => {
    if (!h) return null;
    const d = parseHtml(String(h).replace(/<br\s*\/?>/gi, "\n"));
    return d.body.textContent.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim() || null;
  };
  const idFrom = (href, re) => {
    const m = String(href ?? "").match(re);
    return m ? Number(m[1]) : null;
  };
  const bigCover = (src) => (src ? src.replace(/\._S[XY]\d+_?(_S[XY]\d+_)?\./, ".").replace(/\/(\d+)[sm]\//, "/$1l/") : null);
  // "Rowling, J.K." -> "J.K. Rowling"
  const flipName = (s) => {
    s = s.replace(/\s*\*$/, "").trim();
    const m = s.match(/^([^,]+),\s*(.+)$/);
    return m ? `${m[2]} ${m[1]}` : s;
  };
  const nextData = (t) => {
    const m = t.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    return m ? JSON.parse(m[1]) : null;
  };

  // --------------------------------------------------------------- identity
  let meCache = null;
  async function me() {
    if (meCache) return meCache;
    const { res, text } = await get("/review/list?shelf=read&per_page=1&print=true");
    const id = idFrom(res.url, /\/review\/list\/(\d+)/);
    if (!id) throw new GrError("not_signed_in", "Not signed in to Goodreads. Sign in in the API's Chrome window.");
    const d = parseHtml(text);
    const title = txt(d.querySelector("title"));
    const name = (title.match(/^(.*?)[’']s\s/) || [])[1] || null;
    meCache = { id, name, profile_url: `${location.origin}/user/show/${id}` };
    return meCache;
  }

  async function csrf() {
    const { text } = await get("/review/list?shelf=read&per_page=1&print=true");
    const m = text.match(/<meta name="csrf-token" content="([^"]+)"/);
    if (!m) throw new GrError("not_signed_in", "No CSRF token on the page; sign in again.");
    return m[1];
  }

  // ---------------------------------------------------------------- shelves
  async function shelves({ userId } = {}) {
    const uid = userId || (await me()).id;
    const { text } = await get(`/review/list/${uid}?per_page=1`);
    const d = parseHtml(text);
    const out = [];
    const seen = new Set();
    for (const a of d.querySelectorAll('a[href*="shelf="]')) {
      const label = txt(a).replace(/\u200e/g, "");
      const m = label.match(/^(.*?)\s*\((\d[\d,]*)\)$/);
      if (!m) continue;
      const slug = new URL(a.getAttribute("href"), location.origin).searchParams.get("shelf");
      if (!slug || slug.includes(",") || seen.has(slug)) continue;
      seen.add(slug);
      out.push({
        name: slug === "#ALL#" ? "all" : slug,
        display_name: m[1],
        book_count: int(m[2]),
        exclusive: ["to-read", "currently-reading", "read"].includes(slug),
      });
    }
    if (!out.length) {
      if (/private|sign in to see/i.test(txt(d.body).slice(0, 3000)))
        throw new GrError("forbidden", "This user's shelves are private.");
    }
    return { user_id: Number(uid), shelves: out };
  }

  // ---------------------------------------------------------------- library
  const SORTS = new Set([
    "date_added", "date_read", "date_started", "date_updated", "rating", "avg_rating", "title", "author",
    "num_pages", "date_pub", "num_ratings", "position", "random", "read_count", "review",
  ]);

  function reviewText(td) {
    if (!td) return null;
    const full = [...td.querySelectorAll('span[id^="freeText"]')].filter((s) => !s.id.startsWith("freeTextContainer"));
    const el = full[0] || td.querySelector('span[id^="freeTextContainer"]');
    if (el) return stripHtml(el.innerHTML);
    const v = td.querySelector(".value");
    const t = txt(v).replace(/\.\.\.more$|\[edit\]/g, "").trim();
    return !t || /^write a review$/i.test(t) || /^none$/i.test(t) ? null : t;
  }

  function cell(row, name) {
    return row.querySelector(`td.field.${name} .value`);
  }

  function parseRow(row) {
    const titleA = row.querySelector('td.field.title a[href*="/book/show/"]');
    const authorA = row.querySelector('td.field.author a[href*="/author/show/"]');
    const stars = row.querySelector("td.field.rating .stars");
    let rating = stars ? num(stars.getAttribute("data-rating")) : null;
    const ro = row.querySelector("td.field.rating .readOnlyStars");
    if (rating == null && ro) rating = ro.querySelectorAll(".readOnlyStar.full").length || null;
    const shelvesList = [...row.querySelectorAll('td.field.shelves a[href*="shelf="]')]
      .map((a) => new URL(a.getAttribute("href"), location.origin).searchParams.get("shelf"))
      .filter(Boolean);
    const multiDates = (cls) => {
      const vals = [...row.querySelectorAll(`td.field.${cls} .${cls}_value`)].map((s) => date(txt(s))).filter(Boolean);
      if (vals.length) return vals;
      const one = date(txt(cell(row, cls)));
      return one ? [one] : [];
    };
    const notes = txt(cell(row, "notes")).replace(/\[edit\]/g, "").trim();
    const editionsHref = row.querySelector('a[href*="/work/editions/"]')?.getAttribute("href");
    const reads = multiDates("date_read");
    const starts = multiDates("date_started");
    const img = row.querySelector("td.field.cover img");
    return {
      review_id: idFrom(row.id, /review_(\d+)/),
      book_id: idFrom(titleA?.getAttribute("href"), /\/book\/show\/(\d+)/),
      work_id: idFrom(editionsHref, /\/work\/editions\/(\d+)/),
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
      cover: bigCover(img?.getAttribute("src")),
      rating: rating ? Math.round(rating) : null,
      shelves: shelvesList,
      review: reviewText(row.querySelector("td.field.review")),
      private_notes: !notes || /^none$/i.test(notes) ? null : notes,
      date_added: date(txt(cell(row, "date_added"))),
      date_started: starts[0] ?? null,
      date_read: reads[0] ?? null,
      read_dates: reads,
      read_count: int(txt(cell(row, "read_count"))),
      owned: txt(cell(row, "owned")) || null,
      url: titleA ? new URL(titleA.getAttribute("href"), location.origin).href : null,
      review_url: row.id ? `${location.origin}/review/show/${idFrom(row.id, /review_(\d+)/)}` : null,
    };
  }

  async function library({ userId, shelf = "all", page = 1, perPage = 100, sort = "date_added", order = "d", query } = {}) {
    const uid = userId || (await me()).id;
    if (!SORTS.has(sort)) throw new GrError("bad_request", "Unknown sort: " + sort);
    const p = new URLSearchParams({
      shelf: shelf === "all" ? "#ALL#" : shelf,
      per_page: String(Math.min(Math.max(perPage, 1), 100)),
      page: String(Math.max(page, 1)),
      sort,
      order: order === "a" ? "a" : "d",
      view: "table",
      print: "true",
    });
    if (query) p.set("search[query]", query);
    const { text } = await get(`/review/list/${uid}?${p}`);
    const d = parseHtml(text);
    const rows = [...d.querySelectorAll('tr[id^="review_"]')].map(parseRow);
    const title = txt(d.querySelector("title"));
    const total = int((title.match(/\(([\d,]+) books?\)/) || [])[1]);
    if (!rows.length && total == null && /private/i.test(txt(d.body).slice(0, 4000)))
      throw new GrError("forbidden", "This user's books are private.");
    const per = Number(p.get("per_page"));
    return {
      user_id: Number(uid),
      shelf,
      page: Number(p.get("page")),
      per_page: per,
      total: query ? rows.length : total ?? rows.length,
      has_more: query ? false : total != null ? Number(p.get("page")) * per < total : rows.length === per,
      books: rows,
    };
  }

  async function libraryAll({ userId, shelf = "all", sort = "date_added", order = "d", maxBooks = 5000 } = {}) {
    const books = [];
    let page = 1;
    let total = null;
    for (;;) {
      const r = await library({ userId, shelf, page, perPage: 100, sort, order });
      total = r.total;
      books.push(...r.books);
      if (!r.has_more || !r.books.length || books.length >= maxBooks) break;
      page++;
      await new Promise((ok) => setTimeout(ok, 400));
    }
    return { user_id: Number(userId || (await me()).id), shelf, total, books: books.slice(0, maxBooks) };
  }

  // ---------------------------------------------------------------- books
  async function bookPage(id) {
    const { res, text } = await get(`/book/show/${encodeURIComponent(id)}`);
    const nd = nextData(text);
    const apollo = nd?.props?.pageProps?.apolloState;
    if (!apollo) throw new GrError("upstream", "Book page had no embedded data");
    rememberGraphql(nd.props.pageProps, text);
    return { apollo, finalUrl: res.url, pageProps: nd.props.pageProps };
  }

  function deref(apollo, x) {
    if (x && typeof x === "object" && x.__ref) return apollo[x.__ref] || {};
    return x || {};
  }

  function contributor(apollo, edge) {
    const n = deref(apollo, edge?.node);
    return n.name ? { id: idFrom(n.webUrl || n.legacyId, /(\d+)/) ?? n.legacyId ?? null, name: n.name, role: edge.role || "Author", url: n.webUrl || null } : null;
  }

  function myShelving(apollo, book, work) {
    const sh = deref(apollo, book.viewerShelving) ;
    const any = sh.shelf ? sh : deref(apollo, (work.viewerShelvings || [])[0]);
    if (!any || !any.shelf) return null;
    const rev = deref(apollo, any.review);
    return {
      shelf: any.shelf.name,
      tags: (any.taggings || []).map((t) => deref(apollo, t.tag || t)?.name || t?.tag?.name).filter(Boolean),
      rating: rev.rating || null,
      review: stripHtml(rev.text),
      review_url: any.webUrl || null,
      updated_at: isoFromMs(rev.updatedAt),
      on_this_edition: Boolean(sh.shelf),
    };
  }

  async function book({ id }) {
    const { apollo, finalUrl } = await bookPage(id);
    const legacy = Number(String(id).match(/^\d+/)?.[0]);
    const books = Object.entries(apollo).filter(([k, v]) => k.startsWith("Book:") && v.title);
    const book = (books.find(([, v]) => v.legacyId === legacy) || books.find(([, v]) => finalUrl.includes(`/show/${v.legacyId}`)) || books[0])?.[1];
    if (!book) throw new GrError("not_found", "No book with id " + id);
    const work = deref(apollo, book.work);
    const stats = work.stats || {};
    const dist = stats.ratingsCountDist || [];
    const det = book.details || {};
    const authors = [contributor(apollo, book.primaryContributorEdge), ...(book.secondaryContributorEdges || []).map((e) => contributor(apollo, e))].filter(Boolean);
    return {
      book_id: book.legacyId,
      work_id: work.legacyId ?? null,
      title: book.title,
      full_title: book.titleComplete || book.title,
      original_title: work.details?.originalTitle || null,
      authors,
      description: stripHtml(book.description),
      series: (book.bookSeries || []).map((s) => {
        const ser = deref(apollo, s.series);
        return { id: idFrom(ser.webUrl, /\/series\/(\d+)/), title: ser.title, position: s.userPosition || null };
      }),
      genres: (book.bookGenres || []).map((g) => deref(apollo, g.genre).name || g.genre?.name).filter(Boolean),
      cover: book.imageUrl || null,
      format: det.format || null,
      pages: det.numPages || null,
      publisher: det.publisher || null,
      published: isoFromMs(det.publicationTime),
      first_published: isoFromMs(work.details?.publicationTime),
      language: det.language?.name || null,
      isbn: det.isbn || null,
      isbn13: det.isbn13 || null,
      asin: det.asin || null,
      average_rating: stats.averageRating ?? null,
      ratings_count: stats.ratingsCount ?? null,
      reviews_count: stats.textReviewsCount ?? null,
      rating_distribution: dist.length === 5 ? { 5: dist[4], 4: dist[3], 3: dist[2], 2: dist[1], 1: dist[0] } : null,
      awards: (work.details?.awardsWon || []).map((a) => ({ name: a.name, category: a.category || null, year: isoFromMs(a.awardedAt)?.slice(0, 4) || null, designation: a.designation || null })),
      places: (work.details?.places || []).map((p) => p.name).filter(Boolean),
      characters: (work.details?.characters || []).map((c) => c.name).filter(Boolean),
      my_shelving: myShelving(apollo, book, work),
      url: book.webUrl,
    };
  }

  async function search({ query, limit = 10 }) {
    const r = await fetch(`/book/auto_complete?format=json&q=${encodeURIComponent(query)}`, { credentials: "include" });
    const t = await r.text();
    checkResponse(r, t, "/book/auto_complete");
    let results = JSON.parse(t).map((b) => ({
      book_id: Number(b.bookId),
      work_id: Number(b.workId) || null,
      title: b.title,
      author: b.author?.name || null,
      author_id: b.author?.id || null,
      average_rating: num(b.avgRating),
      ratings_count: b.ratingsCount ?? null,
      pages: b.numPages || null,
      cover: bigCover(b.imageUrl),
      url: b.bookUrl ? location.origin + b.bookUrl.split("?")[0] : null,
    }));
    if (results.length < limit) {
      // The autocomplete answers with ~5 matches; fill from the full search page.
      const { text } = await get(`/search?q=${encodeURIComponent(query)}&search_type=books`);
      const d = parseHtml(text);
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
          url: location.origin + a.getAttribute("href").split("?")[0],
        });
      }
    }
    return { query, results: results.slice(0, limit) };
  }

  async function isbn({ isbn }) {
    const clean = String(isbn).replace(/[^0-9Xx]/g, "");
    const r = await fetch(`/book/isbn/${clean}`, { credentials: "include" });
    const t = await r.text();
    checkResponse(r, t, "/book/isbn/" + clean);
    const id = idFrom(r.url, /\/book\/show\/(\d+)/);
    if (!id) throw new GrError("not_found", "No Goodreads book for ISBN " + clean);
    return book({ id });
  }

  async function author({ id }) {
    const { text, res } = await get(`/author/show/${encodeURIComponent(id)}`);
    const d = parseHtml(text);
    const name = txt(d.querySelector("h1.authorName span, h1.authorName, .authorName [itemprop=name]"));
    const about = d.querySelector('.aboutAuthorInfo span[id^="freeText"]:not([id^="freeTextContainer"])') || d.querySelector('.aboutAuthorInfo span[id^="freeTextContainer"]');
    const dataItems = {};
    d.querySelectorAll(".dataTitle").forEach((t) => {
      // Values are sometimes elements, sometimes bare text nodes; read until the next title.
      let s = "";
      for (let n = t.nextSibling; n && !(n.classList && n.classList.contains("dataTitle")); n = n.nextSibling) s += " " + (n.textContent || "");
      dataItems[txt(t).toLowerCase()] = s.replace(/\s+/g, " ").trim();
    });
    d.querySelectorAll(".dataTitle").forEach((t) => {
      const full = t.nextElementSibling?.querySelector('span[id^="freeText"]:not([id^="freeTextContainer"])');
      if (full) dataItems[txt(t).toLowerCase()] = txt(full);
    });
    const agg = txt(d.querySelector(".hreview-aggregate"));
    const list = (s) => (s ? [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))] : []);
    let website = null;
    d.querySelectorAll(".dataTitle").forEach((t) => {
      if (/website/i.test(txt(t))) website = t.nextElementSibling?.querySelector("a")?.href || null;
    });
    return {
      author_id: idFrom(res.url, /\/author\/show\/(\d+)/),
      name,
      about: about ? stripHtml(about.innerHTML) : null,
      born: date((String(dataItems["born"] || "").match(/[A-Z][a-z]+ \d{1,2}, \d{4}/) || [])[0]) || null,
      birthplace: (String(dataItems["born"] || "").match(/^in (.+?)(?:\s+[A-Z][a-z]+ \d{1,2}, \d{4})?$/) || [])[1] || null,
      died: date((String(dataItems["died"] || "").match(/[A-Z][a-z]+ \d{1,2}, \d{4}/) || [])[0]) || null,
      website,
      genres: list(dataItems["genre"]),
      influences: list(dataItems["influences"]),
      average_rating: num((agg.match(/Average rating:?\s*([\d.]+)/i) || [])[1]),
      ratings_count: int((agg.match(/([\d,]+) ratings/) || [])[1]),
      reviews_count: int((agg.match(/([\d,]+) reviews/) || [])[1]),
      works_count: int((agg.match(/([\d,]+) distinct works/) || [])[1]),
      photo: d.querySelector(".leftContainer img, img[itemprop=image]")?.getAttribute("src") || null,
      url: res.url,
    };
  }

  // ---------------------------------------------------------------- graphql
  const gql = { endpoint: null, key: null, candidates: [], checked: false };

  function rememberGraphql(pageProps, html) {
    if (pageProps?.apiKey) gql.key = pageProps.apiKey;
    const chunk = html.match(/\/_next\/static\/chunks\/pages\/_app-[0-9a-f]+\.js/);
    if (chunk) gql.chunk = chunk[0];
  }

  async function graphqlConfig(force = false) {
    if (gql.endpoint && gql.key && !force) return gql;
    if (!gql.chunk || !gql.key || force) {
      const { text } = await get("/book/show/3");
      rememberGraphql(nextData(text)?.props?.pageProps, text);
    }
    const js = await (await fetch(gql.chunk)).text();
    const found = [...js.matchAll(/"oidcIssuer":"([^"]*)"\},"graphql":\{"apiKey":"([^"]*)","endpoint":"(https:\/\/[a-z0-9.\-]+\.appsync-api\.[a-z0-9.\-]+\/graphql)"/g)];
    let eps = found.filter((m) => m[1] === location.origin).map((m) => m[3]);
    if (!eps.length) eps = [...js.matchAll(/https:\/\/[a-z0-9.\-]+\.appsync-api\.[a-z0-9.\-]+\/graphql/g)].map((m) => m[0]);
    eps = [...new Set(eps)];
    let sawWaf = false;
    for (const ep of eps) {
      const headers = { "content-type": "application/json", "x-api-key": gql.key };
      const tok = wafToken();
      if (tok) headers["x-aws-waf-token"] = tok;
      const r = await fetch(ep, { method: "POST", headers, body: JSON.stringify({ query: "query{getBookByLegacyId(legacyId:3){id}}" }) });
      const body = await r.text();
      if (body.includes("WAFForbidden")) sawWaf = true;
      if (r.ok && body.includes('"getBookByLegacyId":{"id"')) {
        gql.endpoint = ep;
        return gql;
      }
    }
    if (sawWaf) throw new GrError("waf", "Goodreads GraphQL blocked by WAF", "/book/show/3");
    throw new GrError("upstream", "Could not find a working Goodreads GraphQL endpoint");
  }

  async function graphql(query, variables = {}, retry = true) {
    const cfg = await graphqlConfig();
    const headers = { "content-type": "application/json", "x-api-key": cfg.key };
    const tok = wafToken();
    if (tok) headers["x-aws-waf-token"] = tok;
    const r = await fetch(cfg.endpoint, { method: "POST", headers, body: JSON.stringify({ query, variables }) });
    const j = await r.json().catch(() => ({}));
    if (JSON.stringify(j.errors || "").includes("WAFForbidden")) throw new GrError("waf", "Goodreads GraphQL blocked by WAF", "/book/show/3");
    if ((r.status === 401 || r.status === 403) && retry) {
      await graphqlConfig(true);
      return graphql(query, variables, false);
    }
    if (!j.data) throw new GrError("upstream", "GraphQL error: " + JSON.stringify(j.errors || j).slice(0, 300));
    return j.data;
  }

  async function paginate(query, field, variables, limit, pageSize = 20, paginationName = "pagination") {
    const out = [];
    let after = null;
    let total = null;
    let hasMore = false;
    while (out.length < limit) {
      const pagination = { limit: Math.min(pageSize, limit - out.length) };
      if (after) pagination.after = after;
      const conn = (await graphql(query, { ...variables, [paginationName]: pagination }))[field] || {};
      if (total == null) total = conn.totalCount ?? null;
      const edges = (conn.edges || []).filter(Boolean);
      out.push(...edges);
      const next = conn.pageInfo?.nextPageToken;
      hasMore = Boolean(next) && edges.length > 0;
      if (!hasMore || next === after) break;
      after = next;
    }
    return { edges: out.slice(0, limit), total, has_more: hasMore || (total != null && out.length < total) };
  }

  const ids = new Map();
  async function resolve(bookId) {
    const id = Number(String(bookId).match(/^\d+/)?.[0]);
    if (!id) throw new GrError("bad_request", "book_id must be a numeric Goodreads book id");
    if (ids.has(id)) return ids.get(id);
    const b = (
      await graphql(
        "query($id:Int!){getBookByLegacyId(legacyId:$id){id legacyId title work{id legacyId} primaryContributorEdge{node{id name webUrl}} bookSeries{userPosition series{id title webUrl}}}}",
        { id },
      )
    ).getBookByLegacyId;
    if (!b) throw new GrError("not_found", "No book with id " + bookId);
    ids.set(id, b);
    return b;
  }

  const bookSummary = (n, stats) => ({
    book_id: n.legacyId,
    title: n.title,
    author: n.primaryContributorEdge?.node?.name || null,
    average_rating: (stats || n.work?.stats)?.averageRating ?? null,
    ratings_count: (stats || n.work?.stats)?.ratingsCount ?? null,
    cover: n.imageUrl || null,
    url: n.webUrl || null,
  });
  const BOOK_FIELDS = "legacyId title webUrl imageUrl primaryContributorEdge{node{name}}";

  async function reviews({ bookId, limit = 20, minRating, maxRating, excludeSpoilers = false }) {
    const b = await resolve(bookId);
    const filters = { resourceType: "WORK", resourceId: b.work.id };
    if (minRating) filters.ratingMin = minRating;
    if (maxRating) filters.ratingMax = maxRating;
    const r = await paginate(
      `query($filters:BookReviewsFilterInput!,$pagination:PaginationInput){getReviews(filters:$filters,pagination:$pagination){totalCount pageInfo{nextPageToken} edges{node{id rating text spoilerStatus likeCount commentCount createdAt updatedAt creator{legacyId name webUrl textReviewsCount followersCount} shelving{webUrl shelf{name}}}}}}`,
      "getReviews",
      { filters },
      Math.min(limit, 200),
      30,
    );
    let list = r.edges.map((e) => e.node).map((n) => ({
      rating: n.rating || null,
      text: stripHtml(n.text),
      spoiler: Boolean(n.spoilerStatus),
      likes: n.likeCount ?? 0,
      comments: n.commentCount ?? 0,
      created_at: isoFromMs(n.createdAt),
      reviewer: { user_id: n.creator?.legacyId ?? null, name: n.creator?.name ?? null, reviews: n.creator?.textReviewsCount ?? null, followers: n.creator?.followersCount ?? null, url: n.creator?.webUrl ?? null },
      shelf: n.shelving?.shelf?.name || null,
      url: n.shelving?.webUrl || null,
    }));
    if (excludeSpoilers) list = list.filter((x) => !x.spoiler);
    return { book_id: b.legacyId, work_id: b.work.legacyId, title: b.title, total: r.total, has_more: r.has_more, reviews: list };
  }

  async function similar({ bookId, limit = 20 }) {
    const b = await resolve(bookId);
    const r = await paginate(
      `query($id:ID!,$pagination:PaginationInput){getSimilarBooks(id:$id,pagination:$pagination){pageInfo{nextPageToken} edges{node{${BOOK_FIELDS} work{stats{averageRating ratingsCount}}}}}}`,
      "getSimilarBooks",
      { id: b.id },
      Math.min(limit, 100),
    );
    return { book_id: b.legacyId, title: b.title, has_more: r.has_more, books: r.edges.map((e) => bookSummary(e.node)) };
  }

  async function editions({ bookId, limit = 30 }) {
    const b = await resolve(bookId);
    const r = await paginate(
      `query($id:ID!,$pagination:PaginationInput){getEditions(id:$id,pagination:$pagination){totalCount pageInfo{nextPageToken} edges{node{legacyId title webUrl imageUrl details{format publicationTime publisher isbn isbn13 asin numPages language{name}}}}}}`,
      "getEditions",
      { id: b.work.id },
      Math.min(limit, 200),
      50,
    );
    return {
      work_id: b.work.legacyId,
      title: b.title,
      total: r.total,
      has_more: r.has_more,
      editions: r.edges.map(({ node: n }) => ({
        book_id: n.legacyId,
        title: n.title,
        format: n.details?.format || null,
        published: isoFromMs(n.details?.publicationTime),
        publisher: n.details?.publisher || null,
        language: n.details?.language?.name || null,
        pages: n.details?.numPages || null,
        isbn: n.details?.isbn || null,
        isbn13: n.details?.isbn13 || null,
        asin: n.details?.asin || null,
        cover: n.imageUrl || null,
        url: n.webUrl,
      })),
    };
  }

  async function series({ bookId, seriesIndex = 0, limit = 50 }) {
    const b = await resolve(bookId);
    const s = (b.bookSeries || [])[seriesIndex];
    if (!s) return { book_id: b.legacyId, series: null, books: [], note: "This book isn't in a Goodreads series (or the index is out of range)." };
    const r = await paginate(
      `query($input:GetWorksForSeriesInput!,$pagination:PaginationInput){getWorksForSeries(getWorksForSeriesInput:$input,pagination:$pagination){pageInfo{nextPageToken} edges{seriesPlacement isPrimary node{stats{averageRating ratingsCount} bestBook{${BOOK_FIELDS}}}}}}`,
      "getWorksForSeries",
      { input: { id: s.series.id } },
      Math.min(limit, 100),
    );
    return {
      series: { id: idFrom(s.series.webUrl, /\/series\/(\d+)/), title: s.series.title, url: s.series.webUrl },
      memberships: (b.bookSeries || []).map((x) => x.series.title),
      books: r.edges.map((e) => ({ position: e.seriesPlacement || null, primary: Boolean(e.isPrimary), ...bookSummary(e.node.bestBook, e.node.stats) })),
    };
  }

  async function authorBooks({ authorId, bookId, limit = 30 }) {
    let contributorId;
    let name = null;
    if (bookId) {
      const b = await resolve(bookId);
      contributorId = b.primaryContributorEdge?.node?.id;
      name = b.primaryContributorEdge?.node?.name;
    } else {
      // Find a book of theirs on the author page, then resolve the contributor from it.
      const { text } = await get(`/author/list/${encodeURIComponent(authorId)}?per_page=5`);
      const d = parseHtml(text);
      const want = Number(String(authorId).match(/^\d+/)?.[0]);
      for (const tr of d.querySelectorAll('tr[itemtype="http://schema.org/Book"]')) {
        const bid = idFrom(tr.querySelector("a.bookTitle")?.getAttribute("href"), /\/book\/show\/(\d+)/);
        if (!bid) continue;
        const b = await resolve(bid);
        const node = b.primaryContributorEdge?.node;
        if (node && idFrom(node.webUrl, /\/author\/show\/(\d+)/) === want) {
          contributorId = node.id;
          name = node.name;
          break;
        }
      }
    }
    if (!contributorId) throw new GrError("not_found", "Could not resolve that author");
    const r = await paginate(
      `query($input:GetWorksByContributorInput!,$pagination:PaginationInput){getWorksByContributor(getWorksByContributorInput:$input,pagination:$pagination){totalCount pageInfo{nextPageToken} edges{node{stats{averageRating ratingsCount} bestBook{${BOOK_FIELDS}}}}}}`,
      "getWorksByContributor",
      { input: { id: contributorId } },
      Math.min(limit, 200),
      50,
    );
    return { author: name, total: r.total, has_more: r.has_more, books: r.edges.map((e) => bookSummary(e.node.bestBook, e.node.stats)) };
  }

  // ---------------------------------------------------------------- writes
  async function post(path, form, { xhr = true } = {}) {
    const token = await csrf();
    const body = new URLSearchParams({ authenticity_token: token, ...form });
    const headers = { "content-type": "application/x-www-form-urlencoded; charset=UTF-8", "x-csrf-token": token };
    if (xhr) {
      headers["x-requested-with"] = "XMLHttpRequest";
      headers.accept = "application/json, text/javascript, */*; q=0.01";
    }
    const r = await fetch(path, { method: "POST", credentials: "include", headers, body, redirect: "follow" });
    const t = await r.text();
    checkResponse(r, t, path);
    return { status: r.status, url: r.url, text: t };
  }

  // Read back one of my books (fast path: search my library for its row).
  async function myBook({ bookId }) {
    const id = Number(String(bookId).match(/^\d+/)?.[0]);
    const info = await book({ id });
    return { book_id: id, title: info.full_title, shelving: info.my_shelving };
  }

  async function shelve({ bookId, shelf }) {
    const id = Number(String(bookId).match(/^\d+/)?.[0]);
    await post("/shelf/add_to_shelf", { book_id: String(id), name: shelf, a: "" });
    return myBook({ bookId: id });
  }

  async function unshelve({ bookId, shelf }) {
    const id = Number(String(bookId).match(/^\d+/)?.[0]);
    await post("/shelf/add_to_shelf", { book_id: String(id), name: shelf, a: "remove" });
    return myBook({ bookId: id });
  }

  async function rate({ bookId, rating }) {
    const id = Number(String(bookId).match(/^\d+/)?.[0]);
    if (!(rating >= 0 && rating <= 5)) throw new GrError("bad_request", "rating must be 0-5 (0 clears it)");
    await post(`/review/rate/${id}?redirect_edit=true&shelf=all&stars_click=true`, { format: "json", rating: String(Math.round(rating)) });
    return myBook({ bookId: id });
  }

  async function writeReview({ bookId, text, rating, spoiler = false, dateRead }) {
    const id = Number(String(bookId).match(/^\d+/)?.[0]);
    const form = {
      utf8: "✓",
      "review[review]": text ?? "",
      "review[spoiler_flag]": spoiler ? "1" : "0",
      "review[sell_flag]": "0",
      next: "Post",
      source: "form",
    };
    if (rating != null) form["review[rating]"] = String(rating);
    if (dateRead) {
      const [y, m, d] = String(dateRead).split("-");
      Object.assign(form, { "readingSessionDatePicker[0][end][year]": y, "readingSessionDatePicker[0][end][month]": String(Number(m || 0) || ""), "readingSessionDatePicker[0][end][day]": String(Number(d || 0) || "") });
    }
    await post(`/review/update/${id}`, form, { xhr: false });
    return myBook({ bookId: id });
  }

  // ---------------------------------------------------------------- export
  async function call(name, args) {
    try {
      const fn = api[name];
      if (!fn) throw new GrError("bad_request", "Unknown operation " + name);
      return { ok: await fn(args || {}) };
    } catch (e) {
      return { error: { code: e.code || "upstream", message: String(e.message || e), path: e.path || null } };
    }
  }

  const api = { me, shelves, library, libraryAll, book, search, isbn, author, reviews, similar, editions, series, authorBooks, myBook, shelve, unshelve, rate, writeReview };
  window.__gr = { version: 9, call, api };
})();
