import { searchKnowledgeBase } from "./agentset.js";
import { fetchCorpus } from "./api.js";
import { lookupWord } from "./paribhasha.js";
import type { Backend } from "./server.js";

/** The Node server's answers: books over HTTP, the rest from here. */
export const nodeBackend: Backend = {
  books: () => fetchCorpus("books"),
  toc: (args) => fetchCorpus("toc", args),
  page: (args) => fetchCorpus("page", args),
  search: ({ q, page, books }) =>
    fetchCorpus("search", { q, page, book_ids: books.join(",") || undefined }),
  lookup: lookupWord,
  semantic: searchKnowledgeBase,
};
