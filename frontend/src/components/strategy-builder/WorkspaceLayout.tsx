import { type ReactNode, useState } from 'react'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { LG_UP_QUERY, XL_UP_QUERY } from '@/lib/breakpoints'
import { cn } from '@/lib/utils'
import { RULE } from './tags'

type LeftPanel = 'positions' | 'library' | 'add'

/** What the left column shows: the option chain, the position book, or Library and Add a Position. */
export type LeftTab = 'chain' | 'book' | 'library'

const LEFT_TABS: Array<{ value: LeftTab; label: string }> = [
  { value: 'chain', label: 'Option Chain' },
  { value: 'book', label: 'Positions' },
  { value: 'library', label: 'Library' },
]

interface WorkspaceLayoutProps {
  /** The Strategy Library. */
  library: ReactNode
  /** Add a Position. */
  addPosition: ReactNode
  /** The analysis tabs and their panels. */
  analysis: ReactNode
  /** The What-If strip, shared by every tab. */
  whatIf: ReactNode
  /** The Positions panel, or null before the first leg (the builder renders none). */
  positions: ReactNode | null
  /** The first-run card, shown in place of the analysis and Positions while there are no legs. */
  emptyCanvas: ReactNode
  /** Leg count for the switch's Positions label. */
  legCount: number
  /** The option chain to add legs from; with positionBook, gives the left column its tabs. */
  optionChain?: ReactNode
  /** Every leg as a position, open and squared off. */
  positionBook?: ReactNode
  /** The left column's tab, when it has tabs. */
  leftTab?: LeftTab
  onLeftTabChange?: (tab: LeftTab) => void
}

const SWITCH_ITEMS: Array<{ value: LeftPanel; label: string }> = [
  { value: 'positions', label: 'Positions' },
  { value: 'library', label: 'Library' },
  { value: 'add', label: 'Add a Position' },
]

/*
 * The builder's workspace, arranged by width. Every panel stays mounted at
 * every width; only CSS places and shows them, so nothing a test or a
 * keyboard reaches is unmounted or hidden by state.
 *
 * - 1280 up: Library and Add a Position at 288 | analysis over What-If | Positions at 336.
 * - 1024 to 1279: a 360 left column that shows one of Positions, Library or
 *   Add a Position (a layout switch, not app state) | analysis over What-If.
 * - Below 1024: one column. With legs: analysis, Positions, What-If, then the
 *   Library and Add a Position. With none: Library and Add a Position first,
 *   then the first-run card.
 *
 * The DOM order is the order drawn at each width, so keyboard and
 * screen-reader order follow the screen; no CSS order is used. Explicit grid
 * lines place each panel from 1024. With legs:
 *
 * - Below 1024: analysis, Positions, What-If, Library.
 * - 1024 to 1279: the switch, then the left column (Positions or the Library
 *   column, whichever the switch shows), then analysis and What-If.
 * - 1280 up: Library, analysis, What-If, Positions, left to right.
 *
 * The panels are keyed siblings, so a new order or the first leg moves a
 * panel rather than remounting it, and Add a Position keeps what the trader
 * picked.
 */
export function WorkspaceLayout({
  library,
  addPosition,
  analysis,
  whatIf,
  positions,
  emptyCanvas,
  legCount,
  optionChain,
  positionBook,
  leftTab = 'library',
  onLeftTabChange,
}: WorkspaceLayoutProps) {
  const [chosen, setChosen] = useState<LeftPanel>('positions')
  const twoColumns = useMediaQuery(LG_UP_QUERY)
  const threeColumns = useMediaQuery(XL_UP_QUERY)
  const hasLegs = positions !== null
  // Positions does not exist before the first leg, so the switch opens on the Library then.
  const panel: LeftPanel = !hasLegs && chosen === 'positions' ? 'library' : chosen
  const tabbed = optionChain !== undefined && positionBook !== undefined
  const shownTab: LeftTab = tabbed ? leftTab : 'library'

  // Library over Add a Position. From 1024 the column scrolls as a whole once
  // the window is too short for both, so the template list keeps four rows.
  const libraryColumn = (
    <div
      key="library"
      className={cn(
        'flex min-w-0 flex-col bg-surface',
        'lg:col-start-1 lg:row-span-2 lg:row-start-2 lg:min-h-0 lg:overflow-y-auto lg:border-r',
        'xl:row-span-2 xl:row-start-1',
        'lg:max-xl:group-data-[panel=positions]/ws:hidden',
        RULE,
        hasLegs && 'max-lg:border-t'
      )}
    >
      {tabbed && (
        <div className={cn('flex h-10 shrink-0 items-stretch border-b px-2', RULE)}>
          {LEFT_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              aria-pressed={shownTab === tab.value}
              onClick={() => onLeftTabChange?.(tab.value)}
              className={cn(
                'relative inline-flex items-center rounded-md px-2.5 text-sm font-medium whitespace-nowrap text-text-2 transition-colors outline-none hover:text-foreground',
                'after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-px after:h-0.5',
                'focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring',
                shownTab === tab.value && 'text-foreground after:bg-brand'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      )}
      {tabbed && (
        <section
          aria-label="Option Chain"
          className={shownTab === 'chain' ? 'flex min-w-0 flex-col lg:min-h-0 lg:flex-1' : 'hidden'}
        >
          {optionChain}
        </section>
      )}
      {tabbed && (
        <section
          aria-label="Positions book"
          className={
            shownTab === 'book' ? 'min-w-0 lg:min-h-0 lg:flex-1 lg:overflow-y-auto' : 'hidden'
          }
        >
          {positionBook}
        </section>
      )}
      {/* Library and Add a Position stay mounted on the other tabs, so a half-built leg is kept. */}
      <div className={shownTab === 'library' ? 'contents' : 'hidden'}>
        <section
          aria-label="Strategy Library"
          className="flex min-w-0 flex-col lg:min-h-72 lg:flex-1 lg:max-xl:group-data-[panel=add]/ws:hidden"
        >
          {library}
        </section>
        <section
          aria-label="Add a Position"
          className={cn(
            'min-w-0 shrink-0 border-t',
            RULE,
            'lg:max-xl:border-t-0 lg:max-xl:group-data-[panel=library]/ws:hidden'
          )}
        >
          {addPosition}
        </section>
      </div>
    </div>
  )

  // The analysis tabs.
  const analysisPanel = (
    <div
      key="analysis"
      className={cn(
        'flex min-w-0 flex-col bg-surface',
        'lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:min-h-0',
        'xl:row-span-1'
      )}
    >
      {analysis}
    </div>
  )
  const positionsPanel = (
    <div
      key="positions"
      className={cn(
        'min-w-0 max-lg:border-t',
        RULE,
        'lg:col-start-1 lg:row-span-2 lg:row-start-2 lg:min-h-0 lg:border-r',
        'xl:col-start-3 xl:row-span-2 xl:row-start-1 xl:border-r-0 xl:border-l',
        'lg:max-xl:group-data-[panel=library]/ws:hidden lg:max-xl:group-data-[panel=add]/ws:hidden'
      )}
    >
      {positions}
    </div>
  )
  // What-If, pinned under the analysis.
  const whatIfPanel = (
    <div
      key="what-if"
      className={cn('min-w-0 border-t', RULE, 'lg:col-start-2 lg:row-start-3 xl:row-start-2')}
    >
      {whatIf}
    </div>
  )

  const panels = !hasLegs
    ? [
        libraryColumn,
        <div
          key="empty"
          className={cn(
            'flex min-w-0 items-center justify-center bg-surface max-lg:border-t',
            RULE,
            'lg:col-start-2 lg:row-span-3 lg:row-start-1',
            'xl:col-span-2 xl:row-span-2'
          )}
        >
          {emptyCanvas}
        </div>,
      ]
    : threeColumns
      ? [libraryColumn, analysisPanel, whatIfPanel, positionsPanel]
      : twoColumns
        ? [positionsPanel, libraryColumn, analysisPanel, whatIfPanel]
        : [analysisPanel, positionsPanel, whatIfPanel, libraryColumn]

  return (
    <div
      data-panel={panel}
      className={cn(
        'group/ws grid min-w-0 grid-cols-1',
        'lg:min-h-0 lg:flex-1 lg:grid-cols-[360px_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)_auto]',
        'xl:grid-cols-[288px_minmax(0,1fr)_336px] xl:grid-rows-[minmax(0,1fr)_auto]'
      )}
    >
      {/* Tablet landscape only: which left panel shows. */}
      <div
        className={cn(
          'hidden h-10 items-stretch border-r border-b px-2 lg:col-start-1 lg:row-start-1 lg:max-xl:flex',
          RULE
        )}
      >
        {SWITCH_ITEMS.map((item) => {
          const disabled = item.value === 'positions' && !hasLegs
          return (
            <button
              key={item.value}
              type="button"
              aria-pressed={panel === item.value}
              disabled={disabled}
              onClick={() => setChosen(item.value)}
              className={cn(
                'relative inline-flex items-center gap-1.5 rounded-md px-2.5 text-sm font-medium whitespace-nowrap text-text-2 transition-colors outline-none hover:text-foreground disabled:pointer-events-none disabled:opacity-50',
                'after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-px after:h-0.5',
                'focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring',
                panel === item.value && 'text-foreground after:bg-brand'
              )}
            >
              {item.label}
              {item.value === 'positions' && hasLegs && (
                <span className="rounded-full bg-raised px-1 font-mono text-xs leading-4 text-text-2">
                  {legCount}
                </span>
              )}
            </button>
          )
        })}
      </div>

      {panels}
    </div>
  )
}
