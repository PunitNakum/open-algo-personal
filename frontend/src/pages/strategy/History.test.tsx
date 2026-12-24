import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rest = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))

vi.mock('@/api/client', () => ({
  webClient: rest,
  apiClient: { get: vi.fn(), post: vi.fn() },
  authClient: { post: vi.fn() },
  fetchCSRFToken: vi.fn(),
  default: { get: vi.fn(), post: vi.fn() },
}))

vi.mock('openalgo-charts', () => ({
  lightTheme: { downColor: '#ef4444', upColor: '#22c55e', axisText: '#666' },
  darkTheme: { downColor: '#ef4444', upColor: '#22c55e', axisText: '#999' },
  withAlpha: (colour: string) => colour,
  createChart: () => ({
    addSeries: () => ({ setData: vi.fn() }),
    fitContent: vi.fn(),
    destroy: vi.fn(),
  }),
}))

import StrategyHistory from './History'

const strategies = [
  { id: 10, name: 'Capital Saver', underlying: 'NIFTY' },
  { id: 11, name: 'Sensex STBT', underlying: 'SENSEX' },
]

function runFor(id: number, strategyId: number, name: string, mode = 'live') {
  return {
    id,
    strategy_id: strategyId,
    strategy_name: name,
    underlying: 'NIFTY',
    mode,
    broker: 'kotak',
    started_at: '2026-12-23T03:45:00+00:00',
    stopped_at: '2026-12-23T09:40:00+00:00',
    trade_date: '2026-12-23',
  }
}

function fills(runId: number, startId: number, entry: number, exit: number, taxes = 0) {
  const base = {
    run_id: runId,
    leg_id: 1,
    broker_order_id: null,
    position_ref: null,
    symbol: 'NIFTY29DEC2625350CE',
    exchange: 'NFO',
    qty: 65,
    pricetype: 'MARKET',
    price: 0,
    trigger_price: 0,
    status: 'complete',
    filled_qty: 65,
    reject_reason: null,
    taxes,
  }
  return [
    {
      ...base,
      id: startId,
      kind: 'entry',
      action: 'SELL',
      avg_fill_price: entry,
      placed_at: '2026-12-23T03:46:00+00:00',
      filled_at: '2026-12-23T03:46:00+00:00',
    },
    {
      ...base,
      id: startId + 1,
      kind: 'exit_manual',
      action: 'BUY',
      avg_fill_price: exit,
      placed_at: '2026-12-23T07:06:00+00:00',
      filled_at: '2026-12-23T07:06:00+00:00',
    },
  ]
}

function serve() {
  rest.get.mockImplementation((url: string, config?: { params?: Record<string, string> }) => {
    if (url !== '/strategy/api/history') return Promise.reject(new Error(`Unexpected ${url}`))
    const params = config?.params ?? {}
    const mode = params.mode
    const ids = params.strategy_ids?.split(',').filter(Boolean).map(Number)
    let runs = [runFor(1, 10, 'Capital Saver'), runFor(2, 11, 'Sensex STBT')]
    let orders = [...fills(1, 100, 205, 200, 10), ...fills(2, 200, 100, 110, 5)]
    if (mode === 'sandbox') {
      runs = [runFor(3, 10, 'Capital Saver', 'sandbox')]
      orders = fills(3, 300, 50, 40)
    }
    if (ids) {
      runs = runs.filter((r) => ids.includes(r.strategy_id))
      orders = orders.filter((o) => runs.some((r) => r.id === o.run_id))
    }
    return Promise.resolve({
      data: { start: params.start, end: params.end, mode, strategies, runs, orders },
    })
  })
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StrategyHistory />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  rest.get.mockReset()
  localStorage.clear()
  serve()
})

describe('History page', () => {
  it('totals every strategy after estimated taxes and lists trades by day and strategy', async () => {
    renderPage()
    // Capital Saver: (205 - 200) * 65 = 325, less 20 of taxes. Sensex STBT:
    // (100 - 110) * 65 = -650, less 10. Net -355.
    await waitFor(() =>
      expect(screen.getByTestId('history-pnl')).toHaveTextContent('-\u20b9355.00')
    )
    expect(screen.getByTestId('history-taxes')).toHaveTextContent('\u20b930.00')
    expect(screen.getByText('23 DEC 26')).toBeInTheDocument()
    expect(screen.getByText('Capital Saver')).toBeInTheDocument()
    expect(screen.getByText('Sensex STBT')).toBeInTheDocument()
    expect(screen.getByTestId('day-2026-12-23')).toHaveAttribute(
      'title',
      '23 DEC 26: -\u20b9355.00'
    )
    expect(rest.get.mock.calls[0][1].params).not.toHaveProperty('strategy_ids')
  })

  it('takes the taxes out of the P&L only while they are switched on', async () => {
    renderPage()
    await waitFor(() =>
      expect(screen.getByTestId('history-pnl')).toHaveTextContent('-\u20b9355.00')
    )
    const toggle = screen.getAllByRole('switch')[1]
    fireEvent.click(toggle)
    await waitFor(() =>
      expect(screen.getByTestId('history-pnl')).toHaveTextContent('-\u20b9325.00')
    )
  })

  it('adds brokerage per order with GST once a figure is entered', async () => {
    renderPage()
    await waitFor(() =>
      expect(screen.getByTestId('history-pnl')).toHaveTextContent('-\u20b9355.00')
    )
    fireEvent.change(screen.getByLabelText('Brokerage per order'), { target: { value: '20' } })
    // Four orders at 20 plus 18 percent GST: 94.40.
    await waitFor(() =>
      expect(screen.getByTestId('history-pnl')).toHaveTextContent('-\u20b9449.40')
    )
    expect(localStorage.getItem('oa-strategy-history-brokerage')).toBe('20')
  })

  it('narrows to the strategies picked', async () => {
    renderPage()
    await waitFor(() =>
      expect(screen.getByTestId('history-pnl')).toHaveTextContent('-\u20b9355.00')
    )

    fireEvent.click(screen.getByRole('button', { name: 'Strategies' }))
    const option = await screen.findByText('Sensex STBT', { selector: 'label' })
    fireEvent.click(within(option).getByRole('checkbox'))

    await waitFor(() => expect(screen.getByTestId('history-pnl')).toHaveTextContent('\u20b9305.00'))
    expect(rest.get.mock.calls.at(-1)?.[1].params.strategy_ids).toBe('10')
  })

  it('shows Sandbox trades on their own, never added to Live', async () => {
    renderPage()
    await waitFor(() =>
      expect(screen.getByTestId('history-pnl')).toHaveTextContent('-\u20b9355.00')
    )
    fireEvent.click(screen.getByRole('button', { name: 'Sandbox' }))
    await waitFor(() => expect(screen.getByTestId('history-pnl')).toHaveTextContent('\u20b9650.00'))
    expect(rest.get.mock.calls.at(-1)?.[1].params.mode).toBe('sandbox')
  })

  it('says plainly when nothing traded', async () => {
    rest.get.mockImplementation((_url: string, config?: { params?: Record<string, string> }) =>
      Promise.resolve({
        data: { ...config?.params, strategies, runs: [], orders: [] },
      })
    )
    renderPage()
    expect(
      await screen.findByText('No Live trades in this range for the strategies selected.')
    ).toBeInTheDocument()
  })
})
