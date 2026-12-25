import { getCorpusUrl } from "./config.js";

/**
 * The books, read from Dhee's copy on Convex.
 *
 * They used to come from the book server at db.madhyasth.org, which stopped
 * answering on 2026-12-05. Dhee keeps its own copy and serves it read-only over
 * HTTP, already in this server's response envelope, so there is nothing to
 * reshape here: a body goes to the client as it arrives. The routes are in
 * dhee-app, convex/corpusHttp.ts.
 */

/** Long enough for a cold start, short enough for an agent to move on. */
const TIMEOUT_MS = 10_000;

export interface CorpusReply {
  /** The JSON envelope, untouched. */
  text: string;
  /** True for a request that named something that doesn't exist. */
  isError: boolean;
}

export async function fetchCorpus(
  route: "books" | "toc" | "page" | "search",
  params: Record<string, string | number | undefined> = {},
): Promise<CorpusReply> {
  const url = new URL(`${getCorpusUrl()}/${route}`);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(name, String(value));
  }

  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();

  // Refusals carry an envelope that says what to do instead — which pages a
  // book has, which ids exist — so it is worth more than the status code.
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch {
    envelope = null;
  }
  const isEnvelope =
    typeof envelope === "object" && envelope !== null && !Array.isArray(envelope);
  if (response.ok && isEnvelope) return { text, isError: false };
  if (isEnvelope && typeof (envelope as { error?: unknown }).error === "string") {
    return { text, isError: true };
  }
  throw new Error(`the books service answered ${response.status} ${response.statusText}`.trim());
}
