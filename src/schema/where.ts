/** Predicate builders that accept Drizzle columns (`eq(rosterEntry.teamId, "t1")`) or plain column names. */
import type { Expr, Leaf, Scalar } from "../core/predicate.ts";

type Col = string | { name: string };
const n = (c: Col) => (typeof c === "string" ? c : c.name);

export const eq = (c: Col, v: Scalar | null): Leaf => ({ f: n(c), op: "=", v });
export const ne = (c: Col, v: Scalar | null): Leaf => ({ f: n(c), op: "!=", v });
export const lt = (c: Col, v: Scalar): Leaf => ({ f: n(c), op: "<", v });
export const lte = (c: Col, v: Scalar): Leaf => ({ f: n(c), op: "<=", v });
export const gt = (c: Col, v: Scalar): Leaf => ({ f: n(c), op: ">", v });
export const gte = (c: Col, v: Scalar): Leaf => ({ f: n(c), op: ">=", v });
export const inList = (c: Col, v: Scalar[]): Leaf => ({ f: n(c), op: "in", v });
export const notIn = (c: Col, v: Scalar[]): Leaf => ({ f: n(c), op: "nin", v });
export const isNull = (c: Col): Leaf => ({ f: n(c), op: "=", v: null });
export const and = (...x: Expr[]): Expr => ({ and: x });
export const or = (...x: Expr[]): Expr => ({ or: x });
export const not = (x: Expr): Expr => ({ not: x });
export const all: Expr = { all: true };
