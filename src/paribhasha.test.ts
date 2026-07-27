import { test } from "node:test";
import assert from "node:assert/strict";
import { lookupWord } from "./paribhasha.js";

test("an exact hinglish match is expanded and near matches are only named", async () => {
  const result = await lookupWord("jeevan");

  assert.equal(result.exact, true);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].hinglish, "jeevan");
  assert.ok(result.related.length > 10, "related terms should still be discoverable");
  assert.ok(result.related.some((r) => r.includes("jeevan chakra")));
  // Named, not expanded.
  assert.ok(!result.related.some((r) => r.includes("प्रत्यावर्तन")));
});

test("the Devanagari form of a term resolves to the same entry", async () => {
  const hinglish = await lookupWord("jeevan");
  const hindi = await lookupWord("जीवन");

  assert.deepEqual(hindi.entries, hinglish.entries);
});

test("multi-word terms match exactly rather than through their stem", async () => {
  const result = await lookupWord("jeevan chakra");

  assert.equal(result.exact, true);
  assert.equal(result.entries[0].hinglish, "jeevan chakra");
  assert.equal(result.related.length, 0);
});

test("exact_only drops the related list", async () => {
  const result = await lookupWord("jeevan", { exactOnly: true });

  assert.equal(result.entries.length, 1);
  assert.equal(result.related.length, 0);
});

test("a near miss still returns one definition rather than nothing", async () => {
  const result = await lookupWord("jeevan mul");

  assert.equal(result.exact, false);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].hinglish, "jeevan mulya");
});

test("an unknown term returns empty rather than throwing", async () => {
  const result = await lookupWord("zzzz");

  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.related, []);
  assert.equal(result.exact, false);
});
