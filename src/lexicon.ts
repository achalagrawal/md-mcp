/**
 * Looking a term up in the lexicon. Pure: the caller supplies the entries, so
 * the same ranking runs in Node and on Convex.
 */

import {
  devanagariKey,
  editDistance,
  romanKey,
  romanKeyOf,
  romanSkeleton,
  sameKey,
  uninflected,
} from "./spelling.js";

export interface ParibhashaEntry {
  hindi: string;
  hinglish: string;
  pageno: number;
  paribhasha: string[];
}

export interface LookupResult {
  /** Entries returned in full, definitions included. */
  entries: ParibhashaEntry[];
  /**
   * Terms that also matched, named as "देवनागरी (hinglish)" but not expanded.
   * When nothing matched, the terms spelled most like the query.
   * Either form can be passed straight back to look the term up.
   */
  related: string[];
  /** Related terms beyond the cap, not listed. */
  related_omitted: number;
  /** For a phrase that matched nothing: the terms among its words, by name. */
  word_terms?: string[];
  /** True when the term itself was found, in this spelling or another. */
  exact: boolean;
}

export type ParibhashaData = Record<string, ParibhashaEntry>;

function normalize(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

const EXACT = 0;
/** The same term in another spelling: सम्बन्ध for संबंध, vishwas for vishvas. */
const VARIANT = 1;
/** The term in its plural or oblique form: मूल्यों for मूल्य. */
const INFLECTED = 2;
/** The same consonants with other a's between them; probably the term. */
const LOOSE = 3;
const PREFIX = 4;
const WORD = 5;
/** Too few consonants to be sure of: kamana is कामना, but kl is कला and काल. */
const SHORT_LOOSE = 6;
/** Inside a longer word, which may mean the opposite: संग्रह in असंग्रह. */
const SUBSTRING = 7;

/** Ranks past this are named in `related` and never defined. */
const LAST_DEFINED = WORD;

/** A term, or a query, in the forms it is compared by. */
interface Keyed {
  literal: string[];
  /** Spelling keys, words apart. */
  keys: string[];
  skeleton: string;
  /** For a query: the keys it may be an inflection of. */
  bases: string[];
}

const joined = (key: string) => key.replace(/ /g, "");

function keyEntry(entry: ParibhashaEntry): Keyed {
  return {
    literal: [normalize(entry.hindi), normalize(entry.hinglish)],
    keys: [devanagariKey(entry.hindi), romanKeyOf(entry.hinglish, entry.hindi)],
    skeleton: joined(romanSkeleton(entry.hinglish)),
    bases: [],
  };
}

const keyedCache = new WeakMap<
  ParibhashaData,
  Array<{ entry: ParibhashaEntry; keyed: Keyed }>
>();

function keyedEntries(data: ParibhashaData) {
  let keyed = keyedCache.get(data);
  if (!keyed) {
    keyed = Object.values(data).map((entry) => ({ entry, keyed: keyEntry(entry) }));
    keyedCache.set(data, keyed);
  }
  return keyed;
}

const isDevanagari = (term: string) => /[\u0900-\u097f]/.test(term);

function keyQuery(term: string): Keyed {
  const devanagari = isDevanagari(term);
  const key = devanagari ? devanagariKey(term) : romanKey(term);
  return {
    literal: [normalize(term)],
    keys: [key],
    skeleton: devanagari ? "" : joined(romanSkeleton(term)),
    bases: devanagari ? uninflected(key) : [],
  };
}

/** Below this a skeleton says too little to define a term by. */
const MIN_SKELETON = 4;
/** Below this it says too little even to name one. */
const MIN_SHORT_SKELETON = 3;

/** How closely an entry matches the query; lower is closer. */
function matchRank(entry: Keyed, query: Keyed): number | null {
  const [literal] = query.literal;
  const [key] = query.keys;

  if (entry.literal.includes(literal)) return EXACT;
  if (entry.keys.some((k) => sameKey(key, k))) return VARIANT;
  if (query.bases.some((base) => sameKey(base, entry.keys[0]))) return INFLECTED;
  const alike = entry.skeleton === query.skeleton;
  if (alike && query.skeleton.length >= MIN_SKELETON) return LOOSE;
  if (entry.keys.some((k) => k.startsWith(`${key} `))) return PREFIX;
  // "madhyastha jeevan" should rank above "sahjeevan" for the query "jeevan".
  if (entry.keys.some((k) => k.split(" ").includes(key))) return WORD;
  if (alike && query.skeleton.length >= MIN_SHORT_SKELETON) return SHORT_LOOSE;
  if (entry.keys.some((k) => k.includes(key))) return SUBSTRING;
  return null;
}

const MAX_NEAREST = 5;

/**
 * The terms spelled most like a word that matched nothing. Not for a phrase:
 * the caller does better looking its words up one by one, and Dhee does so only
 * when it is told of nothing here.
 */
function nearestTo(data: ParibhashaData, query: Keyed): ParibhashaEntry[] {
  const [key] = query.keys;
  if (key.includes(" ")) return [];
  // About one letter in four, so a short word has to be nearly right.
  const limit = Math.min(3, Math.floor(key.length / 4));
  if (limit === 0) return [];
  return keyedEntries(data)
    .map(({ entry, keyed }) => ({
      entry,
      distance: Math.min(...keyed.keys.map((k) => editDistance(key, joined(k), limit))),
    }))
    .filter(({ distance }) => distance <= limit)
    .sort((a, b) => a.distance - b.distance || a.entry.hindi.length - b.entry.hindi.length)
    .slice(0, MAX_NEAREST)
    .map(({ entry }) => entry);
}

/** The terms among a phrase's words, named so they can be looked up. */
function termsIn(data: ParibhashaData, phrase: string): string[] {
  const words = phrase.split(/[\s,;:।/-]+/).filter((word) => word !== "");
  if (words.length < 2) return [];
  return [
    ...new Set(
      words.flatMap((word) => lookupIn(data, word, { exactOnly: true }).entries.map(nameOf)),
    ),
  ];
}

const nameOf = (entry: ParibhashaEntry) => `${entry.hindi} (${entry.hinglish})`;

/**
 * Look a term up in the lexicon.
 *
 * Substring matching alone makes a common stem expensive: "jeevan" matches 25
 * entries — sahjeevan, jeevan chakra, madhyastha jeevan and the rest — roughly
 * 5,300 characters for one lookup. Definitions are therefore returned only for
 * the closest matches; everything else is named so the agent can drill down in
 * one more call if it wants to, at the cost of a line rather than a paragraph.
 */
export function lookupIn(
  data: ParibhashaData,
  searchTerm: string,
  { exactOnly = false, maxRelated = 25 }: { exactOnly?: boolean; maxRelated?: number } = {},
): LookupResult {
  const query = keyQuery(searchTerm);
  // Nothing but spaces or punctuation would otherwise match every term.
  if (query.keys[0] === "") {
    return { entries: [], related: [], related_omitted: 0, exact: false };
  }

  // Once a term is recognised, its relatives are found by its own key: nyaya
  // stands for nyay, and न्याय विधि is nyay vidhi.
  const terms = keyedEntries(data);
  const script = isDevanagari(searchTerm) ? 0 : 1;
  const recognised = terms.find(({ keyed }) => sameKey(query.keys[0], keyed.keys[script]));
  const relatives = recognised
    ? { ...query, keys: [recognised.keyed.keys[script]] }
    : query;

  const ranked: Array<{ entry: ParibhashaEntry; rank: number }> = [];
  for (const { entry, keyed } of terms) {
    const rank = matchRank(keyed, query) ?? matchRank(keyed, relatives);
    if (rank !== null) ranked.push({ entry, rank });
  }

  // Closest match first; among equals, the shorter (more general) term wins.
  ranked.sort((a, b) => a.rank - b.rank || a.entry.hindi.length - b.entry.hindi.length);

  // A term spelled another way is still that term, unless the spelling fits two:
  // mana could be मन or मानना, so both are returned and neither is called exact.
  const closest = ranked[0]?.rank;
  const same = ranked.filter((r) => r.rank === closest && r.rank <= INFLECTED);
  // Romanized, a final a may be there for nothing (nyaya) or stand for ा:
  // janana could be जनन, but is as likely जानना.
  const [key] = query.keys;
  const doubtful =
    closest === VARIANT &&
    !isDevanagari(searchTerm) &&
    !same.some(({ entry }) => joined(romanKeyOf(entry.hinglish, entry.hindi)) === joined(key)) &&
    ranked.some((r) => (r.rank === LOOSE || r.rank === SHORT_LOOSE) && /ा$/.test(r.entry.hindi));
  const exact = closest === EXACT || (same.length === 1 && !doubtful);

  if (exactOnly) {
    return {
      entries: exact ? same.map((r) => r.entry) : [],
      related: [],
      related_omitted: 0,
      exact,
    };
  }

  // Named, not defined: a guess at the spelling must not pass for the meaning.
  if (ranked.length === 0) {
    const words = termsIn(data, searchTerm);
    return {
      entries: [],
      related: nearestTo(data, query).map(nameOf),
      related_omitted: 0,
      ...(words.length > 0 ? { word_terms: words } : {}),
      exact: false,
    };
  }

  // With an exact hit, that entry is the answer. Without one, the single
  // closest entry is expanded so a near-miss query still returns a definition
  // rather than costing the agent another step — unless it is only a longer
  // word with this one inside, or a guess.
  const expanded =
    same.length > 0 ? same : closest <= LAST_DEFINED ? ranked.slice(0, 1) : [];

  const rest = ranked.slice(expanded.length);

  return {
    entries: expanded.map((r) => r.entry),
    related: rest
      .slice(0, maxRelated)
      .map(({ entry }) => nameOf(entry)),
    related_omitted: Math.max(0, rest.length - maxRelated),
    exact,
  };
}
