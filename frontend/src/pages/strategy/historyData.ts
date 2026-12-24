// pages/strategy/historyData.ts
// The History page's figures, from the runs and fills the server returns.

/**
 * **Trades are paired by `buildRoundTrips`**, the function the strategy's own
 * Trades tab uses, so History and that tab can never disagree about what a
 * trade made.
 *
 * **A fill's charges are shared out by quantity.** An entry of 130 closed by
 * two exits of 65 is two trades, and each carries half the entry's taxes.
 *
 * **Brokerage is per executed order, with 18 percent GST on it**, as a
 * contract note charges it. The taxes come from the server, estimated from
 * the published statutory rates; for a Live trade both are estimates.
 *
 * **A trade belongs to the day its run started** (`trade_date`, IST), so an
 * overnight position is the first day's trade.
 */

import {
  buildRoundTrips,
  type HistoryOrder,
  type HistoryResponse,
  type HistoryRun,
  type RoundTrip,
} from '@/api/strategy_module'

/** GST charged on brokerage. */
export const BROKERAGE_GST = 0.18

export interface ChargeOptions {
  /** Brokerage per executed order, before GST. */
  brokeragePerOrder: number
  includeBrokerage: boolean
  includeTaxes: boolean
}

export interface HistoryTrade extends RoundTrip {
  strategy_id: number
  strategy_name: string
  trade_date: string
  /** P&L from the fill prices alone. */
  gross: number
  taxes: number
  brokerage: number
  /** Gross less whichever charges are switched on. */
  net: number
}

export interface HistoryRunGroup {
  run: HistoryRun
  trades: HistoryTrade[]
  net: number
}

export interface HistoryDay {
  date: string
  net: number
  runs: HistoryRunGroup[]
}

export interface HistorySummary {
  gross: number
  taxes: number
  brokerage: number
  net: number
  tradeCount: number
  /** Newest first, as the list shows them. */
  days: HistoryDay[]
  /** Net P&L by trade date. */
  daily: Map<string, number>
  /** Running net P&L, oldest first, one point per trading day. */
  cumulative: { date: string; value: number }[]
}

function filledQty(order: HistoryOrder | undefined): number {
  if (!order) return 0
  const raw =
    order.filled_qty !== null && order.filled_qty !== undefined
      ? order.filled_qty
      : String(order.status).toLowerCase() === 'complete'
        ? order.qty
        : 0
  const qty = Number(raw ?? 0)
  return Number.isFinite(qty) && qty > 0 ? qty : 0
}

/** The part of a fill's cost one trade carries: its share of the quantity. */
function share(order: HistoryOrder | undefined, matched: number): number {
  const qty = filledQty(order)
  return qty > 0 ? Math.min(1, matched / qty) : 0
}

export function buildHistory(response: HistoryResponse, options: ChargeOptions): HistorySummary {
  const orders = new Map(response.orders.map((order) => [order.id, order]))
  const runs = new Map(response.runs.map((run) => [run.id, run]))
  const perOrder = Math.max(0, options.brokeragePerOrder || 0) * (1 + BROKERAGE_GST)

  const byRun = new Map<number, HistoryTrade[]>()
  let gross = 0
  let taxes = 0
  let brokerage = 0
  let net = 0
  let tradeCount = 0

  for (const trip of buildRoundTrips(response.orders)) {
    const run = runs.get(trip.run_id)
    if (!run) continue
    const entry = orders.get(trip.entry_order_id)
    const exit = orders.get(trip.exit_order_id)
    const entryShare = share(entry, trip.qty)
    const exitShare = share(exit, trip.qty)
    const tradeTaxes = (entry?.taxes ?? 0) * entryShare + (exit?.taxes ?? 0) * exitShare
    const tradeBrokerage = perOrder * (entryShare + exitShare)
    const tradeNet =
      trip.pnl -
      (options.includeTaxes ? tradeTaxes : 0) -
      (options.includeBrokerage ? tradeBrokerage : 0)

    const trade: HistoryTrade = {
      ...trip,
      strategy_id: run.strategy_id,
      strategy_name: run.strategy_name,
      trade_date: run.trade_date,
      gross: trip.pnl,
      taxes: tradeTaxes,
      brokerage: tradeBrokerage,
      net: tradeNet,
    }
    const list = byRun.get(run.id)
    if (list) list.push(trade)
    else byRun.set(run.id, [trade])

    gross += trip.pnl
    taxes += tradeTaxes
    brokerage += tradeBrokerage
    net += tradeNet
    tradeCount += 1
  }

  const byDate = new Map<string, HistoryRunGroup[]>()
  for (const run of response.runs) {
    const trades = byRun.get(run.id)
    if (!trades) continue
    trades.sort((a, b) => a.entry_time.localeCompare(b.entry_time))
    const group: HistoryRunGroup = {
      run,
      trades,
      net: trades.reduce((sum, trade) => sum + trade.net, 0),
    }
    const list = byDate.get(run.trade_date)
    if (list) list.push(group)
    else byDate.set(run.trade_date, [group])
  }

  const days: HistoryDay[] = [...byDate.entries()]
    .map(([date, groups]) => ({
      date,
      runs: groups.sort((a, b) => a.run.started_at.localeCompare(b.run.started_at)),
      net: groups.reduce((sum, group) => sum + group.net, 0),
    }))
    .sort((a, b) => b.date.localeCompare(a.date))

  const daily = new Map(days.map((day) => [day.date, day.net]))
  let running = 0
  const cumulative = [...days].reverse().map((day) => {
    running += day.net
    return { date: day.date, value: running }
  })

  return { gross, taxes, brokerage, net, tradeCount, days, daily, cumulative }
}

/** UTC epoch seconds of 00:00 IST on a YYYY-MM-DD day, for the chart's time axis. */
export function istMidnightEpoch(date: string): number {
  const [y, m, d] = date.split('-').map(Number)
  return Date.UTC(y, m - 1, d) / 1000 - (5 * 60 + 30) * 60
}

/** Today in IST, YYYY-MM-DD. */
export function istToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now)
}

/** A YYYY-MM-DD day moved by whole days. */
export function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

function csvCell(value: string | number): string {
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** The trades as a CSV file, one row per trade, newest day first. */
export function historyCsv(summary: HistorySummary): string {
  const header = [
    'Trade date',
    'Strategy',
    'Instrument',
    'Exchange',
    'Side',
    'Qty',
    'Entry price',
    'Entry time',
    'Exit price',
    'Exit time',
    'Gross P&L',
    'Taxes and charges',
    'Brokerage',
    'Net P&L',
  ]
  const rows = summary.days.flatMap((day) =>
    day.runs.flatMap((group) =>
      group.trades.map((trade) => [
        trade.trade_date,
        trade.strategy_name,
        trade.symbol,
        trade.exchange,
        trade.side === 'long' ? 'BUY' : 'SELL',
        trade.qty,
        trade.entry_price.toFixed(2),
        trade.entry_time,
        trade.exit_price.toFixed(2),
        trade.exit_time,
        trade.gross.toFixed(2),
        trade.taxes.toFixed(2),
        trade.brokerage.toFixed(2),
        trade.net.toFixed(2),
      ])
    )
  )
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\n')
}

export interface CalendarCell {
  date: string
  /** Net P&L that day, or null when nothing traded. */
  net: number | null
}

export interface CalendarMonth {
  /** e.g. "DEC 26" */
  label: string
  /** Columns of seven days, Sunday first; null pads days outside the month. */
  weeks: (CalendarCell | null)[][]
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

/** Every month the range touches, laid out for the P&L calendar. */
export function calendarMonths(
  start: string,
  end: string,
  daily: Map<string, number>
): CalendarMonth[] {
  const months: CalendarMonth[] = []
  let [year, month] = start.split('-').map(Number)
  const [endYear, endMonth] = end.split('-').map(Number)
  while (year < endYear || (year === endYear && month <= endMonth)) {
    const first = new Date(Date.UTC(year, month - 1, 1))
    const daysIn = new Date(Date.UTC(year, month, 0)).getUTCDate()
    const weeks: (CalendarCell | null)[][] = []
    let week: (CalendarCell | null)[] = Array(first.getUTCDay()).fill(null)
    for (let day = 1; day <= daysIn; day += 1) {
      const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      week.push({ date, net: daily.has(date) ? (daily.get(date) as number) : null })
      if (week.length === 7) {
        weeks.push(week)
        week = []
      }
    }
    if (week.length > 0) weeks.push([...week, ...Array(7 - week.length).fill(null)])
    months.push({ label: `${MONTHS[month - 1]} ${String(year).slice(2)}`, weeks })
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }
  return months
}
