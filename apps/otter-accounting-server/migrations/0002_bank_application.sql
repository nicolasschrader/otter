-- An Otter account's own Enable Banking application: its id, and its private key sealed (seal.ts).
CREATE TABLE bank_application (
  user_id TEXT PRIMARY KEY REFERENCES user (id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  sealed_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
