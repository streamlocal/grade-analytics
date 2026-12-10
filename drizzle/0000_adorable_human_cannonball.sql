CREATE TABLE `download_events` (
	`id` text PRIMARY KEY NOT NULL,
	`filename` text NOT NULL,
	`reason` text NOT NULL,
	`removed_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `download_limits` (
	`key` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `downloads` (
	`id` text PRIMARY KEY NOT NULL,
	`object_key` text NOT NULL,
	`filename` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`admin_id` text NOT NULL,
	`state` text NOT NULL,
	`created_at` integer NOT NULL,
	`uploaded_at` integer,
	`expires_at` integer,
	`removal_reason` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `downloads_object_key_unique` ON `downloads` (`object_key`);--> statement-breakpoint
CREATE INDEX `downloads_expiry` ON `downloads` (`state`,`expires_at`);