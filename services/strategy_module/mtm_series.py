"""Today's MTM curve for one strategy or for all of them, from stored samples.

No I/O and no clock: the traces and the current time come in as arguments and
the curve leaves as a return value, so the same function draws a strategy's
chart and the total, and a test can hand it any day it likes.

**A trace is one run.** ``database.strategy_module_db.mtm_traces`` reads them:
the run's samples from today (one per minute, the last MTM seen in that
minute), its MTM when today began (``baseline``), and for a stopped run its
final realized P&L and when it stopped. A strategy started and stopped twice
today has two traces, and its MTM is their sum.

**Every curve is today's MTM, so it starts at zero.** A run carried over from
an earlier day subtracts its baseline; a run that started today has none.

**A run's curve starts at its entry, at zero**, and a stopped run's ends at
its exit, so a run from 12:00 to 12:10 draws exactly that window.

**A stopped run keeps its final P&L for the rest of the day.** That is booked
money, so the total stays where it ended instead of dropping back to zero.

**Drawdown is measured from the day's best MTM, which starts at zero.** The
day starts flat, so a loss from the first minute is drawdown too. The deepest
point of that curve is the maximum drawdown.
"""

from __future__ import annotations

from bisect import bisect_right
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")
STEP = timedelta(minutes=1)


def ist_day_start(now: datetime) -> datetime:
    """Midnight IST of the day ``now`` (naive UTC) falls on, as naive UTC."""
    local = now.replace(tzinfo=UTC).astimezone(IST)
    midnight = local.replace(hour=0, minute=0, second=0, microsecond=0)
    return midnight.astimezone(UTC).replace(tzinfo=None)


def floor_minute(ts: datetime) -> datetime:
    """``ts`` with its seconds dropped."""
    return ts.replace(second=0, microsecond=0)


def _epoch(ts: datetime) -> int:
    return int(ts.replace(tzinfo=UTC).timestamp())


@dataclass(frozen=True)
class _Run:
    strategy_id: int
    times: list[datetime]
    values: list[float]
    opens: list[int]
    baseline: float
    started_at: datetime | None
    stopped_at: datetime | None
    final: float | None

    def mtm_before(self, end: datetime) -> float:
        """Today's MTM of this run as it stood just before ``end``."""
        if self.stopped_at is not None and self.stopped_at < end and self.final is not None:
            return self.final - self.baseline
        index = bisect_right(self.times, end - STEP)
        if index == 0:
            return 0.0
        return self.values[index - 1] - self.baseline

    def open_positions(self) -> int:
        if self.stopped_at is not None or not self.opens:
            return 0
        return self.opens[-1]


def _runs(traces: list[dict[str, Any]], day_start: datetime) -> list[_Run]:
    runs = []
    for trace in traces:
        samples = [s for s in trace.get("samples", []) if s[0] >= day_start]
        stopped_at = trace.get("stopped_at")
        runs.append(
            _Run(
                strategy_id=int(trace["strategy_id"]),
                times=[floor_minute(s[0]) for s in samples],
                values=[float(s[1]) for s in samples],
                opens=[int(s[2]) for s in samples],
                baseline=float(trace.get("baseline") or 0.0),
                started_at=trace.get("started_at"),
                stopped_at=stopped_at,
                final=trace.get("final_pnl"),
            )
        )
    return runs


def _first_time(run: _Run, day_start: datetime) -> datetime | None:
    """The first minute this run has anything to draw: its entry, at zero."""
    candidates = list(run.times[:1])
    # A run carried over from an earlier day starts at its first sample today.
    entered_today = run.started_at is not None and run.started_at >= day_start
    if entered_today and (run.times or run.stopped_at is not None):
        candidates.append(floor_minute(run.started_at))
    if run.stopped_at is not None and run.final is not None:
        candidates.append(floor_minute(run.stopped_at))
    return min(candidates) if candidates else None


def build(traces: list[dict[str, Any]], now: datetime) -> dict[str, Any]:
    """Today's MTM curve and its figures.

    Args:
        traces: Runs as ``mtm_traces`` returns them.
        now: The current time, naive UTC.

    Returns:
        ``points``: one per minute, ``{"time", "mtm", "drawdown"}`` with
        ``time`` in UTC epoch seconds, from the first minute anything was
        recorded to now (or to the last stop, when every run has stopped).
        ``mtm``, ``min``, ``max`` (each ``{"value", "time"}``),
        ``max_drawdown``, ``open_positions``, and ``strategies``: each
        strategy's MTM now, ``{"strategy_id", "mtm"}``. With nothing recorded
        today, ``points`` is empty and every figure is zero or None.
    """
    day_start = ist_day_start(now)
    runs = _runs(traces, day_start)

    by_strategy: dict[int, list[_Run]] = {}
    for run in runs:
        by_strategy.setdefault(run.strategy_id, []).append(run)

    starts = [t for t in (_first_time(run, day_start) for run in runs) if t is not None]
    empty = {
        "points": [],
        "mtm": 0.0,
        "min": None,
        "max": None,
        "max_drawdown": 0.0,
        "open_positions": 0,
        "strategies": [{"strategy_id": sid, "mtm": 0.0} for sid in sorted(by_strategy)],
    }
    if not starts:
        return empty

    first = max(min(starts), day_start)
    if any(run.stopped_at is None for run in runs):
        last = floor_minute(now)
    else:
        last = max(floor_minute(run.stopped_at) for run in runs if run.stopped_at)
    # A run entered and exited inside one minute still draws a line: from
    # zero at the minute before to where it ended.
    entered_today = any(run.started_at is not None and run.started_at >= day_start for run in runs)
    if last == first and entered_today:
        first -= STEP

    points = []
    peak = 0.0
    lowest: tuple[float, datetime] | None = None
    highest: tuple[float, datetime] | None = None
    deepest = 0.0
    minute = first
    while minute <= last:
        end = minute + STEP
        mtm = round(sum(run.mtm_before(end) for run in runs), 2)
        peak = max(peak, mtm)
        drawdown = round(mtm - peak, 2)
        deepest = min(deepest, drawdown)
        if lowest is None or mtm < lowest[0]:
            lowest = (mtm, minute)
        if highest is None or mtm > highest[0]:
            highest = (mtm, minute)
        points.append({"time": _epoch(minute), "mtm": mtm, "drawdown": drawdown})
        minute = end

    finish = last + STEP
    return {
        "points": points,
        "mtm": points[-1]["mtm"],
        "min": {"value": lowest[0], "time": _epoch(lowest[1])} if lowest else None,
        "max": {"value": highest[0], "time": _epoch(highest[1])} if highest else None,
        "max_drawdown": deepest,
        "open_positions": sum(run.open_positions() for run in runs),
        "strategies": [
            {
                "strategy_id": sid,
                "mtm": round(sum(run.mtm_before(finish) for run in group), 2),
            }
            for sid, group in sorted(by_strategy.items())
        ],
    }
