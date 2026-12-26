import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { httpRouter } from "convex/server";
import { createServer } from "../src/server";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { convexBackend } from "./backend";
import { callerOf, logEntry } from "./lib/logEntry";
import { limiter } from "./limits";

const http = httpRouter();

// So browser-based MCP clients can connect.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID, X-Mcp-Private",
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, headers });
}

/** Stateless, like the Node server: a fresh server and transport per request. */
const mcp = httpAction(async (ctx, request) => {
  // A count that can't be kept must not cost anyone their answer. This doesn't
  // open the door to a flood: a refusal writes nothing, so it can't collide.
  const { ok, retryAfter } = await limiter.limit(ctx, "calls").catch((error) => {
    console.error("Could not count a call against the limit", error);
    return { ok: true, retryAfter: undefined };
  });
  if (!ok) {
    return withCors(
      Response.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32000, message: "Too many requests; try again soon." },
        },
        {
          status: 429,
          headers: { "Retry-After": String(Math.ceil((retryAfter ?? 1000) / 1000)) },
        },
      ),
    );
  }
  const caller = callerOf(request.headers);
  const server = createServer(convexBackend(ctx), {
    // Dhee, the one private client, reads pages from its own copy by number.
    numberedBooks: caller.isPrivate,
    onCall: async (call) => {
      // A log that can't be written must not cost anyone their answer.
      await ctx
        .runMutation(internal.log.record, logEntry(caller, call))
        .catch((error) => console.error("Could not log a tool call", error));
    },
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  await server.connect(transport);
  return withCors(await transport.handleRequest(request));
});

http.route({ path: "/mcp", method: "POST", handler: mcp });
// A GET asks to be told of things as they happen, and a DELETE to end a
// session. There are neither, and an open stream would be held for nothing.
for (const method of ["GET", "DELETE"] as const) {
  http.route({
    path: "/mcp",
    method,
    handler: httpAction(async () =>
      withCors(
        Response.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32000, message: "Method not allowed; send a POST." },
          },
          { status: 405, headers: { Allow: "POST, OPTIONS" } },
        ),
      ),
    ),
  });
}
http.route({
  path: "/mcp",
  method: "OPTIONS",
  handler: httpAction(async () => new Response(null, { status: 204, headers: CORS })),
});
http.route({
  path: "/health",
  method: "GET",
  handler: httpAction(async () => Response.json({ status: "ok" })),
});

export default http;
