/**
 * Build step (`deltadb generate`, Node only): read a Drizzle migrations folder, replay it on a scratch SQLite, emit for each
 * migration the capture SQL (triggers) valid after it, classify it additive/breaking, and describe the resulting tables.
 * Output: a TS module (hub Worker + web client), one `NNNN_capture.sql` per migration (Swift and other clients, which just
 * execute files), and optionally Swift row types (STUB: structs only).
 */
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { captureSql, readTables, applySystemDdl } from "./capture.ts";
import { nodeDb } from "./db.ts";
import { copyTarget, type Migration } from "./migrate.ts";

export function splitStatements(sql: string): string[] {
  return sql.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
}

/**
 * Additive = only CREATE TABLE / CREATE INDEX / ALTER TABLE ... ADD COLUMN (nullable or with a constant default).
 * Anything else (DROP, RENAME, table rebuild, data UPDATE/INSERT/DELETE) is breaking: old clients cannot be served
 * from the new schema without an upgrade (and usually a resync).
 */
const noComments = (raw: string) => raw.replace(/^(\s*--[^\n]*\n)+/, "");
export function classify(statements: string[]): "additive" | "breaking" {
  for (const raw of statements) {
    const s = noComments(raw).replace(/\s+/g, " ").trim().toUpperCase();
    if (/^CREATE (UNIQUE )?INDEX /.test(s)) continue;
    if (/^CREATE TABLE /.test(s) && !s.includes("__NEW_")) continue;
    // full-text search (an FTS5 index and the triggers that keep it): derived data, nothing an old client needs to understand
    if (/^CREATE VIRTUAL TABLE \S*_FTS\S* USING FTS5/.test(s) || /^CREATE TRIGGER \S*_FTS_/.test(s)) continue;
    if (/^ALTER TABLE \S+ ADD (COLUMN )?/.test(s) && !(s.includes("NOT NULL") && !s.includes("DEFAULT"))) continue;
    if (/^PRAGMA /.test(s)) continue;
    return "breaking";
  }
  return "additive";
}

/** Does the migration change the DATA of existing rows (as opposed to rebuilding tables, which copies rows unchanged)? */
export function changesData(statements: string[]): boolean {
  return statements.some((raw) => {
    const s = noComments(raw).replace(/\s+/g, " ").trim();
    if (/^INSERT INTO [`"]?__new_/i.test(s) && copyTarget(s)) return false; // the rebuild copy
    if (/^INSERT INTO [`"]?\w*_fts\b/i.test(s)) return false; // filling a full-text index ('rebuild'): derived data, not a change of synced rows
    return /^(UPDATE|DELETE|INSERT|REPLACE)\b/i.test(s);
  });
}

export interface ManifestColumn { name: string; type: string; notNull: boolean; default: string | null; primary: boolean }
export interface Manifest { schemaIdx: number; tables: Array<{ name: string; pk: string; columns: ManifestColumn[] }> }

export interface GenerateOptions {
  drizzleDir: string;
  /** which tables are synced (default: all application tables) */
  tables?: string[];
  /** tables that exist only on the hub (secrets, queues, cursors): created by `migrations`, absent from `clientMigrations` */
  serverTables?: string[];
}
export interface GenerateResult { migrations: Migration[]; manifest: Manifest; serverTables: string[] }

const q = "[`\"\\[]?";
/**
 * The statements of a migration without the ones that only build, index, rebuild or fill the given tables (and their `__new_` rebuild
 * copies). A device then never even has the empty tables: their names and columns stay on the hub.
 */
export function withoutTables(statements: string[], names: string[]): string[] {
  if (!names.length) return statements;
  const alt = names.map((n) => n.replace(/[^\w]/g, "")).join("|");
  const target = new RegExp(`^(?:CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${q}\\w+${q}\\s+ON\\s+${q}(?:__new_)?(?:${alt})${q}(?![\\w])|CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${q}(?:__new_)?(?:${alt})${q}(?![\\w])|(?:ALTER|DROP)\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${q}(?:__new_)?(?:${alt})${q}(?![\\w])|INSERT\\s+INTO\\s+${q}(?:__new_)?(?:${alt})${q}(?![\\w])|(?:UPDATE|DELETE\\s+FROM)\\s+${q}(?:${alt})${q}(?![\\w]))`, "i");
  return statements.filter((raw) => !target.test(noComments(raw).replace(/\s+/g, " ").trim()));
}

export function generate(o: GenerateOptions): GenerateResult {
  const journal = JSON.parse(readFileSync(`${o.drizzleDir}/meta/_journal.json`, "utf8")) as { entries: Array<{ idx: number; tag: string }> };
  const scratch = new DatabaseSync(":memory:");
  const db = nodeDb(scratch);
  applySystemDdl(db);
  const out: Migration[] = [];
  for (const e of journal.entries) {
    const text = readFileSync(`${o.drizzleDir}/${e.tag}.sql`, "utf8");
    const statements = splitStatements(text);
    scratch.exec("PRAGMA foreign_keys = OFF");
    for (const s of statements) scratch.exec(s);
    const capture = captureSql(readTables(db, o.tables));
    out.push({ idx: e.idx, tag: e.tag, hash: createHash("sha256").update(text).digest("hex"), statements, capture, compat: classify(statements), data: changesData(statements) });
  }
  const tables = readTables(db, o.tables).map((t) => ({
    name: t.name, pk: t.pk,
    columns: db.all<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>(`PRAGMA table_info("${t.name}")`).map((c) => ({ name: c.name, type: c.type.toLowerCase(), notNull: !!c.notnull, default: c.dflt_value, primary: c.pk > 0 })),
  }));
  return { migrations: out, manifest: { schemaIdx: out.length ? out[out.length - 1].idx : -1, tables }, serverTables: o.serverTables ?? [] };
}

/** Differences between the Drizzle schema objects and what the migration folder produces ("you changed the schema, now run drizzle-kit generate"). */
export function checkSchema(manifest: Manifest, meta: Record<string, { pk: string; columns: Array<{ name: string }> }>): string[] {
  const problems: string[] = [];
  const have = new Map(manifest.tables.map((t) => [t.name, t]));
  for (const [name, t] of Object.entries(meta)) {
    const m = have.get(name);
    if (!m) { problems.push(`table ${name} is in the schema but no migration creates it`); continue; }
    if (m.pk !== t.pk) problems.push(`table ${name}: primary key is ${t.pk} in the schema but ${m.pk} in the migrations`);
    const mc = new Set(m.columns.map((c) => c.name)), sc = new Set(t.columns.map((c) => c.name));
    for (const c of sc) if (!mc.has(c)) problems.push(`column ${name}.${c} is in the schema but no migration adds it`);
    for (const c of mc) if (!sc.has(c)) problems.push(`column ${name}.${c} is in the migrations but not in the schema`);
  }
  for (const name of have.keys()) if (!meta[name]) problems.push(`table ${name} is created by the migrations but is not in defineSchema(...)`);
  return problems;
}

const swiftType = (t: string) => (/int|bool/.test(t) ? "Int64" : /real|float|doub|numeric/.test(t) ? "Double" : "String");
const camel = (s: string) => s.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
const pascal = (s: string) => { const c = camel(s); return c[0].toUpperCase() + c.slice(1); };
/** STUB: Codable row structs from the manifest (JSON columns come through as String). Real type generation is part of the Swift phase. */
export function swiftTypes(manifest: Manifest): string {
  const lines = ["// GENERATED by deltadb generate (stub). Do not edit.", "import Foundation", ""];
  for (const t of manifest.tables) {
    lines.push(`public struct ${pascal(t.name)}: Codable, Equatable, Sendable {`);
    for (const c of t.columns) lines.push(`    public var ${camel(c.name)}: ${swiftType(c.type)}${c.notNull ? "" : "?"}`);
    lines.push("    enum CodingKeys: String, CodingKey {");
    for (const c of t.columns) lines.push(`        case ${camel(c.name)} = "${c.name}"`);
    lines.push("    }", "}", "");
  }
  return lines.join("\n");
}

/** Write the generated artifacts. */
export function emit(r: GenerateResult, o: { drizzleDir: string; tsOut: string; swiftOut?: string; importFrom?: string }) {
  for (const m of r.migrations) writeFileSync(`${o.drizzleDir}/${m.tag.split("_")[0]}_capture.sql`, m.capture.join(";\n--> statement-breakpoint\n") + ";\n");
  mkdirSync(o.tsOut.replace(/\/[^/]*$/, "") || ".", { recursive: true });
  writeFileSync(o.tsOut, `// GENERATED by deltadb generate. Do not edit.\nimport type { Migration } from "${o.importFrom ?? "deltadb/migrate"}";\nexport const migrations: Migration[] = ${JSON.stringify(r.migrations, null, 1)};\nexport const manifest = ${JSON.stringify(r.manifest, null, 1)} as const;\n` +
    (r.serverTables.length ? `// the same migrations without the tables that live only on the hub (${r.serverTables.join(", ")}): what a device applies\nexport const clientMigrations: Migration[] = ${JSON.stringify(r.migrations.map((m) => ({ ...m, statements: withoutTables(m.statements, r.serverTables) })), null, 1)};\n` : ""));
  if (o.swiftOut) { mkdirSync(o.swiftOut.replace(/\/[^/]*$/, "") || ".", { recursive: true }); writeFileSync(o.swiftOut, swiftTypes(r.manifest)); }
}
