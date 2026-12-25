import { describe, expect, test } from "vitest";
import { callerOf, logEntry, redact } from "./logEntry";

const call = {
  tool: "semantic_search",
  query: "मेरे पति राहुल से झगड़ा हुआ",
  bookIds: "138,142",
  reply: { count: 2, results: [{ book_id: 138, page_no: 63 }, { book_id: 142, page_no: 9 }] },
  ok: true,
  ms: 812.4,
};

describe("what a call leaves in the log", () => {
  test("a public client's search is kept with what it found", () => {
    const caller = callerOf(new Headers({ "user-agent": "Claude-User/1.0" }));
    expect(logEntry(caller, call)).toEqual({
      tool: "semantic_search",
      client: "claude",
      ok: true,
      ms: 812,
      results: 2,
      query: call.query,
      bookIds: "138,142",
      top: ["138:63", "142:9"],
    });
  });

  test("a private client's search leaves a count and nothing of its words", () => {
    const caller = callerOf(new Headers({ "x-mcp-private": "1", "user-agent": "Claude" }));
    const entry = logEntry(caller, call);
    expect(entry).toEqual({
      tool: "semantic_search",
      client: "private",
      ok: true,
      ms: 812,
      results: 2,
    });
    expect(JSON.stringify(entry)).not.toContain("राहुल");
  });

  test("the raw User-Agent is never kept", () => {
    const agent = "SomeBrowser/9 (Macintosh; build 1234)";
    expect(callerOf(new Headers({ "user-agent": agent })).client).toBe("other");
  });

  test("contact details and links are taken out, page numbers are not", () => {
    expect(redact("mail me at a.b@example.com or +91 98765 43210")).toBe(
      "mail me at [email] or [number]",
    );
    expect(redact("see https://example.com/x?y=1")).toBe("see [link]");
    expect(redact("पृष्ठ 118 और 2005")).toBe("पृष्ठ 118 और 2005");
    expect([...redact("क".repeat(900))]).toHaveLength(300);
  });
});
