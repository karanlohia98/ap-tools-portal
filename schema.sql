-- AP Tools portal: one table of JSON documents. Run once in the D1 console.
CREATE TABLE IF NOT EXISTS docs (
  path TEXT PRIMARY KEY,          -- e.g. "orders/o-482913"
  coll TEXT NOT NULL,             -- e.g. "orders"
  data TEXT NOT NULL,             -- JSON
  deleted INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,       -- ISO time, used by the page to fetch only what changed
  updated_by TEXT,                -- email of who saved it
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS docs_updated ON docs (updated_at);
CREATE INDEX IF NOT EXISTS docs_coll ON docs (coll);
