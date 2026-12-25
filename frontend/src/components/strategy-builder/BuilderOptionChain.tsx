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
  /** Overrides the scroll box's size where the chain sits in a dialog. */
  className?: string
}

function quote(value: number | null | undefined, digits: number): string {
  return value === null || value === undefined || !Number.isFinite(value)
    ? '--'
    : formatIndian(value, digits)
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

/**
 * The selected expiry's option chain, calls left and puts right. Pointing at
 * a strike, or tabbing into it, shows its B and S buttons, which add one lot
 * of that contract to the positions. Strikes already held carry their net
 * lots.
 */
export function BuilderOptionChain({
  chain,
  expiry,
  atmStrike,
  legs,
  onAdd,
  className,
}: BuilderOptionChainProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const atmRef = useRef<HTMLDivElement>(null)
  const centredFor = useRef<string | null>(null)
  const ready = chain !== null && chain.length > 0 && atmStrike !== null

  // Centre the ATM strike once per expiry, so live updates never pull the
  // list away from where the trader has scrolled.
  useEffect(() => {
    if (!ready || centredFor.current === expiry) return
    const box = scrollRef.current
    const row = atmRef.current
    if (!box || !row) return
    box.scrollTop = row.offsetTop - box.clientHeight / 2 + row.clientHeight / 2
    centredFor.current = expiry
  }, [ready, expiry])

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

  const sideButtons = (optionType: OptionType, strike: number, contract: OptionData | null) => {
    if (!contract) return null
    const name = `${formatStrike(strike)} ${optionType}`
    return (
      <span
        className={cn(
          'absolute inset-y-0 flex items-center gap-1 opacity-0 transition-opacity',
          'group-hover:opacity-100 group-focus-within:opacity-100',
          optionType === 'CE' ? 'right-1' : 'left-1'
        )}
      >
        {(['BUY', 'SELL'] as const).map((side) => (
          <button
            key={side}
            type="button"
            aria-label={`${side === 'BUY' ? 'Buy' : 'Sell'} ${name} ${expiry}`}
            onClick={() => onAdd(side, optionType, strike)}
            className={cn(
              'inline-flex size-6 items-center justify-center rounded-sm border bg-surface font-mono text-xs font-medium outline-none',
              'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
              side === 'BUY'
                ? 'border-buy text-buy hover:bg-buy hover:text-on-fill'
                : 'border-sell text-sell hover:bg-sell hover:text-on-fill'
            )}
          >
            {side === 'BUY' ? 'B' : 'S'}
          </button>
        ))}
      </span>
    )
  }

  return (
    <div
      ref={scrollRef}
      data-testid="builder-option-chain"
      className={cn(
        'relative h-[480px] min-w-0 overflow-y-auto lg:h-auto lg:min-h-0 lg:flex-1',
        className
      )}
    >
      <div
        className={cn(
          'sticky top-0 z-10 grid grid-cols-[2.5rem_1fr_4.5rem_1fr_2.5rem] items-center border-b bg-surface px-2 py-1.5 text-xs text-text-3',
          RULE
        )}
      >
        <span>Delta</span>
        <span className="text-right">Call LTP</span>
        <span className="text-center">Strike</span>
        <span>Put LTP</span>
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
              'grid grid-cols-[2.5rem_1fr_4.5rem_1fr_2.5rem] items-center border-b px-2 font-mono text-xs tabular-nums',
              RULE,
              atm && 'bg-brand-soft'
            )}
          >
            <div
              className={cn(
                'group relative col-span-2 grid h-9 grid-cols-[2.5rem_1fr] items-center',
                callItm && !atm && 'bg-warning-soft/40'
              )}
            >
              <span className="text-text-3">{quote(row.ce?.delta, 2)}</span>
              <span className="flex items-center justify-end gap-1 text-foreground">
                <HeldTag lots={held.get(`${row.strike}:CE`)} />
                {quote(row.ce?.ltp, 2)}
              </span>
              {sideButtons('CE', row.strike, row.ce)}
            </div>
            <span className={cn('text-center font-medium', atm ? 'text-brand' : 'text-foreground')}>
              {formatStrike(row.strike)}
            </span>
            <div
              className={cn(
                'group relative col-span-2 grid h-9 grid-cols-[1fr_2.5rem] items-center',
                putItm && !atm && 'bg-warning-soft/40'
              )}
            >
              <span className="flex items-center gap-1 text-foreground">
                {quote(row.pe?.ltp, 2)}
                <HeldTag lots={held.get(`${row.strike}:PE`)} />
              </span>
              <span className="text-right text-text-3">{quote(row.pe?.delta, 2)}</span>
              {sideButtons('PE', row.strike, row.pe)}
            </div>
          </div>
        )
      })}
    </div>
  )
}
