-- SQLite schema for Secret Santa

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  budget TEXT DEFAULT '',
  min_participants INTEGER NOT NULL DEFAULT 3,
  max_exclusions INTEGER NOT NULL DEFAULT 3,
  status TEXT NOT NULL DEFAULT 'open', -- 'open' | 'drawn'
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  drawn_at TEXT
);

CREATE TABLE IF NOT EXISTS participants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_code TEXT NOT NULL,
  name TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  character_id TEXT NOT NULL,
  wishlist TEXT NOT NULL DEFAULT '',
  partner_id INTEGER,
  solo_confirmed INTEGER NOT NULL DEFAULT 0,
  is_admin INTEGER NOT NULL DEFAULT 0,
  assigned_to_id INTEGER,
  reset_token_hash TEXT,
  reset_expires_at TEXT,
  wishlist_nudged_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE,
  UNIQUE (room_code, name)
);

CREATE INDEX IF NOT EXISTS idx_participants_room ON participants(room_code);

CREATE TABLE IF NOT EXISTS exclusions (
  room_code TEXT NOT NULL,
  participant_id INTEGER NOT NULL,
  excluded_id INTEGER NOT NULL,
  PRIMARY KEY (room_code, participant_id, excluded_id),
  FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE,
  FOREIGN KEY (participant_id) REFERENCES participants(id) ON DELETE CASCADE,
  FOREIGN KEY (excluded_id) REFERENCES participants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_exclusions_room ON exclusions(room_code);
