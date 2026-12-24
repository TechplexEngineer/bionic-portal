ALTER TABLE `orders` ADD `po_number` text;
--> statement-breakpoint
ALTER TABLE `order_emails` ADD `ai_readings` text;
--> statement-breakpoint
UPDATE `order_emails` SET `ai_readings` = `readings` WHERE `reviewed_at` IS NULL AND `readings` <> '[]';
