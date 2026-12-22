DROP TRIGGER IF EXISTS "_dd_draft_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_draft_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_draft_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_draft_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_i" AFTER INSERT ON "draft" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'status', NEW."status", 'rounds', NEW."rounds", 'current_pick', NEW."current_pick", 'order', NEW."order"), (SELECT v FROM _dd_row WHERE tbl = 'draft' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_u" AFTER UPDATE ON "draft" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."status" IS NOT NEW."status" OR OLD."rounds" IS NOT NEW."rounds" OR OLD."current_pick" IS NOT NEW."current_pick" OR OLD."order" IS NOT NEW."order")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'status', OLD."status", 'rounds', OLD."rounds", 'current_pick', OLD."current_pick", 'order', OLD."order"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'status', NEW."status", 'rounds', NEW."rounds", 'current_pick', NEW."current_pick", 'order', NEW."order"), (SELECT v FROM _dd_row WHERE tbl = 'draft' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_d" AFTER DELETE ON "draft" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'status', OLD."status", 'rounds', OLD."rounds", 'current_pick', OLD."current_pick", 'order', OLD."order"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'draft' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_k" BEFORE UPDATE OF "id" ON "draft" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of draft is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_draft_pick_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_draft_pick_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_draft_pick_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_draft_pick_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_pick_i" AFTER INSERT ON "draft_pick" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft_pick', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'draft_id', NEW."draft_id", 'league_id', NEW."league_id", 'overall', NEW."overall", 'round', NEW."round", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'picked_by', NEW."picked_by", 'picked_at', NEW."picked_at"), (SELECT v FROM _dd_row WHERE tbl = 'draft_pick' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_pick_u" AFTER UPDATE ON "draft_pick" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."draft_id" IS NOT NEW."draft_id" OR OLD."league_id" IS NOT NEW."league_id" OR OLD."overall" IS NOT NEW."overall" OR OLD."round" IS NOT NEW."round" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."player_id" IS NOT NEW."player_id" OR OLD."picked_by" IS NOT NEW."picked_by" OR OLD."picked_at" IS NOT NEW."picked_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft_pick', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'draft_id', OLD."draft_id", 'league_id', OLD."league_id", 'overall', OLD."overall", 'round', OLD."round", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'picked_by', OLD."picked_by", 'picked_at', OLD."picked_at"), json_object('id', NEW."id", 'draft_id', NEW."draft_id", 'league_id', NEW."league_id", 'overall', NEW."overall", 'round', NEW."round", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'picked_by', NEW."picked_by", 'picked_at', NEW."picked_at"), (SELECT v FROM _dd_row WHERE tbl = 'draft_pick' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_pick_d" AFTER DELETE ON "draft_pick" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft_pick', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'draft_id', OLD."draft_id", 'league_id', OLD."league_id", 'overall', OLD."overall", 'round', OLD."round", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'picked_by', OLD."picked_by", 'picked_at', OLD."picked_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'draft_pick' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_pick_k" BEFORE UPDATE OF "id" ON "draft_pick" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of draft_pick is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_fantasy_team_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_fantasy_team_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_fantasy_team_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_fantasy_team_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_fantasy_team_i" AFTER INSERT ON "fantasy_team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'fantasy_team', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'name', NEW."name", 'abbr', NEW."abbr", 'waiver_priority', NEW."waiver_priority", 'faab_remaining', NEW."faab_remaining"), (SELECT v FROM _dd_row WHERE tbl = 'fantasy_team' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_fantasy_team_u" AFTER UPDATE ON "fantasy_team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."name" IS NOT NEW."name" OR OLD."abbr" IS NOT NEW."abbr" OR OLD."waiver_priority" IS NOT NEW."waiver_priority" OR OLD."faab_remaining" IS NOT NEW."faab_remaining")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'fantasy_team', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'name', OLD."name", 'abbr', OLD."abbr", 'waiver_priority', OLD."waiver_priority", 'faab_remaining', OLD."faab_remaining"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'name', NEW."name", 'abbr', NEW."abbr", 'waiver_priority', NEW."waiver_priority", 'faab_remaining', NEW."faab_remaining"), (SELECT v FROM _dd_row WHERE tbl = 'fantasy_team' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_fantasy_team_d" AFTER DELETE ON "fantasy_team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'fantasy_team', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'name', OLD."name", 'abbr', OLD."abbr", 'waiver_priority', OLD."waiver_priority", 'faab_remaining', OLD."faab_remaining"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'fantasy_team' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_fantasy_team_k" BEFORE UPDATE OF "id" ON "fantasy_team" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of fantasy_team is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_member_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_member_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_member_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_member_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_league_member_i" AFTER INSERT ON "league_member" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league_member', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'user_id', NEW."user_id", 'role', NEW."role", 'team_id', NEW."team_id"), (SELECT v FROM _dd_row WHERE tbl = 'league_member' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_member_u" AFTER UPDATE ON "league_member" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."user_id" IS NOT NEW."user_id" OR OLD."role" IS NOT NEW."role" OR OLD."team_id" IS NOT NEW."team_id")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league_member', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'user_id', OLD."user_id", 'role', OLD."role", 'team_id', OLD."team_id"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'user_id', NEW."user_id", 'role', NEW."role", 'team_id', NEW."team_id"), (SELECT v FROM _dd_row WHERE tbl = 'league_member' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_member_d" AFTER DELETE ON "league_member" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league_member', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'user_id', OLD."user_id", 'role', OLD."role", 'team_id', OLD."team_id"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'league_member' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_member_k" BEFORE UPDATE OF "id" ON "league_member" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of league_member is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lineup_lock_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lineup_lock_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lineup_lock_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lineup_lock_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_lineup_lock_i" AFTER INSERT ON "lineup_lock" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lineup_lock', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'period', NEW."period", 'slot', NEW."slot"), (SELECT v FROM _dd_row WHERE tbl = 'lineup_lock' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lineup_lock_u" AFTER UPDATE ON "lineup_lock" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."player_id" IS NOT NEW."player_id" OR OLD."period" IS NOT NEW."period" OR OLD."slot" IS NOT NEW."slot")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lineup_lock', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'period', OLD."period", 'slot', OLD."slot"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'period', NEW."period", 'slot', NEW."slot"), (SELECT v FROM _dd_row WHERE tbl = 'lineup_lock' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lineup_lock_d" AFTER DELETE ON "lineup_lock" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lineup_lock', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'period', OLD."period", 'slot', OLD."slot"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'lineup_lock' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lineup_lock_k" BEFORE UPDATE OF "id" ON "lineup_lock" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of lineup_lock is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_player_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_player_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_player_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_player_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_player_i" AFTER INSERT ON "player" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'name', NEW."name", 'positions', NEW."positions", 'pro_team_id', NEW."pro_team_id", 'active', NEW."active", 'adp', NEW."adp"), (SELECT v FROM _dd_row WHERE tbl = 'player' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_u" AFTER UPDATE ON "player" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."name" IS NOT NEW."name" OR OLD."positions" IS NOT NEW."positions" OR OLD."pro_team_id" IS NOT NEW."pro_team_id" OR OLD."active" IS NOT NEW."active" OR OLD."adp" IS NOT NEW."adp")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'name', OLD."name", 'positions', OLD."positions", 'pro_team_id', OLD."pro_team_id", 'active', OLD."active", 'adp', OLD."adp"), json_object('id', NEW."id", 'name', NEW."name", 'positions', NEW."positions", 'pro_team_id', NEW."pro_team_id", 'active', NEW."active", 'adp', NEW."adp"), (SELECT v FROM _dd_row WHERE tbl = 'player' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_d" AFTER DELETE ON "player" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'name', OLD."name", 'positions', OLD."positions", 'pro_team_id', OLD."pro_team_id", 'active', OLD."active", 'adp', OLD."adp"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'player' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_k" BEFORE UPDATE OF "id" ON "player" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of player is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_roster_entry_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_roster_entry_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_roster_entry_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_roster_entry_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_roster_entry_i" AFTER INSERT ON "roster_entry" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'roster_entry', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'slot', NEW."slot", 'acquired_via', NEW."acquired_via", 'acquired_at', NEW."acquired_at", 'note', NEW."note"), (SELECT v FROM _dd_row WHERE tbl = 'roster_entry' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_roster_entry_u" AFTER UPDATE ON "roster_entry" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."player_id" IS NOT NEW."player_id" OR OLD."slot" IS NOT NEW."slot" OR OLD."acquired_via" IS NOT NEW."acquired_via" OR OLD."acquired_at" IS NOT NEW."acquired_at" OR OLD."note" IS NOT NEW."note")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'roster_entry', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'slot', OLD."slot", 'acquired_via', OLD."acquired_via", 'acquired_at', OLD."acquired_at", 'note', OLD."note"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'slot', NEW."slot", 'acquired_via', NEW."acquired_via", 'acquired_at', NEW."acquired_at", 'note', NEW."note"), (SELECT v FROM _dd_row WHERE tbl = 'roster_entry' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_roster_entry_d" AFTER DELETE ON "roster_entry" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'roster_entry', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'slot', OLD."slot", 'acquired_via', OLD."acquired_via", 'acquired_at', OLD."acquired_at", 'note', OLD."note"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'roster_entry' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_roster_entry_k" BEFORE UPDATE OF "id" ON "roster_entry" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of roster_entry is immutable (delete and insert instead)');
END;
