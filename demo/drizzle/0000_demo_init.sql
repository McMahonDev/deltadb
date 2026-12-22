CREATE TABLE `card` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`assignee` text,
	`created_by` text NOT NULL,
	CONSTRAINT "card_title_nonempty" CHECK(length("card"."title") > 0),
	CONSTRAINT "card_status" CHECK("card"."status" in ('open','doing','done'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `card_title` ON `card` (`title`);