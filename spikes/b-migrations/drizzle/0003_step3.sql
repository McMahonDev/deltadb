PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_player` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`positions` text NOT NULL,
	`pro_team_id` text,
	`active` integer DEFAULT true NOT NULL,
	`adp` integer,
	CONSTRAINT "adp_nonneg" CHECK("__new_player"."adp" IS NULL OR "__new_player"."adp" >= 0)
);
--> statement-breakpoint
INSERT INTO `__new_player`("id", "name", "positions", "pro_team_id", "active", "adp") SELECT "id", "name", "positions", "pro_team_id", "active", "adp" FROM `player`;--> statement-breakpoint
DROP TABLE `player`;--> statement-breakpoint
ALTER TABLE `__new_player` RENAME TO `player`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `player_pro_team` ON `player` (`pro_team_id`);