"""Days to expiry, for DTE-wise scheduled deployment.

A strategy can be scheduled to start only on chosen DTE days: 0 is the
nearest expiry's own day, 1 the trading day before it, and so on. DTE counts
trading days, not calendar days, so a Tuesday expiry makes Monday 1 DTE and the
Friday before it 2 DTE, and a holiday in between is skipped rather than counted.

The expiry is read from the master contract (the nearest listed options
expiry of the strategy's underlying), never from a weekday rule, because NFO
moved its expiry day and a holiday moves any single expiry.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime

import pytz

from utils.logging import get_logger
from utils.trading_calendar import is_trading_day, next_trading_day

logger = get_logger(__name__)

IST = pytz.timezone("Asia/Kolkata")

#: The DTE days a schedule may name.
DTE_CHOICES = (0, 1, 2, 3, 4)


@dataclass(frozen=True)
class TodayDte:
    """Today's DTE for an underlying, or why it could not be worked out."""

    dte: int | None
    expiry: str | None = None
    error: str | None = None


def trading_days_to(today: date, expiry: date) -> int:
    """Trading days after ``today`` up to and including ``expiry``; 0 on expiry day."""
    if expiry <= today:
        return 0
    count = 0
    cursor = today
    while cursor < expiry:
        cursor = next_trading_day(cursor)
        count += 1
    return count


def today_dte(underlying: str, underlying_exchange: str, today: date | None = None) -> TodayDte:
    """Today's DTE against the underlying's nearest options expiry.

    Refused, never guessed, when the expiry cannot be read or today is not a
    trading day: a schedule that cannot tell which DTE it is must not start.
    """
    from services.strategy_module.symbol_resolver import _parse_expiry, resolve_expiry_rank

    day = today or datetime.now(IST).date()
    if not is_trading_day(day):
        return TodayDte(dte=None, error="Today is not a trading day.")
    result = resolve_expiry_rank(underlying, underlying_exchange, "options", "weekly")
    if not result.ok or not result.expiry:
        return TodayDte(
            dte=None,
            error=(
                f"The nearest {underlying} expiry could not be read ({result.error}). "
                "Download the master contract."
            ),
        )
    expiry = _parse_expiry(result.expiry)
    if expiry is None:
        logger.error("Unreadable expiry %r for %s", result.expiry, underlying)
        return TodayDte(dte=None, error=f"The nearest {underlying} expiry could not be read.")
    return TodayDte(dte=trading_days_to(day, expiry), expiry=result.expiry)
