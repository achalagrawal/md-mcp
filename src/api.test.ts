import { test } from "node:test";
import assert from "node:assert/strict";
import { stripHighlights } from "./api.js";

test("highlight markup is removed and recorded as offsets", () => {
  const { text, offsets } = stripHighlights(
    'हर परिवार का <span class="highlight">समाधान</span> और <span class="highlight">समाधान</span> समृद्धि',
  );

  assert.equal(text, "हर परिवार का समाधान और समाधान समृद्धि");
  assert.deepEqual(offsets, [
    [13, 6],
    [23, 6],
  ]);
  // Offsets index the stripped text.
  for (const [start, length] of offsets) {
    assert.equal(text.slice(start, start + length), "समाधान");
  }
});

test("a snippet without markup is returned untouched", () => {
  const snippet = "...होना ही सर्वमानव सौभाग्य का स्वरूप होना पहचाना गया।";
  const { text, offsets } = stripHighlights(snippet);

  assert.equal(text, snippet);
  assert.deepEqual(offsets, []);
});

test("markup spanning a newline is still stripped", () => {
  const { text } = stripHighlights('a <span class="highlight">ब\nस</span> c');
  assert.equal(text, "a ब\nस c");
});
