# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

---

# md-mcp: Madhyasth Darshan MCP Server

## Project Purpose

**md-mcp** is an MCP (Model Context Protocol) server that provides programmatic access to the Madhyasth Darshan library and knowledge base. It acts as a bridge between Claude AI and Dhee's copy of the Madhyasth Darshan books, exposing book content, full-text search, semantic search, and lexicon definitions as callable tools.

The project is designed for integration with Claude via the Model Context Protocol, allowing Claude to:
- Browse and read published books from the Madhyasth Darshan collection
- Search across book content with proximity-based matching
- Perform semantic search across a knowledge base using Agentset
- Look up word definitions and philosophical terminology (paribhasha)
- Navigate book structure via table of contents
- Access comprehensive information about books and their organization

This is a specialized knowledge access tool for exploring philosophical and spiritual texts within the Madhyasth Darshan tradition.

---

## High-Level Architecture

The MCP server follows a clean, four-layered architecture:

```
┌─────────────────────────────────────────────────────────┐
│  MCP Server Layer (index.ts)                            │
│  - Registers 6 MCP tools with Zod validation            │
│  - Handles stdio transport for Claude integration       │
│  - Provides error handling and response formatting      │
└─────────────────────────────────────────────────────────┘
                          │
           ┌──────────────┼──────────────┬───────────────┐
           ▼              ▼              ▼               ▼
┌──────────────────┐ ┌──────────────┐ ┌──────────┐ ┌──────────────┐
│  API Layer       │ │  Agentset    │ │ Lexicon  │ │  Config      │
│  (api.ts)        │ │  (agentset.ts│ │ (pariba- │ │  (config.ts) │
│                  │ │   config.ts) │ │  shash.ts│ │              │
│  - REST API      │ │  - Semantic  │ │  - Word  │ │  - Load .env │
│  - Book content  │ │    search    │ │    lookup│ │  - Agentset  │
│  - Full-text     │ │  - Agentset  │ │  - JSON  │ │    creds     │
│    search        │ │    client    │ │    cache │ │              │
└──────────────────┘ └──────────────┘ └──────────┘ └──────────────┘
         │                   │              │
         ▼                   ▼              ▼
┌──────────────────┐ ┌──────────────┐ ┌──────────────┐
│  Madhyasth API   │ │  Agentset    │ │ paribhasha   │
│  (REST)          │ │  Knowledge   │ │ .json        │
│                  │ │  Base        │ │              │
└──────────────────┘ └──────────────┘ └──────────────┘
```

### Data Flow

1. Claude sends tool invocation to MCP server (via stdio)
2. MCP server layer validates input with Zod
3. Tool handler calls appropriate function from api.ts or paribhasha.ts
4. For API calls: fetch data → transform → return
5. For lexicon: check cache → load if needed → search → return
6. Response serialized to JSON and sent back to Claude

---

## Key Files and Their Roles

### `/Users/achal/Code/md-mcp/src/server.ts` - Core MCP Server & Tool Registration
**Role:** `createServer()` factory shared by both transports

**Key Responsibilities:**
- Creates McpServer instance (name: "madhyasth-darshan", version: "1.0.0")
- Registers 6 MCP tools with Zod schema validation
- Handles errors gracefully with try-catch patterns
- Returns structured responses with `content` array and optional `isError` flag

**Registered Tools:**
1. `list_books` - No parameters, returns all available books
2. `get_book_page` - Parameters: book_id (required), page_no (optional, defaults to 1)
3. `get_book_toc` - Parameter: book_id (required)
4. `lexical_search_books` - Parameters: query (required), book_ids (optional, comma-separated), page (optional, defaults to 1)
5. `lookup_paribhasha` - Parameters: word (required, supports Hindi and Hinglish), exact_only (optional, defaults to false)
6. `semantic_search` - Parameters: query (required), topK (optional, 1-100, default 10), page (optional, defaults to 1), book_ids (optional, comma-separated), rerank (optional, boolean, default true)

**Pattern:** Each tool wraps an async function call in try-catch, returning standardized response objects

### `/Users/achal/Code/md-mcp/src/index.ts` - Stdio Entry Point
**Role:** Local/Claude Desktop entry point — connects the shared server to StdioServerTransport

### `/Users/achal/Code/md-mcp/src/http.ts` - Streamable HTTP Entry Point
**Role:** Streamable HTTP entry point for self-hosting. The hosted connector (`https://mcp.dhee.app/mcp`) runs on Convex instead, from `convex/http.ts`; the earlier address, `md-mcp.achal.xyz`, forwards to it (`old-link/`)

**Key Responsibilities:**
- Node http server on port 3000 (`MCP_HTTP_PORT` env var overrides)
- Stateless StreamableHTTPServerTransport — a fresh server+transport per request
- `/mcp` endpoint for MCP traffic, `/health` for health checks
- Permissive CORS + OPTIONS preflight for browser-based MCP clients
- Runs in Docker (see `Dockerfile`) behind any HTTPS proxy

### `/Users/achal/Code/md-mcp/src/api.ts` - The Books
**Role:** Reads the books from Dhee's copy on Convex

The old book server, `db.madhyasth.org`, stopped answering on 2026-12-05. Dhee
keeps its own copy and serves it read-only (dhee-app, `convex/corpusHttp.ts`),
already in this server's response envelope. `fetchCorpus()` therefore passes
bodies through untouched, marks an envelope with `error` as a tool error, and
throws on anything that isn't an envelope.

**Routes:** `/books`, `/toc?book_id`, `/page?book_id&page_no`,
`/search?q&page&book_ids`, under `CORPUS_URL` (defaults to Dhee production).

To change what these tools return, change the envelope in dhee-app's
`convex/corpus.ts`; Dhee's own tools read the same one.

**Front matter:** it is numbered -1, -2, -3. Any result
carrying a negative `page_no` is flagged `is_front_matter` so the agent does not
cite "page -2" as a printed page. The negative values themselves are preserved:
`get_book_page` accepts them.

### `/Users/achal/Code/md-mcp/src/books.ts` - Book Codes
**Role:** The one place that says what each book is called

Clients see codes (`MVD`, `SB`), so an id that slips into a reply still means
something to a reader. The tables, the Agentset index and dhee-app all keep the
old database numbers; `server.ts` translates at the edge, and still accepts the
numbers. A new book goes by its number until it is given a code here.

**Dhee has the same list** (dhee-app, `convex/lib/books.ts`), because it reads
pages from its own copy with ids that came from a search here. Give a new book
its code there first, or Dhee won't know the code this server sends it.

### `/Users/achal/Code/md-mcp/src/config.ts` - Configuration Loader
**Role:** Loads Agentset credentials from .env file

**Key Responsibilities:**
- Reads and parses .env file from build directory
- Validates required configuration (API key, namespace ID)
- Exports typed configuration object
- Handles optional tenant ID for multi-tenancy

**Configuration Interface:**
```typescript
interface AgentsetConfig {
  apiKey: string;
  namespaceId: string;
  tenantId?: string;
}
```

**Validation:** Throws errors if API key or namespace ID are missing or contain placeholder values

### `/Users/achal/Code/md-mcp/src/agentset.ts` - Agentset Integration
**Role:** Semantic search using Agentset knowledge base

**Key Responsibilities:**
- Initializes Agentset client with credentials from config.ts
- Provides `searchKnowledgeBase()`, which returns one passage per book page
- Implements singleton pattern for Agentset client initialization

**Search Options:**
- `topK`: Number of passages to return (1-100, default 10)
- `page`: Window into the ranking; page 2 is picked from what page 1 left over
- `books`: Book numbers, applied as an Agentset metadata filter
- `rerank`: Whether to rerank by relevance (default true). Agentset returns the
  reranker's verdict as `rerankScore` and leaves `score` as the vector
  similarity, so `semantic.ts` has to rank by the former; ranking by `score`
  silently undoes the reranking.

**Books the index lacks** (सहअस्तित्ववाद - एक परिचय, मूल तत्व अवलोकन and
प्रारंभिक पाठमाला - भाग 1 as of December 2026) are named in
the reply's `not_searched` when a search is scoped to them, found by probing the
index rather than from a list. The field is not called `note` because Dhee adds
a `note` of its own to some replies.

**Book ids are checked in `server.ts`** (`checkScope()`), for both searches: an
id that names no book is an error listing the real ones.

**Two indexes exist, and the env vars pick one.** The first holds 5 books, with
`page_no` and string book ids. The full one, loaded by `md-agentset`, holds 15,
with `page_number` and numeric book ids. `pageOf()` and `searchInBooks()` read
either. A chunk without a page is dropped silently, so check coverage by book
after changing the index.

**Retrieval shape:** the knowledge base holds one Agentset document per book
page, chunked to ~1024 characters with overlap, and some pages were ingested
more than once. Every search fetches and reranks the same 100 chunks (`POOL`,
the most Agentset gives), whatever `topK` is. Tying the pool to `topK` meant a
search for 6 never saw nearly half of the passages that belonged in the top 6,
and made page 2 repeat page 1.

### `/Users/achal/Code/md-mcp/src/passages.ts` - Passage Assembly
**Role:** Turns retrieved chunks into citable passages

**Pipeline:**
1. Group chunks by `(book_id, page_no)` — not by documentId, since duplicate
   ingests of one page have different documentIds
2. Drop duplicates and contained fragments; stitch adjacent chunks on their
   shared overlap, or join with `[…]` where they do not adjoin
3. Window a merged passage to 1800 characters around its best-scoring chunk
4. Complete each edge to a sentence end from the page's own text
   (`completeFromPage`), since a chunk often cuts off the very definition that
   was asked for. The Node server doesn't fetch the pages, so it trims the edges
   to sentence or word boundaries instead (`trimToSentenceBoundaries`)
5. Select across books with a soft per-book cap that backfills, so `topK`
   distinct sources come back rather than `topK` chunks

Covered by `src/passages.test.ts` (`pnpm run test`).

### `/Users/achal/Code/md-mcp/src/paribhasha.ts` - Lexicon Lookup
**Role:** Local word definition lookups with caching

**Key Responsibilities:**
- Loads paribhasha.json bundled during build
- Implements singleton pattern with `paribhashaCache`
- Case-insensitive matching across the hindi and hinglish fields
- Returns the closest entries in full plus the *names* of related terms

**Data Structure:**
```typescript
interface ParibhashaEntry {
  hindi: string;           // Hindi script term
  hinglish: string;        // Romanized/Latin transliteration
  pageno: number;          // Reference page in source text
  paribhasha: string[];    // Array of definitions/explanations
}
```

**Spelling (`src/spelling.ts`):** terms and queries are compared by key, so
सम्बन्ध finds संबंध and vishwas finds vishvas. The Devanagari key must fold as
exact search does (`convex/spelling.test.ts` checks it). Devanagari plurals and
oblique forms are taken back to the term (मूल्यों to मूल्य). Romanized words under
four letters are compared strictly: Dhee looks up the words of a person's
message, and "fall" must not come back as फल.

**Search Mechanism:** matches are ranked exact → other spelling → inflected →
same consonants → prefix → whole word → three-consonant match → substring, and
only the closest are expanded. The last two are named and never defined: संग्रह
sits inside असंग्रह, its opposite.
Expanding every substring match made a common stem ruinous: "jeevan" hits 25 entries (sahjeevan, jeevan chakra,
madhyastha jeevan…), which cost 5,341 characters before this ranking existed.
Everything below the closest match is named as `"देवनागरी (hinglish)"` so the
agent can drill down for the price of one line. A query with no exact hit
expands its single closest match, so a near miss still returns a definition
rather than costing a step. A spelling that fits two terms returns both, with
`exact: false`. A single word that matches nothing gets the nearest spellings by
name in `related`, never a definition; a phrase leaves `related`
empty, because Dhee splits phrases itself and only does so on an empty answer,
and has the terms among its words named in `word_terms`. `exactOnly` drops the
related list entirely.

### `/Users/achal/Code/md-mcp/paribhasha.json` - Lexicon Data
**Role:** Bundled philosophical terminology database

**Structure:** JSON object mapping terms to definitions
- Example: `"समाधान"` (samadhan) → object with hindi, hinglish, page number, and definition array
- Contains 1000s of Madhyasth Darshan terminology entries
- Compiled into binary during build process

**Inclusion:** Copied to build/ directory during build step

### `/Users/achal/Code/md-mcp/.env` - Configuration File
**Role:** Stores Agentset API credentials

**Required Fields:**
- `AGENTSET_API_KEY` - Your Agentset API key from https://agentset.ai
- `AGENTSET_NAMESPACE_ID` - The namespace ID for your knowledge base

**Optional Fields:**
- `AGENTSET_TENANT_ID` - Tenant ID if using multi-tenancy features

**Important:** This file is copied to build/ directory during the build process and loaded at runtime

### `/Users/achal/Code/md-mcp/package.json` - Project Configuration
**Key Details:**
- **bin.madhyasth:** Executable installed as `madhyasth` command
- **dependencies:** 4 production deps (minimal footprint)
  - `@modelcontextprotocol/sdk` - MCP protocol implementation
  - `zod` - Input validation
  - `agentset` - Semantic search client
  - `node-fetch` - HTTP client for Agentset
- **devDependencies:** TypeScript tooling
- **Scripts:** `build` - Compiles TypeScript and bundles paribhasha.json and .env; `test` - builds, then runs the node:test suites in build/
- **package manager:** pnpm@10.18.2

### `/Users/achal/Code/md-mcp/tsconfig.json` - TypeScript Configuration
**Key Compiler Options:**
- **target:** ES2022 (modern JavaScript)
- **module:** Node16 (ESM format)
- **strict mode:** Enabled for type safety
- **Output:** Builds to ./build directory
- **Root:** Source from ./src directory

### `/Users/achal/Code/md-mcp/api.md` - Backend API Documentation
**Role:** Reference documentation for the old Madhyasth Darshan REST API (offline since 2026-12-05, no longer used)

**Includes:**
- Complete endpoint specifications
- Request/response examples
- Pagination and permission details
- CORS configuration
- Rate limiting notes

---

## Important Patterns and Conventions

### 0. Responses are consumed by LLM agents — size is correctness

The client is an agent, not a person. Everything a tool returns is persisted
into that agent's conversation and replayed on every later turn, and the agent
runs on a step budget (5 ordinary, 12 in study mode), so any result that needs
a follow-up call to be usable costs a step it may not have. Two rules follow:

- Return no presentation markup, no repeated fields, no pretty-printing, and
  no database bookkeeping the agent cannot act on.
- Prefer making a result complete over making it short. Merging a page's chunks
  and trimming to whole sentences costs bytes but saves a `get_book_page` call.

**`book_id` and `page_no` must survive every change.** Study mode cites book and
page to the reader, and `get_book_page` takes them as arguments.

### 1. One Response Envelope
Every tool returns a single text block of compact JSON in the same shape, so a
client needs one parser rather than one per tool. `reply()` and `replyError()`
in `server.ts` are the only places that build it:

```typescript
// success — `count` is derived from results
{ "count": 6, "query": "...", "has_more": true, "results": [ ... ] }
// failure — accompanied by isError: true
{ "error": "Failed to fetch book page: ..." }
```

`structuredContent` is deliberately not set. The MCP spec has servers repeat the
same payload as a text block for compatibility, and the consuming client reads
the text block, so declaring it would double the bytes on the wire for no gain.
Enabling it later is a change to `reply()` alone.

### 2. Response Normalization
API responses are transformed to reduce noise:
- Removes fields not needed by an agent (images, HTML, row ids, markup)
- Keeps essential information (page content, book metadata, book_id/page_no)
- Maintains hierarchical structure for TOC

### 3. Input Validation with Zod
Each tool parameter is validated using Zod schemas:
- Provides type safety and runtime validation
- Descriptions serve as tool documentation for Claude
- Optional parameters have defaults (e.g., page_no defaults to 1)

### 3a. Tool descriptions say *when* to call
Recent Claude models reach for tools conservatively, so each description states
the situations that should trigger it and how it differs from its neighbours —
particularly `semantic_search` (meaning; use for study questions) versus
`lexical_search_books` (characters; use when the exact wording is the point).
Keep that contrast intact when editing either one.

### 4. Caching Strategy
Paribhasha lexicon uses lazy singleton caching:
- Loaded once on first lookup
- Cached in module-level variable
- Subsequent calls use cached data

### 5. CLI Tool Pattern
Server is executable via `#!/usr/bin/env node` shebang
- Installed as `madhyasth` command via package.json bin field
- StdioServerTransport for process-based communication
- Error logging to stderr, data on stdout

---

## Dependencies and Technologies

### Production Dependencies
- **@modelcontextprotocol/sdk** (v1.20.2)
  - MCP server implementation
  - Provides McpServer and StdioServerTransport classes
  - Handles protocol serialization and communication

- **zod** (v3.25.76)
  - Runtime schema validation
  - Type inference for TypeScript
  - Used for tool parameter definitions

- **agentset** (v1.7.0)
  - Semantic search and knowledge base client
  - Provides vector search capabilities
  - Supports reranking and multi-tenancy

- **node-fetch** (v3.3.2)
  - HTTP client library
  - Used by Agentset SDK for API requests
  - Provides fetch API compatibility

### Development Dependencies
- **@types/node** (v24.9.1) - TypeScript types for Node.js APIs
- **typescript** (v5.9.3) - TypeScript compiler

### External Services
- **Dhee's Convex deployment** - `CORPUS_URL`
  - Dhee's own copy of the books
  - Provides books, pages, exact search, TOC
  - Public read access (no authentication required)

- **Agentset Knowledge Base** - `https://agentset.ai`
  - Semantic search and vector database service
  - Requires API key and namespace ID
  - Provides embedding-based search with reranking

### Technologies
- **Node.js 16+** - Runtime (ESM modules)
- **TypeScript** - Language with strict type checking
- **Fetch API** - HTTP client (native Node.js support)
- **JSON** - Data serialization format

---

## Build and Deployment

### Build Process
```bash
pnpm run build
```
**Steps:**
1. Compiles TypeScript (src/ → build/)
2. Copies paribhasha.json to build/
3. Copies .env to build/
4. Makes build/index.js executable (chmod 755)

**Prerequisites:**
- Ensure `.env` file is configured with valid Agentset credentials before building

### Development and Testing

#### Unit tests
```bash
pnpm run test
```
Builds, then runs the `node:test` suites compiled into `build/`. They cover the
parts where a subtle regression is invisible in a response but expensive for the
agent: chunk merging and overlap stitching, sentence trimming, source-diversity
selection, paribhasha ranking, and highlight stripping.

#### MCP Inspector
The MCP Inspector is a web-based debugging tool that allows you to test and interact with the MCP server without setting up a full MCP client.

**Quick Start:**
```bash
pnpm run dev
```
This builds the project and launches the inspector in one command.

**Manual Inspection:**
```bash
# First build the project
pnpm run build

# Then run the inspector
pnpm run inspect
```

**What the Inspector Provides:**
- **Interactive Tool Testing**: Call any of the 6 MCP tools with custom parameters
- **Request/Response Inspection**: See exactly what data is sent and received
- **Schema Validation**: Verify that tool inputs match Zod schemas
- **Real-time Debugging**: Test semantic search, lexical search, and other tools
- **Web UI**: Accessible via browser at the URL shown in terminal

**Use Cases:**
- Test tools before integrating with Claude Desktop
- Debug API responses and error handling
- Verify Agentset semantic search is working correctly
- Explore paribhasha lexicon lookups interactively
- Validate book navigation and search functionality

**Inspector Commands:**
```bash
pnpm run inspect    # Launch inspector (requires build/ directory)
pnpm run dev        # Build + launch inspector (recommended for development)
```

### Package Distribution
- Published files: Only ./build/ directory (via files field)
- Executable entry point: build/index.js
- CLI command name: `madhyasth`

### Runtime Environment
- Standalone executable
- Communicates via stdio (stdin/stdout)
- Suitable for MCP client integration (Claude Desktop, API, etc.)

---

## Module Relationships Diagram

```
User/Claude
    │
    ▼
StdioServerTransport (index.ts) / StreamableHTTPServerTransport (http.ts)
    │
    ▼
McpServer (server.ts)
    ├── listBooks()
    ├── getBookPage()         ──┐
    ├── getBookToc()          ──┤──→ api.ts (fetchCorpus) ──→ Dhee's Convex
    ├── searchBooks()         ──┘
    │
    ├── lookupWord()          ──→ paribhasha.ts (loadParibhasha) ──→ paribhasha.json
    │
    └── semanticSearch()      ──→ agentset.ts (searchKnowledgeBase)
                                      │
                                      ├──→ config.ts (getAgentsetConfig) ──→ .env
                                      │
                                      ├──→ Agentset SDK ──→ Agentset API
                                      │
                                      └──→ passages.ts (fold → trim → select)
```

---

## Code Organization Summary

**Single Responsibility:**
- `server.ts`: Tool registration, descriptions and the response envelope
- `index.ts` / `http.ts`: stdio and Streamable HTTP entry points
- `api.ts`: reads the books from Dhee's Convex
- `paribhasha.ts`: Loads the lexicon for the Node server
- `lexicon.ts` / `spelling.ts`: Match ranking, and one key per word however spelled
- `agentset.ts`: The Agentset client for the Node server
- `semantic.ts`: Semantic retrieval (fetch the pool, filter, rank, paginate)
- `passages.ts`: Chunk merging, sentence trimming and source diversity
- `books.ts`: Book codes
- `config.ts`: Configuration loading and validation

**Type Safety:**
- All async operations typed with TypeScript
- Zod schemas validate tool inputs
- Interface definitions prevent runtime errors

**Performance:**
- Paribhasha cached in memory after first load
- Linear scan over ~2,800 lexicon entries, ranked rather than filtered
- Semantic search ranks a fixed pool of 100 chunks; one Agentset call per request
- No persistent storage needed

**Usability:**
- 6 focused tools whose descriptions say when to call them
- Descriptive parameter names and help text
- One response envelope across all tools (compact JSON, `count` + `results`)
- Graceful error handling: `{"error": ...}` with `isError`
- Semantic search enhances discoverability

