/** Typed entry points over the in-browser operations in page.js. */
import { browser, GoodreadsError } from "./browser";

type Id = number | string;
const call = <T = any>(op: string, args: Record<string, unknown> = {}) => browser.call<T>(op, args);

const SHELF_RE = /^[a-z0-9][a-z0-9_-]{0,60}$/i;
function checkShelf(shelf: string) {
  if (shelf !== "all" && !SHELF_RE.test(shelf)) throw new GoodreadsError(`Invalid shelf name: ${shelf}`, "bad_request");
}
function checkId(id: Id, what = "id") {
  if (!/^\d+/.test(String(id))) throw new GoodreadsError(`${what} must be a numeric Goodreads id`, "bad_request");
}

export const me = () => call("me");
export const shelves = (userId?: Id) => call("shelves", { userId });

export type LibraryOptions = {
  userId?: Id;
  shelf?: string;
  page?: number;
  perPage?: number;
  sort?: string;
  order?: "a" | "d";
  query?: string;
};
export function library(o: LibraryOptions = {}) {
  checkShelf(o.shelf ?? "all");
  return call("library", o);
}
export function libraryAll(o: { userId?: Id; shelf?: string; sort?: string; order?: "a" | "d"; maxBooks?: number } = {}) {
  checkShelf(o.shelf ?? "all");
  return call("libraryAll", o);
}

export const search = (query: string, limit = 10) => call("search", { query, limit });
export const isbn = (isbn: string) => {
  if (!/^[0-9Xx-]{10,17}$/.test(isbn)) throw new GoodreadsError("Invalid ISBN", "bad_request");
  return call("isbn", { isbn });
};
export const book = (id: Id) => (checkId(id, "book_id"), call("book", { id }));
export const reviews = (bookId: Id, o: { limit?: number; minRating?: number; maxRating?: number; excludeSpoilers?: boolean } = {}) =>
  (checkId(bookId, "book_id"), call("reviews", { bookId, ...o }));
export const similar = (bookId: Id, limit = 20) => (checkId(bookId, "book_id"), call("similar", { bookId, limit }));
export const editions = (bookId: Id, limit = 30) => (checkId(bookId, "book_id"), call("editions", { bookId, limit }));
export const series = (bookId: Id, seriesIndex = 0, limit = 50) => (checkId(bookId, "book_id"), call("series", { bookId, seriesIndex, limit }));
export const author = (id: Id) => (checkId(id, "author_id"), call("author", { id }));
export const authorBooks = (o: { authorId?: Id; bookId?: Id; limit?: number }) => {
  if (o.authorId == null && o.bookId == null) throw new GoodreadsError("authorId or bookId required", "bad_request");
  if (o.authorId != null) checkId(o.authorId, "author_id");
  if (o.bookId != null) checkId(o.bookId, "book_id");
  return call("authorBooks", o);
};

// ----------------------------------------------------------------- writes
export const myBook = (bookId: Id) => (checkId(bookId, "book_id"), call("myBook", { bookId }));
export function shelve(bookId: Id, shelf: string) {
  checkId(bookId, "book_id");
  checkShelf(shelf);
  return call("shelve", { bookId, shelf });
}
export function unshelve(bookId: Id, shelf: string) {
  checkId(bookId, "book_id");
  checkShelf(shelf);
  return call("unshelve", { bookId, shelf });
}
export function rate(bookId: Id, rating: number) {
  checkId(bookId, "book_id");
  if (!Number.isInteger(rating) || rating < 0 || rating > 5) throw new GoodreadsError("rating must be an integer 0-5 (0 clears)", "bad_request");
  return call("rate", { bookId, rating });
}
export function review(bookId: Id, o: { text: string; rating?: number; spoiler?: boolean; dateRead?: string }) {
  checkId(bookId, "book_id");
  if (o.rating != null && (!Number.isInteger(o.rating) || o.rating < 0 || o.rating > 5)) throw new GoodreadsError("rating must be 0-5", "bad_request");
  if (o.dateRead && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(o.dateRead)) throw new GoodreadsError("date_read must be YYYY, YYYY-MM or YYYY-MM-DD", "bad_request");
  return call("writeReview", { bookId, ...o });
}
