import { Minus, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { OptionType, Side, StrategyLeg } from '@/lib/strategyMath'
import { formatIndian, formatStrike } from '@/lib/trading/format'
import { cn } from '@/lib/utils'
import type { OptionData, OptionStrike } from '@/types/option-chain'
import { heldLots } from './positionFigures'
import { RULE } from './tags'

export interface BuilderOptionChainProps {
  /** The selected expiry's chain; null while it loads. */
  chain: OptionStrike[] | null
  /** The expiry the chain is for, as the legs write it (29DEC26). */
  expiry: string
  atmStrike: number | null
  legs: StrategyLeg[]
  /** Adds one lot of the contract at its market price. */
  onAdd: (side: Side, optionType: OptionType, strike: number) => void
  /** One lot more or fewer on a contract already held. Buttons hidden if omitted. */
  onStepLots?: (optionType: OptionType, strike: number, step: 1 | -1) => void
  /** Removes every open leg of a contract. Button hidden if omitted. */
  onRemove?: (optionType: OptionType, strike: number) => void
  /**
   * Whether the chain is on screen. Each time it becomes so, the list scrolls
   * to the ATM strike, because a hidden list cannot be measured or scrolled.
   */
  active?: boolean
  /** Overrides the scroll box's size where the chain sits in a dialog. */
  className?: string
}

/** Delta | OI | LTP for calls, Strike | IV, then LTP | OI | Delta for puts. */
const COLUMNS =
  'grid-cols-[2.75rem_minmax(0,1fr)_4.25rem_4.75rem_3rem_4.25rem_minmax(0,1fr)_2.75rem]'
const CALL_COLUMNS = 'grid-cols-[2.75rem_minmax(0,1fr)_4.25rem]'
const PUT_COLUMNS = 'grid-cols-[4.25rem_minmax(0,1fr)_2.75rem]'

function quote(value: number | null | undefined, digits: number): string {
  return value === null || value === undefined || !Number.isFinite(value)
    ? '--'
    : formatIndian(value, digits)
}

/** The strike's implied volatility, read off its out-of-the-money side, which trades more. */
function strikeIv(row: OptionStrike, atmStrike: number | null): number | undefined {
  const callFirst = atmStrike === null || row.strike >= atmStrike
  const first = callFirst ? row.ce : row.pe
  const second = callFirst ? row.pe : row.ce
  return first?.implied_volatility ?? second?.implied_volatility
}

function HeldTag({ lots }: { lots: number | undefined }) {
  if (!lots) return null
  return (
    <span
      className={cn(
        'rounded-sm px-1 font-mono text-xs leading-4',
        lots > 0 ? 'bg-buy/15 text-buy' : 'bg-sell/15 text-sell'
      )}
      title={`${lots > 0 ? 'Long' : 'Short'} ${Math.abs(lots)} ${Math.abs(lots) === 1 ? 'lot' : 'lots'}`}
    >
      {lots > 0 ? `+${lots}` : lots}
    </span>
  )
}

/** A thin bar for open interest, as long as its share of the chain's largest. */
function OiBar({ oi, maxOi, side }: { oi: number | undefined; maxOi: number; side: OptionType }) {
  const share = oi !== undefined && maxOi > 0 ? Math.max(0, Math.min(1, oi / maxOi)) : 0
  return (
    <span
      className={cn('flex h-full items-center', side === 'CE' ? 'justify-end' : 'justify-start')}
      title={oi !== undefined ? `Open interest ${formatIndian(oi, 0)}` : undefined}
    >
      <span
        className={cn('h-1.5 rounded-full', side === 'CE' ? 'bg-loss/45' : 'bg-profit/45')}
        style={{ width: `${share * 100}%` }}
      />
    </span>
  )
}

const ICON_BUTTON =
  'inline-flex size-5.5 items-center justify-center rounded-sm border border-line bg-surface text-text-2 outline-none hover:bg-raised hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring'

/**
 * The selected expiry's option chain, calls left and puts right, with open
 * interest drawn as bars and the strike's implied volatility beside it.
 * Pointing at a contract, or tabbing into it, shows its B and S buttons, which
 * add one lot; for a contract already held it also shows the lots with minus
 * and plus, and a delete button. Strikes held carry their net lots.
 */
export function BuilderOptionChain({
  chain,
  expiry,
  atmStrike,
  legs,
  onAdd,
  onStepLots,
  onRemove,
  active = true,
  className,
}: BuilderOptionChainProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const atmRef = useRef<HTMLDivElement>(null)
  const centredFor = useRef<string | null>(null)
  const ready = chain !== null && chain.length > 0 && atmStrike !== null

  // Centre the ATM strike each time the chain comes on screen and once per
  // expiry while it stays open, so live updates never pull the list away from
  // where the trader has scrolled.
  useEffect(() => {
    if (!active) {
      centredFor.current = null
      return
    }
    if (!ready || centredFor.current === expiry) return
    const box = scrollRef.current
    const row = atmRef.current
    if (!box || !row) return
    box.scrollTop = row.offsetTop - box.clientHeight / 2 + row.clientHeight / 2
    centredFor.current = expiry
  }, [active, ready, expiry])

  if (chain === null) {
    return <p className="px-4 py-8 text-center text-sm text-text-2">Loading the option chain...</p>
  }
  if (chain.length === 0) {
    return (
      <p className="px-4 py-8 text-center text-sm text-text-2">
        No strikes are listed for {expiry}. Choose another expiry above.
      </p>
    )
  }

  const held = heldLots(legs, expiry)
  const maxOi = chain.reduce(
    (largest, row) => Math.max(largest, row.ce?.oi ?? 0, row.pe?.oi ?? 0),
    0
  )

  const actions = (optionType: OptionType, strike: number, contract: OptionData | null) => {
    if (!contract) return null
    const name = `${formatStrike(strike)} ${optionType}`
    const lots = held.get(`${strike}:${optionType}`)
    return (
      <span
        className={cn(
          'absolute inset-y-0 flex items-center gap-1 bg-surface/95 px-1.5 opacity-0 shadow-card transition-opacity',
          'group-hover:opacity-100 group-focus-within:opacity-100',
          optionType === 'CE' ? 'right-0' : 'left-0'
        )}
      >
        {(['BUY', 'SELL'] as const).map((side) => (
          <button
            key={side}
            type="button"
            aria-label={`${side === 'BUY' ? 'Buy' : 'Sell'} ${name} ${expiry}`}
            onClick={() => onAdd(side, optionType, strike)}
            className={cn(
              'inline-flex size-5.5 items-center justify-center rounded-sm border bg-surface font-mono text-xs font-medium outline-none',
              'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
              side === 'BUY'
                ? 'border-buy text-buy hover:bg-buy hover:text-on-fill'
                : 'border-sell text-sell hover:bg-sell hover:text-on-fill'
            )}
          >
            {side === 'BUY' ? 'B' : 'S'}
          </button>
        ))}
        {lots ? (
          <>
            {onStepLots && (
              <span className="inline-flex items-center gap-0.5">
                <button
                  type="button"
                  aria-label={`One lot fewer of ${name} ${expiry}`}
                  onClick={() => onStepLots(optionType, strike, -1)}
                  className={ICON_BUTTON}
                >
                  <Minus className="size-3" />
                </button>
                <span className="w-5 text-center font-mono text-xs text-foreground tabular-nums">
                  {Math.abs(lots)}
                </span>
                <button
                  type="button"
                  aria-label={`One lot more of ${name} ${expiry}`}
                  onClick={() => onStepLots(optionType, strike, 1)}
                  className={ICON_BUTTON}
                >
                  <Plus className="size-3" />
                </button>
              </span>
            )}
            {onRemove && (
              <button
                type="button"
                aria-label={`Remove ${name} ${expiry}`}
                onClick={() => onRemove(optionType, strike)}
                className={cn(ICON_BUTTON, 'text-loss hover:text-loss')}
              >
                <Trash2 className="size-3" />
              </button>
            )}
          </>
        ) : null}
      </span>
    )
  }

  return (
    <div
      ref={scrollRef}
      data-testid="builder-option-chain"
      className={cn('relative h-[36rem] min-w-0 overflow-y-auto', className)}
    >
      <div
        className={cn(
          'sticky top-0 z-10 grid items-center border-b bg-raised px-2 py-2 text-xs font-medium text-text-2',
          COLUMNS,
          RULE
        )}
      >
        <span>Delta</span>
        <span className="text-right">OI</span>
        <span className="text-right">Call LTP</span>
        <span className="text-center">Strike</span>
        <span className="text-center">IV</span>
        <span>Put LTP</span>
        <span>OI</span>
        <span className="text-right">Delta</span>
      </div>
      {chain.map((row) => {
        const atm = row.strike === atmStrike
        const callItm = atmStrike !== null && row.strike < atmStrike
        const putItm = atmStrike !== null && row.strike > atmStrike
        return (
          <div
            key={row.strike}
            ref={atm ? atmRef : undefined}
            data-testid={`chain-strike-${row.strike}`}
            className={cn(
              'grid items-center border-b px-2 font-mono text-xs tabular-nums',
              COLUMNS,
              RULE,
              atm && 'bg-brand-soft'
            )}
          >
            <div
              className={cn(
                'group relative col-span-3 grid h-10 items-center gap-x-2',
                CALL_COLUMNS,
                callItm && !atm && 'bg-warning-soft/40'
              )}
            >
              <span className="text-text-3">{quote(row.ce?.delta, 2)}</span>
              <OiBar oi={row.ce?.oi} maxOi={maxOi} side="CE" />
              <span className="flex items-center justify-end gap-1 text-foreground">
                <HeldTag lots={held.get(`${row.strike}:CE`)} />
                {quote(row.ce?.ltp, 2)}
              </span>
              {actions('CE', row.strike, row.ce)}
            </div>
            <span
              className={cn(
                'text-center text-sm font-semibold',
                atm ? 'text-brand' : 'text-foreground'
              )}
            >
              {formatStrike(row.strike)}
            </span>
            <span className="text-center text-text-3">{quote(strikeIv(row, atmStrike), 1)}</span>
            <div
              className={cn(
                'group relative col-span-3 grid h-10 items-center gap-x-2',
                PUT_COLUMNS,
                putItm && !atm && 'bg-warning-soft/40'
              )}
            >
              <span className="flex items-center gap-1 text-foreground">
                {quote(row.pe?.ltp, 2)}
                <HeldTag lots={held.get(`${row.strike}:PE`)} />
              </span>
              <OiBar oi={row.pe?.oi} maxOi={maxOi} side="PE" />
              <span className="text-right text-text-3">{quote(row.pe?.delta, 2)}</span>
              {actions('PE', row.strike, row.pe)}
            </div>
          </div>
        )
      })}
    </div>
  )
}
