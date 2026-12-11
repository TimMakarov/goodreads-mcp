# goodreads-api

An unofficial Goodreads REST API and MCP server for your own account. Goodreads stopped issuing API keys in 2020; this gives you one back.

You sign in once in a browser. After that it talks to Goodreads directly over HTTP with your saved login. No browser stays open.

## Setup

```sh
bun install
bun run login      # opens Chrome/Brave/Edge/Chromium on the Goodreads sign-in page; it closes once you're signed in
bun start          # REST + MCP on http://127.0.0.1:7310
```

The login is saved to `~/.goodreads-api/session.json` (readable only by you) and lasts about a year. `bun run login --status` checks it, `--logout` deletes it.

No browser on the machine (e.g. a server)? Copy the `Cookie` header from a signed-in goodreads.com request in your browser's devtools and run `bun run login --cookie "<header>"`, or set `GOODREADS_COOKIE`.

## MCP

```sh
claude mcp add goodreads -- bun /path/to/goodreads-api/src/mcp-stdio.ts
```

Or over HTTP while `bun start` is running: `http://127.0.0.1:7310/mcp`.

| Read | Write |
|---|---|
| `whoami`, `list_shelves`, `list_books`, `get_my_book` | `shelve_book`, `unshelve_book`, `remove_book` |
| `search_books`, `lookup_isbn`, `get_book` | `rate_book`, `review_book`, `set_notes`, `set_dates` |
| `get_reviews`, `similar_books`, `get_editions`, `get_series` | `create_shelf`, `delete_shelf` |
| `get_author`, `author_books` | |

Write tools are marked as such, so MCP clients ask before running them.

## REST

| | |
|---|---|
| `GET /v1/status` | Is the saved login valid, and whose is it |
| `GET /v1/me` | Signed-in account |
| `GET /v1/me/shelves` | Shelves, counts, and which are exclusive |
| `POST /v1/me/shelves` `{"name"}` · `DELETE /v1/me/shelves/{name}` | Create / delete a custom shelf |
| `GET /v1/me/books?shelf=&page=&per_page=&sort=&order=&q=` | Your books with rating, review, private notes, shelves, dates, reading sessions. `all=true` fetches every page |
| `GET /v1/me/books/{book_id}` | Your state for one book |
| `PUT /v1/me/books/{book_id}/shelf` `{"shelf"}` | Shelve (exclusive shelves replace each other; others are added as tags) |
| `DELETE /v1/me/books/{book_id}/shelf/{shelf}` | Unshelve |
| `DELETE /v1/me/books/{book_id}` | Remove from library entirely |
| `PUT /v1/me/books/{book_id}/rating` `{"rating":4}` · `DELETE …/rating` | Rate / clear |
| `PUT /v1/me/books/{book_id}/review` `{"text","rating?","spoiler?"}` | Write or replace the review (`""` removes it) |
| `PUT /v1/me/books/{book_id}/notes` `{"notes"}` | Private notes (`""` clears) |
| `PUT /v1/me/books/{book_id}/dates` `{"date_started?","date_read?","reading_session_id?"}` | Reading dates |
| `GET /v1/users/{user_id}/shelves`, `/books` | Another user's public library |
| `GET /v1/books/search?q=` · `GET /v1/books/isbn/{isbn}` · `GET /v1/books/{book_id}` | Catalog |
| `GET /v1/books/{book_id}/reviews?limit=&min_rating=&max_rating=&exclude_spoilers=` | Reader reviews |
| `GET /v1/books/{book_id}/similar`, `/editions`, `/series?index=` | Related data |
| `GET /v1/authors/{author_id}`, `/books` | Author bio, counts, bibliography |

Every write reads the book back from Goodreads and returns its new state.

Errors are `{"error":{"code","message"}}`: `not_signed_in` (401), `forbidden` (403, private profile), `not_found` (404), `bad_request` (400), `rate_limited` (429), `waf` (503), `upstream` (502).

## Goodreads behaviour worth knowing

- Rating a book marks it as read.
- Removing a book from its exclusive shelf (e.g. `to-read`) removes it from your library.
- Reading dates can be set and changed but not cleared. Goodreads' web endpoints don't support clearing them; removing and re-adding the book resets them.
- Author birth/death dates aren't available: Goodreads puts its author pages behind a stricter bot check, so author data comes from its GraphQL API and the author's book list instead.

## How it works

- **Library:** the My Books table. **Book details:** the book page's embedded JSON. **Reviews, similar books, editions, series, author data:** Goodreads' own GraphQL API (key and endpoint discovered from the site's JS at runtime). **Writes:** the same form endpoints the website posts to.
- Requests are sent one at a time with a short gap.
- If Goodreads' bot check (AWS WAF) blocks a request, a headless browser opens for about two seconds, loads a public Goodreads page to get a fresh bot-check token, closes, and the request is retried. That needs a Chromium-based browser installed; without one, a blocked request fails with `waf` and works again a few minutes later.

## Configuration

| Env | Default | |
|---|---|---|
| `PORT` | `7310` | |
| `GOODREADS_API_TOKEN` | unset | If set, requests need `Authorization: Bearer <token>` and the server listens on all interfaces. Without it, it only listens on 127.0.0.1, because anyone who can reach it acts as your Goodreads account. |
| `GOODREADS_COOKIE` | unset | Use this Cookie header instead of the saved login |
| `GOODREADS_SESSION_FILE` | `~/.goodreads-api/session.json` | |
| `GOODREADS_BROWSER` | auto | Browser used for login and bot-check tokens |
| `GOODREADS_MIN_GAP_MS` | `300` | Minimum gap between requests |

## Tests

`bun test` runs live read-only checks. `GOODREADS_TEST_WRITES=1 bun test` also runs write round-trips on your account (each one is undone).

Unofficial, not affiliated with Goodreads or Amazon.
