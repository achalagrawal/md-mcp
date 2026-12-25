import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";

const KEEP_MS = 90 * 24 * 60 * 60 * 1000;
const BATCH = 500;

export const record = internalMutation({
  args: {
    tool: v.string(),
    client: v.string(),
    ok: v.boolean(),
    ms: v.number(),
    results: v.optional(v.number()),
    query: v.optional(v.string()),
    bookIds: v.optional(v.string()),
    top: v.optional(v.array(v.string())),
  },
  returns: v.null(),
  handler: async (ctx, entry) => {
    await ctx.db.insert("toolCalls", entry);
    return null;
  },
});

/** Deletes entries past 90 days, a batch at a time. Runs daily (crons.ts). */
export const prune = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const old = await ctx.db
      .query("toolCalls")
      .withIndex("by_creation_time", (q) =>
        q.lt("_creationTime", Date.now() - KEEP_MS),
      )
      .take(BATCH);
    for (const row of old) await ctx.db.delete("toolCalls", row._id);
    if (old.length === BATCH) {
      await ctx.scheduler.runAfter(0, internal.log.prune, {});
    }
    return null;
  },
});
