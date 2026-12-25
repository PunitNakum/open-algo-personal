import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { StrategyLeg } from '@/lib/strategyMath'
import { PositionBook } from './PositionBook'
import { legMtm, positionBookTotals } from './positionFigures'

function leg(overrides: Partial<StrategyLeg>): StrategyLeg {
  return {
    id: 'leg',
    segment: 'OPTION',
    side: 'SELL',
    lots: 1,
    lotSize: 65,
    expiry: '29DEC26',
    strike: 25_450,
    optionType: 'CE',
    price: 85.75,
    iv: 10,
    active: true,
    symbol: 'NIFTY29DEC2625450CE',
    ...overrides,
  }
}

const shortCall = leg({ id: 'short-call', marketPrice: 42.75 })
const longWing = leg({
  id: 'long-wing',
  side: 'BUY',
  strike: 26_600,
  price: 2,
  marketPrice: 1.5,
  symbol: 'NIFTY29DEC2626600CE',
})
const closedPut = leg({
  id: 'closed-put',
  strike: 25_300,
  optionType: 'PE',
  price: 70.75,
  exitPrice: 119.2,
  symbol: 'NIFTY29DEC2625300PE',
})

describe('position book figures', () => {
  it('values a held leg at its last price and a squared-off leg at its exit', () => {
    expect(legMtm(shortCall)).toBeCloseTo(2_795, 6)
    expect(legMtm(longWing)).toBeCloseTo(-32.5, 6)
    expect(legMtm(closedPut)).toBeCloseTo(-3_149.25, 6)
  })

  it('adds squared-off legs to realised and held legs to unrealised', () => {
    const totals = positionBookTotals([shortCall, longWing, closedPut])
    expect(totals.realised).toBeCloseTo(-3_149.25, 6)
    expect(totals.unrealised).toBeCloseTo(2_762.5, 6)
    expect(totals.total).toBeCloseTo(-386.75, 6)
  })

  it('leaves an excluded held leg out but always counts a squared-off one', () => {
    const totals = positionBookTotals([{ ...shortCall, active: false }, closedPut])
    expect(totals.unrealised).toBe(0)
    expect(totals.realised).toBeCloseTo(-3_149.25, 6)
  })

  it('reports an unknown unrealised figure while a held leg has no price', () => {
    const unpriced = leg({ id: 'unpriced', marketPrice: undefined })
    expect(legMtm(unpriced)).toBeNull()
    expect(positionBookTotals([unpriced, closedPut])).toEqual({
      realised: expect.closeTo(-3_149.25, 6),
      unrealised: null,
      total: null,
    })
  })
})

describe('PositionBook', () => {
  it('lists held legs first, then squared-off legs, with the totals', () => {
    render(<PositionBook legs={[closedPut, shortCall, longWing]} onToggleLeg={vi.fn()} />)

    const rows = screen.getAllByTestId('position-book-row')
    expect(rows.map((row) => row.textContent)).toEqual([
      'Sell 29DEC26 25,450 CE+2,795.001 lotAvg 85.75LTP 42.75',
      'Buy 29DEC26 26,600 CE-32.501 lotAvg 2.00LTP 1.50',
      '29DEC26 25,300 PE-3,149.25Sell 1 lotEntry 70.75Exit 119.20Squared off',
    ])
    const totals = within(screen.getByTestId('position-book-totals'))
    expect(totals.getByText('-3,149.25')).toBeInTheDocument()
    expect(totals.getByText('+2,762.50')).toBeInTheDocument()
    expect(totals.getByText('-386.75')).toBeInTheDocument()
  })

  it('toggles a held leg in or out of the analysis, and never a squared-off one', () => {
    const onToggleLeg = vi.fn()
    render(<PositionBook legs={[shortCall, closedPut]} onToggleLeg={onToggleLeg} />)

    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Include Sell 25,450 CE 29DEC26 in the analysis' })
    )
    expect(onToggleLeg).toHaveBeenCalledWith('short-call')
    expect(
      screen.getByRole('checkbox', { name: 'Sell 25,300 PE 29DEC26 is squared off' })
    ).toBeDisabled()
  })

  it('says how to add a position when there is none', () => {
    render(<PositionBook legs={[]} onToggleLeg={vi.fn()} />)
    expect(screen.getByText('No positions yet')).toBeInTheDocument()
  })
})
