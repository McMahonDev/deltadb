/**
 * Frame-level conformance runner. Replays the JSON transcripts in this folder against an implementation under test.
 *
 *   client.json  what a CLIENT does: local writes, frames received from the hub, connection changes; and what it must answer with
 *                (frames it sends, rows in its local database, its status). The hub frames in it were recorded from the real hub.
 *                A Swift (or any other) client passes when it reproduces every `expect`, byte for byte on the frames (after JSON parse).
 *   hub.json     what a HUB does: client frames in, server frames out, per socket. For a second implementation of the hub.
 *
 * Both formats are described in PROTOCOL.md section 12.1. This TypeScript runner is the reference implementation
 * of "replay"; the Swift runner mirrors it step by step.
 */
import { Replica } from "../../src/client/replica.ts";
import type { Conn, Row } from "../../src/core/db.ts";
import type { Migration } from "../../src/core/migrate.ts";
import type { Sub } from "../../src/core/protocol.ts";
import { createTestHub, type FakeSocket } from "../../src/server/testing.ts";
import type { HubConfig, Principal } from "../../src/server/core.ts";

export interface Expect { sent: any[]; rows: Record<string, Row[]>; status: string; pending: number; lastSeq: number | null; rejections: Array<{ batchId: string; reason: string; detail: string; opIndex?: number; tables: string[] }>; reconnect: boolean; errors: Array<{ code: string }>; windows?: unknown[] }
export type Step =
  | { connect: true; expect: Expect }
  | { disconnect: true; expect: Expect }
  | { recv: any; expect: Expect }
  | { write: Array<{ sql: string; params?: any[] }>; expect: Expect }
  | { addSub: Sub; expect: Expect }
  | { removeSub: string; expect: Expect }
  | { extend: { id: string; more?: number }; expect: Expect }
  | { shrink: { id: string; n: number }; expect: Expect }
  | { pin: { id: string; on: boolean }; expect: Expect }
  | { clock: number; expect?: undefined };
export interface ClientVector { name: string; about: string; clientId: string; now: number; uuids: string[]; subs: Sub[]; tables: string[]; steps: Step[] }
export interface ClientFile { version: 1; migrations: string; vectors: ClientVector[] }

export interface Result { name: string; ok: boolean; detail: string }

const sortKeys = (v: any): any => Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
export const same = (a: unknown, b: unknown) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const plain = (rows: Row[]) => rows.map((r) => ({ ...r }));

/** Everything a step's `expect` checks, read from a replica (used to record AND to verify). */
export function observe(replica: Replica, tables: string[], pkOf: (t: string) => string, emitted: any[], reconnect: boolean, seenRejections: number, seenErrors: number): Expect {
  const rows: Record<string, Row[]> = {};
  for (const t of tables) rows[t] = plain(replica.all<Row>(`SELECT * FROM "${t}" ORDER BY "${pkOf(t)}"`));
  return {
    sent: emitted, rows, status: replica.status, pending: replica.pendingBatches(), lastSeq: replica.lastSeq,
    rejections: replica.rejections.slice(seenRejections).map((r) => ({ batchId: r.batchId, reason: r.reason, detail: r.detail, ...(r.opIndex !== undefined ? { opIndex: r.opIndex } : {}), tables: r.tables })),
    reconnect, errors: replica.errors.slice(seenErrors).map((e) => ({ code: e.code })),
    // only a client that holds windows has this key, so the vectors of a client without windows are unchanged
    ...(replica.windows().length ? { windows: replica.windows().map((w) => ({ id: w.id, held: w.held, target: w.target === Infinity ? "pinned" : w.target, bound: w.bound === undefined ? "unresolved" : w.bound, remaining: w.remaining, complete: w.complete, loading: w.loading })) } : {}),
  };
}

export function runClientVector(v: ClientVector, migrations: Migration[], open: () => Conn, pkOf: (t: string) => string): Result {
  let clock = v.now;
  const uuids = [...v.uuids];
  let emitted: any[] = [], reconnect = false;
  const replica = new Replica({ db: open(), migrations, clientId: v.clientId, subs: v.subs, now: () => clock, uuid: () => uuids.shift() ?? `extra-${Math.random()}`, onReconnect: () => { reconnect = true; } });
  let seenRej = 0, seenErr = 0;
  const send = (text: string) => emitted.push(JSON.parse(text));
  for (let i = 0; i < v.steps.length; i++) {
    const s = v.steps[i];
    emitted = []; reconnect = false;
    if ("clock" in s) { clock = s.clock; continue; }
    if ("connect" in s) replica.connected(send);
    else if ("disconnect" in s) replica.disconnected();
    else if ("recv" in s) replica.receive(JSON.stringify(s.recv));
    else if ("write" in s) replica.write(() => { for (const st of s.write) replica.db.run(st.sql, st.params ?? []); });
    else if ("addSub" in s) replica.addSub(s.addSub);
    else if ("removeSub" in s) replica.removeSub(s.removeSub);
    else if ("extend" in s) replica.extend(s.extend.id, s.extend.more);
    else if ("shrink" in s) replica.shrink(s.shrink.id, s.shrink.n);
    else if ("pin" in s) replica.pin(s.pin.id, s.pin.on);
    const got = observe(replica, v.tables, pkOf, emitted, reconnect, seenRej, seenErr);
    seenRej = replica.rejections.length; seenErr = replica.errors.length;
    for (const k of Object.keys(got) as Array<keyof Expect>) {
      if (!same(got[k], s.expect![k])) return { name: v.name, ok: false, detail: `step ${i + 1} (${Object.keys(s)[0]}): ${k}: want ${JSON.stringify(s.expect![k])} got ${JSON.stringify(got[k])}` };
    }
  }
  return { name: v.name, ok: true, detail: "" };
}

// ---- hub transcripts ---------------------------------------------------------------------------------------------------------------
export type HubStep =
  | { connect: string; principal: Principal; expect: HubExpect }
  | { send: string; frame: any; expect: HubExpect }
  | { sendRaw: string; text: string; expect: HubExpect }
  | { close: string; expect: HubExpect }
  | { ingest: { key?: string; statements: Array<{ sql: string; params?: any[] }> }; expect: HubExpect }
  | { clock: number; expect?: undefined }
  | { restart: true; tamperEpoch?: boolean; expect: HubExpect };
/** frames each named socket received during the step, and the close it saw (if any) */
export type HubExpect = Record<string, { frames: any[]; closed?: { code: number } }>;
export interface HubVector { name: string; about: string; limits?: Record<string, number>; seed?: Array<{ sql: string; params?: any[] }>; steps: HubStep[] }
export interface HubFile { version: 1; config: string; start: number; vectors: HubVector[] }

export function runHubVector(v: HubVector, file: Pick<HubFile, "start">, makeConfig: (limits: Record<string, number>) => HubConfig): Result {
  const hub = createTestHub(() => makeConfig(v.limits ?? {}), { deterministic: true, start: file.start });
  if (v.seed) hub.core.ingest({ statements: v.seed });
  const socks = new Map<string, FakeSocket>();
  const take = (): HubExpect => { const out: HubExpect = {}; for (const [n, ws] of socks) { const frames = ws.take(); const closed = ws.closed; ws.closed = null; if (frames.length || closed) out[n] = { frames, ...(closed ? { closed: { code: closed.code } } : {}) }; } return out; };
  for (let i = 0; i < v.steps.length; i++) {
    const s = v.steps[i];
    if ("clock" in s) { hub.clock.now = s.clock; continue; }
    take();
    if ("connect" in s) socks.set(s.connect, hub.connect(s.principal));
    else if ("send" in s) hub.send(socks.get(s.send)!, s.frame);
    else if ("sendRaw" in s) hub.send(socks.get(s.sendRaw)!, s.text);
    else if ("close" in s) hub.close(socks.get(s.close)!);
    else if ("ingest" in s) hub.core.ingest(s.ingest);
    else if ("restart" in s) { if (s.tamperEpoch) hub.db.run(`UPDATE _dd_meta SET v = 'epoch-after-restore' WHERE k = 'epoch'`); hub.restart(); }
    const got = take();
    if (!same(got, s.expect)) return { name: v.name, ok: false, detail: `step ${i + 1} (${Object.keys(s)[0]}): want ${JSON.stringify(s.expect)} got ${JSON.stringify(got)}` };
  }
  return { name: v.name, ok: true, detail: "" };
}
