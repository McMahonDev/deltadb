DROP TRIGGER IF EXISTS "_dd_note_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_note_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_note_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_note_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_note_i" AFTER INSERT ON "note" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'note', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'body', NEW."body", 'score', NEW."score", 'settings', NEW."settings"), (SELECT v FROM _dd_row WHERE tbl = 'note' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_note_u" AFTER UPDATE ON "note" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."body" IS NOT NEW."body" OR OLD."score" IS NOT NEW."score" OR OLD."settings" IS NOT NEW."settings")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'note', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'body', OLD."body", 'score', OLD."score", 'settings', OLD."settings"), json_object('id', NEW."id", 'body', NEW."body", 'score', NEW."score", 'settings', NEW."settings"), (SELECT v FROM _dd_row WHERE tbl = 'note' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_note_d" AFTER DELETE ON "note" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'note', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'body', OLD."body", 'score', OLD."score", 'settings', OLD."settings"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'note' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_note_k" BEFORE UPDATE OF "id" ON "note" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of note is immutable (delete and insert instead)');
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'roster_entry', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'slot', NEW."slot", 'acquired_at', NEW."acquired_at"), (SELECT v FROM _dd_row WHERE tbl = 'roster_entry' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_roster_entry_u" AFTER UPDATE ON "roster_entry" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."team_id" IS NOT NEW."team_id" OR OLD."player_id" IS NOT NEW."player_id" OR OLD."slot" IS NOT NEW."slot" OR OLD."acquired_at" IS NOT NEW."acquired_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'roster_entry', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'slot', OLD."slot", 'acquired_at', OLD."acquired_at"), json_object('id', NEW."id", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'slot', NEW."slot", 'acquired_at', NEW."acquired_at"), (SELECT v FROM _dd_row WHERE tbl = 'roster_entry' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_roster_entry_d" AFTER DELETE ON "roster_entry" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'roster_entry', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'slot', OLD."slot", 'acquired_at', OLD."acquired_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'roster_entry' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_roster_entry_k" BEFORE UPDATE OF "id" ON "roster_entry" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of roster_entry is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_team_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_team_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_team_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_team_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_team_i" AFTER INSERT ON "team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'team', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'name', NEW."name", 'abbr', NEW."abbr", 'waiver_priority', NEW."waiver_priority", 'faab_remaining', NEW."faab_remaining", 'autodraft', NEW."autodraft", 'note', NEW."note"), (SELECT v FROM _dd_row WHERE tbl = 'team' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_team_u" AFTER UPDATE ON "team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."name" IS NOT NEW."name" OR OLD."abbr" IS NOT NEW."abbr" OR OLD."waiver_priority" IS NOT NEW."waiver_priority" OR OLD."faab_remaining" IS NOT NEW."faab_remaining" OR OLD."autodraft" IS NOT NEW."autodraft" OR OLD."note" IS NOT NEW."note")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'team', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'name', OLD."name", 'abbr', OLD."abbr", 'waiver_priority', OLD."waiver_priority", 'faab_remaining', OLD."faab_remaining", 'autodraft', OLD."autodraft", 'note', OLD."note"), json_object('id', NEW."id", 'name', NEW."name", 'abbr', NEW."abbr", 'waiver_priority', NEW."waiver_priority", 'faab_remaining', NEW."faab_remaining", 'autodraft', NEW."autodraft", 'note', NEW."note"), (SELECT v FROM _dd_row WHERE tbl = 'team' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_team_d" AFTER DELETE ON "team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'team', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'name', OLD."name", 'abbr', OLD."abbr", 'waiver_priority', OLD."waiver_priority", 'faab_remaining', OLD."faab_remaining", 'autodraft', OLD."autodraft", 'note', OLD."note"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'team' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_team_k" BEFORE UPDATE OF "id" ON "team" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of team is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_wide_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_wide_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_wide_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_wide_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_wide_i" AFTER INSERT ON "wide" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'wide', CAST(NEW."id" AS TEXT), 'i', NULL, json_set(json_set(json_object('id', NEW."id", 'c01', NEW."c01", 'c02', NEW."c02", 'c03', NEW."c03", 'c04', NEW."c04", 'c05', NEW."c05", 'c06', NEW."c06", 'c07', NEW."c07", 'c08', NEW."c08", 'c09', NEW."c09", 'c10', NEW."c10", 'c11', NEW."c11", 'c12', NEW."c12", 'c13', NEW."c13", 'c14', NEW."c14"), '$.c15', NEW."c15", '$.c16', NEW."c16", '$.c17', NEW."c17", '$.c18', NEW."c18", '$.c19', NEW."c19", '$.c20', NEW."c20", '$.c21', NEW."c21", '$.c22', NEW."c22", '$.c23', NEW."c23", '$.c24', NEW."c24", '$.c25', NEW."c25", '$.c26', NEW."c26", '$.c27', NEW."c27", '$.c28', NEW."c28", '$.c29', NEW."c29"), '$.c30', NEW."c30", '$.c31', NEW."c31", '$.c32', NEW."c32", '$.c33', NEW."c33", '$.c34', NEW."c34", '$.c35', NEW."c35", '$.c36', NEW."c36", '$.c37', NEW."c37", '$.c38', NEW."c38", '$.c39', NEW."c39", '$.c40', NEW."c40"), (SELECT v FROM _dd_row WHERE tbl = 'wide' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_wide_u" AFTER UPDATE ON "wide" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."c01" IS NOT NEW."c01" OR OLD."c02" IS NOT NEW."c02" OR OLD."c03" IS NOT NEW."c03" OR OLD."c04" IS NOT NEW."c04" OR OLD."c05" IS NOT NEW."c05" OR OLD."c06" IS NOT NEW."c06" OR OLD."c07" IS NOT NEW."c07" OR OLD."c08" IS NOT NEW."c08" OR OLD."c09" IS NOT NEW."c09" OR OLD."c10" IS NOT NEW."c10" OR OLD."c11" IS NOT NEW."c11" OR OLD."c12" IS NOT NEW."c12" OR OLD."c13" IS NOT NEW."c13" OR OLD."c14" IS NOT NEW."c14" OR OLD."c15" IS NOT NEW."c15" OR OLD."c16" IS NOT NEW."c16" OR OLD."c17" IS NOT NEW."c17" OR OLD."c18" IS NOT NEW."c18" OR OLD."c19" IS NOT NEW."c19" OR OLD."c20" IS NOT NEW."c20" OR OLD."c21" IS NOT NEW."c21" OR OLD."c22" IS NOT NEW."c22" OR OLD."c23" IS NOT NEW."c23" OR OLD."c24" IS NOT NEW."c24" OR OLD."c25" IS NOT NEW."c25" OR OLD."c26" IS NOT NEW."c26" OR OLD."c27" IS NOT NEW."c27" OR OLD."c28" IS NOT NEW."c28" OR OLD."c29" IS NOT NEW."c29" OR OLD."c30" IS NOT NEW."c30" OR OLD."c31" IS NOT NEW."c31" OR OLD."c32" IS NOT NEW."c32" OR OLD."c33" IS NOT NEW."c33" OR OLD."c34" IS NOT NEW."c34" OR OLD."c35" IS NOT NEW."c35" OR OLD."c36" IS NOT NEW."c36" OR OLD."c37" IS NOT NEW."c37" OR OLD."c38" IS NOT NEW."c38" OR OLD."c39" IS NOT NEW."c39" OR OLD."c40" IS NOT NEW."c40")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'wide', CAST(NEW."id" AS TEXT), 'u', json_set(json_set(json_object('id', OLD."id", 'c01', OLD."c01", 'c02', OLD."c02", 'c03', OLD."c03", 'c04', OLD."c04", 'c05', OLD."c05", 'c06', OLD."c06", 'c07', OLD."c07", 'c08', OLD."c08", 'c09', OLD."c09", 'c10', OLD."c10", 'c11', OLD."c11", 'c12', OLD."c12", 'c13', OLD."c13", 'c14', OLD."c14"), '$.c15', OLD."c15", '$.c16', OLD."c16", '$.c17', OLD."c17", '$.c18', OLD."c18", '$.c19', OLD."c19", '$.c20', OLD."c20", '$.c21', OLD."c21", '$.c22', OLD."c22", '$.c23', OLD."c23", '$.c24', OLD."c24", '$.c25', OLD."c25", '$.c26', OLD."c26", '$.c27', OLD."c27", '$.c28', OLD."c28", '$.c29', OLD."c29"), '$.c30', OLD."c30", '$.c31', OLD."c31", '$.c32', OLD."c32", '$.c33', OLD."c33", '$.c34', OLD."c34", '$.c35', OLD."c35", '$.c36', OLD."c36", '$.c37', OLD."c37", '$.c38', OLD."c38", '$.c39', OLD."c39", '$.c40', OLD."c40"), json_set(json_set(json_object('id', NEW."id", 'c01', NEW."c01", 'c02', NEW."c02", 'c03', NEW."c03", 'c04', NEW."c04", 'c05', NEW."c05", 'c06', NEW."c06", 'c07', NEW."c07", 'c08', NEW."c08", 'c09', NEW."c09", 'c10', NEW."c10", 'c11', NEW."c11", 'c12', NEW."c12", 'c13', NEW."c13", 'c14', NEW."c14"), '$.c15', NEW."c15", '$.c16', NEW."c16", '$.c17', NEW."c17", '$.c18', NEW."c18", '$.c19', NEW."c19", '$.c20', NEW."c20", '$.c21', NEW."c21", '$.c22', NEW."c22", '$.c23', NEW."c23", '$.c24', NEW."c24", '$.c25', NEW."c25", '$.c26', NEW."c26", '$.c27', NEW."c27", '$.c28', NEW."c28", '$.c29', NEW."c29"), '$.c30', NEW."c30", '$.c31', NEW."c31", '$.c32', NEW."c32", '$.c33', NEW."c33", '$.c34', NEW."c34", '$.c35', NEW."c35", '$.c36', NEW."c36", '$.c37', NEW."c37", '$.c38', NEW."c38", '$.c39', NEW."c39", '$.c40', NEW."c40"), (SELECT v FROM _dd_row WHERE tbl = 'wide' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_wide_d" AFTER DELETE ON "wide" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'wide', CAST(OLD."id" AS TEXT), 'd', json_set(json_set(json_object('id', OLD."id", 'c01', OLD."c01", 'c02', OLD."c02", 'c03', OLD."c03", 'c04', OLD."c04", 'c05', OLD."c05", 'c06', OLD."c06", 'c07', OLD."c07", 'c08', OLD."c08", 'c09', OLD."c09", 'c10', OLD."c10", 'c11', OLD."c11", 'c12', OLD."c12", 'c13', OLD."c13", 'c14', OLD."c14"), '$.c15', OLD."c15", '$.c16', OLD."c16", '$.c17', OLD."c17", '$.c18', OLD."c18", '$.c19', OLD."c19", '$.c20', OLD."c20", '$.c21', OLD."c21", '$.c22', OLD."c22", '$.c23', OLD."c23", '$.c24', OLD."c24", '$.c25', OLD."c25", '$.c26', OLD."c26", '$.c27', OLD."c27", '$.c28', OLD."c28", '$.c29', OLD."c29"), '$.c30', OLD."c30", '$.c31', OLD."c31", '$.c32', OLD."c32", '$.c33', OLD."c33", '$.c34', OLD."c34", '$.c35', OLD."c35", '$.c36', OLD."c36", '$.c37', OLD."c37", '$.c38', OLD."c38", '$.c39', OLD."c39", '$.c40', OLD."c40"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'wide' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_wide_k" BEFORE UPDATE OF "id" ON "wide" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of wide is immutable (delete and insert instead)');
END;
