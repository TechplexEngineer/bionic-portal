ALTER TABLE `user` ADD COLUMN `can_email_parents` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE `email_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`subject` text NOT NULL,
	`body_html` text NOT NULL,
	`from_email` text NOT NULL,
	`sent_by_user_id` text REFERENCES `user`(`id`) ON DELETE set null,
	`sent_by_email` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`error` text,
	`created_at` integer NOT NULL,
	`sent_at` integer
);
--> statement-breakpoint
CREATE TABLE `email_recipients` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL REFERENCES `email_messages`(`id`) ON DELETE cascade,
	`email` text NOT NULL,
	`name` text,
	`student_names` text,
	`source` text NOT NULL,
	`open_token` text NOT NULL,
	`first_opened_at` integer,
	`last_opened_at` integer,
	`open_count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `email_recipient_unique` ON `email_recipients` (`message_id`, `email`);
--> statement-breakpoint
CREATE UNIQUE INDEX `email_recipients_open_token_unique` ON `email_recipients` (`open_token`);
