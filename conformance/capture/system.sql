CREATE TABLE IF NOT EXISTS _dd_ctl (k TEXT PRIMARY KEY, v INTEGER NOT NULL) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS _dd_meta (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS _dd_log (
     n INTEGER PRIMARY KEY AUTOINCREMENT,
     txn INTEGER NOT NULL,
     tbl TEXT NOT NULL,
     pk TEXT NOT NULL,
     op TEXT NOT NULL,
     old TEXT,
     new TEXT,
     base INTEGER
   );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS _dd_row (tbl TEXT NOT NULL, pk TEXT NOT NULL, v INTEGER NOT NULL, del INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tbl, pk)) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS _dd_row_v ON _dd_row(v);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS _dd_batch (client_id TEXT NOT NULL, batch_id TEXT NOT NULL, ok INTEGER NOT NULL, seq INTEGER NOT NULL, conflict TEXT, at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (client_id, batch_id)) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS _dd_batch_at ON _dd_batch(at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS _dd_migrations (idx INTEGER PRIMARY KEY, tag TEXT NOT NULL, hash TEXT NOT NULL, compat TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
--> statement-breakpoint
INSERT OR IGNORE INTO _dd_ctl(k, v) VALUES ('capture', 1), ('txn', 0);
