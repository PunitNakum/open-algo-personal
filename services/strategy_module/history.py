"""Past trades for the History page: date range, trade dates and estimated taxes.

No I/O. The store reads the runs and fills; this decides which days a request
covers, which trading day a run belongs to, and what each fill is estimated
to have paid in taxes and statutory charges.

**A run belongs to the day it started**, in IST. A short-tonight-buy-tomorrow
run that exits the next morning is that first day's trade, as a trader
records it, and every fill of the run is listed under that day.

**Taxes are an estimate from the published statutory rates**, worked out per
fill by ``sandbox/charges.py``, the same calculator Sandbox fills pay through.
Brokerage is left out here (``flat`` and ``percent`` are zero), because the
page asks the trader for a brokerage per order and adds it itself. For a Live
trade the figure is an estimate and not the broker's contract note.

**Pairing fills into trades is the page's.** It already pairs them for the
strategy's own Trades tab (``buildRoundTrips``), and a second pairing here
would be a second P&L that could disagree with the first.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any
from zoneinfo import ZoneInfo

from sandbox import charges

IST = ZoneInfo("Asia/Kolkata")

#: The longest range one request may cover, so a page cannot ask for years of
#: fills at once.
MAX_DAYS = 400


def ist_today(now: datetime) -> date:
    """The IST calendar day ``now`` (naive UTC) falls on."""
    return now.replace(tzinfo=UTC).astimezone(IST).date()


def parse_range(start: str | None, end: str | None, today: date) -> tuple[date, date] | str:
    """The requested days, or a sentence saying what is wrong with them.

    Both default: the end to ``today``, the start to three months before the
    end. Dates are ``YYYY-MM-DD`` and inclusive.
    """
    try:
        last = date.fromisoformat(end) if end else today
        first = date.fromisoformat(start) if start else last - timedelta(days=90)
    except ValueError:
        return "Dates must be written as YYYY-MM-DD."
    if first > last:
        return "The start date is after the end date."
    if (last - first).days + 1 > MAX_DAYS:
        return f"Choose a range of at most {MAX_DAYS} days."
    return first, last


def utc_bounds(first: date, last: date) -> tuple[datetime, datetime]:
    """``[first 00:00 IST, the day after last 00:00 IST)`` as naive UTC."""

    def midnight(day: date) -> datetime:
        local = datetime.combine(day, time.min, tzinfo=IST)
        return local.astimezone(UTC).replace(tzinfo=None)

    return midnight(first), midnight(last + timedelta(days=1))


def trade_date(started_at: str | None) -> str | None:
    """The IST day a run started on, ``YYYY-MM-DD``, from its ISO timestamp."""
    if not started_at:
        return None
    moment = datetime.fromisoformat(started_at)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(IST).date().isoformat()


def _decimal(value: Any) -> Decimal:
    try:
        return Decimal(str(value))
    except (InvalidOperation, ValueError, TypeError):
        return Decimal(0)


def fill_taxes(order: dict[str, Any], product: str | None) -> float:
    """Estimated taxes and statutory charges on one fill, brokerage excluded."""
    qty = order.get("filled_qty")
    if qty is None and str(order.get("status") or "").lower() == "complete":
        qty = order.get("qty")
    value = _decimal(order.get("avg_fill_price")) * _decimal(qty)
    if value <= 0:
        return 0.0
    segment = charges.classify_segment(
        order.get("exchange") or "",
        order.get("product") or product or "",
        order.get("symbol") or "",
    )
    note = charges.compute_charges(
        segment,
        order.get("exchange") or "",
        order.get("action") or "",
        value,
        Decimal(0),
        Decimal(0),
    )
    return float(note.total)


def payload(
    runs: list[dict[str, Any]],
    orders: list[dict[str, Any]],
    strategies: list[dict[str, Any]],
    first: date,
    last: date,
    mode: str,
) -> dict[str, Any]:
    """The History response: every strategy for the picker, the runs and fills."""
    product_of_run = {run["id"]: run.get("product") for run in runs}
    return {
        "start": first.isoformat(),
        "end": last.isoformat(),
        "mode": mode,
        "strategies": [
            {"id": s["id"], "name": s["name"], "underlying": s.get("underlying")}
            for s in strategies
        ],
        "runs": [
            {
                "id": run["id"],
                "strategy_id": run["strategy_id"],
                "strategy_name": run.get("strategy_name"),
                "underlying": run.get("underlying"),
                "mode": run.get("mode"),
                "broker": run.get("broker"),
                "started_at": run.get("started_at"),
                "stopped_at": run.get("stopped_at"),
                "trade_date": trade_date(run.get("started_at")),
            }
            for run in runs
        ],
        "orders": [
            {**order, "taxes": fill_taxes(order, product_of_run.get(order["run_id"]))}
            for order in orders
        ],
    }
