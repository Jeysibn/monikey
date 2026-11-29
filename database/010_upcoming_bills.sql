-- ADR-027: monthly bill schedules and their resolved occurrences are planning metadata.
-- A linked transaction is an ordinary expense and remains the only ledger entry.
BEGIN;

CREATE TABLE bills (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL CHECK (name = btrim(name) AND name <> '' AND char_length(name) <= 60),
  due_day SMALLINT NOT NULL CHECK (due_day BETWEEN 1 AND 31),
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  estimated_amount NUMERIC(12, 2) CHECK (estimated_amount IS NULL OR estimated_amount > 0),
  account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
  starts_on DATE NOT NULL,
  paused BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_bills_category ON bills(category_id);
CREATE INDEX idx_bills_account ON bills(account_id);

CREATE TABLE bill_pause_periods (
  id BIGSERIAL PRIMARY KEY,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  paused_on DATE NOT NULL,
  resumed_on DATE,
  CONSTRAINT bill_pause_periods_dates_valid CHECK (resumed_on IS NULL OR resumed_on >= paused_on)
);

CREATE INDEX idx_bill_pause_periods_bill ON bill_pause_periods(bill_id, paused_on, resumed_on);
CREATE UNIQUE INDEX idx_bill_pause_periods_one_open ON bill_pause_periods(bill_id) WHERE resumed_on IS NULL;

CREATE TABLE bill_occurrences (
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  occurrence_month DATE NOT NULL CHECK (EXTRACT(DAY FROM occurrence_month) = 1),
  skipped BOOLEAN NOT NULL DEFAULT FALSE,
  transaction_id INTEGER UNIQUE REFERENCES transactions(id) ON DELETE SET NULL,
  PRIMARY KEY (bill_id, occurrence_month),
  CONSTRAINT bill_occurrences_skip_has_no_transaction CHECK (NOT skipped OR transaction_id IS NULL)
);

COMMIT;
