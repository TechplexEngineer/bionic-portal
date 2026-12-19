CREATE TABLE `order_vendors` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`email_sources` text DEFAULT '' NOT NULL,
	`instructions` text DEFAULT '' NOT NULL,
	`changed_by` text,
	`changed_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `order_vendors_name_key_unique` ON `order_vendors` (`name_key`);
--> statement-breakpoint
CREATE TABLE `orders` (
	`id` text PRIMARY KEY NOT NULL,
	`vendor_id` text NOT NULL,
	`order_number` text,
	`order_key` text,
	`order_date` text,
	`status` text DEFAULT 'Placed' NOT NULL,
	`arrived_by` text,
	`shipping_cents` integer,
	`tax_cents` integer,
	`discount_cents` integer,
	`total_cents` integer,
	`version` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`vendor_id`) REFERENCES `order_vendors`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `orders_order_key_unique` ON `orders` (`order_key`);
--> statement-breakpoint
CREATE INDEX `orders_order_date_idx` ON `orders` (`order_date`);
--> statement-breakpoint
CREATE TABLE `order_items` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`position` integer NOT NULL,
	`name` text NOT NULL,
	`sku` text DEFAULT '' NOT NULL,
	`qty` integer NOT NULL,
	`unit_cents` real,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `order_items_order_id_idx` ON `order_items` (`order_id`);
--> statement-breakpoint
CREATE TABLE `order_parcels` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`carrier` text DEFAULT '' NOT NULL,
	`tracking_number` text NOT NULL,
	`tracking_key` text NOT NULL,
	`easypost_id` text,
	`public_url` text,
	`status` text DEFAULT 'unknown' NOT NULL,
	`est_delivery` text,
	`delivered_on` text,
	`carrier_updated_at` integer,
	`register_attempts` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `order_parcels_order_tracking_unique` ON `order_parcels` (`order_id`,`tracking_key`);
--> statement-breakpoint
CREATE INDEX `order_parcels_easypost_id_idx` ON `order_parcels` (`easypost_id`);
--> statement-breakpoint
CREATE INDEX `order_parcels_tracking_key_idx` ON `order_parcels` (`tracking_key`);
--> statement-breakpoint
CREATE TABLE `order_emails` (
	`id` text PRIMARY KEY NOT NULL,
	`gmail_id` text NOT NULL,
	`from_address` text NOT NULL,
	`subject` text NOT NULL,
	`received_at` integer NOT NULL,
	`body_text` text NOT NULL,
	`status` text DEFAULT 'New' NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`result` text DEFAULT '' NOT NULL,
	`readings` text DEFAULT '[]' NOT NULL,
	`vendor_id` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`claimed_at` integer,
	`reviewed_by` text,
	`reviewed_at` integer,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `order_emails_gmail_id_unique` ON `order_emails` (`gmail_id`);
--> statement-breakpoint
CREATE INDEX `order_emails_status_received_idx` ON `order_emails` (`status`,`received_at`);
--> statement-breakpoint
CREATE TABLE `order_email_attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`email_id` text NOT NULL,
	`filename` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`r2_key` text NOT NULL,
	`text` text,
	FOREIGN KEY (`email_id`) REFERENCES `order_emails`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `order_email_links` (
	`email_id` text NOT NULL,
	`order_id` text NOT NULL,
	`did` text NOT NULL,
	`applied` integer DEFAULT true NOT NULL,
	PRIMARY KEY(`email_id`, `order_id`),
	FOREIGN KEY (`email_id`) REFERENCES `order_emails`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `order_email_links_order_id_idx` ON `order_email_links` (`order_id`);
--> statement-breakpoint
CREATE TABLE `part_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`item` text NOT NULL,
	`qty` integer NOT NULL,
	`vendor` text DEFAULT '' NOT NULL,
	`part` text DEFAULT '' NOT NULL,
	`url` text DEFAULT '' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`requested_by` text,
	`requested_by_name` text NOT NULL,
	`created_at` integer NOT NULL,
	`removed_at` integer,
	`marked_by` text,
	`marked_at` integer,
	`confirmed_line` text,
	`rejected_lines` text DEFAULT '[]' NOT NULL,
	FOREIGN KEY (`requested_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
