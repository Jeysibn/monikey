import { useRef, useState, type FormEvent } from 'react'
import { LoaderCircle, Pause, Pencil, Play, Plus } from 'lucide-react'

import { FormField } from '@/components/FormField'
import { InlineNotice } from '@/components/InlineNotice'
import { MoneyInput } from '@/components/MoneyInput'
import { MoneyText } from '@/components/MoneyText'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { describedBy } from '@/lib/describedBy'
import { billCategories, billToValues, emptyBillValues, validateBill, type BillErrors } from '@/lib/bills'
import type { Bill, BillValues, BillsSnapshot, LedgerSnapshot } from '@/types'

/*
 * Manage bills: every monthly schedule (paused ones too) with Edit and Pause/Resume, and a form to add or edit one.
 * Two views in one dialog, list and form; the form stays mounted-fresh each time it opens. Saving and pausing are
 * the parent's job and report failures as messages. Nothing here touches balances or totals.
 */
const SELECT =
  'h-12 w-full min-w-0 cursor-pointer rounded-control border border-input bg-card pl-3.5 text-base text-foreground disabled:cursor-not-allowed disabled:bg-disabled-bg'

function BillForm({
  bill,
  snapshot,
  onSubmit,
  onCancel,
  onBusyChange,
}: {
  bill: Bill | null
  snapshot: LedgerSnapshot
  onSubmit: (values: BillValues, id?: number) => Promise<void>
  onCancel: () => void
  onBusyChange: (busy: boolean) => void
}) {
  const [values, setValues] = useState<BillValues>(() => (bill ? billToValues(bill) : emptyBillValues()))
  const [errors, setErrors] = useState<BillErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const categories = billCategories(snapshot.categories, bill?.categoryId ?? null)
  const accounts = snapshot.accounts // a bill may default to any account; Quick Add applies its usual rules when paying
  const set = (patch: Partial<BillValues>) => setValues((v) => ({ ...v, ...patch }))
  const focusFirst = (e: BillErrors) => {
    const id = e.name ? 'bill-name' : e.dueDay ? 'bill-due-day' : e.category ? 'bill-category' : 'bill-estimate'
    window.setTimeout(() => document.getElementById(id)?.focus(), 0)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    const found = validateBill(values, snapshot.categories)
    setErrors(found)
    if (Object.keys(found).length > 0) {
      focusFirst(found)
      return
    }
    setFormError(null)
    setSaving(true)
    onBusyChange(true)
    try {
      await onSubmit(values, bill?.id)
    } catch (error) {
      if (error instanceof Error && 'field' in error && error.field === 'name') setErrors({ name: error.message })
      else setFormError(error instanceof Error ? error.message : 'Could not save this bill. Try again.')
      setSaving(false)
      onBusyChange(false)
    }
  }

  return (
    <form noValidate onSubmit={submit} aria-busy={saving} className="flex min-h-0 flex-1 flex-col">
      <DialogHeader>
        <DialogTitle>{bill ? `Edit ${bill.name}` : 'Add bill'}</DialogTitle>
        <DialogDescription>A monthly bill. Saving it doesn&rsquo;t change any balance or total.</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <fieldset disabled={saving} className="m-0 grid min-w-0 gap-4 border-0 p-0">
          {formError && <InlineNotice tone="error">{formError}</InlineNotice>}
          <FormField id="bill-name" label="Name" error={errors.name}>
            <Input
              id="bill-name"
              ref={nameRef}
              autoFocus
              autoComplete="off"
              maxLength={60}
              value={values.name}
              aria-invalid={!!errors.name}
              aria-describedby={describedBy('bill-name', errors.name)}
              onChange={(e) => set({ name: e.target.value })}
            />
          </FormField>
          <FormField id="bill-due-day" label="Due day of the month" error={errors.dueDay} helper="In short months, a bill due on the 31st falls on the last day.">
            <Input
              id="bill-due-day"
              inputMode="numeric"
              autoComplete="off"
              maxLength={2}
              value={values.dueDay}
              aria-invalid={!!errors.dueDay}
              aria-describedby={describedBy('bill-due-day', errors.dueDay, true)}
              onChange={(e) => set({ dueDay: e.target.value.replace(/\D/g, '') })}
            />
          </FormField>
          <FormField id="bill-category" label="Expense category" error={errors.category}>
            <select
              id="bill-category"
              className={SELECT}
              value={values.categoryId ?? ''}
              aria-invalid={!!errors.category}
              aria-describedby={describedBy('bill-category', errors.category)}
              onChange={(e) => set({ categoryId: e.target.value === '' ? null : Number(e.target.value) })}
            >
              <option value="">Choose a category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}{c.archived ? ' (archived)' : ''}</option>
              ))}
            </select>
          </FormField>
          <FormField id="bill-estimate" label="Estimated amount (optional)" error={errors.estimate} helper="You confirm the actual amount when you pay.">
            <MoneyInput
              id="bill-estimate"
              value={values.estimatedAmount}
              onChange={(estimatedAmount) => set({ estimatedAmount })}
              onBlur={() => undefined}
              invalid={!!errors.estimate}
              describedBy={describedBy('bill-estimate', errors.estimate, true)}
            />
          </FormField>
          <FormField id="bill-account" label="Usual account (optional)">
            <select
              id="bill-account"
              className={SELECT}
              value={values.accountId ?? ''}
              onChange={(e) => set({ accountId: e.target.value === '' ? null : Number(e.target.value) })}
            >
              <option value="">No usual account</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
          </FormField>
        </fieldset>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="secondary" disabled={saving} onClick={onCancel}>Back</Button>
        <Button type="submit" disabled={saving}>
          {saving && <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}
          {saving ? 'Saving…' : bill ? 'Save changes' : 'Save bill'}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function BillsDialog({
  open,
  bills,
  snapshot,
  onSave,
  onSetPaused,
  onOpenChange,
  onClosed,
}: {
  open: boolean
  bills: BillsSnapshot | undefined
  snapshot: LedgerSnapshot
  onSave: (values: BillValues, id?: number) => Promise<void> // resolves on success; rejects with an Error to show
  onSetPaused: (bill: Bill, paused: boolean) => Promise<void>
  onOpenChange: (open: boolean) => void
  onClosed: (event: Event) => void
}) {
  const [editing, setEditing] = useState<Bill | 'new' | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const busy = useRef(false)

  const close = (next: boolean) => {
    if (!next && busy.current) return
    if (!next) { setEditing(null); setError(null) }
    onOpenChange(next)
  }
  const toggle = async (bill: Bill) => {
    setBusyId(bill.id)
    setError(null)
    busy.current = true
    try {
      await onSetPaused(bill, !bill.paused)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update this bill. Try again.')
    }
    busy.current = false
    setBusyId(null)
  }
  const save = async (values: BillValues, id?: number) => {
    await onSave(values, id)
    busy.current = false
    setEditing(null)
  }
  const category = (id: number) => snapshot.categories.find((c) => c.id === id)

  return (
    <Dialog open={open} onOpenChange={close}>
      {open && (
        <DialogContent
          onEscapeKeyDown={(e) => busy.current && e.preventDefault()}
          onInteractOutside={(e) => (busy.current || editing !== null) && e.preventDefault()}
          onCloseAutoFocus={onClosed}
        >
          {editing !== null ? (
            <BillForm
              key={editing === 'new' ? 'new' : editing.id}
              bill={editing === 'new' ? null : editing}
              snapshot={snapshot}
              onSubmit={save}
              onCancel={() => setEditing(null)}
              onBusyChange={(b) => (busy.current = b)}
            />
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>Manage bills</DialogTitle>
                <DialogDescription>Monthly schedules. Pausing stops future bills; resuming doesn&rsquo;t add the months you paused.</DialogDescription>
              </DialogHeader>
              <DialogBody>
                {error && <InlineNotice tone="error" className="mb-3">{error}</InlineNotice>}
                {!bills ? (
                  <p className="text-muted-foreground">Bills aren&rsquo;t loaded yet.</p>
                ) : bills.schedules.length === 0 ? (
                  <p className="text-muted-foreground">No bills yet. Add your first monthly bill.</p>
                ) : (
                  <ul>
                    {bills.schedules.map((bill) => (
                      <li key={bill.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-rule py-3 first:border-t-0">
                        <div className="min-w-0">
                          <p className="font-semibold [overflow-wrap:anywhere]">
                            {bill.name}
                            {bill.paused && <span className="ml-2 rounded-chip bg-secondary px-2 py-0.5 text-xs font-semibold text-muted-foreground">Paused</span>}
                          </p>
                          <p className="text-sm text-muted-foreground">
                            Day {bill.dueDay} · {category(bill.categoryId)?.name ?? 'Unknown category'}
                            {category(bill.categoryId)?.archived && ' (archived)'}
                            {bill.estimatedAmount !== null && <> · <MoneyText centavos={bill.estimatedAmount} /></>}
                          </p>
                        </div>
                        <div className="flex gap-2">
                          <Button size="sm" variant="secondary" disabled={busyId !== null} onClick={() => setEditing(bill)} aria-label={`Edit ${bill.name}`}>
                            <Pencil aria-hidden="true" />
                            Edit
                          </Button>
                          <Button size="sm" variant="secondary" disabled={busyId !== null} onClick={() => toggle(bill)} aria-label={`${bill.paused ? 'Resume' : 'Pause'} ${bill.name}`}>
                            {busyId === bill.id ? <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : bill.paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
                            {bill.paused ? 'Resume' : 'Pause'}
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </DialogBody>
              <DialogFooter>
                <Button type="button" variant="secondary" onClick={() => close(false)}>Close</Button>
                <Button type="button" onClick={() => setEditing('new')} disabled={!bills}>
                  <Plus aria-hidden="true" />
                  Add bill
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      )}
    </Dialog>
  )
}
