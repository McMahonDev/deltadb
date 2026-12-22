CREATE TABLE `lineup_lock` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`team_id` text NOT NULL,
	`player_id` text NOT NULL,
	`period` integer NOT NULL,
	`slot` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `roster_entry` ADD `note` text;