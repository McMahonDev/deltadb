CREATE TABLE `audit` (
	`id` text PRIMARY KEY NOT NULL,
	`what` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `list` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`archived` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `note` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`color` text
);
--> statement-breakpoint
CREATE TABLE `task` (
	`id` text PRIMARY KEY NOT NULL,
	`list_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`title` text NOT NULL,
	`done` integer DEFAULT 0 NOT NULL,
	`assignee` text,
	`qty` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`list_id`) REFERENCES `list`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "task_title_nonempty" CHECK(length("task"."title") > 0),
	CONSTRAINT "task_qty_nonneg" CHECK("task"."qty" >= 0)
);
--> statement-breakpoint
CREATE INDEX `task_list` ON `task` (`list_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `task_list_title` ON `task` (`list_id`,`title`);