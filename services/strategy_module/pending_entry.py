"""A batch strategy started before its entry time waits for it.

A strategy is switched on ahead of the trade: the scheduler starts it at 09:00
for a 10:00 entry, or the trader presses Start early. Nothing is resolved and
nothing is sent while it waits, so the strikes are chosen from the prices at
10:00 and not from the ones at 09:00, before the market had even opened.

The wait lives on the strategy row (status ``waiting`` with
``pending_entry_at``, ``pending_mode`` and ``pending_trigger``), never on a run.
Every reader of open runs - recovery, reconciliation, the risk loop, the stop
path - assumes a run holds legs, and a waiting strategy holds none, so keeping
it off the run table makes it invisible to all of them by construction. When
the entry time arrives, :func:`fire` hands over to the ordinary start in
``engine.start_run``, which resolves, claims, places and manages exactly as it
always has.

How a start decides, by what asked for it (:func:`decide`):

* ``now``: enter immediately. A webhook (the alert is the signal), the REST
  API, and the Start dialog's "Enter now".
* ``wait``: the Start dialog's default. Before the entry time it waits; after
  it, it is refused, because the trader asked to wait for a time that has gone.
* ``schedule``: the scheduler, and a wait restored after a restart. Before the
  entry time it waits; within :data:`ENTRY_GRACE_SECONDS` of it, it enters; any
  later and today's entry is skipped and the run is not opened.

A strategy with no entry time (a positional strategy may leave it blank)
always enters immediately, whatever asked.

Every transition is one conditional UPDATE (``claim_strategy_for_waiting``,
``claim_strategy_for_run(from_status="waiting")``, ``end_waiting``), so a cancel
and the entry arriving together cannot both win: whichever moves the row first
decides, and the other changes nothing.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import pytz

from database import strategy_module_db as store
from utils.logging import get_logger

logger = get_logger(__name__)

IST = pytz.timezone("Asia/Kolkata")

#: How late an entry may still be taken. The scheduler can fire a second or two
#: after the minute, and a start whose start time equals the entry time lands a
#: moment after it; both are the entry, not a missed one. Anything later than
#: this is a missed entry and is skipped for the day.
ENTRY_GRACE_SECONDS = 60

#: The policies :func:`decide` understands.
ENTRY_POLICIES = ("now", "wait", "schedule")


@dataclass(frozen=True)
class EntryDecision:
    """What a start should do: enter now, wait, skip today, or refuse."""

    action: str  # "now" | "wait" | "skip" | "refuse"
    due_at: datetime | None = None  # naive UTC
    reason: str | None = None


def _utcnow() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def entry_due_at(strategy: store.SmStrategy, now: datetime | None = None) -> datetime | None:
    """Today's entry time for this strategy as naive UTC, or None if it has none.

    The entry time is stored as an IST wall-clock time. "Today" is the IST date,
    so a start at 00:30 IST is measured against that day's entry and not the
    previous one's.
    """
    entry_time = getattr(strategy, "entry_time", None)
    if entry_time is None:
        return None
    now = now or _utcnow()
    today_ist = now.replace(tzinfo=UTC).astimezone(IST).date()
    local = IST.localize(datetime.combine(today_ist, entry_time))
    return local.astimezone(UTC).replace(tzinfo=None)


def ist_text(due_at: datetime) -> str:
    """A naive-UTC time as the IST clock time a trader reads, e.g. "10:00"."""
    return due_at.replace(tzinfo=UTC).astimezone(IST).strftime("%H:%M")


def decide(strategy: store.SmStrategy, policy: str, now: datetime | None = None) -> EntryDecision:
    """Whether a start should enter now, wait, skip today's entry, or be refused."""
    if policy not in ENTRY_POLICIES:
        return EntryDecision("refuse", reason=f"Unknown entry choice {policy!r}")
    if policy == "now":
        return EntryDecision("now")

    now = now or _utcnow()
    due = entry_due_at(strategy, now)
    if due is None:
        return EntryDecision("now")
    if now < due:
        return EntryDecision("wait", due_at=due)

    late = now - due
    if policy == "wait":
        return EntryDecision(
            "refuse",
            due_at=due,
            reason=(
                f"Today's entry time ({ist_text(due)} IST) has passed, so there is nothing "
                "to wait for. Choose Enter now to enter at once."
            ),
        )
    if late <= timedelta(seconds=ENTRY_GRACE_SECONDS):
        return EntryDecision("now", due_at=due)
    return EntryDecision(
        "skip",
        due_at=due,
        reason=f"Today's entry time ({ist_text(due)} IST) had already passed",
    )


# ---------------------------------------------------------------------------
# Waiting
# ---------------------------------------------------------------------------


def wait_for_entry(
    strategy_id: int, user_id: str, mode: str, trigger_source: str, due_at: datetime
) -> tuple[bool, str | None]:
    """Move a stopped strategy to waiting and install its entry job.

    Returns ``(ok, error)``. The claim comes first: the job is installed only by
    the call that won it, so two starts at once cannot schedule two entries.
    """
    if not store.claim_strategy_for_waiting(strategy_id, due_at, mode, trigger_source):
        return False, "This strategy is already running or waiting for its entry"

    from services.strategy_module import scheduler

    if not scheduler.schedule_entry(strategy_id, due_at):
        # Without the job nothing would ever enter, and the strategy would sit
        # showing "waiting" forever. Undo the claim and say so.
        store.end_waiting(strategy_id)
        return False, (
            "The strategy scheduler is not running, so the entry could not be scheduled. "
            "Restart OpenAlgo, or choose Enter now."
        )

    store.record_event(
        strategy_id,
        user_id,
        "entry_waiting",
        f"Waiting for entry at {ist_text(due_at)} IST ({mode} mode, started by {trigger_source})",
        payload={"entry_at": due_at.replace(tzinfo=UTC).isoformat(), "mode": mode},
    )
    logger.info(
        "Strategy %s waits for entry at %s IST in %s mode", strategy_id, ist_text(due_at), mode
    )
    return True, None


def record_skip(strategy_id: int, user_id: str, reason: str, trigger_source: str) -> None:
    """Record that today's entry was skipped, so the morning's silence has a reason."""
    store.record_event(
        strategy_id,
        user_id,
        "entry_skipped",
        f"{reason}; no entry today",
        severity="warn",
        payload={"trigger_source": trigger_source},
    )


def cancel(strategy_id: int, user_id: str) -> bool:
    """Cancel a waiting entry. False when the strategy was not waiting by then.

    A False after the entry claimed the strategy means it is running: the
    caller stops it the ordinary way.
    """
    if not store.end_waiting(strategy_id):
        return False
    remove_entry_job(strategy_id)
    store.record_event(
        strategy_id, user_id, "entry_cancelled", "Waiting entry cancelled; nothing was placed"
    )
    return True


def remove_entry_job(strategy_id: int) -> None:
    """Drop the entry job, if any. Never raises: the claim already decided."""
    try:
        from services.strategy_module import scheduler

        scheduler.remove_entry_job(strategy_id)
    except Exception:
        logger.exception("Could not remove the entry job of strategy %s", strategy_id)


# ---------------------------------------------------------------------------
# The entry time
# ---------------------------------------------------------------------------


def _trading_exchange(strategy: store.SmStrategy) -> str:
    """The exchange whose holidays decide whether this strategy trades today."""
    from services.strategy_module.symbol_resolver import derivatives_exchange

    return derivatives_exchange(strategy.underlying_exchange or "")


def _is_holiday(strategy: store.SmStrategy, now: datetime) -> bool:
    from database.market_calendar_db import is_market_holiday

    today_ist = now.replace(tzinfo=UTC).astimezone(IST).date()
    return is_market_holiday(today_ist, _trading_exchange(strategy))


def fire(strategy_id: int) -> None:
    """The entry job: enter a waiting strategy, or skip a missed or holiday entry.

    Runs on a scheduler worker with no Flask app context, so it releases every
    scoped session itself.
    """
    try:
        _fire(strategy_id)
    except Exception:
        logger.exception("Entry for waiting strategy %s failed", strategy_id)
    finally:
        from utils.db_sessions import remove_all_scoped_sessions

        remove_all_scoped_sessions()


def _fire(strategy_id: int) -> None:
    row = store.get_strategy_unscoped(strategy_id)
    if row is None or row.status != "waiting":
        # Cancelled, entered by a webhook meanwhile, or deleted. Nothing to do.
        return

    user_id = str(row.user_id)
    mode = row.pending_mode or "sandbox"
    trigger_source = row.pending_trigger or "scheduler"
    due = row.pending_entry_at
    now = _utcnow()

    if due is None or now - due > timedelta(seconds=ENTRY_GRACE_SECONDS):
        if store.end_waiting(strategy_id):
            when = ist_text(due) if due else "the entry time"
            record_skip(
                strategy_id,
                user_id,
                f"The entry at {when} IST was missed: OpenAlgo was not running at that time",
                trigger_source,
            )
        return

    if _is_holiday(row, now):
        if store.end_waiting(strategy_id):
            record_skip(
                strategy_id,
                user_id,
                f"Today is a market holiday on {_trading_exchange(row)}",
                trigger_source,
            )
        return

    from services.strategy_module import engine

    result = engine.start_run(
        strategy_id,
        user_id,
        mode,
        trigger_source=trigger_source,
        entry_policy="now",
        from_wait_only=True,
    )
    if result.ok:
        logger.info("Waiting strategy %s entered as run %s", strategy_id, result.run_id)
        return

    # A failure before the claim (a leg that would not resolve, no API key)
    # leaves the strategy waiting with no job left to move it. Release it and
    # say why, in the words the start produced. A failure after the claim has
    # already released it, and end_waiting then changes nothing.
    if store.end_waiting(strategy_id):
        store.record_event(
            strategy_id,
            user_id,
            "entry_failed",
            f"The entry did not go out: {result.error or 'the start was refused'}",
            severity="critical",
            payload={"trigger_source": trigger_source, "mode": mode},
        )
    logger.error("Waiting strategy %s did not enter: %s", strategy_id, result.error)


def restore_all() -> dict[str, int]:
    """Reinstall the entry job of every waiting strategy. Call once at boot.

    The job store is in memory, so a restart loses every job. A wait whose
    entry time is still ahead gets its job back; one whose time has passed gets
    a job that runs at once, and :func:`fire` then skips it as missed. One code
    path decides both, here and when the scheduler itself fires late.
    """
    from services.strategy_module import scheduler

    restored = 0
    try:
        ids = store.list_waiting_strategy_ids()
        now = _utcnow()
        for strategy_id in ids:
            row = store.get_strategy_unscoped(strategy_id)
            if row is None or row.status != "waiting":
                continue
            due = row.pending_entry_at or now
            if scheduler.schedule_entry(strategy_id, max(due, now + timedelta(seconds=1))):
                restored += 1
    except Exception:
        logger.exception("Could not restore the waiting strategy entries")
        return {"waiting": 0, "restored": 0}
    finally:
        store.db_session.remove()
    if restored:
        logger.info(
            "Restored %s waiting strategy entr%s", restored, "y" if restored == 1 else "ies"
        )
    return {"waiting": len(ids), "restored": restored}


def as_dict(decision: EntryDecision) -> dict[str, Any]:
    """A decision for an API response."""
    return {
        "action": decision.action,
        "entry_at": decision.due_at.replace(tzinfo=UTC).isoformat() if decision.due_at else None,
        "reason": decision.reason,
    }
