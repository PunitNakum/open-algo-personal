// pages/strategy/detail/AddLegDialog.tsx
// Add leg: the running strategy's option chain, and an order confirmation for
// the strike picked from it. The leg joins the open run and is managed by it.

import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { addRunLeg, useExpiryResolution, useListedOptionChain } from '@/api/strategy_module'
import { BuilderOptionChain } from '@/components/strategy-builder/BuilderOptionChain'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { normalizeExpiryCode } from '@/lib/strategyContracts'
import type { OptionType, Side } from '@/lib/strategyMath'
import { formatIndian, formatStrike } from '@/lib/trading/format'
import { derivativeExchangeFor, type RunMode, type Strategy } from '@/types/strategy_module'
import { showToast } from '@/utils/toast'

/** The most lots one add may carry, as the server allows. */
export const ADDED_LEG_MAX_LOTS = 50

/** How often the chain's prices are read again while the dialog is open. */
const CHAIN_REFRESH_MS = 5_000

interface Pick {
  side: Side
  optionType: OptionType
  strike: number
  symbol: string
  lotSize: number
  ltp: number | null
}

/** A whole number of lots, or the sentence that says why the text is not one. */
function parseLots(text: string): number | string {
  const value = Number(text)
  if (!/^\d+$/.test(text.trim()) || value < 1 || value > ADDED_LEG_MAX_LOTS) {
    return `Lots must be a whole number from 1 to ${ADDED_LEG_MAX_LOTS}.`
  }
  return value
}

/** Points above zero, null for an empty box, or the sentence for anything else. */
function parsePoints(text: string, name: string): number | null | string {
  if (text.trim() === '') return null
  const value = Number(text)
  if (!Number.isFinite(value) || value <= 0) {
    return `${name} must be more than 0 points, or left empty for none.`
  }
  return value
}

/** The contract picked from the chain, as the order will send it. */
function PickedSummary({
  pick,
  exchange,
  product,
}: {
  pick: Pick
  exchange: string
  product: string
}) {
  const buy = pick.side === 'BUY'
  return (
    <div className="border-line bg-raised flex flex-col gap-1 rounded-md border p-3">
      <div className="flex items-center gap-2">
        <Badge variant={buy ? 'buy' : 'sell'}>{buy ? 'Buy' : 'Sell'}</Badge>
        <span className="text-foreground font-mono text-sm" data-testid="add-leg-symbol">
          {pick.symbol}
        </span>
      </div>
      <span className="text-text-2 text-xs">
        {exchange} · lot size {pick.lotSize} · LTP{' '}
        {pick.ltp === null ? '--' : formatIndian(pick.ltp, 2)} · market order, {product}
      </span>
    </div>
  )
}

/** A labelled text box; an empty stop or target box means none. */
function FormField({
  id,
  label,
  value,
  onChange,
  numeric = false,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  numeric?: boolean
}) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        inputMode={numeric ? 'numeric' : 'decimal'}
        placeholder={numeric ? undefined : 'None'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}

export function AddLegDialog({
  open,
  onOpenChange,
  strategy,
  mode,
  onAdded,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  strategy: Strategy
  /** The open run's mode: where the order goes. */
  mode: RunMode
  onAdded: () => void
}) {
  const [expiryChoice, setExpiryChoice] = useState<string | null>(null)
  const [pick, setPick] = useState<Pick | null>(null)
  const [lotsText, setLotsText] = useState('1')
  const [slText, setSlText] = useState('')
  const [targetText, setTargetText] = useState('')
  const [submitError, setSubmitError] = useState<string | null>(null)

  // Each opening starts at the chain with an empty form.
  const [seenOpen, setSeenOpen] = useState(open)
  if (!Object.is(open, seenOpen)) {
    setSeenOpen(open)
    if (open) {
      setPick(null)
      setLotsText('1')
      setSlText('')
      setTargetText('')
      setSubmitError(null)
    }
  }

  const expiries = useExpiryResolution(
    strategy.underlying,
    strategy.underlying_exchange,
    'options',
    open
  )
  const expiry =
    expiryChoice && expiries.expiries.includes(expiryChoice)
      ? expiryChoice
      : (expiries.expiries[0] ?? null)
  const chain = useListedOptionChain(
    strategy.underlying,
    strategy.underlying_exchange,
    expiry,
    open,
    CHAIN_REFRESH_MS
  )
  const exchange = derivativeExchangeFor(strategy.underlying_exchange)
  const expiryCode = expiry ? normalizeExpiryCode(expiry) : ''

  const lots = parseLots(lotsText)
  const sl = parsePoints(slText, 'Stop loss')
  const target = parsePoints(targetText, 'Target')
  const formError = [lots, sl, target].find((value) => typeof value === 'string') as
    | string
    | undefined

  const addMutation = useMutation({
    mutationFn: (payload: Parameters<typeof addRunLeg>[1]) => addRunLeg(strategy.id, payload),
    onSuccess: (result) => {
      showToast.success(`Leg ${result.leg_id} added: its entry order was placed.`)
      onAdded()
      onOpenChange(false)
    },
    onError: (err: Error) => {
      // A refused entry still created the leg, so the run's views are read again.
      onAdded()
      setSubmitError(err.message || 'The leg could not be added. Try again.')
    },
  })

  const choose = (side: Side, optionType: OptionType, strike: number) => {
    const row = chain.rows?.find((candidate) => candidate.strike === strike)
    const contract = optionType === 'CE' ? row?.ce : row?.pe
    if (!contract?.symbol) {
      showToast.error(`${formatStrike(strike)} ${optionType} is not listed for ${expiryCode}.`)
      return
    }
    setSubmitError(null)
    setPick({
      side,
      optionType,
      strike,
      symbol: contract.symbol,
      lotSize: contract.lotsize,
      ltp: Number.isFinite(contract.ltp) ? contract.ltp : null,
    })
  }

  const submit = () => {
    if (!pick || typeof lots !== 'number' || typeof sl === 'string' || typeof target === 'string') {
      return
    }
    setSubmitError(null)
    addMutation.mutate({
      symbol: pick.symbol,
      exchange,
      side: pick.side,
      lots,
      mode,
      sl_pts: sl,
      target_pts: target,
    })
  }

  const destination = mode === 'live' ? 'Live' : 'Sandbox'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add leg</DialogTitle>
          <DialogDescription>
            {pick
              ? 'Check the order. The leg joins this run: its stop and target, the combined MTM rules, the exit time, Close all and the kill switch all apply to it.'
              : `Point at a strike and press B to buy or S to sell. The leg is for this run only; the strategy's setup is not changed.`}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2">
          <span className="text-text-2 text-sm">Destination</span>
          <Badge
            variant={mode === 'live' ? 'destructive' : 'info'}
            data-testid="add-leg-destination"
          >
            {destination}
          </Badge>
        </div>

        {pick ? (
          <div className="flex flex-col gap-3">
            <PickedSummary pick={pick} exchange={exchange} product={strategy.product} />
            <div className="grid grid-cols-3 gap-3">
              <FormField
                id="add-leg-lots"
                label="Lots"
                numeric
                value={lotsText}
                onChange={setLotsText}
              />
              <FormField
                id="add-leg-sl"
                label="Stop loss (pts)"
                value={slText}
                onChange={setSlText}
              />
              <FormField
                id="add-leg-target"
                label="Target (pts)"
                value={targetText}
                onChange={setTargetText}
              />
            </div>
            {typeof lots === 'number' && (
              <p className="text-text-2 text-xs">
                Quantity {lots * pick.lotSize} ({lots} {lots === 1 ? 'lot' : 'lots'})
              </p>
            )}
            {(formError || submitError) && (
              <p role="alert" className="text-loss text-sm">
                {formError ?? submitError}
              </p>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Label htmlFor="add-leg-expiry" className="shrink-0">
                Expiry
              </Label>
              <NativeSelect
                id="add-leg-expiry"
                className="h-9"
                value={expiry ?? ''}
                disabled={expiries.expiries.length === 0}
                onChange={(event) => setExpiryChoice(event.target.value)}
              >
                {expiries.expiries.map((date) => (
                  <option key={date} value={date}>
                    {date}
                  </option>
                ))}
              </NativeSelect>
            </div>
            {expiries.error || chain.error ? (
              <p role="alert" className="text-loss px-1 py-6 text-center text-sm">
                {expiries.error ?? chain.error}
              </p>
            ) : (
              <BuilderOptionChain
                chain={chain.rows}
                expiry={expiryCode}
                atmStrike={chain.atmStrike}
                legs={[]}
                onAdd={choose}
                className="h-[min(420px,55vh)] lg:h-[min(420px,55vh)] lg:flex-none"
              />
            )}
          </div>
        )}

        {pick && (
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPick(null)} disabled={addMutation.isPending}>
              Back to chain
            </Button>
            <Button
              variant={mode === 'live' ? 'destructive' : 'default'}
              onClick={submit}
              disabled={Boolean(formError) || addMutation.isPending}
            >
              {addMutation.isPending
                ? 'Placing...'
                : `${pick.side === 'BUY' ? 'Buy' : 'Sell'} in ${destination}`}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
