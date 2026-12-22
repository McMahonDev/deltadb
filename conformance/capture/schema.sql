-- Fixture schema in the style Drizzle generates for SQLite (a Benchwarmer slice plus a 40-column table).
CREATE TABLE `team` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `abbr` text NOT NULL,
  `waiver_priority` integer NOT NULL,
  `faab_remaining` integer DEFAULT 100 NOT NULL,
  `autodraft` integer DEFAULT false NOT NULL,
  `note` text
);
--> statement-breakpoint
CREATE TABLE `roster_entry` (
  `id` text PRIMARY KEY NOT NULL,
  `team_id` text NOT NULL,
  `player_id` text NOT NULL,
  `slot` text NOT NULL,
  `acquired_at` integer NOT NULL,
  FOREIGN KEY (`team_id`) REFERENCES `team`(`id`) ON UPDATE no action ON DELETE cascade,
  CONSTRAINT slot_check CHECK (`slot` IN ('BN','IR','QB','RB','WR','TE','FLEX'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `roster_entry_player_id_unique` ON `roster_entry` (`player_id`);
--> statement-breakpoint
CREATE TABLE `note` (
  `id` integer PRIMARY KEY NOT NULL,
  `body` text,
  `score` real,
  `settings` text
);
--> statement-breakpoint
CREATE TABLE `wide` (
  `id` text PRIMARY KEY NOT NULL,
  c01 TEXT,
  c02 TEXT,
  c03 TEXT,
  c04 TEXT,
  c05 TEXT,
  c06 TEXT,
  c07 TEXT,
  c08 TEXT,
  c09 TEXT,
  c10 TEXT,
  c11 TEXT,
  c12 TEXT,
  c13 TEXT,
  c14 TEXT,
  c15 TEXT,
  c16 TEXT,
  c17 TEXT,
  c18 TEXT,
  c19 TEXT,
  c20 TEXT,
  c21 TEXT,
  c22 TEXT,
  c23 TEXT,
  c24 TEXT,
  c25 TEXT,
  c26 TEXT,
  c27 TEXT,
  c28 TEXT,
  c29 TEXT,
  c30 TEXT,
  c31 TEXT,
  c32 TEXT,
  c33 TEXT,
  c34 TEXT,
  c35 TEXT,
  c36 TEXT,
  c37 TEXT,
  c38 TEXT,
  c39 TEXT,
  c40 TEXT
);
