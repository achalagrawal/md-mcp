import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z, type ZodRawShape } from "zod";
import type { LookupResult } from "./lexicon.js";
import { readBookIds, type SearchOptions, type SearchOutcome } from "./semantic.js";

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

/** Where the answers come from: Node over HTTP, or Convex from its own tables. */
export interface Backend {
  books(): Promise<CorpusReply>;
  toc(args: { book_id: number }): Promise<CorpusReply>;
  page(args: { book_id: number; page_no: number }): Promise<CorpusReply>;
  search(args: { q: string; page: number; book_ids?: string }): Promise<CorpusReply>;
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

/** Sent to clients of a server that keeps a log, so nobody is logged unawares. */
const INSTRUCTIONS =
  "The Madhyasth Darshan books, searchable by meaning and by exact word, with the darshan's own " +
  "definitions. Search queries are kept for 90 days to improve the search, so phrase them around the " +
  "idea and leave out names and personal details.";

/** The books service already answers in this envelope, so it goes out as is. */
function replyFrom({ text, isError }: CorpusReply): ToolReply {
  return {
    content: [{ type: "text" as const, text }],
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

/**
 * Refuses a book_ids that names no book. Passing over a bad id answers another
 * question than the one asked: the whole library's, or nothing at all.
 */
async function checkScope(backend: Backend, bookIds?: string): Promise<BookTitles> {
  const { ids, junk } = readBookIds(bookIds);
  if (ids.length === 0 && junk.length === 0) return new Map();
  const titles = await bookTitles(backend);
  const unknown = titles.size === 0 ? [] : ids.filter((id) => !titles.has(id)).map(String);
  const bad = [...junk, ...unknown];
  if (bad.length > 0) {
    const books = [...titles].map(([id, title]) => `${id} (${title})`).join(", ");
    throw new Error(
      `book_ids takes ids from list_books, separated by commas; not a book: ${bad.join(", ")}.` +
        (books ? ` The books are: ${books}.` : ""),
    );
  }
  return titles;
}

function notIndexedNote(ids: number[], titles: BookTitles): string {
  const books = ids.map((id) => (titles.has(id) ? `${id} (${titles.get(id)})` : `${id}`));
  return (
    `semantic_search does not cover these books yet: ${books.join(", ")}. ` +
    "This does not mean they say nothing on the subject: use lexical_search_books or get_book_page for them."
  );
}

/** Two of the books have no chapter list; an empty one looks like a failure. */
function withTocNote(answer: CorpusReply): CorpusReply {
  if (answer.isError) return answer;
  const envelope = JSON.parse(answer.text) as { count?: number };
  if (envelope.count !== 0) return answer;
  const note =
    "This book has no table of contents. Find a topic with lexical_search_books, or read on from page 1 with get_book_page.";
  return { ...answer, text: JSON.stringify({ ...envelope, note }) };
}

export function createServer(
  backend: Backend,
  { onCall }: { onCall?: (call: ToolCall) => Promise<void> } = {},
): McpServerType {
  const server = new McpServer(
    { name: "madhyasth-darshan", version: "2.0.0" },
    onCall ? { instructions: INSTRUCTIONS } : {},
  );

  /** Registers a tool, reporting each call to `onCall` before it is answered. */
  const tool = <Args extends ZodRawShape>(
    name: string,
    description: string,
    shape: Args,
    run: (args: z.infer<z.ZodObject<Args>>) => Promise<ToolReply>,
  ) => {
    server.registerTool(name, { description, inputSchema: shape }, (async (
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
    "List every book in the Madhyasth Darshan library with its id, title, author and page count. " +
      "Call this when you need a book_id to scope a search to particular books, when the user asks " +
      "what texts exist, or to map a book title someone mentioned to its id. The list is small and " +
      "stable, so one call per conversation is enough.",
    {},
    async () => {
      try {
        return replyFrom(await backend.books());
      } catch (error) {
        return replyError("list books", error);
      }
    },
  );

  // Tool 2: get_book_page - Get a specific page from a book
  tool(
    "get_book_page",
    "Read one full page of a book. Call this after a search when you need more than the returned " +
      "passage — the argument continuing past it, or the surrounding context of a quotation — and " +
      "to read on page by page from somewhere you already are. Take book_id and page_no straight " +
      "from a search result or from get_book_toc. Negative page numbers are front matter " +
      "(preface, contents) rather than numbered pages.",
    {
      book_id: z.number().describe("The ID of the book, from list_books or a search result."),
      page_no: z
        .number()
        .optional()
        .default(1)
        .describe(
          "Page number (negative numbers are front matter such as the preface; defaults to 1)",
        ),
    },
    async ({ book_id, page_no }) => {
      try {
        return replyFrom(await backend.page({ book_id, page_no }));
      } catch (error) {
        return replyError("fetch book page", error);
      }
    },
  );

  // Tool 3: get_book_toc - Get table of contents for a book
  tool(
    "get_book_toc",
    "Get one book's chapter structure with the page each chapter starts on. Call this to find " +
      "where a topic is treated before reading pages, to answer questions about how a book is " +
      "organised, or to give a reader a route through it. For finding specific content, search " +
      "first — semantic_search lands on the passage directly.",
    {
      book_id: z.number().describe("The ID of the book"),
    },
    async ({ book_id }) => {
      try {
        return replyFrom(withTocNote(await backend.toc({ book_id })));
      } catch (error) {
        return replyError("fetch table of contents", error);
      }
    },
  );

  // Tool 4: lexical_search_books - Full-text search across book content
  tool(
    "lexical_search_books",
    "Find literal occurrences of a word or phrase across the books. Call this when the wording " +
      "itself is the point: the user names a specific term and wants to see where it appears, you " +
      "need how often or in which books a term is used, or you are tracing a quotation. Matches " +
      "characters, not meaning, so query in Devanagari — an English query will not match the Hindi " +
      "text. For a question about an idea rather than a word, use semantic_search instead. " +
      "Common spelling variants count as the same word (संबंध / सम्बन्ध). Several words match where they " +
      "occur close together, exact phrases first. Returns snippets, ten per page; scope with book_ids " +
      "and walk results with page. total_is_minimum marks a word too common to count in full.",
    {
      query: z.string().max(500).describe("Exact word or phrase to find, in Devanagari"),
      book_ids: z
        .string()
        .optional()
        .describe(
          "Optional comma-separated list of book IDs to search within (e.g., '1,2,3'), from list_books",
        ),
      page: z
        .number()
        .int()
        .min(1)
        .optional()
        .default(1)
        .describe("Page number to fetch (default: 1)"),
    },
    async ({ query, book_ids, page }) => {
      try {
        await checkScope(backend, book_ids);
        return replyFrom(await backend.search({ q: query, book_ids, page }));
      } catch (error) {
        return replyError("search books", error);
      }
    },
  );

  // Tool 5: lookup_paribhasha - Lookup word definitions
  tool(
    "lookup_paribhasha",
    "Get the Madhyasth Darshan definition of a term from its paribhasha (lexicon). Call this " +
      "whenever a term of the darshan appears and its precise sense matters — before explaining it, " +
      "translating it, or reasoning from it — because these terms are defined far more narrowly than " +
      "their everyday Hindi meaning. Accepts Devanagari or romanized Hinglish, in any common " +
      "spelling. Returns the matching definition plus the names of related terms, which can be passed " +
      "straight back for a follow-up lookup. exact is false when the definition is of a similar term " +
      "rather than yours; with no results, related names the terms spelled most like it. This is a dictionary, not a search: use semantic_search to find where a term is " +
      "discussed in the books.",
    {
      word: z
        .string()
        .describe(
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
    "Find passages about an idea, question or theme across the Madhyasth Darshan texts. This is " +
      "the search to reach for on a study question — what the darshan says about a concept, how it " +
      "treats a situation, where two ideas connect — including when you do not know the Hindi wording " +
      "used in the books: it matches meaning, so an English question retrieves Hindi passages. " +
      "Returns one whole-sentence passage per book page, each with book_id and page_no for citation " +
      "and for get_book_page. Use lexical_search_books instead when you need occurrences of an exact " +
      "word. Scope to particular books with book_ids, and reach further down the ranking with page.",
    {
      query: z
        .string()
        .max(1000)
        .describe("The question or theme to search for; English or Hindi both work"),
      topK: z
        .number()
        .min(1)
        .max(100)
        .optional()
        .default(10)
        .describe(
          "How many passages to return, each from a distinct book page (1-100, defaults to 10)",
        ),
      page: z
        .number()
        .int()
        .min(1)
        .optional()
        .default(1)
        .describe(
          "Page through the ranking: page 2 returns the next topK passages (default: 1)",
        ),
      book_ids: z
        .string()
        .optional()
        .describe(
          "Optional comma-separated list of book IDs to search within (e.g., '110,139'), from list_books",
        ),
      rerank: z
        .boolean()
        .optional()
        .default(true)
        .describe("Whether to rerank results by relevance (defaults to true)"),
    },
    async ({ query, topK, page, book_ids, rerank }) => {
      try {
        const titles = await checkScope(backend, book_ids);
        const outcome = await backend.semantic(query, {
          topK,
          rerank,
          page,
          bookIds: book_ids,
        });
        return reply({
          query,
          page: outcome.page,
          has_more: outcome.has_more,
          ...(outcome.not_indexed.length > 0
            ? { not_searched: notIndexedNote(outcome.not_indexed, titles) }
            : {}),
          results: outcome.passages,
        });
      } catch (error) {
        return replyError("perform semantic search", error);
      }
    },
  );

  return server;
}
