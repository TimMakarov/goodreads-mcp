// Live read-only checks against Goodreads. Needs a saved login (`bun run login`).
import { expect, test } from "bun:test";
import * as gr from "../src/goodreads";

const T = 60_000;
test("me", async () => expect((await gr.me()).id).toBeGreaterThan(0), T);
test("shelves", async () => expect((await gr.shelves()).shelves.map((s: any) => s.name)).toContain("read"), T);
test("library row shape", async () => {
  const r = await gr.library({ perPage: 5 });
  expect(r.total).toBeGreaterThanOrEqual(r.books.length);
  for (const b of r.books) expect(b.book_id).toBeGreaterThan(0);
}, T);
test("public user library + ratings", async () => {
  const r = await gr.library({ userId: 1, shelf: "read", perPage: 5, sort: "rating" });
  expect(r.total).toBeGreaterThan(100);
  expect(r.books[0].rating).toBe(5);
  expect(r.books[0].shelves).toEqual(["read"]);
  expect(r.books.some((b: any) => b.date_read)).toBe(true);
  expect(r.books.every((b: any) => b.private_notes === null)).toBe(true);
}, T);
test("search", async () => expect((await gr.search("project hail mary", 5)).results[0].book_id).toBe(54493401), T);
test("isbn", async () => expect((await gr.isbn("9780593135204")).title).toBe("Project Hail Mary"), T);
test("book", async () => {
  const b = await gr.book(3);
  expect(b.series[0].title).toBe("Harry Potter");
  expect(b.rating_distribution!["5"]).toBeGreaterThan(1_000_000);
}, T);
test("reviews filter", async () => {
  const r = await gr.reviews(54493401, { limit: 3, maxRating: 1 });
  expect(r.reviews.length).toBe(3);
  for (const x of r.reviews) expect(x.rating).toBe(1);
}, T);
test("similar", async () => expect((await gr.similar(54493401, 3)).books.length).toBe(3), T);
test("editions", async () => expect((await gr.editions(54493401, 3)).total).toBeGreaterThan(50), T);
test("series order", async () => {
  const s = await gr.series(68428, 0, 3);
  expect(s.books.map((b: any) => b.position)).toEqual(["1", "2", "3"]);
}, T);
test("author", async () => {
  const a = await gr.author(1077326);
  expect(a.name).toBe("J.K. Rowling");
  expect(a.works_count).toBeGreaterThan(100);
  expect(a.about).toContain("Rowling");
}, T);
test("author books", async () => expect((await gr.authorBooks({ authorId: 6540057, limit: 3 })).books[0].title).toBe("Project Hail Mary"), T);
test("exclusive shelves", async () => {
  const s = (await gr.shelves()).shelves;
  expect(s.find((x: any) => x.name === "read")?.exclusive).toBe(true);
}, T);
test("unknown user", async () => expect(gr.shelves(999999999999)).rejects.toMatchObject({ code: "not_found" }), T);
