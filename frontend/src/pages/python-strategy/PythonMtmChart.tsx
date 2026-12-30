import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import {
  type PythonMtmResponse,
  type PythonStrategyLiveState,
  pythonStrategyApi,
} from '@/api/python-strategy'
import { MTM_POLL_MS } from '@/api/strategy_module'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useMarketData } from '@/hooks/useMarketData'
import { MODE_LABEL, ModeSwitch, MtmBody } from '@/pages/strategy/MtmChart'
import type { RunMode } from '@/types/strategy_module'

export function usePythonTotalMtm(mode: RunMode) {
  return useQuery({
    queryKey: ['python-strategies', 'mtm', 'total', mode],
    queryFn: () => pythonStrategyApi.getTotalMtm(mode),
    refetchInterval: MTM_POLL_MS,
    staleTime: 15_000,
  })
}

function usePythonStrategyMtm(strategyId: string, mode: RunMode | null, enabled: boolean) {
  return useQuery({
    queryKey: ['python-strategies', 'mtm', strategyId, mode],
    queryFn: () => pythonStrategyApi.getStrategyMtm(strategyId, mode),
    refetchInterval: enabled ? MTM_POLL_MS : false,
    enabled,
  })
}

/**
 * Subscribe to live WebSocket LTPs for all open legs and compute real-time
 * per-strategy and total PnL on every incoming tick.
 */
export function usePythonLivePnl(liveLegs?: Record<string, PythonStrategyLiveState>) {
  const symbols = useMemo(() => {
    if (!liveLegs) return []
    const seen = new Set<string>()
    const list: Array<{ symbol: string; exchange: string }> = []
    for (const state of Object.values(liveLegs)) {
      for (const leg of state.open_legs) {
        const key = `${leg.exchange}:${leg.symbol}`
        if (!seen.has(key)) {
          seen.add(key)
          list.push({ symbol: leg.symbol, exchange: leg.exchange })
        }
      }
    }
    return list
  }, [liveLegs])

  const { data: wsData, isConnected } = useMarketData({
    symbols,
    mode: 'LTP',
    enabled: symbols.length > 0,
  })

  return useMemo(() => {
    const byStrategy: Record<string, number> = {}
    if (!liveLegs) {
      return { byStrategy, totalMtm: null as number | null, wsConnected: isConnected }
    }
    let total = 0
    let hasAny = false
    for (const [sid, state] of Object.entries(liveLegs)) {
      hasAny = true
      let unrealized = 0
      for (const leg of state.open_legs) {
        const key = `${leg.exchange}:${leg.symbol}`
        const tickLtp = wsData.get(key)?.data?.ltp
        const ltp = typeof tickLtp === 'number' && tickLtp > 0 ? tickLtp : leg.last_price
        unrealized += (ltp - leg.avg_price) * leg.quantity
      }
      const stratPnl = Math.round((state.realized + unrealized) * 100) / 100
      byStrategy[sid] = stratPnl
      total += stratPnl
    }
    return {
      byStrategy,
      totalMtm: hasAny ? Math.round(total * 100) / 100 : null,
      wsConnected: isConnected,
    }
  }, [liveLegs, wsData, isConnected])
}

function applyLiveMtmToResponse(
  response: PythonMtmResponse | undefined,
  liveMtm: number | null
): PythonMtmResponse | undefined {
  if (!response || liveMtm === null) return response
  const curve = response.data
  if (!curve.points.length) return response

  const last = curve.points[curve.points.length - 1]
  const updatedLast = {
    ...last,
    mtm: liveMtm,
    drawdown: Math.min(0, liveMtm - Math.max(0, curve.max?.value ?? 0, liveMtm)),
  }
  const points = [...curve.points.slice(0, -1), updatedLast]

  const maxVal = curve.max && liveMtm <= curve.max.value ? curve.max : { value: liveMtm, time: last.time }
  const minVal = curve.min && liveMtm >= curve.min.value ? curve.min : { value: liveMtm, time: last.time }
  const maxDrawdown = Math.min(curve.max_drawdown, updatedLast.drawdown)

  return {
    ...response,
    data: {
      ...curve,
      mtm: liveMtm,
      max: maxVal,
      min: minVal,
      max_drawdown: maxDrawdown,
      points,
    },
  }
}

export function PythonTotalMtmDialog({
  open,
  onOpenChange,
  mode,
  onModeChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: RunMode
  onModeChange: (mode: RunMode) => void
}) {
  const query = usePythonTotalMtm(mode)
  const { totalMtm } = usePythonLivePnl(open ? query.data?.live_legs : undefined)
  const liveResponse = useMemo(
    () => applyLiveMtmToResponse(query.data, totalMtm),
    [query.data, totalMtm]
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-3 pr-6">
            <DialogTitle>Total Python Strategy MTM</DialogTitle>
            <ModeSwitch value={mode} onChange={onModeChange} />
          </div>
          <DialogDescription>
            Every {MODE_LABEL[mode]} Python strategy added together, today, minute by minute.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <MtmBody response={liveResponse} isLoading={query.isLoading} isError={query.isError} />
        )}
      </DialogContent>
    </Dialog>
  )
}

export function PythonStrategyMtmDialog({
  strategy,
  onOpenChange,
}: {
  strategy: { id: string; name: string } | null
  onOpenChange: (open: boolean) => void
}) {
  const [mode, setMode] = useState<RunMode | null>(null)
  const open = strategy !== null
  const query = usePythonStrategyMtm(strategy?.id ?? '', mode, open)
  const { totalMtm } = usePythonLivePnl(open ? query.data?.live_legs : undefined)
  const liveResponse = useMemo(
    () => applyLiveMtmToResponse(query.data, totalMtm),
    [query.data, totalMtm]
  )
  const shown = query.data?.mode ?? mode
  const modes = query.data?.modes ?? []

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setMode(null)
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-3 pr-6">
            <DialogTitle>{strategy?.name ?? 'Strategy'} MTM</DialogTitle>
            {modes.length > 1 && shown && (
              <ModeSwitch value={shown} onChange={setMode} modes={modes} />
            )}
          </div>
          <DialogDescription>
            {shown
              ? `Today's ${MODE_LABEL[shown]} MTM, minute by minute.`
              : "Today's MTM, minute by minute."}
          </DialogDescription>
        </DialogHeader>
        {open && (
          <MtmBody response={liveResponse} isLoading={query.isLoading} isError={query.isError} />
        )}
      </DialogContent>
    </Dialog>
  )
}
