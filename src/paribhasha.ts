import { readFile } from "fs/promises";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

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
   * Either form can be passed straight back to look the term up.
   */
  related: string[];
  /** Related terms beyond the cap, not listed. */
  related_omitted: number;
  /** True when a term matched the query exactly. */
  exact: boolean;
}

type ParibhashaData = Record<string, ParibhashaEntry>;

let paribhashaCache: ParibhashaData | null = null;

export async function loadParibhasha(): Promise<ParibhashaData> {
  if (paribhashaCache) {
    return paribhashaCache;
  }

  const paribhashaPath = join(__dirname, "paribhasha.json");
  const data = await readFile(paribhashaPath, "utf-8");
  paribhashaCache = JSON.parse(data) as ParibhashaData;
  return paribhashaCache;
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

const EXACT = 0;
const PREFIX = 1;
const WORD = 2;
const SUBSTRING = 3;

/** How closely an entry matches the query; lower is closer. */
function matchRank(entry: ParibhashaEntry, query: string): number | null {
  const fields = [normalize(entry.hindi), normalize(entry.hinglish)];

  if (fields.some((f) => f === query)) return EXACT;
  if (fields.some((f) => f.startsWith(`${query} `))) return PREFIX;
  // "madhyastha jeevan" should rank above "sahjeevan" for the query "jeevan".
  if (fields.some((f) => f.split(" ").includes(query))) return WORD;
  if (fields.some((f) => f.includes(query))) return SUBSTRING;
  return null;
}

/**
 * Look a term up in the lexicon.
 *
 * Substring matching alone makes a common stem expensive: "jeevan" matches 25
 * entries — sahjeevan, jeevan chakra, madhyastha jeevan and the rest — roughly
 * 5,300 characters for one lookup. Definitions are therefore returned only for
 * the closest matches; everything else is named so the agent can drill down in
 * one more call if it wants to, at the cost of a line rather than a paragraph.
 */
export async function lookupWord(
  searchTerm: string,
  { exactOnly = false, maxRelated = 25 }: { exactOnly?: boolean; maxRelated?: number } = {},
): Promise<LookupResult> {
  const data = await loadParibhasha();
  const query = normalize(searchTerm);

  const ranked: Array<{ entry: ParibhashaEntry; rank: number }> = [];
  for (const entry of Object.values(data)) {
    const rank = matchRank(entry, query);
    if (rank !== null) ranked.push({ entry, rank });
  }

  // Closest match first; among equals, the shorter (more general) term wins.
  ranked.sort((a, b) => a.rank - b.rank || a.entry.hindi.length - b.entry.hindi.length);

  const exact = ranked.length > 0 && ranked[0].rank === EXACT;

  if (exactOnly) {
    return {
      entries: ranked.filter((r) => r.rank === EXACT).map((r) => r.entry),
      related: [],
      related_omitted: 0,
      exact,
    };
  }

  // With an exact hit, that entry is the answer. Without one, the single
  // closest entry is expanded so a near-miss query still returns a definition
  // rather than costing the agent another step.
  const expanded = exact ? ranked.filter((r) => r.rank === EXACT) : ranked.slice(0, 1);

  const rest = ranked.slice(expanded.length);

  return {
    entries: expanded.map((r) => r.entry),
    related: rest
      .slice(0, maxRelated)
      .map(({ entry }) => `${entry.hindi} (${entry.hinglish})`),
    related_omitted: Math.max(0, rest.length - maxRelated),
    exact,
  };
}
