-- Deploy the catalog with historyKey first. New boards have four segments.
DELETE FROM ranked_attempts
WHERE board GLOB 'paket-01/*/*' AND board NOT GLOB 'paket-01/*/*/*';

DELETE FROM leaderboard_entries
WHERE board GLOB 'paket-01/*/*' AND board NOT GLOB 'paket-01/*/*/*';
