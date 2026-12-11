# goodreads-api

Unofficial Goodreads API and MCP server for your own account. Read your shelves, ratings and reviews, change them, and look up books, authors and reader reviews.

## Setup

Needs [Bun](https://bun.sh) and Chrome, Brave, Edge or Chromium.

```sh
bun install
bun run login   # sign in to Goodreads in the window that opens; it closes when you're done
```

The login is saved to `~/.goodreads-api/session.json` and lasts about a year. `bun run login --status` checks it, `bun run login --logout` removes it.

On a machine without a browser, copy the `Cookie` header from any goodreads.com request in your browser's dev tools and run `bun run login --cookie "<header>"`.

## MCP

```sh
claude mcp add goodreads -- bun /path/to/goodreads-api/src/mcp-stdio.ts
```

Tools:

- Your library: `whoami`, `list_shelves`, `list_books`, `get_my_book`
- Books: `search_books`, `lookup_isbn`, `get_book`, `get_reviews`, `similar_books`, `get_editions`, `get_series`
- Authors: `get_author`, `author_books`
- Changes: `shelve_book`, `unshelve_book`, `remove_book`, `rate_book`, `review_book`, `set_notes`, `set_dates`, `create_shelf`, `delete_shelf`

`list_books` and `list_shelves` also take another user's id for public profiles.

## REST

`bun start` serves the API and an HTTP MCP endpoint (`/mcp`) on `http://127.0.0.1:7310`.

| Endpoint | |
|---|---|
| `GET /v1/me` | Signed-in account |
| `GET /v1/me/shelves` | Shelves and book counts |
| `POST /v1/me/shelves` `{"name"}`, `DELETE /v1/me/shelves/{name}` | Create or delete a shelf |
| `GET /v1/me/books?shelf=&sort=&order=&q=&page=&per_page=` | Your books. `all=true` returns every page |
| `GET /v1/me/books/{book_id}` | Your shelf, rating, review, notes and dates for one book |
| `PUT /v1/me/books/{book_id}/shelf` `{"shelf"}` | Add to a shelf |
| `DELETE /v1/me/books/{book_id}/shelf/{shelf}` | Remove from a shelf |
| `DELETE /v1/me/books/{book_id}` | Remove from your library |
| `PUT /v1/me/books/{book_id}/rating` `{"rating"}` | Rate 1–5. `DELETE` clears |
| `PUT /v1/me/books/{book_id}/review` `{"text", "rating", "spoiler"}` | Write a review. Empty text deletes it |
| `PUT /v1/me/books/{book_id}/notes` `{"notes"}` | Private notes |
| `PUT /v1/me/books/{book_id}/dates` `{"date_started", "date_read"}` | Reading dates |
| `GET /v1/users/{user_id}/shelves`, `/books` | Someone else's public library |
| `GET /v1/books/search?q=` | Search |
| `GET /v1/books/isbn/{isbn}` | Book by ISBN |
| `GET /v1/books/{book_id}` | Book details |
| `GET /v1/books/{book_id}/reviews?min_rating=&max_rating=&limit=` | Reader reviews |
| `GET /v1/books/{book_id}/similar`, `/editions`, `/series` | Related books |
| `GET /v1/authors/{author_id}`, `/books` | Author and their books |

Changes return the book's state as read back from Goodreads.

Without `GOODREADS_API_TOKEN` the server only listens on localhost. Set it to require `Authorization: Bearer <token>` and listen on all interfaces.

## Limits

These come from Goodreads, not this tool:

- Reading dates can be set but not cleared.
- Rating a book moves it to "read".
- Removing a book from want-to-read, currently-reading or read removes it from your library.
- Author pages don't include birth or death dates.

Goodreads sometimes blocks requests with a bot check. When that happens, a headless browser opens for a couple of seconds to get a new token and the request is retried.

## Tests

```sh
bun test                          # read-only
GOODREADS_TEST_WRITES=1 bun test  # also changes your account, then undoes it
```

Not affiliated with Goodreads or Amazon.
