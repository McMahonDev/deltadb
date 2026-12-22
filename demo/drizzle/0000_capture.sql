DROP TRIGGER IF EXISTS "_dd_card_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_card_i" AFTER INSERT ON "card" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'title', NEW."title", 'status', NEW."status", 'assignee', NEW."assignee", 'created_by', NEW."created_by"), (SELECT v FROM _dd_row WHERE tbl = 'card' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_u" AFTER UPDATE ON "card" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."title" IS NOT NEW."title" OR OLD."status" IS NOT NEW."status" OR OLD."assignee" IS NOT NEW."assignee" OR OLD."created_by" IS NOT NEW."created_by")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'title', OLD."title", 'status', OLD."status", 'assignee', OLD."assignee", 'created_by', OLD."created_by"), json_object('id', NEW."id", 'title', NEW."title", 'status', NEW."status", 'assignee', NEW."assignee", 'created_by', NEW."created_by"), (SELECT v FROM _dd_row WHERE tbl = 'card' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_d" AFTER DELETE ON "card" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'title', OLD."title", 'status', OLD."status", 'assignee', OLD."assignee", 'created_by', OLD."created_by"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'card' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_k" BEFORE UPDATE OF "id" ON "card" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of card is immutable (delete and insert instead)');
END;
