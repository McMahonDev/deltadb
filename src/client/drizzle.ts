/**
 * Drizzle over a deltadb scope: `const db = drizzleFor(scope, { schema })`. Reads run on the local database; every write (insert,
 * update, delete) is applied locally at once and queued for the hub; `db.batch([...])` is ONE atomic write (one batch on the hub,
 * all or nothing, the unit of conflict detection and of rejection).
 */
import { drizzle, type SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import type { DrizzleConfig } from "drizzle-orm";
import type { DeltaDb } from "./api.ts";

export function drizzleFor<TSchema extends Record<string, unknown> = Record<string, never>>(scope: DeltaDb, config?: DrizzleConfig<TSchema>): SqliteRemoteDatabase<TSchema> {
  const shape = (rows: any[][], method: string) => ({ rows: method === "get" ? (rows[0] ?? (undefined as any)) : rows });
  return drizzle<TSchema>(
    async (sql, params, method) => shape(await scope.execute(sql, params), method),
    async (queries) => {
      const out = await scope.batch(queries.map((q) => ({ sql: q.sql, params: q.params })));
      return out.map((rows, i) => shape(rows, queries[i].method));
    },
    config,
  );
}
