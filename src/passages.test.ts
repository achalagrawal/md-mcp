import { test } from "node:test";
import assert from "node:assert/strict";
import {
  foldChunksIntoPassages,
  mergePageChunks,
  overlapLength,
  selectDiverse,
  trimToSentenceBoundaries,
  type Passage,
  type RawChunk,
} from "./passages.js";

function chunk(partial: Partial<RawChunk>): RawChunk {
  return {
    id: "c",
    score: 0.5,
    text: "",
    bookId: "110",
    bookTitle: "समाधानात्मक भौतिकवाद",
    pageNo: "53",
    sequence: 0,
    ...partial,
  };
}

function passage(partial: Partial<Passage>): Passage {
  return {
    book_id: 1,
    book_title: "b",
    page_no: 1,
    text: "t",
    score: 0.5,
    chunks: 1,
    headIsPageStart: true,
    ...partial,
  };
}

test("overlapLength finds the shared region between adjacent chunks", () => {
  assert.equal(
    overlapLength("कार्य व्यवहार से फल परिणाम से समाधान", "से फल परिणाम से समाधान समृद्धि"),
    22,
  );
  assert.equal(overlapLength("abc", "xyz"), 0);
  // Below the floor, so treated as coincidence rather than an overlap.
  assert.equal(overlapLength("hello wor", "wor ld"), 0);
});

test("merging stitches adjacent chunks on their overlap without repeating it", () => {
  const merged = mergePageChunks([
    chunk({ sequence: 1, text: "कार्य व्यवहार से फल परिणाम, फल परिणाम से समाधान समृद्धि" }),
    chunk({ sequence: 2, text: "फल परिणाम से समाधान समृद्धि प्रमाणित होने के अर्थ में" }),
  ]);

  assert.equal(
    merged.text,
    "कार्य व्यवहार से फल परिणाम, फल परिणाम से समाधान समृद्धि प्रमाणित होने के अर्थ में",
  );
  assert.equal(merged.chunks, 2);
});

test("merging drops chunks contained in another chunk", () => {
  const merged = mergePageChunks([
    chunk({ sequence: 0, text: "पूरा वाक्य यहाँ है और आगे भी चलता है" }),
    chunk({ sequence: 1, text: "वाक्य यहाँ है" }),
  ]);

  assert.equal(merged.text, "पूरा वाक्य यहाँ है और आगे भी चलता है");
});

test("non-adjoining chunks of one page are joined with a visible gap", () => {
  const merged = mergePageChunks([
    chunk({ sequence: 0, text: "पहला भाग यहाँ समाप्त होता है" }),
    chunk({ sequence: 4, text: "बहुत बाद का दूसरा भाग" }),
  ]);

  assert.match(merged.text, /\[…\]/);
});

test("pages ingested twice collapse into one passage", () => {
  const text = "जीवन और शरीर का सम्बन्ध";
  const passages = foldChunksIntoPassages([
    chunk({ id: "docA#1", text, score: 0.47 }),
    chunk({ id: "docB#1", text, score: 0.47 }),
  ]);

  assert.equal(passages.length, 1);
  assert.equal(passages[0].text, text);
  assert.equal(passages[0].book_id, 110);
  assert.equal(passages[0].page_no, 53);
});

test("trimming cuts a mid-word head back to the following danda", () => {
  const trimmed = trimToSentenceBoundaries(
    "रिणाम से समाधान प्रमाणित होता है। यही मानव कुल का परम वैभव है। इसे जागृत मानव परिवार के सौभाग्य के रूप में पहचानना चाहिए।",
  );

  assert.ok(trimmed.startsWith("यही मानव कुल"), trimmed);
  assert.ok(trimmed.endsWith("।"), trimmed);
});

test("trimming cuts a dangling tail back to the last sentence end", () => {
  const trimmed = trimToSentenceBoundaries(
    "यही मानव कुल का परम वैभव है। इसे जागृत मानव परिवार के सौभाग्य के रूप में पहचानना हर व्यक्ति का कर्तव्य है। विकास के क्रम में जितने भी पद देखने को मिलते है",
  );

  assert.ok(trimmed.endsWith("कर्तव्य है।"), trimmed);
});

test("trimming leaves a page-start head alone", () => {
  const text =
    "मानव परम्परा में शरीर और जीवन का सान्निध्य आवश्यक है। सहअस्तित्व वादी विधि से जीवन और शरीर का अध्ययन आवश्यक है। यह अध्ययन सहज है।";
  assert.equal(trimToSentenceBoundaries(text, { headIsPageStart: true }), text);
});

test("a sentence longer than the budget is clipped to words and marked", () => {
  // One long sentence, so honouring its boundaries would discard the passage.
  const text = `खण्ड ${"शब्द ".repeat(60)}टुकड`;
  const trimmed = trimToSentenceBoundaries(text);

  assert.ok(trimmed.length > text.length * 0.5, "content is kept");
  assert.ok(trimmed.startsWith("… "), trimmed.slice(0, 20));
  assert.ok(trimmed.endsWith(" …"), trimmed.slice(-20));
  assert.ok(!trimmed.includes("टुकड"), "the partial trailing word is dropped");
});

test("selection lets a lower-scoring book in rather than stacking one book", () => {
  const passages = [
    passage({ book_id: 142, page_no: 1, score: 0.9 }),
    passage({ book_id: 142, page_no: 2, score: 0.8 }),
    passage({ book_id: 142, page_no: 3, score: 0.7 }),
    passage({ book_id: 110, page_no: 4, score: 0.6 }),
    passage({ book_id: 142, page_no: 5, score: 0.5 }),
  ];

  // Page 3 outscores page 4 but is book 142's third hit, so it yields the slot.
  assert.deepEqual(
    selectDiverse(passages, 3, 2).map((p) => p.page_no),
    [1, 2, 4],
  );
});

test("selection backfills past the cap rather than returning short", () => {
  const passages = [
    passage({ book_id: 142, page_no: 1, score: 0.9 }),
    passage({ book_id: 142, page_no: 2, score: 0.8 }),
    passage({ book_id: 142, page_no: 3, score: 0.7 }),
    passage({ book_id: 110, page_no: 4, score: 0.6 }),
  ];

  const selected = selectDiverse(passages, 4, 2);

  assert.equal(selected.length, 4);
  // Results come back ranked by score once the set is chosen.
  assert.deepEqual(
    selected.map((p) => p.page_no),
    [1, 2, 3, 4],
  );
});

test("selection returns everything available when the corpus is thin", () => {
  const passages = [passage({ book_id: 1, page_no: 1 }), passage({ book_id: 1, page_no: 2 })];
  assert.equal(selectDiverse(passages, 6, 1).length, 2);
});
