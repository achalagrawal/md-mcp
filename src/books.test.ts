import { test } from "node:test";
import assert from "node:assert/strict";
import { bookNumber, codeOf, readBookIds } from "./books.js";

test("a code, in either case, and the old number name the same book", () => {
  for (const id of ["MVD", "mvd", " MVD ", "138"]) assert.equal(bookNumber(id), 138, id);
  assert.equal(bookNumber("XYZ"), null);
  assert.equal(codeOf(138), "MVD");
});

test("a book without a code goes by its number, both ways", () => {
  assert.equal(codeOf(999), "999");
  assert.equal(bookNumber("999"), 999);
});

test("a list may mix codes and numbers, and junk is reported", () => {
  assert.deepEqual(readBookIds("MVD, 142, 138,"), { books: [138, 142], junk: [] });
  assert.deepEqual(readBookIds("abc, MVD"), { books: [138], junk: ["abc"] });
  assert.deepEqual(readBookIds(" , "), { books: [], junk: [] });
  assert.deepEqual(readBookIds(undefined), { books: [], junk: [] });
});

test("no two books share a code", () => {
  const known = Array.from({ length: 200 }, (_, i) => i).filter((i) => codeOf(i) !== String(i));
  assert.equal(known.length, 18);
  for (const book of known) assert.equal(bookNumber(codeOf(book)), book);
});
