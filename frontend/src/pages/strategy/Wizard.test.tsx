import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rest = vi.hoisted(() => ({ patch: vi.fn(), post: vi.fn() }))

vi.mock('@/api/client', () => ({
  webClient: { get: vi.fn(), post: rest.post, patch: rest.patch, delete: vi.fn() },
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
    useExpiryResolution: () => ({
      expiries: ['29-DEC-26'],
      resolve: () => '29-DEC-26',
      isLoading: false,
      error: null,
    }),
    useOptionStrikes: () => ({
      strikes: [25300],
      atmStrike: 25300,
      resolvedExpiry: '29-DEC-26',
      exchange: 'NSE_INDEX',
      isLoading: false,
      error: null,
    }),
    useLotSize: () => ({ lotSize: 65, isLoading: false, error: null }),
    useUnderlyingSearch: () => ({ results: [], isLoading: false, error: null }),
  }
})

vi.mock('@/utils/toast', () => ({
  showToast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useThemeStore } from '@/stores/themeStore'
import type { SchedulerConfig, Strategy } from '@/types/strategy_module'
import StrategyWizard from './Wizard'

function strategy(scheduler: SchedulerConfig): Strategy {
  return {
    id: 7,
    name: 'NIFTY 1 DTE',
    strategy_kind: 'batch',
    direction: 'both',
    universe_tab: 'weekly_monthly',
    underlying: 'NIFTY',
    underlying_exchange: 'NSE_INDEX',
    strategy_type: 'intraday',
    entry_time: '09:20',
    exit_time: '15:10',
    product: 'NRML',
    pricetype: 'MARKET',
    overall_sl_mtm: null,
    overall_target_mtm: null,
    lock_profit: null,
    trail_sl_to_entry: false,
    scheduler,
    live_enabled: false,
    webhook_locked: false,
    webhook_ip_allowlist: null,
    daily_loss_limit_inr: null,
    status: 'stopped',
    current_run_id: null,
    created_at: '2026-12-20T03:45:00+00:00',
    updated_at: '2026-12-20T03:45:00+00:00',
    legs: [
      {
        id: 1,
        segment: 'options',
        position: 'S',
        lots: 1,
        option_type: 'CE',
        strike_mode: 'atm',
        atm_offset: 'ATM',
        expiry: 'weekly',
      },
    ],
  }
}

const SCHEDULED: SchedulerConfig = {
  enabled: true,
  days: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
  start_time: '09:15',
  auto_stop_time: '15:20',
  default_mode: 'live',
}

function renderWizard(editing: Strategy) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StrategyWizard editing={editing} />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function sentScheduler(): SchedulerConfig {
  const [, payload] = rest.patch.mock.calls[0] as [string, { scheduler: SchedulerConfig }]
  return payload.scheduler
}

beforeEach(() => {
  rest.patch.mockReset()
  rest.patch.mockImplementation((_url: string, payload: object) =>
    Promise.resolve({ data: { data: { ...strategy(SCHEDULED), ...payload } } })
  )
})

describe('DTE-wise deployment in the scheduler', () => {
  it('sends the DTE days chosen and keeps them in order', async () => {
    const user = userEvent.setup()
    renderWizard(strategy(SCHEDULED))

    await user.click(screen.getByRole('button', { name: '2 DTE' }))
    await user.click(screen.getByRole('button', { name: '0 DTE' }))
    expect(screen.getByRole('button', { name: 'Every day' })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
    expect(screen.getByText(/Starts only on 0, 2 DTE/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(rest.patch).toHaveBeenCalledTimes(1))
    expect(sentScheduler().dte).toEqual([0, 2])
  })

  it('keeps a saved choice, and Every day clears it', async () => {
    const user = userEvent.setup()
    renderWizard(strategy({ ...SCHEDULED, dte: [1] }))

    expect(screen.getByRole('button', { name: '1 DTE' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Every day' }))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(rest.patch).toHaveBeenCalledTimes(1))
    expect(sentScheduler().dte).toEqual([])
  })

  it('treats a strategy saved before DTE existed as every day', () => {
    renderWizard(strategy(SCHEDULED))

    expect(screen.getByRole('button', { name: 'Every day' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByText('Starts every scheduled day.')).toBeInTheDocument()
  })
})

describe('where a scheduled run starts', () => {
  it('leaves the mode to the server, which reads its own switch on save', async () => {
    const user = userEvent.setup()
    renderWizard(strategy(SCHEDULED))

    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(rest.patch).toHaveBeenCalledTimes(1))
    expect(sentScheduler()).not.toHaveProperty('default_mode')
  })

  it.each([
    ['live', 'Scheduled runs start in Live'],
    ['analyzer', 'Scheduled runs start in Sandbox'],
  ] as const)('says the runs start where OpenAlgo is switched (%s)', (mode, text) => {
    useThemeStore.setState({ appMode: mode })
    renderWizard(strategy(SCHEDULED))

    expect(screen.getByTestId('scheduler-destination')).toHaveTextContent(text)
    useThemeStore.setState({ appMode: 'live' })
  })
})
