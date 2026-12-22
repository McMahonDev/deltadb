/** Seeds 10 small fake league scopes (2,500 players, 12 teams, 300 roster rows each) on the hub named by HUB_URL/HUB_KEY. */
import { writeFileSync } from "node:fs";
import { admin, REMOTE } from "../hub-worker/shared.ts";
if (!REMOTE) throw new Error("set HUB_URL and HUB_KEY");
const run = Date.now().toString(36);
const names: string[] = [];
for (let i = 1; i <= 10; i++) {
  const L = `SC${i}-${run}`; names.push(L);
  await admin(REMOTE.base, L, "ingest", { statements: [
    { sql: `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2500)
            INSERT INTO player(id, name, positions, pro_team_id, active, adp) SELECT printf('p%05d', x), 'Player ' || x, '["QB"]', 'T' || (x % 32), x % 5 != 0, x FROM c` },
    { sql: `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 12)
            INSERT INTO fantasy_team(id, league_id, name, abbr, waiver_priority) SELECT 't' || x, ?, 'Team ' || x, 'T' || x, x FROM c`, params: [L] },
    { sql: `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 300)
            INSERT INTO roster_entry(id, league_id, team_id, player_id, slot, acquired_via, acquired_at) SELECT 'r' || x, ?, 't' || (1 + x % 12), printf('p%05d', x), 'BN', 'draft', x FROM c`, params: [L] },
  ] });
}
writeFileSync(new URL("../../.tmp/scopes-seed.json", import.meta.url), JSON.stringify({ base: REMOTE.base.replace(/^https:\/\/[^.]+\.[^.]+\./, "https://<worker>."), names }));
writeFileSync(new URL("../../.tmp/scopes-seed.private.json", import.meta.url), JSON.stringify({ names }));
console.log("seeded", names.length, "scopes on", REMOTE.base.includes("127.0.0.1") ? "local workerd" : "the deployed Worker");
