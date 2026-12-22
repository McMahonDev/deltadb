/**
 * Capture conformance vectors. Expectations are written BY HAND here (they are the spec); every runtime
 * (TypeScript/node, SQLite WASM in Chromium, Swift) must produce exactly these ops from exactly these statements.
 * `node --experimental-transform-types conformance/capture/build-vectors.ts` writes vectors.json and capture.sql.
 */
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { captureSql, readTables, SYSTEM_DDL, SYSTEM_DEFAULTS, applySystemDdl } from "../../src/core/capture.ts";
import { nodeDb } from "../../src/core/db.ts";
import { splitStatements } from "../../src/core/generate.ts";

const dir = new URL(".", import.meta.url).pathname;

// system.sql: the library's own tables (journal, versions), executed first by every runtime
writeFileSync(dir + "system.sql", [...SYSTEM_DDL, SYSTEM_DEFAULTS].join(";\n--> statement-breakpoint\n") + ";\n");
// capture.sql: the trigger file every runtime executes after schema.sql
{
  const d = new DatabaseSync(":memory:");
  const db = nodeDb(d);
  applySystemDdl(db);
  for (const s of splitStatements(readFileSync(dir + "schema.sql", "utf8"))) d.exec(s);
  writeFileSync(dir + "capture.sql", captureSql(readTables(db)).join(";\n--> statement-breakpoint\n") + ";\n");
}

const s = (sql: string, params: unknown[] = []) => ({ sql, params });
const T = (...stmts: ReturnType<typeof s>[]) => ({ stmts });
const wideRow = (over: Record<string, string | null> = {}) => {
  const r: Record<string, string | null> = { id: "w1" };
  for (let i = 1; i <= 40; i++) r[`c${String(i).padStart(2, "0")}`] = `v${i}`;
  return { ...r, ...over };
};

export const vectors = [
  {
    name: "insert-emits-full-row",
    txns: [T(s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','Taco Corp','TC',3)"))],
    expect: [[{ t: "team", k: "t1", o: "i", row: { id: "t1", name: "Taco Corp", abbr: "TC", waiver_priority: 3, faab_remaining: 100, autodraft: 0, note: null }, base: null }]],
  },
  {
    name: "update-emits-only-changed-columns-and-base",
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','Taco Corp','TC',3)")],
    versions: { "team:t1": 5 },
    txns: [T(s("UPDATE team SET faab_remaining = 90, note = 'bid' WHERE id = 't1'"))],
    expect: [[{ t: "team", k: "t1", o: "u", set: { faab_remaining: 90, note: "bid" }, base: 5 }]],
  },
  {
    name: "update-to-same-value-emits-nothing",
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','Taco Corp','TC',3)")],
    versions: { "team:t1": 5 },
    txns: [T(s("UPDATE team SET name = 'Taco Corp' WHERE id = 't1'"))],
    expect: [[]],
  },
  {
    name: "two-updates-one-txn-coalesce-keep-first-base",
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','Taco Corp','TC',3)")],
    versions: { "team:t1": 5 },
    txns: [T(s("UPDATE team SET name = 'A' WHERE id = 't1'"), s("UPDATE team SET abbr = 'AA' WHERE id = 't1'"), s("UPDATE team SET name = 'B' WHERE id = 't1'"))],
    expect: [[{ t: "team", k: "t1", o: "u", set: { name: "B", abbr: "AA" }, base: 5 }]],
  },
  {
    name: "update-then-revert-in-one-txn-emits-nothing",
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','Taco Corp','TC',3)")],
    versions: { "team:t1": 5 },
    txns: [T(s("UPDATE team SET name = 'A' WHERE id = 't1'"), s("UPDATE team SET name = 'Taco Corp' WHERE id = 't1'"))],
    expect: [[]],
  },
  {
    name: "insert-then-update-one-txn-is-one-insert",
    txns: [T(s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','X','X',1)"), s("UPDATE team SET name = 'Y' WHERE id = 't1'"))],
    expect: [[{ t: "team", k: "t1", o: "i", row: { id: "t1", name: "Y", abbr: "X", waiver_priority: 1, faab_remaining: 100, autodraft: 0, note: null }, base: null }]],
  },
  {
    name: "insert-then-delete-one-txn-emits-nothing",
    txns: [T(s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','X','X',1)"), s("DELETE FROM team WHERE id = 't1'"))],
    expect: [[]],
  },
  {
    name: "delete-emits-op-with-base",
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','Taco Corp','TC',3)")],
    versions: { "team:t1": 7 },
    txns: [T(s("DELETE FROM team WHERE id = 't1'"))],
    expect: [[{ t: "team", k: "t1", o: "d", base: 7 }]],
  },
  {
    name: "delete-then-insert-same-key-is-an-update",
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','Taco Corp','TC',3)")],
    versions: { "team:t1": 7 },
    txns: [T(s("DELETE FROM team WHERE id = 't1'"), s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','Taco Corp','TC',9)"))],
    expect: [[{ t: "team", k: "t1", o: "u", set: { waiver_priority: 9 }, base: 7 }]],
  },
  {
    name: "multi-table-txn-keeps-statement-order",
    txns: [
      T(
        s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','X','X',1)"),
        s("INSERT INTO roster_entry(id,team_id,player_id,slot,acquired_at) VALUES ('r1','t1','p1','BN',1000)"),
        s("INSERT INTO roster_entry(id,team_id,player_id,slot,acquired_at) VALUES ('r2','t1','p2','QB',1000)"),
      ),
    ],
    expect: [
      [
        { t: "team", k: "t1", o: "i", row: { id: "t1", name: "X", abbr: "X", waiver_priority: 1, faab_remaining: 100, autodraft: 0, note: null }, base: null },
        { t: "roster_entry", k: "r1", o: "i", row: { id: "r1", team_id: "t1", player_id: "p1", slot: "BN", acquired_at: 1000 }, base: null },
        { t: "roster_entry", k: "r2", o: "i", row: { id: "r2", team_id: "t1", player_id: "p2", slot: "QB", acquired_at: 1000 }, base: null },
      ],
    ],
  },
  {
    name: "bench-a-player-is-one-update",
    setup: [
      s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','X','X',1)"),
      s("INSERT INTO roster_entry(id,team_id,player_id,slot,acquired_at) VALUES ('r1','t1','p1','QB',1000)"),
    ],
    versions: { "team:t1": 2, "roster_entry:r1": 3 },
    txns: [T(s("UPDATE roster_entry SET slot = 'BN' WHERE player_id = ?", ["p1"]))],
    expect: [[{ t: "roster_entry", k: "r1", o: "u", set: { slot: "BN" }, base: 3 }]],
  },
  {
    name: "two-txns-are-two-batches",
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','X','X',1)")],
    versions: { "team:t1": 2 },
    txns: [T(s("UPDATE team SET name = 'A' WHERE id = 't1'")), T(s("UPDATE team SET name = 'B' WHERE id = 't1'"))],
    expect: [
      [{ t: "team", k: "t1", o: "u", set: { name: "A" }, base: 2 }],
      [{ t: "team", k: "t1", o: "u", set: { name: "B" }, base: 2 }],
    ],
  },
  {
    name: "wide-table-40-columns-update-one",
    setup: [s(`INSERT INTO wide(${Object.keys(wideRow()).join(",")}) VALUES (${Object.keys(wideRow()).map(() => "?").join(",")})`, Object.values(wideRow()))],
    versions: { "wide:w1": 1 },
    txns: [T(s("UPDATE wide SET c37 = 'changed', c02 = NULL WHERE id = 'w1'"))],
    expect: [[{ t: "wide", k: "w1", o: "u", set: { c37: "changed", c02: null }, base: 1 }]],
  },
  {
    name: "wide-table-40-columns-insert-full-image",
    txns: [T(s(`INSERT INTO wide(${Object.keys(wideRow()).join(",")}) VALUES (${Object.keys(wideRow()).map(() => "?").join(",")})`, Object.values(wideRow())))],
    expect: [[{ t: "wide", k: "w1", o: "i", row: wideRow(), base: null }]],
  },
  {
    name: "null-transitions-and-unicode-and-quotes",
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority,note) VALUES ('t1','X','X',1,'n')")],
    versions: { "team:t1": 2 },
    txns: [T(s("UPDATE team SET note = NULL, name = ? WHERE id = 't1'", ["Dan's \"Dynasty\" \u{1F3C8} \\ café"]))],
    expect: [[{ t: "team", k: "t1", o: "u", set: { note: null, name: "Dan's \"Dynasty\" \u{1F3C8} \\ café" }, base: 2 }]],
  },
  {
    name: "integer-primary-key-and-real-and-json-text",
    txns: [T(s("INSERT INTO note(id,body,score,settings) VALUES (42,'hi',1.5,?)", ['{"a":[1,2,{"b":null}]}']))],
    expect: [[{ t: "note", k: "42", o: "i", row: { id: 42, body: "hi", score: 1.5, settings: '{"a":[1,2,{"b":null}]}' }, base: null }]],
  },
  {
    name: "upsert-on-conflict-do-update-is-an-update",
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','X','X',1)")],
    versions: { "team:t1": 4 },
    txns: [T(s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','X','X',2) ON CONFLICT(id) DO UPDATE SET waiver_priority = excluded.waiver_priority"))],
    expect: [[{ t: "team", k: "t1", o: "u", set: { waiver_priority: 2 }, base: 4 }]],
  },
  {
    name: "insert-or-replace-with-recursive-triggers",
    pragma: ["PRAGMA recursive_triggers = ON"],
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','X','X',1)")],
    versions: { "team:t1": 4 },
    txns: [T(s("INSERT OR REPLACE INTO team(id,name,abbr,waiver_priority) VALUES ('t1','Z','X',1)"))],
    expect: [[{ t: "team", k: "t1", o: "u", set: { name: "Z" }, base: 4 }]],
  },
  {
    name: "fk-cascade-delete-is-captured",
    pragma: ["PRAGMA foreign_keys = ON"],
    setup: [
      s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','X','X',1)"),
      s("INSERT INTO roster_entry(id,team_id,player_id,slot,acquired_at) VALUES ('r1','t1','p1','QB',1000)"),
    ],
    versions: { "team:t1": 2, "roster_entry:r1": 3 },
    txns: [T(s("DELETE FROM team WHERE id = 't1'"))],
    // journal order = trigger firing order: the cascaded child delete fires inside the parent's delete, before the parent's AFTER trigger
    expect: [[{ t: "roster_entry", k: "r1", o: "d", base: 3 }, { t: "team", k: "t1", o: "d", base: 2 }]],
  },
  {
    name: "capture-off-writes-nothing-to-the-journal",
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','X','X',1)")],
    txns: [T(s("UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'"), s("UPDATE team SET name = 'quiet' WHERE id = 't1'"), s("UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'"))],
    expect: [[]],
  },
  {
    name: "primary-key-update-is-refused",
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','X','X',1)")],
    txns: [T(s("UPDATE team SET id = 't2' WHERE id = 't1'"))],
    expect: [{ error: "primary key" }],
  },
  {
    name: "check-constraint-rolls-the-whole-txn-back",
    setup: [s("INSERT INTO team(id,name,abbr,waiver_priority) VALUES ('t1','X','X',1)")],
    txns: [
      T(s("UPDATE team SET name = 'half' WHERE id = 't1'"), s("INSERT INTO roster_entry(id,team_id,player_id,slot,acquired_at) VALUES ('r1','t1','p1','NOPE',1)")),
    ],
    expect: [{ error: "CHECK" }],
  },
];

writeFileSync(dir + "vectors.json", JSON.stringify({ version: 1, system: "system.sql", schema: "schema.sql", capture: "capture.sql", vectors }, null, 1) + "\n");
console.log(`wrote ${vectors.length} vectors`);
