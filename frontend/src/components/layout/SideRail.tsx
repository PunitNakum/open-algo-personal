import { ExternalLink, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { Link, useLocation } from 'react-router'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isOffsite, type NavItem, navSection } from '@/config/navigation'
import { useNavGroups } from '@/hooks/useNavGroups'
import { tools } from '@/lib/tools'
import { cn } from '@/lib/utils'
import { BrandMark } from './BrandMark'
import { NavEntryLink } from './NavEntryLink'
import { TOOL_HREFS } from './navPlace'

// Rows are 36 high: a pill with room around its label, tapped or clicked.
const ROW =
  'flex h-9 items-center gap-3 rounded-lg text-sm transition-colors duration-120 ease-out outline-ring focus-visible:outline-2 focus-visible:-outline-offset-2 motion-reduce:transition-none'
// On the canvas ground a hovered control takes a tint of the surface.
const IDLE = 'text-text-2 hover:bg-surface/70 hover:text-foreground'

function RailItem({
  item,
  pathname,
  expanded,
  current,
}: {
  item: NavItem
  pathname: string
  expanded: boolean
  current: boolean
}) {
  const link = (
    <NavEntryLink
      item={item}
      pathname={pathname}
      aria-label={expanded ? undefined : item.label}
      className={cn(
        ROW,
        expanded ? 'px-2' : 'justify-center',
        current ? 'bg-surface font-medium text-foreground shadow-card' : IDLE
      )}
    >
      <item.icon
        aria-hidden="true"
        className={cn('size-4 shrink-0', current && 'text-brand')}
      />
      {expanded && <span className="min-w-0 flex-1 truncate">{item.label}</span>}
      {expanded && item.href === '/tools' && (
        <span aria-hidden="true" className="font-mono text-xs text-text-3">
          {tools.length}
        </span>
      )}
      {expanded && isOffsite(item) && (
        <ExternalLink aria-hidden="true" className="size-4 shrink-0 text-text-3" />
      )}
    </NavEntryLink>
  )

  return (
    <li className="relative px-3">
      {expanded ? (
        link
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>{link}</TooltipTrigger>
          <TooltipContent side="right">{item.label}</TooltipContent>
        </Tooltip>
      )}
    </li>
  )
}

interface SideRailProps {
  /** 240 with labels under group headings, or 56 with icons and tooltips. */
  expanded: boolean
  onToggle: () => void
  className?: string
}

/**
 * The default navigation from 768 up: every destination of the navbar and the
 * profile menu in seven groups. The page a sub-page belongs to is drawn as the
 * current place: a raised pill with its icon in the accent.
 */
export function SideRail({ expanded, onToggle, className }: SideRailProps) {
  const { pathname } = useLocation()
  const groups = useNavGroups()
  const section = navSection(
    pathname,
    groups.flatMap((group) => group.items),
    TOOL_HREFS
  )
  const toggleLabel = expanded ? 'Collapse navigation' : 'Expand navigation'

  const toggle = (
    <button
      type="button"
      onClick={onToggle}
      aria-label={toggleLabel}
      className={cn(ROW, IDLE, 'w-full', expanded ? 'px-2' : 'justify-center')}
    >
      {expanded ? (
        <PanelLeftClose aria-hidden="true" className="size-4 shrink-0" />
      ) : (
        <PanelLeftOpen aria-hidden="true" className="size-4 shrink-0" />
      )}
      {expanded && <span>Collapse</span>}
    </button>
  )

  return (
    <nav
      aria-label="Main"
      data-state={expanded ? 'expanded' : 'collapsed'}
      className={cn(
        'flex shrink-0 flex-col bg-canvas',
        expanded ? 'w-60' : 'w-16',
        className
      )}
    >
      <div
        className={cn(
          'flex h-14 shrink-0 items-center',
          expanded ? 'px-5' : 'justify-center'
        )}
      >
        <Link
          to="/dashboard"
          className="flex items-center gap-3 rounded-md outline-ring outline-offset-2 focus-visible:outline-2"
        >
          <BrandMark wordmark={expanded} />
        </Link>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2 [scrollbar-width:thin]">
        {groups.map((group, index) => (
          <div key={group.label}>
            {expanded ? (
              <p
                aria-hidden="true"
                className="px-6 pt-4 pb-1 text-xs leading-4 font-medium whitespace-nowrap text-text-3"
              >
                {group.label}
              </p>
            ) : (
              index > 0 && (
                <div aria-hidden="true" className="flex h-4 items-center justify-center">
                  <div className="h-px w-6 bg-line" />
                </div>
              )
            )}
            <ul aria-label={group.label} className="flex flex-col gap-0.5">
              {group.items.map((item) => (
                <RailItem
                  key={item.href}
                  item={item}
                  pathname={pathname}
                  expanded={expanded}
                  current={section?.href === item.href}
                />
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div className="flex h-12 shrink-0 items-center px-3">
        {expanded ? (
          toggle
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>{toggle}</TooltipTrigger>
            <TooltipContent side="right">{toggleLabel}</TooltipContent>
          </Tooltip>
        )}
      </div>
    </nav>
  )
}
