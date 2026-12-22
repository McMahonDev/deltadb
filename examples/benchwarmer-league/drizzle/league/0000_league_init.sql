CREATE TABLE `card` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`source` text NOT NULL,
	`period` integer,
	`acquired_at` integer NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `card_league_idx` ON `card` (`league_id`);--> statement-breakpoint
CREATE INDEX `card_team_idx` ON `card` (`team_id`);--> statement-breakpoint
CREATE TABLE `card_bid` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`card_id` text NOT NULL,
	`team_id` text NOT NULL,
	`bid` integer NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`processed_at` integer,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `card_bid_league_idx` ON `card_bid` (`league_id`);--> statement-breakpoint
CREATE INDEX `card_bid_card_idx` ON `card_bid` (`card_id`);--> statement-breakpoint
CREATE TABLE `card_play` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`period` integer NOT NULL,
	`team_id` text NOT NULL,
	`card_id` text NOT NULL,
	`kind` text NOT NULL,
	`target_player_id` text,
	`swap_out_player_id` text,
	`swap_in_player_id` text,
	`day` text,
	`created_at` integer NOT NULL,
	`revealed_at` integer,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `card_play_league_period_idx` ON `card_play` (`league_id`,`period`);--> statement-breakpoint
CREATE TABLE `card_signal` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`period` integer NOT NULL,
	`team_id` text NOT NULL,
	`at` integer NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `card_signal_league_period_idx` ON `card_signal` (`league_id`,`period`);--> statement-breakpoint
CREATE TABLE `change_request` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text,
	`by_user_id` text NOT NULL,
	`note` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`closes_at` integer NOT NULL,
	`resolved_at` integer,
	`resolution` text,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "change_request_status_ck" CHECK("status" IN ('open', 'passed', 'failed', 'tied', 'applied', 'withdrawn'))
);
--> statement-breakpoint
CREATE INDEX `change_request_league_idx` ON `change_request` (`league_id`);--> statement-breakpoint
CREATE TABLE `change_request_vote` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text NOT NULL,
	`yes` integer NOT NULL,
	`note` text,
	`at` integer NOT NULL,
	FOREIGN KEY (`request_id`) REFERENCES `change_request`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `change_request_vote_request_idx` ON `change_request_vote` (`request_id`);--> statement-breakpoint
CREATE TABLE `draft` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`type` text NOT NULL,
	`status` text NOT NULL,
	`rounds` integer NOT NULL,
	`pick_seconds` integer NOT NULL,
	`order` text NOT NULL,
	`current_pick` integer NOT NULL,
	`pick_deadline_at` integer,
	`paused_remaining_ms` integer,
	`started_at` integer,
	`completed_at` integer,
	`scheduled_at` integer,
	`order_method` text DEFAULT 'manual' NOT NULL,
	`lottery_at` integer,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "draft_status_ck" CHECK("status" IN ('scheduled', 'live', 'paused', 'complete')),
	CONSTRAINT "draft_type_ck" CHECK("type" IN ('snake', 'offline'))
);
--> statement-breakpoint
CREATE TABLE `draft_pick` (
	`id` text PRIMARY KEY NOT NULL,
	`draft_id` text NOT NULL,
	`league_id` text NOT NULL,
	`overall` integer NOT NULL,
	`round` integer NOT NULL,
	`team_id` text NOT NULL,
	`player_id` text NOT NULL,
	`card_kind` text,
	`picked_by` text,
	`auto` integer NOT NULL,
	`picked_at` integer NOT NULL,
	FOREIGN KEY (`draft_id`) REFERENCES `draft`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `draft_pick_league_idx` ON `draft_pick` (`league_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `draft_pick_draft_overall` ON `draft_pick` (`draft_id`,`overall`);--> statement-breakpoint
CREATE UNIQUE INDEX `draft_pick_draft_player` ON `draft_pick` (`draft_id`,`player_id`);--> statement-breakpoint
CREATE TABLE `draft_queue` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text NOT NULL,
	`player_id` text NOT NULL,
	`rank` integer NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `draft_queue_league_idx` ON `draft_queue` (`league_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `draft_queue_team_player` ON `draft_queue` (`team_id`,`player_id`);--> statement-breakpoint
CREATE TABLE `fantasy_team` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`name` text NOT NULL,
	`abbr` text NOT NULL,
	`logo_url` text,
	`color` text,
	`imported_owner` text,
	`import_external_id` text,
	`waiver_priority` integer NOT NULL,
	`faab_remaining` integer DEFAULT 100 NOT NULL,
	`autodraft` integer DEFAULT false NOT NULL,
	`auto_lineup` integer DEFAULT false NOT NULL,
	`franchise_id` text NOT NULL,
	`left_at` integer,
	`left_name` text,
	`left_choice` text,
	`left_decided_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `fantasy_team_league_idx` ON `fantasy_team` (`league_id`);--> statement-breakpoint
CREATE TABLE `league` (
	`id` text PRIMARY KEY NOT NULL,
	`sport` text NOT NULL,
	`season_id` text NOT NULL,
	`name` text NOT NULL,
	`settings` text NOT NULL,
	`lineage_id` text NOT NULL,
	`status` text DEFAULT 'predraft' NOT NULL,
	`import_source` text,
	`start_period` integer DEFAULT 1 NOT NULL,
	`created_by` text,
	`champion_team_id` text,
	`rescore_requested_at` integer,
	`ballot_closes_at` integer,
	`pass_source` text,
	`pass_at` integer,
	`pass_requested_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "league_status_ck" CHECK("status" IN ('predraft', 'drafting', 'inseason', 'playoffs', 'complete'))
);
--> statement-breakpoint
CREATE INDEX `league_lineage_idx` ON `league` (`lineage_id`);--> statement-breakpoint
CREATE TABLE `league_invite` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`email` text NOT NULL,
	`invited_by` text NOT NULL,
	`sent_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`accepted_at` integer,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `league_invite_league_email` ON `league_invite` (`league_id`,`email`);--> statement-breakpoint
CREATE TABLE `league_member` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`team_id` text,
	`dues_paid` integer DEFAULT false NOT NULL,
	`next_dues_paid` integer DEFAULT false NOT NULL,
	`game_alerts` integer DEFAULT true NOT NULL,
	`joined_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "league_member_role_ck" CHECK("role" IN ('commissioner', 'manager', 'co_manager'))
);
--> statement-breakpoint
CREATE INDEX `league_member_user_idx` ON `league_member` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `league_member_league_user` ON `league_member` (`league_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `league_secret` (
	`id` text PRIMARY KEY NOT NULL,
	`invite_token` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `league_secret_invite_token_unique` ON `league_secret` (`invite_token`);--> statement-breakpoint
CREATE TABLE `lineup_lock` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text NOT NULL,
	`player_id` text NOT NULL,
	`game_id` text NOT NULL,
	`period` integer NOT NULL,
	`slot` text NOT NULL,
	`locked_at` integer NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `lineup_lock_league_period_idx` ON `lineup_lock` (`league_id`,`period`);--> statement-breakpoint
CREATE TABLE `lineup_plan` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text NOT NULL,
	`day` text NOT NULL,
	`slots` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `lineup_plan_league_idx` ON `lineup_plan` (`league_id`);--> statement-breakpoint
CREATE INDEX `lineup_plan_team_idx` ON `lineup_plan` (`team_id`);--> statement-breakpoint
CREATE TABLE `lore_note` (
	`id` text PRIMARY KEY NOT NULL,
	`lineage_id` text NOT NULL,
	`year` integer NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lore_note_lineage_year_kind` ON `lore_note` (`lineage_id`,`year`,`kind`);--> statement-breakpoint
CREATE TABLE `lore_season` (
	`id` text PRIMARY KEY NOT NULL,
	`lineage_id` text NOT NULL,
	`year` integer NOT NULL,
	`source` text NOT NULL,
	`depth` text NOT NULL,
	`teams` text NOT NULL,
	`games` text DEFAULT '[]' NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lore_season_lineage_year` ON `lore_season` (`lineage_id`,`year`);--> statement-breakpoint
CREATE TABLE `matchup` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`period` integer NOT NULL,
	`home_team_id` text NOT NULL,
	`away_team_id` text NOT NULL,
	`home_points` real,
	`away_points` real,
	`home_lineup` text,
	`away_lineup` text,
	`home_bench` text,
	`away_bench` text,
	`home_cards` text,
	`away_cards` text,
	`home_cats` text,
	`away_cats` text,
	`final` integer NOT NULL,
	`kind` text DEFAULT 'regular' NOT NULL,
	`round` integer,
	`home_seed` integer,
	`away_seed` integer,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`home_team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`away_team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `matchup_league_period_idx` ON `matchup` (`league_id`,`period`);--> statement-breakpoint
CREATE TABLE `opponent_rank` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`pro_team_id` text NOT NULL,
	`position` text NOT NULL,
	`rank` integer NOT NULL,
	`avg_allowed` real NOT NULL,
	`games` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `opponent_rank_league_idx` ON `opponent_rank` (`league_id`);--> statement-breakpoint
CREATE TABLE `outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`kind` text NOT NULL,
	`user_ids` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`url` text,
	`created_at` integer NOT NULL,
	`delivered_at` integer
);
--> statement-breakpoint
CREATE INDEX `outbox_pending_idx` ON `outbox` (`delivered_at`);--> statement-breakpoint
CREATE TABLE `pick_owner` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`season` integer NOT NULL,
	`round` integer NOT NULL,
	`original_team_id` text NOT NULL,
	`owner_team_id` text NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `pick_owner_league_idx` ON `pick_owner` (`league_id`);--> statement-breakpoint
CREATE TABLE `player` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`position` text NOT NULL,
	`pro_team_id` text NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`adp` real
);
--> statement-breakpoint
CREATE TABLE `player_waiver` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`player_id` text NOT NULL,
	`until` integer NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `player_waiver_league_idx` ON `player_waiver` (`league_id`);--> statement-breakpoint
CREATE TABLE `proposal` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text,
	`by_user_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`note` text,
	`changes` text,
	`options` text,
	`status` text NOT NULL,
	`winner` integer,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "proposal_kind_ck" CHECK("kind" IN ('rule', 'poll')),
	CONSTRAINT "proposal_status_ck" CHECK("status" IN ('open', 'passed', 'failed', 'tied', 'withdrawn'))
);
--> statement-breakpoint
CREATE INDEX `proposal_league_idx` ON `proposal` (`league_id`);--> statement-breakpoint
CREATE TABLE `proposal_vote` (
	`id` text PRIMARY KEY NOT NULL,
	`proposal_id` text NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text NOT NULL,
	`choice` integer NOT NULL,
	`at` integer NOT NULL,
	FOREIGN KEY (`proposal_id`) REFERENCES `proposal`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `proposal_vote_proposal_idx` ON `proposal_vote` (`proposal_id`);--> statement-breakpoint
CREATE INDEX `proposal_vote_league_idx` ON `proposal_vote` (`league_id`);--> statement-breakpoint
CREATE TABLE `redzone_screen` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`user_id` text NOT NULL,
	`featured_matchup_id` text,
	`auto` integer NOT NULL,
	`takeovers` text NOT NULL,
	`sound` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `redzone_screen_user_idx` ON `redzone_screen` (`user_id`);--> statement-breakpoint
CREATE TABLE `roster_entry` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text NOT NULL,
	`player_id` text NOT NULL,
	`slot` text NOT NULL,
	`acquired_via` text NOT NULL,
	`acquired_at` integer NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `roster_entry_team_idx` ON `roster_entry` (`team_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `roster_entry_team_slot` ON `roster_entry` (`team_id`,`slot`) WHERE "roster_entry"."slot" NOT IN ('BN', 'IR');--> statement-breakpoint
CREATE UNIQUE INDEX `roster_entry_league_player` ON `roster_entry` (`league_id`,`player_id`);--> statement-breakpoint
CREATE TABLE `team_period_stat` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text NOT NULL,
	`period` integer NOT NULL,
	`totals` text NOT NULL,
	`games` text NOT NULL,
	`final` integer NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `team_period_stat_league_period_idx` ON `team_period_stat` (`league_id`,`period`);--> statement-breakpoint
CREATE TABLE `timer` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`due_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `timer_due_idx` ON `timer` (`due_at`);--> statement-breakpoint
CREATE TABLE `trade` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`proposer_team_id` text NOT NULL,
	`receiver_team_id` text NOT NULL,
	`status` text NOT NULL,
	`note` text,
	`proposer_drops` text NOT NULL,
	`receiver_drops` text NOT NULL,
	`counter_of` text,
	`proposed_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`responded_at` integer,
	`review_ends_at` integer,
	`completed_at` integer,
	`reason` text,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`proposer_team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`receiver_team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "trade_status_ck" CHECK("status" IN ('proposed', 'review', 'completed', 'rejected', 'canceled', 'countered', 'vetoed', 'expired', 'failed', 'reversed'))
);
--> statement-breakpoint
CREATE INDEX `trade_league_status_idx` ON `trade` (`league_id`,`status`);--> statement-breakpoint
CREATE TABLE `trade_item` (
	`id` text PRIMARY KEY NOT NULL,
	`trade_id` text NOT NULL,
	`league_id` text NOT NULL,
	`from_team_id` text NOT NULL,
	`to_team_id` text NOT NULL,
	`player_id` text,
	`card_id` text,
	`pick_season` integer,
	`pick_round` integer,
	`pick_original_team_id` text,
	FOREIGN KEY (`trade_id`) REFERENCES `trade`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `trade_item_trade_idx` ON `trade_item` (`trade_id`);--> statement-breakpoint
CREATE INDEX `trade_item_league_idx` ON `trade_item` (`league_id`);--> statement-breakpoint
CREATE TABLE `trade_vote` (
	`id` text PRIMARY KEY NOT NULL,
	`trade_id` text NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text NOT NULL,
	`veto` integer NOT NULL,
	`at` integer NOT NULL,
	FOREIGN KEY (`trade_id`) REFERENCES `trade`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `trade_vote_trade_idx` ON `trade_vote` (`trade_id`);--> statement-breakpoint
CREATE TABLE `transaction` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text,
	`kind` text NOT NULL,
	`add_player_id` text,
	`drop_player_id` text,
	`by_user_id` text,
	`at` integer NOT NULL,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `transaction_league_at_idx` ON `transaction` (`league_id`,`at`);--> statement-breakpoint
CREATE TABLE `waiver_claim` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text NOT NULL,
	`add_player_id` text NOT NULL,
	`drop_player_id` text,
	`bid` integer NOT NULL,
	`rank` integer NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`created_at` integer NOT NULL,
	`processed_at` integer,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "waiver_claim_status_ck" CHECK("status" IN ('pending', 'won', 'lost', 'failed', 'canceled'))
);
--> statement-breakpoint
CREATE INDEX `waiver_claim_league_status_idx` ON `waiver_claim` (`league_id`,`status`);--> statement-breakpoint
CREATE INDEX `waiver_claim_team_idx` ON `waiver_claim` (`team_id`);--> statement-breakpoint
CREATE TABLE `week_recap` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`period` integer NOT NULL,
	`data` text NOT NULL,
	`created_at` integer NOT NULL,
	`sent_at` integer,
	FOREIGN KEY (`league_id`) REFERENCES `league`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `week_recap_league_period_idx` ON `week_recap` (`league_id`,`period`);