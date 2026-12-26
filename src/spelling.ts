/**
 * One key per word, however it is spelled.
 *
 * The books and the people quoting them write संबंध and सम्बन्ध, and romanize
 * विश्वास as vishvas, vishwas or vishwaas. The lexicon holds one spelling of
 * each term, so terms and queries are compared by key.
 */

const HALF_NASALS: Array<[RegExp, string]> = [
  [/ङ्(?=[कखगघ])/g, "ं"],
  [/ञ्(?=[चछजझ])/g, "ं"],
  [/ण्(?=[टठडढ])/g, "ं"],
  [/न्(?=[तथदध])/g, "ं"],
  [/म्(?=[पफबभ])/g, "ं"],
];

/** Everything that isn't a letter, a vowel sign or a digit. */
const SEPARATORS = /[^\p{L}\p{M}\p{N}]+/gu;

/**
 * Devanagari, folded the way exact search folds it (`fold` in
 * convex/lib/corpusText.ts; convex/spelling.test.ts holds the two together).
 * A colon goes too: the lexicon types it for a visarga.
 */
export function devanagariKey(term: string): string {
  let key = term
    .normalize("NFD")
    .toLowerCase()
    .replace(/[ः:़\u200c\u200d\ufeff]/g, "")
    .replace(/ँ/g, "ं");
  for (const [pattern, nasal] of HALF_NASALS) key = key.replace(pattern, nasal);
  return key.replace(SEPARATORS, " ").trim();
}

/** Shorter than this, one letter makes another word: बल and बाल, काल and कल. */
const MIN_COLLAPSED = 4;

/** Letters written more than one way, made one. */
const oneLetter = (word: string) =>
  word
    .replace(/w/g, "v")
    .replace(/x/g, "ksh")
    .replace(/ph/g, "f")
    .replace(/jn|dny/g, "gy")
    .replace(/ee/g, "i")
    .replace(/oo/g, "u");

/** jagruti, jagriti */
const oneRi = (word: string) => word.replace(/(?<=[^aeiou])ru(?=[^aeiou])/g, "ri");

/** samriddhi, samridhi; samadhaan, samadhan; ichchha, iccha */
function collapse(word: string): string {
  const collapsed = word.replace(/(c+h+)+/g, "ch").replace(/(.)\1+/g, "$1");
  return collapsed.length < MIN_COLLAPSED ? word : collapsed;
}

function romanWord(word: string): string {
  // sambandh, sanbandh
  return collapse(oneRi(oneLetter(word).replace(/m(?=[^aeiou])/g, "n")));
}

function skeletonWord(word: string): string {
  const bare = oneLetter(word).replace(/(?<=.)a/g, "");
  // Only before a labial is an m a half nasal here: with its a's gone,
  // kshamata has an mt too.
  return collapse(oneRi(bare).replace(/m(?=[bpf])/g, "n"));
}

const byWord = (term: string, key: (word: string) => string) =>
  term.toLowerCase().replace(SEPARATORS, " ").trim().split(" ").map(key).join(" ");

/** Romanized Hindi, with the common ways of writing one sound made the same. */
export function romanKey(term: string): string {
  return byWord(term, romanWord);
}

/**
 * The key of a term whose Devanagari is known, without the a's that stand for
 * no vowel: dharma is धर्म, but the a of vyavastha is the ा of व्यवस्था.
 */
export function romanKeyOf(hinglish: string, hindi: string): string {
  const words = romanKey(hinglish).split(" ");
  const written = devanagariKey(hindi).split(" ");
  return words
    .map((word, i) =>
      words.length === written.length && /[ाआ]ं?$/.test(written[i])
        ? word
        : word.replace(/(?<=..)a$/, ""),
    )
    .join(" ");
}

/** Whether a query's key is a term's, allowing it a final a: nyaya for nyay. */
export function sameKey(query: string, term: string): boolean {
  const joined = (key: string) => key.replace(/ /g, "");
  const same = (q: string, t: string) => q === t || q === `${t}a`;
  if (same(joined(query), joined(term))) return true;
  const [q, t] = [query.split(" "), term.split(" ")];
  return q.length === t.length && q.every((word, i) => same(word, t[i]));
}

/**
 * The key without its inner a's, which people put in or leave out at will
 * (chetana, chetna; kshamata, kshamta). Loose enough to confuse कर्म and क्रम,
 * so a match on it alone is a guess.
 */
export function romanSkeleton(term: string): string {
  return byWord(term, skeletonWord);
}

/** Endings of the plural and of a noun before का, में, से; longest first. */
const INFLECTIONS: Array<[RegExp, string]> = [
  [/(ियों|ियां)$/, "ि"],
  [/(ियों|ियां)$/, "ी"],
  [/(ाओं|ाएं|ायें)$/, "ा"],
  [/(ुओं|ुएं)$/, "ु"],
  [/ों$/, ""],
  [/ों$/, "ा"],
  [/ें$/, ""],
  [/े$/, "ा"],
];

/** The keys a Devanagari key may be an inflection of: मूल्य for मूल्यों. */
export function uninflected(key: string): string[] {
  return INFLECTIONS.filter(([ending]) => ending.test(key)).map(([ending, base]) =>
    key.replace(ending, base),
  );
}

/** Edits between two strings, giving up past `limit`. */
export function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row.push(
        Math.min(
          previous[j] + 1,
          row[j - 1] + 1,
          previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    if (Math.min(...row) > limit) return limit + 1;
    previous = row;
  }
  return previous[b.length];
}
