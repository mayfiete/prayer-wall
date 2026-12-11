import { useState } from 'react'
import { CheckCircle2, CreditCard, FlaskConical, Lock } from 'lucide-react'
import { Input } from './ui/Input'
import { Button } from './ui/Button'
import { useContainer } from '../context/AppContext'
import { formatCurrency } from '../utils/formatCurrency'
import type { Donation } from '../../domain/entities/Donation'
import type { DonationFrequency } from '../../domain/gateways/IPaymentGateway'
import { DomainError, PaymentDeclinedError } from '../../domain/errors/DomainError'

const PRESET_AMOUNTS_CENTS = [2500, 5000, 10000, 25000, 50000]

/** The preset highlighted when each frequency is chosen. */
const DEFAULT_AMOUNT_CENTS: Record<DonationFrequency, number> = {
  monthly: 5000,
  one_time: 10000,
}

const FREQUENCY_OPTIONS: ReadonlyArray<{ value: DonationFrequency; id: string; label: string }> = [
  { value: 'monthly', id: 'frequency-monthly', label: 'Monthly' },
  { value: 'one_time', id: 'frequency-one-time', label: 'One-time' },
]

interface DonationCheckoutProps {
  givingWallId: string
  successHeading?: string
  successBody?: string
  submitLabel?: string
}

function formatCardNumber(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 16)
  return digits.replace(/(.{4})/g, '$1 ').trim()
}

function formatExpiry(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 4)
  return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits
}

export function DonationCheckout({
  givingWallId,
  successHeading,
  successBody,
  submitLabel,
}: DonationCheckoutProps) {
  const { startDonationCheckout, confirmSimulatedDonation } = useContainer()

  // A non-null confirmSimulatedDonation means no real processor is configured,
  // so we collect the fields Stripe's hosted page would normally collect.
  const simulated = confirmSimulatedDonation !== null

  const [amountCents, setAmountCents] = useState<number>(DEFAULT_AMOUNT_CENTS.monthly)
  const [customAmount, setCustomAmount] = useState('')
  const [frequency, setFrequency] = useState<DonationFrequency>('monthly')
  const [monthlyConsent, setMonthlyConsent] = useState(false)
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [cardNumber, setCardNumber] = useState('')
  const [expiry, setExpiry] = useState('')
  const [cvc, setCvc] = useState('')

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [completed, setCompleted] = useState<Donation | null>(null)

  const monthly = frequency === 'monthly'
  const perMonth = monthly ? '/month' : ''

  // Consent covers one amount on one schedule, so changing either asks again.
  // A typed amount is kept; otherwise the new frequency's default is highlighted.
  const chooseFrequency = (value: DonationFrequency) => {
    if (value === frequency) return
    setMonthlyConsent(false)
    setFrequency(value)
    if (!customAmount) setAmountCents(DEFAULT_AMOUNT_CENTS[value])
  }

  const selectPreset = (cents: number) => {
    setMonthlyConsent(false)
    setAmountCents(cents)
    setCustomAmount('')
  }

  const changeCustomAmount = (value: string) => {
    setMonthlyConsent(false)
    const cleaned = value.replace(/[^\d.]/g, '')
    setCustomAmount(cleaned)
    const dollars = Number.parseFloat(cleaned)
    setAmountCents(Number.isFinite(dollars) ? Math.round(dollars * 100) : 0)
  }

  const fillTestCard = (number: string) => {
    setCardNumber(formatCardNumber(number))
    setExpiry('12/34')
    setCvc('123')
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setSubmitting(true)

    try {
      const handoff = await startDonationCheckout.execute({ givingWallId, amountCents, frequency, firstName, lastName, monthlyConsent })

      if (handoff.kind === 'redirect') {
        // Card details are entered on the processor's domain, never here.
        // Enable "Preserve log" in DevTools to keep these entries across the redirect.
        console.info('[donation] redirecting to processor', handoff.url)
        window.location.assign(handoff.url)
        return
      }

      const donation = await confirmSimulatedDonation!.execute({
        sessionId: handoff.sessionId,
        name,
        email,
        cardNumber,
        expiry,
        cvc,
      })
      setCompleted(donation)
    } catch (err) {
      // Always log the real error — the message shown to the donor is deliberately vague.
      console.error('[donation] checkout failed', err)
      if (err instanceof PaymentDeclinedError || err instanceof DomainError) {
        setError(err.message)
      } else {
        setError('Something went wrong. Please try again.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  if (completed) {
    return (
      <div className="flex flex-col items-center gap-3 py-4 text-center animate-fade-in">
        <CheckCircle2 className="text-amber-500" size={48} />
        <p className="text-lg font-semibold font-serif" style={{ color: 'var(--color-modal-text)' }}>
          {successHeading ?? (monthly ? 'Your brick has been placed!' : 'Thank you for your gift!')}
        </p>
        <p className="text-sm" style={{ color: 'color-mix(in srgb, var(--color-modal-text) 65%, transparent)' }}>
          {successBody ??
            (monthly
              ? `Thank you for your monthly gift of ${formatCurrency(completed.amountCents, completed.currency)}. Look for “${completed.name}” on the wall.`
              : `Thank you for your one-time gift of ${formatCurrency(completed.amountCents, completed.currency)}. We are grateful for your support.`)}
        </p>
      </div>
    )
  }

  const mutedText = 'color-mix(in srgb, var(--color-modal-text) 65%, transparent)'

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-5" noValidate>
      <div
        role="radiogroup"
        aria-label="How often to give"
        className="grid grid-cols-2 gap-1 rounded-lg border p-1"
        style={{ borderColor: 'color-mix(in srgb, var(--color-modal-text) 25%, transparent)' }}
        onKeyDown={(e) => {
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
          e.preventDefault()
          const next = monthly ? FREQUENCY_OPTIONS[1] : FREQUENCY_OPTIONS[0]
          chooseFrequency(next.value)
          document.getElementById(next.id)?.focus()
        }}
      >
        {FREQUENCY_OPTIONS.map((option) => {
          const checked = frequency === option.value
          return (
            <button
              key={option.value}
              id={option.id}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              onClick={() => chooseFrequency(option.value)}
              disabled={submitting}
              className="rounded-md px-3 py-2.5 text-base font-semibold transition-colors"
              style={{
                backgroundColor: checked ? 'var(--color-modal-accent)' : 'transparent',
                color: checked ? 'var(--color-modal-bg)' : 'var(--color-modal-text)',
              }}
            >
              {option.label}
            </button>
          )
        })}
      </div>

      <p className="text-base leading-relaxed" style={{ color: 'var(--color-modal-text)' }}>
        {monthly
          ? 'Your gift supports Heritage Christian Academy every month. The amount you choose will be charged automatically each month until canceled.'
          : 'Thank you for considering a one-time financial gift to HCA! We are grateful for your support. The amount you choose will be charged only once. Please note that only recurring monthly gifts are recognized with a brick on the Giving Wall.'}
      </p>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium" style={{ color: 'color-mix(in srgb, var(--color-modal-text) 80%, transparent)' }}>
          {monthly ? 'Choose your monthly gift' : 'Choose your gift'}
        </span>
        <div className="grid grid-cols-2 min-[400px]:grid-cols-3 gap-2">
          {PRESET_AMOUNTS_CENTS.map((cents) => {
            const active = !customAmount && amountCents === cents
            return (
              <button
                key={cents}
                type="button"
                onClick={() => selectPreset(cents)}
                className="rounded-md border px-3 py-2 text-sm font-semibold transition-colors"
                style={{
                  backgroundColor: active ? 'var(--color-modal-accent)' : 'transparent',
                  color: active ? 'var(--color-modal-bg)' : 'var(--color-modal-text)',
                  borderColor: 'color-mix(in srgb, var(--color-modal-text) 25%, transparent)',
                }}
                aria-pressed={active}
              >
                {formatCurrency(cents)}{perMonth}
              </button>
            )
          })}
          <Input
            label=""
            id="custom-amount"
            type="text"
            inputMode="decimal"
            placeholder="Other $"
            value={customAmount}
            onChange={(e) => changeCustomAmount(e.target.value)}
            className="text-sm"
          />
        </div>
      </div>

      <Input
        label="First Name"
        id="donation-first-name"
        type="text"
        placeholder="Jane"
        value={firstName}
        onChange={(e) => setFirstName(e.target.value)}
        autoComplete="given-name"
        maxLength={100}
        required
      />
      <Input
        label="Last Name (optional)"
        id="donation-last-name"
        type="text"
        placeholder="Smith"
        value={lastName}
        onChange={(e) => setLastName(e.target.value)}
        autoComplete="family-name"
        maxLength={100}
      />

      {simulated && (
        <>
          <div
            className="flex flex-col gap-2 rounded-md border px-3 py-2.5 text-xs"
            style={{
              borderColor: 'rgba(217, 119, 6, 0.5)',
              backgroundColor: 'rgba(120, 53, 15, 0.25)',
              color: '#fcd34d',
            }}
          >
            <span className="flex items-center gap-1.5 font-semibold">
              <FlaskConical size={13} />
              Simulated checkout — no real payment processor connected
            </span>
            <span>These are Stripe’s official test numbers and behave the same once test keys are wired in.</span>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              <button type="button" onClick={() => fillTestCard('4242424242424242')} className="rounded border border-amber-600/60 px-2 py-1 hover:bg-amber-900/40">
                Approved · 4242…
              </button>
              <button type="button" onClick={() => fillTestCard('4000000000000002')} className="rounded border border-amber-600/60 px-2 py-1 hover:bg-amber-900/40">
                Declined · 4000…0002
              </button>
              <button type="button" onClick={() => fillTestCard('4000000000009995')} className="rounded border border-amber-600/60 px-2 py-1 hover:bg-amber-900/40">
                No funds · 4000…9995
              </button>
              <button type="button" onClick={() => fillTestCard('4000002500003155')} className="rounded border border-amber-600/60 px-2 py-1 hover:bg-amber-900/40">
                3DS · 4000…3155
              </button>
            </div>
          </div>

          <Input
            label="Name on card"
            type="text"
            placeholder="Jane Smith"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
            required
          />
          <Input
            label="Email address"
            type="email"
            placeholder="jane@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            required
          />
          <Input
            label="Card number"
            type="text"
            inputMode="numeric"
            placeholder="4242 4242 4242 4242"
            value={cardNumber}
            onChange={(e) => setCardNumber(formatCardNumber(e.target.value))}
            required
          />
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Expiry"
              type="text"
              inputMode="numeric"
              placeholder="MM/YY"
              value={expiry}
              onChange={(e) => setExpiry(formatExpiry(e.target.value))}
              required
            />
            <Input
              label="CVC"
              type="text"
              inputMode="numeric"
              placeholder="123"
              value={cvc}
              onChange={(e) => setCvc(e.target.value.replace(/\D/g, '').slice(0, 4))}
              required
            />
          </div>
        </>
      )}

      {monthly && (
        <label htmlFor="monthly-consent" className="flex items-start gap-3 text-sm" style={{ color: 'var(--color-modal-text)' }}>
          <input
            id="monthly-consent"
            type="checkbox"
            checked={monthlyConsent}
            onChange={(e) => setMonthlyConsent(e.target.checked)}
            required
            disabled={submitting}
            className="mt-1 h-4 w-4 shrink-0"
          />
          <span>I agree to support Heritage Christian Academy with a monthly donation of {formatCurrency(amountCents)}, charged automatically each month until canceled.</span>
        </label>
      )}

      {error && (
        <p className="text-sm text-red-400 bg-red-900/20 border border-red-800 rounded-md px-3 py-2">
          {error}
        </p>
      )}

      <p className="text-sm leading-relaxed" style={{ color: 'var(--color-modal-text)' }}>
        By donating, you authorize the payment shown and agree to our Terms and Refund Policy.
        Payments are processed by Stripe; we do not store your full card details.
        Payment questions? Contact{' '}
        <a className="underline break-words" href="mailto:ivangee@hcafredericksburg.org">
          ivangee@hcafredericksburg.org
        </a>.
      </p>

      <Button type="submit" disabled={submitting || (monthly && !monthlyConsent)} size="lg" className="w-full mt-1">
        {submitting
          ? 'Processing…'
          : (submitLabel ??
            (simulated
              ? `Give ${formatCurrency(amountCents)}${perMonth}`
              : `Continue to secure checkout · ${formatCurrency(amountCents)}${perMonth}`))}
      </Button>

      <p className="flex items-center justify-center gap-1.5 text-xs text-center" style={{ color: mutedText }}>
        {simulated ? <CreditCard size={12} /> : <Lock size={12} />}
        {simulated
          ? 'Nothing is charged and no card details leave this browser tab.'
          : 'Payment is completed on Stripe’s secure page — card details never touch this site.'}
      </p>
    </form>
  )
}
