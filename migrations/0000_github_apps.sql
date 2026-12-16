CREATE TABLE `app_settings` (
	`app_id` integer NOT NULL,
	`name` text NOT NULL,
	`value_encrypted` text NOT NULL,
	PRIMARY KEY(`app_id`, `name`),
	FOREIGN KEY (`app_id`) REFERENCES `github_apps`(`app_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `github_apps` (
	`app_id` integer PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`bot_user_id` integer NOT NULL,
	`webhook_secret_encrypted` text NOT NULL,
	`private_key_encrypted` text NOT NULL,
	`allowed_harnesses` text DEFAULT '[]' NOT NULL,
	`allowed_providers` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `github_apps_slug_unique` ON `github_apps` (`slug`);