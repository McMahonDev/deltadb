CREATE TABLE `draft` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`status` text NOT NULL,
	`rounds` integer NOT NULL,
	`current_pick` integer NOT NULL,
	`order` text NOT NULL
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
	`picked_by` text,
	`picked_at` integer NOT NULL,
	FOREIGN KEY (`draft_id`) REFERENCES `draft`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `draft_pick_draft_id_overall_unique` ON `draft_pick` (`draft_id`,`overall`);--> statement-breakpoint
CREATE UNIQUE INDEX `draft_pick_draft_id_player_id_unique` ON `draft_pick` (`draft_id`,`player_id`);--> statement-breakpoint
CREATE TABLE `fantasy_team` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`name` text NOT NULL,
	`abbr` text NOT NULL,
	`waiver_priority` integer NOT NULL,
	`faab_remaining` integer DEFAULT 100 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `fantasy_team_league` ON `fantasy_team` (`league_id`);--> statement-breakpoint
CREATE TABLE `league_member` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`team_id` text,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `league_member_league_id_user_id_unique` ON `league_member` (`league_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `player` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`positions` text NOT NULL,
	`pro_team_id` text,
	`active` integer DEFAULT true NOT NULL,
	`adp` integer
);
--> statement-breakpoint
CREATE TABLE `roster_entry` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text NOT NULL,
	`player_id` text NOT NULL,
	`slot` text NOT NULL,
	`acquired_via` text NOT NULL,
	`acquired_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `fantasy_team`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "slot_check" CHECK("roster_entry"."slot" IN ('QB','RB','WR','TE','FLEX','BN','IR'))
);
--> statement-breakpoint
CREATE INDEX `roster_entry_team` ON `roster_entry` (`team_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `roster_entry_league_id_player_id_unique` ON `roster_entry` (`league_id`,`player_id`);