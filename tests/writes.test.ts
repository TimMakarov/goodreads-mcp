// Write round-trips on the signed-in account. Opt-in: GOODREADS_TEST_WRITES=1 bun test
// Uses Project Hail Mary (54493401), which must not already be in the library; every step is undone.
import { expect, test } from "bun:test";
import * as gr from "../src/goodreads";

const run = process.env.GOODREADS_TEST_WRITES === "1" ? test : test.skip;
const B = 54493401;
const T = 120_000;

run("full write cycle", async () => {
  expect((await gr.myBook(B)).state).toBeNull();
  try {
    expect((await gr.shelve(B, "to-read")).state?.shelves).toEqual(["to-read"]);
    expect((await gr.shelve(B, "currently-reading")).state?.shelves).toEqual(["currently-reading"]);
    expect((await gr.rate(B, 4)).state?.rating).toBe(4);
    const r = await gr.review(B, { text: "api write test", spoiler: true });
    expect(r.state?.review).toContain("api write test");
    expect((await gr.setNotes(B, "api note")).state?.private_notes).toBe("api note");
    const d = await gr.setDates(B, { started: "2026-01-02", read: "2026-01-20" });
    expect([d.state?.date_started, d.state?.date_read]).toEqual(["2026-01-02", "2026-01-20"]);
    await gr.createShelf("api-write-test");
    expect((await gr.shelve(B, "api-write-test")).state?.shelves).toContain("api-write-test");
    expect((await gr.unshelve(B, "api-write-test")).state?.shelves).not.toContain("api-write-test");
    expect((await gr.setNotes(B, "")).state?.private_notes).toBeNull();
    expect((await gr.review(B, { text: "" })).state?.review).toBeNull();
    expect((await gr.rate(B, 0)).state?.rating).toBeNull();
  } finally {
    await gr.deleteShelf("api-write-test").catch(() => {});
    await gr.removeBook(B);
  }
  expect((await gr.myBook(B)).state).toBeNull();
}, T);
