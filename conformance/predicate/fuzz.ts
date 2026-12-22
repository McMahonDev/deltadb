/**
 * Predicate parity: `match(row, expr)` (used by the hub to route diffs and by clients to decide what they hold) must give the
 * same answer as `sql(expr)` evaluated by SQLite (used for snapshots). Seeded random rows x random expressions, including NULLs,
 * mixed int/real/text values and booleans. Writes the first N cases as a language-neutral vector file for the Swift side.
 */
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { match, sql as predSql, type Expr, type Scalar } from "../../src/core/predicate.ts";

let seed = 20260615;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
const vals: Array<Scalar | null> = [null, 0, 1, 2, -1, 1.5, 10, "", "a", "b", "BN", "QB", "10", "B"];
const cols = ["a", "b", "c"];
const leaf = (): Expr => {
  const op = pick(["=", "!=", "<", "<=", ">", ">=", "in", "nin"] as const);
  if (op === "in" || op === "nin") return { f: pick(cols), op, v: Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => pick(vals.filter((x) => x !== null) as Scalar[])) };
  const v = pick(vals);
  return { f: pick(cols), op: op === "=" || op === "!=" ? op : op, v: (op === "=" || op === "!=") ? v : (v === null ? 1 : v) };
};
const expr = (d: number): Expr => {
  const r = rnd();
  if (d >= 3 || r < 0.5) return leaf();
  if (r < 0.7) return { and: Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => expr(d + 1)) };
  if (r < 0.9) return { or: Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => expr(d + 1)) };
  if (r < 0.97) return { not: expr(d + 1) };
  return { all: true };
};
const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, a, b, c)");
const rows: Array<Record<string, Scalar | null>> = [];
for (let i = 0; i < 40; i++) rows.push({ id: i, a: pick(vals), b: pick(vals), c: pick(vals) });
const ins = db.prepare("INSERT INTO t(id,a,b,c) VALUES (?,?,?,?)");
for (const r of rows) ins.run(r.id as number, r.a as any, r.b as any, r.c as any);
let cases = 0, bad = 0;
const out: Array<{ expr: Expr; matches: number[] }> = [];
for (let i = 0; i < 1500; i++) {
  const e = expr(0);
  const params: Array<string | number> = [];
  const w = predSql(e, params);
  const viaSql = (db.prepare(`SELECT id FROM t WHERE ${w} ORDER BY id`).all(...params) as Array<{ id: number }>).map((r) => r.id);
  const viaJs = rows.filter((r) => match(r as any, e)).map((r) => r.id as number);
  cases++;
  if (JSON.stringify(viaSql) !== JSON.stringify(viaJs)) { bad++; if (bad <= 5) console.log("MISMATCH", JSON.stringify(e), "\n  sql:", w, JSON.stringify(params), "\n  sqlRows", viaSql.join(","), "\n  jsRows ", viaJs.join(",")); }
  if (i < 200) out.push({ expr: e, matches: viaSql });
}
writeFileSync(new URL("vectors.json", import.meta.url), JSON.stringify({ rows, cases: out }, null, 1));
console.log(`${bad === 0 ? "PASS" : "FAIL"}  predicate match() == SQL on ${cases} random expressions x ${rows.length} rows (${bad} mismatches); wrote vectors.json (200 cases)`);
process.exit(bad ? 1 : 0);
