# Upcoming Bills proposal

**Status:** Accepted for implementation in [ADR-027](ADR.md#adr-027--monthly-bills-on-overview), which amends [ADR-012](ADR.md#adr-012--scope-freeze-and-simple-operations).

## Why add it

MoniKey records spending and account balances and helps users plan the month with Kakeibo. Upcoming Bills answers a separate everyday question: what do I need to pay before my next payday? [Tarsi](https://www.tarsi.cloud/) surfaces planned and recurring payments. [Agila: Finance Coach](https://apps.apple.com/ph/app/agila-finance-coach/id6765464814) tracks recurring expenses and offers payment reminders. MoniKey can start with monthly bills and reuse Quick Add to record the expense.

## First release

1. Create or edit a monthly bill with a name, due day, and expense category. An estimated amount and default account are optional.
2. Show unpaid bills due in the next 30 days and any overdue bills on Overview, earliest due first. Use MoniKey's Asia/Manila calendar date. If a due day falls beyond the end of a month, use that month's last day and return to the original due day in longer months.
3. Open Quick Add from a bill. Prefill available details and let the user confirm the amount actually paid, the payment date, and the account. For example, an electricity bill estimated at ₱2,000 can be recorded as a ₱2,180 expense paid through GCash.
4. Skip an individual occurrence or pause the schedule. A skip applies only to that month. Pausing stops future occurrences, and resuming does not generate bills for the paused period. Past payments remain in Activity.

## Ledger rules and design decisions

- A schedule and its unpaid occurrences are planning data. They leave account balances, monthly expense totals, and Kakeibo actuals unchanged.
- Confirming an occurrence records one expense through the existing transaction rules. Use the actual payment date to determine the reporting month. The server must save the expense and link it to the occurrence in one database transaction and prevent duplicate expenses from retries or simultaneous submissions.
- Keep schedules and occurrence status as metadata alongside the existing ledger. Use the existing React, FastAPI, and PostgreSQL stack. The Overview list can load on demand without a background scheduler.
- Schedule edits apply to unresolved occurrences. Pay or skip an overdue occurrence to clear it. Deleting a linked expense reopens its occurrence if still eligible. Choose an active category and an available account when a default is unavailable. Reassign a schedule's category before deleting that category.
- Defer installments, partial payments, push notifications, automatic posting, and cash-flow forecasting. Credit-card statement due dates can be considered separately. Any resulting payment goes through Pay Card, where it reduces debt without counting the purchases again.

## Acceptance criteria

- A user can create a monthly bill and see it on Overview when it falls within the next 30 days or becomes overdue. Bills due today are marked due today.
- A bill scheduled for the 31st appears on February 28 or 29 and March 31.
- Creating, skipping, or pausing a bill leaves balances and actuals unchanged. Skipping February still leaves March scheduled. Resuming skips the paused months.
- Confirming the example bill creates one ₱2,180 expense visible in Activity and Kakeibo actuals for the payment month. Repeating the submission cannot create a second expense. A failed confirmation leaves the bill unpaid and allows a retry.
- The agreed edit and deletion behavior keeps the link between bill status and Activity consistent. Existing credit-card payments and transfers retain their accounting behavior.
- Verify the Overview and Quick Add flow on mobile and desktop with synthetic data. Cover calendar boundaries, retry behavior, and ledger totals in automated tests.

## Suggested follow-up

Use Upcoming Bills as the last feature before the hardening pass. If there is a clear need to take records into a spreadsheet, prioritize a read-only CSV export as the next small addition. It should identify expenses, card payments, and transfers separately so spreadsheet users can reproduce MoniKey's totals. Keep backup and restore verification in the hardening pass.
