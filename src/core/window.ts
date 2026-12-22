/**
 * Windows (DESIGN 23): a slice of a big table that is "the first N rows of an order", kept live.
 *
 * A window is declared as a shape plus an order column and a size. The hub resolves the size ONCE into a **bound**, the key (order value,
 * primary key) of the last row of the window. After that the window is a stateless range, `where AND key is within bound`, so whether a row
 * is in it is a function of the row alone: enter and leave are per-row predicates on the before and after images, the hub keeps no per-window
 * row set, and a reconnect resumes with the bound the client holds. Newer rows simply enter (the window grows), nothing slides out; the
 * client narrows (`trim`) or widens (`more`) it on request. JS and SQL agree on the order: numbers before text, text by code point (which is
 * SQLite's BINARY collation on UTF-8), ties by primary key in the same direction.
 */
import { q } from "./db.ts";
import type { Row } from "./db.ts";

export type Dir = "asc" | "desc";
/** the key of one row in a window's order: the order column's value, then the primary key */
export interface Bound { s: number | string; i: string }
/** What the app declares. */
export interface WindowSpec {
  /** the order column (NOT NULL; an index must cover the shape's equality columns followed by it) */
  order: string;
  /** "desc" = newest first when the column is a time. Default "asc". */
  dir?: Dir;
  /** the first size of the window in rows */
  limit: number;
  /** rows per request when growing or refilling (default: limit; the hub caps a request at `maxWindowRows`) */
  page?: number;
  /** CLIENT ONLY, never sent: keep growing until every matching row is held ("keep everything"), and never trim */
  whole?: boolean;
  /** CLIENT ONLY, never sent: how far past the target the window may grow before the client trims it back (default max(20, target / 4)) */
  slack?: number;
}
/** What travels: the declaration plus where the window ends now. `bound` absent = not resolved yet; null = unbounded (complete). */
export interface WireWindow extends WindowSpec { bound?: Bound | null }
/** The hub's answer for one window (`sync.wins`, `subsync.bound`/`remaining`). */
export interface WinState { id: string; bound: Bound | null; remaining: number }

const fix = (c: number) => (c >= 0xe000 ? c - 0x800 : c >= 0xd800 ? c + 0x2000 : c);
/** Compare strings by code point, which is the order of their UTF-8 bytes (SQLite's BINARY collation); `<` on JS strings compares UTF-16 units. */
export function cmpText(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i), y = b.charCodeAt(i);
    if (x !== y) return fix(x) < fix(y) ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}
const cmpVal = (a: number | string, b: number | string) => {
  const ta = typeof a === "string", tb = typeof b === "string";
  if (ta !== tb) return ta ? 1 : -1; // numbers before text, as SQLite orders them
  return ta ? cmpText(a as string, b as string) : (a as number) < (b as number) ? -1 : (a as number) > (b as number) ? 1 : 0;
};
export const cmpKey = (a: Bound, b: Bound) => cmpVal(a.s, b.s) || cmpText(a.i, b.i);
export function keyOf(row: Row, w: WindowSpec, pk: string): Bound {
  const s = row[w.order];
  return { s: typeof s === "boolean" ? Number(s) : (s as number | string), i: String(row[pk]) };
}
/** Is the row inside the window's range? (The shape's `where` is checked separately.) An unresolved or unbounded window contains every row. */
export function inWindow(row: Row, w: WireWindow | undefined, pk: string): boolean {
  if (!w || !w.bound) return true;
  const c = cmpKey(keyOf(row, w, pk), w.bound);
  return (w.dir ?? "asc") === "desc" ? c >= 0 : c <= 0;
}
/** Is this row's key strictly beyond the bound, in the direction the window grows? */
export function beyond(row: Row, w: WireWindow, bound: Bound, pk: string): boolean {
  const c = cmpKey(keyOf(row, w, pk), bound);
  return (w.dir ?? "asc") === "desc" ? c < 0 : c > 0;
}

/** SQL for the same predicates (`t.` is not used: the caller queries one table). Params receive the bound's two values. */
export function withinSql(w: WireWindow, pk: string, bound: Bound, params: Array<string | number>): string {
  params.push(bound.s, bound.i);
  return `(${q(w.order)}, ${q(pk)}) ${(w.dir ?? "asc") === "desc" ? ">=" : "<="} (?, ?)`;
}
export function beyondSql(w: WireWindow, pk: string, bound: Bound, params: Array<string | number>): string {
  params.push(bound.s, bound.i);
  return `(${q(w.order)}, ${q(pk)}) ${(w.dir ?? "asc") === "desc" ? "<" : ">"} (?, ?)`;
}
export function orderSql(w: WindowSpec, pk: string, alias = ""): string {
  const d = (w.dir ?? "asc") === "desc" ? "DESC" : "ASC", p = alias ? alias + "." : "";
  return `${p}${q(w.order)} ${d}, ${p}${q(pk)} ${d}`;
}
/** The declaration without its runtime state: what identifies a window across sessions (the size and the bound change as it grows). */
export const specSig = (w: WindowSpec | undefined) => (w ? JSON.stringify([w.order, w.dir ?? "asc"]) : "");
/** What goes on the wire: no client-only fields; the bound as this client holds it (absent = not resolved yet). */
export function wireWindow(w: WindowSpec, limit: number, bound: Bound | null | undefined): WireWindow {
  return { order: w.order, dir: w.dir ?? "asc", limit, ...(w.page ? { page: w.page } : {}), ...(bound !== undefined ? { bound } : {}) };
}
