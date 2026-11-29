from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date

from fastapi.testclient import TestClient

from database import open_connection
from test_api import category_id, create_account


def bill_payload(category: int, **overrides: object) -> dict[str, object]:
    return {
        "name": "  Internet   service ",
        "due_day": 31,
        "category_id": category,
        "estimated_amount": "2000.00",
        "account_id": None,
        **overrides,
    }


def create_bill(client: TestClient, category: int, **overrides: object) -> dict[str, object]:
    response = client.post("/api/bills", json=bill_payload(category, **overrides))
    assert response.status_code == 201, response.text
    return response.json()


def test_bill_contract_clamps_due_day_and_requires_explicit_nullable_edit_fields(client, monkeypatch):
    monkeypatch.setattr("main.manila_today", lambda: date(2026, 11, 15))
    category = category_id(client, "Bills", "expense")
    bill = create_bill(client, category)
    assert bill == {
        "id": bill["id"], "name": "Internet service", "due_day": 31, "category_id": category,
        "estimated_amount": "2000.00", "account_id": None, "paused": False,
    }

    snapshot = client.get("/api/bills").json()
    assert snapshot["today"] == "2026-11-15"
    assert [item["due_date"] for item in snapshot["occurrences"]] == ["2026-11-30"]
    monkeypatch.setattr("main.manila_today", lambda: date(2027, 3, 1))
    clamped = client.get("/api/bills").json()["occurrences"]
    assert [(item["month"], item["due_date"]) for item in clamped if item["month"] in {"2027-02", "2027-03"}] == [
        ("2027-02", "2027-02-28"), ("2027-03", "2027-03-31"),
    ]

    incomplete = client.patch(f"/api/bills/{bill['id']}", json={"name": "New name"})
    assert incomplete.status_code == 422
    edited = client.patch(f"/api/bills/{bill['id']}", json=bill_payload(category, name="Water", estimated_amount=None))
    assert edited.status_code == 200, edited.text
    assert edited.json()["estimated_amount"] is None


def test_pause_preserves_overdue_and_resume_suppresses_paused_period(client, monkeypatch):
    today = [date(2026, 11, 15)]
    monkeypatch.setattr("main.manila_today", lambda: today[0])
    category = category_id(client, "Bills", "expense")
    bill = create_bill(client, category, due_day=5)
    paused = client.patch(f"/api/bills/{bill['id']}", json={"paused": True})
    assert paused.status_code == 200 and paused.json()["paused"] is True
    assert [item["due_date"] for item in client.get("/api/bills").json()["occurrences"]] == ["2026-11-05"]

    today[0] = date(2026, 12, 5)
    resumed = client.patch(f"/api/bills/{bill['id']}", json={"paused": False})
    assert resumed.status_code == 200 and resumed.json()["paused"] is False
    occurrences = client.get("/api/bills").json()["occurrences"]
    assert [item["due_date"] for item in occurrences] == ["2026-11-05", "2026-12-05"]


def test_skip_pay_delete_and_retry_lifecycle_is_atomic(client, monkeypatch):
    today = [date(2026, 10, 15)]
    monkeypatch.setattr("main.manila_today", lambda: today[0])
    category = category_id(client, "Bills", "expense")
    account = create_account(client, "Bill pay cash", "cash")["id"]
    bill = create_bill(client, category, due_day=5)
    skipped = client.post(f"/api/bills/{bill['id']}/occurrences/2026-10/skip")
    assert skipped.status_code == 204
    assert client.post(f"/api/bills/{bill['id']}/occurrences/2026-10/skip").status_code == 409
    today[0] = date(2026, 11, 15)

    payload = {
        "account_id": account, "category_id": category, "amount": "2180.00",
        "transaction_date": "2026-11-14", "note": "Internet service", "kakeibo_envelope": None,
    }
    paid = client.post(f"/api/bills/{bill['id']}/occurrences/2026-11/pay", json=payload)
    assert paid.status_code == 201, paid.text
    assert paid.json()["amount"] == "2180.00"
    assert client.post(f"/api/bills/{bill['id']}/occurrences/2026-11/pay", json=payload).status_code == 409

    with open_connection() as connection:
        ledger_count = connection.execute("SELECT COUNT(*) AS n FROM transactions").fetchone()["n"]
        linked = connection.execute(
            "SELECT transaction_id FROM bill_occurrences WHERE bill_id = %s AND occurrence_month = DATE '2026-11-01'",
            (bill["id"],),
        ).fetchone()["transaction_id"]
    assert ledger_count == 1 and linked == paid.json()["id"]

    assert client.delete(f"/api/transactions/{paid.json()['id']}").status_code == 204
    reopened = client.get("/api/bills").json()["occurrences"]
    assert any(item["bill_id"] == bill["id"] and item["month"] == "2026-11" for item in reopened)
    retried = client.post(f"/api/bills/{bill['id']}/occurrences/2026-11/pay", json=payload)
    assert retried.status_code == 201, retried.text


def test_archived_category_rolls_back_payment_and_schedule_protects_category_delete(client, monkeypatch):
    monkeypatch.setattr("main.manila_today", lambda: date(2026, 11, 15))
    category = category_id(client, "Bills", "expense")
    account = create_account(client, "Archived bill cash", "cash")["id"]
    bill = create_bill(client, category, due_day=5)
    assert client.delete(f"/api/categories/{category}").status_code == 409
    assert client.patch(f"/api/categories/{category}/archive", json={"is_archived": True}).status_code == 200

    payment = client.post(
        f"/api/bills/{bill['id']}/occurrences/2026-11/pay",
        json={"account_id": account, "category_id": category, "amount": "10.00", "transaction_date": "2026-11-15"},
    )
    assert payment.status_code == 422
    with open_connection() as connection:
        assert connection.execute("SELECT COUNT(*) AS n FROM transactions").fetchone()["n"] == 0
        assert connection.execute("SELECT COUNT(*) AS n FROM bill_occurrences").fetchone()["n"] == 0


def test_concurrent_payment_requests_create_one_transaction(client, monkeypatch):
    monkeypatch.setattr("main.manila_today", lambda: date(2026, 11, 15))
    category = category_id(client, "Bills", "expense")
    account = create_account(client, "Concurrent bill cash", "cash")["id"]
    bill = create_bill(client, category, due_day=5)
    payload = {"account_id": account, "category_id": category, "amount": "25.00", "transaction_date": "2026-11-15"}
    path = f"/api/bills/{bill['id']}/occurrences/2026-11/pay"

    def pay() -> int:
        with TestClient(client.app) as concurrent_client:
            return concurrent_client.post(path, json=payload).status_code

    with ThreadPoolExecutor(max_workers=2) as executor:
        statuses = sorted(executor.map(lambda _index: pay(), range(2)))
    assert statuses == [201, 409]
    with open_connection() as connection:
        assert connection.execute("SELECT COUNT(*) AS n FROM transactions").fetchone()["n"] == 1
        assert connection.execute("SELECT COUNT(*) AS n FROM bill_occurrences WHERE transaction_id IS NOT NULL").fetchone()["n"] == 1
