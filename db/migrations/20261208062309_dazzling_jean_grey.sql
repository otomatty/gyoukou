CREATE TABLE `daily_results` (
	`book` text NOT NULL,
	`day` integer NOT NULL,
	`equity_start` real NOT NULL,
	`pnl` real NOT NULL,
	`equity_end` real NOT NULL,
	`n_orders` integer NOT NULL,
	`n_fills` integer NOT NULL,
	`slippage_cost` real NOT NULL,
	`expected_pnl` real,
	`decision_mismatches` integer,
	PRIMARY KEY(`book`, `day`)
);
--> statement-breakpoint
CREATE TABLE `fills` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ts` integer NOT NULL,
	`book` text NOT NULL,
	`day` integer NOT NULL,
	`client_order_id` text NOT NULL,
	`qty` integer NOT NULL,
	`price` real NOT NULL,
	`commission` real NOT NULL,
	`reason` text NOT NULL,
	`ref_price` real,
	`slippage_per_share` real
);
--> statement-breakpoint
CREATE INDEX `fills_day_idx` ON `fills` (`day`,`id`);--> statement-breakpoint
CREATE TABLE `journal` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ts` integer NOT NULL,
	`book` text NOT NULL,
	`kind` text NOT NULL,
	`day` integer NOT NULL,
	`fields` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `journal_day_idx` ON `journal` (`day`,`id`);--> statement-breakpoint
CREATE INDEX `journal_kind_idx` ON `journal` (`kind`,`id`);--> statement-breakpoint
CREATE TABLE `live_bars` (
	`symbol` text NOT NULL,
	`ts` integer NOT NULL,
	`day` integer NOT NULL,
	`open` real NOT NULL,
	`high` real NOT NULL,
	`low` real NOT NULL,
	`close` real NOT NULL,
	`volume` real NOT NULL,
	`filled` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`symbol`, `ts`)
);
--> statement-breakpoint
CREATE INDEX `live_bars_day_idx` ON `live_bars` (`symbol`,`day`);--> statement-breakpoint
CREATE TABLE `reports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`created_at` integer NOT NULL,
	`symbol` text NOT NULL,
	`dataset_hash` text,
	`verdict` text,
	`body` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `reports_kind_idx` ON `reports` (`kind`,`id`);--> statement-breakpoint
CREATE TABLE `trades` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`book` text NOT NULL,
	`day` integer NOT NULL,
	`entry_ts` integer NOT NULL,
	`exit_ts` integer NOT NULL,
	`side` integer NOT NULL,
	`qty` integer NOT NULL,
	`entry_price` real NOT NULL,
	`exit_price` real NOT NULL,
	`cost` real NOT NULL,
	`pnl` real NOT NULL
);
--> statement-breakpoint
CREATE INDEX `trades_day_idx` ON `trades` (`day`,`id`);--> statement-breakpoint
CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`accountId` text NOT NULL,
	`providerId` text NOT NULL,
	`userId` text NOT NULL,
	`accessToken` text,
	`refreshToken` text,
	`idToken` text,
	`accessTokenExpiresAt` integer,
	`refreshTokenExpiresAt` integer,
	`scope` text,
	`password` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `account_userId_idx` ON `account` (`userId`);--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`expiresAt` integer NOT NULL,
	`token` text NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`ipAddress` text,
	`userAgent` text,
	`userId` text NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_unique` ON `session` (`token`);--> statement-breakpoint
CREATE INDEX `session_userId_idx` ON `session` (`userId`);--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`emailVerified` integer NOT NULL,
	`image` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_unique` ON `user` (`email`);--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expiresAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);