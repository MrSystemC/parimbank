-- Canonical editable categories. Preserve defaults, custom categories and legacy event labels.
CREATE TABLE category_registry (
  normalized_name TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 1000
);
--> statement-breakpoint
INSERT OR IGNORE INTO category_registry (normalized_name,name,created_by,created_at,updated_at,is_default,sort_order) VALUES
  ('электроника','Электроника',NULL,0,0,1,0),
  ('для дома','Для дома',NULL,0,0,1,1),
  ('хобби и отдых','Хобби и отдых',NULL,0,0,1,2);
--> statement-breakpoint
INSERT OR IGNORE INTO category_registry (normalized_name,name,created_by,created_at,updated_at,is_default,sort_order)
  SELECT normalized_name,name,created_by,created_at,created_at,0,1000 FROM event_categories;
--> statement-breakpoint
INSERT OR IGNORE INTO category_registry (normalized_name,name,created_by,created_at,updated_at,is_default,sort_order)
  SELECT lower(trim(replace(category,'ё','е'))),trim(category),NULL,0,0,0,1000
  FROM events WHERE trim(category)<>'' GROUP BY lower(trim(replace(category,'ё','е')));
--> statement-breakpoint
CREATE TABLE site_assets (
  id TEXT PRIMARY KEY NOT NULL,
  asset_key TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK(content_type IN ('image/png','image/jpeg','image/webp','image/x-icon','image/vnd.microsoft.icon')),
  file_name TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 2000000),
  image_data BLOB NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (created_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX site_assets_key_unique ON site_assets(asset_key);
--> statement-breakpoint
CREATE TABLE event_automation_runs (
  id TEXT PRIMARY KEY NOT NULL,
  scheduled_for INTEGER NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','partial','failed')),
  template_json TEXT NOT NULL,
  total_jobs INTEGER NOT NULL DEFAULT 0,
  created_jobs INTEGER NOT NULL DEFAULT 0,
  failed_jobs INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);
--> statement-breakpoint
CREATE INDEX event_automation_runs_status ON event_automation_runs(status,scheduled_for);
--> statement-breakpoint
CREATE TABLE event_automation_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL,
  region TEXT NOT NULL,
  city TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','created','failed')),
  event_id TEXT,
  lease_token TEXT,
  lease_until INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (run_id) REFERENCES event_automation_runs(id) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (event_id) REFERENCES events(id) ON UPDATE no action ON DELETE set null,
  UNIQUE(run_id,region,city)
);
--> statement-breakpoint
CREATE INDEX event_automation_jobs_queue ON event_automation_jobs(status,lease_until,created_at);
--> statement-breakpoint
INSERT OR IGNORE INTO app_meta(key,value) VALUES
  ('site_content','{}'),
  ('event_automation_config','{}');
--> statement-breakpoint
-- Categories are catalogue labels. Relabel them without changing any historical
-- event terms, result, prize identity, tickets, purchases or account balances.
DROP TRIGGER event_protect_result;
--> statement-breakpoint
CREATE TRIGGER event_protect_result
BEFORE UPDATE OF id,title,subtitle,region,city,image_key,total_tickets,sold_tickets,
  ticket_price,status,starts_at,created_at,winner_ticket,winner_user_id,drawn_at,
  is_demo,prize_type,prize_name,image_id ON events
WHEN OLD.status IN ('completed','cancelled') BEGIN
  SELECT RAISE(ABORT,'EVENT_IMMUTABLE');
END;
