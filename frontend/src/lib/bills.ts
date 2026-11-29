import { parseAmount, type EntryValues } from './entryForm.ts'
import { amountText } from './money.ts'
import type { Bill, BillOccurrence, BillValues, BillsSnapshot, Category, LedgerSnapshot } from '../types.ts'

/*
 * Rules for Upcoming Bills, kept free of React so they can be tested. The server decides which occurrences
 * exist (and which are overdue); the browser only labels them and sorts earliest first.
 */

export const MAX_BILL_NAME = 60

export type BillErrors = Partial<Record<'name' | 'dueDay' | 'category' | 'estimate', string>>

export const emptyBillValues = (): BillValues => ({ name: '', dueDay: '', categoryId: null, estimatedAmount: '', accountId: null })

export function billToValues(bill: Bill): BillValues {
  return {
    name: bill.name,
    dueDay: String(bill.dueDay),
    categoryId: bill.categoryId,
    estimatedAmount: bill.estimatedAmount === null ? '' : amountText(bill.estimatedAmount),
    accountId: bill.accountId,
  }
}

/** Expense categories a bill may use: not archived, unless the bill already has it. */
export function billCategories(categories: Category[], keepId: number | null): Category[] {
  return categories.filter((c) => c.type === 'expense' && (!c.archived || c.id === keepId))
}

export function validateBill(values: BillValues, categories: Category[]): BillErrors {
  const errors: BillErrors = {}
  const name = values.name.trim()
  if (name === '') errors.name = 'Enter a bill name.'
  else if (name.length > MAX_BILL_NAME) errors.name = `Keep the name under ${MAX_BILL_NAME + 1} characters.`
  const day = values.dueDay.trim()
  if (!/^\d{1,2}$/.test(day) || Number(day) < 1 || Number(day) > 31) errors.dueDay = 'Enter a due day from 1 to 31.'
  const category = categories.find((c) => c.id === values.categoryId)
  if (!category || category.type !== 'expense') errors.category = 'Choose an expense category.'
  if (values.estimatedAmount.trim() !== '') {
    const amount = parseAmount(values.estimatedAmount)
    if (!amount.ok) errors.estimate = amount.error
  }
  return errors
}

/** "2026-10-28" -> days from `today` (negative when overdue). Calendar arithmetic in UTC avoids daylight-saving drift. */
export function daysUntil(date: string, today: string): number {
  const ms = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))
  return Math.round((ms(date) - ms(today)) / 86_400_000)
}

export type DueKind = 'overdue' | 'today' | 'upcoming'

export function dueStatus(occurrence: BillOccurrence, today: string): { kind: DueKind; days: number } {
  const days = daysUntil(occurrence.dueDate, today)
  return { kind: days < 0 ? 'overdue' : days === 0 ? 'today' : 'upcoming', days }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function dueText(occurrence: BillOccurrence, today: string): string {
  const { kind, days } = dueStatus(occurrence, today)
  if (kind === 'today') return 'Due today'
  if (kind === 'overdue') return `Overdue by ${plural(-days, 'day')}`
  return days === 1 ? 'Due tomorrow' : `Due in ${plural(days, 'day')}`
}

export interface DueBill {
  bill: Bill
  occurrence: BillOccurrence
}

/** Occurrences joined to their schedules, earliest due first (ties by name). Occurrences of unknown schedules are dropped; the server already omits paused periods, so paused schedules keep earlier overdue ones. */
export function dueBills(snapshot: BillsSnapshot): DueBill[] {
  const byId = new Map(snapshot.schedules.map((bill) => [bill.id, bill]))
  const list: DueBill[] = []
  for (const occurrence of snapshot.occurrences) {
    const bill = byId.get(occurrence.billId)
    if (bill) list.push({ bill, occurrence })
  }
  return list.sort((a, b) => a.occurrence.dueDate.localeCompare(b.occurrence.dueDate) || a.bill.name.localeCompare(b.bill.name))
}

/**
 * Quick Add values for confirming an occurrence: the estimate, default account and category are only starting
 * points. An archived or removed category is left empty so the person must choose another one (`replaceCategory`).
 */
export function payValues(
  { bill }: DueBill,
  snapshot: LedgerSnapshot,
  today: string,
  base: EntryValues,
): { values: EntryValues; replaceCategory: boolean } {
  const category = snapshot.categories.find((c) => c.id === bill.categoryId)
  const usable = category !== undefined && category.type === 'expense' && !category.archived
  const account = bill.accountId !== null && snapshot.accounts.some((a) => a.id === bill.accountId) ? bill.accountId : base.accountId
  return {
    replaceCategory: !usable,
    values: {
      ...base,
      kind: 'expense',
      amount: bill.estimatedAmount === null ? '' : amountText(bill.estimatedAmount),
      accountId: account,
      categoryId: usable ? bill.categoryId : null,
      date: today, // the person confirms the actual payment date
      note: bill.name,
      ...(usable && 'envelope' in base ? { envelope: category.defaultEnvelope ?? null } : {}),
    },
  }
}

/** The occurrence key sent to the API: `/bills/{id}/occurrences/{month}`. */
/** Stable list key for an occurrence. */
export const occurrenceKey = (o: BillOccurrence) => `${o.billId}:${o.month}`

/** A due day beyond a short month's end falls on its last day. Used by the mock. */
export function dueDateFor(month: string, dueDay: number): string {
  const year = Number(month.slice(0, 4))
  const m = Number(month.slice(5, 7))
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate()
  return `${month}-${String(Math.min(dueDay, last)).padStart(2, '0')}`
}

export function addDays(date: string, days: number): string {
  const d = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)) + days))
  return d.toISOString().slice(0, 10)
}

export const BILL_WINDOW_DAYS = 30
