/**
 * What the user typed into the search box, as an FTS5 MATCH expression. FTS5's query language gives punctuation meaning (`Re:` is a
 * column filter, `-` is NOT), so typed text is never passed through raw: every word becomes a quoted phrase, all words must match, and
 * the last one matches as a prefix ("zebra" finds "zebracrossing") because the user is usually still typing it.
 * The same function builds the local query (device SQLite) and the server query (hub SQLite), so both mean the same thing.
 */
export function ftsQuery(typed: string): string | null {
  const words = typed.split(/[^\p{L}\p{N}_]+/u).filter((w) => w.length > 0);
  if (words.length === 0) return null;
  return words.map((w, i) => `"${w}"${i === words.length - 1 ? "*" : ""}`).join(" ");
}
