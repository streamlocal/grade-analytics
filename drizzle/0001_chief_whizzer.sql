CREATE TABLE `download_parts` (
	`file_id` text NOT NULL,
	`part_number` integer NOT NULL,
	`etag` text NOT NULL,
	`size` integer NOT NULL,
	PRIMARY KEY(`file_id`, `part_number`)
);
--> statement-breakpoint
ALTER TABLE `downloads` ADD `multipart_id` text;--> statement-breakpoint
ALTER TABLE `downloads` ADD `touched_at` integer;--> statement-breakpoint
ALTER TABLE `downloads` ADD `upload_lease` text;--> statement-breakpoint
ALTER TABLE `downloads` ADD `lease_until` integer;