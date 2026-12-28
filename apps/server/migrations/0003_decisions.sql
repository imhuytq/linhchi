CREATE TABLE `decisions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer DEFAULT (cast(round(unixepoch('subsec') * 1000) as integer)) NOT NULL,
	`model` text NOT NULL,
	`purpose` text NOT NULL,
	`question` text NOT NULL,
	`said` integer NOT NULL,
	`sure` integer NOT NULL,
	`agreed` integer
);
--> statement-breakpoint
CREATE INDEX `decisions_model` ON `decisions` (`model`);