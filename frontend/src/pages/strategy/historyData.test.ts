import { describe, expect, it } from 'vitest'
import type { HistoryOrder, HistoryResponse, HistoryRun } from '@/api/strategy_module'
import {
  BROKERAGE_GST,
  buildHistory,
  calendarMonths,
  historyCsv,
  istMidnightEpoch,
  shiftDate,
} from './historyData'

function run(overrides: Partial<HistoryRun> = {}): HistoryRun {
  return {
    id: 1,
    strategy_id: 10,
    strategy_name: 'Capital Saver',
    underlying: 'NIFTY',
    mode: 'live',
    broker: 'kotak',
    started_at: '2026-12-23T03:45:00+00:00',
    stopped_at: '2026-12-23T09:40:00+00:00',
    trade_date: '2026-12-23',
    ...overrides,
  }
}

let nextId = 1
function fill(overrides: Partial<HistoryOrder> = {}): HistoryOrder {
  const id = nextId++
  return {
    id,
    run_id: 1,
    leg_id: 1,
    kind: 'entry',
    broker_order_id: `B${id}`,
    position_ref: null,
    symbol: 'NIFTY29DEC2625350CE',
    exchange: 'NFO',
    action: 'SELL',
    qty: 65,
    pricetype: 'MARKET',
    price: 0,
    trigger_price: 0,
    status: 'complete',
    placed_at: '2026-12-23T03:46:00+00:00',
    filled_at: '2026-12-23T03:46:00+00:00',
    avg_fill_price: 205,
    filled_qty: 65,
    reject_reason: null,
    taxes: 0,
    ...overrides,
  } as HistoryOrder
}

function response(runs: HistoryRun[], orders: HistoryOrder[]): HistoryResponse {
  return { start: '2026-12-01', end: '2026-12-24', mode: 'live', strategies: [], runs, orders }
}

const off = { brokeragePerOrder: 0, includeBrokerage: false, includeTaxes: false }

describe('buildHistory', () => {
  it('pairs a short entry with its exit and takes P&L from the fill prices', () => {
    const summary = buildHistory(
      response(
        [run()],
        [
          fill({ action: 'SELL', avg_fill_price: 205 }),
          fill({
            kind: 'exit_manual',
            action: 'BUY',
            avg_fill_price: 209.85,
            filled_at: '2026-12-23T07:06:00+00:00',
          }),
        ]
      ),
      off
    )
    expect(summary.tradeCount).toBe(1)
    expect(summary.gross).toBeCloseTo(-315.25, 2)
    expect(summary.net).toBeCloseTo(-315.25, 2)
    expect(summary.days[0].runs[0].trades[0].side).toBe('short')
  })

  it('shares a fill’s taxes and brokerage out by the quantity each trade took', () => {
    // One entry of 130 closed by two exits of 65: each trade carries half the
    // entry's taxes and one exit's, and half an order of brokerage on the entry.
    const summary = buildHistory(
      response(
        [run()],
        [
          fill({ qty: 130, filled_qty: 130, taxes: 40 }),
          fill({ kind: 'exit_sl', action: 'BUY', avg_fill_price: 200, taxes: 10 }),
          fill({ kind: 'exit_manual', action: 'BUY', avg_fill_price: 210, taxes: 12 }),
        ]
      ),
      { brokeragePerOrder: 20, includeBrokerage: true, includeTaxes: true }
    )
    const trades = summary.days[0].runs[0].trades
    expect(trades.map((t) => t.taxes)).toEqual([30, 32])
    const perOrder = 20 * (1 + BROKERAGE_GST)
    expect(summary.brokerage).toBeCloseTo(perOrder * 3, 6)
    expect(summary.taxes).toBe(62)
    expect(summary.net).toBeCloseTo(summary.gross - 62 - perOrder * 3, 6)
  })

  it('leaves each charge out of the P&L when it is switched off, but still totals it', () => {
    const orders = [
      fill({ taxes: 5 }),
      fill({ kind: 'exit_manual', action: 'BUY', avg_fill_price: 200, taxes: 7 }),
    ]
    const both = buildHistory(response([run()], orders), {
      brokeragePerOrder: 10,
      includeBrokerage: false,
      includeTaxes: false,
    })
    expect(both.net).toBeCloseTo(both.gross, 6)
    expect(both.taxes).toBe(12)
    expect(both.brokerage).toBeCloseTo(20 * (1 + BROKERAGE_GST), 6)
  })

  it('files an overnight trade under the day its run started, newest day first', () => {
    const summary = buildHistory(
      response(
        [
          run({ id: 1, trade_date: '2026-12-22', started_at: '2026-12-22T09:30:00+00:00' }),
          run({ id: 2, trade_date: '2026-12-23', started_at: '2026-12-23T03:45:00+00:00' }),
        ],
        [
          fill({ run_id: 1, avg_fill_price: 100 }),
          // Exits the next morning: still the 22nd's trade.
          fill({
            run_id: 1,
            kind: 'exit_manual',
            action: 'BUY',
            avg_fill_price: 90,
            filled_at: '2026-12-23T03:46:00+00:00',
          }),
          fill({ run_id: 2, avg_fill_price: 100 }),
          fill({ run_id: 2, kind: 'exit_manual', action: 'BUY', avg_fill_price: 104 }),
        ]
      ),
      off
    )
    expect(summary.days.map((d) => [d.date, d.net])).toEqual([
      ['2026-12-23', -260],
      ['2026-12-22', 650],
    ])
    expect(summary.cumulative).toEqual([
      { date: '2026-12-22', value: 650 },
      { date: '2026-12-23', value: 390 },
    ])
  })

  it('leaves an entry with no exit out of the P&L', () => {
    const summary = buildHistory(response([run()], [fill()]), off)
    expect(summary.tradeCount).toBe(0)
    expect(summary.days).toEqual([])
  })
})

describe('calendarMonths', () => {
  it('lays each month out in Sunday-first weeks and marks the traded days', () => {
    const months = calendarMonths('2026-11-15', '2026-12-24', new Map([['2026-12-23', -50]]))
    expect(months.map((m) => m.label)).toEqual(['NOV 26', 'DEC 26'])
    // 1 December 2026 is a Tuesday: two blank days before it.
    const december = months[1]
    expect(december.weeks[0].slice(0, 3)).toEqual([null, null, { date: '2026-12-01', net: null }])
    const traded = december.weeks.flat().find((cell) => cell?.date === '2026-12-23')
    expect(traded).toEqual({ date: '2026-12-23', net: -50 })
    expect(december.weeks.every((week) => week.length === 7)).toBe(true)
  })
})

describe('dates', () => {
  it('places a day at 00:00 IST on the chart axis', () => {
    expect(istMidnightEpoch('2026-12-24')).toBe(Date.UTC(2026, 11, 23, 18, 30) / 1000)
  })

  it('moves a day across a month end', () => {
    expect(shiftDate('2026-12-01', -1)).toBe('2026-11-30')
  })
})

describe('historyCsv', () => {
  it('writes one row per trade and quotes a name with a comma', () => {
    const summary = buildHistory(
      response(
        [run({ strategy_name: 'Iron, Condor' })],
        [fill(), fill({ kind: 'exit_manual', action: 'BUY', avg_fill_price: 200 })]
      ),
      off
    )
    const lines = historyCsv(summary).split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0].startsWith('Trade date,Strategy,Instrument')).toBe(true)
    expect(lines[1]).toContain('"Iron, Condor"')
    expect(lines[1]).toContain('325.00')
  })
})
