PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_linear_issues` (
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
	FOREIGN KEY (`finding_id`) REFERENCES `findings`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_linear_issues`("id", "run_id", "finding_id", "title", "description", "team_id", "priority", "label_ids_json", "status", "linear_id", "identifier", "url", "created_at", "issued_at") SELECT "id", "run_id", "finding_id", "title", "description", "team_id", "priority", "label_ids_json", "status", "linear_id", "identifier", "url", "created_at", "issued_at" FROM `linear_issues`;--> statement-breakpoint
DROP TABLE `linear_issues`;--> statement-breakpoint
ALTER TABLE `__new_linear_issues` RENAME TO `linear_issues`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `linear_issues_run` ON `linear_issues` (`run_id`);--> statement-breakpoint
CREATE INDEX `linear_issues_finding` ON `linear_issues` (`finding_id`);