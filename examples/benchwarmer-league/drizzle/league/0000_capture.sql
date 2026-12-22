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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'kind', NEW."kind", 'status', NEW."status", 'source', NEW."source", 'period', NEW."period", 'acquired_at', NEW."acquired_at"), (SELECT v FROM _dd_row WHERE tbl = 'card' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_u" AFTER UPDATE ON "card" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."kind" IS NOT NEW."kind" OR OLD."status" IS NOT NEW."status" OR OLD."source" IS NOT NEW."source" OR OLD."period" IS NOT NEW."period" OR OLD."acquired_at" IS NOT NEW."acquired_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'kind', OLD."kind", 'status', OLD."status", 'source', OLD."source", 'period', OLD."period", 'acquired_at', OLD."acquired_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'kind', NEW."kind", 'status', NEW."status", 'source', NEW."source", 'period', NEW."period", 'acquired_at', NEW."acquired_at"), (SELECT v FROM _dd_row WHERE tbl = 'card' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_d" AFTER DELETE ON "card" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'kind', OLD."kind", 'status', OLD."status", 'source', OLD."source", 'period', OLD."period", 'acquired_at', OLD."acquired_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'card' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_k" BEFORE UPDATE OF "id" ON "card" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of card is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_bid_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_bid_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_bid_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_bid_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_card_bid_i" AFTER INSERT ON "card_bid" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card_bid', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'card_id', NEW."card_id", 'team_id', NEW."team_id", 'bid', NEW."bid", 'status', NEW."status", 'created_at', NEW."created_at", 'processed_at', NEW."processed_at"), (SELECT v FROM _dd_row WHERE tbl = 'card_bid' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_bid_u" AFTER UPDATE ON "card_bid" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."card_id" IS NOT NEW."card_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."bid" IS NOT NEW."bid" OR OLD."status" IS NOT NEW."status" OR OLD."created_at" IS NOT NEW."created_at" OR OLD."processed_at" IS NOT NEW."processed_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card_bid', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'card_id', OLD."card_id", 'team_id', OLD."team_id", 'bid', OLD."bid", 'status', OLD."status", 'created_at', OLD."created_at", 'processed_at', OLD."processed_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'card_id', NEW."card_id", 'team_id', NEW."team_id", 'bid', NEW."bid", 'status', NEW."status", 'created_at', NEW."created_at", 'processed_at', NEW."processed_at"), (SELECT v FROM _dd_row WHERE tbl = 'card_bid' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_bid_d" AFTER DELETE ON "card_bid" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card_bid', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'card_id', OLD."card_id", 'team_id', OLD."team_id", 'bid', OLD."bid", 'status', OLD."status", 'created_at', OLD."created_at", 'processed_at', OLD."processed_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'card_bid' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_bid_k" BEFORE UPDATE OF "id" ON "card_bid" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of card_bid is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_play_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_play_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_play_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_play_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_card_play_i" AFTER INSERT ON "card_play" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card_play', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'period', NEW."period", 'team_id', NEW."team_id", 'card_id', NEW."card_id", 'kind', NEW."kind", 'target_player_id', NEW."target_player_id", 'swap_out_player_id', NEW."swap_out_player_id", 'swap_in_player_id', NEW."swap_in_player_id", 'day', NEW."day", 'created_at', NEW."created_at", 'revealed_at', NEW."revealed_at"), (SELECT v FROM _dd_row WHERE tbl = 'card_play' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_play_u" AFTER UPDATE ON "card_play" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."period" IS NOT NEW."period" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."card_id" IS NOT NEW."card_id" OR OLD."kind" IS NOT NEW."kind" OR OLD."target_player_id" IS NOT NEW."target_player_id" OR OLD."swap_out_player_id" IS NOT NEW."swap_out_player_id" OR OLD."swap_in_player_id" IS NOT NEW."swap_in_player_id" OR OLD."day" IS NOT NEW."day" OR OLD."created_at" IS NOT NEW."created_at" OR OLD."revealed_at" IS NOT NEW."revealed_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card_play', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'period', OLD."period", 'team_id', OLD."team_id", 'card_id', OLD."card_id", 'kind', OLD."kind", 'target_player_id', OLD."target_player_id", 'swap_out_player_id', OLD."swap_out_player_id", 'swap_in_player_id', OLD."swap_in_player_id", 'day', OLD."day", 'created_at', OLD."created_at", 'revealed_at', OLD."revealed_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'period', NEW."period", 'team_id', NEW."team_id", 'card_id', NEW."card_id", 'kind', NEW."kind", 'target_player_id', NEW."target_player_id", 'swap_out_player_id', NEW."swap_out_player_id", 'swap_in_player_id', NEW."swap_in_player_id", 'day', NEW."day", 'created_at', NEW."created_at", 'revealed_at', NEW."revealed_at"), (SELECT v FROM _dd_row WHERE tbl = 'card_play' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_play_d" AFTER DELETE ON "card_play" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card_play', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'period', OLD."period", 'team_id', OLD."team_id", 'card_id', OLD."card_id", 'kind', OLD."kind", 'target_player_id', OLD."target_player_id", 'swap_out_player_id', OLD."swap_out_player_id", 'swap_in_player_id', OLD."swap_in_player_id", 'day', OLD."day", 'created_at', OLD."created_at", 'revealed_at', OLD."revealed_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'card_play' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_play_k" BEFORE UPDATE OF "id" ON "card_play" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of card_play is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_signal_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_signal_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_signal_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_card_signal_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_card_signal_i" AFTER INSERT ON "card_signal" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card_signal', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'period', NEW."period", 'team_id', NEW."team_id", 'at', NEW."at"), (SELECT v FROM _dd_row WHERE tbl = 'card_signal' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_signal_u" AFTER UPDATE ON "card_signal" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."period" IS NOT NEW."period" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."at" IS NOT NEW."at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card_signal', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'period', OLD."period", 'team_id', OLD."team_id", 'at', OLD."at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'period', NEW."period", 'team_id', NEW."team_id", 'at', NEW."at"), (SELECT v FROM _dd_row WHERE tbl = 'card_signal' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_signal_d" AFTER DELETE ON "card_signal" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'card_signal', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'period', OLD."period", 'team_id', OLD."team_id", 'at', OLD."at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'card_signal' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_card_signal_k" BEFORE UPDATE OF "id" ON "card_signal" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of card_signal is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_change_request_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_change_request_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_change_request_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_change_request_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_change_request_i" AFTER INSERT ON "change_request" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'change_request', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'by_user_id', NEW."by_user_id", 'note', NEW."note", 'status', NEW."status", 'created_at', NEW."created_at", 'closes_at', NEW."closes_at", 'resolved_at', NEW."resolved_at", 'resolution', NEW."resolution"), (SELECT v FROM _dd_row WHERE tbl = 'change_request' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_change_request_u" AFTER UPDATE ON "change_request" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."by_user_id" IS NOT NEW."by_user_id" OR OLD."note" IS NOT NEW."note" OR OLD."status" IS NOT NEW."status" OR OLD."created_at" IS NOT NEW."created_at" OR OLD."closes_at" IS NOT NEW."closes_at" OR OLD."resolved_at" IS NOT NEW."resolved_at" OR OLD."resolution" IS NOT NEW."resolution")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'change_request', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'by_user_id', OLD."by_user_id", 'note', OLD."note", 'status', OLD."status", 'created_at', OLD."created_at", 'closes_at', OLD."closes_at", 'resolved_at', OLD."resolved_at", 'resolution', OLD."resolution"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'by_user_id', NEW."by_user_id", 'note', NEW."note", 'status', NEW."status", 'created_at', NEW."created_at", 'closes_at', NEW."closes_at", 'resolved_at', NEW."resolved_at", 'resolution', NEW."resolution"), (SELECT v FROM _dd_row WHERE tbl = 'change_request' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_change_request_d" AFTER DELETE ON "change_request" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'change_request', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'by_user_id', OLD."by_user_id", 'note', OLD."note", 'status', OLD."status", 'created_at', OLD."created_at", 'closes_at', OLD."closes_at", 'resolved_at', OLD."resolved_at", 'resolution', OLD."resolution"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'change_request' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_change_request_k" BEFORE UPDATE OF "id" ON "change_request" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of change_request is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_change_request_vote_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_change_request_vote_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_change_request_vote_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_change_request_vote_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_change_request_vote_i" AFTER INSERT ON "change_request_vote" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'change_request_vote', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'request_id', NEW."request_id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'yes', NEW."yes", 'note', NEW."note", 'at', NEW."at"), (SELECT v FROM _dd_row WHERE tbl = 'change_request_vote' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_change_request_vote_u" AFTER UPDATE ON "change_request_vote" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."request_id" IS NOT NEW."request_id" OR OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."yes" IS NOT NEW."yes" OR OLD."note" IS NOT NEW."note" OR OLD."at" IS NOT NEW."at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'change_request_vote', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'request_id', OLD."request_id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'yes', OLD."yes", 'note', OLD."note", 'at', OLD."at"), json_object('id', NEW."id", 'request_id', NEW."request_id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'yes', NEW."yes", 'note', NEW."note", 'at', NEW."at"), (SELECT v FROM _dd_row WHERE tbl = 'change_request_vote' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_change_request_vote_d" AFTER DELETE ON "change_request_vote" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'change_request_vote', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'request_id', OLD."request_id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'yes', OLD."yes", 'note', OLD."note", 'at', OLD."at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'change_request_vote' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_change_request_vote_k" BEFORE UPDATE OF "id" ON "change_request_vote" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of change_request_vote is immutable (delete and insert instead)');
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'type', NEW."type", 'status', NEW."status", 'rounds', NEW."rounds", 'pick_seconds', NEW."pick_seconds", 'order', NEW."order", 'current_pick', NEW."current_pick", 'pick_deadline_at', NEW."pick_deadline_at", 'paused_remaining_ms', NEW."paused_remaining_ms", 'started_at', NEW."started_at", 'completed_at', NEW."completed_at", 'scheduled_at', NEW."scheduled_at", 'order_method', NEW."order_method", 'lottery_at', NEW."lottery_at"), (SELECT v FROM _dd_row WHERE tbl = 'draft' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_u" AFTER UPDATE ON "draft" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."type" IS NOT NEW."type" OR OLD."status" IS NOT NEW."status" OR OLD."rounds" IS NOT NEW."rounds" OR OLD."pick_seconds" IS NOT NEW."pick_seconds" OR OLD."order" IS NOT NEW."order" OR OLD."current_pick" IS NOT NEW."current_pick" OR OLD."pick_deadline_at" IS NOT NEW."pick_deadline_at" OR OLD."paused_remaining_ms" IS NOT NEW."paused_remaining_ms" OR OLD."started_at" IS NOT NEW."started_at" OR OLD."completed_at" IS NOT NEW."completed_at" OR OLD."scheduled_at" IS NOT NEW."scheduled_at" OR OLD."order_method" IS NOT NEW."order_method" OR OLD."lottery_at" IS NOT NEW."lottery_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'type', OLD."type", 'status', OLD."status", 'rounds', OLD."rounds", 'pick_seconds', OLD."pick_seconds", 'order', OLD."order", 'current_pick', OLD."current_pick", 'pick_deadline_at', OLD."pick_deadline_at", 'paused_remaining_ms', OLD."paused_remaining_ms", 'started_at', OLD."started_at", 'completed_at', OLD."completed_at", 'scheduled_at', OLD."scheduled_at", 'order_method', OLD."order_method", 'lottery_at', OLD."lottery_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'type', NEW."type", 'status', NEW."status", 'rounds', NEW."rounds", 'pick_seconds', NEW."pick_seconds", 'order', NEW."order", 'current_pick', NEW."current_pick", 'pick_deadline_at', NEW."pick_deadline_at", 'paused_remaining_ms', NEW."paused_remaining_ms", 'started_at', NEW."started_at", 'completed_at', NEW."completed_at", 'scheduled_at', NEW."scheduled_at", 'order_method', NEW."order_method", 'lottery_at', NEW."lottery_at"), (SELECT v FROM _dd_row WHERE tbl = 'draft' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_d" AFTER DELETE ON "draft" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'type', OLD."type", 'status', OLD."status", 'rounds', OLD."rounds", 'pick_seconds', OLD."pick_seconds", 'order', OLD."order", 'current_pick', OLD."current_pick", 'pick_deadline_at', OLD."pick_deadline_at", 'paused_remaining_ms', OLD."paused_remaining_ms", 'started_at', OLD."started_at", 'completed_at', OLD."completed_at", 'scheduled_at', OLD."scheduled_at", 'order_method', OLD."order_method", 'lottery_at', OLD."lottery_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'draft' AND pk = CAST(OLD."id" AS TEXT)));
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft_pick', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'draft_id', NEW."draft_id", 'league_id', NEW."league_id", 'overall', NEW."overall", 'round', NEW."round", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'card_kind', NEW."card_kind", 'picked_by', NEW."picked_by", 'auto', NEW."auto", 'picked_at', NEW."picked_at"), (SELECT v FROM _dd_row WHERE tbl = 'draft_pick' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_pick_u" AFTER UPDATE ON "draft_pick" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."draft_id" IS NOT NEW."draft_id" OR OLD."league_id" IS NOT NEW."league_id" OR OLD."overall" IS NOT NEW."overall" OR OLD."round" IS NOT NEW."round" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."player_id" IS NOT NEW."player_id" OR OLD."card_kind" IS NOT NEW."card_kind" OR OLD."picked_by" IS NOT NEW."picked_by" OR OLD."auto" IS NOT NEW."auto" OR OLD."picked_at" IS NOT NEW."picked_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft_pick', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'draft_id', OLD."draft_id", 'league_id', OLD."league_id", 'overall', OLD."overall", 'round', OLD."round", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'card_kind', OLD."card_kind", 'picked_by', OLD."picked_by", 'auto', OLD."auto", 'picked_at', OLD."picked_at"), json_object('id', NEW."id", 'draft_id', NEW."draft_id", 'league_id', NEW."league_id", 'overall', NEW."overall", 'round', NEW."round", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'card_kind', NEW."card_kind", 'picked_by', NEW."picked_by", 'auto', NEW."auto", 'picked_at', NEW."picked_at"), (SELECT v FROM _dd_row WHERE tbl = 'draft_pick' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_pick_d" AFTER DELETE ON "draft_pick" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft_pick', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'draft_id', OLD."draft_id", 'league_id', OLD."league_id", 'overall', OLD."overall", 'round', OLD."round", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'card_kind', OLD."card_kind", 'picked_by', OLD."picked_by", 'auto', OLD."auto", 'picked_at', OLD."picked_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'draft_pick' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_pick_k" BEFORE UPDATE OF "id" ON "draft_pick" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of draft_pick is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_draft_queue_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_draft_queue_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_draft_queue_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_draft_queue_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_queue_i" AFTER INSERT ON "draft_queue" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft_queue', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'rank', NEW."rank"), (SELECT v FROM _dd_row WHERE tbl = 'draft_queue' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_queue_u" AFTER UPDATE ON "draft_queue" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."player_id" IS NOT NEW."player_id" OR OLD."rank" IS NOT NEW."rank")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft_queue', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'rank', OLD."rank"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'rank', NEW."rank"), (SELECT v FROM _dd_row WHERE tbl = 'draft_queue' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_queue_d" AFTER DELETE ON "draft_queue" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'draft_queue', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'rank', OLD."rank"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'draft_queue' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_draft_queue_k" BEFORE UPDATE OF "id" ON "draft_queue" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of draft_queue is immutable (delete and insert instead)');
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'fantasy_team', CAST(NEW."id" AS TEXT), 'i', NULL, json_set(json_object('id', NEW."id", 'league_id', NEW."league_id", 'name', NEW."name", 'abbr', NEW."abbr", 'logo_url', NEW."logo_url", 'color', NEW."color", 'imported_owner', NEW."imported_owner", 'import_external_id', NEW."import_external_id", 'waiver_priority', NEW."waiver_priority", 'faab_remaining', NEW."faab_remaining", 'autodraft', NEW."autodraft", 'auto_lineup', NEW."auto_lineup", 'franchise_id', NEW."franchise_id", 'left_at', NEW."left_at", 'left_name', NEW."left_name"), '$.left_choice', NEW."left_choice", '$.left_decided_at', NEW."left_decided_at", '$.created_at', NEW."created_at"), (SELECT v FROM _dd_row WHERE tbl = 'fantasy_team' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_fantasy_team_u" AFTER UPDATE ON "fantasy_team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."name" IS NOT NEW."name" OR OLD."abbr" IS NOT NEW."abbr" OR OLD."logo_url" IS NOT NEW."logo_url" OR OLD."color" IS NOT NEW."color" OR OLD."imported_owner" IS NOT NEW."imported_owner" OR OLD."import_external_id" IS NOT NEW."import_external_id" OR OLD."waiver_priority" IS NOT NEW."waiver_priority" OR OLD."faab_remaining" IS NOT NEW."faab_remaining" OR OLD."autodraft" IS NOT NEW."autodraft" OR OLD."auto_lineup" IS NOT NEW."auto_lineup" OR OLD."franchise_id" IS NOT NEW."franchise_id" OR OLD."left_at" IS NOT NEW."left_at" OR OLD."left_name" IS NOT NEW."left_name" OR OLD."left_choice" IS NOT NEW."left_choice" OR OLD."left_decided_at" IS NOT NEW."left_decided_at" OR OLD."created_at" IS NOT NEW."created_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'fantasy_team', CAST(NEW."id" AS TEXT), 'u', json_set(json_object('id', OLD."id", 'league_id', OLD."league_id", 'name', OLD."name", 'abbr', OLD."abbr", 'logo_url', OLD."logo_url", 'color', OLD."color", 'imported_owner', OLD."imported_owner", 'import_external_id', OLD."import_external_id", 'waiver_priority', OLD."waiver_priority", 'faab_remaining', OLD."faab_remaining", 'autodraft', OLD."autodraft", 'auto_lineup', OLD."auto_lineup", 'franchise_id', OLD."franchise_id", 'left_at', OLD."left_at", 'left_name', OLD."left_name"), '$.left_choice', OLD."left_choice", '$.left_decided_at', OLD."left_decided_at", '$.created_at', OLD."created_at"), json_set(json_object('id', NEW."id", 'league_id', NEW."league_id", 'name', NEW."name", 'abbr', NEW."abbr", 'logo_url', NEW."logo_url", 'color', NEW."color", 'imported_owner', NEW."imported_owner", 'import_external_id', NEW."import_external_id", 'waiver_priority', NEW."waiver_priority", 'faab_remaining', NEW."faab_remaining", 'autodraft', NEW."autodraft", 'auto_lineup', NEW."auto_lineup", 'franchise_id', NEW."franchise_id", 'left_at', NEW."left_at", 'left_name', NEW."left_name"), '$.left_choice', NEW."left_choice", '$.left_decided_at', NEW."left_decided_at", '$.created_at', NEW."created_at"), (SELECT v FROM _dd_row WHERE tbl = 'fantasy_team' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_fantasy_team_d" AFTER DELETE ON "fantasy_team" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'fantasy_team', CAST(OLD."id" AS TEXT), 'd', json_set(json_object('id', OLD."id", 'league_id', OLD."league_id", 'name', OLD."name", 'abbr', OLD."abbr", 'logo_url', OLD."logo_url", 'color', OLD."color", 'imported_owner', OLD."imported_owner", 'import_external_id', OLD."import_external_id", 'waiver_priority', OLD."waiver_priority", 'faab_remaining', OLD."faab_remaining", 'autodraft', OLD."autodraft", 'auto_lineup', OLD."auto_lineup", 'franchise_id', OLD."franchise_id", 'left_at', OLD."left_at", 'left_name', OLD."left_name"), '$.left_choice', OLD."left_choice", '$.left_decided_at', OLD."left_decided_at", '$.created_at', OLD."created_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'fantasy_team' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_fantasy_team_k" BEFORE UPDATE OF "id" ON "fantasy_team" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of fantasy_team is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_league_i" AFTER INSERT ON "league" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league', CAST(NEW."id" AS TEXT), 'i', NULL, json_set(json_object('id', NEW."id", 'sport', NEW."sport", 'season_id', NEW."season_id", 'name', NEW."name", 'settings', NEW."settings", 'lineage_id', NEW."lineage_id", 'status', NEW."status", 'import_source', NEW."import_source", 'start_period', NEW."start_period", 'created_by', NEW."created_by", 'champion_team_id', NEW."champion_team_id", 'rescore_requested_at', NEW."rescore_requested_at", 'ballot_closes_at', NEW."ballot_closes_at", 'pass_source', NEW."pass_source", 'pass_at', NEW."pass_at"), '$.pass_requested_at', NEW."pass_requested_at", '$.created_at', NEW."created_at", '$.updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'league' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_u" AFTER UPDATE ON "league" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."sport" IS NOT NEW."sport" OR OLD."season_id" IS NOT NEW."season_id" OR OLD."name" IS NOT NEW."name" OR OLD."settings" IS NOT NEW."settings" OR OLD."lineage_id" IS NOT NEW."lineage_id" OR OLD."status" IS NOT NEW."status" OR OLD."import_source" IS NOT NEW."import_source" OR OLD."start_period" IS NOT NEW."start_period" OR OLD."created_by" IS NOT NEW."created_by" OR OLD."champion_team_id" IS NOT NEW."champion_team_id" OR OLD."rescore_requested_at" IS NOT NEW."rescore_requested_at" OR OLD."ballot_closes_at" IS NOT NEW."ballot_closes_at" OR OLD."pass_source" IS NOT NEW."pass_source" OR OLD."pass_at" IS NOT NEW."pass_at" OR OLD."pass_requested_at" IS NOT NEW."pass_requested_at" OR OLD."created_at" IS NOT NEW."created_at" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league', CAST(NEW."id" AS TEXT), 'u', json_set(json_object('id', OLD."id", 'sport', OLD."sport", 'season_id', OLD."season_id", 'name', OLD."name", 'settings', OLD."settings", 'lineage_id', OLD."lineage_id", 'status', OLD."status", 'import_source', OLD."import_source", 'start_period', OLD."start_period", 'created_by', OLD."created_by", 'champion_team_id', OLD."champion_team_id", 'rescore_requested_at', OLD."rescore_requested_at", 'ballot_closes_at', OLD."ballot_closes_at", 'pass_source', OLD."pass_source", 'pass_at', OLD."pass_at"), '$.pass_requested_at', OLD."pass_requested_at", '$.created_at', OLD."created_at", '$.updated_at', OLD."updated_at"), json_set(json_object('id', NEW."id", 'sport', NEW."sport", 'season_id', NEW."season_id", 'name', NEW."name", 'settings', NEW."settings", 'lineage_id', NEW."lineage_id", 'status', NEW."status", 'import_source', NEW."import_source", 'start_period', NEW."start_period", 'created_by', NEW."created_by", 'champion_team_id', NEW."champion_team_id", 'rescore_requested_at', NEW."rescore_requested_at", 'ballot_closes_at', NEW."ballot_closes_at", 'pass_source', NEW."pass_source", 'pass_at', NEW."pass_at"), '$.pass_requested_at', NEW."pass_requested_at", '$.created_at', NEW."created_at", '$.updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'league' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_d" AFTER DELETE ON "league" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league', CAST(OLD."id" AS TEXT), 'd', json_set(json_object('id', OLD."id", 'sport', OLD."sport", 'season_id', OLD."season_id", 'name', OLD."name", 'settings', OLD."settings", 'lineage_id', OLD."lineage_id", 'status', OLD."status", 'import_source', OLD."import_source", 'start_period', OLD."start_period", 'created_by', OLD."created_by", 'champion_team_id', OLD."champion_team_id", 'rescore_requested_at', OLD."rescore_requested_at", 'ballot_closes_at', OLD."ballot_closes_at", 'pass_source', OLD."pass_source", 'pass_at', OLD."pass_at"), '$.pass_requested_at', OLD."pass_requested_at", '$.created_at', OLD."created_at", '$.updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'league' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_k" BEFORE UPDATE OF "id" ON "league" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of league is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_invite_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_invite_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_invite_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_invite_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_league_invite_i" AFTER INSERT ON "league_invite" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league_invite', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'email', NEW."email", 'invited_by', NEW."invited_by", 'sent_at', NEW."sent_at", 'accepted_at', NEW."accepted_at"), (SELECT v FROM _dd_row WHERE tbl = 'league_invite' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_invite_u" AFTER UPDATE ON "league_invite" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."email" IS NOT NEW."email" OR OLD."invited_by" IS NOT NEW."invited_by" OR OLD."sent_at" IS NOT NEW."sent_at" OR OLD."accepted_at" IS NOT NEW."accepted_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league_invite', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'email', OLD."email", 'invited_by', OLD."invited_by", 'sent_at', OLD."sent_at", 'accepted_at', OLD."accepted_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'email', NEW."email", 'invited_by', NEW."invited_by", 'sent_at', NEW."sent_at", 'accepted_at', NEW."accepted_at"), (SELECT v FROM _dd_row WHERE tbl = 'league_invite' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_invite_d" AFTER DELETE ON "league_invite" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league_invite', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'email', OLD."email", 'invited_by', OLD."invited_by", 'sent_at', OLD."sent_at", 'accepted_at', OLD."accepted_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'league_invite' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_invite_k" BEFORE UPDATE OF "id" ON "league_invite" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of league_invite is immutable (delete and insert instead)');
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league_member', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'user_id', NEW."user_id", 'role', NEW."role", 'team_id', NEW."team_id", 'dues_paid', NEW."dues_paid", 'next_dues_paid', NEW."next_dues_paid", 'game_alerts', NEW."game_alerts", 'joined_at', NEW."joined_at"), (SELECT v FROM _dd_row WHERE tbl = 'league_member' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_member_u" AFTER UPDATE ON "league_member" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."user_id" IS NOT NEW."user_id" OR OLD."role" IS NOT NEW."role" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."dues_paid" IS NOT NEW."dues_paid" OR OLD."next_dues_paid" IS NOT NEW."next_dues_paid" OR OLD."game_alerts" IS NOT NEW."game_alerts" OR OLD."joined_at" IS NOT NEW."joined_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league_member', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'user_id', OLD."user_id", 'role', OLD."role", 'team_id', OLD."team_id", 'dues_paid', OLD."dues_paid", 'next_dues_paid', OLD."next_dues_paid", 'game_alerts', OLD."game_alerts", 'joined_at', OLD."joined_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'user_id', NEW."user_id", 'role', NEW."role", 'team_id', NEW."team_id", 'dues_paid', NEW."dues_paid", 'next_dues_paid', NEW."next_dues_paid", 'game_alerts', NEW."game_alerts", 'joined_at', NEW."joined_at"), (SELECT v FROM _dd_row WHERE tbl = 'league_member' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_member_d" AFTER DELETE ON "league_member" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league_member', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'user_id', OLD."user_id", 'role', OLD."role", 'team_id', OLD."team_id", 'dues_paid', OLD."dues_paid", 'next_dues_paid', OLD."next_dues_paid", 'game_alerts', OLD."game_alerts", 'joined_at', OLD."joined_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'league_member' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_member_k" BEFORE UPDATE OF "id" ON "league_member" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of league_member is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_secret_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_secret_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_secret_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_league_secret_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_league_secret_i" AFTER INSERT ON "league_secret" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league_secret', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'invite_token', NEW."invite_token"), (SELECT v FROM _dd_row WHERE tbl = 'league_secret' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_secret_u" AFTER UPDATE ON "league_secret" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."invite_token" IS NOT NEW."invite_token")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league_secret', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'invite_token', OLD."invite_token"), json_object('id', NEW."id", 'invite_token', NEW."invite_token"), (SELECT v FROM _dd_row WHERE tbl = 'league_secret' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_secret_d" AFTER DELETE ON "league_secret" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'league_secret', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'invite_token', OLD."invite_token"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'league_secret' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_league_secret_k" BEFORE UPDATE OF "id" ON "league_secret" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of league_secret is immutable (delete and insert instead)');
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lineup_lock', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'game_id', NEW."game_id", 'period', NEW."period", 'slot', NEW."slot", 'locked_at', NEW."locked_at"), (SELECT v FROM _dd_row WHERE tbl = 'lineup_lock' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lineup_lock_u" AFTER UPDATE ON "lineup_lock" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."player_id" IS NOT NEW."player_id" OR OLD."game_id" IS NOT NEW."game_id" OR OLD."period" IS NOT NEW."period" OR OLD."slot" IS NOT NEW."slot" OR OLD."locked_at" IS NOT NEW."locked_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lineup_lock', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'game_id', OLD."game_id", 'period', OLD."period", 'slot', OLD."slot", 'locked_at', OLD."locked_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'game_id', NEW."game_id", 'period', NEW."period", 'slot', NEW."slot", 'locked_at', NEW."locked_at"), (SELECT v FROM _dd_row WHERE tbl = 'lineup_lock' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lineup_lock_d" AFTER DELETE ON "lineup_lock" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lineup_lock', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'game_id', OLD."game_id", 'period', OLD."period", 'slot', OLD."slot", 'locked_at', OLD."locked_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'lineup_lock' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lineup_lock_k" BEFORE UPDATE OF "id" ON "lineup_lock" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of lineup_lock is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lineup_plan_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lineup_plan_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lineup_plan_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lineup_plan_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_lineup_plan_i" AFTER INSERT ON "lineup_plan" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lineup_plan', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'day', NEW."day", 'slots', NEW."slots", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'lineup_plan' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lineup_plan_u" AFTER UPDATE ON "lineup_plan" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."day" IS NOT NEW."day" OR OLD."slots" IS NOT NEW."slots" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lineup_plan', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'day', OLD."day", 'slots', OLD."slots", 'updated_at', OLD."updated_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'day', NEW."day", 'slots', NEW."slots", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'lineup_plan' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lineup_plan_d" AFTER DELETE ON "lineup_plan" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lineup_plan', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'day', OLD."day", 'slots', OLD."slots", 'updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'lineup_plan' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lineup_plan_k" BEFORE UPDATE OF "id" ON "lineup_plan" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of lineup_plan is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lore_note_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lore_note_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lore_note_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lore_note_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_lore_note_i" AFTER INSERT ON "lore_note" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lore_note', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'lineage_id', NEW."lineage_id", 'year', NEW."year", 'kind', NEW."kind", 'text', NEW."text", 'created_by', NEW."created_by", 'created_at', NEW."created_at", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'lore_note' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lore_note_u" AFTER UPDATE ON "lore_note" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."lineage_id" IS NOT NEW."lineage_id" OR OLD."year" IS NOT NEW."year" OR OLD."kind" IS NOT NEW."kind" OR OLD."text" IS NOT NEW."text" OR OLD."created_by" IS NOT NEW."created_by" OR OLD."created_at" IS NOT NEW."created_at" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lore_note', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'lineage_id', OLD."lineage_id", 'year', OLD."year", 'kind', OLD."kind", 'text', OLD."text", 'created_by', OLD."created_by", 'created_at', OLD."created_at", 'updated_at', OLD."updated_at"), json_object('id', NEW."id", 'lineage_id', NEW."lineage_id", 'year', NEW."year", 'kind', NEW."kind", 'text', NEW."text", 'created_by', NEW."created_by", 'created_at', NEW."created_at", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'lore_note' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lore_note_d" AFTER DELETE ON "lore_note" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lore_note', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'lineage_id', OLD."lineage_id", 'year', OLD."year", 'kind', OLD."kind", 'text', OLD."text", 'created_by', OLD."created_by", 'created_at', OLD."created_at", 'updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'lore_note' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lore_note_k" BEFORE UPDATE OF "id" ON "lore_note" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of lore_note is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lore_season_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lore_season_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lore_season_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_lore_season_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_lore_season_i" AFTER INSERT ON "lore_season" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lore_season', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'lineage_id', NEW."lineage_id", 'year', NEW."year", 'source', NEW."source", 'depth', NEW."depth", 'teams', NEW."teams", 'games', NEW."games", 'created_by', NEW."created_by", 'created_at', NEW."created_at", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'lore_season' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lore_season_u" AFTER UPDATE ON "lore_season" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."lineage_id" IS NOT NEW."lineage_id" OR OLD."year" IS NOT NEW."year" OR OLD."source" IS NOT NEW."source" OR OLD."depth" IS NOT NEW."depth" OR OLD."teams" IS NOT NEW."teams" OR OLD."games" IS NOT NEW."games" OR OLD."created_by" IS NOT NEW."created_by" OR OLD."created_at" IS NOT NEW."created_at" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lore_season', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'lineage_id', OLD."lineage_id", 'year', OLD."year", 'source', OLD."source", 'depth', OLD."depth", 'teams', OLD."teams", 'games', OLD."games", 'created_by', OLD."created_by", 'created_at', OLD."created_at", 'updated_at', OLD."updated_at"), json_object('id', NEW."id", 'lineage_id', NEW."lineage_id", 'year', NEW."year", 'source', NEW."source", 'depth', NEW."depth", 'teams', NEW."teams", 'games', NEW."games", 'created_by', NEW."created_by", 'created_at', NEW."created_at", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'lore_season' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lore_season_d" AFTER DELETE ON "lore_season" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'lore_season', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'lineage_id', OLD."lineage_id", 'year', OLD."year", 'source', OLD."source", 'depth', OLD."depth", 'teams', OLD."teams", 'games', OLD."games", 'created_by', OLD."created_by", 'created_at', OLD."created_at", 'updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'lore_season' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_lore_season_k" BEFORE UPDATE OF "id" ON "lore_season" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of lore_season is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_matchup_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_matchup_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_matchup_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_matchup_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_matchup_i" AFTER INSERT ON "matchup" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'matchup', CAST(NEW."id" AS TEXT), 'i', NULL, json_set(json_object('id', NEW."id", 'league_id', NEW."league_id", 'period', NEW."period", 'home_team_id', NEW."home_team_id", 'away_team_id', NEW."away_team_id", 'home_points', NEW."home_points", 'away_points', NEW."away_points", 'home_lineup', NEW."home_lineup", 'away_lineup', NEW."away_lineup", 'home_bench', NEW."home_bench", 'away_bench', NEW."away_bench", 'home_cards', NEW."home_cards", 'away_cards', NEW."away_cards", 'home_cats', NEW."home_cats", 'away_cats', NEW."away_cats"), '$.final', NEW."final", '$.kind', NEW."kind", '$.round', NEW."round", '$.home_seed', NEW."home_seed", '$.away_seed', NEW."away_seed"), (SELECT v FROM _dd_row WHERE tbl = 'matchup' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_matchup_u" AFTER UPDATE ON "matchup" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."period" IS NOT NEW."period" OR OLD."home_team_id" IS NOT NEW."home_team_id" OR OLD."away_team_id" IS NOT NEW."away_team_id" OR OLD."home_points" IS NOT NEW."home_points" OR OLD."away_points" IS NOT NEW."away_points" OR OLD."home_lineup" IS NOT NEW."home_lineup" OR OLD."away_lineup" IS NOT NEW."away_lineup" OR OLD."home_bench" IS NOT NEW."home_bench" OR OLD."away_bench" IS NOT NEW."away_bench" OR OLD."home_cards" IS NOT NEW."home_cards" OR OLD."away_cards" IS NOT NEW."away_cards" OR OLD."home_cats" IS NOT NEW."home_cats" OR OLD."away_cats" IS NOT NEW."away_cats" OR OLD."final" IS NOT NEW."final" OR OLD."kind" IS NOT NEW."kind" OR OLD."round" IS NOT NEW."round" OR OLD."home_seed" IS NOT NEW."home_seed" OR OLD."away_seed" IS NOT NEW."away_seed")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'matchup', CAST(NEW."id" AS TEXT), 'u', json_set(json_object('id', OLD."id", 'league_id', OLD."league_id", 'period', OLD."period", 'home_team_id', OLD."home_team_id", 'away_team_id', OLD."away_team_id", 'home_points', OLD."home_points", 'away_points', OLD."away_points", 'home_lineup', OLD."home_lineup", 'away_lineup', OLD."away_lineup", 'home_bench', OLD."home_bench", 'away_bench', OLD."away_bench", 'home_cards', OLD."home_cards", 'away_cards', OLD."away_cards", 'home_cats', OLD."home_cats", 'away_cats', OLD."away_cats"), '$.final', OLD."final", '$.kind', OLD."kind", '$.round', OLD."round", '$.home_seed', OLD."home_seed", '$.away_seed', OLD."away_seed"), json_set(json_object('id', NEW."id", 'league_id', NEW."league_id", 'period', NEW."period", 'home_team_id', NEW."home_team_id", 'away_team_id', NEW."away_team_id", 'home_points', NEW."home_points", 'away_points', NEW."away_points", 'home_lineup', NEW."home_lineup", 'away_lineup', NEW."away_lineup", 'home_bench', NEW."home_bench", 'away_bench', NEW."away_bench", 'home_cards', NEW."home_cards", 'away_cards', NEW."away_cards", 'home_cats', NEW."home_cats", 'away_cats', NEW."away_cats"), '$.final', NEW."final", '$.kind', NEW."kind", '$.round', NEW."round", '$.home_seed', NEW."home_seed", '$.away_seed', NEW."away_seed"), (SELECT v FROM _dd_row WHERE tbl = 'matchup' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_matchup_d" AFTER DELETE ON "matchup" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'matchup', CAST(OLD."id" AS TEXT), 'd', json_set(json_object('id', OLD."id", 'league_id', OLD."league_id", 'period', OLD."period", 'home_team_id', OLD."home_team_id", 'away_team_id', OLD."away_team_id", 'home_points', OLD."home_points", 'away_points', OLD."away_points", 'home_lineup', OLD."home_lineup", 'away_lineup', OLD."away_lineup", 'home_bench', OLD."home_bench", 'away_bench', OLD."away_bench", 'home_cards', OLD."home_cards", 'away_cards', OLD."away_cards", 'home_cats', OLD."home_cats", 'away_cats', OLD."away_cats"), '$.final', OLD."final", '$.kind', OLD."kind", '$.round', OLD."round", '$.home_seed', OLD."home_seed", '$.away_seed', OLD."away_seed"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'matchup' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_matchup_k" BEFORE UPDATE OF "id" ON "matchup" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of matchup is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_opponent_rank_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_opponent_rank_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_opponent_rank_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_opponent_rank_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_opponent_rank_i" AFTER INSERT ON "opponent_rank" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'opponent_rank', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'pro_team_id', NEW."pro_team_id", 'position', NEW."position", 'rank', NEW."rank", 'avg_allowed', NEW."avg_allowed", 'games', NEW."games", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'opponent_rank' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_opponent_rank_u" AFTER UPDATE ON "opponent_rank" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."pro_team_id" IS NOT NEW."pro_team_id" OR OLD."position" IS NOT NEW."position" OR OLD."rank" IS NOT NEW."rank" OR OLD."avg_allowed" IS NOT NEW."avg_allowed" OR OLD."games" IS NOT NEW."games" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'opponent_rank', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'pro_team_id', OLD."pro_team_id", 'position', OLD."position", 'rank', OLD."rank", 'avg_allowed', OLD."avg_allowed", 'games', OLD."games", 'updated_at', OLD."updated_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'pro_team_id', NEW."pro_team_id", 'position', NEW."position", 'rank', NEW."rank", 'avg_allowed', NEW."avg_allowed", 'games', NEW."games", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'opponent_rank' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_opponent_rank_d" AFTER DELETE ON "opponent_rank" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'opponent_rank', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'pro_team_id', OLD."pro_team_id", 'position', OLD."position", 'rank', OLD."rank", 'avg_allowed', OLD."avg_allowed", 'games', OLD."games", 'updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'opponent_rank' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_opponent_rank_k" BEFORE UPDATE OF "id" ON "opponent_rank" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of opponent_rank is immutable (delete and insert instead)');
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'outbox', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'kind', NEW."kind", 'user_ids', NEW."user_ids", 'title', NEW."title", 'body', NEW."body", 'url', NEW."url", 'created_at', NEW."created_at", 'delivered_at', NEW."delivered_at"), (SELECT v FROM _dd_row WHERE tbl = 'outbox' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_outbox_u" AFTER UPDATE ON "outbox" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."kind" IS NOT NEW."kind" OR OLD."user_ids" IS NOT NEW."user_ids" OR OLD."title" IS NOT NEW."title" OR OLD."body" IS NOT NEW."body" OR OLD."url" IS NOT NEW."url" OR OLD."created_at" IS NOT NEW."created_at" OR OLD."delivered_at" IS NOT NEW."delivered_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'outbox', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'kind', OLD."kind", 'user_ids', OLD."user_ids", 'title', OLD."title", 'body', OLD."body", 'url', OLD."url", 'created_at', OLD."created_at", 'delivered_at', OLD."delivered_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'kind', NEW."kind", 'user_ids', NEW."user_ids", 'title', NEW."title", 'body', NEW."body", 'url', NEW."url", 'created_at', NEW."created_at", 'delivered_at', NEW."delivered_at"), (SELECT v FROM _dd_row WHERE tbl = 'outbox' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_outbox_d" AFTER DELETE ON "outbox" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'outbox', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'kind', OLD."kind", 'user_ids', OLD."user_ids", 'title', OLD."title", 'body', OLD."body", 'url', OLD."url", 'created_at', OLD."created_at", 'delivered_at', OLD."delivered_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'outbox' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_outbox_k" BEFORE UPDATE OF "id" ON "outbox" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of outbox is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_pick_owner_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_pick_owner_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_pick_owner_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_pick_owner_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_pick_owner_i" AFTER INSERT ON "pick_owner" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'pick_owner', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'season', NEW."season", 'round', NEW."round", 'original_team_id', NEW."original_team_id", 'owner_team_id', NEW."owner_team_id"), (SELECT v FROM _dd_row WHERE tbl = 'pick_owner' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_pick_owner_u" AFTER UPDATE ON "pick_owner" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."season" IS NOT NEW."season" OR OLD."round" IS NOT NEW."round" OR OLD."original_team_id" IS NOT NEW."original_team_id" OR OLD."owner_team_id" IS NOT NEW."owner_team_id")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'pick_owner', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'season', OLD."season", 'round', OLD."round", 'original_team_id', OLD."original_team_id", 'owner_team_id', OLD."owner_team_id"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'season', NEW."season", 'round', NEW."round", 'original_team_id', NEW."original_team_id", 'owner_team_id', NEW."owner_team_id"), (SELECT v FROM _dd_row WHERE tbl = 'pick_owner' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_pick_owner_d" AFTER DELETE ON "pick_owner" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'pick_owner', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'season', OLD."season", 'round', OLD."round", 'original_team_id', OLD."original_team_id", 'owner_team_id', OLD."owner_team_id"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'pick_owner' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_pick_owner_k" BEFORE UPDATE OF "id" ON "pick_owner" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of pick_owner is immutable (delete and insert instead)');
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'name', NEW."name", 'position', NEW."position", 'pro_team_id', NEW."pro_team_id", 'active', NEW."active", 'adp', NEW."adp"), (SELECT v FROM _dd_row WHERE tbl = 'player' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_u" AFTER UPDATE ON "player" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."name" IS NOT NEW."name" OR OLD."position" IS NOT NEW."position" OR OLD."pro_team_id" IS NOT NEW."pro_team_id" OR OLD."active" IS NOT NEW."active" OR OLD."adp" IS NOT NEW."adp")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'name', OLD."name", 'position', OLD."position", 'pro_team_id', OLD."pro_team_id", 'active', OLD."active", 'adp', OLD."adp"), json_object('id', NEW."id", 'name', NEW."name", 'position', NEW."position", 'pro_team_id', NEW."pro_team_id", 'active', NEW."active", 'adp', NEW."adp"), (SELECT v FROM _dd_row WHERE tbl = 'player' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_d" AFTER DELETE ON "player" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'name', OLD."name", 'position', OLD."position", 'pro_team_id', OLD."pro_team_id", 'active', OLD."active", 'adp', OLD."adp"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'player' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_k" BEFORE UPDATE OF "id" ON "player" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of player is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_player_waiver_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_player_waiver_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_player_waiver_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_player_waiver_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_player_waiver_i" AFTER INSERT ON "player_waiver" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player_waiver', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'player_id', NEW."player_id", 'until', NEW."until"), (SELECT v FROM _dd_row WHERE tbl = 'player_waiver' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_waiver_u" AFTER UPDATE ON "player_waiver" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."player_id" IS NOT NEW."player_id" OR OLD."until" IS NOT NEW."until")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player_waiver', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'player_id', OLD."player_id", 'until', OLD."until"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'player_id', NEW."player_id", 'until', NEW."until"), (SELECT v FROM _dd_row WHERE tbl = 'player_waiver' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_waiver_d" AFTER DELETE ON "player_waiver" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'player_waiver', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'player_id', OLD."player_id", 'until', OLD."until"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'player_waiver' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_player_waiver_k" BEFORE UPDATE OF "id" ON "player_waiver" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of player_waiver is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_proposal_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_proposal_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_proposal_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_proposal_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_proposal_i" AFTER INSERT ON "proposal" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'proposal', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'by_user_id', NEW."by_user_id", 'kind', NEW."kind", 'title', NEW."title", 'note', NEW."note", 'changes', NEW."changes", 'options', NEW."options", 'status', NEW."status", 'winner', NEW."winner", 'created_at', NEW."created_at", 'resolved_at', NEW."resolved_at"), (SELECT v FROM _dd_row WHERE tbl = 'proposal' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_proposal_u" AFTER UPDATE ON "proposal" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."by_user_id" IS NOT NEW."by_user_id" OR OLD."kind" IS NOT NEW."kind" OR OLD."title" IS NOT NEW."title" OR OLD."note" IS NOT NEW."note" OR OLD."changes" IS NOT NEW."changes" OR OLD."options" IS NOT NEW."options" OR OLD."status" IS NOT NEW."status" OR OLD."winner" IS NOT NEW."winner" OR OLD."created_at" IS NOT NEW."created_at" OR OLD."resolved_at" IS NOT NEW."resolved_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'proposal', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'by_user_id', OLD."by_user_id", 'kind', OLD."kind", 'title', OLD."title", 'note', OLD."note", 'changes', OLD."changes", 'options', OLD."options", 'status', OLD."status", 'winner', OLD."winner", 'created_at', OLD."created_at", 'resolved_at', OLD."resolved_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'by_user_id', NEW."by_user_id", 'kind', NEW."kind", 'title', NEW."title", 'note', NEW."note", 'changes', NEW."changes", 'options', NEW."options", 'status', NEW."status", 'winner', NEW."winner", 'created_at', NEW."created_at", 'resolved_at', NEW."resolved_at"), (SELECT v FROM _dd_row WHERE tbl = 'proposal' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_proposal_d" AFTER DELETE ON "proposal" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'proposal', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'by_user_id', OLD."by_user_id", 'kind', OLD."kind", 'title', OLD."title", 'note', OLD."note", 'changes', OLD."changes", 'options', OLD."options", 'status', OLD."status", 'winner', OLD."winner", 'created_at', OLD."created_at", 'resolved_at', OLD."resolved_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'proposal' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_proposal_k" BEFORE UPDATE OF "id" ON "proposal" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of proposal is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_proposal_vote_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_proposal_vote_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_proposal_vote_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_proposal_vote_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_proposal_vote_i" AFTER INSERT ON "proposal_vote" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'proposal_vote', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'proposal_id', NEW."proposal_id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'choice', NEW."choice", 'at', NEW."at"), (SELECT v FROM _dd_row WHERE tbl = 'proposal_vote' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_proposal_vote_u" AFTER UPDATE ON "proposal_vote" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."proposal_id" IS NOT NEW."proposal_id" OR OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."choice" IS NOT NEW."choice" OR OLD."at" IS NOT NEW."at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'proposal_vote', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'proposal_id', OLD."proposal_id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'choice', OLD."choice", 'at', OLD."at"), json_object('id', NEW."id", 'proposal_id', NEW."proposal_id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'choice', NEW."choice", 'at', NEW."at"), (SELECT v FROM _dd_row WHERE tbl = 'proposal_vote' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_proposal_vote_d" AFTER DELETE ON "proposal_vote" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'proposal_vote', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'proposal_id', OLD."proposal_id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'choice', OLD."choice", 'at', OLD."at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'proposal_vote' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_proposal_vote_k" BEFORE UPDATE OF "id" ON "proposal_vote" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of proposal_vote is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_redzone_screen_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_redzone_screen_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_redzone_screen_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_redzone_screen_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_redzone_screen_i" AFTER INSERT ON "redzone_screen" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'redzone_screen', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'user_id', NEW."user_id", 'featured_matchup_id', NEW."featured_matchup_id", 'auto', NEW."auto", 'takeovers', NEW."takeovers", 'sound', NEW."sound", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'redzone_screen' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_redzone_screen_u" AFTER UPDATE ON "redzone_screen" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."user_id" IS NOT NEW."user_id" OR OLD."featured_matchup_id" IS NOT NEW."featured_matchup_id" OR OLD."auto" IS NOT NEW."auto" OR OLD."takeovers" IS NOT NEW."takeovers" OR OLD."sound" IS NOT NEW."sound" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'redzone_screen', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'user_id', OLD."user_id", 'featured_matchup_id', OLD."featured_matchup_id", 'auto', OLD."auto", 'takeovers', OLD."takeovers", 'sound', OLD."sound", 'updated_at', OLD."updated_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'user_id', NEW."user_id", 'featured_matchup_id', NEW."featured_matchup_id", 'auto', NEW."auto", 'takeovers', NEW."takeovers", 'sound', NEW."sound", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'redzone_screen' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_redzone_screen_d" AFTER DELETE ON "redzone_screen" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'redzone_screen', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'user_id', OLD."user_id", 'featured_matchup_id', OLD."featured_matchup_id", 'auto', OLD."auto", 'takeovers', OLD."takeovers", 'sound', OLD."sound", 'updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'redzone_screen' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_redzone_screen_k" BEFORE UPDATE OF "id" ON "redzone_screen" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of redzone_screen is immutable (delete and insert instead)');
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
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'roster_entry', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'slot', NEW."slot", 'acquired_via', NEW."acquired_via", 'acquired_at', NEW."acquired_at"), (SELECT v FROM _dd_row WHERE tbl = 'roster_entry' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_roster_entry_u" AFTER UPDATE ON "roster_entry" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."player_id" IS NOT NEW."player_id" OR OLD."slot" IS NOT NEW."slot" OR OLD."acquired_via" IS NOT NEW."acquired_via" OR OLD."acquired_at" IS NOT NEW."acquired_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'roster_entry', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'slot', OLD."slot", 'acquired_via', OLD."acquired_via", 'acquired_at', OLD."acquired_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'player_id', NEW."player_id", 'slot', NEW."slot", 'acquired_via', NEW."acquired_via", 'acquired_at', NEW."acquired_at"), (SELECT v FROM _dd_row WHERE tbl = 'roster_entry' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_roster_entry_d" AFTER DELETE ON "roster_entry" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'roster_entry', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'player_id', OLD."player_id", 'slot', OLD."slot", 'acquired_via', OLD."acquired_via", 'acquired_at', OLD."acquired_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'roster_entry' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_roster_entry_k" BEFORE UPDATE OF "id" ON "roster_entry" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of roster_entry is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_team_period_stat_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_team_period_stat_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_team_period_stat_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_team_period_stat_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_team_period_stat_i" AFTER INSERT ON "team_period_stat" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'team_period_stat', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'period', NEW."period", 'totals', NEW."totals", 'games', NEW."games", 'final', NEW."final", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'team_period_stat' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_team_period_stat_u" AFTER UPDATE ON "team_period_stat" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."period" IS NOT NEW."period" OR OLD."totals" IS NOT NEW."totals" OR OLD."games" IS NOT NEW."games" OR OLD."final" IS NOT NEW."final" OR OLD."updated_at" IS NOT NEW."updated_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'team_period_stat', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'period', OLD."period", 'totals', OLD."totals", 'games', OLD."games", 'final', OLD."final", 'updated_at', OLD."updated_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'period', NEW."period", 'totals', NEW."totals", 'games', NEW."games", 'final', NEW."final", 'updated_at', NEW."updated_at"), (SELECT v FROM _dd_row WHERE tbl = 'team_period_stat' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_team_period_stat_d" AFTER DELETE ON "team_period_stat" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'team_period_stat', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'period', OLD."period", 'totals', OLD."totals", 'games', OLD."games", 'final', OLD."final", 'updated_at', OLD."updated_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'team_period_stat' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_team_period_stat_k" BEFORE UPDATE OF "id" ON "team_period_stat" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of team_period_stat is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_timer_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_timer_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_timer_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_timer_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_timer_i" AFTER INSERT ON "timer" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'timer', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'kind', NEW."kind", 'due_at', NEW."due_at"), (SELECT v FROM _dd_row WHERE tbl = 'timer' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_timer_u" AFTER UPDATE ON "timer" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."kind" IS NOT NEW."kind" OR OLD."due_at" IS NOT NEW."due_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'timer', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'kind', OLD."kind", 'due_at', OLD."due_at"), json_object('id', NEW."id", 'kind', NEW."kind", 'due_at', NEW."due_at"), (SELECT v FROM _dd_row WHERE tbl = 'timer' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_timer_d" AFTER DELETE ON "timer" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'timer', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'kind', OLD."kind", 'due_at', OLD."due_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'timer' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_timer_k" BEFORE UPDATE OF "id" ON "timer" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of timer is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_trade_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_trade_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_trade_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_trade_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_trade_i" AFTER INSERT ON "trade" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'trade', CAST(NEW."id" AS TEXT), 'i', NULL, json_set(json_object('id', NEW."id", 'league_id', NEW."league_id", 'proposer_team_id', NEW."proposer_team_id", 'receiver_team_id', NEW."receiver_team_id", 'status', NEW."status", 'note', NEW."note", 'proposer_drops', NEW."proposer_drops", 'receiver_drops', NEW."receiver_drops", 'counter_of', NEW."counter_of", 'proposed_by', NEW."proposed_by", 'created_at', NEW."created_at", 'expires_at', NEW."expires_at", 'responded_at', NEW."responded_at", 'review_ends_at', NEW."review_ends_at", 'completed_at', NEW."completed_at"), '$.reason', NEW."reason"), (SELECT v FROM _dd_row WHERE tbl = 'trade' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_trade_u" AFTER UPDATE ON "trade" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."proposer_team_id" IS NOT NEW."proposer_team_id" OR OLD."receiver_team_id" IS NOT NEW."receiver_team_id" OR OLD."status" IS NOT NEW."status" OR OLD."note" IS NOT NEW."note" OR OLD."proposer_drops" IS NOT NEW."proposer_drops" OR OLD."receiver_drops" IS NOT NEW."receiver_drops" OR OLD."counter_of" IS NOT NEW."counter_of" OR OLD."proposed_by" IS NOT NEW."proposed_by" OR OLD."created_at" IS NOT NEW."created_at" OR OLD."expires_at" IS NOT NEW."expires_at" OR OLD."responded_at" IS NOT NEW."responded_at" OR OLD."review_ends_at" IS NOT NEW."review_ends_at" OR OLD."completed_at" IS NOT NEW."completed_at" OR OLD."reason" IS NOT NEW."reason")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'trade', CAST(NEW."id" AS TEXT), 'u', json_set(json_object('id', OLD."id", 'league_id', OLD."league_id", 'proposer_team_id', OLD."proposer_team_id", 'receiver_team_id', OLD."receiver_team_id", 'status', OLD."status", 'note', OLD."note", 'proposer_drops', OLD."proposer_drops", 'receiver_drops', OLD."receiver_drops", 'counter_of', OLD."counter_of", 'proposed_by', OLD."proposed_by", 'created_at', OLD."created_at", 'expires_at', OLD."expires_at", 'responded_at', OLD."responded_at", 'review_ends_at', OLD."review_ends_at", 'completed_at', OLD."completed_at"), '$.reason', OLD."reason"), json_set(json_object('id', NEW."id", 'league_id', NEW."league_id", 'proposer_team_id', NEW."proposer_team_id", 'receiver_team_id', NEW."receiver_team_id", 'status', NEW."status", 'note', NEW."note", 'proposer_drops', NEW."proposer_drops", 'receiver_drops', NEW."receiver_drops", 'counter_of', NEW."counter_of", 'proposed_by', NEW."proposed_by", 'created_at', NEW."created_at", 'expires_at', NEW."expires_at", 'responded_at', NEW."responded_at", 'review_ends_at', NEW."review_ends_at", 'completed_at', NEW."completed_at"), '$.reason', NEW."reason"), (SELECT v FROM _dd_row WHERE tbl = 'trade' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_trade_d" AFTER DELETE ON "trade" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'trade', CAST(OLD."id" AS TEXT), 'd', json_set(json_object('id', OLD."id", 'league_id', OLD."league_id", 'proposer_team_id', OLD."proposer_team_id", 'receiver_team_id', OLD."receiver_team_id", 'status', OLD."status", 'note', OLD."note", 'proposer_drops', OLD."proposer_drops", 'receiver_drops', OLD."receiver_drops", 'counter_of', OLD."counter_of", 'proposed_by', OLD."proposed_by", 'created_at', OLD."created_at", 'expires_at', OLD."expires_at", 'responded_at', OLD."responded_at", 'review_ends_at', OLD."review_ends_at", 'completed_at', OLD."completed_at"), '$.reason', OLD."reason"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'trade' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_trade_k" BEFORE UPDATE OF "id" ON "trade" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of trade is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_trade_item_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_trade_item_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_trade_item_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_trade_item_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_trade_item_i" AFTER INSERT ON "trade_item" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'trade_item', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'trade_id', NEW."trade_id", 'league_id', NEW."league_id", 'from_team_id', NEW."from_team_id", 'to_team_id', NEW."to_team_id", 'player_id', NEW."player_id", 'card_id', NEW."card_id", 'pick_season', NEW."pick_season", 'pick_round', NEW."pick_round", 'pick_original_team_id', NEW."pick_original_team_id"), (SELECT v FROM _dd_row WHERE tbl = 'trade_item' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_trade_item_u" AFTER UPDATE ON "trade_item" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."trade_id" IS NOT NEW."trade_id" OR OLD."league_id" IS NOT NEW."league_id" OR OLD."from_team_id" IS NOT NEW."from_team_id" OR OLD."to_team_id" IS NOT NEW."to_team_id" OR OLD."player_id" IS NOT NEW."player_id" OR OLD."card_id" IS NOT NEW."card_id" OR OLD."pick_season" IS NOT NEW."pick_season" OR OLD."pick_round" IS NOT NEW."pick_round" OR OLD."pick_original_team_id" IS NOT NEW."pick_original_team_id")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'trade_item', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'trade_id', OLD."trade_id", 'league_id', OLD."league_id", 'from_team_id', OLD."from_team_id", 'to_team_id', OLD."to_team_id", 'player_id', OLD."player_id", 'card_id', OLD."card_id", 'pick_season', OLD."pick_season", 'pick_round', OLD."pick_round", 'pick_original_team_id', OLD."pick_original_team_id"), json_object('id', NEW."id", 'trade_id', NEW."trade_id", 'league_id', NEW."league_id", 'from_team_id', NEW."from_team_id", 'to_team_id', NEW."to_team_id", 'player_id', NEW."player_id", 'card_id', NEW."card_id", 'pick_season', NEW."pick_season", 'pick_round', NEW."pick_round", 'pick_original_team_id', NEW."pick_original_team_id"), (SELECT v FROM _dd_row WHERE tbl = 'trade_item' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_trade_item_d" AFTER DELETE ON "trade_item" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'trade_item', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'trade_id', OLD."trade_id", 'league_id', OLD."league_id", 'from_team_id', OLD."from_team_id", 'to_team_id', OLD."to_team_id", 'player_id', OLD."player_id", 'card_id', OLD."card_id", 'pick_season', OLD."pick_season", 'pick_round', OLD."pick_round", 'pick_original_team_id', OLD."pick_original_team_id"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'trade_item' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_trade_item_k" BEFORE UPDATE OF "id" ON "trade_item" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of trade_item is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_trade_vote_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_trade_vote_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_trade_vote_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_trade_vote_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_trade_vote_i" AFTER INSERT ON "trade_vote" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'trade_vote', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'trade_id', NEW."trade_id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'veto', NEW."veto", 'at', NEW."at"), (SELECT v FROM _dd_row WHERE tbl = 'trade_vote' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_trade_vote_u" AFTER UPDATE ON "trade_vote" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."trade_id" IS NOT NEW."trade_id" OR OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."veto" IS NOT NEW."veto" OR OLD."at" IS NOT NEW."at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'trade_vote', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'trade_id', OLD."trade_id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'veto', OLD."veto", 'at', OLD."at"), json_object('id', NEW."id", 'trade_id', NEW."trade_id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'veto', NEW."veto", 'at', NEW."at"), (SELECT v FROM _dd_row WHERE tbl = 'trade_vote' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_trade_vote_d" AFTER DELETE ON "trade_vote" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'trade_vote', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'trade_id', OLD."trade_id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'veto', OLD."veto", 'at', OLD."at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'trade_vote' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_trade_vote_k" BEFORE UPDATE OF "id" ON "trade_vote" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of trade_vote is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_transaction_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_transaction_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_transaction_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_transaction_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_transaction_i" AFTER INSERT ON "transaction" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'transaction', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'kind', NEW."kind", 'add_player_id', NEW."add_player_id", 'drop_player_id', NEW."drop_player_id", 'by_user_id', NEW."by_user_id", 'at', NEW."at"), (SELECT v FROM _dd_row WHERE tbl = 'transaction' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_transaction_u" AFTER UPDATE ON "transaction" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."kind" IS NOT NEW."kind" OR OLD."add_player_id" IS NOT NEW."add_player_id" OR OLD."drop_player_id" IS NOT NEW."drop_player_id" OR OLD."by_user_id" IS NOT NEW."by_user_id" OR OLD."at" IS NOT NEW."at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'transaction', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'kind', OLD."kind", 'add_player_id', OLD."add_player_id", 'drop_player_id', OLD."drop_player_id", 'by_user_id', OLD."by_user_id", 'at', OLD."at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'kind', NEW."kind", 'add_player_id', NEW."add_player_id", 'drop_player_id', NEW."drop_player_id", 'by_user_id', NEW."by_user_id", 'at', NEW."at"), (SELECT v FROM _dd_row WHERE tbl = 'transaction' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_transaction_d" AFTER DELETE ON "transaction" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'transaction', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'kind', OLD."kind", 'add_player_id', OLD."add_player_id", 'drop_player_id', OLD."drop_player_id", 'by_user_id', OLD."by_user_id", 'at', OLD."at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'transaction' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_transaction_k" BEFORE UPDATE OF "id" ON "transaction" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of transaction is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_waiver_claim_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_waiver_claim_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_waiver_claim_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_waiver_claim_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_waiver_claim_i" AFTER INSERT ON "waiver_claim" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'waiver_claim', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'add_player_id', NEW."add_player_id", 'drop_player_id', NEW."drop_player_id", 'bid', NEW."bid", 'rank', NEW."rank", 'status', NEW."status", 'reason', NEW."reason", 'created_at', NEW."created_at", 'processed_at', NEW."processed_at"), (SELECT v FROM _dd_row WHERE tbl = 'waiver_claim' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_waiver_claim_u" AFTER UPDATE ON "waiver_claim" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."team_id" IS NOT NEW."team_id" OR OLD."add_player_id" IS NOT NEW."add_player_id" OR OLD."drop_player_id" IS NOT NEW."drop_player_id" OR OLD."bid" IS NOT NEW."bid" OR OLD."rank" IS NOT NEW."rank" OR OLD."status" IS NOT NEW."status" OR OLD."reason" IS NOT NEW."reason" OR OLD."created_at" IS NOT NEW."created_at" OR OLD."processed_at" IS NOT NEW."processed_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'waiver_claim', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'add_player_id', OLD."add_player_id", 'drop_player_id', OLD."drop_player_id", 'bid', OLD."bid", 'rank', OLD."rank", 'status', OLD."status", 'reason', OLD."reason", 'created_at', OLD."created_at", 'processed_at', OLD."processed_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'team_id', NEW."team_id", 'add_player_id', NEW."add_player_id", 'drop_player_id', NEW."drop_player_id", 'bid', NEW."bid", 'rank', NEW."rank", 'status', NEW."status", 'reason', NEW."reason", 'created_at', NEW."created_at", 'processed_at', NEW."processed_at"), (SELECT v FROM _dd_row WHERE tbl = 'waiver_claim' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_waiver_claim_d" AFTER DELETE ON "waiver_claim" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'waiver_claim', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'team_id', OLD."team_id", 'add_player_id', OLD."add_player_id", 'drop_player_id', OLD."drop_player_id", 'bid', OLD."bid", 'rank', OLD."rank", 'status', OLD."status", 'reason', OLD."reason", 'created_at', OLD."created_at", 'processed_at', OLD."processed_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'waiver_claim' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_waiver_claim_k" BEFORE UPDATE OF "id" ON "waiver_claim" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of waiver_claim is immutable (delete and insert instead)');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_week_recap_i";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_week_recap_u";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_week_recap_d";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "_dd_week_recap_k";
--> statement-breakpoint
CREATE TRIGGER "_dd_week_recap_i" AFTER INSERT ON "week_recap" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'week_recap', CAST(NEW."id" AS TEXT), 'i', NULL, json_object('id', NEW."id", 'league_id', NEW."league_id", 'period', NEW."period", 'data', NEW."data", 'created_at', NEW."created_at", 'sent_at', NEW."sent_at"), (SELECT v FROM _dd_row WHERE tbl = 'week_recap' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_week_recap_u" AFTER UPDATE ON "week_recap" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1 AND (OLD."league_id" IS NOT NEW."league_id" OR OLD."period" IS NOT NEW."period" OR OLD."data" IS NOT NEW."data" OR OLD."created_at" IS NOT NEW."created_at" OR OLD."sent_at" IS NOT NEW."sent_at")
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'week_recap', CAST(NEW."id" AS TEXT), 'u', json_object('id', OLD."id", 'league_id', OLD."league_id", 'period', OLD."period", 'data', OLD."data", 'created_at', OLD."created_at", 'sent_at', OLD."sent_at"), json_object('id', NEW."id", 'league_id', NEW."league_id", 'period', NEW."period", 'data', NEW."data", 'created_at', NEW."created_at", 'sent_at', NEW."sent_at"), (SELECT v FROM _dd_row WHERE tbl = 'week_recap' AND pk = CAST(NEW."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_week_recap_d" AFTER DELETE ON "week_recap" WHEN (SELECT v FROM _dd_ctl WHERE k = 'capture') = 1
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES ((SELECT v FROM _dd_ctl WHERE k = 'txn'), 'week_recap', CAST(OLD."id" AS TEXT), 'd', json_object('id', OLD."id", 'league_id', OLD."league_id", 'period', OLD."period", 'data', OLD."data", 'created_at', OLD."created_at", 'sent_at', OLD."sent_at"), NULL, (SELECT v FROM _dd_row WHERE tbl = 'week_recap' AND pk = CAST(OLD."id" AS TEXT)));
END;
--> statement-breakpoint
CREATE TRIGGER "_dd_week_recap_k" BEFORE UPDATE OF "id" ON "week_recap" WHEN OLD."id" IS NOT NEW."id"
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of week_recap is immutable (delete and insert instead)');
END;
