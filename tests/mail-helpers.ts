/** Shared fixtures of the window tests: a hub holding a synthetic mailbox, and clients with a window on it. */
import { Replica } from "../src/client/replica.ts";
import { Loopback } from "../src/client/loopback.ts";
import { openNodeDb } from "../src/core/node.ts";
import type { Sub } from "../src/core/protocol.ts";
import type { HubConfig, Principal } from "../src/server/core.ts";
import { createTestHub, type TestHub } from "../src/server/testing.ts";
import { migrations } from "../examples/mail-proving-ground/generated/mail.ts";
import { mailConfig, ownerOf } from "../examples/mail-proving-ground/config.ts";
import { messageBatches, mailboxPlan, smallSpec, type MailSpec } from "../examples/mail-proving-ground/generate.ts";
import { ingestMessages, ingestRowsOf } from "../examples/mail-proving-ground/ingest.ts";

export const casey: Principal = ownerOf("casey");

export function mailHub(total = 3000, extra: Partial<HubConfig> = {}, spec: MailSpec = smallSpec(total)): TestHub & { spec: MailSpec } {
  const hub = createTestHub(() => mailConfig(extra)) as TestHub & { spec: MailSpec };
  hub.spec = spec;
  const plan = mailboxPlan(spec);
  ingestRowsOf(hub.core, "accounts", "account", plan.accounts);
  ingestRowsOf(hub.core, "mailboxes", "mailbox", plan.mailboxes);
  let i = 0;
  for (const batch of messageBatches(spec, 1000)) ingestMessages(hub.core, `m${i++}`, batch);
  return hub;
}

let n = 0;
export function mailClient(hub: TestHub, subs: Sub[], opts: { clientId?: string; connect?: boolean; db?: ReturnType<typeof openNodeDb> } = {}) {
  const db = opts.db ?? openNodeDb();
  let ids = 0;
  const clientId = opts.clientId ?? `casey-${++n}`;
  const replica = new Replica({ db, migrations, clientId, subs, uuid: () => `${clientId}-b${++ids}`, now: () => hub.clock.now });
  const net = new Loopback(hub, replica, casey);
  if (opts.connect !== false) { net.connect(); net.pump(); }
  return { replica, net, db, clientId };
}

export const dates = (r: Replica, where = "1", params: any[] = []) => r.all<{ id: string; date: number }>(`SELECT id, date FROM message WHERE ${where} ORDER BY date DESC, id DESC`, params);
/** the first n messages of an order on the hub, the truth a window must equal */
export const hubTop = (hub: TestHub, where: string, n: number, params: any[] = []) => hub.db.all<{ id: string; date: number }>(`SELECT id, date FROM message WHERE ${where} ORDER BY date DESC, id DESC LIMIT ${n}`, params);
export const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);
