import { ApiError } from './dataSource.ts'
import { parseAccountMoney, type AccountValues } from './lib/accountForm.ts'
import { isValidDate, parseAmount, type EntryValues } from './lib/entryForm.ts'
import { isMoney, MAX_MONEY_CENTAVOS, amountText } from './lib/money.ts'
import type {
  Bill,
  BillOccurrence,
  BillValues,
  BillsSnapshot,
  AccountInfo,
  AccountsSnapshot,
  AnalyticsReport,
  ActivityItem,
  CardStatus,
  Category,
  Centavos,
  FinancialSummary,
  KakeiboEnvelope,
  KakeiboEnvelopeReport,
  KakeiboMonth,
  KakeiboPlan,
  KakeiboPlanStatus,
  KakeiboPlanValues,
  KakeiboReview,
  KakeiboReviewValues,
  KakeiboSnapshot,
  KakeiboWeek,
  KakeiboWeekNotes,
  LiquidAccountType,
} from './types.ts'
import { ENVELOPES, PLAN_MONEY_FIELDS, isMonday, parsePlanAmount, parseSavedDeclared } from './lib/kakeibo.ts'
import { isCategoryColorKey } from './lib/categoryColors.ts'
import { isCategoryIconKey } from './lib/categoryIconRegistry.ts'

export type WireMoney = string
export type WireAccountType = AccountInfo['type']

export interface WireLiquidAccount {
  id: number
  name: string
  type: LiquidAccountType
  balance: WireMoney
}

export interface WireCardAccount {
  id: number
  name: string
  type: 'credit_card'
  credit_limit: WireMoney
  outstanding_signed_debt: WireMoney
  available_credit: WireMoney
  owed: WireMoney
  credit: WireMoney
}

export type WireAccount = WireLiquidAccount | WireCardAccount

export interface WireCategory {
  id: number
  name: string
  type: Category['type']
  /** ADR-021. Absent from a server that predates Kakeibo. */
  default_kakeibo_envelope?: KakeiboEnvelope | null
  is_archived?: boolean
  /** Nullable and absent from older servers. Unknown values safely resolve to no icon. */
  icon_key?: string | null
  /** ADR-026. Nullable and absent from older servers. Unknown values safely resolve to the neutral color. */
  color_key?: string | null
  /** ADR-026. All-time count of transactions using the category; absent from older servers. */
  usage_count?: number
}

export interface WireTransaction {
  id: number
  account_id: number
  category_id: number
  amount: WireMoney
  transaction_date: string
  note: string | null
  /** ADR-021. Absent from a server that predates Kakeibo. */
  kakeibo_envelope?: KakeiboEnvelope | null
  created_at: string
}

export interface WirePayment {
  id: number
  source_account_id: number
  card_account_id: number
  amount: WireMoney
  payment_date: string
  note: string | null
  created_at: string
}

export interface WireTransfer {
  id: number
  source_account_id: number
  destination_account_id: number
  amount: WireMoney
  transfer_date: string
  note: string | null
  created_at: string
}

export interface WireSummary {
  month: string
  liquid_balance: WireMoney
  outstanding_debt: WireMoney
  card_credit: WireMoney
  net_position: WireMoney
  month_income: WireMoney
  month_expenses: WireMoney
}

export interface WireEntryInput {
  account_id: number
  category_id: number
  amount: WireMoney
  transaction_date: string
  note: string | null
  /** ADR-021, expenses only. Left out for income and for a server that predates Kakeibo; null is "not classified". */
  kakeibo_envelope?: KakeiboEnvelope | null
}

export interface WireKakeiboPlanInput {
  planned_income: WireMoney
  allocated_starting_funds: WireMoney
  savings_target: WireMoney
  prior_period_debt_reserve: WireMoney
  needs_limit: WireMoney
  wants_limit: WireMoney
  culture_limit: WireMoney
  unexpected_limit: WireMoney
  monthly_intention: string | null
}

export interface WirePaymentInput {
  source_account_id: number
  card_account_id: number
  amount: WireMoney
  payment_date: string
  note: string | null
}

export interface WireTransferInput {
  source_account_id: number
  destination_account_id: number
  amount: WireMoney
  transfer_date: string
  note: string | null
}

export interface WireAccountInput {
  name: string
  type: WireAccountType
  opening_balance: WireMoney
  opening_debt: WireMoney
  credit_limit: WireMoney | null
  /** ADR-020. Sent only to a server that returns the field; an older API refuses unknown fields. */
  card_product_id?: string | null
}

export interface WireAccountUpdateInput {
  name: string
  type: WireAccountType
  current_balance: WireMoney
  current_debt: WireMoney
  credit_limit: WireMoney | null
  /** ADR-020. Omitted keeps the stored card; null clears it. */
  card_product_id?: string | null
}

export interface WireEditableAccount extends WireAccountUpdateInput {
  id: number
}

export interface WireError {
  error: { code: string; message: string; field?: string }
}

const contractError = (what: string): ApiError => new ApiError(500, 'contract_error', `The server returned invalid ${what}.`)

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw contractError(what)
  return value as Record<string, unknown>
}

function string(value: unknown, what: string): string {
  if (typeof value !== 'string') throw contractError(what)
  return value
}

function nullableString(value: unknown, what: string): string | null {
  if (value === null) return null
  return string(value, what)
}

function id(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw contractError(what)
  return value
}

/** Parse a decimal string using integer arithmetic. API money never passes through a JS float. */
export function toCentavos(value: unknown, what = 'money value'): Centavos {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d*)\.\d{2}$/.test(value)) throw contractError(what)
  const negative = value.startsWith('-')
  const digits = negative ? value.slice(1) : value
  const [whole, fraction] = digits.split('.')
  const amount = BigInt(whole) * 100n + BigInt(fraction)
  const signed = negative ? -amount : amount
  if (signed < -BigInt(MAX_MONEY_CENTAVOS) || signed > BigInt(MAX_MONEY_CENTAVOS)) throw contractError(what)
  const result = Number(signed)
  if (!isMoney(result)) throw contractError(what)
  return result
}

function calendarDate(value: unknown, what: string): string {
  const date = string(value, what)
  if (!isValidDate(date)) throw contractError(what)
  return date
}

const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/

function createdAt(value: unknown): string {
  const timestamp = string(value, 'timestamp')
  const match = TIMESTAMP.exec(timestamp)
  if (!match || !isValidDate(match[1]) || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59 || !Number.isFinite(Date.parse(timestamp))) throw contractError('timestamp')
  if (match[6] && (Number(match[7]) > 23 || Number(match[8]) > 59)) throw contractError('timestamp')
  return timestamp
}

const isEnvelope = (value: unknown): value is KakeiboEnvelope => typeof value === 'string' && (ENVELOPES as readonly string[]).includes(value)

/** A nullable envelope field: undefined when an older server leaves it out. */
function envelopeField(row: Record<string, unknown>, field: string, what: string): KakeiboEnvelope | null | undefined {
  if (!(field in row)) return undefined
  const value = row[field]
  if (value === null) return null
  if (isEnvelope(value)) return value
  throw contractError(what)
}

function parseCategory(value: unknown): Category {
  const row = record(value, 'category')
  const type = row.type
  if (type !== 'income' && type !== 'expense') throw contractError('category')
  const name = string(row.name, 'category')
  if (!name.trim()) throw contractError('category')
  const defaultEnvelope = envelopeField(row, 'default_kakeibo_envelope', 'category envelope')
  if (type === 'income' && defaultEnvelope) throw contractError('category envelope') // only expense categories may suggest one
  if (row.is_archived !== undefined && typeof row.is_archived !== 'boolean') throw contractError('category archive status')
  if (row.icon_key !== undefined && row.icon_key !== null && typeof row.icon_key !== 'string') throw contractError('category icon')
  const iconKey = isCategoryIconKey(row.icon_key) ? row.icon_key : null
  if (row.color_key !== undefined && row.color_key !== null && typeof row.color_key !== 'string') throw contractError('category color')
  const colorKey = isCategoryColorKey(row.color_key) ? row.color_key : null
  if (row.usage_count !== undefined && (typeof row.usage_count !== 'number' || !Number.isSafeInteger(row.usage_count) || row.usage_count < 0)) throw contractError('category usage')
  return {
    id: id(row.id, 'category'), name, type,
    ...(defaultEnvelope === undefined ? {} : { defaultEnvelope }),
    ...(row.is_archived === undefined ? {} : { archived: row.is_archived === true }),
    ...(row.icon_key === undefined ? {} : { iconKey }),
    ...(row.color_key === undefined ? {} : { colorKey }),
    ...(row.usage_count === undefined ? {} : { usageCount: row.usage_count }),
  }
}

const CARD_PRODUCT_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** ADR-020: undefined when an older server leaves the field out, null for no card, otherwise a card ID. */
function cardProductId(row: Record<string, unknown>): { cardProductId?: string | null } {
  if (!('card_product_id' in row)) return {}
  const value = row.card_product_id
  if (value === null) return { cardProductId: null }
  if (typeof value === 'string' && value.length <= 64 && CARD_PRODUCT_ID.test(value)) return { cardProductId: value }
  throw contractError('card choice')
}

/** Validate and convert a JSON account row into the view model used by the screens. */
export function fromWireAccount(value: unknown): { account: AccountInfo; liquid?: AccountsSnapshot['liquid'][number]; card?: CardStatus } {
  const row = record(value, 'account')
  const accountId = id(row.id, 'account')
  const name = string(row.name, 'account')
  if (!name.trim()) throw contractError('account')
  const type = row.type
  if (type === 'cash' || type === 'bank' || type === 'ewallet') {
    const account: AccountInfo & { type: LiquidAccountType } = { id: accountId, name, type, ...cardProductId(row) }
    return { account, liquid: { account, balance: toCentavos(row.balance, 'account balance') } }
  }
  if (type !== 'credit_card') throw contractError('account')

  const creditLimit = toCentavos(row.credit_limit, 'credit limit')
  const signedDebt = toCentavos(row.outstanding_signed_debt, 'card debt')
  const availableCredit = toCentavos(row.available_credit, 'available credit')
  const owed = toCentavos(row.owed, 'card amount owed')
  const credit = toCentavos(row.credit, 'card credit')
  if (creditLimit < 0 || owed < 0 || credit < 0 || availableCredit !== creditLimit - signedDebt || owed !== Math.max(signedDebt, 0) || credit !== Math.max(-signedDebt, 0)) {
    throw contractError('credit-card figures')
  }
  const account: AccountInfo = { id: accountId, name, type, ...cardProductId(row) }
  const card: CardStatus = { account, creditLimit, signedDebt, availableCredit, owed, credit }
  return { account, card }
}

const TYPE_ORDER: Record<WireAccountType, number> = { cash: 0, bank: 1, ewallet: 2, credit_card: 3 }

export function fromWireAccounts(value: unknown): AccountsSnapshot {
  if (!Array.isArray(value)) throw contractError('accounts')
  const rows = value.map(fromWireAccount)
  const accounts = rows.map((item) => item.account).sort((a, b) => a.id - b.id)
  const liquid = rows.flatMap((item) => item.liquid ? [item.liquid] : []).sort((a, b) => TYPE_ORDER[a.account.type] - TYPE_ORDER[b.account.type] || a.account.id - b.account.id)
  const cards = rows.flatMap((item) => item.card ? [item.card] : []).sort((a, b) => a.account.id - b.account.id)
  if (new Set(accounts.map((account) => account.id)).size !== accounts.length) throw contractError('accounts')
  return { accounts, liquid, cards }
}

/** Read server-calculated current amounts for the edit form. */
export function fromWireEditableAccount(value: unknown, expectedId: number): AccountValues {
  const row = record(value, 'editable account')
  if (id(row.id, 'editable account') !== expectedId) throw contractError('editable account')
  const name = string(row.name, 'editable account name')
  if (!name.trim()) throw contractError('editable account name')
  const type = row.type
  if (type !== 'cash' && type !== 'bank' && type !== 'ewallet' && type !== 'credit_card') throw contractError('editable account type')
  const currentBalance = toCentavos(row.current_balance, 'current balance')
  const currentDebt = toCentavos(row.current_debt, 'current debt')
  const creditLimit = row.credit_limit === null ? null : toCentavos(row.credit_limit, 'credit limit')
  if (type === 'credit_card') {
    if (currentBalance !== 0 || creditLimit === null || creditLimit <= 0) throw contractError('editable credit card')
  } else if (currentDebt !== 0 || creditLimit !== null) {
    throw contractError('editable liquid account')
  }
  return {
    type,
    name,
    balance: amountText(currentBalance),
    limit: creditLimit === null ? '' : amountText(creditLimit),
    owed: amountText(currentDebt),
  }
}

export function fromWireCategories(value: unknown): Category[] {
  if (!Array.isArray(value)) throw contractError('categories')
  const categories = value.map(parseCategory)
  if (new Set(categories.map((category) => category.id)).size !== categories.length) throw contractError('categories')
  return categories
}

export function fromWireSummary(value: unknown, expectedMonth: string): FinancialSummary {
  const row = record(value, 'summary')
  if (row.month !== expectedMonth) throw contractError('summary month')
  return {
    liquidBalance: toCentavos(row.liquid_balance, 'liquid balance'),
    outstandingDebt: toCentavos(row.outstanding_debt, 'outstanding debt'),
    cardCredit: toCentavos(row.card_credit, 'card credit'),
    netPosition: toCentavos(row.net_position, 'net position'),
    monthIncome: toCentavos(row.month_income, 'monthly income'),
    monthExpenses: toCentavos(row.month_expenses, 'monthly expenses'),
  }
}

export function fromWireAnalytics(value: unknown, expected: { startDate: string; endDate: string; accountId: number | null; detail?: boolean }): AnalyticsReport {
  const row = record(value, 'analytics report')
  if (row.start_date !== expected.startDate || row.end_date !== expected.endDate || row.account_id !== expected.accountId) throw contractError('analytics filters')
  const totals = (value: unknown, what: string) => {
    const item = record(value, what)
    return { income: toCentavos(item.income, `${what} income`), expenses: toCentavos(item.expenses, `${what} expenses`), netCashFlow: toCentavos(item.net_cash_flow, `${what} net cash flow`) }
  }
  const previousTotals = row.previous_totals === null ? null : totals(row.previous_totals, 'previous analytics totals')
  if (!Array.isArray(row.months) || !Array.isArray(row.categories) || !Array.isArray(row.kakeibo)) throw contractError('analytics rows')
  const months = row.months.map((value) => {
    const item = record(value, 'analytics month')
    const month = string(item.month, 'analytics month')
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw contractError('analytics month')
    const percent = item.expense_to_income_percent
    if (percent !== null && (typeof percent !== 'string' || !/^\d+\.\d$/.test(percent))) throw contractError('analytics expense ratio')
    if (typeof item.complete !== 'boolean') throw contractError('analytics month completeness')
    return {
      month, income: toCentavos(item.income, 'analytics income'), expenses: toCentavos(item.expenses, 'analytics expenses'),
      surplus: toCentavos(item.surplus, 'analytics surplus'), expenseToIncomePercent: percent as string | null, complete: item.complete,
    }
  })
  const categories = row.categories.map((value) => {
    const item = record(value, 'analytics category')
    if (typeof item.archived !== 'boolean') throw contractError('analytics category archive status')
    if (item.icon_key !== null && item.icon_key !== undefined && typeof item.icon_key !== 'string') throw contractError('analytics category icon')
    if (item.color_key !== null && item.color_key !== undefined && typeof item.color_key !== 'string') throw contractError('analytics category color')
    return {
      id: id(item.id, 'analytics category'), name: string(item.name, 'analytics category name'),
      iconKey: isCategoryIconKey(item.icon_key) ? item.icon_key : null, colorKey: isCategoryColorKey(item.color_key) ? item.color_key : null, archived: item.archived,
      expenses: toCentavos(item.expenses, 'analytics category expenses'),
    }
  })
  const envelopes = ['needs', 'wants', 'culture', 'unexpected'] as const
  const kakeiboTotalRow = record(row.kakeibo_totals, 'analytics Kakeibo totals')
  const kakeiboTotals = Object.fromEntries([...envelopes, 'unclassified' as const].map((key) => [key, toCentavos(kakeiboTotalRow[key], 'analytics Kakeibo total')])) as AnalyticsReport['kakeiboTotals']
  const kakeibo = row.kakeibo.map((value) => {
    const item = record(value, 'analytics Kakeibo month')
    const month = string(item.month, 'analytics Kakeibo month')
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw contractError('analytics Kakeibo month')
    const status = item.plan_status
    if (status !== 'saved' && status !== 'not_saved' && status !== 'legacy_unknown') throw contractError('analytics Kakeibo plan status')
    const actualRow = record(item.actuals, 'analytics Kakeibo actuals')
    const actuals = Object.fromEntries(envelopes.map((key) => [key, toCentavos(actualRow[key], 'analytics envelope actual')])) as Record<KakeiboEnvelope, Centavos>
    let limits: Record<KakeiboEnvelope, Centavos> | null = null
    if (item.limits !== null) {
      const limitRow = record(item.limits, 'analytics Kakeibo limits')
      limits = Object.fromEntries(envelopes.map((key) => [key, toCentavos(limitRow[key], 'analytics envelope limit')])) as Record<KakeiboEnvelope, Centavos>
    }
    if ((status === 'saved') !== (limits !== null)) throw contractError('analytics Kakeibo limits')
    return { month, planStatus: status as KakeiboPlanStatus, limits, actuals, unclassified: toCentavos(item.unclassified, 'analytics unclassified expenses') }
  })
  const report: AnalyticsReport = { startDate: expected.startDate, endDate: expected.endDate, accountId: expected.accountId, totals: totals(row.totals, 'analytics totals'), previousTotals, months, categories, kakeiboTotals, kakeibo }
  if (expected.detail) Object.assign(report, parseAnalyticsDetail(row, expected))
  return report
}

/** The day-level sections of an analysis range. Every date from start to end must be present, in order, once. */
function parseAnalyticsDetail(row: Record<string, unknown>, expected: { startDate: string; endDate: string }): Pick<AnalyticsReport, 'daily' | 'weekdays' | 'insights'> {
  if (!Array.isArray(row.daily) || !Array.isArray(row.weekdays)) throw contractError('analytics detail')
  const daily = row.daily.map((value) => {
    const item = record(value, 'analytics day')
    const amount = (key: string) => toCentavos(item[key], `analytics day ${key}`)
    return {
      date: calendarDate(item.date, 'analytics day'), expenses: amount('expenses'), needs: amount('needs'), wants: amount('wants'),
      culture: amount('culture'), unexpected: amount('unexpected'), unclassified: amount('unclassified'),
    }
  })
  const first = daily[0]
  const last = daily[daily.length - 1]
  if (!first || !last || first.date !== expected.startDate || last.date !== expected.endDate) throw contractError('analytics days')
  for (let i = 1; i < daily.length; i += 1) {
    if (Date.parse(`${daily[i]!.date}T00:00:00Z`) - Date.parse(`${daily[i - 1]!.date}T00:00:00Z`) !== 86_400_000) throw contractError('analytics days') // no gaps, no repeats
  }
  for (const day of daily) {
    if (day.needs + day.wants + day.culture + day.unexpected + day.unclassified !== day.expenses) throw contractError('analytics day envelopes') // unclassified is spending too
  }
  const weekdays = row.weekdays.map((value) => {
    const item = record(value, 'analytics weekday')
    const weekday = item.weekday
    const occurrences = item.occurrences
    if (typeof weekday !== 'number' || !Number.isInteger(weekday) || weekday < 1 || weekday > 7) throw contractError('analytics weekday')
    if (typeof occurrences !== 'number' || !Number.isInteger(occurrences) || occurrences < 0) throw contractError('analytics weekday occurrences')
    return { weekday, total: toCentavos(item.total, 'analytics weekday total'), occurrences, average: toCentavos(item.average, 'analytics weekday average') }
  })
  if (weekdays.length !== 7 || weekdays.some((day, index) => day.weekday !== index + 1)) throw contractError('analytics weekdays')
  const insights = record(row.insights, 'analytics insights')
  const count = (key: string) => {
    const n = insights[key]
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw contractError(`analytics insight ${key}`)
    return n
  }
  let highestDay: { date: string; expenses: Centavos } | null = null
  if (insights.highest_day !== null) {
    const item = record(insights.highest_day, 'analytics highest day')
    highestDay = { date: calendarDate(item.date, 'analytics highest day'), expenses: toCentavos(item.expenses, 'analytics highest day expenses') }
  }
  return {
    daily, weekdays,
    insights: {
      days: count('days'), averageDailySpending: toCentavos(insights.average_daily_spending, 'analytics average daily spending'),
      expenseTransactions: count('expense_transactions'), highestDay, zeroSpendDays: count('zero_spend_days'),
    },
  }
}

export function fromWireTransaction(value: unknown, accounts: AccountInfo[], categories: Category[]): ActivityItem {
  const row = record(value, 'transaction')
  const accountId = id(row.account_id, 'transaction')
  const categoryId = id(row.category_id, 'transaction')
  const account = accounts.find((item) => item.id === accountId)
  const category = categories.find((item) => item.id === categoryId)
  if (!account || !category || (account.type === 'credit_card' && category.type !== 'expense')) throw contractError('transaction references')
  const amount = toCentavos(row.amount, 'transaction amount')
  if (amount <= 0) throw contractError('transaction amount')
  const date = calendarDate(row.transaction_date, 'transaction date')
  const note = nullableString(row.note, 'transaction note')
  if (note !== null && note.length > 120) throw contractError('transaction note')
  const timestamp = createdAt(row.created_at)
  const transactionId = id(row.id, 'transaction')
  const envelope = envelopeField(row, 'kakeibo_envelope', 'transaction envelope')
  if (category.type === 'income' && envelope) throw contractError('transaction envelope') // income is never classified
  return {
    key: `t-${transactionId}`,
    kind: category.type,
    id: transactionId,
    date,
    amount,
    title: note ?? category.name,
    categoryName: category.name,
    categoryIconKey: category.iconKey ?? null,
    categoryColorKey: category.colorKey ?? null,
    accountName: account.name,
    accountType: account.type,
    cardName: null,
    destinationAccountName: null,
    entry: {
      kind: category.type, amount: amountText(amount), accountId, cardId: null, destinationAccountId: null, categoryId, date, note: note ?? '',
      ...(envelope === undefined ? {} : { envelope }),
    },
    createdAt: timestamp,
  }
}

export function fromWirePayment(value: unknown, accounts: AccountInfo[]): ActivityItem {
  const row = record(value, 'card payment')
  const sourceId = id(row.source_account_id, 'card payment')
  const cardId = id(row.card_account_id, 'card payment')
  const source = accounts.find((item) => item.id === sourceId)
  const card = accounts.find((item) => item.id === cardId)
  if (!source || !card || source.type === 'credit_card' || card.type !== 'credit_card' || sourceId === cardId) throw contractError('card payment references')
  const amount = toCentavos(row.amount, 'payment amount')
  if (amount <= 0) throw contractError('payment amount')
  const date = calendarDate(row.payment_date, 'payment date')
  const note = nullableString(row.note, 'payment note')
  if (note !== null && note.length > 120) throw contractError('payment note')
  const timestamp = createdAt(row.created_at)
  const paymentId = id(row.id, 'card payment')
  return {
    key: `p-${paymentId}`,
    kind: 'payment',
    id: paymentId,
    date,
    amount,
    title: note ?? 'Card payment',
    categoryName: null,
    accountName: source.name,
    accountType: source.type,
    cardName: card.name,
    destinationAccountName: null,
    entry: { kind: 'payment', amount: amountText(amount), accountId: sourceId, cardId, destinationAccountId: null, categoryId: null, date, note: note ?? '' },
    createdAt: timestamp,
  }
}

export function fromWireTransfer(value: unknown, accounts: AccountInfo[]): ActivityItem {
  const row = record(value, 'account transfer')
  const sourceId = id(row.source_account_id, 'account transfer')
  const destinationId = id(row.destination_account_id, 'account transfer')
  const source = accounts.find((item) => item.id === sourceId)
  const destination = accounts.find((item) => item.id === destinationId)
  if (!source || !destination || source.type === 'credit_card' || destination.type === 'credit_card' || sourceId === destinationId) throw contractError('account transfer references')
  const amount = toCentavos(row.amount, 'transfer amount')
  if (amount <= 0) throw contractError('transfer amount')
  const date = calendarDate(row.transfer_date, 'transfer date')
  const note = nullableString(row.note, 'transfer note')
  if (note !== null && note.length > 120) throw contractError('transfer note')
  const timestamp = createdAt(row.created_at)
  const transferId = id(row.id, 'account transfer')
  return {
    key: `x-${transferId}`,
    kind: 'transfer',
    id: transferId,
    date,
    amount,
    title: note ?? 'Account transfer',
    categoryName: null,
    accountName: source.name,
    accountType: source.type,
    cardName: null,
    destinationAccountName: destination.name,
    entry: { kind: 'transfer', amount: amountText(amount), accountId: sourceId, cardId: null, destinationAccountId: destinationId, categoryId: null, date, note: note ?? '' },
    createdAt: timestamp,
  }
}

/** Convert validated form input to the transaction or payment request shape. */
export function toWireEntryInput(values: EntryValues): WireEntryInput | WirePaymentInput | WireTransferInput {
  const parsedAmount = parseAmount(values.amount)
  if (!parsedAmount.ok) throw new Error('The entry amount must be validated before it is sent.')
  const amount = amountText(parsedAmount.centavos)
  if (!isValidDate(values.date) || values.accountId === null) throw new Error('The entry must be validated before it is sent.')
  const note = values.note.trim() || null
  if (values.kind === 'payment') {
    if (values.cardId === null) throw new Error('The payment must be validated before it is sent.')
    return { source_account_id: values.accountId, card_account_id: values.cardId, amount, payment_date: values.date, note }
  }
  if (values.kind === 'transfer') {
    if (values.destinationAccountId === null || values.destinationAccountId === values.accountId) throw new Error('The transfer must be validated before it is sent.')
    return { source_account_id: values.accountId, destination_account_id: values.destinationAccountId, amount, transfer_date: values.date, note }
  }
  if (values.categoryId === null) throw new Error('The entry must be validated before it is sent.')
  const base: WireEntryInput = { account_id: values.accountId, category_id: values.categoryId, amount, transaction_date: values.date, note }
  // Only an expense carries an envelope. Leaving the field out of an update keeps the stored one (ADR-021).
  return values.kind === 'expense' && values.envelope !== undefined ? { ...base, kakeibo_envelope: values.envelope } : base
}

/* ---------- Kakeibo (ADR-021) ---------- */

function nullableMoney(value: unknown, what: string): Centavos | null {
  return value === null ? null : toCentavos(value, what)
}

/** The stored plan inside a month response; `month` is "YYYY-MM" and the server's plan month is its first day. */
export function fromWireKakeiboPlan(value: unknown, month: string): KakeiboPlan | null {
  if (value === null) return null
  const row = record(value, 'Kakeibo plan')
  if (row.month !== `${month}-01`) throw contractError('Kakeibo plan month')
  const money = (field: string) => {
    const centavos = toCentavos(row[field], 'Kakeibo plan amount')
    if (centavos < 0) throw contractError('Kakeibo plan amount')
    return centavos
  }
  const intention = row.monthly_intention === undefined ? null : nullableString(row.monthly_intention, 'monthly intention')
  return {
    month,
    plannedIncome: money('planned_income'),
    allocatedStartingFunds: money('allocated_starting_funds'),
    savingsTarget: money('savings_target'),
    priorPeriodDebtReserve: money('prior_period_debt_reserve'),
    limits: { needs: money('needs_limit'), wants: money('wants_limit'), culture: money('culture_limit'), unexpected: money('unexpected_limit') },
    monthlyIntention: intention,
  }
}

function envelopeReport(value: unknown, planned: boolean): KakeiboEnvelopeReport {
  const row = record(value, 'Kakeibo envelope')
  const spent = toCentavos(row.actual_spent, 'envelope spending')
  const limit = nullableMoney(row.limit, 'envelope limit')
  const remaining = nullableMoney(row.remaining, 'envelope remaining')
  // A planned month has a limit and a remainder for every envelope; a month with no plan has neither.
  if (spent < 0 || (planned ? limit === null || remaining === null || limit < 0 || remaining !== limit - spent : limit !== null || remaining !== null)) {
    throw contractError('Kakeibo envelope figures')
  }
  return { limit, spent, remaining }
}

/** GET (or PUT) /api/kakeibo/months/{month}[/report]: the plan and the month's ledger actuals, as the server worked them out. */
export function fromWireKakeiboMonth(value: unknown, expectedMonth: string): KakeiboMonth {
  const row = record(value, 'Kakeibo month')
  if (row.month !== expectedMonth) throw contractError('Kakeibo month')
  const plan = fromWireKakeiboPlan(row.plan ?? null, expectedMonth)
  const planStatus = row.plan_status === undefined
    // An older API cannot distinguish a zero plan from a review-only row.
    ? (plan === null ? 'not_saved' : 'legacy_unknown')
    : row.plan_status
  if (!['saved', 'not_saved', 'legacy_unknown'].includes(String(planStatus))) throw contractError('Kakeibo plan status')
  if ((planStatus === 'saved' && plan === null) || (planStatus === 'not_saved' && plan !== null) || (planStatus === 'legacy_unknown' && plan === null)) {
    throw contractError('Kakeibo plan status')
  }
  const wireEnvelopes = record(row.envelopes, 'Kakeibo envelopes')
  const envelopes = Object.fromEntries(ENVELOPES.map((envelope) => [envelope, envelopeReport(wireEnvelopes[envelope], plan !== null)])) as Record<KakeiboEnvelope, KakeiboEnvelopeReport>
  const availableToAllocate = nullableMoney(row.available_to_allocate, 'available to allocate')
  const unallocated = nullableMoney(row.unallocated, 'unallocated amount')
  if ((plan === null) !== (availableToAllocate === null) || (plan === null) !== (unallocated === null)) throw contractError('Kakeibo plan figures')
  const actualIncome = toCentavos(row.actual_income, 'actual income')
  const unclassifiedExpenses = toCentavos(row.unclassified_expenses, 'unclassified expenses')
  const totalExpenses = toCentavos(row.total_expenses, 'total expenses')
  if (actualIncome < 0 || unclassifiedExpenses < 0 || totalExpenses < unclassifiedExpenses) throw contractError('Kakeibo actuals')
  const reviewSource = row.review === undefined ? row.plan : row.review
  const review = reviewSource === null ? null : fromWireKakeiboReview(reviewSource)
  const changed = row.actuals_changed_since_review ?? false
  if (typeof changed !== 'boolean' || (changed && !review)) throw contractError('Kakeibo review status')
  return { month: expectedMonth, planStatus: planStatus as KakeiboMonth['planStatus'], plan, actualIncome, availableToAllocate, unallocated, envelopes, unclassifiedExpenses, totalExpenses, review, actualsChangedSinceReview: changed }
}

function reviewText(value: unknown, what: string): string | null {
  if (value === undefined) return null
  const text = nullableString(value, what)
  if (text !== null && text.length > 1000) throw contractError(what)
  return text
}

/** The totals stored with a review: decimal strings, never negative. */
function fromWireSnapshot(value: unknown): KakeiboSnapshot | null {
  if (value === null || value === undefined) return null
  const row = record(value, 'review snapshot')
  const money = (v: unknown) => {
    const centavos = toCentavos(v, 'review snapshot amount')
    if (centavos < 0) throw contractError('review snapshot amount')
    return centavos
  }
  const envelopes = record(row.envelopes, 'review snapshot envelopes')
  return {
    actualIncome: money(row.actual_income),
    totalExpenses: money(row.total_expenses),
    unclassified: money(row.unclassified),
    envelopes: { needs: money(envelopes.needs), wants: money(envelopes.wants), culture: money(envelopes.culture), unexpected: money(envelopes.unexpected) },
  }
}

/** The month-end reflection inside a plan row; null until one has been saved (`reviewed_at` is null). */
function fromWireKakeiboReview(value: unknown): KakeiboReview | null {
  const row = record(value, 'Kakeibo plan')
  if (row.reviewed_at === null || row.reviewed_at === undefined) return null
  const saved = row.actual_saved_declared === null || row.actual_saved_declared === undefined ? null : toCentavos(row.actual_saved_declared, 'declared savings')
  if (saved !== null && saved < 0) throw contractError('declared savings')
  return {
    savedDeclared: saved,
    available: reviewText(row.review_available, 'review answer'),
    savings: reviewText(row.review_savings, 'review answer'),
    change: reviewText(row.review_change, 'review answer'),
    appreciated: reviewText(row.review_appreciated, 'review answer'),
    surprise: reviewText(row.review_surprise, 'review answer'),
    lesson: reviewText(row.review_lesson, 'review answer'),
    reviewedAt: createdAt(row.reviewed_at),
    snapshot: fromWireSnapshot(row.review_actuals_snapshot),
  }
}

/** GET (or PUT) /api/kakeibo/weeks/{monday}: the week's ledger totals and its notes, as the server reports them. */
export function fromWireKakeiboWeek(value: unknown, expectedStart: string): KakeiboWeek {
  const row = record(value, 'Kakeibo week')
  if (row.week_start !== expectedStart || !isMonday(expectedStart)) throw contractError('Kakeibo week')
  const weekEnd = calendarDate(row.week_end, 'Kakeibo week end')
  const money = (v: unknown, what: string) => {
    const centavos = toCentavos(v, what)
    if (centavos < 0) throw contractError(what)
    return centavos
  }
  const spending = record(row.spending_by_envelope, 'Kakeibo week envelopes')
  const unclassifiedExpenses = money(row.unclassified_expenses, 'week unclassified expenses')
  const totalExpenses = money(row.total_expenses, 'week total expenses')
  let review: KakeiboWeek['review'] = null
  if (row.review !== null && row.review !== undefined) {
    const notes = record(row.review, 'week review')
    review = {
      surprise: reviewText(notes.surprise_note, 'week note') ?? '',
      worthwhile: reviewText(notes.worthwhile_note, 'week note') ?? '',
      nextWeek: reviewText(notes.next_week_intention, 'week note') ?? '',
      updatedAt: createdAt(notes.updated_at),
    }
  }
  const week: KakeiboWeek = {
    weekStart: expectedStart,
    weekEnd,
    spending: { needs: money(spending.needs, 'week spending'), wants: money(spending.wants, 'week spending'), culture: money(spending.culture, 'week spending'), unexpected: money(spending.unexpected, 'week spending') },
    unclassifiedExpenses,
    totalExpenses,
    review,
  }
  if (totalExpenses < unclassifiedExpenses) throw contractError('Kakeibo week totals')
  return week
}

const noteOrNull = (text: string): string | null => text.trim() || null

/** PUT /api/kakeibo/weeks/{monday}: always all three notes, because the server replaces the whole set. Blank is null. */
export function toWireWeekNotes(notes: KakeiboWeekNotes): { surprise_note: string | null; worthwhile_note: string | null; next_week_intention: string | null } {
  return { surprise_note: noteOrNull(notes.surprise), worthwhile_note: noteOrNull(notes.worthwhile), next_week_intention: noteOrNull(notes.nextWeek) }
}

/** PUT /api/kakeibo/months/{month}/review: every answer (blank is null) and the optional self-reported savings. No totals. */
export function toWireKakeiboReview(values: KakeiboReviewValues): Record<string, string | null> {
  const saved = parseSavedDeclared(values.savedDeclared)
  if (!saved.ok) throw new Error('The review must be validated before it is sent.')
  return {
    actual_saved_declared: saved.centavos === null ? null : amountText(saved.centavos),
    review_available: noteOrNull(values.available),
    review_savings: noteOrNull(values.savings),
    review_change: noteOrNull(values.change),
    review_appreciated: noteOrNull(values.appreciated),
    review_surprise: noteOrNull(values.surprise),
    review_lesson: noteOrNull(values.lesson),
  }
}

/** Validated plan form values as the PUT body. Every amount is sent, including zeros. */
export function toWireKakeiboPlan(values: KakeiboPlanValues): WireKakeiboPlanInput {
  const money = (field: (typeof PLAN_MONEY_FIELDS)[number]): WireMoney => {
    const parsed = parsePlanAmount(values[field])
    if (!parsed.ok) throw new Error('The plan must be validated before it is sent.')
    return amountText(parsed.centavos)
  }
  return {
    planned_income: money('plannedIncome'),
    allocated_starting_funds: money('allocatedStartingFunds'),
    savings_target: money('savingsTarget'),
    prior_period_debt_reserve: money('priorPeriodDebtReserve'),
    needs_limit: money('needsLimit'),
    wants_limit: money('wantsLimit'),
    culture_limit: money('cultureLimit'),
    unexpected_limit: money('unexpectedLimit'),
    monthly_intention: values.monthlyIntention.trim() || null,
  }
}

/** `card` is included only when given: undefined leaves the field out (for a server that predates ADR-020). */
export function toWireAccountInput(values: AccountValues, card?: string | null): WireAccountInput {
  const base = { name: values.name.trim(), type: values.type, opening_balance: '0.00', opening_debt: '0.00', credit_limit: null, ...(card === undefined ? {} : { card_product_id: card }) }
  if (values.type === 'credit_card') {
    return { ...base, opening_debt: accountMoney(values.owed, 'owed'), credit_limit: accountMoney(values.limit, 'limit') }
  }
  return { ...base, opening_balance: accountMoney(values.balance, 'balance') }
}

/** `card` undefined leaves the field out, which keeps the stored card. */
export function toWireAccountUpdate(values: AccountValues, card?: string | null): WireAccountUpdateInput {
  return {
    ...(card === undefined ? {} : { card_product_id: card }),
    name: values.name.trim(), type: values.type,
    current_balance: values.type === 'credit_card' ? '0.00' : accountMoney(values.balance, 'balance', true),
    current_debt: values.type === 'credit_card' ? accountMoney(values.owed, 'owed', true) : '0.00',
    credit_limit: values.type === 'credit_card' ? accountMoney(values.limit, 'limit') : null,
  }
}

function accountMoney(value: string, field: 'balance' | 'limit' | 'owed', current = false): WireMoney {
  const parsed = parseAccountMoney(value, field, current)
  if (!parsed.ok) throw new Error('The account amount must be validated before it is sent.')
  return amountText(parsed.centavos)
}

/** Backend fields differ from form fields; translate only known names, ignoring unknown fields safely. */
export function fromWireField(field: unknown): string | undefined {
  if (typeof field !== 'string') return undefined
  const fields: Record<string, string> = {
    account_id: 'account',
    source_account_id: 'account',
    card_account_id: 'card',
    destination_account_id: 'destination',
    category_id: 'category',
    transaction_date: 'date',
    payment_date: 'date',
    transfer_date: 'date',
    credit_limit: 'limit',
    current_balance: 'balance',
    current_debt: 'owed',
    opening_balance: 'balance',
    opening_debt: 'owed',
    kakeibo_envelope: 'envelope',
    // Kakeibo plan fields (the plan form uses the same names in camelCase)
    planned_income: 'plannedIncome',
    allocated_starting_funds: 'allocatedStartingFunds',
    savings_target: 'savingsTarget',
    prior_period_debt_reserve: 'priorPeriodDebtReserve',
    needs_limit: 'needsLimit',
    wants_limit: 'wantsLimit',
    culture_limit: 'cultureLimit',
    unexpected_limit: 'unexpectedLimit',
    monthly_intention: 'monthlyIntention',
    // Kakeibo reflections
    actual_saved_declared: 'savedDeclared',
    review_available: 'available',
    review_savings: 'savings',
    review_change: 'change',
    review_appreciated: 'appreciated',
    review_surprise: 'surprise',
    review_lesson: 'lesson',
    surprise_note: 'surprise',
    worthwhile_note: 'worthwhile',
    next_week_intention: 'nextWeek',
    default_kakeibo_envelope: 'envelope',
  }
  return fields[field] ?? (['amount', 'name', 'balance', 'limit', 'owed', 'account', 'card', 'destination', 'category', 'date', 'note'].includes(field) ? field : undefined)
}

/* ---------- Upcoming Bills ---------- */

function parseBill(value: unknown): Bill {
  const row = record(value, 'bill')
  const dueDay = row.due_day
  if (typeof dueDay !== 'number' || !Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) throw contractError('bill due day')
  if (typeof row.paused !== 'boolean') throw contractError('bill paused flag')
  return {
    id: id(row.id, 'bill id'),
    name: string(row.name, 'bill name'),
    dueDay,
    categoryId: id(row.category_id, 'bill category'),
    estimatedAmount: row.estimated_amount === null || row.estimated_amount === undefined ? null : toCentavos(row.estimated_amount, 'bill estimate'),
    accountId: row.account_id === null || row.account_id === undefined ? null : id(row.account_id, 'bill account'),
    paused: row.paused,
  }
}

const BILL_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/

export function fromWireBills(value: unknown): BillsSnapshot {
  const row = record(value, 'bills')
  if (typeof row.today !== 'string' || !BILL_DATE.test(row.today)) throw contractError('bills date')
  if (!Array.isArray(row.schedules) || !Array.isArray(row.occurrences)) throw contractError('bills')
  const schedules = row.schedules.map(parseBill)
  const ids = new Set(schedules.map((bill) => bill.id))
  if (ids.size !== schedules.length) throw contractError('bills')
  const occurrences = row.occurrences.map((item): BillOccurrence => {
    const o = record(item, 'bill occurrence')
    const billId = id(o.bill_id, 'occurrence bill')
    if (!ids.has(billId) || typeof o.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(o.month)) throw contractError('bill occurrence')
    if (typeof o.due_date !== 'string' || !BILL_DATE.test(o.due_date) || !o.due_date.startsWith(o.month)) throw contractError('bill occurrence date')
    return { billId, month: o.month, dueDate: o.due_date }
  })
  return { today: row.today, schedules, occurrences }
}

/** The create and edit body. The estimate and account are always sent so an edit can clear them. */
export function toWireBill(values: BillValues) {
  const estimate = values.estimatedAmount.trim() === '' ? null : parseAmount(values.estimatedAmount)
  if (estimate && !estimate.ok) throw new Error('The bill estimate must be validated before it is sent.')
  const dueDay = Number(values.dueDay)
  if (values.categoryId === null || !Number.isInteger(dueDay)) throw new Error('The bill must be validated before it is sent.')
  return {
    name: values.name.trim().replace(/\s+/g, ' '),
    due_day: dueDay,
    category_id: values.categoryId,
    estimated_amount: estimate ? amountText(estimate.centavos) : null,
    account_id: values.accountId,
  }
}
