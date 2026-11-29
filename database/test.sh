#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
postgres_test_image="${MONIKEY_TEST_POSTGRES_IMAGE:-postgres:17.6-alpine}"
test_container="monikey-db-test-$$"

cleanup() {
  docker rm --force "$test_container" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker run --detach \
  --name "$test_container" \
  --env POSTGRES_DB=monikey_test \
  --env POSTGRES_HOST_AUTH_METHOD=trust \
  "$postgres_test_image" >/dev/null

ready=false
for attempt in {1..30}; do
  if docker exec "$test_container" psql --username=postgres --dbname=monikey_test --tuples-only --no-align --command='SELECT 1' >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 1
done

if [[ "$ready" != true ]]; then
  docker logs "$test_container"
  exit 1
fi

run_sql_file() {
  docker exec --interactive "$test_container" \
    psql --set=ON_ERROR_STOP=1 --username=postgres --dbname=monikey_test < "$1"
}

run_sql_file "$script_dir/001_init.sql"
# Simulate the old baseline constraints and verify the forward migration can
# remove them. A second application verifies safe repetition on the new schema.
docker exec "$test_container" psql --set=ON_ERROR_STOP=1 --username=postgres --dbname=monikey_test \
  --command='ALTER TABLE accounts ADD CONSTRAINT accounts_opening_balance_check CHECK (opening_balance >= 0), ADD CONSTRAINT accounts_opening_debt_check CHECK (opening_debt >= 0);'
run_sql_file "$script_dir/003_current_account_amounts.sql"
run_sql_file "$script_dir/003_current_account_amounts.sql"
run_sql_file "$script_dir/004_account_card_product.sql"
run_sql_file "$script_dir/seed.sql"
run_sql_file "$script_dir/seed.sql"
run_sql_file "$script_dir/tests/kakeibo_before_migration.sql"
run_sql_file "$script_dir/005_kakeibo.sql"
run_sql_file "$script_dir/tests/kakeibo_migration.sql"
run_sql_file "$script_dir/tests/kakeibo_plan_presence_before.sql"
run_sql_file "$script_dir/006_kakeibo_plan_presence.sql"
run_sql_file "$script_dir/tests/kakeibo_plan_presence.sql"
run_sql_file "$script_dir/tests/custom_categories_before.sql"
run_sql_file "$script_dir/007_custom_categories.sql"
run_sql_file "$script_dir/tests/custom_categories_migration.sql"
run_sql_file "$script_dir/seed.sql"
run_sql_file "$script_dir/tests/custom_categories.sql"
run_sql_file "$script_dir/tests/category_icons_before.sql"
run_sql_file "$script_dir/008_category_icons.sql"
run_sql_file "$script_dir/tests/category_icons_migration.sql"
run_sql_file "$script_dir/tests/category_colors_before.sql"
run_sql_file "$script_dir/009_category_colors.sql"
run_sql_file "$script_dir/tests/category_colors_migration.sql"
run_sql_file "$script_dir/010_upcoming_bills.sql"
run_sql_file "$script_dir/tests/upcoming_bills.sql"
run_sql_file "$script_dir/tests/accounting.sql"
python3 -m unittest discover -s "$script_dir/tests" -p 'test_*.py'
