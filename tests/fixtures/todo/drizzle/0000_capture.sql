DROP TRIGGER IF EXISTS "_dd_audit_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_audit_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_audit_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_audit_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_audit_i" AFTER INSERT ON "audit" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'audit', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'what', NEW."what"), (SELECT v FROM _dd_row WHERE tbl = 'audit' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_audit_u" AFTER UPDATE ON "audit" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."what" IS NOT NEW."what")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'audit', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'what', OLD."what"), json_object('id', NEW."id", 'what', NEW."what"), (SELECT v FROM _dd_row WHERE tbl = 'audit' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_audit_d" AFTER DELETE ON "audit" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'audit', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'what', OLD."what"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'audit' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_audit_k" BEFORE UPDATE OF "id" ON "audit" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of audit is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_list_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_list_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_list_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_list_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_list_i" AFTER INSERT ON "list" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'list', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'owner_id', NEW."owner_id", 'name', NEW."name", 'archived', NEW."archived"), (SELECT v FROM _dd_row WHERE tbl = 'list' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_list_u" AFTER UPDATE ON "list" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."owner_id" IS NOT NEW."owner_id" OR OLD."name" IS NOT NEW."name" OR OLD."archived" IS NOT NEW."archived")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'list', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'owner_id', OLD."owner_id", 'name', OLD."name", 'archived', OLD."archived"), json_object('id', NEW."id", 'owner_id', NEW."owner_id", 'name', NEW."name", 'archived', NEW."archived"), (SELECT v FROM _dd_row WHERE tbl = 'list' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_list_d" AFTER DELETE ON "list" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'list', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'owner_id', OLD."owner_id", 'name', OLD."name", 'archived', OLD."archived"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'list' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_list_k" BEFORE UPDATE OF "id" ON "list" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of list is immutable (delete and insert instead)');
END;
--> statement-breakpoint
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'note', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'owner_id', NEW."owner_id", 'body', NEW."body", 'color', NEW."color"), (SELECT v FROM _dd_row WHERE tbl = 'note' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_note_u" AFTER UPDATE ON "note" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."owner_id" IS NOT NEW."owner_id" OR OLD."body" IS NOT NEW."body" OR OLD."color" IS NOT NEW."color")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'note', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'owner_id', OLD."owner_id", 'body', OLD."body", 'color', OLD."color"), json_object('id', NEW."id", 'owner_id', NEW."owner_id", 'body', NEW."body", 'color', NEW."color"), (SELECT v FROM _dd_row WHERE tbl = 'note' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_note_d" AFTER DELETE ON "note" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'note', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'owner_id', OLD."owner_id", 'body', OLD."body", 'color', OLD."color"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'note' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_note_k" BEFORE UPDATE OF "id" ON "note" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of note is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_task_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_task_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_task_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_task_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_task_i" AFTER INSERT ON "task" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'task', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'list_id', NEW."list_id", 'owner_id', NEW."owner_id", 'title', NEW."title", 'done', NEW."done", 'assignee', NEW."assignee", 'qty', NEW."qty"), (SELECT v FROM _dd_row WHERE tbl = 'task' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_task_u" AFTER UPDATE ON "task" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."list_id" IS NOT NEW."list_id" OR OLD."owner_id" IS NOT NEW."owner_id" OR OLD."title" IS NOT NEW."title" OR OLD."done" IS NOT NEW."done" OR OLD."assignee" IS NOT NEW."assignee" OR OLD."qty" IS NOT NEW."qty")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'task', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'list_id', OLD."list_id", 'owner_id', OLD."owner_id", 'title', OLD."title", 'done', OLD."done", 'assignee', OLD."assignee", 'qty', OLD."qty"), json_object('id', NEW."id", 'list_id', NEW."list_id", 'owner_id', NEW."owner_id", 'title', NEW."title", 'done', NEW."done", 'assignee', NEW."assignee", 'qty', NEW."qty"), (SELECT v FROM _dd_row WHERE tbl = 'task' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_task_d" AFTER DELETE ON "task" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'task', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'list_id', OLD."list_id", 'owner_id', OLD."owner_id", 'title', OLD."title", 'done', OLD."done", 'assignee', OLD."assignee", 'qty', OLD."qty"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'task' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_task_k" BEFORE UPDATE OF "id" ON "task" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of task is immutable (delete and insert instead)');
END;
