import { Pencil, RotateCw, Save, Send, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { isLegClosed, isLegExecutable, type StrategyLeg, strikeMoneyness } from '@/lib/strategyMath'
import { formatIndian } from '@/lib/trading/format'
import { cn } from '@/lib/utils'
import { aggregatePositionGreeks, type LegGreeks } from './GreeksTab'
import { MICRO_LABEL, moneynessTagClass, RULE, sideChipClass } from './tags'

export interface PositionsPanelProps {
  legs: StrategyLeg[]
  onToggleLeg: (id: string) => void
  onToggleSide: (id: string) => void
  onEditLeg: (id: string) => void
  onRemoveLeg: (id: string) => void
  onToggleAll: (active: boolean) => void
  onReset: () => void

  probOfProfit: number | null
  maxProfit: number
  maxLoss: number
  breakevens: number[]
  totalPnl: number
  netCredit: number
  estPremium: number
  /** Broker-computed margin requirement. undefined while loading / unavailable. */
  marginRequired?: number | null
  isMarginLoading?: boolean
  /**
   * Whether the broker supports the /margin endpoint. `false` hides the row
   * entirely so we don't show a dash for a feature the broker can't provide.
   */
  marginSupported?: boolean | null
  /** ATM strike from the live chain — used to compute per-leg moneyness. */
  atmStrike?: number | null
  /** Common strike increment (e.g. 50 for NIFTY) — drives moneyness step count. */
  strikeStep?: number
  /**
   * Per-leg Greeks. When given, the panel repeats the Greeks tab's four
   * positional totals beside the payoff, so payoff and Greeks read together.
   */
  greeksByLeg?: Record<string, LegGreeks>

  /** Opens the Save Strategy dialog. Button hidden if omitted. */
  onSaveStrategy?: () => void
  /** Opens the Execute Basket dialog. Button hidden if omitted. */
  onExecute?: () => void
  /** True when editing an existing saved strategy (changes Save label to Update). */
  isUpdating?: boolean
  /** True when no broker session — disables Execute. */
  executeDisabled?: boolean
  formatCurrency: (value: number) => string
}

function formatPct(v: number): string {
  if (!Number.isFinite(v)) return '--'
  return `${v.toFixed(2)}%`
}

type Tone = 'profit' | 'loss' | 'neutral'

const TONE_TEXT: Record<Tone, string> = {
  profit: 'text-profit',
  loss: 'text-loss',
  neutral: 'text-foreground',
}

function signTone(value: number): Tone {
  return value > 0 ? 'profit' : value < 0 ? 'loss' : 'neutral'
}

/** A figure that may be unbounded: Unlimited for an infinite payoff. */
function boundedFigure(value: number, formatCurrency: (value: number) => string): string {
  if (Number.isFinite(value)) return formatCurrency(value)
  return Math.abs(value) === Infinity ? 'Unlimited' : '--'
}

/**
 * One figure of the summary: its name over its value. The name and the value
 * are adjacent siblings, so a reader (and a test) finds the value next to its name.
 */
function Metric({
  label,
  value,
  tone = 'neutral',
  hint,
  emphasis = false,
}: {
  label: string
  value: string
  tone?: Tone
  hint?: string
  emphasis?: boolean
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1" title={hint}>
      <dt className={MICRO_LABEL}>{label}</dt>
      <dd
        className={cn(
          'font-mono tabular-nums',
          emphasis
            ? cn(
                'w-fit rounded-md px-2 py-0.5 text-base leading-6 font-semibold whitespace-nowrap',
                tone === 'profit' && 'bg-profit/10',
                tone === 'loss' && 'bg-loss/10'
              )
            : 'text-sm leading-5 font-medium [overflow-wrap:anywhere]',
          TONE_TEXT[tone]
        )}
      >
        {value}
      </dd>
    </div>
  )
}

/**
 * The strategy at a glance, above the chart: what it can make and lose, where
 * it breaks even, how likely it is to profit, what it costs, and its Greeks.
 */
export function StrategySummary({
  legs,
  probOfProfit,
  maxProfit,
  maxLoss,
  breakevens,
  totalPnl,
  netCredit,
  estPremium,
  marginRequired,
  isMarginLoading,
  marginSupported,
  greeksByLeg,
  formatCurrency,
}: PositionsPanelProps) {
  // Risk / Reward: meaningful only when both ends are finite and on opposite
  // sides of zero. Unlimited strategies have no defined ratio.
  const riskReward =
    Number.isFinite(maxProfit) && Number.isFinite(maxLoss) && maxProfit > 0 && maxLoss < 0
      ? `1 : ${(Math.abs(maxProfit) / Math.abs(maxLoss)).toFixed(2)}`
      : 'NA'
  const positional = greeksByLeg ? aggregatePositionGreeks(legs, greeksByLeg) : null

  return (
    <div className="flex min-w-0 flex-col">
      <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)] xl:p-5">
        <div className="flex min-w-0 flex-col gap-3">
          <dl className="flex flex-wrap gap-x-4 gap-y-3">
            <Metric
              label="Max Profit"
              value={boundedFigure(maxProfit, formatCurrency)}
              tone="profit"
              emphasis
            />
            <Metric
              label="Max Loss"
              value={boundedFigure(maxLoss, formatCurrency)}
              tone="loss"
              emphasis
            />
          </dl>
          <div className="flex min-w-0 flex-col gap-1">
            <span className={MICRO_LABEL}>Breakevens</span>
            {breakevens.length > 0 ? (
              <span className="flex flex-wrap gap-1.5">
                {/* Breakevens are distinct prices (uniqueSorted roots), so each is its own key. */}
                {breakevens.map((b) => (
                  <span
                    key={b}
                    className="rounded-sm bg-raised px-1.5 font-mono text-xs leading-5 text-foreground tabular-nums"
                  >
                    {formatCurrency(b)}
                  </span>
                ))}
              </span>
            ) : (
              <span className="font-mono text-sm text-text-3">--</span>
            )}
          </div>
        </div>
        <dl
          className={cn(
            'grid min-w-0 grid-cols-2 content-start gap-3 sm:grid-cols-1 sm:border-l sm:pl-4',
            RULE
          )}
        >
          <Metric
            label="Prob. of Profit"
            value={probOfProfit === null ? '--' : formatPct(probOfProfit * 100)}
            hint="The chance the strategy ends in profit at expiry, from the current volatility."
          />
          <Metric
            label="Risk : Reward"
            value={riskReward}
            hint="Maximum loss against maximum profit."
          />
          <Metric label="Total P&L" value={formatCurrency(totalPnl)} tone={signTone(totalPnl)} />
        </dl>
        <dl
          className={cn(
            'grid min-w-0 grid-cols-2 content-start gap-3 sm:grid-cols-1 sm:border-l sm:pl-4',
            RULE
          )}
        >
          {marginSupported === true && (
            <Metric
              label="Margin Req."
              value={
                isMarginLoading
                  ? 'Calculating…'
                  : marginRequired !== null && marginRequired !== undefined
                    ? formatCurrency(marginRequired)
                    : '--'
              }
              hint="The margin your broker blocks to take these positions."
            />
          )}
          <Metric
            label="Net Credit"
            value={formatCurrency(netCredit)}
            tone={signTone(netCredit)}
            hint="Premium received minus premium paid. Negative means you pay."
          />
          <Metric label="Est. Premium" value={formatCurrency(Math.abs(estPremium))} />
        </dl>
      </div>
      {positional && legs.length > 0 && (
        <dl
          aria-label="Positional Greeks"
          className={cn(
            'grid grid-cols-2 gap-3 border-t bg-raised/40 px-4 py-2.5 sm:grid-cols-4 xl:px-5',
            RULE
          )}
        >
          {[
            { label: 'Delta', value: formatIndian(positional.delta, 2) },
            { label: 'Theta', value: formatIndian(positional.theta, 2) },
            { label: 'Gamma', value: formatIndian(positional.gamma, 6) },
            { label: 'Vega', value: formatIndian(positional.vega, 2) },
          ].map((item) => (
            <div key={item.label} className="flex min-w-0 items-baseline justify-between gap-2">
              <dt className={MICRO_LABEL}>{item.label}</dt>
              <dd className="font-mono text-xs leading-4 whitespace-nowrap text-foreground tabular-nums">
                {item.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}

/**
 * The legs being built: one row each with its side, contract, expiry, lots and
 * price, and, when given the callbacks, the Save and Execute actions. Checked
 * legs count in the payoff, Greeks and P&L; unchecked legs are left out.
 */
export function StrategyLegs(props: PositionsPanelProps) {
  const {
    legs,
    onToggleLeg,
    onToggleSide,
    onEditLeg,
    onRemoveLeg,
    onToggleAll,
    onReset,
    atmStrike = null,
    strikeStep = 0,
    formatCurrency,
  } = props
  const allSelected = legs.length > 0 && legs.every((l) => l.active)
  const activeCount = legs.filter((l) => l.active).length

  return (
    <div className="flex min-w-0 flex-col lg:h-full lg:min-h-0">
      <div className="flex shrink-0 items-center gap-3 px-4 pt-3 pb-2">
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <h3 className="text-base leading-6 font-semibold text-foreground">Positions</h3>
          <p className="min-w-0 text-xs text-text-3">
            {legs.length > 0 ? `${activeCount}/${legs.length} active` : 'No legs added yet'}
          </p>
        </div>
        <Button
          variant="ghost"
          size="xs"
          onClick={onReset}
          disabled={legs.length === 0}
          className="max-md:h-11"
        >
          <RotateCw className="size-3.5" />
          Reset
        </Button>
      </div>

      {legs.length > 0 && (
        <div
          className={cn(
            'grid shrink-0 grid-cols-[1rem_1.5rem_minmax(0,1fr)_auto_4.5rem] items-center gap-x-2.5 border-y bg-raised/60 px-4 py-1.5 max-md:h-11',
            RULE
          )}
        >
          <Checkbox
            checked={allSelected ? true : activeCount > 0 ? 'indeterminate' : false}
            onCheckedChange={() => onToggleAll(!allSelected)}
            title={allSelected ? 'Exclude all legs' : 'Include all legs'}
            aria-label="Select all"
          />
          <span className={MICRO_LABEL}>B/S</span>
          <span className={MICRO_LABEL}>Contract</span>
          <span className={cn(MICRO_LABEL, 'text-right')}>Price</span>
          <span className="sr-only">Actions</span>
        </div>
      )}

      <div className="flex min-w-0 flex-col lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
        {legs.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1 px-4 py-8 text-center">
            <p className="text-sm text-text-2">No legs yet</p>
            <p className="text-xs text-text-3">Pick a ready-made strategy or add a leg below</p>
          </div>
        ) : (
          <ul>
            {legs.map((leg) => {
              const isClosed = isLegClosed(leg)
              const sign = leg.side === 'BUY' ? 1 : -1
              const qty = leg.lots * leg.lotSize
              const realisedPnl = isClosed ? sign * ((leg.exitPrice ?? 0) - leg.price) * qty : 0
              const contract =
                leg.segment === 'OPTION' && leg.strike !== undefined && leg.optionType
                  ? `${leg.strike}${leg.optionType}`
                  : 'FUT'
              const m = strikeMoneyness(leg.strike, atmStrike, strikeStep, leg.optionType)
              return (
                <li
                  key={leg.id}
                  className={cn(
                    'grid min-h-14 grid-cols-[1rem_1.5rem_minmax(0,1fr)_auto_4.5rem] items-center gap-x-2.5 border-b px-4 py-2 transition-colors hover:bg-raised/60 md:min-h-12',
                    RULE,
                    !leg.active && !isClosed && 'bg-raised/40'
                  )}
                >
                  <Checkbox
                    checked={leg.active}
                    onCheckedChange={() => !isClosed && onToggleLeg(leg.id)}
                    disabled={isClosed}
                    title={
                      isClosed
                        ? 'Closed position'
                        : leg.active
                          ? 'Included in analysis: click to exclude'
                          : 'Excluded from analysis: click to include'
                    }
                    aria-label={leg.active ? 'Exclude leg' : 'Include leg'}
                  />
                  <button
                    type="button"
                    onClick={() => !isClosed && onToggleSide(leg.id)}
                    disabled={isClosed}
                    title={
                      isClosed
                        ? 'Closed position'
                        : `${leg.side === 'BUY' ? 'Buy' : 'Sell'}: click to flip to ${leg.side === 'BUY' ? 'Sell' : 'Buy'}`
                    }
                    aria-label={leg.side === 'BUY' ? 'Buy' : 'Sell'}
                    className={cn(
                      'size-6 transition-opacity outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                      isClosed
                        ? 'inline-flex shrink-0 cursor-not-allowed items-center justify-center rounded-sm bg-raised font-mono text-xs text-text-3'
                        : cn(sideChipClass(leg.side), 'cursor-pointer hover:opacity-88')
                    )}
                  >
                    {leg.side === 'BUY' ? 'B' : 'S'}
                  </button>

                  <div className="min-w-0">
                    <div
                      className={cn(
                        'flex flex-wrap items-center gap-x-1.5 font-mono text-sm leading-5 font-medium text-foreground',
                        (isClosed || !leg.active) && 'text-text-3 line-through'
                      )}
                    >
                      <span>{contract}</span>
                      {m && (
                        <span
                          className={moneynessTagClass(m.kind)}
                          title={
                            m.kind === 'ATM'
                              ? 'At the Money'
                              : m.kind === 'ITM'
                                ? `In the Money · ${Math.abs(m.steps)} ${Math.abs(m.steps) === 1 ? 'strike' : 'strikes'} from ATM`
                                : `Out of the Money · ${Math.abs(m.steps)} ${Math.abs(m.steps) === 1 ? 'strike' : 'strikes'} from ATM`
                          }
                        >
                          {m.label}
                        </span>
                      )}
                    </div>
                    <div className="flex gap-1.5 font-mono text-xs leading-4 text-text-3 tabular-nums">
                      <span>{leg.expiry}</span>
                      <span>
                        {leg.lots} {leg.lots === 1 ? 'lot' : 'lots'}
                      </span>
                    </div>
                  </div>

                  {/* Price, or the realised P&L of a closed leg */}
                  {isClosed ? (
                    <span
                      className={cn(
                        'text-right font-mono text-sm tabular-nums',
                        TONE_TEXT[signTone(realisedPnl)]
                      )}
                      title={`Entry ${formatCurrency(leg.price)} → Exit ${formatCurrency(leg.exitPrice ?? 0)}`}
                    >
                      {formatCurrency(realisedPnl)}
                    </span>
                  ) : (
                    <span
                      className="text-right font-mono text-sm text-foreground tabular-nums"
                      title={
                        leg.marketPrice !== undefined
                          ? `Current mark ${formatCurrency(leg.marketPrice)}`
                          : undefined
                      }
                    >
                      {formatCurrency(leg.price)}
                    </span>
                  )}

                  {/* Always visible, so touch can reach them. */}
                  <div className="flex items-center justify-end">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="max-md:size-11"
                      onClick={() => onEditLeg(leg.id)}
                      aria-label="Edit position"
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="text-loss hover:text-loss max-md:size-11"
                      onClick={() => onRemoveLeg(leg.id)}
                      aria-label="Remove position"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {(props.onSaveStrategy || props.onExecute) && <StrategyActions {...props} />}
    </div>
  )
}

/**
 * What the legs net (received or paid) and the Save and Execute buttons. It
 * sits under whichever tool is open, so the trader can save or trade without
 * switching back to the legs.
 */
export function StrategyActions({
  legs,
  netCredit,
  onSaveStrategy,
  onExecute,
  isUpdating = false,
  executeDisabled = false,
  formatCurrency,
}: PositionsPanelProps) {
  const executableCount = legs.filter(isLegExecutable).length
  return (
    <div
      className={cn(
        'flex shrink-0 flex-col gap-3 bg-surface px-4 py-3',
        'max-md:sticky max-md:bottom-[calc(3.5rem+env(safe-area-inset-bottom))] max-md:z-10'
      )}
    >
      {legs.length > 0 && (
        <p className="flex flex-wrap items-baseline justify-between gap-2 text-sm text-text-2">
          <span>{netCredit >= 0 ? 'You receive' : 'You pay'}</span>
          <span
            className={cn('font-mono font-semibold tabular-nums', TONE_TEXT[signTone(netCredit)])}
          >
            {formatCurrency(Math.abs(netCredit))}
          </span>
        </p>
      )}
      <div className="flex items-center gap-2">
        {onSaveStrategy && (
          <Button
            variant="outline"
            size="lg"
            onClick={onSaveStrategy}
            disabled={legs.length === 0}
            title={legs.length === 0 ? 'Add at least one leg to save' : ''}
            className="flex-1 max-md:h-11"
          >
            <Save />
            {isUpdating ? 'Update Strategy' : 'Save Strategy'}
          </Button>
        )}
        {onExecute && (
          <Button
            size="lg"
            onClick={onExecute}
            disabled={executableCount === 0 || executeDisabled}
            title={
              executableCount === 0
                ? 'Add at least one resolved active leg to execute'
                : executeDisabled
                  ? 'API key required'
                  : ''
            }
            className="flex-1 max-md:h-11"
          >
            <Send />
            Execute
          </Button>
        )}
      </div>
    </div>
  )
}

/** The legs over the summary, in one column: the two parts the builder places apart. */
export function PositionsPanel(props: PositionsPanelProps) {
  return (
    <div className="flex min-w-0 flex-col">
      <StrategyLegs {...props} />
      <StrategySummary {...props} />
    </div>
  )
}
