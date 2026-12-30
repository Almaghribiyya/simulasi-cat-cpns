CREATE TABLE accounts (
  uid TEXT PRIMARY KEY NOT NULL,
  created_at_ms INTEGER NOT NULL,
  blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1))
);
