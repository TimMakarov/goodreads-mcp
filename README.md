# goodreads-api

An unofficial Goodreads REST API and MCP server. Goodreads stopped issuing API keys in 2020; this gives you the API back, for your own account.

It drives a real Chrome that you have signed in to Goodreads. Every request runs inside a goodreads.com tab, so it uses your session cookies and Goodreads' own bot-check token the same way the website does. Book data comes from Goodreads' embedded page JSON and its GraphQL backend, your library comes from the My Books table, and writes go through the same form endpoints the site uses.

## What you get

**Your library:** shelves with counts; every book with your rating, review text, private notes, shelves, dates started/read/added and read count. Other users' public shelves work the same way.

**Catalog:** search, ISBN lookup, full book details (description, series, genres, ISBNs, rating distribution, awards, characters, places), reader reviews with star filters, "readers also enjoyed", editions, series in reading order, author profiles and bibliographies.

**Writes:** add/move/remove shelves, rate, write or delete reviews. Every write reads the book back from Goodreads and returns the new state.

## Setup

```sh
bun install
bun run chrome     # opens a dedicated Chrome profile (~/.goodreads-api/chrome); sign in to Goodreads once
bun start          # REST + MCP on http://127.0.0.1:7310
```

Keep that Chrome running. The API opens its own background tab and leaves your other tabs alone.

## MCP

Local (stdio), e.g. Claude Code:

```sh
claude mcp add goodreads -- bun /path/to/goodreads-api/src/mcp-stdio.ts
```

Or over HTTP while `bun start` is running: `http://127.0.0.1:7310/mcp`.

Tools: `whoami`, `list_shelves`, `list_books`, `get_my_book`, `search_books`, `lookup_isbn`, `get_book`, `get_reviews`, `similar_books`, `get_editions`, `get_series`, `get_author`, `author_books`, `shelve_book`, `unshelve_book`, `rate_book`, `review_book`. Write tools are annotated as non-read-only so clients ask before calling them.

## REST

| | |
|---|---|
| `GET /v1/status` | Chrome reachable, signed in, which account |
| `GET /v1/me` | Signed-in account |
| `GET /v1/me/shelves` | Shelves and counts |
| `GET /v1/me/books?shelf=&page=&per_page=&sort=&order=&q=` | Library, 100 per page max. `all=true` fetches every page |
| `GET /v1/me/books/{book_id}` | Your shelf, rating, review for one book |
| `PUT /v1/me/books/{book_id}/shelf` `{"shelf":"read"}` | Add to shelf / change status |
| `DELETE /v1/me/books/{book_id}/shelf/{shelf}` | Remove from shelf |
| `PUT /v1/me/books/{book_id}/rating` `{"rating":4}` | Rate (`DELETE` clears) |
| `PUT /v1/me/books/{book_id}/review` `{"text":"…","rating":4,"spoiler":false,"date_read":"2026-12-01"}` | Write or replace a review (`""` removes it) |
| `GET /v1/users/{user_id}/shelves`, `/books` | Another user's public library |
| `GET /v1/books/search?q=` | Search |
| `GET /v1/books/isbn/{isbn}` | Book by ISBN |
| `GET /v1/books/{book_id}` | Book details, plus your own shelving |
| `GET /v1/books/{book_id}/reviews?limit=&min_rating=&max_rating=&exclude_spoilers=` | Reader reviews |
| `GET /v1/books/{book_id}/similar`, `/editions`, `/series?index=` | Related data |
| `GET /v1/authors/{author_id}`, `/books` | Author profile and bibliography |

Sort keys for library: `date_added`, `date_read`, `date_started`, `date_updated`, `rating`, `avg_rating`, `title`, `author`, `num_pages`, `date_pub`, `num_ratings`, `read_count`, `review`, `position`, `random`.

Errors are `{"error":{"code","message"}}` with codes `not_signed_in` (401), `forbidden` (403, private profile), `not_found` (404), `bad_request` (400), `waf` / `browser_unavailable` (503), `upstream` (502).

## Configuration

| Env | Default | |
|---|---|---|
| `PORT` | `7310` | |
| `GOODREADS_API_TOKEN` | unset | If set, every request needs `Authorization: Bearer <token>` and the server listens on all interfaces. Without it, it only listens on 127.0.0.1, because anyone who can reach it acts as your Goodreads account. |
| `GOODREADS_CDP_URL` | `http://localhost:9222` | Chrome DevTools endpoint |
| `GOODREADS_MIN_GAP_MS` | `300` | Minimum gap between Goodreads operations |

## How it holds up

- **Bot checks:** when Goodreads answers with its AWS WAF challenge, the worker tab loads that page, lets the challenge script solve itself, and retries. The fresh token is also sent to the GraphQL backend in `x-aws-waf-token`.
- **GraphQL key and endpoint** are discovered from the site's own JS bundle at runtime, so rotations heal themselves.
- **Requests are serialised and spaced out**, one at a time, like a person browsing.
- If Goodreads changes markup, the fix goes in `src/page.js`.

Unofficial and not affiliated with Goodreads or Amazon.
