export type Book = {
  id: number;
  title: string;
  total_pages?: number;
  /** The last numbered page, when known: total_pages also counts front matter. */
  last_page?: number;
};

/**
 * Why a get_book_page failed, in terms the model can act on: which ids exist, or
 * which pages a real book has. Null when the book and page look valid, so the
 * server's own error stands — and when the list of books is empty, which means
 * the list couldn't be fetched, not that the id is wrong. During the December
 * 2026 outage that case told models a real book didn't exist.
 */
export function explainPageError(
  books: Book[],
  bookId: number,
  pageNo?: number,
  /** The book's first page: below zero when it has front matter. */
  firstPage?: number,
): string | null {
  if (books.length === 0) return null;
  const book = books.find((b) => b.id === bookId);
  if (!book) {
    const ids = books.map((b) => `${b.id} (${b.title})`).join(", ");
    return `There is no book with id ${bookId}. Book ids come from list_books or a search result; the books are: ${ids}. If this page number came from lookup_paribhasha, it is a page of Paribhasha Sanhita and can't be read here.`;
  }
  const last = book.last_page ?? book.total_pages;
  if (last === undefined || pageNo === undefined) return null;
  const frontMatter =
    firstPage !== undefined && firstPage < 0
      ? `, and front matter ${firstPage} to -1`
      : "";
  const range = `${book.title} has pages 1–${last}${frontMatter}; there is no page ${pageNo}.`;
  return pageNo > last
    ? `${range} If this page number came from lookup_paribhasha, it is a page of Paribhasha Sanhita, not of this book.`
    : range;
}
