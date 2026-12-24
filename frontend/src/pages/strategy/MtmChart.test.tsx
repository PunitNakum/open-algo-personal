import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rest = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}))

const charts = vi.hoisted(() => ({ series: [] as { type: string; data: unknown[] }[] }))

vi.mock('@/api/client', () => ({
  webClient: rest,
  apiClient: { get: vi.fn(), post: vi.fn() },
  authClient: { post: vi.fn() },
  fetchCSRFToken: vi.fn(),
  default: { get: vi.fn(), post: vi.fn() },
}))

vi.mock('@/utils/toast', () => ({
  showToast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

vi.mock('openalgo-charts', () => ({
  lightTheme: { downColor: '#ef4444', upColor: '#22c55e', axisText: '#666' },
  darkTheme: { downColor: '#ef4444', upColor: '#22c55e', axisText: '#999' },
  withAlpha: (colour: string) => colour,
  createChart: () => ({
    addSeries: (type: string) => {
      const entry = { type, data: [] as unknown[] }
      charts.series.push(entry)
      return {
        setData: (data: unknown[]) => {
          entry.data = data
        },
      }
    },
    addPriceLine: vi.fn(),
    fitContent: vi.fn(),
    destroy: vi.fn(),
  }),
}))

import StrategyList from './List'
import { formatEpochClock, formatRupees } from './MtmChart'

// 09:15 and 09:16 IST on 24 Dec 2026, in UTC seconds.
const T0 = Date.UTC(2026, 11, 24, 3, 45) / 1000
const T1 = T0 + 60

const strategy = {
  id: 7,
  name: 'NIFTY STBT',
  strategy_kind: 'batch',
  direction: 'both',
  universe_tab: 'weekly_monthly',
  underlying: 'NIFTY',
  underlying_exchange: 'NSE_INDEX',
  strategy_type: 'intraday',
  entry_time: null,
  exit_time: null,
  product: 'NRML',
  pricetype: 'MARKET',
  overall_sl_mtm: null,
  overall_target_mtm: null,
  lock_profit: null,
  trail_sl_to_entry: false,
  scheduler: null,
  live_enabled: true,
  webhook_locked: false,
  webhook_ip_allowlist: null,
  daily_loss_limit_inr: null,
  status: 'stopped',
  current_run_id: null,
  created_at: '2026-12-24T03:00:00+00:00',
  updated_at: '2026-12-24T03:00:00+00:00',
  last_finalized_run: null,
}

function curve(mtm: number, openPositions = 0) {
  return {
    points: [
      { time: T0, mtm: 300, drawdown: 0 },
      { time: T1, mtm, drawdown: mtm - 300 },
    ],
    mtm,
    min: { value: Math.min(300, mtm), time: mtm < 300 ? T1 : T0 },
    max: { value: 300, time: T0 },
    max_drawdown: Math.min(0, mtm - 300),
    open_positions: openPositions,
    strategies: [],
  }
}

const empty = {
  points: [],
  mtm: 0,
  min: null,
  max: null,
  max_drawdown: 0,
  open_positions: 0,
  strategies: [],
}

function routes(extra: Record<string, (params: Record<string, string>) => unknown> = {}) {
  rest.get.mockImplementation((url: string, config?: { params?: Record<string, string> }) => {
    const params = config?.params ?? {}
    if (url === '/strategy/api/strategies') {
      return Promise.resolve({ data: { data: [strategy] } })
    }
    if (url === '/strategy/api/strategies/mtm') {
      const mode = params.mode
      const data = mode === 'sandbox' ? curve(5000) : curve(-2963.49, 6)
      return Promise.resolve({ data: { data, mode, modes: ['live', 'sandbox'] } })
    }
    const handler = extra[url]
    if (handler) return Promise.resolve({ data: handler(params) })
    return Promise.reject(new Error(`Unexpected GET ${url}`))
  })
}

function renderList() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StrategyList />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  rest.get.mockReset()
  charts.series = []
})

describe('formatting', () => {
  it('writes rupees with Indian grouping and the sign in front', () => {
    expect(formatRupees(-1185775.5)).toBe('-\u20b911,85,775.50')
    expect(formatRupees(3386.25)).toBe('\u20b93,386.25')
    expect(formatRupees(null)).toBe('--')
  })

  it('reads chart times as IST clock times', () => {
    expect(formatEpochClock(T0)).toBe('09:15')
  })
})

describe('total MTM row', () => {
  it('shows the live total and its open positions by default', async () => {
    routes()
    renderList()

    await waitFor(() =>
      expect(screen.getByTestId('total-mtm')).toHaveTextContent('-\u20b92,963.49')
    )
    expect(screen.getByText(/6 open positions\./)).toBeInTheDocument()
    expect(rest.get).toHaveBeenCalledWith('/strategy/api/strategies/mtm', {
      params: { mode: 'live' },
    })
  })

  it('switches to the sandbox total without adding the two together', async () => {
    routes()
    renderList()
    await waitFor(() =>
      expect(screen.getByTestId('total-mtm')).toHaveTextContent('-\u20b92,963.49')
    )

    fireEvent.click(screen.getByRole('button', { name: 'Sandbox' }))

    await waitFor(() => expect(screen.getByTestId('total-mtm')).toHaveTextContent('\u20b95,000.00'))
    expect(screen.getByTestId('total-mtm')).not.toHaveTextContent('2,036')
  })

  it('opens the total chart with the day figures and both series', async () => {
    routes()
    renderList()
    fireEvent.click(await screen.findByRole('button', { name: 'Show the total MTM chart' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Total MTM')).toBeInTheDocument()
    expect(within(dialog).getByText("Today's MTM")).toBeInTheDocument()
    expect(within(dialog).getByText('Min MTM')).toBeInTheDocument()
    expect(within(dialog).getAllByText('at 09:16').length).toBeGreaterThan(0)
    expect(within(dialog).getByText('Max Drawdown')).toBeInTheDocument()
    expect(within(dialog).getByText('-\u20b93,263.49')).toBeInTheDocument()

    await waitFor(() => expect(charts.series.map((s) => s.type)).toEqual(['baseline', 'line']))
    expect(charts.series[1].data).toEqual([
      { time: T0, value: 300 },
      { time: T1, value: -2963.49 },
    ])
  })
})

describe('strategy MTM chart', () => {
  it("opens from the strategy's row and shows a switch when it ran in both modes", async () => {
    const seen: Record<string, string>[] = []
    routes({
      '/strategy/api/strategies/7/mtm': (params) => {
        seen.push(params)
        const mode = params.mode ?? 'live'
        return {
          data: mode === 'live' ? curve(2470.42, 4) : curve(-10),
          mode,
          modes: ['live', 'sandbox'],
        }
      },
    })
    renderList()

    fireEvent.click(
      await screen.findByRole('button', { name: 'Show the MTM chart for NIFTY STBT' })
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('NIFTY STBT MTM')).toBeInTheDocument()
    await waitFor(() => expect(within(dialog).getByText('\u20b92,470.42')).toBeInTheDocument())
    expect(seen[0]).toEqual({})

    fireEvent.click(within(dialog).getByRole('button', { name: 'Sandbox' }))
    await waitFor(() =>
      expect(within(dialog).getAllByText('-\u20b910.00').length).toBeGreaterThan(0)
    )
    expect(seen.at(-1)).toEqual({ mode: 'sandbox' })
  })

  it('says plainly when nothing was recorded today', async () => {
    routes({
      '/strategy/api/strategies/7/mtm': () => ({ data: empty, mode: null, modes: [] }),
    })
    renderList()

    fireEvent.click(
      await screen.findByRole('button', { name: 'Show the MTM chart for NIFTY STBT' })
    )
    const dialog = await screen.findByRole('dialog')
    expect(
      await within(dialog).findByText(
        'No MTM recorded today. The chart fills in once a minute while a strategy runs.'
      )
    ).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Sandbox' })).toBeNull()
    expect(charts.series).toEqual([])
  })
})
