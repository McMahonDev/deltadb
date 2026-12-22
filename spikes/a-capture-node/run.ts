/** Spike A (node baseline): the capture vectors on node:sqlite (SQLite 3.53 here). */
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { nodeDb } from "../../src/core/db.ts";
import { runVectors } from "../../conformance/capture/runner.ts";

const dir = new URL("../../conformance/capture/", import.meta.url).pathname;
const file = JSON.parse(readFileSync(dir + "vectors.json", "utf8"));
const schema = readFileSync(dir + schemaName(file), "utf8");
const capture = readFileSync(dir + file.capture, "utf8");
function schemaName(f: any) { return f.schema as string; }

const res = runVectors(() => {
  const d = new DatabaseSync(":memory:");
  const db = nodeDb(d);
  return { db, exec: (s: string) => d.exec(s), tx: (fn) => { d.exec("BEGIN"); try { const r = fn(); d.exec("COMMIT"); return r; } catch (e) { d.exec("ROLLBACK"); throw e; } } };
}, schema, capture, file);
const v = new DatabaseSync(":memory:").prepare("select sqlite_version() v").get() as any;
console.log(`node:sqlite ${v.v}`);
for (const r of res) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  " + r.detail : ""}`);
const bad = res.filter((r) => !r.ok).length;
console.log(`${res.length - bad}/${res.length} capture vectors passed on node:sqlite`);
process.exit(bad ? 1 : 0);
