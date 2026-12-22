/** `deltadb generate | check` (Node). Config: deltadb.config.ts exporting `default { drizzleDir, out, swiftOut?, importFrom?, schema? }`. */
import { spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { checkSchema, emit, generate } from "./core/generate.ts";
import type { DeltaSchema } from "./schema/index.ts";

export interface DeltaConfig {
  /** the folder drizzle-kit writes migrations to (contains meta/_journal.json) */
  drizzleDir: string;
  /** generated TS module (migrations + manifest) for the hub Worker and the clients */
  out: string;
  /** optional: Swift row types (stub) */
  swiftOut?: string;
  /** import path of the Migration type in the generated module (default "deltadb/migrate") */
  importFrom?: string;
  /** the schema from defineSchema(...): enables `check` (schema objects == migrations) */
  schema?: DeltaSchema<any>;
  /** synced tables (default: all) */
  tables?: string[];
  /** tables that live only on the hub: the generated module also exports `clientMigrations` without them */
  serverTables?: string[];
}
export const defineConfig = (c: DeltaConfig) => c;

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  const flag = (n: string) => rest.includes(n);
  const cfgPath = resolve(rest.find((a, i) => rest[i - 1] === "--config") ?? "deltadb.config.ts");
  if (!cmd || !["generate", "check"].includes(cmd)) { console.error("usage: deltadb generate [--kit] [--config file] | deltadb check [--config file]"); return 2; }
  const cfg = (await import(pathToFileURL(cfgPath).href)).default as DeltaConfig;
  const base = dirname(cfgPath);
  const drizzleDir = resolve(base, cfg.drizzleDir);
  if (cmd === "generate" && flag("--kit")) {
    const r = spawnSync("npx", ["drizzle-kit", "generate"], { cwd: base, stdio: "inherit" });
    if (r.status) return r.status;
  }
  const res = generate({ drizzleDir, tables: cfg.tables, serverTables: cfg.serverTables });
  const problems = cfg.schema ? checkSchema(res.manifest, cfg.schema.meta) : [];
  if (cmd === "check") {
    for (const p of problems) console.error("  " + p);
    console.log(problems.length ? `${problems.length} problem(s): run drizzle-kit generate, then deltadb generate` : `schema and ${res.migrations.length} migration(s) agree`);
    return problems.length ? 1 : 0;
  }
  if (problems.length) { for (const p of problems) console.error("  " + p); console.error("schema and migrations disagree: run drizzle-kit generate first (or deltadb generate --kit)"); return 1; }
  emit(res, { drizzleDir, tsOut: resolve(base, cfg.out), swiftOut: cfg.swiftOut ? resolve(base, cfg.swiftOut) : undefined, importFrom: cfg.importFrom });
  for (const m of res.migrations) console.log(`  ${m.tag}  ${m.compat}${m.data ? " +data" : ""}  (${m.statements.length} statements, ${m.capture.length} capture statements)`);
  console.log(`wrote ${cfg.out}${cfg.swiftOut ? " and " + cfg.swiftOut : ""}`);
  return 0;
}
