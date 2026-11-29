import assert from 'node:assert/strict'
import test from 'node:test'

import { ApiError } from '../src/dataSource.ts'
import { createHttpSource } from '../src/httpSource.ts'
import { createMockSource } from '../src/mockSource.ts'
import { dueBills, dueDateFor, dueText, payValues, validateBill } from '../src/lib/bills.ts'
import type { BillValues, EntryValues, LedgerSnapshot } from '../src/types.ts'

const signal = () => new AbortController().signal
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
const form: BillValues = { name: ' Water  bill ', dueDay: '15', categoryId: 7, estimatedAmount: '1,250.5', accountId: 2 }

test('due dates use the last day of a short month and return to the due day', () => {
  assert.equal(dueDateFor('2027-02', 31), '2027-02-28')
  assert.equal(dueDateFor('2028-02', 31), '2028-02-29')
  assert.equal(dueDateFor('2027-03', 31), '2027-03-31')
})

test('due text says overdue, today and upcoming in words', () => {
  const o = (dueDate: string) => ({ billId: 1, month: dueDate.slice(0, 7), dueDate })
  assert.equal(dueText(o('2026-10-22'), '2026-10-25'), 'Overdue by 3 days')
  assert.equal(dueText(o('2026-10-25'), '2026-10-25'), 'Due today')
  assert.equal(dueText(o('2026-10-26'), '2026-10-25'), 'Due tomorrow')
  assert.equal(dueText(o('2026-11-03'), '2026-10-25'), 'Due in 9 days')
})

test('validateBill checks name, due day, category and estimate', () => {
  const categories = [{ id: 7, name: 'Bills', type: 'expense' as const }, { id: 1, name: 'Salary', type: 'income' as const }]
  assert.deepEqual(validateBill(form, categories), {})
  const bad = validateBill({ name: '', dueDay: '32', categoryId: 1, estimatedAmount: 'abc', accountId: null }, categories)
  assert.deepEqual(Object.keys(bad).sort(), ['category', 'dueDay', 'estimate', 'name'])
})

test('payValues prefills from the bill and demands a new category when it is archived', () => {
  const snapshot = {
    accounts: [{ id: 2, name: 'Bank', type: 'bank' }],
    liquid: [],
    cards: [],
    categories: [{ id: 7, name: 'Bills', type: 'expense', archived: true, defaultEnvelope: 'needs' }],
  } as unknown as LedgerSnapshot
  const base: EntryValues = { kind: 'expense', amount: '', accountId: null, cardId: null, destinationAccountId: null, categoryId: null, date: '2026-10-25', note: '' }
  const item = {
    bill: { id: 1, name: 'Power', dueDay: 28, categoryId: 7, estimatedAmount: 200_000, accountId: 2, paused: false },
    occurrence: { billId: 1, month: '2026-10', dueDate: '2026-10-28' },
  }
  const archived = payValues(item, snapshot, '2026-10-25', base)
  assert.equal(archived.replaceCategory, true)
  assert.equal(archived.values.categoryId, null)
  assert.equal(archived.values.amount, '2000.00')
  assert.equal(archived.values.accountId, 2)
  assert.equal(archived.values.date, '2026-10-25')
  const active = payValues(item, { ...snapshot, categories: [{ ...snapshot.categories[0], archived: false }] }, '2026-10-25', base)
  assert.equal(active.replaceCategory, false)
  assert.equal(active.values.categoryId, 7)
})

test('mock: overdue and next-30-day bills, earliest first; a schedule paused before its due dates is left out', async () => {
  const source = createMockSource()
  const snapshot = await source.loadBills(signal())
  const due = dueBills(snapshot).map((d) => `${d.bill.name}@${d.occurrence.dueDate}`)
  assert.deepEqual(due, ['Internet@2026-10-20', 'Electricity@2026-10-28', 'Phone plan@2026-10-31', 'Internet@2026-11-20'])
  assert.ok(!due.some((d) => d.startsWith('Streaming')))
})

test('mock: skip applies to one month, pay records one expense once, pause hides the schedule', async () => {
  const source = createMockSource()
  await source.skipBillOccurrence(1, '2026-10')
  let due = dueBills(await source.loadBills(signal()))
  assert.ok(!due.some((d) => d.bill.id === 1 && d.occurrence.month === '2026-10'))
  const before = await source.loadSummary('2026-10', signal())
  const entry: EntryValues = { kind: 'expense', amount: '2180.00', accountId: 3, cardId: null, destinationAccountId: null, categoryId: 7, date: '2026-10-25', note: 'Electricity', envelope: null }
  await source.payBillOccurrence(2, '2026-10', entry)
  const after = await source.loadSummary('2026-10', signal())
  assert.equal(after.monthExpenses - before.monthExpenses, 218_000)
  await assert.rejects(source.payBillOccurrence(2, '2026-10', entry), (e: unknown) => e instanceof ApiError && e.status === 409)
  assert.equal((await source.loadSummary('2026-10', signal())).monthExpenses, after.monthExpenses)
  await source.setBillPaused(3, true)
  due = dueBills(await source.loadBills(signal()))
  assert.ok(!due.some((d) => d.bill.id === 3))
  await source.setBillPaused(3, false) // the 31st is on/after the resume date, so it is due again
  assert.ok(dueBills(await source.loadBills(signal())).some((d) => d.bill.id === 3 && d.occurrence.month === '2026-10'))
})

test('mock: create and edit a schedule', async () => {
  const source = createMockSource()
  await source.saveBill(form)
  let bills = await source.loadBills(signal())
  const created = bills.schedules.find((b) => b.name === 'Water bill')
  assert.ok(created)
  assert.equal(created.estimatedAmount, 125_050)
  await source.saveBill({ ...form, name: 'Water', estimatedAmount: '' }, created.id)
  bills = await source.loadBills(signal())
  assert.equal(bills.schedules.find((b) => b.id === created.id)?.estimatedAmount, null)
})

test('http: reads /bills and sends the documented requests', async () => {
  const calls: { url: string; method: string; body: unknown }[] = []
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ url, method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) })
    if (url === '/api/bills' && method === 'GET') {
      return json({
        today: '2026-10-25',
        schedules: [{ id: 1, name: 'Power', due_day: 28, category_id: 7, estimated_amount: '2000.00', account_id: null, paused: false }],
        occurrences: [{ bill_id: 1, month: '2026-10', due_date: '2026-10-28' }],
      })
    }
    if (url.endsWith('/skip')) return new Response(null, { status: 204 })
    return json({ id: 9 })
  }
  const source = createHttpSource(fetcher)
  const snapshot = await source.loadBills(signal())
  assert.equal(snapshot.schedules[0].estimatedAmount, 200_000)
  assert.equal(snapshot.occurrences[0].dueDate, '2026-10-28')
  await source.saveBill(form)
  await source.saveBill(form, 4)
  await source.setBillPaused(4, true)
  await source.skipBillOccurrence(1, '2026-10')
  const entry: EntryValues = { kind: 'expense', amount: '2180', accountId: 3, cardId: null, destinationAccountId: null, categoryId: 7, date: '2026-10-25', note: '' }
  await source.payBillOccurrence(1, '2026-10', entry)
  assert.deepEqual(calls.slice(1).map((c) => `${c.method} ${c.url}`), [
    'POST /api/bills',
    'PATCH /api/bills/4',
    'PATCH /api/bills/4',
    'POST /api/bills/1/occurrences/2026-10/skip',
    'POST /api/bills/1/occurrences/2026-10/pay',
  ])
  assert.deepEqual(calls[1].body, { name: 'Water bill', due_day: 15, category_id: 7, estimated_amount: '1250.50', account_id: 2 })
  assert.deepEqual(calls[3].body, { paused: true })
  assert.equal((calls[5].body as { amount: string }).amount, '2180.00')
  await assert.rejects(source.skipBillOccurrence(1, '2026-13'))
})

test('mock: pausing keeps earlier overdue bills; resuming restores due dates on or after the resume date', async () => {
  const source = createMockSource()
  const ids = async () => dueBills(await source.loadBills(signal())).map((d) => `${d.bill.name}@${d.occurrence.dueDate}`)
  // Today is 2026-10-25: Internet's Oct 20 occurrence is overdue and Nov 20 is upcoming.
  await source.setBillPaused(1, true)
  let due = await ids()
  assert.ok(due.includes('Internet@2026-10-20'), 'earlier overdue survives a pause')
  assert.ok(!due.includes('Internet@2026-11-20'), 'dates in the pause period are suppressed')
  await source.setBillPaused(1, false)
  due = await ids()
  assert.ok(due.includes('Internet@2026-10-20') && due.includes('Internet@2026-11-20'))
  // Electricity (due the 28th, on/after the resume date) is due again in the same month after pause + resume.
  await source.setBillPaused(2, true)
  assert.ok(!(await ids()).includes('Electricity@2026-10-28'))
  await source.setBillPaused(2, false)
  assert.ok((await ids()).includes('Electricity@2026-10-28'), 'same-month resume when due date is on/after resume')
})

test('dueBills keeps occurrences whose schedule is paused', () => {
  const bill = { id: 1, name: 'Power', dueDay: 12, categoryId: 7, estimatedAmount: null, accountId: null, paused: true }
  const due = dueBills({ today: '2026-10-25', schedules: [bill], occurrences: [{ billId: 1, month: '2026-10', dueDate: '2026-10-12' }, { billId: 9, month: '2026-10', dueDate: '2026-10-13' }] })
  assert.equal(due.length, 1)
  assert.equal(due[0].bill.paused, true)
})
