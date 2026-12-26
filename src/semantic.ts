import {
  completeFromPage,
  foldChunksIntoPassages,
  pageOfRanking,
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
  /** Books to keep to, by number. */
  books?: number[];
}

/** Pages' text, in the order asked for; null for a page that isn't there. */
export type PageTexts = (
  pages: Array<{ bookId: number; pageNo: number }>,
) => Promise<Array<string | null>>;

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
 * Chunks ranked by every search, whatever it asks for: the most the index
 * gives. The reranker can only raise what it is shown, and it was shown four
 * chunks per result, so asking for fewer results lost the best ones: at 24
 * chunks, 44 of the 96 passages that belonged in the top six were never seen
 * (16 questions, December 2026). One fixed pool also makes page 2 follow on
 * from page 1. It costs about 0.7 s over 20 chunks.
 */
const POOL = 100;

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
 * Every chunk of a page is folded into a single passage, and passages are then
 * picked across books, so `topK` distinct sources come back rather than `topK`
 * chunks that may all belong to the same page. Given the pages' text, passages
 * are completed from it; without, their edges are trimmed to whole sentences.
 */
export async function searchPassages(
  query: string,
  options: SearchOptions,
  request: SearchRequest,
  pageTexts?: PageTexts,
): Promise<SearchOutcome> {
  const { topK = 10, rerank = true, page = 1, books = [] } = options;

  const search = (filter?: Record<string, unknown>) =>
    request(query, { topK: POOL, rerank, ...(filter ? { filter } : {}) });
  const results = await searchInBooks(books, search);
  const notIndexed = await booksNotIndexed(books, results, (id) =>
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

  // One book may legitimately dominate a topic, so the cap is a preference
  // rather than a limit: the pick backfills past it when it has to.
  const maxPerBook = Math.max(2, Math.ceil(topK / 3));
  const { picked, more } = pageOfRanking(
    foldChunksIntoPassages(chunks),
    topK,
    page,
    maxPerBook,
  );

  // Without the pages a passage is only less complete, so the search goes on.
  const texts = await pageTexts?.(
    picked.map((passage) => ({ bookId: passage.book_id, pageNo: passage.page_no })),
  ).catch((error) => {
    console.error("Could not read the pages to complete the passages", error);
    return undefined;
  });

  return {
    passages: picked.map((passage, i) => ({
      book_id: passage.book_id,
      book_title: passage.book_title,
      page_no: passage.page_no,
      text:
        completeFromPage(passage.sources, texts?.[i] ?? "") ??
        trimToSentenceBoundaries(passage.text, {
          headIsPageStart: passage.headIsPageStart,
        }),
      score: Number(passage.score.toFixed(4)),
    })),
    page,
    has_more: more,
    candidates_examined: chunks.length,
    not_indexed: notIndexed,
  };
}
