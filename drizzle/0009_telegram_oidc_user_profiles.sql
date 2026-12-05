-- Telegram OIDC identities and administrative contact profiles.
CREATE TABLE `user_profiles` (
  `user_id` text PRIMARY KEY NOT NULL,
  `email` text,
  `email_verified_at` integer,
  `updated_at` integer NOT NULL,
  `updated_by` text,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_profiles_email_unique` ON `user_profiles` (`email`) WHERE `email` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `telegram_auth_identities` (
  `telegram_id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `username` text,
  `first_name` text,
  `last_name` text,
  `photo_url` text,
  `created_at` integer NOT NULL,
  `last_login_at` integer NOT NULL,
  `revoked_at` integer,
  `revoked_by` text,
  `revocation_reason` text,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`revoked_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `telegram_auth_identities_user` ON `telegram_auth_identities` (`user_id`, `created_at`);
--> statement-breakpoint
CREATE TABLE `telegram_login_states` (
  `state_hash` text PRIMARY KEY NOT NULL,
  `nonce` text NOT NULL,
  `code_verifier` text NOT NULL,
  `return_to` text NOT NULL,
  `created_at` integer NOT NULL,
  `expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `telegram_login_states_expiry` ON `telegram_login_states` (`expires_at`);
