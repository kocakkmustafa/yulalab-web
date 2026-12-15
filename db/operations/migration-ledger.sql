-- WEB-183: the migration runner's own ledger (scripts/db/migrate.mjs creates it, inside the runner's transaction,
-- with search_path already set to the target schema). NOT a numbered migration: it is the runner's bootstrap.
-- One row per file in db/operations/migration-order.json. `mode` is `applied` (the runner ran the file) or
-- `baseline` (a person proved the file was applied earlier and said so with an explicit flag; the runner invents no proof).
CREATE TABLE IF NOT EXISTS yulalab_migration_runner_ledger (
    name       text PRIMARY KEY,
    sha256     text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    applied_at timestamptz NOT NULL DEFAULT now(),
    mode       text NOT NULL CHECK (mode IN ('applied', 'baseline'))
);
