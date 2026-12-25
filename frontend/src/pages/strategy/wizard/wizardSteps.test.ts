import { describe, expect, it } from 'vitest'
import { wizardSteps } from './wizardSteps'

describe('wizardSteps', () => {
  it('leaves the alert filter out of a strategy that enters every leg together', () => {
    expect(wizardSteps(false).map((step) => step.key)).toEqual([
      'kind',
      'basics',
      'legs',
      'risk',
      'schedule',
    ])
  })

  it('puts the alert filter second for an alert-driven strategy', () => {
    expect(wizardSteps(true).map((step) => step.key)).toEqual([
      'kind',
      'direction',
      'basics',
      'legs',
      'risk',
      'schedule',
    ])
  })
})
