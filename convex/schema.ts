import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  corpusBooks: defineTable({
    bookId: v.number(),
    title: v.string(),
    author: v.string(),
    category: v.string(),
    // Front matter included; `lastPage` is the last numbered page.
    totalPages: v.number(),
    lastPage: v.number(),
    // In reading order, nesting given by depth.
    toc: v.array(
      v.object({ title: v.string(), pageNo: v.number(), depth: v.number() }),
    ),
  }).index("by_bookId", ["bookId"]),

  // Front matter is numbered -1, -2, …; there is no page 0.
  corpusPages: defineTable({
    bookId: v.number(),
    pageNo: v.number(),
    content: v.string(),
  }).index("by_bookId_and_pageNo", ["bookId", "pageNo"]),

  // One row per page for exact search, in the ASCII form of lib/corpusText.ts.
  corpusSearch: defineTable({
    bookId: v.number(),
    pageNo: v.number(),
    text: v.string(),
  }).searchIndex("search_text", {
    searchField: "text",
    filterFields: ["bookId"],
  }),

  // What was asked of the tools, to improve them. Kept 90 days (log.ts).
  // Never who asked: no address, no account, no session. Calls from Dhee carry
  // people's own words, so theirs are counted without any text.
  toolCalls: defineTable({
    tool: v.string(),
    client: v.string(),
    ok: v.boolean(),
    ms: v.number(),
    results: v.optional(v.number()),
    query: v.optional(v.string()),
    bookIds: v.optional(v.string()),
    // What came back first, as "book:page", to judge a search by.
    top: v.optional(v.array(v.string())),
  }),
});
