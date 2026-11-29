BEGIN;

DO $$
DECLARE
  v_category_id INTEGER;
  v_account_id INTEGER;
  v_bill_id INTEGER;
  v_transaction_id INTEGER;
BEGIN
  SELECT id INTO v_category_id FROM categories WHERE name = 'Bills' AND type = 'expense';
  INSERT INTO accounts (name, type) VALUES ('Synthetic bills account', 'bank') RETURNING id INTO v_account_id;

  INSERT INTO bills (name, due_day, category_id, estimated_amount, account_id, starts_on)
  VALUES ('Synthetic monthly bill', 31, v_category_id, 10.00, v_account_id, DATE '2026-01-15')
  RETURNING id INTO v_bill_id;

  INSERT INTO transactions (account_id, category_id, amount, transaction_date, note)
  VALUES (v_account_id, v_category_id, 12.00, DATE '2026-02-28', 'Synthetic bill payment')
  RETURNING id INTO v_transaction_id;

  INSERT INTO bill_occurrences (bill_id, occurrence_month, transaction_id)
  VALUES (v_bill_id, DATE '2026-02-01', v_transaction_id);
  DELETE FROM transactions WHERE id = v_transaction_id;
  IF (SELECT occurrence.transaction_id FROM bill_occurrences AS occurrence
       WHERE occurrence.bill_id = v_bill_id AND occurrence.occurrence_month = DATE '2026-02-01') IS NOT NULL THEN
    RAISE EXCEPTION 'Deleting a linked transaction must reopen the occurrence';
  END IF;

  INSERT INTO bill_occurrences (bill_id, occurrence_month, skipped)
  VALUES (v_bill_id, DATE '2026-03-01', TRUE);
  INSERT INTO transactions (account_id, category_id, amount, transaction_date, note)
  VALUES (v_account_id, v_category_id, 13.00, DATE '2026-03-31', 'Synthetic duplicate bill payment')
  RETURNING id INTO v_transaction_id;
  BEGIN
    UPDATE bill_occurrences SET transaction_id = v_transaction_id
    WHERE bill_id = v_bill_id AND occurrence_month = DATE '2026-03-01';
    RAISE EXCEPTION 'A skipped occurrence must not also have a payment';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    DELETE FROM categories WHERE id = v_category_id;
    RAISE EXCEPTION 'A bill must protect its category from deletion';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;
END $$;

ROLLBACK;
