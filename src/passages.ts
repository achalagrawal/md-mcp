/**
 * Passage post-processing for semantic search.
 *
 * The knowledge base stores one Agentset document per book page, split into
 * ~1024-character chunks with overlap. Retrieval therefore returns, unchanged:
 *
 *   - byte-identical chunks from pages that were ingested more than once
 *     (same book_id/page_no, different documentId),
 *   - adjacent chunks of the same page that share their overlap region,
 *   - chunks that begin and end in the middle of a word.
 *
 * All three burn result slots or force the agent to spend a step on
 * get_book_page. This module folds retrieved chunks into one passage per
 * (book_id, page_no) and snaps the edges to sentence boundaries.
 */

export interface RawChunk {
  id: string;
  score: number;
  text: string;
  bookId: string;
  bookTitle: string;
  pageNo: string;
  sequence: number;
}

export interface Passage {
  book_id: number;
  book_title: string;
  page_no: number;
  text: string;
  score: number;
  /** How many retrieved chunks were folded into this passage. */
  chunks: number;
  /** True when the passage begins at the page's first chunk (a real boundary). */
  headIsPageStart: boolean;
  /** The chunks themselves, best first, to find the passage again on its page. */
  sources: string[];
}

/** Devanagari danda and double danda, plus Latin sentence enders. */
const sentenceEndPattern = () => /[।॥]|[.?!](?=\s|$)/g;

/** The most a passage may hold before its edges are completed. */
const MAX_CHARS = 1800;

/** Marker inserted where two chunks of a page do not actually adjoin. */
const GAP = " […] ";

export function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Length of the longest suffix of `a` that is also a prefix of `b`.
 * Used to stitch overlapping chunks without repeating the shared region.
 */
export function overlapLength(
  a: string,
  b: string,
  minLength = 12,
  maxLength = 600,
): number {
  const limit = Math.min(a.length, b.length, maxLength);
  for (let n = limit; n >= minLength; n--) {
    if (a.endsWith(b.slice(0, n))) return n;
  }
  return 0;
}

/**
 * Cut `text` back to whole sentences at both ends.
 *
 * Chunk edges land mid-word, so the leading and trailing fragments are dropped
 * rather than repaired — repairing would need the source page, which costs a
 * round trip we are trying to save. Trimming is bounded: if honouring sentence
 * boundaries would discard more than `maxTrim` characters at an edge, or shrink
 * the passage below `minKeepRatio`, we fall back to a word boundary and mark the
 * edge with an ellipsis so the agent can see the passage is clipped.
 *
 * `headIsPageStart` suppresses head trimming for the first chunk of a page: that
 * edge is a real page boundary, not an arbitrary chunk cut, so there is nothing
 * to repair and trimming would only throw away the opening sentence.
 */
export function trimToSentenceBoundaries(
  text: string,
  {
    maxTrim = 220,
    minKeepRatio = 0.5,
    headIsPageStart = false,
  }: { maxTrim?: number; minKeepRatio?: number; headIsPageStart?: boolean } = {},
): string {
  const source = normalizeWhitespace(text);
  if (source.length < 80) return source;

  const ends: number[] = [];
  const pattern = sentenceEndPattern();
  for (let m = pattern.exec(source); m !== null; m = pattern.exec(source)) {
    ends.push(m.index + m[0].length);
  }

  // Each edge is decided on its own: a passage may open on a clean sentence and
  // still end mid-word, and one unrepairable edge should not cost us the other.
  const budget = Math.min(maxTrim, source.length * (1 - minKeepRatio));

  let start = 0;
  let headClipped = false;
  if (!headIsPageStart) {
    const firstEnd = ends.find((i) => i <= budget);
    if (firstEnd !== undefined) {
      start = firstEnd;
    } else {
      // No sentence boundary within budget: settle for dropping the partial word.
      const space = source.indexOf(" ");
      if (space > 0 && space <= budget) {
        start = space + 1;
        headClipped = true;
      }
    }
  }

  let end = source.length;
  let tailClipped = false;
  const lastEnd = [...ends]
    .reverse()
    .find((i) => i > start && source.length - i <= budget);
  if (lastEnd !== undefined) {
    end = lastEnd;
  } else {
    const space = source.lastIndexOf(" ");
    if (space > start) {
      end = space;
      tailClipped = true;
    }
  }

  // An ellipsis marks an edge we could only clip to a word, so the agent can
  // see the passage is a fragment rather than a complete thought.
  let trimmed = source.slice(start, end).trim();
  if (headClipped) trimmed = `… ${trimmed}`;
  if (tailClipped) trimmed = `${trimmed} …`;
  return trimmed;
}

/**
 * Fold every chunk retrieved for one page into a single passage.
 *
 * Duplicates and chunks wholly contained in another chunk are dropped; chunks
 * that share an overlap are stitched on it; anything left is joined with a gap
 * marker so the agent is never shown two fragments as if they were continuous.
 */
export function mergePageChunks(chunks: RawChunk[], maxChars = MAX_CHARS): Passage {
  const sorted = [...chunks].sort((a, b) => a.sequence - b.sequence);

  const kept: string[] = [];
  for (const chunk of sorted) {
    const text = normalizeWhitespace(chunk.text);
    if (!text) continue;
    if (kept.some((k) => k.includes(text))) continue;
    // A later chunk may subsume an earlier one.
    for (let i = kept.length - 1; i >= 0; i--) {
      if (text.includes(kept[i])) kept.splice(i, 1);
    }
    kept.push(text);
  }

  let merged = kept[0] ?? "";
  for (const next of kept.slice(1)) {
    const overlap = overlapLength(merged, next);
    merged = overlap > 0 ? merged + next.slice(overlap) : merged + GAP + next;
  }

  const best = sorted.reduce((a, b) => (b.score > a.score ? b : a));
  const clamped = clampToBestRegion(merged, normalizeWhitespace(best.text), maxChars);

  return {
    book_id: Number(best.bookId),
    book_title: best.bookTitle,
    page_no: Number(best.pageNo),
    text: clamped.text,
    score: Math.max(...sorted.map((c) => c.score)),
    chunks: sorted.length,
    headIsPageStart: sorted[0]?.sequence === 0 && clamped.startsAtHead,
    sources: [...sorted].sort((a, b) => b.score - a.score).map((c) => c.text),
  };
}

/**
 * Keep a merged passage within `maxChars` by windowing it around the
 * highest-scoring chunk, so a page whose chunks all matched cannot spend the
 * whole response budget on its own.
 */
function clampToBestRegion(
  merged: string,
  anchor: string,
  maxChars: number,
): { text: string; startsAtHead: boolean } {
  if (merged.length <= maxChars) return { text: merged, startsAtHead: true };

  const anchorAt = merged.indexOf(anchor);
  const centre =
    anchorAt === -1 ? maxChars / 2 : anchorAt + Math.min(anchor.length, maxChars) / 2;
  const start = Math.max(0, Math.min(merged.length - maxChars, Math.round(centre - maxChars / 2)));

  return { text: merged.slice(start, start + maxChars), startsAtHead: start === 0 };
}

/**
 * Group chunks by (book_id, page_no) and merge each group.
 *
 * Grouping on book+page rather than documentId is deliberate: pages ingested
 * twice produce two documentIds holding the same text, and only a book+page key
 * collapses them.
 */
export function foldChunksIntoPassages(chunks: RawChunk[]): Passage[] {
  const groups = new Map<string, RawChunk[]>();
  for (const chunk of chunks) {
    const key = `${chunk.bookId}:${chunk.pageNo}`;
    const group = groups.get(key);
    if (group) group.push(chunk);
    else groups.set(key, [chunk]);
  }

  return [...groups.values()]
    .map((group) => mergePageChunks(group))
    .sort((a, b) => b.score - a.score);
}

/**
 * Pick `limit` passages, preferring breadth of sources.
 *
 * A first pass takes passages in score order while no book exceeds
 * `maxPerBook`; a second pass backfills from what is left. The cap therefore
 * spreads results across books when the corpus allows it, but never returns
 * fewer results than asked for — `topK` keeps meaning topK.
 */
export function selectDiverse(
  passages: Passage[],
  limit: number,
  maxPerBook: number,
): Passage[] {
  const perBook = new Map<number, number>();
  const selected: Passage[] = [];
  const deferred: Passage[] = [];

  for (const passage of passages) {
    if (selected.length >= limit) break;
    const used = perBook.get(passage.book_id) ?? 0;
    if (used >= maxPerBook) {
      deferred.push(passage);
      continue;
    }
    perBook.set(passage.book_id, used + 1);
    selected.push(passage);
  }

  for (const passage of deferred) {
    if (selected.length >= limit) break;
    selected.push(passage);
  }

  return selected.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** How far an edge may be moved out to reach the end of a sentence. */
const MAX_REACH = 400;
/** Chunks closer than this are one passage: the text between costs little. */
const MAX_BRIDGE = 200;
/** A passage shorter than this is widened: a line on its own says too little. */
const MIN_CHARS = 300;

type Span = { start: number; end: number };

const ANSWER = /^\s*उत्तर\s*[:-]/;

/**
 * The passage as it stands on its page, in whole sentences.
 *
 * A chunk begins and ends mid-sentence, and what it cuts off is often what was
 * asked for: "सुख :- …" just before a passage about सुख. With the page at hand
 * the edges are moved out to whole sentences instead of trimmed in, and "[…]"
 * is left only where text is really missing. A question in a transcript is
 * carried into its answer. Null when the chunks aren't on the page as given.
 */
export function completeFromPage(sources: string[], pageText: string): string | null {
  const page = normalizeWhitespace(pageText);
  const spans: Span[] = [];
  for (const source of sources) {
    const text = normalizeWhitespace(source);
    const start = text === "" ? -1 : page.indexOf(text);
    if (start !== -1) spans.push({ start, end: start + text.length });
  }
  if (spans.length === 0) return null;

  // Best chunk first, so what doesn't fit is what matched least.
  let regions: Span[] = [];
  for (const span of spans) {
    const merged = join([...regions, span], MAX_BRIDGE);
    const length = merged.reduce((sum, r) => sum + r.end - r.start, 0);
    if (regions.length === 0 || length <= MAX_CHARS) regions = merged;
  }

  // A closing quote or bracket belongs to the sentence it closes.
  const ends = [...page.matchAll(/[।॥]["'’”)\]]*|[.?!]["'’”)\]]*(?=\s|$)/g)].map(
    (m) => m.index + m[0].length,
  );
  regions = join(regions.map((region) => complete(page, ends, region)), 1);
  return regions
    .map(({ start, end }) => {
      const text = page.slice(start, end).trim();
      const opens = start === 0 || ends.includes(start);
      const closes = ends.includes(end);
      return `${opens ? "" : "… "}${text}${closes ? "" : " …"}`;
    })
    .join(GAP);
}

/** Spans in order, with those that touch or nearly touch made one. */
function join(spans: Span[], within: number): Span[] {
  const out: Span[] = [];
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && span.start - last.end <= within) last.end = Math.max(last.end, span.end);
    else out.push({ ...span });
  }
  return out;
}

/** A span with its edges moved out to sentence ends, or to words if too far. */
function complete(page: string, ends: number[], { start, end }: Span): Span {
  const endAfter = (from: number) => ends.find((e) => e >= from) ?? page.length;
  const startBefore = (from: number) => ends.filter((e) => e <= from).at(-1) ?? 0;

  const reach = (from: number) => {
    const to = endAfter(from);
    if (to - from <= MAX_REACH) return to;
    const space = page.indexOf(" ", from);
    return space === -1 ? page.length : space;
  };

  // A chunk may start with the space, or the stray mark, after a sentence.
  const back = startBefore(start);
  start = start - back <= MAX_REACH ? back : page.lastIndexOf(" ", start) + 1;
  end = reach(end);
  if (ANSWER.test(page.slice(end))) end = reach(Math.min(page.length, end + MAX_REACH));

  // Forward first: what follows a line usually explains it.
  while (end - start < MIN_CHARS && end < page.length) {
    const next = reach(end + 1);
    if (next - end > MAX_REACH) break;
    end = next;
  }
  while (end - start < MIN_CHARS && start > 0) {
    const previous = startBefore(start - 1);
    if (start - previous > MAX_REACH) break;
    start = previous;
  }
  return { start, end };
}

/**
 * One page of the ranking, `size` passages long.
 *
 * Each page is picked from what the pages before it left over, so walking
 * through them neither repeats a passage nor passes one by.
 */
export function pageOfRanking(
  passages: Passage[],
  size: number,
  page: number,
  maxPerBook: number,
): { picked: Passage[]; more: boolean } {
  let left = passages;
  let picked: Passage[] = [];
  for (let i = 0; i < page; i++) {
    picked = selectDiverse(left, size, maxPerBook);
    const taken = new Set(picked);
    left = left.filter((passage) => !taken.has(passage));
  }
  return { picked, more: left.length > 0 };
}
