CREATE TABLE `heard` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`content` text NOT NULL,
	`aliases` text DEFAULT '' NOT NULL,
	`said_by` text NOT NULL,
	`place_key` text NOT NULL,
	`place_label` text NOT NULL,
	`account` text NOT NULL,
	`channel` text NOT NULL,
	`thread_ts` text,
	`message_ts` text NOT NULL,
	`said_at` integer NOT NULL,
	FOREIGN KEY (`place_key`) REFERENCES `places`(`key`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `heard_place` ON `heard` (`place_key`,`id`);--> statement-breakpoint
ALTER TABLE `notes` ADD `detail` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `notes` ADD `thread_id` text;