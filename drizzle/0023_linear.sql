CREATE TABLE `linear_issues` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`run_id` integer NOT NULL,
	`finding_id` integer,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`team_id` text,
	`priority` text DEFAULT 'none' NOT NULL,
	`label_ids_json` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`linear_id` text,
	`identifier` text,
	`url` text,
	`created_at` integer NOT NULL,
	`issued_at` integer,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`finding_id`) REFERENCES `findings`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `linear_issues_run` ON `linear_issues` (`run_id`);--> statement-breakpoint
CREATE INDEX `linear_issues_finding` ON `linear_issues` (`finding_id`);--> statement-breakpoint
ALTER TABLE `repos` ADD `linear_team_id` text;--> statement-breakpoint
ALTER TABLE `repos` ADD `linear_labels_json` text DEFAULT '[]' NOT NULL;