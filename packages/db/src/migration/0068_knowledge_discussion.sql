CREATE TABLE `knowledge_discussion` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source_id` integer NOT NULL,
	`repository_id` integer,
	`item_type` text NOT NULL,
	`external_iid` integer NOT NULL,
	`title` text NOT NULL,
	`state` text NOT NULL,
	`author` text,
	`url` text,
	`label_list` text DEFAULT '[]' NOT NULL,
	`file_path_list` text DEFAULT '[]' NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`comment_list` text DEFAULT '[]' NOT NULL,
	`raw_hash` text NOT NULL,
	`distilled_note_id` integer,
	`external_updated_at` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `knowledge_source`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`repository_id`) REFERENCES `repository`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`distilled_note_id`) REFERENCES `knowledge_note`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `knowledge_discussion_source_item_uidx` ON `knowledge_discussion` (`source_id`,`item_type`,`external_iid`);--> statement-breakpoint
CREATE INDEX `knowledge_discussion_repository_id_idx` ON `knowledge_discussion` (`repository_id`);