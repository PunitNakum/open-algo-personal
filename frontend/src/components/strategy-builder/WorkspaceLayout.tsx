import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { RULE } from './tags'

/** Every workspace panel is a card of its own, spaced from the next. */
const PANEL_CARD = 'min-w-0 overflow-hidden rounded-xl border border-line bg-surface shadow-card'

/** The left card's two main tabs: where legs come from, and the legs themselves. */
export type LeftTab = 'chain' | 'positions'

/** How legs are added on the Option Chain tab. */
export type AddTool = 'chain' | 'library' | 'add'

const ADD_TOOLS: Array<{ value: AddTool; label: string }> = [
  { value: 'chain', label: 'Option chain' },
  { value: 'library', label: 'Ready-made' },
  { value: 'add', label: 'Add manually' },
]

interface WorkspaceLayoutProps {
  /** The option chain to add legs from. */
  optionChain: ReactNode
  /** The ready-made strategies. */
  library: ReactNode
  /** The form that adds one leg. */
  addPosition: ReactNode
  /** The legs, or null before the first leg. */
  positions: ReactNode | null
  /** Every leg of a strategy run, open and squared off; shown under the legs when given. */
  positionBook?: ReactNode
  /** What the legs net and the Save and Execute buttons, under both tabs; null before the first leg. */
  actions: ReactNode | null
  /** The strategy at a glance, or null before the first leg. */
  summary: ReactNode | null
  /** The analysis tabs and their panels. */
  analysis: ReactNode
  /** The What-If sliders, shared by every tab. */
  whatIf: ReactNode
  /** The first-run card, shown in place of the analysis while there are no legs. */
  emptyCanvas: ReactNode
  legCount: number
  leftTab: LeftTab
  onLeftTabChange: (tab: LeftTab) => void
  addTool: AddTool
  onAddToolChange: (tool: AddTool) => void
}

function TabButton({
  selected,
  onClick,
  children,
}: {
  selected: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        'relative inline-flex flex-1 items-center justify-center gap-2 text-sm font-semibold whitespace-nowrap text-text-2 transition-colors outline-none hover:text-foreground',
        'after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-px after:h-0.5',
        'focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring',
        selected && 'text-foreground after:bg-brand'
      )}
    >
      {children}
    </button>
  )
}

/*
 * The builder's workspace. From 1024 it is two columns: on the left one card
 * with two tabs, Option Chain (the chain, the ready-made strategies or the
 * manual form) and Positions (the legs, and a run's position book), with what
 * the legs net and Save and Execute under both; on the right the strategy
 * summary over the analysis and the What-If sliders. Below 1024 it is one
 * column: the left card, then the summary, the analysis and the sliders.
 *
 * Every tool stays mounted when it is not shown, so a half-built leg in the
 * manual form is kept while the trader looks at the chain.
 */
export function WorkspaceLayout({
  optionChain,
  library,
  addPosition,
  positions,
  positionBook,
  actions,
  summary,
  analysis,
  whatIf,
  emptyCanvas,
  legCount,
  leftTab,
  onLeftTabChange,
  addTool,
  onAddToolChange,
}: WorkspaceLayoutProps) {
  const hasLegs = positions !== null
  const onChain = leftTab === 'chain'
  const tools: Record<AddTool, ReactNode> = { chain: optionChain, library, add: addPosition }

  return (
    <div className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(26rem,5fr)_minmax(0,7fr)] xl:gap-4">
      <div className={cn(PANEL_CARD, 'flex flex-col')}>
        <div className={cn('flex h-12 shrink-0 items-stretch border-b', RULE)}>
          <TabButton selected={onChain} onClick={() => onLeftTabChange('chain')}>
            Option Chain
          </TabButton>
          <TabButton selected={!onChain} onClick={() => onLeftTabChange('positions')}>
            Positions
            {legCount > 0 && (
              <span className="rounded-full bg-brand-soft px-1.5 font-mono text-xs leading-5 text-brand">
                {legCount}
              </span>
            )}
          </TabButton>
        </div>

        <section aria-label="Option Chain" className={onChain ? 'flex min-w-0 flex-col' : 'hidden'}>
          <div className={cn('flex shrink-0 items-center gap-1 border-b px-3 py-2', RULE)}>
            {ADD_TOOLS.map((tool) => (
              <button
                key={tool.value}
                type="button"
                aria-pressed={addTool === tool.value}
                onClick={() => onAddToolChange(tool.value)}
                className={cn(
                  'h-7 rounded-full px-3 text-xs font-medium text-text-2 transition-colors outline-none hover:bg-raised hover:text-foreground',
                  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
                  addTool === tool.value &&
                    'bg-brand-soft text-brand hover:bg-brand-soft hover:text-brand'
                )}
              >
                {tool.label}
              </button>
            ))}
          </div>
          {ADD_TOOLS.map((tool) => (
            <div
              key={tool.value}
              className={
                addTool === tool.value
                  ? cn(
                      'flex min-w-0 flex-col',
                      tool.value !== 'chain' && 'max-h-[36rem] overflow-y-auto'
                    )
                  : 'hidden'
              }
            >
              {tools[tool.value]}
            </div>
          ))}
        </section>

        <section
          aria-label="Positions"
          className={onChain ? 'hidden' : 'flex max-h-[40rem] min-w-0 flex-col overflow-y-auto'}
        >
          {hasLegs ? (
            positions
          ) : (
            <div className="flex flex-col items-center gap-1 px-4 py-10 text-center">
              <p className="text-sm text-text-2">No legs yet</p>
              <p className="text-xs text-text-3">
                Open the Option Chain tab and press B or S on a strike, or pick a ready-made
                strategy.
              </p>
            </div>
          )}
          {positionBook !== undefined && (
            <div className={cn('border-t', RULE)}>
              <h3 className="px-4 pt-3 text-sm font-semibold text-foreground">Position book</h3>
              {positionBook}
            </div>
          )}
        </section>

        {actions !== null && <div className={cn('border-t', RULE)}>{actions}</div>}
      </div>

      <div className="flex min-w-0 flex-col gap-3 xl:gap-4">
        {hasLegs ? (
          <>
            <div className={PANEL_CARD}>{summary}</div>
            <div className={cn(PANEL_CARD, 'flex flex-col')}>{analysis}</div>
            <div className={PANEL_CARD}>{whatIf}</div>
          </>
        ) : (
          <div
            className={cn(PANEL_CARD, 'flex min-h-80 items-center justify-center lg:min-h-[32rem]')}
          >
            {emptyCanvas}
          </div>
        )}
      </div>
    </div>
  )
}
