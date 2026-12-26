/**
 * What each book is called by the tools: a short code a reader can recognise,
 * so an id that slips into a reply still says which book it means.
 *
 * The tables and the search index keep the row numbers of the database the
 * books came from. Those are translated here, at the edge, and nowhere else.
 * The numbers are still accepted, since older conversations carry them.
 */
const CODES: Record<number, string> = {
  138: "MVD", // मानव व्यवहार दर्शन
  139: "MKD", // मानव कर्म दर्शन
  144: "MABD", // मानव अभ्यास दर्शन
  140: "MAND", // मानव अनुभव दर्शन
  110: "SB", // समाधानात्मक भौतिकवाद
  142: "VJ", // व्यवहारात्मक जनवाद
  108: "AA", // अनुभवात्मक अध्यात्मवाद
  106: "VS", // व्यवहारवादी समाजशास्त्र
  109: "AS", // आवर्तनशील अर्थशास्त्र
  148: "MSM", // मानव संचेतनावादी मनोविज्ञान
  135: "MSSV", // मानवीय संविधान सूत्र व्याख्या
  107: "JVEP", // जीवन विद्या एक परिचय
  146: "SEP", // सहअस्तित्ववाद - एक परिचय
  147: "MTA", // मूल तत्व अवलोकन
  149: "SV", // सहअस्तित्ववादी विज्ञान (1999)
  150: "MDEP", // मध्यस्थ दर्शन - एक परिचय (1999)
  151: "PP1", // प्रारंभिक पाठमाला - भाग 1
  152: "SATSANG", // सत्संग (२००५)
};

const NUMBERS = new Map(Object.entries(CODES).map(([number, code]) => [code, Number(number)]));

/** A book's code. One added since keeps its number until it is given a code. */
export function codeOf(book: number): string {
  return CODES[book] ?? String(book);
}

/** The book a code or an old number stands for; null when it is neither. */
export function bookNumber(id: string): number | null {
  const wanted = id.trim().toUpperCase();
  if (/^\d+$/.test(wanted)) return Number(wanted);
  return NUMBERS.get(wanted) ?? null;
}

/** The entries of a comma-separated list, split into books and the rest. */
export function readBookIds(bookIds?: string): { books: number[]; junk: string[] } {
  const books = new Set<number>();
  const junk: string[] = [];
  for (const entry of (bookIds ?? "").split(",").map((id) => id.trim())) {
    if (entry === "") continue;
    const book = bookNumber(entry);
    if (book === null) junk.push(entry);
    else books.add(book);
  }
  return { books: [...books], junk };
}
