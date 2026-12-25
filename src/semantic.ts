import {
  foldChunksIntoPassages,
  selectDiverse,
  trimToSentenceBoundaries,
  type RawChunk,
} from "./passages.js";

/**
 * Search by meaning. Pure: the caller supplies the request to the index, so the
 * same retrieval runs in Node and on Convex.
 */

/** One hit from the index, as Agentset returns it. */
export interface IndexHit {
  id: string;
  /** Closeness of the vectors. */
  score: number;
  /** The reranker's verdict, on its own scale; there only when it was asked. */
  rerankScore?: number;
  text?: string;
  metadata?: unknown;
}

export type SearchRequest = (
  query: string,
  options: { topK: number; rerank: boolean; filter?: Record<string, unknown> },
) => Promise<IndexHit[]>;

export interface SearchOptions {
  topK?: number;
  rerank?: boolean;
  page?: number;
  bookIds?: string;
}

export interface SearchPassage {
  book_id: number;
  book_title: string;
  page_no: number;
  text: string;
  score: number;
}

export interface SearchOutcome {
  passages: SearchPassage[];
  page: number;
  has_more: boolean;
  /** Chunks retrieved from the vector store before folding and selection. */
  candidates_examined: number;
  /** Books asked for that the index does not hold. */
  not_indexed: number[];
}

/**
 * Chunks fetched per requested result. Retrieval routinely returns several
 * chunks of the same page — and pages that were ingested twice — so asking for
 * exactly topK chunks yields noticeably fewer than topK distinct sources.
 * Over-fetching lets the fold-and-select pass below hand back a full topK.
 */
const OVERSAMPLE = 4;
/** Upper bound the Agentset search API accepts for topK. */
const MAX_CANDIDATES = 100;
const MIN_CANDIDATES = 20;

/** The entries of a comma-separated list, split into book ids and the rest. */
export function readBookIds(bookIds?: string): { ids: number[]; junk: string[] } {
  const entries = (bookIds ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  const isId = (id: string) => /^\d+$/.test(id);
  return {
    ids: [...new Set(entries.filter(isId).map(Number))],
    junk: entries.filter((id) => !isId(id)),
  };
}

/** Just the ids. The tools have refused anything else by the time this runs. */
export function parseBookIds(bookIds?: string): number[] {
  return readBookIds(bookIds).ids;
}

/**
 * The page a chunk came from. The full index calls it page_number (that is what
 * md-agentset writes); the first, five-book index called it page_no. Reading
 * only the old name dropped every passage of the full index without a word.
 */
export function pageOf(metadata: Record<string, unknown>): string {
  return String(metadata.page_no ?? metadata.page_number ?? "");
}

/**
 * Run a search, scoped to books if any are given.
 *
 * The full index stores book ids as numbers and the five-book one as strings.
 * Numbers find nothing in the string index, and strings are an error in the
 * number index, so numbers go first and strings only when they find nothing.
 */
export async function searchInBooks<T>(
  ids: number[],
  search: (filter?: Record<string, unknown>) => Promise<T[]>,
): Promise<T[]> {
  if (ids.length === 0) return search();
  const byNumber = await search({ book_id: { $in: ids } });
  if (byNumber.length > 0) return byNumber;
  return search({ book_id: { $in: ids.map(String) } }).catch(() => []);
}

/**
 * Which of the books asked for the index does not hold.
 *
 * An index always returns its nearest chunks, however far, so a scoped search
 * that finds nothing means the book isn't there. When only some of the books
 * turned up, the others may just have ranked low, so each is asked for alone.
 */
async function booksNotIndexed(
  ids: number[],
  found: IndexHit[],
  probe: (id: number) => Promise<IndexHit[]>,
): Promise<number[]> {
  if (found.length === 0) return ids;
  const seen = new Set(
    found.map((hit) => Number((hit.metadata as { book_id?: unknown } | undefined)?.book_id)),
  );
  const unseen = ids.filter((id) => !seen.has(id));
  const held = await Promise.all(
    // A failed probe proves nothing, and must not cost the search its results.
    unseen.map((id) => probe(id).then((hits) => hits.length > 0, () => true)),
  );
  return unseen.filter((_, i) => !held[i]);
}

/**
 * Search the knowledge base and return one passage per distinct book page.
 *
 * Retrieval over-fetches, folds every chunk of a page into a single passage,
 * and then selects across books, so `topK` distinct sources come back rather
 * than `topK` chunks that may all belong to the same passage.
 */
export async function searchPassages(
  query: string,
  options: SearchOptions,
  request: SearchRequest,
): Promise<SearchOutcome> {
  const { topK = 10, rerank = true, page = 1, bookIds } = options;
  const wanted = topK * page;
  const candidates = Math.min(
    MAX_CANDIDATES,
    Math.max(MIN_CANDIDATES, wanted * OVERSAMPLE),
  );

  const ids = parseBookIds(bookIds);
  const search = (filter?: Record<string, unknown>) =>
    request(query, { topK: candidates, rerank, ...(filter ? { filter } : {}) });
  const results = await searchInBooks(ids, search);
  const notIndexed = await booksNotIndexed(ids, results, (id) =>
    searchInBooks([id], (filter) => request(query, { topK: 1, rerank: false, filter })),
  );

  // The two scores are on different scales, so it is one or the other for all.
  const reranked = results.every((item) => item.rerankScore !== undefined);

  const chunks: RawChunk[] = results
    .map((item) => {
      const metadata = (item.metadata ?? {}) as Record<string, unknown>;
      return {
        id: item.id,
        score: reranked ? item.rerankScore! : item.score,
        text: item.text ?? "",
        bookId: String(metadata.book_id ?? ""),
        bookTitle: String(metadata.book_title ?? ""),
        pageNo: pageOf(metadata),
        sequence: Number(metadata.sequence_number ?? 0),
      };
    })
    .filter((chunk) => chunk.text.length > 0 && chunk.bookId && chunk.pageNo);

  const folded = foldChunksIntoPassages(chunks);

  // One book may legitimately dominate a topic, so the cap is a preference
  // rather than a limit: selectDiverse backfills past it when it has to.
  const maxPerBook = Math.max(2, Math.ceil(topK / 3));
  const selected = selectDiverse(folded, wanted, maxPerBook);
  const window = selected.slice((page - 1) * topK, page * topK);

  return {
    passages: window.map((passage) => ({
      book_id: passage.book_id,
      book_title: passage.book_title,
      page_no: passage.page_no,
      text: trimToSentenceBoundaries(passage.text, {
        headIsPageStart: passage.headIsPageStart,
      }),
      score: Number(passage.score.toFixed(4)),
    })),
    page,
    has_more: folded.length > page * topK,
    candidates_examined: chunks.length,
    not_indexed: notIndexed,
  };
}
