import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const wsData = new Map<string, { symbol: string; exchange: string; data: { ltp?: number } }>()

vi.mock('@/hooks/useMarketData', () => ({
  useMarketData: () => ({ data: wsData, isConnected: true }),
}))

import { usePythonLivePnl } from './PythonMtmChart'

const liveLegs = {
  s1: {
    realized: 100,
    open_legs: [
      {
        symbol: 'NIFTY30DEC2626000CE',
        exchange: 'NFO',
        quantity: 75,
        avg_price: 100,
        last_price: 110,
      },
    ],
  },
}

describe('usePythonLivePnl', () => {
  it('values open legs at the streamed price when a tick has arrived', () => {
    wsData.clear()
    wsData.set('NFO:NIFTY30DEC2626000CE', {
      symbol: 'NIFTY30DEC2626000CE',
      exchange: 'NFO',
      data: { ltp: 120 },
    })
    const { result } = renderHook(() => usePythonLivePnl(liveLegs))
    // 100 realized + (120 - 100) * 75 unrealized
    expect(result.current.byStrategy.s1).toBe(1600)
    expect(result.current.totalMtm).toBe(1600)
  })

  it('falls back to the stored last price before any tick arrives', () => {
    wsData.clear()
    const { result } = renderHook(() => usePythonLivePnl(liveLegs))
    // 100 realized + (110 - 100) * 75 unrealized
    expect(result.current.totalMtm).toBe(850)
  })
})
