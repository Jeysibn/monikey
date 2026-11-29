import { useState } from 'react'
import { CalendarClock, CircleAlert, LoaderCircle } from 'lucide-react'
import { cn } from 'cn'

import { EmptyState } from '@/components/EmptyState'
import { ErrorBlock } from '@/components/ErrorBlock'
import { InlineNotice } from '@/components/InlineNotice'
import { MoneyText } from '@/components/MoneyText'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { dueBills, dueStatus, dueText, occurrenceKey, type DueBill } from '@/lib/bills'
import { monthLabel } from '@/lib/finance'
import type { Resource } from '@/useResource'
import type { BillsSnapshot } from '@/types'

/*
 * Upcoming Bills on Overview: overdue and next-30-day occurrences, earliest first. Planning data only; nothing
 * here changes balances until a bill is paid through Quick Add. "Skip" applies to one month and asks first.
 * Status is always words ("Overdue by 3 days", "Due today"), never colour alone.
 */
function BillRow({
  item,
  today,
  disabled,
  onPay,
  onSkip,
}: {
  item: DueBill
  today: string
  disabled: boolean
  onPay: (item: DueBill, from: HTMLElement) => void
  onSkip: (item: DueBill) => Promise<string | null> // resolves with an error message, or null on success
}) {
  const { bill, occurrence } = item
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { kind } = dueStatus(occurrence, today)
  const month = monthLabel(occurrence.month)

  const skip = async () => {
    setBusy(true)
    setError(null)
    const message = await onSkip(item)
    if (message) {
      setError(message)
      setBusy(false)
    }
  }

  return (
    <li className="border-t border-rule py-3.5 first:border-t-0" data-bill-row={occurrenceKey(occurrence)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="font-semibold [overflow-wrap:anywhere]">{bill.name}</p>
          <p className={cn('flex items-center gap-1 text-sm', kind === 'overdue' ? 'font-semibold text-error-ink' : 'text-muted-foreground')}>
            {kind === 'overdue' && <CircleAlert aria-hidden="true" className="size-4 shrink-0" />}
            <span>
              {dueText(occurrence, today)} · {occurrence.dueDate.slice(5).replace('-', '/')}
              <span className="sr-only"> ({month})</span>
            </span>
          </p>
        </div>
        <div className="min-w-0 text-right text-sm text-muted-foreground">
          {bill.estimatedAmount === null ? (
            'No estimate'
          ) : (
            <>
              <span className="sr-only">Estimated </span>
              <MoneyText centavos={bill.estimatedAmount} className="text-base font-semibold text-foreground" />
              <span aria-hidden="true"> est.</span>
            </>
          )}
        </div>
      </div>

      {confirming ? (
        <div role="group" aria-label={`Skip ${bill.name} for ${month}`} className="mt-2.5 grid gap-2">
          <p className="text-sm">
            Skip {bill.name} for {month} only? Later months stay scheduled and nothing is recorded.
          </p>
          {error && <InlineNotice tone="error">{error}</InlineNotice>}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={busy} onClick={() => { setConfirming(false); setError(null) }} autoFocus>
              Keep it
            </Button>
            <Button disabled={busy} onClick={skip}>
              {busy && <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}
              {busy ? 'Skipping…' : `Skip ${month}`}
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button size="sm" disabled={disabled} onClick={(e) => onPay(item, e.currentTarget)} aria-label={`Pay ${bill.name}, ${month}`}>
            Pay
          </Button>
          <Button size="sm" variant="secondary" disabled={disabled} onClick={() => setConfirming(true)} aria-label={`Skip ${bill.name}, ${month}`}>
            Skip
          </Button>
        </div>
      )}
    </li>
  )
}

export function UpcomingBills({
  bills,
  today,
  loading,
  disabled,
  onPay,
  onSkip,
  onManage,
}: {
  bills: Resource<BillsSnapshot>
  today: string
  loading: boolean
  disabled: boolean // Quick Add can't open yet
  onPay: (item: DueBill, from: HTMLElement) => void
  onSkip: (item: DueBill) => Promise<string | null>
  onManage: (from: HTMLElement) => void
}) {
  const waiting = loading || (!bills.data && !bills.error)
  const items = bills.data ? dueBills(bills.data) : []
  const noSchedules = bills.data !== undefined && bills.data.schedules.length === 0

  return (
    <Card role="region" aria-labelledby="upcoming-bills-title" className="min-w-0 lg:col-span-12">
      <CardHeader>
        <CardTitle id="upcoming-bills-title" tabIndex={-1}>Upcoming bills</CardTitle>
        <Button variant="link" onClick={(e) => onManage(e.currentTarget)} disabled={waiting && !bills.error}>
          Manage bills
        </Button>
      </CardHeader>
      <CardDescription>Overdue and due in the next 30 days. Planning only until you pay one.</CardDescription>
      {bills.error ? (
        <ErrorBlock what="your upcoming bills" updatedAt={bills.updatedAt} onRetry={bills.retry} focusAfter="#upcoming-bills-title" />
      ) : waiting ? (
        <ul aria-hidden="true">
          {[0, 1].map((i) => (
            <li key={i} className="grid gap-2 border-t border-rule py-3.5 first:border-t-0">
              <span className="block h-4 w-40 rounded-chip bg-secondary" />
              <span className="block h-3.5 w-28 rounded-chip bg-secondary" />
            </li>
          ))}
        </ul>
      ) : items.length === 0 ? (
        <EmptyState
          illustration={<CalendarClock aria-hidden="true" className="size-8" />}
          message={noSchedules ? 'No bills scheduled yet. Add a monthly bill to see it here before it is due.' : 'Nothing overdue or due in the next 30 days.'}
          action={noSchedules ? <Button variant="secondary" onClick={(e) => onManage(e.currentTarget)}>Add a bill</Button> : undefined}
        />
      ) : (
        <ul>
          {items.map((item) => (
            <BillRow key={occurrenceKey(item.occurrence)} item={item} today={today} disabled={disabled} onPay={onPay} onSkip={onSkip} />
          ))}
        </ul>
      )}
    </Card>
  )
}
