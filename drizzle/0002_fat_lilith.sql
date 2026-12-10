CREATE TABLE `download_maintenance` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text
);
--> statement-breakpoint
ALTER TABLE `downloads` ADD `part_size` integer;