import { activitySources, NO_ACTIVITY_FILTERS, normalizeSearch } from './lib/activityFilters.ts'
import { ApiError, type ActivityQuery, type CategoryValues, type DataSource } from './dataSource.ts'
import type { AccountValues } from './lib/accountForm.ts'
import { ACTIVITY_MAX_ROWS } from './lib/finance.ts'
import type { AccountInfo, ActivityItem, Category, EntryTarget, EntryValues } from './types.ts'
import { compareTimestamps } from './lib/timestamp.ts'
import { isMonday } from './lib/kakeibo.ts'
import {
  fromWireAccounts,
  fromWireBills,
  toWireBill,
  fromWireAnalytics,
  fromWireEditableAccount,
  fromWireCategories,
  fromWireField,
  fromWireKakeiboMonth,
  fromWireKakeiboPlan,
  fromWireKakeiboWeek,
  fromWirePayment,
  fromWireTransfer,
  fromWireSummary,
  fromWireTransaction,
  toWireAccountInput,
  toWireAccountUpdate,
  toWireEntryInput,
  toWireKakeiboPlan,
  toWireKakeiboReview,
  toWireWeekNotes,
  type WirePayment,
  type WireTransaction,
  type WireTransfer,
} from './wire.ts'

type Fetcher = typeof fetch
export const READ_TIMEOUT_MS = 30_000

const failure = (status: number): ApiError => new ApiError(status, 'internal_error', 'The server could not complete the request.')

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function apiError(status: number, body: unknown): ApiError {
  const root = object(body)
  const payload = object(root?.error)
  if (!payload || typeof payload.code !== 'string' || typeof payload.message !== 'string') return failure(status)
  return new ApiError(status, payload.code, payload.message, fromWireField(payload.field))
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json() as unknown
  } catch {
    throw failure(response.status)
  }
}

async function getJson(url: string, signal: AbortSignal, fetcher: Fetcher): Promise<unknown> {
  const controller = new AbortController()
  const forwardAbort = () => controller.abort(signal.reason)
  if (signal.aborted) forwardAbort()
  else signal.addEventListener('abort', forwardAbort, { once: true })
  const timeout = setTimeout(() => controller.abort(new DOMException('Read timed out.', 'TimeoutError')), READ_TIMEOUT_MS)
  try {
    const response = await fetcher(url, { method: 'GET', signal: controller.signal, headers: { Accept: 'application/json' } })
    const body = await readJson(response)
    if (!response.ok) throw apiError(response.status, body)
    return body
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', forwardAbort)
  }
}

async function write(url: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', fetcher: Fetcher, body?: unknown): Promise<Response> {
  const response = await fetcher(url, {
    method,
    headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (response.ok) return response
  throw apiError(response.status, await readJson(response))
}

/** The created account's ID from a successful POST /api/accounts; null if the body has none. */
async function createdId(response: Response): Promise<number | null> {
  try {
    const body: unknown = await response.json()
    const id = typeof body === 'object' && body !== null ? (body as { id?: unknown }).id : undefined
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
  } catch {
    return null
  }
}

function manilaToday(): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value
  const year = part('year')
  const month = part('month')
  const day = part('day')
  if (!year || !month || !day) throw new Error('Could not read today in Asia/Manila.')
  return `${year}-${month}-${day}`
}

/** "/api/kakeibo/months/2026-10" (+ suffix). The month is checked first, so nothing else can reach the path. */
function kakeiboPath(month: string, suffix = ''): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('A Kakeibo month must look like 2026-10.')
  return `/api/kakeibo/months/${month}${suffix}`
}

/** "/api/kakeibo/weeks/2026-10-19". Only a real Monday reaches the path. */
function weekPath(weekStart: string): string {
  if (!isMonday(weekStart)) throw new Error('A Kakeibo week must start on a Monday, like 2026-10-19.')
  return `/api/kakeibo/weeks/${weekStart}`
}

/** "/api/bills/3/occurrences/2026-10". The month is checked first, so nothing else can reach the path. */
function billPath(id: number, month: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('A bill month must look like 2026-10.')
  return `/api/bills/${positiveId(id)}/occurrences/${month}`
}

const positiveId = (value: number): number => {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('An ID must be a positive whole number.')
  return value
}

function urlWithQuery(path: string, query: URLSearchParams): string {
  return `${path}?${query.toString()}`
}

function mergeActivity(
  transactions: WireTransaction[],
  payments: WirePayment[],
  transfers: WireTransfer[],
  accounts: AccountInfo[],
  categories: Category[],
  limit: number,
): { items: ActivityItem[]; hasMore: boolean } {
  const items: ActivityItem[] = [
    ...transactions.map((row) => fromWireTransaction(row, accounts, categories)),
    ...payments.map((row) => fromWirePayment(row, accounts)),
    ...transfers.map((row) => fromWireTransfer(row, accounts)),
  ]
  const rank = (item: ActivityItem) => item.kind === 'payment' || item.kind === 'transfer' ? 0 : 1
  items.sort((a, b) =>
    b.date.localeCompare(a.date) ||
    compareTimestamps(b.createdAt, a.createdAt) ||
    rank(b) - rank(a) ||
    b.id - a.id,
  )
  return { items: items.slice(0, limit), hasMore: items.length > limit }
}

/** Real same-origin API implementation of the frontend's existing DataSource boundary. */
export function createHttpSource(fetcher: Fetcher = globalThis.fetch): DataSource {
  const today = manilaToday()
  let accountsRead: Promise<ReturnType<typeof fromWireAccounts>> | null = null
  let categoriesRead: Promise<ReturnType<typeof fromWireCategories>> | null = null

  const readAccounts = (signal: AbortSignal) => {
    const request = getJson('/api/accounts', signal, fetcher).then(fromWireAccounts)
    accountsRead = request
    void request.catch(() => {
      if (accountsRead === request) accountsRead = null
    })
    return request
  }

  const readCategories = (signal: AbortSignal) => {
    const request = getJson('/api/categories', signal, fetcher).then(fromWireCategories)
    categoriesRead = request
    void request.catch(() => {
      if (categoriesRead === request) categoriesRead = null
    })
    return request
  }

  return {
    today,

    async loadAccounts(signal) {
      return readAccounts(signal)
    },

    async loadAccountForEdit(id, signal) {
      return fromWireEditableAccount(await getJson(`/api/accounts/${id}`, signal, fetcher), id)
    },

    async loadCategories(signal) {
      return readCategories(signal)
    },

    async createCategory(values: CategoryValues) {
      await write('/api/categories', 'POST', fetcher, { name: values.name, type: values.type, default_kakeibo_envelope: values.defaultEnvelope, icon_key: values.iconKey, color_key: values.colorKey })
      categoriesRead = null
    },

    async updateCategory(id, values) {
      await write(`/api/categories/${positiveId(id)}`, 'PATCH', fetcher, { name: values.name, default_kakeibo_envelope: values.defaultEnvelope, icon_key: values.iconKey, color_key: values.colorKey })
      categoriesRead = null
    },

    async setCategoryArchived(id, archived) {
      await write(`/api/categories/${positiveId(id)}/archive`, 'PATCH', fetcher, { is_archived: archived })
      categoriesRead = null
    },

    async deleteCategory(id) {
      await write(`/api/categories/${positiveId(id)}`, 'DELETE', fetcher)
      categoriesRead = null
    },

    async loadSummary(month, signal) {
      const query = new URLSearchParams({ month })
      return fromWireSummary(await getJson(urlWithQuery('/api/summary', query), signal, fetcher), month)
    },

    async loadAnalytics({ startDate, endDate, accountId, detail = false }, signal) {
      const query = new URLSearchParams({ start_date: startDate, end_date: endDate })
      if (accountId !== null) query.set('account_id', String(positiveId(accountId)))
      if (detail) query.set('detail', 'true') // the day-level sections for the analysis range
      const expected = { startDate, endDate, accountId, detail }
      return fromWireAnalytics(await getJson(urlWithQuery('/api/analytics', query), signal, fetcher), expected)
    },

    async loadActivity({ month, accountId, limit, filters = NO_ACTIVITY_FILTERS }: ActivityQuery, signal) {
      const requestLimit = Math.min(Math.max(1, limit) + 1, ACTIVITY_MAX_ROWS + 1)
      const transactionQuery = new URLSearchParams({ month, limit: String(requestLimit) })
      const paymentQuery = new URLSearchParams({ month, limit: String(requestLimit) })
      const transferQuery = new URLSearchParams({ month, limit: String(requestLimit) })
      if (accountId !== null) {
        transactionQuery.set('account_id', String(accountId))
        paymentQuery.set('account_id', String(accountId))
        transferQuery.set('account_id', String(accountId))
      }
      // Search and filters go to the server so they apply to the whole month before its limit. A type or a category
      // rules some reads out entirely (a payment has no category), so those reads are skipped, not filtered afterwards.
      const wanted = activitySources(filters)
      const search = normalizeSearch(filters.search)
      if (search !== '') for (const query of [transactionQuery, paymentQuery, transferQuery]) query.set('q', search)
      if (filters.categoryId !== null && wanted.transactions) transactionQuery.set('category_id', String(positiveId(filters.categoryId)))
      if (wanted.transactionKind !== null) transactionQuery.set('kind', wanted.transactionKind)
      const none: Promise<unknown> = Promise.resolve([])
      const [transactionRows, paymentRows, transferRows, accountsSnapshot, categories] = await Promise.all([
        wanted.transactions ? getJson(urlWithQuery('/api/transactions', transactionQuery), signal, fetcher) : none,
        wanted.payments ? getJson(urlWithQuery('/api/credit-card-payments', paymentQuery), signal, fetcher) : none,
        wanted.transfers ? getJson(urlWithQuery('/api/account-transfers', transferQuery), signal, fetcher) : none,
        accountsRead ?? readAccounts(signal),
        categoriesRead ?? readCategories(signal),
      ])
      if (!Array.isArray(transactionRows) || !Array.isArray(paymentRows) || !Array.isArray(transferRows)) throw failure(500)
      return mergeActivity(transactionRows as WireTransaction[], paymentRows as WirePayment[], transferRows as WireTransfer[], accountsSnapshot.accounts, categories, limit)
    },

    async saveEntry(values: EntryValues, target?: EntryTarget) {
      const table = values.kind === 'payment' ? 'payment' : values.kind === 'transfer' ? 'transfer' : 'transaction'
      if (target && target.table !== table) throw new Error('The entry type does not match the record being edited.')
      const collection = table === 'payment' ? '/api/credit-card-payments' : table === 'transfer' ? '/api/account-transfers' : '/api/transactions'
      const path = target ? `${collection}/${target.id}` : collection
      await write(path, target ? 'PUT' : 'POST', fetcher, toWireEntryInput(values))
    },

    async deleteEntry(target) {
      const collection = target.table === 'payment' ? '/api/credit-card-payments' : target.table === 'transfer' ? '/api/account-transfers' : '/api/transactions'
      await write(`${collection}/${target.id}`, 'DELETE', fetcher)
    },

    async addAccount(values: AccountValues, card?: string | null) {
      return createdId(await write('/api/accounts', 'POST', fetcher, toWireAccountInput(values, card)))
    },

    async updateAccount(id, values: AccountValues, card?: string | null) {
      await write(`/api/accounts/${id}`, 'PUT', fetcher, toWireAccountUpdate(values, card))
    },

    async loadKakeiboMonth(month, signal) {
      return fromWireKakeiboMonth(await getJson(kakeiboPath(month, '/report'), signal, fetcher), month)
    },

    async loadKakeiboPlan(month, signal) {
      const body = await getJson(kakeiboPath(month), signal, fetcher)
      const row = object(body)
      if (!row || row.month !== month || !('plan' in row)) throw failure(500)
      return fromWireKakeiboPlan(row.plan, month)
    },

    async saveKakeiboPlan(month, values) {
      await write(kakeiboPath(month), 'PUT', fetcher, toWireKakeiboPlan(values))
    },

    async saveKakeiboReview(month, values) {
      await write(kakeiboPath(month, '/review'), 'PUT', fetcher, toWireKakeiboReview(values))
    },

    async loadKakeiboWeek(weekStart, signal) {
      return fromWireKakeiboWeek(await getJson(weekPath(weekStart), signal, fetcher), weekStart)
    },

    async saveKakeiboWeek(weekStart, notes) {
      await write(weekPath(weekStart), 'PUT', fetcher, toWireWeekNotes(notes))
    },

    async classifyExpense(transactionId, envelope) {
      await write(`/api/transactions/${positiveId(transactionId)}/kakeibo-envelope`, 'PATCH', fetcher, { kakeibo_envelope: envelope })
    },

    async loadBills(signal) {
      return fromWireBills(await getJson('/api/bills', signal, fetcher))
    },

    async saveBill(values, id) {
      await write(id === undefined ? '/api/bills' : `/api/bills/${positiveId(id)}`, id === undefined ? 'POST' : 'PATCH', fetcher, toWireBill(values))
    },

    async setBillPaused(id, paused) {
      await write(`/api/bills/${positiveId(id)}`, 'PATCH', fetcher, { paused })
    },

    async skipBillOccurrence(id, month) {
      await write(`${billPath(id, month)}/skip`, 'POST', fetcher)
    },

    async payBillOccurrence(id, month, values) {
      if (values.kind !== 'expense') throw new Error('A bill is paid with an expense.')
      await write(`${billPath(id, month)}/pay`, 'POST', fetcher, toWireEntryInput(values))
    },

    async setCategoryEnvelope(categoryId, envelope) {
      await write(`/api/categories/${positiveId(categoryId)}/default-kakeibo-envelope`, 'PATCH', fetcher, { default_kakeibo_envelope: envelope })
      categoriesRead = null // Activity and Quick Add read the new suggestion next time
    },
  }
}

