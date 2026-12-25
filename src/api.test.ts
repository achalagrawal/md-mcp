import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { fetchCorpus } from "./api.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function answer(body: string, status = 200): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (url: URL) => {
    urls.push(String(url));
    return new Response(body, { status });
  }) as typeof fetch;
  return urls;
}

test("an envelope is passed through byte for byte", async () => {
  const body = '{"count":1,"results":[{"book_id":138,"page_no":63}]}';
  const urls = answer(body);
  const reply = await fetchCorpus("page", { book_id: 138, page_no: 63 });

  assert.deepEqual(reply, { text: body, isError: false });
  assert.match(urls[0], /\/corpus\/page\?book_id=138&page_no=63$/);
});

test("absent parameters are left out and Hindi is encoded", async () => {
  const urls = answer('{"count":0,"results":[]}');
  await fetchCorpus("search", { q: "सत्य", book_ids: undefined, page: 1 });

  const params = new URL(urls[0]).searchParams;
  assert.equal(params.get("q"), "सत्य");
  assert.equal(params.has("book_ids"), false);
});

test("a refusal keeps its explanation and is marked as an error", async () => {
  const body = '{"error":"Book 138 has pages 1–199; there is no page 205."}';
  answer(body, 404);

  assert.deepEqual(await fetchCorpus("page"), { text: body, isError: true });
});

test("anything that isn't an envelope is an outage, not a result", async () => {
  answer("no available server", 503);
  await assert.rejects(fetchCorpus("books"), /503/);
  answer("<html>hello</html>", 200);
  await assert.rejects(fetchCorpus("books"), /200/);
});
