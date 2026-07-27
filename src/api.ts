import { getApiBaseUrl } from "./config.js";

const API_BASE_URL = getApiBaseUrl();

interface BookFull {
  id: number;
  title: string;
  author_name: string;
  total_pages: number;
  verification_status: string;
  category: string;
  cover_image_base64?: string;
  cover_file?: string;
}

interface Book {
  id: number;
  title: string;
  author_name: string;
  total_pages: number;
}

interface PageFull {
  book: number;
  page_no: number;
  hard_pageno: string;
  content: string;
  html_content: string;
  tables: Array<{ image: string }>;
  images: Array<{ image: string }>;
}

interface BookPageResponseFull {
  book: BookFull;
  page: PageFull;
  navigation: {
    has_next: boolean;
    has_previous: boolean;
    next_page: number | null;
    prev_page: number | null;
    total_pages: number;
    min_page: number;
    max_page: number;
  };
}

interface BookPageResponse {
  book_id: number;
  book_title: string;
  category: string;
  page_no: number;
  is_front_matter?: boolean;
  content: string;
  has_next: boolean;
  has_previous: boolean;
}

interface TocEntryFull {
  id: number;
  chapter_name: string;
  page_no: number;
  parent: number | null;
  order: number;
  children: TocEntryFull[];
}

interface TocEntry {
  chapter_name: string;
  page_no: number;
  is_front_matter?: boolean;
  children?: TocEntry[];
}

interface SearchResultFull {
  book_id: number;
  book_title: string;
  page_number: number;
  hard_pageno: string;
  snippet: string;
  query: string;
}

interface SearchResult {
  book_id: number;
  book_title: string;
  /** Named page_no to match get_book_page; negative on front matter. */
  page_no: number;
  /** Present and true only for front matter, which has no printed page number. */
  is_front_matter?: boolean;
  snippet: string;
  /** [start, length] of each query match within `snippet`, for clients that highlight. */
  match_offsets: Array<[number, number]>;
}

interface SearchResponseFull {
  count: number;
  next: string | null;
  previous: string | null;
  results: SearchResultFull[];
}

interface SearchResponse {
  count: number;
  current_page: number;
  total_pages: number;
  has_next: boolean;
  results: SearchResult[];
}

/**
 * Strip the API's presentation markup from a snippet, recording where the
 * matches were.
 *
 * The backend wraps every hit in `<span class="highlight">…</span>` and ignores
 * `highlight=false`. An LLM consumer cannot use the markup and pays for it on
 * every replay of the conversation, so the tags come off here and the caller
 * gets offsets it can decorate with instead.
 */
export function stripHighlights(snippet: string): {
  text: string;
  offsets: Array<[number, number]>;
} {
  const pattern = /<span class="highlight">(.*?)<\/span>/gs;
  const offsets: Array<[number, number]> = [];
  let text = "";
  let cursor = 0;

  for (let m = pattern.exec(snippet); m !== null; m = pattern.exec(snippet)) {
    text += snippet.slice(cursor, m.index);
    offsets.push([text.length, m[1].length]);
    text += m[1];
    cursor = m.index + m[0].length;
  }
  text += snippet.slice(cursor);

  return { text, offsets };
}

async function fetchApi<T>(endpoint: string): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    headers: {
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(
      `API request failed: ${response.status} ${response.statusText}`
    );
  }

  return response.json();
}

export async function listBooks(): Promise<Book[]> {
  const fullBooks = await fetchApi<BookFull[]>("/books/");
  return fullBooks.map((book) => ({
    id: book.id,
    title: book.title,
    author_name: book.author_name,
    total_pages: book.total_pages,
  }));
}

export async function getBookPage(
  bookId: number,
  pageNo: number = 1
): Promise<BookPageResponse> {
  const fullResponse = await fetchApi<BookPageResponseFull>(
    `/books/${bookId}/pages/${pageNo}/`
  );
  return {
    book_id: fullResponse.book.id,
    book_title: fullResponse.book.title,
    category: fullResponse.book.category,
    page_no: fullResponse.page.page_no,
    ...(fullResponse.page.page_no < 0 ? { is_front_matter: true } : {}),
    content: fullResponse.page.content,
    has_next: fullResponse.navigation.has_next,
    has_previous: fullResponse.navigation.has_previous,
  };
}

/**
 * The API's row id, parent id and sort order describe the database, not the
 * book — the nesting already carries the structure, so they are dropped.
 */
function simplifyToc(entry: TocEntryFull): TocEntry {
  return {
    chapter_name: entry.chapter_name,
    page_no: entry.page_no,
    ...(entry.page_no < 0 ? { is_front_matter: true } : {}),
    ...(entry.children?.length ? { children: entry.children.map(simplifyToc) } : {}),
  };
}

export async function getBookToc(bookId: number): Promise<TocEntry[]> {
  const full = await fetchApi<TocEntryFull[]>(`/books/${bookId}/toc/`);
  return full.map(simplifyToc);
}

export async function searchBooks(
  query: string,
  bookIds?: string,
  page: number = 1
): Promise<SearchResponse> {
  const params = new URLSearchParams({ q: query, highlight: "false" });
  if (bookIds) {
    params.append("book_ids", bookIds);
  }
  if (page > 1) {
    params.append("page", page.toString());
  }

  const fullResponse = await fetchApi<SearchResponseFull>(
    `/search/?${params.toString()}`
  );

  // A full page tells us the page size; on the last page the size is unknown
  // but the page count is simply the page we are on.
  const hasNext = fullResponse.next !== null;
  const totalPages = hasNext
    ? Math.ceil(fullResponse.count / Math.max(1, fullResponse.results.length))
    : page;

  return {
    count: fullResponse.count,
    current_page: page,
    total_pages: totalPages,
    has_next: hasNext,
    results: fullResponse.results.map((result) => {
      const { text, offsets } = stripHighlights(result.snippet);
      return {
        book_id: result.book_id,
        book_title: result.book_title,
        page_no: result.page_number,
        // Front matter is numbered -1, -2, -3 and has no printed page number;
        // flagging it stops the agent citing "page -2" to the reader.
        ...(result.page_number < 0 ? { is_front_matter: true } : {}),
        snippet: text,
        match_offsets: offsets,
      };
    }),
  };
}
