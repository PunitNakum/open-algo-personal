import { Checkbox } from '@/components/ui/checkbox'
import { isLegClosed, type StrategyLeg } from '@/lib/strategyMath'
import { formatIndian, formatStrike } from '@/lib/trading/format'
import { cn } from '@/lib/utils'
import { legMtm, positionBookTotals } from './positionFigures'
import { MICRO_LABEL, RULE } from './tags'

function toneClass(value: number | null): string {
  if (value === null || value === 0) return 'text-foreground'
  return value > 0 ? 'text-profit' : 'text-loss'
}

function signed(value: number | null): string {
  if (value === null) return '--'
  const text = formatIndian(Math.abs(value), 2)
  return value > 0 ? `+${text}` : value < 0 ? `-${text}` : text
}

function price(value: number | undefined): string {
  return value === undefined || !Number.isFinite(value) ? '--' : formatIndian(value, 2)
}

function contractName(leg: StrategyLeg): string {
  if (leg.segment === 'OPTION' && leg.strike !== undefined && leg.optionType) {
    return `${formatStrike(leg.strike)} ${leg.optionType}`
  }
  return 'FUT'
}

export interface PositionBookProps {
  legs: StrategyLeg[]
  onToggleLeg: (id: string) => void
}

/**
 * Every leg as a position: held legs with their average entry, last price and
 * live P&L, squared-off legs with their entry, exit and locked-in P&L, and the
 * realised, unrealised and total P&L underneath.
 */
export function PositionBook({ legs, onToggleLeg }: PositionBookProps) {
  if (legs.length === 0) {
    return (
      <div className="flex flex-col items-center gap-1 px-4 py-8 text-center">
        <p className="text-sm text-text-2">No positions yet</p>
        <p className="text-xs text-text-3">
          Add one from the option chain, a template or Add a Position.
        </p>
      </div>
    )
  }

  const held = legs.filter((leg) => !isLegClosed(leg))
  const squaredOff = legs.filter((leg) => isLegClosed(leg))
  const totals = positionBookTotals(legs)

  const row = (leg: StrategyLeg) => {
    const closed = isLegClosed(leg)
    const mtm = legMtm(leg)
    const sideWord = leg.side === 'BUY' ? 'Buy' : 'Sell'
    const name = contractName(leg)
    return (
      <li
        key={leg.id}
        data-testid="position-book-row"
        className={cn(
          'flex items-start gap-2 border-b px-3 py-2 last:border-b-0',
          RULE,
          closed && 'bg-raised/60'
        )}
      >
        <Checkbox
          className="mt-0.5"
          checked={leg.active}
          disabled={closed}
          onCheckedChange={() => !closed && onToggleLeg(leg.id)}
          aria-label={
            closed
              ? `${sideWord} ${name} ${leg.expiry} is squared off`
              : `Include ${sideWord} ${name} ${leg.expiry} in the analysis`
          }
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <p className="min-w-0 truncate text-sm leading-5">
              {!closed && (
                <span className={cn('font-medium', leg.side === 'BUY' ? 'text-buy' : 'text-sell')}>
                  {sideWord}{' '}
                </span>
              )}
              <span className={cn('font-mono', closed ? 'text-text-2' : 'text-foreground')}>
                {leg.expiry} {name}
              </span>
            </p>
            <span className={cn('shrink-0 font-mono text-sm tabular-nums', toneClass(mtm))}>
              {signed(mtm)}
            </span>
          </div>
          <p className="flex flex-wrap gap-x-2 font-mono text-xs leading-4 text-text-3 tabular-nums">
            {closed ? (
              <>
                <span>
                  {sideWord} {leg.lots} {leg.lots === 1 ? 'lot' : 'lots'}
                </span>
                <span>Entry {price(leg.price)}</span>
                <span>Exit {price(leg.exitPrice)}</span>
                <span className="text-text-2">Squared off</span>
              </>
            ) : (
              <>
                <span>
                  {leg.lots} {leg.lots === 1 ? 'lot' : 'lots'}
                </span>
                <span>Avg {price(leg.price)}</span>
                <span>LTP {price(leg.marketPrice)}</span>
              </>
            )}
          </p>
        </div>
      </li>
    )
  }

  return (
    <div className="flex min-w-0 flex-col">
      <ul aria-label="Open and squared-off positions" className="min-w-0">
        {held.map(row)}
        {squaredOff.map(row)}
      </ul>
      <dl
        data-testid="position-book-totals"
        className={cn('grid grid-cols-3 gap-2 border-t px-3 py-2.5', RULE)}
      >
        {(
          [
            ['Realised', totals.realised],
            ['Unrealised', totals.unrealised],
            ['Total', totals.total],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className={MICRO_LABEL}>{label}</dt>
            <dd className={cn('font-mono text-sm tabular-nums', toneClass(value))}>
              {signed(value)}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
