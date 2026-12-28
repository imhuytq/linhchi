ALTER TABLE `schedules` ADD `failing_since` integer;--> statement-breakpoint
ALTER TABLE `schedules` ADD `topic_id` integer REFERENCES topics(id);