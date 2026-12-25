import { cn } from '@/lib/utils'
import type { WizardStep } from './wizardSteps'

/**
 * The list of the form's steps beside it from 1280 up: what each step is for,
 * in order, each a link that scrolls to its section. It stays in view while the
 * form scrolls, so a first-time user always sees how far the form goes.
 */
export function StepGuide({ steps }: { steps: WizardStep[] }) {
  return (
    <nav aria-label="Steps" className="sticky top-[calc(var(--tape-h)+4rem)] self-start">
      <ol className="flex flex-col gap-1">
        {steps.map((step, index) => (
          <li key={step.key}>
            <a
              href={`#${step.id}`}
              className={cn(
                'group flex gap-3 rounded-lg px-2 py-2 transition-colors duration-120',
                'hover:bg-raised focus-visible:outline-2 focus-visible:outline-ring'
              )}
            >
              <span
                aria-hidden="true"
                className="bg-brand-soft text-brand flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
              >
                {index + 1}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="text-foreground text-sm leading-6 font-medium">{step.title}</span>
                <span className="text-text-3 text-xs leading-4">{step.hint}</span>
              </span>
            </a>
          </li>
        ))}
      </ol>
    </nav>
  )
}
