DROP TRIGGER IF EXISTS "_dd_game_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_game_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_game_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_game_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_game_i" AFTER INSERT ON "game" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'game', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'sport', NEW."sport", 'season_id', NEW."season_id", 'period', NEW."period", 'kickoff_at', NEW."kickoff_at", 'home_team_id', NEW."home_team_id", 'away_team_id', NEW."away_team_id", 'status', NEW."status", 'clock', NEW."clock", 'quarter', NEW."quarter", 'status_detail', NEW."status_detail", 'home_score', NEW."home_score", 'away_score', NEW."away_score", 'home_win_prob', NEW."home_win_prob", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'game' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_game_u" AFTER UPDATE ON "game" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."sport" IS NOT NEW."sport" OR OLD."season_id" IS NOT NEW."season_id" OR OLD."period" IS NOT NEW."period" OR OLD."kickoff_at" IS NOT NEW."kickoff_at" OR OLD."home_team_id" IS NOT NEW."home_team_id" OR OLD."away_team_id" IS NOT NEW."away_team_id" OR OLD."status" IS NOT NEW."status" OR OLD."clock" IS NOT NEW."clock" OR OLD."quarter" IS NOT NEW."quarter" OR OLD."status_detail" IS NOT NEW."status_detail" OR OLD."home_score" IS NOT NEW."home_score" OR OLD."away_score" IS NOT NEW."away_score" OR OLD."home_win_prob" IS NOT NEW."home_win_prob" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'game', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'sport', OLD."sport", 'season_id', OLD."season_id", 'period', OLD."period", 'kickoff_at', OLD."kickoff_at", 'home_team_id', OLD."home_team_id", 'away_team_id', OLD."away_team_id", 'status', OLD."status", 'clock', OLD."clock", 'quarter', OLD."quarter", 'status_detail', OLD."status_detail", 'home_score', OLD."home_score", 'away_score', OLD."away_score", 'home_win_prob', OLD."home_win_prob", 'updated_at', OLD."updated_at"), json_object('id', NEW."id", 'sport', NEW."sport", 'season_id', NEW."season_id", 'period', NEW."period", 'kickoff_at', NEW."kickoff_at", 'home_team_id', NEW."home_team_id", 'away_team_id', NEW."away_team_id", 'status', NEW."status", 'clock', NEW."clock", 'quarter', NEW."quarter", 'status_detail', NEW."status_detail", 'home_score', NEW."home_score", 'away_score', NEW."away_score", 'home_win_prob', NEW."home_win_prob", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'game' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_game_d" AFTER DELETE ON "game" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'game', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'sport', OLD."sport", 'season_id', OLD."season_id", 'period', OLD."period", 'kickoff_at', OLD."kickoff_at", 'home_team_id', OLD."home_team_id", 'away_team_id', OLD."away_team_id", 'status', OLD."status", 'clock', OLD."clock", 'quarter', OLD."quarter", 'status_detail', OLD."status_detail", 'home_score', OLD."home_score", 'away_score', OLD."away_score", 'home_win_prob', OLD."home_win_prob", 'updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'game' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_game_k" BEFORE UPDATE OF "id" ON "game" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of game is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_game_play_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_game_play_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_game_play_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_game_play_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_game_play_i" AFTER INSERT ON "game_play" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'game_play', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'game_id', NEW."game_id", 'season_id', NEW."season_id", 'period', NEW."period", 'seq', NEW."seq", 'at', NEW."at", 'kind', NEW."kind", 'text', NEW."text", 'player_id', NEW."player_id", 'tail', NEW."tail"), (SELECT v FROM _dd_row WHERE tbl = 'game_play' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_game_play_u" AFTER UPDATE ON "game_play" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."game_id" IS NOT NEW."game_id" OR OLD."season_id" IS NOT NEW."season_id" OR OLD."period" IS NOT NEW."period" OR OLD."seq" IS NOT NEW."seq" OR OLD."at" IS NOT NEW."at" OR OLD."kind" IS NOT NEW."kind" OR OLD."text" IS NOT NEW."text" OR OLD."player_id" IS NOT NEW."player_id" OR OLD."tail" IS NOT NEW."tail")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'game_play', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'game_id', OLD."game_id", 'season_id', OLD."season_id", 'period', OLD."period", 'seq', OLD."seq", 'at', OLD."at", 'kind', OLD."kind", 'text', OLD."text", 'player_id', OLD."player_id", 'tail', OLD."tail"), json_object('id', NEW."id", 'game_id', NEW."game_id", 'season_id', NEW."season_id", 'period', NEW."period", 'seq', NEW."seq", 'at', NEW."at", 'kind', NEW."kind", 'text', NEW."text", 'player_id', NEW."player_id", 'tail', NEW."tail"), (SELECT v FROM _dd_row WHERE tbl = 'game_play' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_game_play_d" AFTER DELETE ON "game_play" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'game_play', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'game_id', OLD."game_id", 'season_id', OLD."season_id", 'period', OLD."period", 'seq', OLD."seq", 'at', OLD."at", 'kind', OLD."kind", 'text', OLD."text", 'player_id', OLD."player_id", 'tail', OLD."tail"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'game_play' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_game_play_k" BEFORE UPDATE OF "id" ON "game_play" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of game_play is immutable (delete and insert instead)');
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player', CAST(NEW."id" AS TEXT), 'i', NULL, json_set(json_object('id', NEW."id", 'sport', NEW."sport", 'name', NEW."name", 'first_name', NEW."first_name", 'last_name', NEW."last_name", 'positions', NEW."positions", 'pro_team_id', NEW."pro_team_id", 'active', NEW."active", 'injury_status', NEW."injury_status", 'injury_note', NEW."injury_note", 'depth_order', NEW."depth_order", 'jersey', NEW."jersey", 'rookie_year', NEW."rookie_year", 'headshot_url', NEW."headshot_url", 'adp', NEW."adp"), '$.updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'player' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_u" AFTER UPDATE ON "player" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."sport" IS NOT NEW."sport" OR OLD."name" IS NOT NEW."name" OR OLD."first_name" IS NOT NEW."first_name" OR OLD."last_name" IS NOT NEW."last_name" OR OLD."positions" IS NOT NEW."positions" OR OLD."pro_team_id" IS NOT NEW."pro_team_id" OR OLD."active" IS NOT NEW."active" OR OLD."injury_status" IS NOT NEW."injury_status" OR OLD."injury_note" IS NOT NEW."injury_note" OR OLD."depth_order" IS NOT NEW."depth_order" OR OLD."jersey" IS NOT NEW."jersey" OR OLD."rookie_year" IS NOT NEW."rookie_year" OR OLD."headshot_url" IS NOT NEW."headshot_url" OR OLD."adp" IS NOT NEW."adp" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player', CAST(NEW."id" AS TEXT), 'u', json_set(json_object('id', OLD."id", 'sport', OLD."sport", 'name', OLD."name", 'first_name', OLD."first_name", 'last_name', OLD."last_name", 'positions', OLD."positions", 'pro_team_id', OLD."pro_team_id", 'active', OLD."active", 'injury_status', OLD."injury_status", 'injury_note', OLD."injury_note", 'depth_order', OLD."depth_order", 'jersey', OLD."jersey", 'rookie_year', OLD."rookie_year", 'headshot_url', OLD."headshot_url", 'adp', OLD."adp"), '$.updated_at', OLD."updated_at"), json_set(json_object('id', NEW."id", 'sport', NEW."sport", 'name', NEW."name", 'first_name', NEW."first_name", 'last_name', NEW."last_name", 'positions', NEW."positions", 'pro_team_id', NEW."pro_team_id", 'active', NEW."active", 'injury_status', NEW."injury_status", 'injury_note', NEW."injury_note", 'depth_order', NEW."depth_order", 'jersey', NEW."jersey", 'rookie_year', NEW."rookie_year", 'headshot_url', NEW."headshot_url", 'adp', NEW."adp"), '$.updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'player' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_d" AFTER DELETE ON "player" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player', CAST(OLD."id" AS TEXT), 'd', json_set(json_object('id', OLD."id", 'sport', OLD."sport", 'name', OLD."name", 'first_name', OLD."first_name", 'last_name', OLD."last_name", 'positions', OLD."positions", 'pro_team_id', OLD."pro_team_id", 'active', OLD."active", 'injury_status', OLD."injury_status", 'injury_note', OLD."injury_note", 'depth_order', OLD."depth_order", 'jersey', OLD."jersey", 'rookie_year', OLD."rookie_year", 'headshot_url', OLD."headshot_url", 'adp', OLD."adp"), '$.updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'player' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_k" BEFORE UPDATE OF "id" ON "player" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of player is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_player_game_stat_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_player_game_stat_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_player_game_stat_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_player_game_stat_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_player_game_stat_i" AFTER INSERT ON "player_game_stat" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player_game_stat', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'player_id', NEW."player_id", 'game_id', NEW."game_id", 'season_id', NEW."season_id", 'period', NEW."period", 'stats', NEW."stats", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'player_game_stat' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_game_stat_u" AFTER UPDATE ON "player_game_stat" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."player_id" IS NOT NEW."player_id" OR OLD."game_id" IS NOT NEW."game_id" OR OLD."season_id" IS NOT NEW."season_id" OR OLD."period" IS NOT NEW."period" OR OLD."stats" IS NOT NEW."stats" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player_game_stat', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'player_id', OLD."player_id", 'game_id', OLD."game_id", 'season_id', OLD."season_id", 'period', OLD."period", 'stats', OLD."stats", 'updated_at', OLD."updated_at"), json_object('id', NEW."id", 'player_id', NEW."player_id", 'game_id', NEW."game_id", 'season_id', NEW."season_id", 'period', NEW."period", 'stats', NEW."stats", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'player_game_stat' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_game_stat_d" AFTER DELETE ON "player_game_stat" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player_game_stat', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'player_id', OLD."player_id", 'game_id', OLD."game_id", 'season_id', OLD."season_id", 'period', OLD."period", 'stats', OLD."stats", 'updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'player_game_stat' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_game_stat_k" BEFORE UPDATE OF "id" ON "player_game_stat" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of player_game_stat is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_pro_team_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_pro_team_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_pro_team_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_pro_team_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_pro_team_i" AFTER INSERT ON "pro_team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'pro_team', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'sport', NEW."sport", 'abbr', NEW."abbr", 'name', NEW."name", 'location', NEW."location", 'logo_url', NEW."logo_url", 'color', NEW."color"), (SELECT v FROM _dd_row WHERE tbl = 'pro_team' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_pro_team_u" AFTER UPDATE ON "pro_team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."sport" IS NOT NEW."sport" OR OLD."abbr" IS NOT NEW."abbr" OR OLD."name" IS NOT NEW."name" OR OLD."location" IS NOT NEW."location" OR OLD."logo_url" IS NOT NEW."logo_url" OR OLD."color" IS NOT NEW."color")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'pro_team', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'sport', OLD."sport", 'abbr', OLD."abbr", 'name', OLD."name", 'location', OLD."location", 'logo_url', OLD."logo_url", 'color', OLD."color"), json_object('id', NEW."id", 'sport', NEW."sport", 'abbr', NEW."abbr", 'name', NEW."name", 'location', NEW."location", 'logo_url', NEW."logo_url", 'color', NEW."color"), (SELECT v FROM _dd_row WHERE tbl = 'pro_team' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_pro_team_d" AFTER DELETE ON "pro_team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'pro_team', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'sport', OLD."sport", 'abbr', OLD."abbr", 'name', OLD."name", 'location', OLD."location", 'logo_url', OLD."logo_url", 'color', OLD."color"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'pro_team' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_pro_team_k" BEFORE UPDATE OF "id" ON "pro_team" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of pro_team is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_projection_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_projection_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_projection_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_projection_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_projection_i" AFTER INSERT ON "projection" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'projection', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'player_id', NEW."player_id", 'season_id', NEW."season_id", 'period', NEW."period", 'source', NEW."source", 'stats', NEW."stats", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'projection' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_projection_u" AFTER UPDATE ON "projection" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."player_id" IS NOT NEW."player_id" OR OLD."season_id" IS NOT NEW."season_id" OR OLD."period" IS NOT NEW."period" OR OLD."source" IS NOT NEW."source" OR OLD."stats" IS NOT NEW."stats" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'projection', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'player_id', OLD."player_id", 'season_id', OLD."season_id", 'period', OLD."period", 'source', OLD."source", 'stats', OLD."stats", 'updated_at', OLD."updated_at"), json_object('id', NEW."id", 'player_id', NEW."player_id", 'season_id', NEW."season_id", 'period', NEW."period", 'source', NEW."source", 'stats', NEW."stats", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'projection' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_projection_d" AFTER DELETE ON "projection" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'projection', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'player_id', OLD."player_id", 'season_id', OLD."season_id", 'period', OLD."period", 'source', OLD."source", 'stats', OLD."stats", 'updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'projection' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_projection_k" BEFORE UPDATE OF "id" ON "projection" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of projection is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_season_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_season_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_season_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_season_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_season_i" AFTER INSERT ON "season" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'season', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'sport', NEW."sport", 'year', NEW."year", 'starts_at', NEW."starts_at", 'regular_periods', NEW."regular_periods", 'current_period', NEW."current_period"), (SELECT v FROM _dd_row WHERE tbl = 'season' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_season_u" AFTER UPDATE ON "season" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."sport" IS NOT NEW."sport" OR OLD."year" IS NOT NEW."year" OR OLD."starts_at" IS NOT NEW."starts_at" OR OLD."regular_periods" IS NOT NEW."regular_periods" OR OLD."current_period" IS NOT NEW."current_period")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'season', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'sport', OLD."sport", 'year', OLD."year", 'starts_at', OLD."starts_at", 'regular_periods', OLD."regular_periods", 'current_period', OLD."current_period"), json_object('id', NEW."id", 'sport', NEW."sport", 'year', NEW."year", 'starts_at', NEW."starts_at", 'regular_periods', NEW."regular_periods", 'current_period', NEW."current_period"), (SELECT v FROM _dd_row WHERE tbl = 'season' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_season_d" AFTER DELETE ON "season" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'season', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'sport', OLD."sport", 'year', OLD."year", 'starts_at', OLD."starts_at", 'regular_periods', OLD."regular_periods", 'current_period', OLD."current_period"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'season' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_season_k" BEFORE UPDATE OF "id" ON "season" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of season is immutable (delete and insert instead)');
END;
