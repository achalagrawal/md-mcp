import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z, type ZodRawShape } from "zod";
import { bookNumber, codeOf, readBookIds } from "./books.js";
import type { LookupResult } from "./lexicon.js";
import type { SearchOptions, SearchOutcome } from "./semantic.js";

import type { McpServer as McpServerType } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * Every tool answers with the same envelope: compact JSON in a single text
 * block, `count` plus `results`, and tool-specific fields alongside. One shape
 * means one parser on the client, and compact JSON rather than pretty-printed
 * matters because each response is replayed on every later turn of the calling
 * agent's conversation.
 *
 * `structuredContent` is deliberately not set: the MCP spec has servers repeat
 * the same payload as text for compatibility, and this server's client reads
 * the text block, so declaring it would double the bytes on the wire for no
 * gain here. Adding it later is a change to this function alone.
 */
type Envelope = Record<string, unknown> & { results?: unknown[] };

interface ToolReply {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

const asText = (value: unknown) => (value == null ? undefined : String(value));

function reply(payload: Envelope): ToolReply {
  const count = payload.results?.length;
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(count === undefined ? payload : { count, ...payload }),
      },
    ],
  };
}

/** A reply from the books, already in the envelope. */
export interface CorpusReply {
  text: string;
  isError: boolean;
}

/**
 * Where the answers come from: Node over HTTP, or Convex from its own tables.
 * Books are numbers on this side; the tools turn them into codes.
 */
export interface Backend {
  books(): Promise<CorpusReply>;
  toc(args: { book_id: number }): Promise<CorpusReply>;
  page(args: { book_id: number; page_no: number }): Promise<CorpusReply>;
  search(args: { q: string; page: number; books: number[] }): Promise<CorpusReply>;
  lookup(word: string, options: { exactOnly: boolean }): Promise<LookupResult>;
  semantic(query: string, options: SearchOptions): Promise<SearchOutcome>;
}

/** One tool call, as told to `onCall` once it has been answered. */
export interface ToolCall {
  tool: string;
  query?: string;
  bookIds?: string;
  /** The reply's envelope, parsed. */
  reply: unknown;
  ok: boolean;
  ms: number;
}

/** Sent to every client on connecting. */
const INSTRUCTIONS =
  "The Madhyasth Darshan books, searchable by meaning and by exact word, with the darshan's own " +
  "definitions. A book_id is a short code for a book (MVD is मानव व्यवहार दर्शन); cite books to " +
  "people by title and page.";

/** Added by a server that keeps a log, so nobody is logged unawares. */
const LOG_NOTICE =
  " Search queries are kept for 90 days to improve the search, so phrase them around the idea and " +
  "leave out names and personal details.";

type IdOf = (book: number) => string | number;

/** The books service answers in this envelope already, but with book numbers. */
function replyFrom({ text, isError }: CorpusReply, idOf: IdOf): ToolReply {
  const envelope = JSON.parse(text) as Record<string, unknown>;
  const named = (row: Record<string, unknown>): Record<string, unknown> => ({
    ...row,
    ...(typeof row.id === "number" ? { id: idOf(row.id) } : {}),
    ...(typeof row.book_id === "number" ? { book_id: idOf(row.book_id) } : {}),
  });
  const payload = named(envelope);
  if (Array.isArray(envelope.results)) payload.results = envelope.results.map(named);
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    ...(isError ? { isError: true } : {}),
  };
}

function replyError(action: string, error: unknown): ToolReply {
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: `Failed to ${action}: ${message}` }),
      },
    ],
    isError: true,
  };
}

type BookTitles = Map<number, string>;

/** Titles by id. Empty when the list can't be had, which proves nothing. */
async function bookTitles(backend: Backend): Promise<BookTitles> {
  try {
    const { text, isError } = await backend.books();
    if (isError) return new Map();
    const { results = [] } = JSON.parse(text) as {
      results?: Array<{ id: number; title: string }>;
    };
    return new Map(results.map((book) => [book.id, book.title]));
  } catch {
    return new Map();
  }
}

const listed = (titles: BookTitles, idOf: IdOf) =>
  titles.size === 0
    ? ""
    : ` The books are: ${[...titles].map(([id, title]) => `${idOf(id)} (${title})`).join(", ")}.`;

/**
 * Refuses a book_ids that names no book. Passing over a bad id answers another
 * question than the one asked: the whole library's, or nothing at all.
 */
async function checkScope(
  backend: Backend,
  idOf: IdOf,
  bookIds?: string,
): Promise<{ books: number[]; titles: BookTitles }> {
  if (bookIds === undefined) return { books: [], titles: new Map() };
  const { books, junk } = readBookIds(bookIds);
  const titles = await bookTitles(backend);
  const unknown = titles.size === 0 ? [] : books.filter((id) => !titles.has(id)).map(String);
  const bad = [...junk, ...unknown];
  if (bad.length > 0 || books.length === 0) {
    const problem = bad.length > 0 ? `not a book: ${bad.join(", ")}` : "none was given";
    throw new Error(
      `book_ids takes ids from list_books, separated by commas; ${problem}. ` +
        `Leave it out to search every book.${listed(titles, idOf)}`,
    );
  }
  return { books, titles };
}

/** Lexicon pages look like book pages, and are what a wrong id often comes with. */
const LEXICON_PAGE =
  " If this page number came from lookup_paribhasha, it is a page of Paribhasha Sanhita, which can't be read here.";

/** Asks one book for something, and says which books there are if it isn't one. */
async function askBook(
  backend: Backend,
  idOf: IdOf,
  id: string,
  ask: (book: number) => Promise<CorpusReply>,
): Promise<CorpusReply> {
  const book = bookNumber(id);
  const answer = book === null ? null : await ask(book);
  if (answer && !answer.isError) return answer;
  const titles = await bookTitles(backend);
  if (answer && (titles.size === 0 || titles.has(book!))) return answer;
  return {
    text: JSON.stringify({
      error: `There is no book ${id}. A book_id comes from list_books or a search result.${listed(titles, idOf)}${LEXICON_PAGE}`,
    }),
    isError: true,
  };
}

function notIndexedNote(ids: number[], titles: BookTitles, idOf: IdOf): string {
  const books = ids.map((id) => (titles.has(id) ? `${idOf(id)} (${titles.get(id)})` : `${idOf(id)}`));
  return (
    `semantic_search does not cover these books yet: ${books.join(", ")}. ` +
    "This does not mean they say nothing on the subject: use lexical_search_books or get_book_page for them."
  );
}

/** The envelope with a note, when there is something to say about it. */
function withNote(
  answer: CorpusReply,
  noteOn: (envelope: { count?: number; total_matches?: number }) => string | undefined,
): CorpusReply {
  if (answer.isError) return answer;
  const envelope = JSON.parse(answer.text) as { count?: number };
  const note = noteOn(envelope);
  return note ? { ...answer, text: JSON.stringify({ ...envelope, note }) } : answer;
}

/** Two of the books have no chapter list; an empty one looks like a failure. */
const NO_TOC =
  "This book has no table of contents. Find a topic with lexical_search_books, or read on from page 1 with get_book_page.";

/** What to try when no page holds the words. */
function nothingFound(query: string): string {
  if (!/[\u0900-\u097f]/.test(query)) {
    return "The books are in Hindi, so this search needs the word in Devanagari. To ask in English or romanized Hindi, use semantic_search.";
  }
  return query.split(/\s+/).length > 3
    ? "No page holds these words together. The books may word it differently, or the sentence may run across two pages: try two or three of its rarer words, or semantic_search."
    : "No page holds these words. semantic_search finds passages on the idea however it is worded.";
}

// What a model naturally sends is taken as it is meant: a list for a
// comma-separated string, "17" for 17. The schema it is shown stays simple.
const text = (max: number) => z.string().trim().min(1).max(max);
const bookId = z.preprocess(
  (value) => (typeof value === "number" ? String(value) : value),
  z.string(),
);
const bookIds = z.preprocess(
  (value) =>
    Array.isArray(value) ? value.join(",") : typeof value === "number" ? String(value) : value,
  z.string().optional(),
);
const whole = (min?: number, max?: number) => {
  let number = z.number().int();
  if (min !== undefined) number = number.min(min);
  if (max !== undefined) number = number.max(max);
  return (fallback: number) =>
    z.preprocess(
      (value) => (typeof value === "string" && value.trim() !== "" ? Number(value) : value),
      number.optional().default(fallback),
    );
};

export function createServer(
  backend: Backend,
  {
    onCall,
    numberedBooks = false,
  }: {
    onCall?: (call: ToolCall) => Promise<void>;
    /** Give books by number, for a client that can't take codes yet. */
    numberedBooks?: boolean;
  } = {},
): McpServerType {
  const server = new McpServer(
    { name: "madhyasth-darshan", version: "2.1.0" },
    { instructions: onCall ? INSTRUCTIONS + LOG_NOTICE : INSTRUCTIONS },
  );
  const idOf: IdOf = numberedBooks ? (book) => book : codeOf;

  /** Registers a tool, reporting each call to `onCall` before it is answered. */
  const tool = <Args extends ZodRawShape>(
    name: string,
    title: string,
    description: string,
    shape: Args,
    run: (args: z.infer<z.ZodObject<Args>>) => Promise<ToolReply>,
  ) => {
    // Strict, or a misspelled argument is dropped and the call looks right.
    const inputSchema = z.object(shape).strict();
    const annotations = { title, readOnlyHint: true, openWorldHint: false };
    server.registerTool(name, { title, description, inputSchema, annotations }, (async (
      args: z.infer<z.ZodObject<Args>>,
    ) => {
      const started = Date.now();
      const answer = await run(args);
      const { query, word, book_ids, book_id } = args as Record<string, unknown>;
      await onCall?.({
        tool: name,
        query: asText(query ?? word),
        bookIds: asText(book_ids ?? book_id),
        reply: JSON.parse(answer.content[0].text),
        ok: answer.isError !== true,
        ms: Date.now() - started,
      });
      return answer;
    }) as never);
  };

  // Tool 1: list_books - Get all published books
  tool(
    "list_books",
    "List the books",
    "List every book in the Madhyasth Darshan library with its id, title, author and last page. " +
      "Call this when you need a book_id to scope a search to particular books, when the user asks " +
      "what texts exist, or to map a book title someone mentioned to its id. The list is small and " +
      "stable, so one call per conversation is enough.",
    {},
    async () => {
      try {
        return replyFrom(await backend.books(), idOf);
      } catch (error) {
        return replyError("list books", error);
      }
    },
  );

  // Tool 2: get_book_page - Get a specific page from a book
  tool(
    "get_book_page",
    "Read a page",
    "Read one full page of a book. Call this after a search when you need more than the returned " +
      "passage — the argument continuing past it, or the surrounding context of a quotation — and " +
      "to read on page by page from somewhere you already are. Take book_id and page_no straight " +
      "from a search result or from get_book_toc. Negative page numbers are front matter " +
      "(preface, contents) rather than numbered pages. next_page and previous_page are the page_no " +
      "to ask for next; null means the book ends there.",
    {
      book_id: bookId.describe("The book's id, such as 'MVD', from list_books or a search result"),
      page_no: whole()(1).describe(
        "Page number (negative numbers are front matter such as the preface; defaults to 1)",
      ),
    },
    async ({ book_id, page_no }) => {
      try {
        return replyFrom(
          await askBook(backend, idOf, book_id, (book) => backend.page({ book_id: book, page_no })),
          idOf,
        );
      } catch (error) {
        return replyError("fetch book page", error);
      }
    },
  );

  // Tool 3: get_book_toc - Get table of contents for a book
  tool(
    "get_book_toc",
    "Table of contents",
    "Get one book's chapter structure with the page each chapter starts on. Call this to find " +
      "where a topic is treated before reading pages, to answer questions about how a book is " +
      "organised, or to give a reader a route through it. For finding specific content, search " +
      "first — semantic_search lands on the passage directly.",
    {
      book_id: bookId.describe("The book's id, such as 'MVD'"),
    },
    async ({ book_id }) => {
      try {
        const answer = await askBook(backend, idOf, book_id, (book) =>
          backend.toc({ book_id: book }),
        );
        return replyFrom(
          withNote(answer, ({ count }) => (count === 0 ? NO_TOC : undefined)),
          idOf,
        );
      } catch (error) {
        return replyError("fetch table of contents", error);
      }
    },
  );

  // Tool 4: lexical_search_books - Full-text search across book content
  tool(
    "lexical_search_books",
    "Find exact words",
    "Find literal occurrences of a word or phrase across the books. Call this when the wording " +
      "itself is the point: the user names a specific term and wants to see where it appears, you " +
      "need how often or in which books a term is used, or you are tracing a quotation. Matches " +
      "characters, not meaning, so query in Devanagari — an English query will not match the Hindi " +
      "text. For a question about an idea rather than a word, use semantic_search instead. " +
      "Common spelling variants count as the same word (संबंध / सम्बन्ध). Several words match where they " +
      "occur close together, exact phrases first: phrase_matches counts the pages with the exact " +
      "phrase, total_matches adds the looser ones, which are marked near. Counts are of pages, not " +
      "occurrences, and may be incomplete where total_is_minimum is set. Returns snippets, ten per " +
      "page; scope with book_ids and walk results with page.",
    {
      query: text(500).describe("Exact word or phrase to find, in Devanagari"),
      book_ids: bookIds.describe(
        "Optional comma-separated list of book ids to search within, such as 'MVD,SB', from list_books",
      ),
      page: whole(1)(1).describe("Page of results to fetch (default: 1)"),
    },
    async ({ query, book_ids, page }) => {
      try {
        const { books } = await checkScope(backend, idOf, book_ids);
        const answer = await backend.search({ q: query, books, page });
        return replyFrom(
          withNote(answer, ({ total_matches }) =>
            total_matches === 0 ? nothingFound(query) : undefined,
          ),
          idOf,
        );
      } catch (error) {
        return replyError("search books", error);
      }
    },
  );

  // Tool 5: lookup_paribhasha - Lookup word definitions
  tool(
    "lookup_paribhasha",
    "Look up a definition",
    "Get the Madhyasth Darshan definition of a term from its paribhasha (lexicon). Call this " +
      "whenever a term of the darshan appears and its precise sense matters — before explaining it, " +
      "translating it, or reasoning from it — because these terms are defined far more narrowly than " +
      "their everyday Hindi meaning. Accepts Devanagari or romanized Hinglish, in any common " +
      "spelling. Returns the matching definition plus the names of related terms, which can be passed " +
      "straight back for a follow-up lookup. exact is false when the definition is of a similar term " +
      "rather than yours. With no results, related names terms that contain the word or are spelled " +
      "like it, and word_terms those among the words of a phrase: they are different terms, so look " +
      "one up before relying on it. English words are not in it. This is a dictionary, not a search: " +
      "use semantic_search to find where a term is discussed in the books.",
    {
      word: text(200).describe(
          "The word to lookup (can be in Hindi or Hinglish/romanized form)",
        ),
      exact_only: z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "Return only the term itself, in any spelling, omitting the list of related terms (default: false)",
        ),
    },
    async ({ word, exact_only }) => {
      try {
        const result = await backend.lookup(word, { exactOnly: exact_only });
        return reply({
          query: word,
          exact: result.exact,
          related: result.related,
          related_omitted: result.related_omitted,
          ...(result.word_terms ? { word_terms: result.word_terms } : {}),
          results: result.entries,
        });
      } catch (error) {
        return replyError("look up word", error);
      }
    },
  );

  // Tool 6: semantic_search - Semantic search in knowledge base using Agentset
  tool(
    "semantic_search",
    "Search by meaning",
    "Find passages about an idea, question or theme across the Madhyasth Darshan texts. This is " +
      "the search to reach for on a study question — what the darshan says about a concept, how it " +
      "treats a situation, where two ideas connect — including when you do not know the Hindi wording " +
      "used in the books: it matches meaning, so an English question retrieves Hindi passages. " +
      "Returns one whole-sentence passage per book page, each with book_id and page_no for citation " +
      "and for get_book_page. Use lexical_search_books instead when you need occurrences of an exact " +
      "word. Scope to particular books with book_ids, and reach further down the ranking with page. " +
      "A few compilations are not covered; a search scoped to one names it in not_searched.",
    {
      query: text(1000).describe("The question or theme to search for; English or Hindi both work"),
      topK: whole(1, 100)(10).describe(
          "How many passages to return, each from a distinct book page (1-100, defaults to 10)",
        ),
      page: whole(1)(1).describe(
          "Page through the ranking: page 2 returns the next topK passages (default: 1)",
        ),
      book_ids: bookIds.describe(
        "Optional comma-separated list of book ids to search within, such as 'MVD,SB', from list_books. " +
          "When the user names a book, give its id here: naming it in the query does not narrow the search",
      ),
      rerank: z
        .boolean()
        .optional()
        .default(true)
        .describe("Whether to rerank results by relevance (defaults to true)"),
    },
    async ({ query, topK, page, book_ids, rerank }) => {
      try {
        const { books, titles } = await checkScope(backend, idOf, book_ids);
        const outcome = await backend.semantic(query, {
          topK,
          rerank,
          page,
          books,
        });
        return reply({
          query,
          page: outcome.page,
          has_more: outcome.has_more,
          ...(outcome.not_indexed.length > 0
            ? { not_searched: notIndexedNote(outcome.not_indexed, titles, idOf) }
            : {}),
          results: outcome.passages.map((p) => ({ ...p, book_id: idOf(p.book_id) })),
        });
      } catch (error) {
        return replyError("perform semantic search", error);
      }
    },
  );

  return server;
}
