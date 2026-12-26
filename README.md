# md-mcp: Madhyasth Darshan MCP Server

An [MCP (Model Context Protocol)](https://modelcontextprotocol.io) server that gives Claude access to the Madhyasth Darshan library — books, full-text and semantic search, and the paribhasha (lexicon of philosophical terminology).

## Use it with Claude (no setup required)

The server is hosted as a remote MCP server. Any Claude user (Pro, Max, Team, or Enterprise) can add it as a custom connector:

1. Go to [claude.ai](https://claude.ai) → **Settings** → **Connectors**
2. Click **Add custom connector**
3. Enter the URL: `https://mcp.dhee.app/mcp`
4. No authentication is required — just save.

The earlier address, `https://md-mcp.achal.xyz/mcp`, forwards here (see `old-link/`).

Once added, the connector is available in the Claude mobile and desktop apps on the same account. Enable it in a chat and ask Claude about Madhyasth Darshan — it can browse books, look up definitions, and search the knowledge base.

## Tools

| Tool | Description |
|------|-------------|
| `list_books` | List all published books in the library |
| `get_book_page` | Read a specific page of a book |
| `get_book_toc` | Get a book's hierarchical table of contents |
| `lexical_search_books` | Literal word/phrase search across books (paginated, Devanagari) |
| `semantic_search` | Meaning-based search across the knowledge base (Agentset) |
| `lookup_paribhasha` | Look up definitions of Madhyasth Darshan terms (Hindi or Hinglish) |

### Response shape

Every tool returns one text block of compact JSON with the same envelope, so a
client needs a single parser:

```json
{ "count": 6, "query": "...", "has_more": true, "results": [ ... ] }
```

Errors come back as `{"error": "..."}` with `isError` set. Results that refer to
the books always carry `book_id` and `page_no` for citation and for
`get_book_page`; front matter, which is numbered -1, -2, -3, is marked
`is_front_matter`. A `book_id` is a short code: `MVD` is मानव व्यवहार दर्शन,
`SB` is समाधानात्मक भौतिकवाद. `list_books` gives them all, and
`src/books.ts` is where they are set.

The responses are consumed by LLM agents, which replay every byte on each
subsequent turn, so the tools return no presentation markup, no repeated
fields and no pretty-printing. `semantic_search` returns one passage per book
page — chunks of a page are merged and pages ingested twice are collapsed — and
their edges are completed to whole sentences from the page's own text (a server
without the pages at hand trims them instead).

## Self-hosting

### Local (stdio) — e.g. Claude Desktop

```bash
pnpm install
cp .env.placeholder .env   # fill in your Agentset credentials
pnpm run build
```

Then point your MCP client at `node build/index.js`, or install the package and use the `madhyasth` command.

Only `semantic_search` needs Agentset credentials (`AGENTSET_API_KEY`, `AGENTSET_NAMESPACE_ID` from [agentset.ai](https://agentset.ai)); the other tools need no credentials.

### Remote (Streamable HTTP) — Docker

A prebuilt multi-arch image (amd64/arm64) is published to GitHub Container Registry by CI on every push to `main`:

```bash
docker run -p 3000:3000 \
  -e AGENTSET_API_KEY=... \
  -e AGENTSET_NAMESPACE_ID=... \
  ghcr.io/achalagrawal/md-mcp:latest
```

The server runs in Streamable HTTP mode on port 3000 (`/mcp` endpoint, `/health` for health checks). To build locally instead, use the included `Dockerfile`: `docker build -t md-mcp .`

Credentials are injected at runtime via environment variables — no secrets are baked into the image. Deploy behind any HTTPS reverse proxy (Coolify, Caddy, Traefik, etc.); Claude custom connectors require HTTPS.

### Convex

The same tools also run on Convex (`convex/`), with the books, the lexicon and a
log of tool calls in a project of their own. It holds nothing about Dhee's users.

```bash
npx convex dev                                  # run it locally
npx convex import --replace corpus.zip          # load the books (built in dhee-app)
npx convex env set AGENTSET_API_KEY             # then AGENTSET_NAMESPACE_ID
pnpm run test:convex && pnpm run typecheck:convex
```

**What is logged:** the tool, the search text, the books it was limited to, how
many results came back and which came first, how long it took, and the kind of
client. Emails, links and long numbers are taken out. No address, account or raw
User-Agent is kept, and entries are deleted after 90 days. Connecting clients
are told that searches are kept.

A client that sends `X-Mcp-Private: 1` is counted without any text. Dhee must
send it, because its searches are people's own words and its privacy policy
says incognito chats aren't kept. Don't point an address Dhee uses at this
server until it does.

### Development

```bash
pnpm run dev        # build + launch MCP Inspector (stdio)
pnpm run start:http # run the HTTP server locally on :3000
pnpm run test       # build + run the unit tests
```

## Architecture

- `src/server.ts` — `createServer()`: registers the 6 tools (shared by both transports)
- `src/index.ts` — stdio entry point (local/Claude Desktop)
- `src/http.ts` — Streamable HTTP entry point (remote/connector)
- `src/api.ts` — reads the books from Dhee's copy on Convex (`CORPUS_URL` overrides where)
- `src/agentset.ts` — Agentset semantic search (rank one wide pool, then fold and select)
- `src/passages.ts` — merging, sentence trimming and source diversity for retrieved chunks
- `src/paribhasha.ts` — bundled lexicon lookup (`paribhasha.json`)
- `src/config.ts` — credentials from `process.env`, falling back to a bundled `.env`
