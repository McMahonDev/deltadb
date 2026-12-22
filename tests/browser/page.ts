/** The page side of the browser test app: exposes the library on window for Playwright to drive. */
import { eq, sql } from "drizzle-orm";
import { drizzleFor } from "../../src/client/drizzle.ts";
import { openDeltaWeb } from "../../src/client/web/leader.ts";
import { leagueActions } from "../../examples/benchwarmer-league/actions.ts";
import * as leagueSchema from "../../examples/benchwarmer-league/schema.ts";
import { screens } from "../../examples/benchwarmer-league/screens.ts";
import * as tables from "../fixtures/todo/schema.ts";
import * as mailShapes from "../../examples/mail-proving-ground/shapes.ts";

const q = new URL(location.href).searchParams;
const workerUrl = "worker.js?" + new URLSearchParams({ hub: q.get("hub")!, user: q.get("user") ?? "alice", device: q.get("device") ?? "dev", app: q.get("app") ?? "todo", max: q.get("max") ?? "8", idle: q.get("idle") ?? "30000" });
(window as any).dd = {
  async open(opts: { staleMs?: number; beatMs?: number } = {}) {
    const d = await openDeltaWeb({ name: "test-" + (q.get("ns") ?? "x"), createWorker: () => new Worker(workerUrl, { type: "module" }), ...opts });
    (window as any).delta = d;
    return d.tabId;
  },
  drizzle: (scope: any) => drizzleFor(scope),
  tables, eq, sql,
  /** the mail client's slices: windows over the messages */
  mail: mailShapes,
  /** the Benchwarmer client: the screens' slices, and the typed actions over a scope handle */
  screens,
  leagueActions: (h: any, env: { userId: string; teamId: string | null; leagueId: string }) => leagueActions({ db: drizzleFor(h, { schema: leagueSchema }), now: () => Date.now(), uuid: () => crypto.randomUUID(), ...env }),
};
document.title = "ready";
