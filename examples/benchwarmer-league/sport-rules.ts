/** Rules for a sport's reference scope: every signed-in user reads everything, nobody writes (the ingest Worker does, over RPC). */
import { defineRules } from "../../src/schema/index.ts";
import { sportSchema } from "./index.ts";

export const sportRules = defineRules(sportSchema, {
  season: { read: true },
  pro_team: { read: true },
  player: { read: true },
  game: { read: true },
  player_game_stat: { read: true },
  projection: { read: true },
  game_play: { read: true },
});
