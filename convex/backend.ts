import type { FunctionReturnType } from "convex/server";
import lexicon from "../paribhasha.json";
import { lookupIn, type ParibhashaData } from "../src/lexicon";
import { type IndexHit, searchPassages } from "../src/semantic";
import type { Backend, CorpusReply } from "../src/server";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";

function reply(
  envelope: FunctionReturnType<typeof internal.corpus.books>,
): CorpusReply {
  if (envelope === null) throw new Error("the books are not loaded");
  return { text: envelope, isError: envelope.startsWith('{"error"') };
}

const INDEX_TIMEOUT_MS = 15_000;

async function searchIndex(
  query: string,
  options: { topK: number; rerank: boolean; filter?: Record<string, unknown> },
): Promise<IndexHit[]> {
  const key = process.env.AGENTSET_API_KEY;
  const namespace = process.env.AGENTSET_NAMESPACE_ID;
  if (!key || !namespace) throw new Error("the search index is not configured");
  const response = await fetch(
    `https://api.agentset.ai/v1/namespace/${namespace}/search`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, includeMetadata: true, ...options }),
      signal: AbortSignal.timeout(INDEX_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    throw new Error(`the search index answered ${response.status}`);
  }
  const body = (await response.json()) as { data?: IndexHit[] };
  return body.data ?? [];
}

/** The tools' answers, from this deployment's own tables. */
export function convexBackend(ctx: ActionCtx): Backend {
  return {
    books: async () => reply(await ctx.runQuery(internal.corpus.books, {})),
    toc: async ({ book_id }) =>
      reply(await ctx.runQuery(internal.corpus.toc, { bookId: book_id })),
    page: async ({ book_id, page_no }) =>
      reply(
        await ctx.runQuery(internal.corpus.page, {
          bookId: book_id,
          pageNo: page_no,
        }),
      ),
    search: async ({ q, page, books }) =>
      reply(
        await ctx.runQuery(internal.corpus.exactSearch, {
          query: q,
          page,
          bookIds: books.length > 0 ? books : undefined,
        }),
      ),
    lookup: async (word, options) =>
      lookupIn(lexicon as ParibhashaData, word, options),
    semantic: (query, options) => searchPassages(query, options, searchIndex, (pages) =>
        ctx.runQuery(internal.corpus.pageTexts, { pages }),
      ),
  };
}
