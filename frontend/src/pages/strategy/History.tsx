// pages/strategy/History.tsx
// Past trades, strategy wise and combined: a P&L calendar, the running P&L and
// every trade by day.

import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ChevronDown, Download } from 'lucide-react'
import type { Chart } from 'openalgo-charts'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { getHistory, strategyQueryKeys } from '@/api/strategy_module'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { useThemeStore } from '@/stores/themeStore'
import type { RunMode } from '@/types/strategy_module'
import {
  buildHistory,
  type CalendarMonth,
  calendarMonths,
  type HistorySummary,
  historyCsv,
  istMidnightEpoch,
  istToday,
  shiftDate,
} from './historyData'
import { formatRupees, ModeSwitch, mtmToneClass } from './MtmChart'

const BROKERAGE_KEY = 'oa-strategy-history-brokerage'
const WEEKDAYS = [
  { id: 'sun', label: 'S' },
  { id: 'mon', label: 'M' },
  { id: 'tue', label: 'T' },
  { id: 'wed', label: 'W' },
  { id: 'thu', label: 'Th' },
  { id: 'fri', label: 'F' },
  { id: 'sat', label: 'S' },
] as const

function readBrokerage(): number {
  try {
    const value = Number(localStorage.getItem(BROKERAGE_KEY) ?? 0)
    return Number.isFinite(value) && value >= 0 ? value : 0
  } catch {
    return 0
  }
}

/** "23 Dec, 2026, 09:16 AM" in IST. */
function tradeTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  })
}

/** "23 DEC 26" */
function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  const month = new Date(Date.UTC(y, m - 1, d))
    .toLocaleString('en-IN', { month: 'short', timeZone: 'UTC' })
    .toUpperCase()
  return `${String(d).padStart(2, '0')} ${month} ${String(y).slice(2)}`
}

// ----------------------------------------------------------------- strategy picker

function StrategyPicker({
  strategies,
  selected,
  onChange,
}: {
  strategies: { id: number; name: string }[]
  /** null means every strategy. */
  selected: Set<number> | null
  onChange: (next: Set<number> | null) => void
}) {
  const [search, setSearch] = useState('')
  const isOn = (id: number) => selected === null || selected.has(id)
  const count = selected === null ? strategies.length : selected.size
  const label =
    selected === null || count === strategies.length
      ? 'All Selected'
      : count === 0
        ? 'None selected'
        : `${count} selected`
  const shown = strategies.filter((s) => s.name.toLowerCase().includes(search.toLowerCase()))

  const toggle = (id: number) => {
    const next = new Set(selected ?? strategies.map((s) => s.id))
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onChange(next.size === strategies.length ? null : next)
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className="w-56 justify-between" aria-label="Strategies">
          {label}
          <ChevronDown className="h-4 w-4 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-2">
        <Input
          placeholder="Search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="mb-2"
        />
        <div className="max-h-72 space-y-1 overflow-y-auto">
          <Label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-muted">
            <Checkbox
              checked={count === strategies.length}
              onCheckedChange={(checked) => onChange(checked ? null : new Set())}
            />
            Select All
          </Label>
          {shown.map((strategy) => (
            <Label
              key={strategy.id}
              className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 font-normal hover:bg-muted"
            >
              <Checkbox checked={isOn(strategy.id)} onCheckedChange={() => toggle(strategy.id)} />
              {strategy.name}
            </Label>
          ))}
          {shown.length === 0 && (
            <p className="px-2 py-3 text-sm text-muted-foreground">No strategy matches.</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

// ----------------------------------------------------------------- calendar

function cellClass(net: number | null, maxAbs: number): string {
  if (net === null) return 'bg-muted'
  if (Math.abs(net) < 1) return 'bg-sky-100 dark:bg-sky-900/40'
  const level = maxAbs > 0 ? Math.abs(net) / maxAbs : 0
  if (net > 0) {
    if (level > 0.66) return 'bg-green-700'
    if (level > 0.33) return 'bg-green-500'
    return 'bg-green-300 dark:bg-green-800'
  }
  if (level > 0.66) return 'bg-red-700'
  if (level > 0.33) return 'bg-red-500'
  return 'bg-red-300 dark:bg-red-800'
}

function PnlCalendar({ months, daily }: { months: CalendarMonth[]; daily: Map<string, number> }) {
  const maxAbs = Math.max(0, ...[...daily.values()].map((value) => Math.abs(value)))
  return (
    <div className="space-y-4">
      <div className="flex gap-1 overflow-x-auto pb-2">
        <div className="mt-6 grid grid-rows-7 gap-1 pr-1 text-xs text-muted-foreground">
          {WEEKDAYS.map((day) => (
            <span key={day.id} className="flex h-5 items-center">
              {day.label}
            </span>
          ))}
        </div>
        {months.map((month) => (
          <div key={month.label} className="pr-3">
            <p className="mb-1 h-5 text-center text-xs font-medium text-muted-foreground">
              {month.label}
            </p>
            <div className="flex gap-1">
              {month.weeks.map((week, w) => (
                <div key={w} className="grid grid-rows-7 gap-1">
                  {week.map((cell, d) =>
                    cell ? (
                      <span
                        key={cell.date}
                        data-testid={`day-${cell.date}`}
                        title={
                          cell.net === null
                            ? `${dayLabel(cell.date)}: no trades`
                            : `${dayLabel(cell.date)}: ${formatRupees(cell.net)}`
                        }
                        className={cn('h-5 w-5 rounded-sm', cellClass(cell.net, maxAbs))}
                      />
                    ) : (
                      <span key={`pad-${d}`} className="h-5 w-5" />
                    )
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-center gap-5 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm bg-red-600" /> Loss
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm bg-sky-100 dark:bg-sky-900/40" /> Breakeven
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm bg-green-600" /> Profit
        </span>
      </div>
    </div>
  )
}

// ----------------------------------------------------------------- running P&L

function CumulativeChart({ points }: { points: { date: string; value: number }[] }) {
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
        const last = points[points.length - 1].value
        const standing = last >= 0 ? colours.upColor : colours.downColor
        const created = core.createChart(container, {
          theme: { ...colours, lastPriceUp: standing, lastPriceDown: standing },
          priceAxisWidth: 72,
          ariaLabel: 'Running P&L',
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
        // Zero at the day before the first trade, so the curve starts flat.
        const first = istMidnightEpoch(points[0].date) - 86_400
        created
          .addSeries('baseline', {
            priceFormat: { type: 'custom', formatter: formatRupees },
            style: {
              baseValue: 0,
              topColor: colours.upColor,
              bottomColor: colours.downColor,
              areaTopColor: core.withAlpha(colours.upColor, 0.15),
              areaBottomColor: core.withAlpha(colours.downColor, 0.15),
              lineWidth: 2,
              priceLineVisible: false,
            },
          })
          .setData([
            { time: first, value: 0 },
            ...points.map((p) => ({ time: istMidnightEpoch(p.date), value: p.value })),
          ])
        created.fitContent()
      } catch {
        // The figures and the calendar still answer the question.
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

  return <div ref={host} className="h-72 w-full overflow-hidden rounded" />
}

// ----------------------------------------------------------------- trades

function TradeList({ summary }: { summary: HistorySummary }) {
  return (
    <Card>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="px-4 py-3 font-medium">Instrument</th>
                <th className="px-4 py-3 font-medium">Entry</th>
                <th className="px-4 py-3 font-medium">Entry Time</th>
                <th className="px-4 py-3 font-medium">Exit</th>
                <th className="px-4 py-3 font-medium">Exit Time</th>
                <th className="px-4 py-3 text-right font-medium">P&amp;L</th>
              </tr>
            </thead>
            <tbody>
              {summary.days.map((day) => (
                <DayRows key={day.date} day={day} />
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  )
}

function Side({ buy }: { buy: boolean }) {
  return (
    <span
      className={cn(
        'mr-2 inline-flex h-5 w-5 items-center justify-center rounded text-xs font-semibold',
        buy
          ? 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-400'
          : 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-400'
      )}
    >
      {buy ? 'B' : 'S'}
    </span>
  )
}

function DayRows({ day }: { day: HistorySummary['days'][number] }) {
  return (
    <>
      <tr>
        <td colSpan={6} className="px-4 pt-6 pb-2">
          <div className="flex items-center gap-3">
            <div className="h-px flex-1 bg-border" />
            <span className="rounded-full border px-3 py-1 text-xs font-semibold">
              {dayLabel(day.date)}
            </span>
            <span className={cn('font-mono text-xs', mtmToneClass(day.net))}>
              {formatRupees(day.net)}
            </span>
            <div className="h-px flex-1 bg-border" />
          </div>
        </td>
      </tr>
      {day.runs.map((group) => (
        <RunRows key={group.run.id} group={group} />
      ))}
    </>
  )
}

function RunRows({ group }: { group: HistorySummary['days'][number]['runs'][number] }) {
  return (
    <>
      <tr className="border-b bg-muted/40">
        <td colSpan={5} className="px-4 py-3">
          <span className="font-semibold">{group.run.strategy_name}</span>
          <span className="ml-2 text-xs text-muted-foreground">in {group.run.underlying}</span>
          {group.run.broker && (
            <span className="ml-4 text-xs text-muted-foreground">
              traded with {group.run.broker}
            </span>
          )}
          <Badge variant="outline" className="ml-3">
            {group.run.mode === 'live' ? 'Live' : 'Sandbox'}
          </Badge>
        </td>
        <td className={cn('px-4 py-3 text-right font-mono font-semibold', mtmToneClass(group.net))}>
          {formatRupees(group.net)}
        </td>
      </tr>
      {group.trades.map((trade) => (
        <tr key={`${trade.entry_order_id}-${trade.exit_order_id}`} className="border-b">
          <td className="px-4 py-3">
            {trade.symbol} <span className="text-muted-foreground">x {trade.qty}</span>
          </td>
          <td className="px-4 py-3 font-mono">
            <Side buy={trade.side === 'long'} />
            {trade.entry_price.toFixed(2)}
          </td>
          <td className="px-4 py-3 text-muted-foreground">{tradeTime(trade.entry_time)}</td>
          <td className="px-4 py-3 font-mono">
            <Side buy={trade.side !== 'long'} />
            {trade.exit_price.toFixed(2)}
          </td>
          <td className="px-4 py-3 text-muted-foreground">{tradeTime(trade.exit_time)}</td>
          <td className={cn('px-4 py-3 text-right font-mono', mtmToneClass(trade.net))}>
            {formatRupees(trade.net)}
          </td>
        </tr>
      ))}
    </>
  )
}

// ----------------------------------------------------------------- page

export default function StrategyHistory() {
  const navigate = useNavigate()
  const today = istToday()
  const [start, setStart] = useState(() => shiftDate(today, -90))
  const [end, setEnd] = useState(today)
  const [mode, setMode] = useState<RunMode>('live')
  const [selected, setSelected] = useState<Set<number> | null>(null)
  const [brokeragePerOrder, setBrokeragePerOrder] = useState(readBrokerage)
  const [includeBrokerage, setIncludeBrokerage] = useState(true)
  const [includeTaxes, setIncludeTaxes] = useState(true)

  const query = {
    start,
    end,
    mode,
    strategyIds: selected === null ? undefined : [...selected].sort((a, b) => a - b),
  }
  const history = useQuery({
    queryKey: strategyQueryKeys.history(query),
    queryFn: () => getHistory(query),
    enabled: start <= end,
  })

  const summary = useMemo(
    () =>
      history.data
        ? buildHistory(history.data, { brokeragePerOrder, includeBrokerage, includeTaxes })
        : null,
    [history.data, brokeragePerOrder, includeBrokerage, includeTaxes]
  )
  const months = useMemo(
    () => (summary && start <= end ? calendarMonths(start, end, summary.daily) : []),
    [summary, start, end]
  )

  const changeBrokerage = (value: string) => {
    const amount = Math.max(0, Number(value) || 0)
    setBrokeragePerOrder(amount)
    try {
      localStorage.setItem(BROKERAGE_KEY, String(amount))
    } catch {
      // A browser that refuses storage just forgets the figure next time.
    }
  }

  const download = () => {
    if (!summary) return
    const blob = new Blob([historyCsv(summary)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `strategy-history-${mode}-${start}-to-${end}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Back to strategies"
          onClick={() => navigate('/strategy')}
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <h1 className="text-2xl font-bold tracking-tight">History</h1>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Strategies</p>
          <StrategyPicker
            strategies={history.data?.strategies ?? []}
            selected={selected}
            onChange={setSelected}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="history-start">Start Date</Label>
          <Input
            id="history-start"
            type="date"
            value={start}
            max={end}
            onChange={(event) => event.target.value && setStart(event.target.value)}
            className="w-44"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="history-end">End Date</Label>
          <Input
            id="history-end"
            type="date"
            value={end}
            min={start}
            max={today}
            onChange={(event) => event.target.value && setEnd(event.target.value)}
            className="w-44"
          />
        </div>
        <ModeSwitch value={mode} onChange={setMode} />
        <Button
          variant="ghost"
          className="ml-auto"
          onClick={download}
          disabled={!summary || summary.tradeCount === 0}
        >
          <Download className="mr-2 h-4 w-4" />
          Download .csv
        </Button>
      </div>

      {start > end ? (
        <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          The start date is after the end date.
        </p>
      ) : history.isError ? (
        <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          The trade history could not be loaded. Try again in a moment.
        </p>
      ) : !summary ? (
        <p className="py-12 text-center text-sm text-muted-foreground">Loading...</p>
      ) : (
        <>
          <Card>
            <CardContent className="space-y-6 py-6">
              <div className="flex flex-wrap items-start gap-10">
                <div>
                  <p className="text-sm text-muted-foreground">P&amp;L</p>
                  <p
                    data-testid="history-pnl"
                    className={cn('font-mono text-2xl font-semibold', mtmToneClass(summary.net))}
                  >
                    {formatRupees(summary.net)}
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label className="flex items-center gap-2">
                    Include Brokerage
                    <Switch checked={includeBrokerage} onCheckedChange={setIncludeBrokerage} />
                  </Label>
                  <div className="flex items-center gap-2">
                    <Input
                      type="number"
                      min={0}
                      step="0.01"
                      aria-label="Brokerage per order"
                      value={brokeragePerOrder}
                      onChange={(event) => changeBrokerage(event.target.value)}
                      className="h-8 w-24"
                    />
                    <span className="text-xs text-muted-foreground">
                      per order, plus GST: {formatRupees(summary.brokerage)}
                    </span>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label className="flex items-center gap-2">
                    Taxes &amp; charges
                    <Switch checked={includeTaxes} onCheckedChange={setIncludeTaxes} />
                  </Label>
                  <p data-testid="history-taxes" className="font-mono text-base">
                    {formatRupees(summary.taxes)}
                  </p>
                </div>
                <div className="space-y-1.5">
                  <p className="text-sm text-muted-foreground">Trades</p>
                  <p className="font-mono text-base">{summary.tradeCount}</p>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Taxes and charges are estimated from the published statutory rates, and brokerage
                from the figure above. They are not your broker&apos;s contract note.
              </p>
              {summary.tradeCount === 0 ? (
                <p className="rounded-md border border-dashed py-12 text-center text-sm text-muted-foreground">
                  No {mode === 'live' ? 'Live' : 'Sandbox'} trades in this range for the strategies
                  selected.
                </p>
              ) : (
                <div className="grid gap-6 lg:grid-cols-2">
                  <div className="rounded-md border p-4">
                    <PnlCalendar months={months} daily={summary.daily} />
                  </div>
                  <div className="rounded-md border p-4">
                    <CumulativeChart points={summary.cumulative} />
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
          {summary.tradeCount > 0 && <TradeList summary={summary} />}
        </>
      )}
    </div>
  )
}
