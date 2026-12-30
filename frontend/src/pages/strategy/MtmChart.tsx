// pages/strategy/MtmChart.tsx
// Today's MTM, for one strategy or every strategy added together.

/**
 * The chart is drawn by openalgo-charts the way `BacktestChart` drives it:
 * `createChart` on a host div, the app's theme tokens through
 * `buildChartTheme`, and a dynamic import so the strategy list never pays for
 * the charting bundle until somebody opens a chart.
 *
 * **Two series on one pane and one scale.** The drawdown is a baseline series
 * on zero that only ever fills downward in red, and the MTM line is drawn over
 * it in blue. Sharing the scale is the point: the reader sees how far below
 * the day's best the MTM stands at every minute.
 *
 * **Times are real UTC seconds.** The engine shows its axis in IST, so they go
 * in untouched.
 *
 * **Live and Sandbox are never added together.** The server answers one mode
 * at a time and lists the modes with a run today; a strategy run in both shows
 * a switch.
 */

import { useQuery } from '@tanstack/react-query'
import type { Chart } from 'openalgo-charts'
import { useEffect, useRef, useState } from 'react'
import {
  getStrategyMtm,
  getTotalMtm,
  MTM_POLL_MS,
  type MtmPoint,
  type MtmResponse,
  strategyQueryKeys,
} from '@/api/strategy_module'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { MISSING } from '@/lib/classes'
import { cn } from '@/lib/utils'
import { useThemeStore } from '@/stores/themeStore'
import type { RunMode } from '@/types/strategy_module'

/** Rupees with Indian digit grouping and two decimals: -₹2,963.49. */
export function formatRupees(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return MISSING
  const amount = Math.abs(value).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${value < 0 ? '-' : ''}\u20b9${amount}`
}

/** UTC epoch seconds as an IST wall clock, HH:MM. */
export function formatEpochClock(seconds: number | null | undefined): string {
  if (seconds == null) return MISSING
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(seconds * 1000))
}

export function mtmToneClass(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value) || value === 0) return ''
  return value > 0 ? 'text-green-600' : 'text-red-600'
}

export const MODE_LABEL: Record<RunMode, string> = { live: 'Live', sandbox: 'Sandbox' }

/** A two-button Live / Sandbox switch. */
export function ModeSwitch({
  value,
  onChange,
  modes = ['live', 'sandbox'],
}: {
  value: RunMode
  onChange: (mode: RunMode) => void
  modes?: RunMode[]
}) {
  return (
    <fieldset className="inline-flex rounded-md border border-border p-0.5">
      <legend className="sr-only">MTM mode</legend>
      {modes.map((mode) => (
        <Button
          key={mode}
          type="button"
          size="sm"
          variant={value === mode ? 'secondary' : 'ghost'}
          className="h-7 px-3"
          aria-pressed={value === mode}
          onClick={() => onChange(mode)}
        >
          {MODE_LABEL[mode]}
        </Button>
      ))}
    </fieldset>
  )
}

/** The total of every strategy in one mode. Shared by the list row and the chart. */
export function useTotalMtm(mode: RunMode) {
  return useQuery({
    queryKey: strategyQueryKeys.totalMtm(mode),
    queryFn: () => getTotalMtm(mode),
    refetchInterval: MTM_POLL_MS,
    staleTime: 15_000,
  })
}

function useStrategyMtm(id: number, mode: RunMode | null, enabled: boolean) {
  return useQuery({
    queryKey: strategyQueryKeys.strategyMtm(id, mode),
    queryFn: () => getStrategyMtm(id, mode),
    refetchInterval: enabled ? MTM_POLL_MS : false,
    enabled,
  })
}

function MtmCurveChart({ points }: { points: MtmPoint[] }) {
  const host = useRef<HTMLDivElement | null>(null)
  const mode = useThemeStore((state) => state.mode)
  const appMode = useThemeStore((state) => state.appMode)

  useEffect(() => {
    const container = host.current
    if (!container || points.length === 0) return

    let disposed = false
    let instance: Chart | null = null

    const build = async () => {
      try {
        const [core, theme] = await Promise.all([
          import('openalgo-charts'),
          import('@/lib/trading/chartTheme'),
        ])
        if (disposed) return

        const colours = theme.buildChartTheme(mode, appMode)
        const light = theme.isLightTheme(mode, appMode)
        const mtmColour = light ? '#2563eb' : '#60a5fa'
        const created = core.createChart(container, {
          theme: { ...colours, lastPriceUp: mtmColour, lastPriceDown: mtmColour },
          priceAxisWidth: 72,
          ariaLabel: "Today's MTM",
          timezone: 'Asia/Kolkata',
          shortcuts: false,
          timeNavigator: false,
          branding: false,
          timeScale: { minBarSpacing: 0.25 },
        })
        instance = created
        if (disposed) {
          created.destroy()
          instance = null
          return
        }

        const priceFormat = { type: 'custom', formatter: formatRupees } as const
        created
          .addSeries('baseline', {
            priceFormat,
            style: {
              baseValue: 0,
              topColor: core.withAlpha(colours.downColor, 0),
              bottomColor: core.withAlpha(colours.downColor, 0),
              areaTopColor: core.withAlpha(colours.downColor, 0.22),
              areaBottomColor: core.withAlpha(colours.downColor, 0.22),
              lineWidth: 1,
              title: 'Drawdown',
              lastValueVisible: false,
              priceLineVisible: false,
            },
          })
          .setData(points.map((p) => ({ time: p.time, value: p.drawdown })))
        created
          .addSeries('line', {
            priceFormat,
            style: {
              color: mtmColour,
              lineWidth: 2,
              title: 'MTM',
              lastValueVisible: true,
              priceLineVisible: false,
            },
          })
          .setData(points.map((p) => ({ time: p.time, value: p.mtm })))
        created.addPriceLine({
          id: 'mtm-zero',
          price: 0,
          color: colours.axisText,
          lineStyle: 'dashed',
          lineWidth: 1,
        })
        created.fitContent()
      } catch {
        // A chart that cannot be drawn must not take the dialog down with it:
        // the figures above it still answer the question.
        instance?.destroy()
        instance = null
      }
    }

    void build()
    return () => {
      disposed = true
      instance?.destroy()
      instance = null
    }
  }, [points, mode, appMode])

  return <div ref={host} className="h-80 w-full overflow-hidden rounded border border-border" />
}

function Figure({
  label,
  value,
  at,
  large = false,
}: {
  label: string
  value: number | null | undefined
  at?: number | null
  large?: boolean
}) {
  return (
    <div className="min-w-[8rem]">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={cn(
          'font-mono font-semibold',
          large ? 'text-2xl' : 'text-base',
          mtmToneClass(value)
        )}
      >
        {formatRupees(value)}
      </p>
      {at != null && <p className="text-xs text-muted-foreground">at {formatEpochClock(at)}</p>}
    </div>
  )
}

export function MtmBody({
  response,
  isLoading,
  isError,
}: {
  response: MtmResponse | undefined
  isLoading: boolean
  isError: boolean
}) {
  if (isError) {
    return (
      <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
        Today's MTM could not be loaded. It will try again in a moment.
      </p>
    )
  }
  if (isLoading || !response) {
    return <p className="py-12 text-center text-sm text-muted-foreground">Loading...</p>
  }
  const curve = response.data
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-6">
        <Figure label="Today's MTM" value={curve.mtm} large />
        <Figure label="Min MTM" value={curve.min?.value} at={curve.min?.time} />
        <Figure label="Max MTM" value={curve.max?.value} at={curve.max?.time} />
        <Figure label="Max Drawdown" value={curve.max_drawdown} />
      </div>
      {curve.points.length === 0 ? (
        <p className="rounded-md border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
          No MTM recorded today. The chart fills in once a minute while a strategy runs.
        </p>
      ) : (
        <>
          <div className="flex items-center gap-4 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-blue-600 dark:bg-blue-400" />
              MTM
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-red-500/30" />
              Drawdown
            </span>
          </div>
          <MtmCurveChart points={curve.points} />
        </>
      )}
    </div>
  )
}

/** Today's MTM of every strategy in one mode, in a dialog. */
export function TotalMtmDialog({
  open,
  onOpenChange,
  mode,
  onModeChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: RunMode
  onModeChange: (mode: RunMode) => void
}) {
  const query = useTotalMtm(mode)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-3 pr-6">
            <DialogTitle>Total MTM</DialogTitle>
            <ModeSwitch value={mode} onChange={onModeChange} />
          </div>
          <DialogDescription>
            Every {MODE_LABEL[mode]} strategy added together, today, minute by minute.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <MtmBody response={query.data} isLoading={query.isLoading} isError={query.isError} />
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Today's MTM of one strategy, in a dialog. */
export function StrategyMtmDialog({
  strategy,
  onOpenChange,
}: {
  strategy: { id: number; name: string } | null
  onOpenChange: (open: boolean) => void
}) {
  const [mode, setMode] = useState<RunMode | null>(null)
  const open = strategy !== null
  const query = useStrategyMtm(strategy?.id ?? 0, mode, open)
  const shown = query.data?.mode ?? mode
  const modes = query.data?.modes ?? []

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setMode(null)
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-3 pr-6">
            <DialogTitle>{strategy?.name ?? 'Strategy'} MTM</DialogTitle>
            {modes.length > 1 && shown && (
              <ModeSwitch value={shown} onChange={setMode} modes={modes} />
            )}
          </div>
          <DialogDescription>
            {shown
              ? `Today's ${MODE_LABEL[shown]} MTM, minute by minute.`
              : "Today's MTM, minute by minute."}
          </DialogDescription>
        </DialogHeader>
        {open && (
          <MtmBody response={query.data} isLoading={query.isLoading} isError={query.isError} />
        )}
      </DialogContent>
    </Dialog>
  )
}
