import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { StrategyLeg } from '@/lib/strategyMath'
import type { OptionData, OptionStrike } from '@/types/option-chain'
import { BuilderOptionChain } from './BuilderOptionChain'
import { heldLots, removeContract, stepContractLots } from './positionFigures'

function contract(symbol: string, ltp: number, delta: number): OptionData {
  return {
    symbol,
    label: symbol,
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
    lotsize: 65,
    tick_size: 0.05,
    delta,
  }
}

const chain: OptionStrike[] = [
  {
    strike: 25_250,
    ce: contract('NIFTY29DEC2625250CE', 117.5, 0.54),
    pe: contract('NIFTY29DEC2625250PE', 94.2, -0.46),
  },
  {
    strike: 25_300,
    ce: contract('NIFTY29DEC2625300CE', 94.05, 0.46),
    pe: contract('NIFTY29DEC2625300PE', 121.2, -0.54),
  },
  { strike: 25_450, ce: contract('NIFTY29DEC2625450CE', 42.75, 0.24), pe: null },
]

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

describe('held lots', () => {
  it('nets the open legs of this expiry and ignores squared-off ones', () => {
    const held = heldLots(
      [
        leg({ id: 'a' }),
        leg({ id: 'b', side: 'BUY', lots: 3 }),
        leg({ id: 'c', strike: 25_300, optionType: 'PE', exitPrice: 119.2 }),
        leg({ id: 'd', expiry: '05JAN27' }),
      ],
      '29DEC26'
    )
    expect([...held.entries()]).toEqual([['25450:CE', 2]])
  })
})

describe('BuilderOptionChain', () => {
  it('lists each strike with call and put prices and marks the ATM strike', () => {
    render(
      <BuilderOptionChain
        chain={chain}
        expiry="29DEC26"
        atmStrike={25_300}
        legs={[]}
        onAdd={vi.fn()}
      />
    )
    const atm = screen.getByTestId('chain-strike-25300')
    // Delta, call LTP and its buttons, the strike, IV (none sent here), then the put side.
    expect(atm).toHaveTextContent('0.4694.05BS25,300--121.20-0.54BS')
    expect(atm.className).toContain('bg-brand-soft')
  })

  it('adds the contract a B or S button names', () => {
    const onAdd = vi.fn()
    render(
      <BuilderOptionChain
        chain={chain}
        expiry="29DEC26"
        atmStrike={25_300}
        legs={[]}
        onAdd={onAdd}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Buy 25,300 CE 29DEC26' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sell 25,250 PE 29DEC26' }))

    expect(onAdd.mock.calls).toEqual([
      ['BUY', 'CE', 25_300],
      ['SELL', 'PE', 25_250],
    ])
  })

  it('offers no button for a contract that is not listed', () => {
    render(
      <BuilderOptionChain
        chain={chain}
        expiry="29DEC26"
        atmStrike={25_300}
        legs={[]}
        onAdd={vi.fn()}
      />
    )
    const row = within(screen.getByTestId('chain-strike-25450'))
    expect(row.getByRole('button', { name: 'Buy 25,450 CE 29DEC26' })).toBeInTheDocument()
    expect(row.queryByRole('button', { name: 'Buy 25,450 PE 29DEC26' })).not.toBeInTheDocument()
  })

  it('shows the net lots held at a strike', () => {
    render(
      <BuilderOptionChain
        chain={chain}
        expiry="29DEC26"
        atmStrike={25_300}
        legs={[leg({})]}
        onAdd={vi.fn()}
      />
    )
    expect(
      within(screen.getByTestId('chain-strike-25450')).getByTitle('Short 1 lot')
    ).toHaveTextContent('-1')
  })

  it('says when the chain is loading or has no strikes', () => {
    const { rerender } = render(
      <BuilderOptionChain
        chain={null}
        expiry="29DEC26"
        atmStrike={null}
        legs={[]}
        onAdd={vi.fn()}
      />
    )
    expect(screen.getByText('Loading the option chain...')).toBeInTheDocument()
    rerender(
      <BuilderOptionChain chain={[]} expiry="29DEC26" atmStrike={null} legs={[]} onAdd={vi.fn()} />
    )
    expect(
      screen.getByText('No strikes are listed for 29DEC26. Choose another expiry above.')
    ).toBeInTheDocument()
  })
})

describe('lots from the option chain', () => {
  const legs = [
    leg({ id: 'short', lots: 2 }),
    leg({ id: 'closed', exitPrice: 80 }),
    leg({ id: 'other', strike: 25_300 }),
  ]

  it('adds a lot to the newest open leg of the contract', () => {
    const next = stepContractLots(legs, '29DEC26', 25_450, 'CE', 1)
    expect(next.map((item) => [item.id, item.lots])).toEqual([
      ['short', 3],
      ['closed', 1],
      ['other', 1],
    ])
  })

  it('removes a leg brought to zero lots and leaves squared-off legs alone', () => {
    const once = stepContractLots(legs, '29DEC26', 25_300, 'CE', -1)
    expect(once.map((item) => item.id)).toEqual(['short', 'closed'])
  })

  it('changes nothing for a contract with no open leg', () => {
    expect(stepContractLots(legs, '29DEC26', 25_250, 'PE', 1)).toBe(legs)
  })

  it('deletes every open leg of the contract but not a squared-off one', () => {
    expect(removeContract(legs, '29DEC26', 25_450, 'CE').map((item) => item.id)).toEqual([
      'closed',
      'other',
    ])
  })

  it('offers minus, plus and delete only on a contract that is held', () => {
    const onStepLots = vi.fn()
    const onRemove = vi.fn()
    render(
      <BuilderOptionChain
        chain={chain}
        expiry="29DEC26"
        atmStrike={25_300}
        legs={[leg({})]}
        onAdd={vi.fn()}
        onStepLots={onStepLots}
        onRemove={onRemove}
      />
    )
    expect(
      screen.queryByRole('button', { name: 'Remove 25,300 CE 29DEC26' })
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'One lot more of 25,450 CE 29DEC26' }))
    fireEvent.click(screen.getByRole('button', { name: 'One lot fewer of 25,450 CE 29DEC26' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove 25,450 CE 29DEC26' }))
    expect(onStepLots.mock.calls).toEqual([
      ['CE', 25_450, 1],
      ['CE', 25_450, -1],
    ])
    expect(onRemove.mock.calls).toEqual([['CE', 25_450]])
  })
})
