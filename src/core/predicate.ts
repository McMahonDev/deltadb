/**
 * Shape and policy predicates: DATA, not code, so that TypeScript and Swift (and the server's SQL) agree.
 * Closed language: comparisons on one column of one row, combined with and / or / not. No joins, no subqueries.
 * Derived from livesync's `Pred` (proven there), extended with boolean combinators because read policies need `or`.
 */
import { q } from "./db.ts";
import type { Row } from "./db.ts";

export type Scalar = string | number | boolean;
export type PredOp = "=" | "!=" | "<" | "<=" | ">" | ">=" | "in" | "nin";
export interface Leaf { f: string; op: PredOp; v: Scalar | null | Scalar[] }
export type Expr = Leaf | { and: Expr[] } | { or: Expr[] } | { not: Expr } | { all: true };

export const MAX_IN = 200;
export const MAX_DEPTH = 6;

const rank = (a: Scalar | null) => (a === null ? 0 : typeof a === "string" ? 2 : 1);
/** SQLite ordering for the values we allow: NULL < numbers < text (booleans are 0/1). */
export function cmpScalar(a: Scalar | null, b: Scalar | null): number {
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (ra === 0) return 0;
  const x = typeof a === "boolean" ? Number(a) : a!;
  const y = typeof b === "boolean" ? Number(b) : b!;
  return x < y ? -1 : x > y ? 1 : 0;
}

const norm = (v: unknown): Scalar | null => (typeof v === "boolean" ? Number(v) : typeof v === "string" || typeof v === "number" ? v : null);

/** Does the row satisfy the expression? Mirrors `sql()` below (SQLite semantics). */
export function match(row: Row, e: Expr, depth = 0): boolean {
  if (depth > MAX_DEPTH) throw new Error("predicate too deep");
  if ("all" in e) return true;
  if ("and" in e) return e.and.every((x) => match(row, x, depth + 1));
  if ("or" in e) return e.or.some((x) => match(row, x, depth + 1));
  if ("not" in e) return !match(row, e.not, depth + 1);
  const raw = norm(row[e.f]);
  const absent = raw === null;
  const inList = () => !absent && (e.v as Scalar[]).some((y) => norm(y) === raw);
  switch (e.op) {
    case "=": return e.v === null ? absent : !absent && norm(e.v as Scalar) === raw;
    case "!=": return e.v === null ? !absent : absent || norm(e.v as Scalar) !== raw;
    case "in": return inList();
    case "nin": return !inList();
    default: {
      if (absent) return false;
      const c = cmpScalar(raw, norm(e.v as Scalar));
      return e.op === "<" ? c < 0 : e.op === "<=" ? c <= 0 : e.op === ">" ? c > 0 : c >= 0;
    }
  }
}

/** SQL text for the expression over real columns (`params` receives the bound values in order). */
export function sql(e: Expr, params: Array<string | number>, depth = 0): string {
  if (depth > MAX_DEPTH) throw new Error("predicate too deep");
  if ("all" in e) return "1";
  if ("and" in e) return e.and.length ? `(${e.and.map((x) => sql(x, params, depth + 1)).join(" AND ")})` : "1";
  if ("or" in e) return e.or.length ? `(${e.or.map((x) => sql(x, params, depth + 1)).join(" OR ")})` : "0";
  // SQL is three-valued: NOT NULL is NULL (row excluded). match() is two-valued, so an unknown inner result counts as false first.
  if ("not" in e) return `(NOT COALESCE(${sql(e.not, params, depth + 1)}, 0))`;
  const col = q(e.f);
  const val = (v: Scalar) => (typeof v === "boolean" ? Number(v) : v);
  switch (e.op) {
    case "=": if (e.v === null) return `${col} IS NULL`; params.push(val(e.v as Scalar)); return `${col} = ?`;
    case "!=": if (e.v === null) return `${col} IS NOT NULL`; params.push(val(e.v as Scalar)); return `${col} IS NOT ?`;
    case "in": case "nin": {
      const list = e.v as Scalar[];
      if (list.length > MAX_IN) throw new Error("in-list too long");
      if (!list.length) return e.op === "in" ? "0" : "1";
      params.push(...list.map(val));
      const marks = list.map(() => "?").join(",");
      return e.op === "in" ? `${col} IN (${marks})` : `(${col} IS NULL OR ${col} NOT IN (${marks}))`;
    }
    default: params.push(val(e.v as Scalar)); return `${col} ${e.op} ?`;
  }
}

/** Convenience builders. */
export const eq = (f: string, v: Scalar | null): Leaf => ({ f, op: "=", v });
export const and = (...x: Expr[]): Expr => ({ and: x });
export const or = (...x: Expr[]): Expr => ({ or: x });
export const inList = (f: string, v: Scalar[]): Leaf => ({ f, op: "in", v });
