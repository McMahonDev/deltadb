DROP TRIGGER IF EXISTS "_dd_notification_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_notification_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_notification_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_notification_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_notification_i" AFTER INSERT ON "notification" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'notification', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'user_id', NEW."user_id", 'league_id', NEW."league_id", 'kind', NEW."kind", 'title', NEW."title", 'body', NEW."body", 'url', NEW."url", 'created_at', NEW."created_at", 'read_at', NEW."read_at", 'pushed_at', NEW."pushed_at"), (SELECT v FROM _dd_row WHERE tbl = 'notification' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_notification_u" AFTER UPDATE ON "notification" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."user_id" IS NOT NEW."user_id" OR OLD."league_id" IS NOT NEW."league_id" OR OLD."kind" IS NOT NEW."kind" OR OLD."title" IS NOT NEW."title" OR OLD."body" IS NOT NEW."body" OR OLD."url" IS NOT NEW."url" OR OLD."created_at" IS NOT NEW."created_at" OR OLD."read_at" IS NOT NEW."read_at" OR OLD."pushed_at" IS NOT NEW."pushed_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'notification', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'user_id', OLD."user_id", 'league_id', OLD."league_id", 'kind', OLD."kind", 'title', OLD."title", 'body', OLD."body", 'url', OLD."url", 'created_at', OLD."created_at", 'read_at', OLD."read_at", 'pushed_at', OLD."pushed_at"), json_object('id', NEW."id", 'user_id', NEW."user_id", 'league_id', NEW."league_id", 'kind', NEW."kind", 'title', NEW."title", 'body', NEW."body", 'url', NEW."url", 'created_at', NEW."created_at", 'read_at', NEW."read_at", 'pushed_at', NEW."pushed_at"), (SELECT v FROM _dd_row WHERE tbl = 'notification' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_notification_d" AFTER DELETE ON "notification" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'notification', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'user_id', OLD."user_id", 'league_id', OLD."league_id", 'kind', OLD."kind", 'title', OLD."title", 'body', OLD."body", 'url', OLD."url", 'created_at', OLD."created_at", 'read_at', OLD."read_at", 'pushed_at', OLD."pushed_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'notification' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_notification_k" BEFORE UPDATE OF "id" ON "notification" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of notification is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_push_subscription_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_push_subscription_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_push_subscription_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_push_subscription_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_push_subscription_i" AFTER INSERT ON "push_subscription" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'push_subscription', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'user_id', NEW."user_id", 'endpoint', NEW."endpoint", 'p256dh', NEW."p256dh", 'auth', NEW."auth", 'user_agent', NEW."user_agent", 'created_at', NEW."created_at"), (SELECT v FROM _dd_row WHERE tbl = 'push_subscription' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_push_subscription_u" AFTER UPDATE ON "push_subscription" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."user_id" IS NOT NEW."user_id" OR OLD."endpoint" IS NOT NEW."endpoint" OR OLD."p256dh" IS NOT NEW."p256dh" OR OLD."auth" IS NOT NEW."auth" OR OLD."user_agent" IS NOT NEW."user_agent" OR OLD."created_at" IS NOT NEW."created_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'push_subscription', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'user_id', OLD."user_id", 'endpoint', OLD."endpoint", 'p256dh', OLD."p256dh", 'auth', OLD."auth", 'user_agent', OLD."user_agent", 'created_at', OLD."created_at"), json_object('id', NEW."id", 'user_id', NEW."user_id", 'endpoint', NEW."endpoint", 'p256dh', NEW."p256dh", 'auth', NEW."auth", 'user_agent', NEW."user_agent", 'created_at', NEW."created_at"), (SELECT v FROM _dd_row WHERE tbl = 'push_subscription' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_push_subscription_d" AFTER DELETE ON "push_subscription" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'push_subscription', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'user_id', OLD."user_id", 'endpoint', OLD."endpoint", 'p256dh', OLD."p256dh", 'auth', OLD."auth", 'user_agent', OLD."user_agent", 'created_at', OLD."created_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'push_subscription' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_push_subscription_k" BEFORE UPDATE OF "id" ON "push_subscription" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of push_subscription is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_user_layout_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_user_layout_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_user_layout_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_user_layout_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_user_layout_i" AFTER INSERT ON "user_layout" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'user_layout', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'user_id', NEW."user_id", 'key', NEW."key", 'layout', NEW."layout", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'user_layout' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_user_layout_u" AFTER UPDATE ON "user_layout" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."user_id" IS NOT NEW."user_id" OR OLD."key" IS NOT NEW."key" OR OLD."layout" IS NOT NEW."layout" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'user_layout', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'user_id', OLD."user_id", 'key', OLD."key", 'layout', OLD."layout", 'updated_at', OLD."updated_at"), json_object('id', NEW."id", 'user_id', NEW."user_id", 'key', NEW."key", 'layout', NEW."layout", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'user_layout' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_user_layout_d" AFTER DELETE ON "user_layout" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'user_layout', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'user_id', OLD."user_id", 'key', OLD."key", 'layout', OLD."layout", 'updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'user_layout' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_user_layout_k" BEFORE UPDATE OF "id" ON "user_layout" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of user_layout is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_user_visit_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_user_visit_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_user_visit_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_user_visit_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_user_visit_i" AFTER INSERT ON "user_visit" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'user_visit', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'user_id', NEW."user_id", 'last', NEW."last", 'history', NEW."history", 'visit_at', NEW."visit_at", 'viewed_at', NEW."viewed_at", 'cleared', NEW."cleared", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'user_visit' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_user_visit_u" AFTER UPDATE ON "user_visit" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."user_id" IS NOT NEW."user_id" OR OLD."last" IS NOT NEW."last" OR OLD."history" IS NOT NEW."history" OR OLD."visit_at" IS NOT NEW."visit_at" OR OLD."viewed_at" IS NOT NEW."viewed_at" OR OLD."cleared" IS NOT NEW."cleared" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'user_visit', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'user_id', OLD."user_id", 'last', OLD."last", 'history', OLD."history", 'visit_at', OLD."visit_at", 'viewed_at', OLD."viewed_at", 'cleared', OLD."cleared", 'updated_at', OLD."updated_at"), json_object('id', NEW."id", 'user_id', NEW."user_id", 'last', NEW."last", 'history', NEW."history", 'visit_at', NEW."visit_at", 'viewed_at', NEW."viewed_at", 'cleared', NEW."cleared", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'user_visit' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_user_visit_d" AFTER DELETE ON "user_visit" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'user_visit', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'user_id', OLD."user_id", 'last', OLD."last", 'history', OLD."history", 'visit_at', OLD."visit_at", 'viewed_at', OLD."viewed_at", 'cleared', OLD."cleared", 'updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'user_visit' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_user_visit_k" BEFORE UPDATE OF "id" ON "user_visit" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of user_visit is immutable (delete and insert instead)');
END;
