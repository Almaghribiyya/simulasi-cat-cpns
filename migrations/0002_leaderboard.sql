CREATE TABLE ranked_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  uid TEXT NOT NULL REFERENCES accounts(uid) ON DELETE CASCADE,
  board TEXT NOT NULL,
  deadline_ms INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT -1,
  points INTEGER CHECK (points >= 0),
  finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0, 1))
);

CREATE INDEX attempts_deadline ON ranked_attempts(deadline_ms);

-- Keep a revision even after withdrawal so an old tab cannot republish a score.
CREATE TABLE leaderboard_entries (
  board TEXT NOT NULL,
  uid TEXT NOT NULL REFERENCES accounts(uid) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  revision TEXT NOT NULL,
  points INTEGER CHECK (points >= 0),
  account_name TEXT,
  published_ms INTEGER,
  PRIMARY KEY (board, uid),
  UNIQUE (board, alias),
  CHECK ((points IS NULL) = (published_ms IS NULL)),
  CHECK (points IS NOT NULL OR account_name IS NULL)
);

CREATE INDEX leaderboard_scores ON leaderboard_entries(board, points DESC, alias)
  WHERE points IS NOT NULL;
CREATE INDEX leaderboard_age ON leaderboard_entries(published_ms)
  WHERE published_ms IS NOT NULL;
