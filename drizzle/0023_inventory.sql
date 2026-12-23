CREATE TABLE `inventory_items` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`part_number` text DEFAULT '' NOT NULL,
	`location` text DEFAULT '' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`by_hand` integer DEFAULT false NOT NULL,
	`base_qty` integer DEFAULT 0 NOT NULL,
	`base_day` text,
	`base_received` integer DEFAULT 0 NOT NULL,
	`counted_at` integer,
	`counted_by` text,
	`removed_at` integer,
	`version` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `inventory_parts` (
	`vendor_id` text NOT NULL,
	`part_key` text NOT NULL,
	`item_id` text NOT NULL,
	`name` text NOT NULL,
	`sku` text DEFAULT '' NOT NULL,
	PRIMARY KEY(`vendor_id`, `part_key`),
	FOREIGN KEY (`vendor_id`) REFERENCES `order_vendors`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `inventory_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `inventory_parts_item_id_idx` ON `inventory_parts` (`item_id`);
--> statement-breakpoint
CREATE TABLE `inventory_log` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`did` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `inventory_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `inventory_log_item_id_idx` ON `inventory_log` (`item_id`);
--> statement-breakpoint
CREATE TABLE `inventory_counts` (
	`id` text PRIMARY KEY NOT NULL,
	`started_at` integer NOT NULL,
	`started_by` text NOT NULL,
	`finished_at` integer,
	`finished_by` text
);
