import { expect, test } from "vitest";
import lexicon from "../paribhasha.json";
import type { ParibhashaData } from "../src/lexicon";
import { devanagariKey } from "../src/spelling";
import { wordsOf } from "./lib/corpusText";

// corpusText.ts is a copy of dhee-app's and the lexicon runs in Node too, so
// the folding is written twice. This is what keeps the two the same.
test("the lexicon folds spellings the way exact search does", () => {
  const terms = Object.values(lexicon as ParibhashaData).map((e) => e.hindi);
  for (const term of [...terms, "सम्बन्ध", "पाँच", "दुःख", "ज़मीन", "सह-अस्तित्व"]) {
    expect(devanagariKey(term).split(" ")).toEqual(wordsOf(term.replace(/:/g, "")));
  }
});
