import { Agentset } from "agentset";
import nodeFetch from "node-fetch";
import { getAgentsetConfig } from "./config.js";
import {
  foldChunksIntoPassages,
  selectDiverse,
  trimToSentenceBoundaries,
  type RawChunk,
} from "./passages.js";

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

let agentsetInstance: Agentset | null = null;
let namespaceId: string | null = null;
let tenantId: string | undefined = undefined;

/**
 * Initialize Agentset client with configuration
 */
function initializeAgentset(): void {
  if (agentsetInstance) {
    return;
  }

  const config = getAgentsetConfig();

  agentsetInstance = new Agentset({
    apiKey: config.apiKey,
    fetcher: (url, init) => {
      return nodeFetch(
        typeof url === "string"
          ? url
          : url instanceof URL
            ? url.toString()
            : url.url,
        init as any,
      ) as unknown as Promise<Response>;
    },
  });

  namespaceId = config.namespaceId;
  tenantId = config.tenantId;
}

/** Book ids from a comma-separated list; anything that isn't one is ignored. */
export function parseBookIds(bookIds?: string): number[] {
  return (bookIds ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => /^\d+$/.test(id))
    .map(Number);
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
 * Search the knowledge base and return one passage per distinct book page.
 *
 * Retrieval over-fetches, folds every chunk of a page into a single passage,
 * and then selects across books, so `topK` distinct sources come back rather
 * than `topK` chunks that may all belong to the same passage.
 */
export async function searchKnowledgeBase(
  query: string,
  options: SearchOptions = {},
): Promise<SearchOutcome> {
  initializeAgentset();

  if (!agentsetInstance || !namespaceId) {
    throw new Error("Agentset client not initialized");
  }

  const { topK = 10, rerank = true, page = 1, bookIds } = options;
  const wanted = topK * page;
  const candidates = Math.min(
    MAX_CANDIDATES,
    Math.max(MIN_CANDIDATES, wanted * OVERSAMPLE),
  );

  const ids = parseBookIds(bookIds);
  const namespace = agentsetInstance.namespace(namespaceId);
  const search = (filter?: Record<string, unknown>) =>
    namespace.search(
      query,
      { topK: candidates, rerank, ...(filter ? { filter } : {}) },
      tenantId ? { tenantId } : undefined,
    );
  const results = await searchInBooks(ids, search);

  const chunks: RawChunk[] = results
    .map((item) => {
      const metadata = (item.metadata ?? {}) as Record<string, unknown>;
      return {
        id: item.id,
        score: item.score,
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
  };
}
