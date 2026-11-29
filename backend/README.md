# FastAPI backend

This is the FastAPI API for the MoniKey v1 contract. It uses FastAPI,
Pydantic validation, Psycopg 3, direct parameterized SQL, and the five tables
defined in [`../database/001_init.sql`](../database/001_init.sql).

The API also has a local production-like image in `backend/Dockerfile`. The
root Compose stack starts it on the private network and waits for PostgreSQL
readiness. See the [Milestone 8–9 integration report](../docs/design/MILESTONE_8_9_INTEGRATION.md).

## Upcoming Bills (ADR-027)

Migration `database/010_upcoming_bills.sql` adds schedules, pause intervals and
monthly skip/payment links. Apply it to existing databases through the current
verified backup-gated migration process; the API never applies migrations. A
schedule is planning data. Paying an occurrence creates one ordinary expense
and links it in the same SQL transaction; the expense payment date controls
the ledger month. Duplicate or already skipped occurrences return 409, and an
archived selected category returns 422. Deleting the linked transaction
clears the link and reopens an occurrence if its date remains eligible.

- `GET /api/bills` returns the Manila calendar date, schedules and unresolved
  occurrences due today, within 30 days, or overdue. Day 29–31 dates clamp to
  the month's last day.
- `POST /api/bills` creates a schedule. `PATCH /api/bills/{id}` accepts either
  all schedule fields (including explicit `null` for estimate/account) or only
  `{ "paused": boolean }`.
- `POST /api/bills/{id}/occurrences/{YYYY-MM}/skip` skips one month.
- `POST /api/bills/{id}/occurrences/{YYYY-MM}/pay` accepts the regular expense
  transaction body and returns the created transaction.

Account editing uses `GET /api/accounts/{id}` for current amounts and
`PUT /api/accounts/{id}` to set the desired current amount. Send `name`, `type`,
`current_balance`, `current_debt`, and `credit_limit`; money fields are decimal
strings. Liquid accounts use current_balance with current_debt zero and no
credit limit. Cards use current_debt (negative means card credit), with
current_balance zero and a positive credit limit. Account type is immutable.
The server adjusts the stored baseline by target minus current position without
changing ledger rows or monthly income/expenses. Corrections whose resulting
baseline exceeds NUMERIC(12,2) are rejected with 422.

Existing databases require `database/003_current_account_amounts.sql` after a
verified backup (and migration 002 if not already applied). Account card choices
require `database/004_account_card_product.sql` after a verified backup. Apply
these migrations manually on existing databases; Compose includes migration 004
when initializing a new empty database. The API validates a card
ID's shape and rejects non-null choices for cash accounts, but it does not check
IDs against the frontend catalog. For ADR-020, apply migration 004, release the
API, then release the frontend that sends the card choice. Account editing's
current-amount contract still requires the matching frontend/API versions.

## Local setup

From the repository root:

```bash
python3 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements-dev.txt
```

Set `DATABASE_URL` to a local PostgreSQL database initialized with the database
schema and seed. Then run the API on loopback:

```bash
export DATABASE_URL='postgresql://monikey_app:change-me@127.0.0.1:5432/monikey'
backend/.venv/bin/uvicorn main:app --app-dir backend --host 127.0.0.1 --port 8000 --reload
```

The credentials above are placeholders. MoniKey v1 has no authentication, so
keep any writable instance on a trusted private network.

## API tests

```bash
bash backend/test.sh
```

The test runner starts a disposable PostgreSQL container, applies the schema
and category seed, runs the API tests, and removes the container. It publishes
PostgreSQL only to a temporary loopback port and uses fictional test data.
Set `MONIKEY_TEST_POSTGRES_IMAGE` to override the default
`postgres:17.6-alpine` test image.

Liquid-account transfers use `/api/account-transfers` and their own database
table. Transfers affect both account balances but not income, expenses, or card
debt. Migration `database/002_account_transfers.sql` is included in the current
private homelab deployment. For another existing database, take and verify a
backup, apply the migration, then deploy this API version; the API does not run
migrations automatically.

## Kakeibo API (ADR-021)

Kakeibo routes require migration `database/005_kakeibo.sql`; the API does not
apply it automatically. On existing databases, follow the verified backup and
restore rehearsal requirements in [`../database/README.md`](../database/README.md)
before migration or release. Plans and reflections write only to the two
Kakeibo metadata tables.

- `GET`/`PUT /api/kakeibo/months/{YYYY-MM}` reads or saves a plan. An unsaved
  month is returned as `plan: null`. `GET .../report` returns ledger actuals,
  four envelope totals, unclassified expense totals, and plan arithmetic.
- `PUT /api/kakeibo/months/{YYYY-MM}/review` saves bounded written answers,
  optional self-declared savings, and a server-generated snapshot of report
  totals. It does not accept client-supplied totals.
- `GET`/`PUT /api/kakeibo/weeks/{YYYY-MM-DD}` reads the inclusive Monday–Sunday
  summary and replaces its reflection. The path date must be a Monday; every
  `PUT` supplies the complete note set, and omitted note fields are saved as
  `null`.
- `PATCH /api/categories/{id}/default-kakeibo-envelope` sets or clears an
  expense category's suggested envelope. It never changes existing
  transactions.
- Expense transaction create/read/update shapes carry nullable
  `kakeibo_envelope`. Older creates may omit it and remain unclassified; older
  updates that omit it preserve the current classification. Explicit `null`
  clears it. `PATCH /api/transactions/{id}/kakeibo-envelope` requires a
  `kakeibo_envelope` property that may be an envelope name or `null`. It only
  updates that column, and it accepts expense transactions only.

All money uses decimal strings in JSON. Reports sum only expense transactions
for envelope spending: card purchases count once, while card payments and
liquid-account transfers do not count. Historical NULL classifications remain
visible as unclassified and included in total expenses.

The routes and response shapes are described in the [TLD API contract](../docs/architecture/TLD.md#6-api-contract-version-1-api-prefix).

## Category management

Migration `database/007_custom_categories.sql` adds `is_archived` and database
constraints/triggers for category names, immutable income/expense type, and
rejecting new transaction references to archived categories. It does not
rewrite category IDs, transaction references, category defaults, transaction
envelopes, balances, or totals. The API does not run migrations; existing
databases need the existing backup-gated migration process before this API is
released. Older application code ignores the additive column, while this API
expects migration 007 to be present.

The current application has no authentication or user table. Categories
therefore belong to the one private MoniKey installation, just like the
existing accounts and ledger. The API does not claim cross-user authorization;
adding multiple user scopes requires a separately approved authentication and
ownership design.

- `GET /api/categories?type=expense&status=active|archived|all` filters the
  catalog. `status=all` is the default to keep archived names available for
  historical transactions and existing clients.
- `GET /api/categories/{id}` reads one category; `POST /api/categories`
  creates one; `PATCH /api/categories/{id}` renames it and/or changes an
  expense's suggested envelope; `PATCH /api/categories/{id}/archive` archives
  or restores it; `DELETE /api/categories/{id}` permanently removes it only
  when no transaction references it.
- Names are trimmed, internal whitespace is collapsed, and duplicate names are
  rejected case-insensitively within income or expense. Archived names remain
  reserved so a restore cannot collide with a newer category.
- New transactions cannot use an archived category. An existing transaction
  may still be edited while keeping its archived category ID; its stored
  transaction envelope remains independent of the category default.
