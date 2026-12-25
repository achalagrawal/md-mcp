import { test } from "node:test";
import assert from "node:assert/strict";
import { pageOf, parseBookIds, searchInBooks } from "./agentset.js";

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
