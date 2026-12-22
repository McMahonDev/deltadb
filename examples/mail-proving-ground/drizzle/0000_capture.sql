DROP TRIGGER IF EXISTS "_dd_account_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_account_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_account_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_account_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_account_i" AFTER INSERT ON "account" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'account', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'address', NEW."address", 'name', NEW."name", 'provider', NEW."provider", 'window_days', NEW."window_days", 'created_at', NEW."created_at"), (SELECT v FROM _dd_row WHERE tbl = 'account' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_account_u" AFTER UPDATE ON "account" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."address" IS NOT NEW."address" OR OLD."name" IS NOT NEW."name" OR OLD."provider" IS NOT NEW."provider" OR OLD."window_days" IS NOT NEW."window_days" OR OLD."created_at" IS NOT NEW."created_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'account', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'address', OLD."address", 'name', OLD."name", 'provider', OLD."provider", 'window_days', OLD."window_days", 'created_at', OLD."created_at"), json_object('id', NEW."id", 'address', NEW."address", 'name', NEW."name", 'provider', NEW."provider", 'window_days', NEW."window_days", 'created_at', NEW."created_at"), (SELECT v FROM _dd_row WHERE tbl = 'account' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_account_d" AFTER DELETE ON "account" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'account', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'address', OLD."address", 'name', OLD."name", 'provider', OLD."provider", 'window_days', OLD."window_days", 'created_at', OLD."created_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'account' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_account_k" BEFORE UPDATE OF "id" ON "account" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of account is immutable (delete and insert instead)');
END;
--> statement-breakpoint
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'account_id', NEW."account_id", 'in_reply_to', NEW."in_reply_to", 'to_text', NEW."to_text", 'cc_text', NEW."cc_text", 'subject', NEW."subject", 'body', NEW."body", 'state', NEW."state", 'send_at', NEW."send_at", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'draft' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_u" AFTER UPDATE ON "draft" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."account_id" IS NOT NEW."account_id" OR OLD."in_reply_to" IS NOT NEW."in_reply_to" OR OLD."to_text" IS NOT NEW."to_text" OR OLD."cc_text" IS NOT NEW."cc_text" OR OLD."subject" IS NOT NEW."subject" OR OLD."body" IS NOT NEW."body" OR OLD."state" IS NOT NEW."state" OR OLD."send_at" IS NOT NEW."send_at" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'account_id', OLD."account_id", 'in_reply_to', OLD."in_reply_to", 'to_text', OLD."to_text", 'cc_text', OLD."cc_text", 'subject', OLD."subject", 'body', OLD."body", 'state', OLD."state", 'send_at', OLD."send_at", 'updated_at', OLD."updated_at"), json_object('id', NEW."id", 'account_id', NEW."account_id", 'in_reply_to', NEW."in_reply_to", 'to_text', NEW."to_text", 'cc_text', NEW."cc_text", 'subject', NEW."subject", 'body', NEW."body", 'state', NEW."state", 'send_at', NEW."send_at", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'draft' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_d" AFTER DELETE ON "draft" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'account_id', OLD."account_id", 'in_reply_to', OLD."in_reply_to", 'to_text', OLD."to_text", 'cc_text', OLD."cc_text", 'subject', OLD."subject", 'body', OLD."body", 'state', OLD."state", 'send_at', OLD."send_at", 'updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'draft' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_k" BEFORE UPDATE OF "id" ON "draft" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of draft is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_mailbox_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_mailbox_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_mailbox_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_mailbox_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_mailbox_i" AFTER INSERT ON "mailbox" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'mailbox', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'account_id', NEW."account_id", 'name', NEW."name", 'role', NEW."role", 'unread_count', NEW."unread_count", 'total_count', NEW."total_count"), (SELECT v FROM _dd_row WHERE tbl = 'mailbox' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_mailbox_u" AFTER UPDATE ON "mailbox" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."account_id" IS NOT NEW."account_id" OR OLD."name" IS NOT NEW."name" OR OLD."role" IS NOT NEW."role" OR OLD."unread_count" IS NOT NEW."unread_count" OR OLD."total_count" IS NOT NEW."total_count")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'mailbox', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'account_id', OLD."account_id", 'name', OLD."name", 'role', OLD."role", 'unread_count', OLD."unread_count", 'total_count', OLD."total_count"), json_object('id', NEW."id", 'account_id', NEW."account_id", 'name', NEW."name", 'role', NEW."role", 'unread_count', NEW."unread_count", 'total_count', NEW."total_count"), (SELECT v FROM _dd_row WHERE tbl = 'mailbox' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_mailbox_d" AFTER DELETE ON "mailbox" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'mailbox', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'account_id', OLD."account_id", 'name', OLD."name", 'role', OLD."role", 'unread_count', OLD."unread_count", 'total_count', OLD."total_count"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'mailbox' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_mailbox_k" BEFORE UPDATE OF "id" ON "mailbox" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of mailbox is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_message_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_message_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_message_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_message_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_message_i" AFTER INSERT ON "message" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'message', CAST(NEW."id" AS TEXT), 'i', NULL, json_set(json_object('id', NEW."id", 'account_id', NEW."account_id", 'mailbox_id', NEW."mailbox_id", 'role', NEW."role", 'uid', NEW."uid", 'message_id', NEW."message_id", 'thread_id', NEW."thread_id", 'subject', NEW."subject", 'sender', NEW."sender", 'from_addr', NEW."from_addr", 'to_text', NEW."to_text", 'date', NEW."date", 'snippet', NEW."snippet", 'unread', NEW."unread", 'flagged', NEW."flagged"), '$.answered', NEW."answered", '$.draft', NEW."draft", '$.labels', NEW."labels", '$.size', NEW."size", '$.has_attachments', NEW."has_attachments", '$.body_key', NEW."body_key", '$.snoozed_until', NEW."snoozed_until"), (SELECT v FROM _dd_row WHERE tbl = 'message' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_message_u" AFTER UPDATE ON "message" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."account_id" IS NOT NEW."account_id" OR OLD."mailbox_id" IS NOT NEW."mailbox_id" OR OLD."role" IS NOT NEW."role" OR OLD."uid" IS NOT NEW."uid" OR OLD."message_id" IS NOT NEW."message_id" OR OLD."thread_id" IS NOT NEW."thread_id" OR OLD."subject" IS NOT NEW."subject" OR OLD."sender" IS NOT NEW."sender" OR OLD."from_addr" IS NOT NEW."from_addr" OR OLD."to_text" IS NOT NEW."to_text" OR OLD."date" IS NOT NEW."date" OR OLD."snippet" IS NOT NEW."snippet" OR OLD."unread" IS NOT NEW."unread" OR OLD."flagged" IS NOT NEW."flagged" OR OLD."answered" IS NOT NEW."answered" OR OLD."draft" IS NOT NEW."draft" OR OLD."labels" IS NOT NEW."labels" OR OLD."size" IS NOT NEW."size" OR OLD."has_attachments" IS NOT NEW."has_attachments" OR OLD."body_key" IS NOT NEW."body_key" OR OLD."snoozed_until" IS NOT NEW."snoozed_until")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'message', CAST(NEW."id" AS TEXT), 'u', json_set(json_object('id', OLD."id", 'account_id', OLD."account_id", 'mailbox_id', OLD."mailbox_id", 'role', OLD."role", 'uid', OLD."uid", 'message_id', OLD."message_id", 'thread_id', OLD."thread_id", 'subject', OLD."subject", 'sender', OLD."sender", 'from_addr', OLD."from_addr", 'to_text', OLD."to_text", 'date', OLD."date", 'snippet', OLD."snippet", 'unread', OLD."unread", 'flagged', OLD."flagged"), '$.answered', OLD."answered", '$.draft', OLD."draft", '$.labels', OLD."labels", '$.size', OLD."size", '$.has_attachments', OLD."has_attachments", '$.body_key', OLD."body_key", '$.snoozed_until', OLD."snoozed_until"), json_set(json_object('id', NEW."id", 'account_id', NEW."account_id", 'mailbox_id', NEW."mailbox_id", 'role', NEW."role", 'uid', NEW."uid", 'message_id', NEW."message_id", 'thread_id', NEW."thread_id", 'subject', NEW."subject", 'sender', NEW."sender", 'from_addr', NEW."from_addr", 'to_text', NEW."to_text", 'date', NEW."date", 'snippet', NEW."snippet", 'unread', NEW."unread", 'flagged', NEW."flagged"), '$.answered', NEW."answered", '$.draft', NEW."draft", '$.labels', NEW."labels", '$.size', NEW."size", '$.has_attachments', NEW."has_attachments", '$.body_key', NEW."body_key", '$.snoozed_until', NEW."snoozed_until"), (SELECT v FROM _dd_row WHERE tbl = 'message' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_message_d" AFTER DELETE ON "message" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'message', CAST(OLD."id" AS TEXT), 'd', json_set(json_object('id', OLD."id", 'account_id', OLD."account_id", 'mailbox_id', OLD."mailbox_id", 'role', OLD."role", 'uid', OLD."uid", 'message_id', OLD."message_id", 'thread_id', OLD."thread_id", 'subject', OLD."subject", 'sender', OLD."sender", 'from_addr', OLD."from_addr", 'to_text', OLD."to_text", 'date', OLD."date", 'snippet', OLD."snippet", 'unread', OLD."unread", 'flagged', OLD."flagged"), '$.answered', OLD."answered", '$.draft', OLD."draft", '$.labels', OLD."labels", '$.size', OLD."size", '$.has_attachments', OLD."has_attachments", '$.body_key', OLD."body_key", '$.snoozed_until', OLD."snoozed_until"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'message' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_message_k" BEFORE UPDATE OF "id" ON "message" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of message is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_outbox_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_outbox_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_outbox_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_outbox_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_outbox_i" AFTER INSERT ON "outbox" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'outbox', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'kind', NEW."kind", 'message_id', NEW."message_id", 'payload', NEW."payload", 'state', NEW."state", 'created_at', NEW."created_at"), (SELECT v FROM _dd_row WHERE tbl = 'outbox' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_outbox_u" AFTER UPDATE ON "outbox" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."kind" IS NOT NEW."kind" OR OLD."message_id" IS NOT NEW."message_id" OR OLD."payload" IS NOT NEW."payload" OR OLD."state" IS NOT NEW."state" OR OLD."created_at" IS NOT NEW."created_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'outbox', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'kind', OLD."kind", 'message_id', OLD."message_id", 'payload', OLD."payload", 'state', OLD."state", 'created_at', OLD."created_at"), json_object('id', NEW."id", 'kind', NEW."kind", 'message_id', NEW."message_id", 'payload', NEW."payload", 'state', NEW."state", 'created_at', NEW."created_at"), (SELECT v FROM _dd_row WHERE tbl = 'outbox' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_outbox_d" AFTER DELETE ON "outbox" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'outbox', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'kind', OLD."kind", 'message_id', OLD."message_id", 'payload', OLD."payload", 'state', OLD."state", 'created_at', OLD."created_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'outbox' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_outbox_k" BEFORE UPDATE OF "id" ON "outbox" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of outbox is immutable (delete and insert instead)');
END;
