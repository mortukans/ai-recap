ALTER TABLE `calendar_events` ADD `status` text DEFAULT 'added' NOT NULL;--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `in_app` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `ios_event_id` text;--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `confidence` text DEFAULT 'exact' NOT NULL;--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `source_text` text DEFAULT '' NOT NULL;