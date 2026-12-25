import { isLegClosed, type StrategyLeg } from '@/lib/strategyMath'

/*
 * The figures behind the Positions and Option Chain tabs of the Strategy
 * Builder: each leg's P&L, the book's totals and the lots held per contract.
 */

export interface PositionBookTotals {
  /** P&L locked in by the squared-off legs. */
  realised: number
  /** Live P&L of the open legs in the analysis; null while any of them has no price. */
  unrealised: number | null
  /** Realised plus unrealised; null when unrealised is. */
  total: number | null
}

function quantity(leg: StrategyLeg): number {
  return leg.lots * leg.lotSize
}

function direction(leg: StrategyLeg): number {
  return leg.side === 'BUY' ? 1 : -1
}

/** A squared-off leg's locked-in P&L, or a held leg's live P&L; null when it has no price. */
export function legMtm(leg: StrategyLeg): number | null {
  if (isLegClosed(leg)) return direction(leg) * (leg.exitPrice - leg.price) * quantity(leg)
  if (leg.marketPrice === undefined || !Number.isFinite(leg.marketPrice)) return null
  return direction(leg) * (leg.marketPrice - leg.price) * quantity(leg)
}

/**
 * Realised, unrealised and total P&L of the legs in the analysis.
 *
 * A squared-off leg is always counted, because its P&L happened. A held leg
 * counts while it is included; one with no price yet makes the unrealised
 * figure unknown rather than zero.
 */
export function positionBookTotals(legs: StrategyLeg[]): PositionBookTotals {
  let realised = 0
  let unrealised: number | null = 0
  for (const leg of legs) {
    if (isLegClosed(leg)) {
      realised += legMtm(leg) ?? 0
      continue
    }
    if (!leg.active) continue
    const mtm = legMtm(leg)
    unrealised = mtm === null || unrealised === null ? null : unrealised + mtm
  }
  return { realised, unrealised, total: unrealised === null ? null : realised + unrealised }
}

/** Net lots held per contract of this expiry: +2 long, -1 short. Squared-off legs hold none. */
export function heldLots(legs: StrategyLeg[], expiry: string): Map<string, number> {
  const held = new Map<string, number>()
  for (const leg of legs) {
    if (isLegClosed(leg) || leg.segment !== 'OPTION' || leg.expiry !== expiry) continue
    if (leg.strike === undefined || !leg.optionType) continue
    const key = `${leg.strike}:${leg.optionType}`
    held.set(key, (held.get(key) ?? 0) + (leg.side === 'BUY' ? leg.lots : -leg.lots))
  }
  return held
}

function holdsContract(
  leg: StrategyLeg,
  expiry: string,
  strike: number,
  optionType: 'CE' | 'PE'
): boolean {
  return (
    !isLegClosed(leg) &&
    leg.segment === 'OPTION' &&
    leg.expiry === expiry &&
    leg.strike === strike &&
    leg.optionType === optionType
  )
}

/**
 * One lot more or fewer on the newest open leg of a contract, as the option
 * chain's plus and minus buttons do. A leg brought to zero lots is removed, and
 * a contract with no open leg is left as it is. Squared-off legs never change,
 * because their P&L has happened.
 */
export function stepContractLots(
  legs: StrategyLeg[],
  expiry: string,
  strike: number,
  optionType: 'CE' | 'PE',
  step: 1 | -1
): StrategyLeg[] {
  // A plain reverse scan: findLastIndex needs a newer lib target than ES2022.
  let index = -1
  for (let at = legs.length - 1; at >= 0; at -= 1) {
    if (holdsContract(legs[at], expiry, strike, optionType)) {
      index = at
      break
    }
  }
  if (index < 0) return legs
  const lots = legs[index].lots + step
  if (lots <= 0) return legs.filter((_, at) => at !== index)
  return legs.map((leg, at) => (at === index ? { ...leg, lots } : leg))
}

/** Every open leg of a contract removed, as the option chain's delete button does. */
export function removeContract(
  legs: StrategyLeg[],
  expiry: string,
  strike: number,
  optionType: 'CE' | 'PE'
): StrategyLeg[] {
  return legs.filter((leg) => !holdsContract(leg, expiry, strike, optionType))
}
