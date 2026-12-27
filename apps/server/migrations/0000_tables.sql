CREATE TABLE `account_state` (
	`account` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`account`, `key`)
);
--> statement-breakpoint
CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`plugin` text NOT NULL,
	`title` text NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`following` integer DEFAULT false NOT NULL,
	`tools` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`kind` text DEFAULT 'write' NOT NULL,
	`tool_call_id` text NOT NULL,
	`tool` text NOT NULL,
	`args` text NOT NULL,
	`preview` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`settled` integer DEFAULT false NOT NULL,
	`card_ref` text,
	`created_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "approvals_kind_check" CHECK("approvals"."kind" in ('write', 'confirm')),
	CONSTRAINT "approvals_state_check" CHECK("approvals"."state" in ('pending', 'approved', 'denied', 'executing', 'done', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE INDEX `approvals_open` ON `approvals` (`thread_id`) WHERE not "approvals"."settled";--> statement-breakpoint
CREATE UNIQUE INDEX `approvals_thread_id_tool_call_id_key` ON `approvals` (`thread_id`,`tool_call_id`);--> statement-breakpoint
CREATE TABLE `bot_reviews` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`item_id` integer NOT NULL,
	`ref` text NOT NULL,
	`comment` text NOT NULL,
	`state` text NOT NULL,
	`asked_at` integer NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "bot_reviews_state_check" CHECK("bot_reviews"."state" in ('asking', 'waiting', 'done', 'failed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bot_reviews_open` ON `bot_reviews` (`item_id`,`ref`) WHERE "bot_reviews"."state" in ('asking', 'waiting');--> statement-breakpoint
CREATE TABLE `corrections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`detail` text NOT NULL,
	`learned` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `drafts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`item_id` integer NOT NULL,
	`intro` text NOT NULL,
	`text` text NOT NULL,
	`after` text NOT NULL,
	`state` text DEFAULT 'shown' NOT NULL,
	`card_home` text,
	`card_ref` text,
	`changed_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "drafts_after_check" CHECK("drafts"."after" in ('them', 'done')),
	CONSTRAINT "drafts_state_check" CHECK("drafts"."state" in ('shown', 'sending', 'sent', 'dropped', 'failed'))
);
--> statement-breakpoint
CREATE TABLE `habits` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subject` text NOT NULL,
	`rule` text NOT NULL,
	`state` text NOT NULL,
	`card_home` text,
	`card_ref` text,
	CONSTRAINT "habits_state_check" CHECK("habits"."state" in ('proposed', 'active', 'off'))
);
--> statement-breakpoint
CREATE TABLE `inbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`thread_id` text NOT NULL,
	`source_key` text NOT NULL,
	`text` text NOT NULL,
	`origin` text DEFAULT 'owner' NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`created_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "inbox_state_check" CHECK("inbox"."state" in ('queued', 'done', 'cancelled')),
	CONSTRAINT "inbox_origin_check" CHECK("inbox"."origin" in ('owner', 'schedule') or "inbox"."origin" like 'event:%')
);
--> statement-breakpoint
CREATE INDEX `inbox_queued` ON `inbox` (`thread_id`,`id`) WHERE "inbox"."state" = 'queued';--> statement-breakpoint
CREATE UNIQUE INDEX `inbox_source_key_key` ON `inbox` (`source_key`);--> statement-breakpoint
CREATE TABLE `items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`topic_id` integer,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`summary` text NOT NULL,
	`ask` text DEFAULT '' NOT NULL,
	`excerpt` text NOT NULL,
	`asked_by` text NOT NULL,
	`place_key` text NOT NULL,
	`place_label` text NOT NULL,
	`account` text NOT NULL,
	`channel` text NOT NULL,
	`thread_ts` text,
	`message_ts` text NOT NULL,
	`refs` text DEFAULT '[]' NOT NULL,
	`candidates` text DEFAULT '[]' NOT NULL,
	`urgent` integer DEFAULT false NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`outcome` text,
	`card_home` text,
	`card_ref` text,
	`remind_at` integer,
	`reminders` integer DEFAULT 0 NOT NULL,
	`waits_on` text DEFAULT 'owner' NOT NULL,
	`basis` text DEFAULT '' NOT NULL,
	`unclear` integer DEFAULT false NOT NULL,
	`ask_back` text DEFAULT '' NOT NULL,
	`detail` text DEFAULT '' NOT NULL,
	`aliases` text DEFAULT '' NOT NULL,
	`related` integer,
	`checked_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL,
	`created_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL,
	`closed_at` integer,
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`place_key`) REFERENCES `places`(`key`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`related`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "items_kind_check" CHECK("items"."kind" in ('review', 'ops', 'question', 'note')),
	CONSTRAINT "items_state_check" CHECK("items"."state" in ('open', 'done', 'dropped')),
	CONSTRAINT "items_waits_on_check" CHECK("items"."waits_on" in ('owner', 'them'))
);
--> statement-breakpoint
CREATE INDEX `items_open` ON `items` (`topic_id`) WHERE "items"."state" = 'open';--> statement-breakpoint
CREATE TABLE `messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`thread_id` text NOT NULL,
	`epoch` integer NOT NULL,
	`payload` text NOT NULL,
	`delivery` text,
	`origin` text,
	`inbox_id` integer,
	`created_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`inbox_id`) REFERENCES `inbox`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "messages_delivery_check" CHECK("messages"."delivery" in ('pending', 'sent'))
);
--> statement-breakpoint
CREATE INDEX `messages_context` ON `messages` (`thread_id`,`epoch`,`id`);--> statement-breakpoint
CREATE INDEX `messages_thread` ON `messages` (`thread_id`,`id`);--> statement-breakpoint
CREATE INDEX `messages_undelivered` ON `messages` (`id`) WHERE "messages"."delivery" = 'pending';--> statement-breakpoint
CREATE INDEX `messages_answers` ON `messages` (`thread_id`,`id`) WHERE "messages"."origin" is null and "messages"."payload"->>'role' = 'assistant' and "messages"."payload"->>'stopReason' = 'stop';--> statement-breakpoint
CREATE TABLE `notes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`content` text NOT NULL,
	`aliases` text DEFAULT '' NOT NULL,
	`replaced_by` integer,
	`replaced_at` integer,
	`created_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL,
	FOREIGN KEY (`replaced_by`) REFERENCES `notes`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `places` (
	`key` text PRIMARY KEY NOT NULL,
	`account` text NOT NULL,
	`channel` text NOT NULL,
	`thread_ts` text,
	`kind` text NOT NULL,
	`topic_id` integer,
	`handled_ts` text NOT NULL,
	`latest_ts` text NOT NULL,
	`dirty_at` integer,
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "places_kind_check" CHECK("places"."kind" in ('dm', 'group', 'channel'))
);
--> statement-breakpoint
CREATE TABLE `pushes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`repo` text NOT NULL,
	`branch` text NOT NULL,
	`is_new` integer NOT NULL,
	`parent` text NOT NULL,
	`message` text NOT NULL,
	`files` text NOT NULL,
	`summary` text NOT NULL,
	`diff` text DEFAULT '' NOT NULL,
	`pushed` text,
	`created_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `schedules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`asks` integer DEFAULT true NOT NULL,
	`with_requests` integer DEFAULT false NOT NULL,
	`cron` text,
	`once_at` integer,
	`paused` integer DEFAULT true NOT NULL,
	`next_at` integer,
	`run_once` integer DEFAULT false NOT NULL,
	`check_tool` text,
	`check_args` text,
	`until` text,
	`seen` text,
	`failures` integer DEFAULT 0 NOT NULL,
	`idle` integer DEFAULT 0 NOT NULL,
	CONSTRAINT "schedules_check" CHECK(("schedules"."cron" is null) <> ("schedules"."once_at" is null)),
	CONSTRAINT "schedules_check1" CHECK("schedules"."check_tool" is null or "schedules"."cron" is not null)
);
--> statement-breakpoint
CREATE TABLE `scripts` (
	`name` text PRIMARY KEY NOT NULL,
	`about` text NOT NULL,
	`language` text NOT NULL,
	`code` text NOT NULL,
	`updated_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `spending` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL,
	`purpose` text NOT NULL,
	`model` text NOT NULL,
	`input` integer NOT NULL,
	`output` integer NOT NULL,
	`cache_read` integer NOT NULL,
	`cache_write` integer NOT NULL,
	`usd` real NOT NULL
);
--> statement-breakpoint
CREATE INDEX `spending_at` ON `spending` (`at`);--> statement-breakpoint
CREATE TABLE `threads` (
	`id` text PRIMARY KEY NOT NULL,
	`home` text,
	`title` text,
	`epoch` integer DEFAULT 0 NOT NULL,
	`halted` integer DEFAULT false NOT NULL,
	`resumes` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `threads_home_key` ON `threads` (`home`);--> statement-breakpoint
CREATE TABLE `topic_refs` (
	`ref` text PRIMARY KEY NOT NULL,
	`topic_id` integer NOT NULL,
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `topics` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`fixed` text,
	`title` text NOT NULL,
	`about` text DEFAULT '' NOT NULL,
	`home` text,
	`closed` integer DEFAULT false NOT NULL,
	`active_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `topics_fixed_key` ON `topics` (`fixed`);--> statement-breakpoint
CREATE UNIQUE INDEX `topics_home_key` ON `topics` (`home`);