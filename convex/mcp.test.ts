/// <reference types="vite/client" />
import rateLimiter from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import { encodeText } from "./lib/corpusText";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);

function setup() {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  return t;
}
type Harness = ReturnType<typeof setup>;

async function loadBooks(t: Harness) {
  await t.run(async (ctx) => {
    await ctx.db.insert("corpusBooks", {
      bookId: 138,
      title: "किताब",
      author: "लेखक",
      category: "darshan",
      totalPages: 1,
      lastPage: 1,
      toc: [{ title: "अध्याय", pageNo: 1, depth: 0 }],
    });
    const content = "सत्य एक है।";
    await ctx.db.insert("corpusPages", { bookId: 138, pageNo: 1, content });
    await ctx.db.insert("corpusSearch", { bookId: 138, pageNo: 1, text: encodeText(content) });
  });
}

async function post(t: Harness, method: string, params: unknown, headers = {}) {
  const response = await t.fetch("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await response.text();
  // Dhee's client reads the SSE `data:` line, so the framing is part of the
  // contract, not a detail.
  const data = body.split("\n").find((line) => line.startsWith("data:"));
  return { status: response.status, body: data ? JSON.parse(data.slice(5)) : body };
}

async function call(t: Harness, name: string, args: unknown, headers = {}) {
  const { body } = await post(t, "tools/call", { name, arguments: args }, headers);
  return { ...body.result, json: JSON.parse(body.result.content[0].text) };
}

const logged = (t: Harness) => t.run((ctx) => ctx.db.query("toolCalls").take(20));

beforeEach(() => {
  vi.stubEnv("AGENTSET_API_KEY", "test");
  vi.stubEnv("AGENTSET_NAMESPACE_ID", "test");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the MCP endpoint", () => {
  test("offers the six tools and says that searches are kept", async () => {
    const t = setup();
    const { body } = await post(t, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(body.result.instructions).toContain("90 days");
    const list = await post(t, "tools/list", {});
    expect(list.body.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
      "get_book_page",
      "get_book_toc",
      "lexical_search_books",
      "list_books",
      "lookup_paribhasha",
      "semantic_search",
    ]);
  });

  test("answers from its own tables", async () => {
    const t = setup();
    await loadBooks(t);
    expect((await call(t, "list_books", {})).json.count).toBe(1);
    expect((await call(t, "get_book_toc", { book_id: 138 })).json.count).toBe(1);
    expect((await call(t, "get_book_page", { book_id: 138 })).json.results[0].content).toBe("सत्य एक है।");
    expect((await call(t, "lexical_search_books", { query: "सत्य" })).json.total_matches).toBe(1);
    expect((await call(t, "lookup_paribhasha", { word: "jeevan" })).json.exact).toBe(true);
    const missing = await call(t, "get_book_page", { book_id: 138, page_no: 9 });
    expect(missing.isError).toBe(true);
    expect(missing.json.error).toContain("pages 1–1");
  });

  test("searches the index by meaning", async () => {
    const t = setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          data: [{ id: "a", score: 0.9, text: "सत्य।", metadata: { book_id: 138, book_title: "किताब", page_number: 1, sequence_number: 0 } }],
        }),
      ),
    );
    const { json } = await call(t, "semantic_search", { query: "truth" });
    expect(json.results).toMatchObject([{ book_id: 138, page_no: 1 }]);
    expect(json).not.toHaveProperty("not_searched");
  });

  test("refuses a book that isn't there, in both searches", async () => {
    const t = setup();
    await loadBooks(t);
    const index = vi.fn();
    vi.stubGlobal("fetch", index);
    for (const tool of ["semantic_search", "lexical_search_books"]) {
      for (const book_ids of ["abc", "999", "138,999"]) {
        const refused = await call(t, tool, { query: "सत्य", book_ids });
        expect(refused.isError).toBe(true);
        expect(refused.json.error).toContain("138 (किताब)");
      }
    }
    expect(index).not.toHaveBeenCalled();
    expect((await call(t, "lexical_search_books", { query: "सत्य", book_ids: "138" })).json.count).toBe(1);
  });

  test("says when a book can't be searched by meaning, or has no contents", async () => {
    const t = setup();
    await loadBooks(t);
    await t.run((ctx) =>
      ctx.db.insert("corpusBooks", {
        bookId: 151,
        title: "पाठमाला",
        author: "लेखक",
        category: "resources",
        totalPages: 1,
        lastPage: 1,
        toc: [],
      }),
    );
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [] })));
    const { json } = await call(t, "semantic_search", { query: "truth", book_ids: "151" });
    expect(json.count).toBe(0);
    expect(json.not_searched).toContain("151 (पाठमाला)");
    expect((await call(t, "get_book_toc", { book_id: 151 })).json.note).toContain("no table of contents");
    expect((await call(t, "get_book_toc", { book_id: 138 })).json).not.toHaveProperty("note");
  });
});

describe("the log", () => {
  test("keeps a public search and how it went", async () => {
    const t = setup();
    await loadBooks(t);
    await call(t, "lexical_search_books", { query: "सत्य" }, { "user-agent": "claude" });
    await call(t, "get_book_page", { book_id: 999 });
    expect(await logged(t)).toMatchObject([
      { tool: "lexical_search_books", client: "claude", query: "सत्य", results: 1, top: ["138:1"], ok: true },
      { tool: "get_book_page", ok: false, bookIds: "999" },
    ]);
  });

  test("keeps no text from Dhee", async () => {
    const t = setup();
    await loadBooks(t);
    await call(t, "lexical_search_books", { query: "सत्य" }, { "X-MCP-Private": "1" });
    const rows = await logged(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ client: "private", results: 1 });
    expect(rows[0]).not.toHaveProperty("query");
    expect(rows[0]).not.toHaveProperty("top");
  });

  test("is emptied of anything past 90 days", async () => {
    vi.useFakeTimers();
    const t = setup();
    const entry = { tool: "list_books", client: "other", ok: true, ms: 1 };
    vi.setSystemTime(new Date("2026-01-01"));
    await t.mutation(internal.log.record, entry);
    vi.setSystemTime(new Date("2026-05-01"));
    await t.mutation(internal.log.record, entry);
    await t.mutation(internal.log.prune, {});
    expect(await logged(t)).toHaveLength(1);
    vi.useRealTimers();
  });
});

test("past the limit it says to slow down, and then recovers", async () => {
  // The clock is held still, or the bucket refills while the test empties it.
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const t = setup();
    const status = async () => (await post(t, "tools/list", {})).status;
    // The count is split at random, so the first refusal can come a little
    // early, but never late.
    let allowed = 0;
    while (allowed <= 300 && (await status()) === 200) allowed++;
    expect(allowed).toBeGreaterThan(250);
    expect(allowed).toBeLessThanOrEqual(300);
    vi.setSystemTime(new Date("2026-01-01T00:00:10Z"));
    expect(await status()).toBe(200);
  } finally {
    vi.useRealTimers();
  }
});

test("answers even when the limit can't be counted", async () => {
  const complaint = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const t = convexTest(schema, modules); // no rate limiter, so counting throws
    expect((await call(t, "lookup_paribhasha", { word: "jeevan" })).json.exact).toBe(true);
    expect(complaint).toHaveBeenCalledWith(expect.stringContaining("against the limit"), expect.anything());
  } finally {
    complaint.mockRestore();
  }
});
