import { test } from "node:test";
import assert from "node:assert/strict";
import {
  pageOf,
  parseBookIds,
  readBookIds,
  searchInBooks,
  searchPassages,
  type IndexHit,
} from "./semantic.js";

test("the page is read under either index's name for it", () => {
  assert.equal(pageOf({ page_no: "63" }), "63");
  assert.equal(pageOf({ page_number: 63 }), "63");
  assert.equal(pageOf({ book_id: 138 }), "");
});

test("book ids come out as numbers, and junk is ignored", () => {
  assert.deepEqual(parseBookIds("138, 142,"), [138, 142]);
  assert.deepEqual(parseBookIds("MVD,138"), [138]);
  assert.deepEqual(parseBookIds(undefined), []);
});

const idsOf = (filter?: Record<string, unknown>) =>
  (filter?.book_id as { $in: unknown[] } | undefined)?.$in;

test("scoping works whether an index holds ids as numbers or strings", async () => {
  const numbers = async (filter?: Record<string, unknown>) => {
    if (typeof idsOf(filter)?.[0] === "string") throw new Error("500");
    return idsOf(filter)?.includes(138) ? ["hit"] : [];
  };
  const strings = async (filter?: Record<string, unknown>) =>
    idsOf(filter)?.includes("138") ? ["hit"] : [];

  assert.deepEqual(await searchInBooks([138], numbers), ["hit"]);
  assert.deepEqual(await searchInBooks([138], strings), ["hit"]);
  // A book neither holds is an empty answer, not a failure.
  assert.deepEqual(await searchInBooks([999], numbers), []);
});

test("a failed search is still reported as one", async () => {
  await assert.rejects(
    searchInBooks([138], async () => {
      throw new Error("index is down");
    }),
    /index is down/,
  );
});

test("what isn't a book id is reported, not dropped", () => {
  assert.deepEqual(readBookIds("abc, 138, 138"), { ids: [138], junk: ["abc"] });
  assert.deepEqual(readBookIds(" , "), { ids: [], junk: [] });
});

const hit = (book: number, page: number, score: number, rerankScore?: number): IndexHit => ({
  id: `${book}:${page}`,
  score,
  rerankScore,
  text: `पृष्ठ ${page}।`,
  metadata: { book_id: book, book_title: "किताब", page_number: page },
});
const pages = (outcome: { passages: Array<{ page_no: number }> }) =>
  outcome.passages.map((p) => p.page_no);

test("the reranker's order is the one returned", async () => {
  const hits = [hit(138, 1, 0.9, 0.1), hit(138, 2, 0.5, 0.8)];
  const outcome = await searchPassages("q", {}, async () => hits);

  assert.deepEqual(pages(outcome), [2, 1]);
  assert.equal(outcome.passages[0].score, 0.8);
});

test("scores of two kinds are never mixed", async () => {
  const hits = [hit(138, 1, 0.5), hit(138, 2, 0.4, 0.99)];

  assert.deepEqual(pages(await searchPassages("q", {}, async () => hits)), [1, 2]);
});

/** An index holding `held`, which ranks only the pages of `ranked`. */
const index =
  (held: number[], ranked = held) =>
  async (_: string, { topK, filter }: { topK: number; filter?: Record<string, unknown> }) => {
    const ids = idsOf(filter) as number[];
    const books = topK === 1 ? held : ranked;
    return books.filter((id) => ids.includes(id)).map((id) => hit(id, 1, 0.5));
  };

test("books the index lacks are named, and low-ranking ones are not", async () => {
  const missing = async (bookIds: string, request: ReturnType<typeof index>) =>
    (await searchPassages("q", { bookIds }, request)).not_indexed;

  assert.deepEqual(await missing("150", index([138])), [150]);
  assert.deepEqual(await missing("138,150", index([138])), [150]);
  assert.deepEqual(await missing("138,142", index([138, 142], [138])), []);
});

test("a failed check for a missing book does not lose the results", async () => {
  const outcome = await searchPassages("q", { bookIds: "138,142" }, async (_, { topK }) => {
    if (topK === 1) throw new Error("index is down");
    return [hit(138, 1, 0.5)];
  });

  assert.deepEqual(pages(outcome), [1]);
  assert.deepEqual(outcome.not_indexed, []);
});
