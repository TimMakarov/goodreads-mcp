# goodreads-mcp

Unofficial Goodreads MCP server for your own account. Read your shelves, ratings and reviews, change them, and look up books, authors and reader reviews.

## Install

Needs Node 22+ and Chrome, Brave, Edge or Chromium.

```sh
claude mcp add goodreads -- npx -y @awesamarth/goodreads-mcp
```

Other clients: command `npx`, args `-y @awesamarth/goodreads-mcp`.

Then ask your agent anything about your Goodreads. The first time, it opens a browser window on the Goodreads sign-in page. Sign in and the window closes by itself. The login is saved in `~/.goodreads-api/` and lasts about a year.

## Tools

- Account: `login`, `logout`, `whoami`
- Your library: `list_shelves`, `list_books`, `get_my_book`
- Books: `search_books`, `lookup_isbn`, `get_book`, `get_reviews`, `similar_books`, `get_editions`, `get_series`
- Authors: `get_author`, `author_books`
- Changes: `shelve_book`, `unshelve_book`, `remove_book`, `rate_book`, `review_book`, `set_notes`, `set_dates`, `create_shelf`, `delete_shelf`

`list_books` and `list_shelves` also work on other people's public profiles.

## Limits

These come from Goodreads:

- Reading dates can be set but not cleared.
- Rating a book moves it to "read".
- Removing a book from want-to-read, currently-reading or read removes it from your library.

## REST API

`npx @awesamarth/goodreads-mcp --http` serves a REST API and an HTTP MCP endpoint on `http://127.0.0.1:7310`. `GET /` lists the endpoints. Set `GOODREADS_API_TOKEN` to require a bearer token and listen on all interfaces.

Not affiliated with Goodreads or Amazon.
