import { searchKnowledgeBase } from "./agentset.js";
import { fetchCorpus } from "./api.js";
import { lookupWord } from "./paribhasha.js";
import type { Backend } from "./server.js";

/** The Node server's answers: books over HTTP, the rest from here. */
export const nodeBackend: Backend = {
  books: () => fetchCorpus("books"),
  toc: (args) => fetchCorpus("toc", args),
  page: (args) => fetchCorpus("page", args),
  search: (args) => fetchCorpus("search", args),
  lookup: lookupWord,
  semantic: searchKnowledgeBase,
};
