CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`address` text NOT NULL,
	`name` text NOT NULL,
	`provider` text DEFAULT 'imap' NOT NULL,
	`window_days` integer DEFAULT 30 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `draft` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`in_reply_to` text,
	`to_text` text DEFAULT '' NOT NULL,
	`cc_text` text DEFAULT '' NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`state` text DEFAULT 'draft' NOT NULL,
	`send_at` integer,
	`updated_at` integer NOT NULL,
	CONSTRAINT "draft_state" CHECK("state" IN ('draft', 'scheduled', 'sending', 'failed'))
);
--> statement-breakpoint
CREATE INDEX `draft_account` ON `draft` (`account_id`,`updated_at`,`id`);--> statement-breakpoint
CREATE TABLE `mailbox` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`role` text DEFAULT 'other' NOT NULL,
	`unread_count` integer DEFAULT 0 NOT NULL,
	`total_count` integer DEFAULT 0 NOT NULL,
	CONSTRAINT "mailbox_role" CHECK("role" IN ('inbox', 'sent', 'drafts', 'trash', 'spam', 'archive', 'other'))
);
--> statement-breakpoint
CREATE INDEX `mailbox_account` ON `mailbox` (`account_id`);--> statement-breakpoint
CREATE TABLE `message` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`mailbox_id` text NOT NULL,
	`role` text NOT NULL,
	`uid` integer NOT NULL,
	`message_id` text DEFAULT '' NOT NULL,
	`thread_id` text NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`sender` text DEFAULT '' NOT NULL,
	`from_addr` text DEFAULT '' NOT NULL,
	`to_text` text DEFAULT '' NOT NULL,
	`date` integer NOT NULL,
	`snippet` text DEFAULT '' NOT NULL,
	`unread` integer DEFAULT true NOT NULL,
	`flagged` integer DEFAULT false NOT NULL,
	`answered` integer DEFAULT false NOT NULL,
	`draft` integer DEFAULT false NOT NULL,
	`labels` text DEFAULT '[]' NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`has_attachments` integer DEFAULT false NOT NULL,
	`body_key` text,
	`snoozed_until` integer,
	CONSTRAINT "message_role" CHECK("role" IN ('inbox', 'sent', 'drafts', 'trash', 'spam', 'archive', 'other'))
);
--> statement-breakpoint
CREATE INDEX `message_box_date` ON `message` (`mailbox_id`,`date`,`id`);--> statement-breakpoint
CREATE INDEX `message_role_date` ON `message` (`role`,`date`,`id`);--> statement-breakpoint
CREATE INDEX `message_role_unread` ON `message` (`role`,`unread`,`date`,`id`);--> statement-breakpoint
CREATE INDEX `message_account_date` ON `message` (`account_id`,`date`,`id`);--> statement-breakpoint
CREATE INDEX `message_flagged_date` ON `message` (`flagged`,`date`,`id`);--> statement-breakpoint
CREATE INDEX `message_thread` ON `message` (`thread_id`,`date`,`id`);--> statement-breakpoint
CREATE TABLE `outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`message_id` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT "outbox_kind" CHECK("kind" IN ('flags', 'move', 'delete', 'send'))
);
--> statement-breakpoint
CREATE INDEX `outbox_state` ON `outbox` (`state`,`created_at`);