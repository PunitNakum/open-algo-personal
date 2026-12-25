/*
 * The New strategy form's steps, in the order they are filled in. Kept apart
 * from the step guide so the guide's file exports a component only.
 */

export type StepKey = 'kind' | 'direction' | 'basics' | 'legs' | 'risk' | 'schedule'

export interface WizardStep {
  key: StepKey
  /** The section's anchor. */
  id: string
  title: string
  /** One short line on what the step decides. */
  hint: string
}

export const STEP_IDS: Record<StepKey, string> = {
  kind: 'step-kind',
  direction: 'step-direction',
  basics: 'step-basics',
  legs: 'step-legs',
  risk: 'step-risk',
  schedule: 'step-schedule',
}

const ALL_STEPS: WizardStep[] = [
  { key: 'kind', id: STEP_IDS.kind, title: 'How it trades', hint: 'Together or on alerts' },
  {
    key: 'direction',
    id: STEP_IDS.direction,
    title: 'Which alerts',
    hint: 'Long, short or both',
  },
  { key: 'basics', id: STEP_IDS.basics, title: 'Name and timing', hint: 'Underlying, entry, exit' },
  { key: 'legs', id: STEP_IDS.legs, title: 'Legs', hint: 'What to buy and sell' },
  { key: 'risk', id: STEP_IDS.risk, title: 'Strategy risk', hint: 'Combined stop and target' },
  { key: 'schedule', id: STEP_IDS.schedule, title: 'Schedule', hint: 'Optional daily start' },
]

/** The steps a strategy of this kind shows: the alert filter only for alert-driven ones. */
export function wizardSteps(isSignal: boolean): WizardStep[] {
  return ALL_STEPS.filter((step) => isSignal || step.key !== 'direction')
}
