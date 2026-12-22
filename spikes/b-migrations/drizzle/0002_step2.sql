PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_fantasy_team` (
	`id` text PRIMARY KEY NOT NULL,
	`league_id` text NOT NULL,
	`name` text NOT NULL,
	`abbr` text NOT NULL,
	`waiver_priority` integer NOT NULL,
	`faab_remaining` integer DEFAULT 100 NOT NULL,
	CONSTRAINT "faab_nonneg" CHECK("__new_fantasy_team"."faab_remaining" >= 0)
);
--> statement-breakpoint
INSERT INTO `__new_fantasy_team`("id", "league_id", "name", "abbr", "waiver_priority", "faab_remaining") SELECT "id", "league_id", "name", "abbr", "waiver_priority", "faab_remaining" FROM `fantasy_team`;--> statement-breakpoint
DROP TABLE `fantasy_team`;--> statement-breakpoint
ALTER TABLE `__new_fantasy_team` RENAME TO `fantasy_team`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `fantasy_team_league` ON `fantasy_team` (`league_id`);