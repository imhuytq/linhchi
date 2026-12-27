-- What is there already is no news.
ALTER TABLE `threads` ADD `seen_at` integer;--> statement-breakpoint
UPDATE `threads` SET `seen_at` = (cast(round(unixepoch('subsec') * 1000) as integer));--> statement-breakpoint
-- Until now there were four topics that were always there. Requests for a review and for operations go on as channels like any
-- other, when there were any; short questions belong to the main conversation.
DELETE FROM `topic_refs` WHERE `topic_id` IN (SELECT `id` FROM `topics` WHERE `fixed` IS NOT NULL);--> statement-breakpoint
UPDATE `places` SET `topic_id` = NULL WHERE `topic_id` IN (SELECT `id` FROM `topics` WHERE `fixed` IS NOT NULL);--> statement-breakpoint
UPDATE `items` SET `topic_id` = NULL WHERE `topic_id` IN (SELECT `id` FROM `topics` WHERE `fixed` IN ('question', 'habits'));--> statement-breakpoint
DELETE FROM `topics` WHERE `fixed` IS NOT NULL AND `home` IS NULL AND NOT EXISTS (SELECT 1 FROM `items` WHERE `topic_id` = `topics`.`id`);--> statement-breakpoint
UPDATE `topics` SET `closed` = true WHERE `fixed` IN ('question', 'habits');--> statement-breakpoint
UPDATE `topics` SET `about` = CASE WHEN `title` = 'Yêu cầu review' THEN 'Ai đó nhờ review hoặc approve một pull request' ELSE 'Someone asks for a review or an approval of a pull request' END WHERE `fixed` = 'review' AND `about` = '';--> statement-breakpoint
UPDATE `topics` SET `about` = CASE WHEN `title` = 'Deploy & vận hành' THEN 'Deploy, phát hành, cấp quyền, sự cố CI hoặc hạ tầng' ELSE 'Deployments, releases, access, trouble with CI or infrastructure' END WHERE `fixed` = 'ops' AND `about` = '';--> statement-breakpoint
-- Every channel has a conversation, whether or not a chat app shows it.
ALTER TABLE `topics` ADD `thread_id` text;--> statement-breakpoint
UPDATE `topics` SET `thread_id` = coalesce((SELECT `id` FROM `threads` WHERE `threads`.`home` = `topics`.`home`), lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))));--> statement-breakpoint
INSERT INTO `threads` (`id`, `home`, `seen_at`) SELECT `thread_id`, `home`, (cast(round(unixepoch('subsec') * 1000) as integer)) FROM `topics` WHERE `thread_id` NOT IN (SELECT `id` FROM `threads`);--> statement-breakpoint
CREATE TABLE `copies` (
	`key` text PRIMARY KEY NOT NULL,
	`home` text NOT NULL,
	`ref` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `copies_place` ON `copies` (`home`,`ref`);--> statement-breakpoint
CREATE TABLE `__new_items` (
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
	CONSTRAINT "items_kind_check" CHECK("__new_items"."kind" in ('request', 'review', 'note')),
	CONSTRAINT "items_state_check" CHECK("__new_items"."state" in ('open', 'done', 'dropped')),
	CONSTRAINT "items_waits_on_check" CHECK("__new_items"."waits_on" in ('owner', 'them'))
);
--> statement-breakpoint
INSERT INTO `__new_items`("id", "topic_id", "kind", "title", "summary", "ask", "excerpt", "asked_by", "place_key", "place_label", "account", "channel", "thread_ts", "message_ts", "refs", "candidates", "urgent", "state", "outcome", "card_home", "card_ref", "remind_at", "reminders", "waits_on", "basis", "unclear", "ask_back", "detail", "aliases", "related", "checked_at", "created_at", "closed_at") SELECT "id", "topic_id", CASE WHEN "kind" IN ('ops', 'question') THEN 'request' ELSE "kind" END, "title", "summary", "ask", "excerpt", "asked_by", "place_key", "place_label", "account", "channel", "thread_ts", "message_ts", "refs", "candidates", "urgent", "state", "outcome", "card_home", "card_ref", "remind_at", "reminders", "waits_on", "basis", "unclear", "ask_back", "detail", "aliases", "related", "checked_at", "created_at", "closed_at" FROM `items`;--> statement-breakpoint
DROP TABLE `items`;--> statement-breakpoint
ALTER TABLE `__new_items` RENAME TO `items`;--> statement-breakpoint
CREATE INDEX `items_open` ON `items` (`topic_id`) WHERE "items"."state" = 'open';--> statement-breakpoint
CREATE TABLE `__new_topics` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text NOT NULL,
	`about` text DEFAULT '' NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`thread_id` text,
	`mentions` integer DEFAULT 0 NOT NULL,
	`card_home` text,
	`card_ref` text,
	`active_at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "topics_state_check" CHECK("__new_topics"."state" in ('idea', 'proposed', 'refused', 'open', 'closed')),
	CONSTRAINT "topics_thread_check" CHECK(("__new_topics"."thread_id" is not null) = ("__new_topics"."state" in ('open', 'closed')))
);
--> statement-breakpoint
INSERT INTO `__new_topics`("id", "title", "about", "state", "thread_id", "mentions", "card_home", "card_ref", "active_at") SELECT "id", "title", "about", CASE WHEN "closed" THEN 'closed' ELSE 'open' END, "thread_id", 0, NULL, NULL, "active_at" FROM `topics`;--> statement-breakpoint
DROP TABLE `topics`;--> statement-breakpoint
ALTER TABLE `__new_topics` RENAME TO `topics`;--> statement-breakpoint
CREATE UNIQUE INDEX `topics_thread_id_key` ON `topics` (`thread_id`);--> statement-breakpoint
-- The main conversation: the main chat of the chat app, or else the one that notices went to.
INSERT INTO `settings` (`key`, `value`) SELECT 'main_thread', json_quote(`id`) FROM `threads` WHERE `home` LIKE '%:0' ORDER BY `created_at` LIMIT 1;--> statement-breakpoint
INSERT OR IGNORE INTO `settings` (`key`, `value`) SELECT 'main_thread', `value` FROM `settings` WHERE `key` = 'notice_thread_web';--> statement-breakpoint
DELETE FROM `settings` WHERE `key` IN ('notice_thread', 'notice_home', 'notice_thread_web');--> statement-breakpoint
-- What to write to have bots review is a matter of the account that writes it.
UPDATE `accounts` SET `settings` = json_set(`settings`, '$.ask_review', (SELECT `value` ->> '$.reviewBots' FROM `settings` WHERE `key` = 'profile')) WHERE `plugin` = 'github' AND coalesce((SELECT `value` ->> '$.reviewBots' FROM `settings` WHERE `key` = 'profile'), '') <> '';--> statement-breakpoint
UPDATE `settings` SET `value` = json_remove(`value`, '$.reviewBots') WHERE `key` = 'profile';
