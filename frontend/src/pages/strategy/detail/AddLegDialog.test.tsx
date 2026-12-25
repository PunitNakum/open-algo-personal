import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rest = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
const liveHook = vi.hoisted(() => vi.fn())
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  webClient: { get: rest.get, post: rest.post, patch: vi.fn(), delete: vi.fn() },
  apiClient: { post: vi.fn(), get: vi.fn() },
  authClient: { post: vi.fn() },
  fetchCSRFToken: vi.fn(),
  default: { post: vi.fn(), get: vi.fn() },
}))

vi.mock('@/api/strategy_module', async () => {
  const actual =
    await vi.importActual<typeof import('@/api/strategy_module')>('@/api/strategy_module')
  return {
    ...actual,
    useStrategyLive: liveHook,
    useExpiryResolution: () => ({
      expiries: ['28-MAY-26'],
      resolve: () => '28-MAY-26',
      isLoading: false,
      error: null,
    }),
    useListedOptionChain: () => ({
      rows: [{ strike: 25000, ce: contract('NIFTY28MAY2625000CE', 101.5), pe: null }],
      atmStrike: 25000,
      error: null,
    }),
  }
})

vi.mock('@/utils/toast', () => ({ showToast: toast }))

import type { StrategyLiveState } from '@/api/strategy_module'
import type { OptionData } from '@/types/option-chain'
import type { Order, Run, Strategy } from '@/types/strategy_module'
import StrategyDetail from '../Detail'
import { LiveTab } from './LiveTab'

function contract(symbol: string, ltp: number): OptionData {
  return {
    symbol,
    label: '',
    ltp,
    bid: ltp,
    ask: ltp,
    bid_qty: 0,
    ask_qty: 0,
    open: ltp,
    high: ltp,
    low: ltp,
    prev_close: ltp,
    volume: 0,
    oi: 0,
    lotsize: 75,
    tick_size: 0.05,
    delta: 0.5,
  }
}

const strategy = {
  id: 7,
  name: 'NIFTY 1 DTE',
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
  live_enabled: false,
  webhook_locked: false,
  webhook_ip_allowlist: null,
  daily_loss_limit_inr: null,
  status: 'running',
  current_run_id: 42,
  created_at: '2026-05-28T03:45:00+00:00',
  updated_at: '2026-05-28T03:45:00+00:00',
  legs: [{ id: 1, segment: 'options', position: 'S', lots: 1, option_type: 'CE' }],
} satisfies Strategy

const live = {
  status: 'polling',
  runId: 42,
  checkpoint: null,
  legs: [],
  updatedAt: null,
  curve: [],
  isFetching: false,
  error: null,
  refresh: vi.fn(),
} satisfies StrategyLiveState

function run(mode: Run['mode']): Run {
  return {
    id: 42,
    strategy_id: 7,
    mode,
    broker: 'sandbox',
    started_at: '2026-05-28T03:50:00+00:00',
    stopped_at: null,
    stop_reason: null,
    pnl_realized: 0,
    pnl_peak: 0,
    pnl_trough: 0,
    trigger_source: 'manual',
    webhook_event_id: null,
  } as Run
}

function order(overrides: Partial<Order>): Order {
  return {
    id: 9,
    run_id: 42,
    leg_id: 1001,
    kind: 'entry',
    broker_order_id: 'SB-9',
    position_ref: 'ref-1001',
    symbol: 'NIFTY28MAY2625000CE',
    exchange: 'NFO',
    action: 'SELL',
    qty: 75,
    pricetype: 'MARKET',
    price: 0,
    trigger_price: 0,
    status: 'complete',
    placed_at: '2026-05-28T04:00:00+00:00',
    filled_at: '2026-05-28T04:00:01+00:00',
    avg_fill_price: 101.5,
    filled_qty: 75,
    reject_reason: null,
    ...overrides,
  }
}

function mockReads({
  detail = strategy as Strategy,
  runs = [run('sandbox')],
}: {
  detail?: Strategy
  runs?: Run[]
} = {}) {
  rest.get.mockImplementation((url: string) => {
    if (url === '/strategy/api/strategies/7') return Promise.resolve({ data: { data: detail } })
    if (url === '/strategy/api/strategies/7/runs') return Promise.resolve({ data: { data: runs } })
    return Promise.resolve({ data: { data: [] } })
  })
}

function renderDetail() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/strategy/7']}>
        <Routes>
          <Route path="/strategy/:strategyId" element={<StrategyDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

async function openChainAndSell(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Add leg' }))
  const dialog = await screen.findByRole('dialog')
  await user.click(within(dialog).getByRole('button', { name: 'Sell 25,000 CE 28MAY26' }))
  return dialog
}

beforeEach(() => {
  rest.get.mockReset()
  rest.post.mockReset()
  liveHook.mockReset()
  liveHook.mockReturnValue(live)
  for (const mock of Object.values(toast)) mock.mockReset()
})

describe('Add leg on a running strategy', () => {
  it('places the picked strike into the run in its own mode', async () => {
    mockReads()
    rest.post.mockResolvedValue({ data: { leg_id: 1001, broker_order_id: 'SB-9' } })
    const user = userEvent.setup()

    renderDetail()
    const dialog = await openChainAndSell(user)

    expect(within(dialog).getByTestId('add-leg-destination')).toHaveTextContent('Sandbox')
    expect(within(dialog).getByTestId('add-leg-symbol')).toHaveTextContent('NIFTY28MAY2625000CE')
    await user.clear(within(dialog).getByLabelText('Lots'))
    await user.type(within(dialog).getByLabelText('Lots'), '2')
    await user.type(within(dialog).getByLabelText('Stop loss (pts)'), '30')
    expect(within(dialog).getByText('Quantity 150 (2 lots)')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Sell in Sandbox' }))

    await waitFor(() =>
      expect(rest.post).toHaveBeenCalledWith('/strategy/api/strategies/7/legs', {
        symbol: 'NIFTY28MAY2625000CE',
        exchange: 'NFO',
        side: 'SELL',
        lots: 2,
        mode: 'sandbox',
        sl_pts: 30,
        target_pts: null,
      })
    )
    expect(toast.success).toHaveBeenCalledWith('Leg 1001 added: its entry order was placed.')
  })

  it('names Live on the order button of a live run', async () => {
    mockReads({ detail: { ...strategy, live_enabled: true }, runs: [run('live')] })
    const user = userEvent.setup()

    renderDetail()
    const dialog = await openChainAndSell(user)

    expect(within(dialog).getByTestId('add-leg-destination')).toHaveTextContent('Live')
    expect(within(dialog).getByRole('button', { name: 'Sell in Live' })).toBeInTheDocument()
  })

  it.each([
    ['Lots', '0', 'Lots must be a whole number from 1 to 50.'],
    ['Lots', '1.5', 'Lots must be a whole number from 1 to 50.'],
    ['Stop loss (pts)', '-4', 'Stop loss must be more than 0 points, or left empty for none.'],
    ['Target (pts)', 'abc', 'Target must be more than 0 points, or left empty for none.'],
  ])('refuses %s of %s before anything is sent', async (field, value, message) => {
    mockReads()
    const user = userEvent.setup()

    renderDetail()
    const dialog = await openChainAndSell(user)
    await user.clear(within(dialog).getByLabelText(field))
    await user.type(within(dialog).getByLabelText(field), value)

    expect(within(dialog).getByRole('alert')).toHaveTextContent(message)
    expect(within(dialog).getByRole('button', { name: 'Sell in Sandbox' })).toBeDisabled()
    expect(rest.post).not.toHaveBeenCalled()
  })

  it('shows a refused order inside the dialog and keeps it open', async () => {
    mockReads()
    rest.post.mockRejectedValue(
      new Error('The leg was added but its order was refused: Insufficient funds')
    )
    const user = userEvent.setup()

    renderDetail()
    const dialog = await openChainAndSell(user)
    await user.click(within(dialog).getByRole('button', { name: 'Sell in Sandbox' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Insufficient funds')
    expect(toast.success).not.toHaveBeenCalled()
    expect(live.refresh).toHaveBeenCalled()
  })

  it('waits for the run before offering the add', async () => {
    mockReads({ runs: [] })

    renderDetail()

    expect(await screen.findByRole('button', { name: 'Add leg' })).toBeDisabled()
  })

  it.each([
    ['a stopped strategy', { ...strategy, status: 'stopped', current_run_id: null }],
    ['a signal strategy', { ...strategy, strategy_kind: 'signal' }],
  ] as const)('is not offered on %s', async (_name, detail) => {
    mockReads({ detail: detail as Strategy })

    renderDetail()

    expect(await screen.findByText('NIFTY 1 DTE')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add leg' })).not.toBeInTheDocument()
  })
})

describe('a hand-added leg on the Live tab', () => {
  it('is listed after the configured legs with its own Close leg', () => {
    render(
      <LiveTab
        strategy={strategy}
        orders={[order({})]}
        live={live}
        lastRun={null}
        closingLegId={null}
        onCloseLeg={vi.fn()}
      />
    )

    const row = screen.getByText('1001').closest('tr')
    expect(row).not.toBeNull()
    const cells = within(row as HTMLElement)
    expect(cells.getByText('NIFTY28MAY2625000CE')).toBeInTheDocument()
    expect(cells.getByText('S')).toBeInTheDocument()
    expect(cells.getByRole('button', { name: 'Close leg' })).toBeEnabled()
  })

  it('is not invented for a signal strategy', () => {
    render(
      <LiveTab
        strategy={{ ...strategy, strategy_kind: 'signal' }}
        orders={[order({})]}
        live={live}
        lastRun={null}
        closingLegId={null}
        onCloseLeg={vi.fn()}
      />
    )

    expect(screen.queryByText('1001')).not.toBeInTheDocument()
  })
})
