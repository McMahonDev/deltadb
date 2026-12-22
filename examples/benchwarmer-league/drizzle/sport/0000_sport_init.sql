CREATE TABLE `game` (
	`id` text PRIMARY KEY NOT NULL,
	`sport` text NOT NULL,
	`season_id` text NOT NULL,
	`period` integer NOT NULL,
	`kickoff_at` integer NOT NULL,
	`home_team_id` text NOT NULL,
	`away_team_id` text NOT NULL,
	`status` text DEFAULT 'scheduled' NOT NULL,
	`clock` text,
	`quarter` integer,
	`status_detail` text,
	`home_score` integer DEFAULT 0 NOT NULL,
	`away_score` integer DEFAULT 0 NOT NULL,
	`home_win_prob` real,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`season_id`) REFERENCES `season`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`home_team_id`) REFERENCES `pro_team`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`away_team_id`) REFERENCES `pro_team`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `game_season_period_idx` ON `game` (`season_id`,`period`);--> statement-breakpoint
CREATE INDEX `game_status_idx` ON `game` (`status`);--> statement-breakpoint
CREATE TABLE `game_play` (
	`id` text PRIMARY KEY NOT NULL,
	`game_id` text NOT NULL,
	`season_id` text NOT NULL,
	`period` integer NOT NULL,
	`seq` integer NOT NULL,
	`at` integer NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	`player_id` text,
	`tail` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`game_id`) REFERENCES `game`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `game_play_game_idx` ON `game_play` (`game_id`,`seq`);--> statement-breakpoint
CREATE INDEX `game_play_season_period_idx` ON `game_play` (`season_id`,`period`);--> statement-breakpoint
CREATE TABLE `player` (
	`id` text PRIMARY KEY NOT NULL,
	`sport` text NOT NULL,
	`name` text NOT NULL,
	`first_name` text,
	`last_name` text,
	`positions` text NOT NULL,
	`pro_team_id` text,
	`active` integer DEFAULT true NOT NULL,
	`injury_status` text,
	`injury_note` text,
	`depth_order` integer,
	`jersey` text,
	`rookie_year` integer,
	`headshot_url` text,
	`adp` real,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`pro_team_id`) REFERENCES `pro_team`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `player_sport_active_idx` ON `player` (`sport`,`active`);--> statement-breakpoint
CREATE INDEX `player_pro_team_idx` ON `player` (`pro_team_id`);--> statement-breakpoint
CREATE TABLE `player_game_stat` (
	`id` text PRIMARY KEY NOT NULL,
	`player_id` text NOT NULL,
	`game_id` text NOT NULL,
	`season_id` text NOT NULL,
	`period` integer NOT NULL,
	`stats` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`game_id`) REFERENCES `game`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `pgs_player_idx` ON `player_game_stat` (`player_id`);--> statement-breakpoint
CREATE INDEX `pgs_game_idx` ON `player_game_stat` (`game_id`);--> statement-breakpoint
CREATE INDEX `pgs_season_period_idx` ON `player_game_stat` (`season_id`,`period`);--> statement-breakpoint
CREATE TABLE `pro_team` (
	`id` text PRIMARY KEY NOT NULL,
	`sport` text NOT NULL,
	`abbr` text NOT NULL,
	`name` text NOT NULL,
	`location` text NOT NULL,
	`logo_url` text,
	`color` text
);
--> statement-breakpoint
CREATE TABLE `projection` (
	`id` text PRIMARY KEY NOT NULL,
	`player_id` text NOT NULL,
	`season_id` text NOT NULL,
	`period` integer NOT NULL,
	`source` text NOT NULL,
	`stats` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`player_id`) REFERENCES `player`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`season_id`) REFERENCES `season`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `projection_season_period_idx` ON `projection` (`season_id`,`period`);--> statement-breakpoint
CREATE INDEX `projection_player_idx` ON `projection` (`player_id`);--> statement-breakpoint
CREATE TABLE `season` (
	`id` text PRIMARY KEY NOT NULL,
	`sport` text NOT NULL,
	`year` integer NOT NULL,
	`starts_at` integer NOT NULL,
	`regular_periods` integer NOT NULL,
	`current_period` integer DEFAULT 1 NOT NULL
);
