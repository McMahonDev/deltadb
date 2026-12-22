DROP TRIGGER IF EXISTS "_dd_member_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_member_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_member_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_member_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_member_i" AFTER INSERT ON "member" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'member', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'team_id', NEW."team_id", 'name', NEW."name", 'score', NEW."score", 'nick', NEW."nick"), (SELECT v FROM _dd_row WHERE tbl = 'member' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_member_u" AFTER UPDATE ON "member" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."team_id" IS NOT NEW."team_id" OR OLD."name" IS NOT NEW."name" OR OLD."score" IS NOT NEW."score" OR OLD."nick" IS NOT NEW."nick")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'member', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'team_id', OLD."team_id", 'name', OLD."name", 'score', OLD."score", 'nick', OLD."nick"), json_object('id', NEW."id", 'team_id', NEW."team_id", 'name', NEW."name", 'score', NEW."score", 'nick', NEW."nick"), (SELECT v FROM _dd_row WHERE tbl = 'member' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_member_d" AFTER DELETE ON "member" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'member', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'team_id', OLD."team_id", 'name', OLD."name", 'score', OLD."score", 'nick', OLD."nick"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'member' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_member_k" BEFORE UPDATE OF "id" ON "member" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of member is immutable (delete and insert instead)');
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'team', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'name', NEW."name"), (SELECT v FROM _dd_row WHERE tbl = 'team' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_team_u" AFTER UPDATE ON "team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."name" IS NOT NEW."name")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'team', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'name', OLD."name"), json_object('id', NEW."id", 'name', NEW."name"), (SELECT v FROM _dd_row WHERE tbl = 'team' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_team_d" AFTER DELETE ON "team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'team', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'name', OLD."name"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'team' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_team_k" BEFORE UPDATE OF "id" ON "team" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of team is immutable (delete and insert instead)');
END;
