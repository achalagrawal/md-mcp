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

test("a word found only inside another is named, never defined", async () => {
  // संग्रह would otherwise be answered with असंग्रह, its opposite.
  for (const [word, inside] of [["संग्रह", "असंग्रह"], ["ज्ञानी", "अज्ञानी"], ["jeevan mul", "जीवन मूल्य"]]) {
    const result = await lookupWord(word);
    assert.deepEqual(result.entries, [], word);
    assert.equal(result.exact, false, word);
    assert.ok(result.related.some((r) => r.startsWith(inside)), word);
  }
});

test("a plural or oblique form finds its term", async () => {
  for (const [word, term] of [["मूल्यों", "मूल्य"], ["संबंधों", "संबंध"], ["सम्बन्धों", "संबंध"], ["इच्छाओं", "इच्छा"], ["शक्तियों", "शक्ति"]]) {
    const result = await lookupWord(word, { exactOnly: true });
    assert.deepEqual(result.entries.map((e) => e.hindi), [term], word);
  }
});

test("a romanized spelling that could be another term says so", async () => {
  for (const [word, other] of [["janana", "जानना"], ["manana", "मानना"]]) {
    const result = await lookupWord(word);
    assert.equal(result.exact, false, word);
    assert.ok(result.related.some((r) => r.startsWith(other)), word);
  }
  for (const [word, term] of [["kamana", "कामना"], ["mamata", "ममता"]]) {
    assert.ok((await lookupWord(word)).related[0].startsWith(term), word);
  }
  assert.equal((await lookupWord("kshamata")).entries[0].hindi, "क्षमता");
});

test("a phrase that isn't a term names the terms in it", async () => {
  const result = await lookupWord("सार्वभौम व्यवस्था");

  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.related, []);
  assert.ok(result.word_terms?.some((t) => t.startsWith("व्यवस्था ")));
});

test("an unknown term returns empty rather than throwing", async () => {
  const result = await lookupWord("zzzz");

  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.related, []);
  assert.equal(result.exact, false);
});

test("a term is found however it is spelled", async () => {
  const spellings: Record<string, string[]> = {
    संबंध: ["सम्बन्ध", "sambandha", "sanbandh"],
    सहअस्तित्व: ["सह-अस्तित्व", "sah-astitva", "sahaastitva"],
    समाधान: ["samadhaan"],
    व्यवस्था: ["vyawastha"],
    विश्वास: ["vishwas", "vishwaas"],
    समृद्धि: ["samridhi"],
    जागृति: ["jagruti"],
    न्याय: ["nyaya"],
    धर्म: ["dharma"],
    जीवन: ["jivan"],
    इच्छा: ["iccha", "ichha"],
    ज्ञान: ["jnana"],
    योग: ["yoga"],
    "जीवन मूल्य": ["jivan moolya"],
  };
  for (const [term, queries] of Object.entries(spellings)) {
    for (const query of queries) {
      const result = await lookupWord(query, { exactOnly: true });
      assert.deepEqual(result.entries.map((e) => e.hindi), [term], query);
      assert.equal(result.exact, true, query);
    }
  }
});

test("a spelling that fits two terms returns both and calls neither exact", async () => {
  const result = await lookupWord("mana");

  assert.deepEqual(result.entries.map((e) => e.hindi), ["मन", "मानना"]);
  assert.equal(result.exact, false);
  assert.deepEqual((await lookupWord("mana", { exactOnly: true })).entries, []);
});

test("a short word is not mistaken for a term one letter away", async () => {
  // Dhee looks up the words of a message this way, Hindi and English alike.
  for (const word of ["fall", "ball", "day", "mat", "an", "kal", "maan", "baal"]) {
    const result = await lookupWord(word, { exactOnly: true });
    assert.deepEqual(result.entries, [], word);
  }
});

test("a phrase that matches nothing is left for the caller to split", async () => {
  assert.deepEqual((await lookupWord("मानव का भविष्य")).related, []);
});

test("the literal spelling beats a variant of it", async () => {
  const result = await lookupWord("man");

  assert.deepEqual(result.entries.map((e) => e.hindi), ["मन"]);
  assert.ok(result.related.some((r) => r.startsWith("मानना")));
});

test("when nothing matches, the nearest terms are named but not defined", async () => {
  const result = await lookupWord("न्याए");

  assert.deepEqual(result.entries, []);
  assert.equal(result.exact, false);
  assert.ok(result.related.includes("न्याय (nyay)"));
});

test("spaces or punctuation alone match nothing", async () => {
  assert.deepEqual((await lookupWord(" ")).related, []);
  assert.deepEqual((await lookupWord("।")).entries, []);
});

test("another spelling finds the same related terms", async () => {
  const [written, romanized] = [await lookupWord("nyay"), await lookupWord("nyaya")];

  assert.deepEqual(new Set(romanized.related), new Set(written.related));
});
