// What one tool call leaves in the log. Pure, so what is and isn't kept can be
// tested on its own.

/** The header Dhee sends, so its calls can be told apart. */
export const PRIVATE_CLIENT_HEADER = "x-mcp-private";

export type Caller = {
  client: string;
  /** Keep no text from this caller: its queries are people's own words. */
  isPrivate: boolean;
};

const CLIENTS: Array<[RegExp, string]> = [
  [/claude/i, "claude"],
  [/openai|chatgpt/i, "chatgpt"],
  [/cursor/i, "cursor"],
  [/vscode|visual studio code/i, "vscode"],
  [/inspector/i, "inspector"],
];

/** The kind of client, never the raw User-Agent, which can identify a device. */
export function callerOf(headers: Headers): Caller {
  if (headers.get(PRIVATE_CLIENT_HEADER) !== null) {
    return { client: "private", isPrivate: true };
  }
  const agent = headers.get("user-agent") ?? "";
  const known = CLIENTS.find(([pattern]) => pattern.test(agent));
  return { client: known?.[1] ?? "other", isPrivate: false };
}

const MAX_QUERY_CHARS = 300;

/** A query with contact details and long numbers taken out, and cut short. */
export function redact(query: string): string {
  return [
    ...query
      .replace(/\S+@\S+\.\S+/g, "[email]")
      .replace(/https?:\/\/\S+/g, "[link]")
      .replace(/\+?[\d०-९][\d०-९\s().-]{6,}[\d०-९]/g, "[number]"),
  ]
    .slice(0, MAX_QUERY_CHARS)
    .join("");
}

export type LogEntry = {
  tool: string;
  client: string;
  ok: boolean;
  ms: number;
  results?: number;
  query?: string;
  bookIds?: string;
  top?: string[];
};

type Envelope = {
  count?: unknown;
  total_matches?: unknown;
  results?: Array<{ book_id?: unknown; page_no?: unknown }>;
};

export function logEntry(
  caller: Caller,
  call: {
    tool: string;
    query?: string;
    bookIds?: string;
    reply: unknown;
    ok: boolean;
    ms: number;
  },
): LogEntry {
  const envelope = (call.reply ?? {}) as Envelope;
  const count = envelope.total_matches ?? envelope.count;
  const entry: LogEntry = {
    tool: call.tool,
    client: caller.client,
    ok: call.ok,
    ms: Math.round(call.ms),
    ...(typeof count === "number" ? { results: count } : {}),
  };
  if (caller.isPrivate) return entry;
  const top = (envelope.results ?? [])
    .filter((r) => r.book_id !== undefined && r.page_no !== undefined)
    .slice(0, 5)
    .map((r) => `${r.book_id}:${r.page_no}`);
  return {
    ...entry,
    ...(call.query ? { query: redact(call.query) } : {}),
    ...(call.bookIds ? { bookIds: call.bookIds.slice(0, 200) } : {}),
    ...(top.length > 0 ? { top } : {}),
  };
}
