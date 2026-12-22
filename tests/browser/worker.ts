/** The app's owner Worker entry (what a real app ships). Configuration arrives in the Worker URL's query string. */
import { startOwner } from "../../src/client/web/owner.ts";
import { migrations as leagueMigrations } from "../../examples/benchwarmer-league/generated/league.ts";
import { migrations as sportMigrations } from "../../examples/benchwarmer-league/generated/sport.ts";
import { migrations as userMigrations } from "../../examples/benchwarmer-league/generated/user.ts";
import { migrations as todoMigrations } from "../fixtures/todo/generated.ts";
import { migrations as mailMigrations } from "../../examples/mail-proving-ground/generated/mail.ts";

/** NO_OPFS=1 (harness.ts): behave like a browser without OPFS (Android before 109) */
declare const __NO_OPFS__: boolean;
if (__NO_OPFS__) { for (const k of ["FileSystemFileHandle", "FileSystemDirectoryHandle", "FileSystemSyncAccessHandle"]) delete (self as any)[k]; delete (self as any).StorageManager.prototype.getDirectory; }

const q = new URL(self.location.href).searchParams;
const hub = q.get("hub")!, user = q.get("user") ?? "alice", device = q.get("device") ?? "dev";
// `app=league`: the Benchwarmer client. Scope keys are `league:<id>`, `sport:<id>`, `user:<id>`; each kind has its own client schema and its own Durable Object class.
const league = q.get("app") === "league";
// `app=mail`: the mail proving ground. Scope keys are `mail:<user>`; one Durable Object per user.
const mail = q.get("app") === "mail";
const kindOf = (scope: string) => scope.slice(0, scope.indexOf(":"));
void startOwner({
  migrations: mail ? mailMigrations : league ? (scope) => ({ league: leagueMigrations, sport: sportMigrations, user: userMigrations })[kindOf(scope) as "league"] : todoMigrations,
  url: mail ? (scope) => `${hub}/mail/${scope.slice(scope.indexOf(":") + 1)}/ws?token=${user}` : league ? (scope) => `${hub}/${kindOf(scope)}/${scope.slice(scope.indexOf(":") + 1)}/ws?token=${user}` : (scope) => `${hub}/todo/${scope}/ws?token=${user}:member`,
  clientId: (scope) => `${device}:${scope}`,
  maxActive: Number(q.get("max") ?? 8),
  idleMs: Number(q.get("idle") ?? 30_000),
  client: { backoff: { minMs: 200, maxMs: 1000 }, keepaliveMs: 5000 },
  wasmUrl: new URL("sqlite3.wasm", self.location.href).href,
});
