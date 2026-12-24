"""A batch strategy started before its entry time waits for it.

What is pinned here:

* the decision table (``pending_entry.decide``): who waits, who enters, who
  skips the day, and who is refused;
* a wait resolves nothing and places nothing: the strikes are chosen when the
  entry time arrives;
* the entry job enters in the mode and with the trigger the wait recorded, and
  skips (and says why) when it fires late or on a holiday;
* every transition out of waiting is a compare-and-set, so a cancel, a webhook
  and the entry job cannot both win;
* a restart reinstalls each wait, and the scheduler's job carries no misfire
  grace, so a late job still runs and decides for itself.

The clock is ``pending_entry._utcnow``, patched to fixed instants: 10:00 IST
is 04:30 UTC.
"""

from datetime import datetime, timedelta
from datetime import time as dt_time
from types import SimpleNamespace
from unittest.mock import patch

import pytest

# restx_api first: see the note in test_strategy_module_order_dispatch.py.
import restx_api  # noqa: F401
from database import strategy_module_db as store
from services.strategy_module import engine, pending_entry, state
from services.strategy_module import scheduler as sched
from services.strategy_module.order_dispatch import DispatchResult
from services.strategy_module.symbol_resolver import ResolvedLeg

USER = "pending_entry_test_user"

#: The entry time used throughout, and the instants around it (naive UTC).
ENTRY = dt_time(10, 0)
DUE = datetime(2026, 12, 23, 4, 30)  # 10:00 IST on 23 December 2026
BEFORE = DUE - timedelta(hours=1)  # 09:00 IST
JUST_AFTER = DUE + timedelta(seconds=20)
LATE = DUE + timedelta(minutes=5)


def _config(name="Pending entry test", **overrides):
    config = {
        "name": name,
        "underlying": "NIFTY",
        "underlying_exchange": "NSE_INDEX",
        "universe_tab": "weekly_monthly",
        "product": "NRML",
        "strategy_type": "intraday",
        "entry_time": ENTRY,
        "exit_time": dt_time(15, 10),
        "legs": [
            {
                "id": 1,
                "segment": "options",
                "expiry": "weekly",
                "lots": 1,
                "position": "S",
                "option_type": "CE",
                "strike_mode": "atm",
                "atm_offset": "ATM",
            }
        ],
    }
    config.update(overrides)
    return config


def _resolved():
    return ResolvedLeg(
        ok=True,
        symbol="NIFTY29DEC2624000CE",
        exchange="NFO",
        segment="options",
        lotsize=75,
        tick_size=0.05,
        strike=24000.0,
        expiry="29-DEC-26",
        expiry_symbol="29DEC26",
        quantity=75,
        lots=1,
        option_type="CE",
        underlying="NIFTY",
        underlying_ltp=24010.0,
        atm_strike=24000.0,
    )


@pytest.fixture(autouse=True)
def clean_slate():
    store.db_session.remove()
    store.init_db()

    def purge():
        for row in store.list_strategies(USER):
            if row["current_run_id"]:
                state.clear_run_state(row["current_run_id"])
            store.end_waiting(row["id"])
            store.set_strategy_status(row["id"], "stopped", None)
            store.delete_strategy(row["id"], USER)
        store.clear_strategy_module_cache()

    purge()
    yield
    purge()


@pytest.fixture
def market():
    """API key, resolution, placement, the clock's holiday check and the job store, all stubbed.

    ``resolve_leg`` is a Mock, so a test can assert a wait resolved nothing.
    """
    jobs = {"scheduled": [], "removed": []}

    def schedule(strategy_id, due_at):
        jobs["scheduled"].append((strategy_id, due_at))
        return True

    def remove(strategy_id):
        jobs["removed"].append(strategy_id)
        return True

    with (
        patch.object(engine, "_api_key_for", return_value="test-api-key"),
        patch.object(engine, "_broker_for", return_value="sandbox"),
        patch.object(engine, "resolve_leg", side_effect=lambda *a, **k: _resolved()) as resolve,
        patch.object(
            engine.order_dispatch,
            "dispatch_order",
            side_effect=lambda **kw: DispatchResult(ok=True, broker_order_id="SB-1", response={}),
        ) as dispatch,
        patch.object(pending_entry, "_is_holiday", return_value=False),
        patch.object(sched, "schedule_entry", side_effect=schedule),
        patch.object(sched, "remove_entry_job", side_effect=remove),
    ):
        yield SimpleNamespace(resolve=resolve, dispatch=dispatch, jobs=jobs)


def _make(config=None):
    created, error = store.create_strategy(USER, config or _config())
    assert error is None, error
    return created["id"]


def _at(instant):
    return patch.object(pending_entry, "_utcnow", return_value=instant)


def _row(sid):
    store.db_session.remove()
    return store.get_strategy(sid, USER)


def _kinds(sid):
    store.db_session.remove()
    return [event["kind"] for event in store.list_events(sid)]


def _wait(sid, mode="sandbox", trigger="manual", policy="wait", at=BEFORE):
    with _at(at):
        return engine.start_run(sid, USER, mode, trigger_source=trigger, entry_policy=policy)


# ---------------------------------------------------------------------------
# The decision table
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("policy", "now", "action"),
    [
        ("now", BEFORE, "now"),
        ("now", LATE, "now"),
        ("wait", BEFORE, "wait"),
        ("wait", JUST_AFTER, "refuse"),
        ("wait", LATE, "refuse"),
        ("schedule", BEFORE, "wait"),
        ("schedule", DUE, "now"),
        ("schedule", JUST_AFTER, "now"),
        ("schedule", DUE + timedelta(seconds=pending_entry.ENTRY_GRACE_SECONDS), "now"),
        ("schedule", DUE + timedelta(seconds=pending_entry.ENTRY_GRACE_SECONDS + 1), "skip"),
        ("schedule", LATE, "skip"),
    ],
)
def test_the_decision_table(policy, now, action):
    decision = pending_entry.decide(SimpleNamespace(entry_time=ENTRY), policy, now)
    assert decision.action == action
    if action in ("wait", "skip", "refuse"):
        assert decision.due_at == DUE


@pytest.mark.parametrize("policy", ["now", "wait", "schedule"])
def test_a_strategy_with_no_entry_time_always_enters_now(policy):
    assert pending_entry.decide(SimpleNamespace(entry_time=None), policy, BEFORE).action == "now"


def test_an_unknown_policy_is_refused():
    assert pending_entry.decide(SimpleNamespace(entry_time=ENTRY), "later", BEFORE).action == (
        "refuse"
    )


def test_the_entry_is_measured_against_the_ist_date_not_the_utc_one():
    # 00:30 IST on the 24th is 19:00 UTC on the 23rd. The entry it waits for
    # is 10:00 IST on the 24th, not the one that has already gone.
    just_after_midnight_ist = datetime(2026, 12, 23, 19, 0)
    due = pending_entry.entry_due_at(SimpleNamespace(entry_time=ENTRY), just_after_midnight_ist)
    assert due == datetime(2026, 12, 24, 4, 30)


def test_the_refusal_after_the_entry_time_says_what_to_do():
    decision = pending_entry.decide(SimpleNamespace(entry_time=ENTRY), "wait", LATE)
    assert "10:00 IST" in decision.reason
    assert "Enter now" in decision.reason


# ---------------------------------------------------------------------------
# Waiting
# ---------------------------------------------------------------------------


def test_a_wait_resolves_nothing_places_nothing_and_schedules_the_entry(market):
    sid = _make()

    result = _wait(sid, mode="sandbox", trigger="manual")

    assert result.ok and result.waiting and result.run_id is None
    assert result.entry_at == DUE
    market.resolve.assert_not_called()
    market.dispatch.assert_not_called()
    assert market.jobs["scheduled"] == [(sid, DUE)]

    row = _row(sid)
    assert row.status == "waiting"
    assert row.current_run_id is None
    assert row.pending_entry_at == DUE
    assert row.pending_mode == "sandbox"
    assert row.pending_trigger == "manual"
    assert store.list_runs(sid) == []
    assert "entry_waiting" in _kinds(sid)


def test_a_second_wait_is_refused_by_the_claim(market):
    sid = _make()
    assert _wait(sid).waiting

    second = _wait(sid)

    assert not second.ok
    assert "already" in second.error
    assert len(market.jobs["scheduled"]) == 1


def test_a_wait_that_cannot_be_scheduled_is_undone(market):
    sid = _make()
    with patch.object(sched, "schedule_entry", return_value=False):
        result = _wait(sid)

    assert not result.ok
    assert "Enter now" in result.error
    assert _row(sid).status == "stopped"


def test_a_manual_wait_after_the_entry_time_is_refused_and_nothing_changes(market):
    sid = _make()

    result = _wait(sid, at=LATE)

    assert not result.ok and not result.waiting
    assert "has passed" in result.error
    assert _row(sid).status == "stopped"
    market.resolve.assert_not_called()


def test_a_scheduled_start_after_the_entry_time_skips_the_day_and_says_so(market):
    sid = _make()

    result = _wait(sid, trigger="scheduler", policy="schedule", at=LATE)

    assert not result.ok and result.skipped
    assert _row(sid).status == "stopped"
    market.resolve.assert_not_called()
    assert "entry_skipped" in _kinds(sid)


def test_a_scheduled_start_on_the_entry_minute_enters(market):
    sid = _make()

    result = _wait(sid, trigger="scheduler", policy="schedule", at=JUST_AFTER)

    assert result.ok and not result.waiting and result.run_id
    assert _row(sid).status == "running"


def test_a_start_with_no_entry_time_enters_at_once_even_when_asked_to_wait(market):
    sid = _make(_config(strategy_type="positional", entry_time=None, exit_time=None))

    result = _wait(sid)

    assert result.ok and not result.waiting and result.run_id
    market.resolve.assert_called()


def test_a_waiting_live_strategy_counts_as_live_automation(market):
    sid = _make()
    store.set_live_enabled(sid, USER, True)
    before = store.count_live_running_strategies(USER)

    assert _wait(sid, mode="live").waiting

    assert store.count_live_running_strategies(USER) == before + 1


def test_a_waiting_strategy_cannot_be_edited_deleted_or_switched(market):
    sid = _make()
    assert _wait(sid).waiting

    _updated, error = store.update_strategy(sid, USER, _config(name="Renamed"))
    assert error and "waiting entry" in error
    assert store.delete_strategy(sid, USER) is not True
    assert _row(sid) is not None


# ---------------------------------------------------------------------------
# The entry time
# ---------------------------------------------------------------------------


def test_the_entry_job_enters_in_the_recorded_mode_with_the_recorded_trigger(market):
    sid = _make()
    assert _wait(sid, mode="sandbox", trigger="scheduler", policy="schedule").waiting
    market.resolve.assert_not_called()

    with _at(JUST_AFTER):
        pending_entry.fire(sid)

    row = _row(sid)
    assert row.status == "running"
    assert row.pending_entry_at is None and row.pending_mode is None
    runs = store.list_runs(sid)
    assert len(runs) == 1
    assert runs[0]["mode"] == "sandbox"
    assert runs[0]["trigger_source"] == "scheduler"
    market.resolve.assert_called()
    market.dispatch.assert_called()


def test_an_entry_job_that_fires_late_skips_the_day(market):
    sid = _make()
    assert _wait(sid).waiting

    with _at(LATE):
        pending_entry.fire(sid)

    assert _row(sid).status == "stopped"
    market.resolve.assert_not_called()
    assert "entry_skipped" in _kinds(sid)


def test_an_entry_job_on_a_market_holiday_skips_the_day(market):
    sid = _make()
    assert _wait(sid).waiting

    with _at(JUST_AFTER), patch.object(pending_entry, "_is_holiday", return_value=True):
        pending_entry.fire(sid)

    assert _row(sid).status == "stopped"
    market.resolve.assert_not_called()
    assert "entry_skipped" in _kinds(sid)


def test_the_holiday_check_asks_about_the_derivatives_exchange():
    row = SimpleNamespace(underlying_exchange="NSE_INDEX")
    with patch("database.market_calendar_db.is_market_holiday", return_value=False) as holiday:
        pending_entry._is_holiday(row, DUE)
    holiday.assert_called_once()
    assert holiday.call_args.args[1] == "NFO"


def test_an_entry_that_fails_to_resolve_releases_the_wait_and_records_why(market):
    sid = _make()
    assert _wait(sid).waiting
    failed = ResolvedLeg(ok=False, error="No weekly expiry is listed", code="no_expiry")

    with _at(JUST_AFTER), patch.object(engine, "resolve_leg", return_value=failed):
        pending_entry.fire(sid)

    assert _row(sid).status == "stopped"
    market.dispatch.assert_not_called()
    assert "entry_failed" in _kinds(sid)


def test_an_entry_job_for_a_strategy_no_longer_waiting_does_nothing(market):
    sid = _make()

    with _at(JUST_AFTER):
        pending_entry.fire(sid)

    assert _row(sid).status == "stopped"
    market.resolve.assert_not_called()


# ---------------------------------------------------------------------------
# Races out of waiting
# ---------------------------------------------------------------------------


def test_a_webhook_while_waiting_enters_at_once_and_ends_the_wait(market):
    sid = _make()
    assert _wait(sid).waiting

    with _at(BEFORE):
        result = engine.start_run(sid, USER, "sandbox", trigger_source="webhook")

    assert result.ok and result.run_id
    row = _row(sid)
    assert row.status == "running" and row.pending_entry_at is None
    assert sid in market.jobs["removed"]

    # The job, had it still been installed, finds it running and does nothing.
    with _at(JUST_AFTER):
        pending_entry.fire(sid)
    assert len(store.list_runs(sid)) == 1


def test_a_cancel_ends_the_wait_and_a_later_entry_job_does_nothing(market):
    sid = _make()
    assert _wait(sid).waiting

    assert pending_entry.cancel(sid, USER) is True
    assert pending_entry.cancel(sid, USER) is False

    assert _row(sid).status == "stopped"
    assert sid in market.jobs["removed"]
    assert "entry_cancelled" in _kinds(sid)

    with _at(JUST_AFTER):
        pending_entry.fire(sid)
    assert store.list_runs(sid) == []
    market.resolve.assert_not_called()


def test_a_cancel_landing_after_the_entry_claimed_changes_nothing(market):
    """The cancel lands at the claim: after it, the strategy is running and stays so."""
    sid = _make()
    assert _wait(sid).waiting
    cancelled = []
    real_claim = store.claim_strategy_for_run

    def claim_then_cancel(strategy_id, from_status="stopped"):
        won = real_claim(strategy_id, from_status=from_status)
        cancelled.append(pending_entry.cancel(strategy_id, USER))
        return won

    with _at(JUST_AFTER), patch.object(store, "claim_strategy_for_run", claim_then_cancel):
        pending_entry.fire(sid)

    assert cancelled == [False]
    assert _row(sid).status == "running"


def test_a_cancel_landing_before_the_entry_claim_wins_and_nothing_enters(market):
    sid = _make()
    assert _wait(sid).waiting
    real_claim = store.claim_strategy_for_run

    def cancel_then_claim(strategy_id, from_status="stopped"):
        if from_status == "waiting":
            pending_entry.cancel(strategy_id, USER)
            return real_claim(strategy_id, from_status=from_status)
        # The entry job's start enters from the wait only; it must not fall
        # back to claiming a stopped strategy the trader just cancelled.
        return real_claim(strategy_id, from_status=from_status)

    with _at(JUST_AFTER), patch.object(store, "claim_strategy_for_run", cancel_then_claim):
        pending_entry.fire(sid)

    assert _row(sid).status == "stopped"
    assert store.list_runs(sid) == []
    market.dispatch.assert_not_called()


# ---------------------------------------------------------------------------
# Restart and the scheduler
# ---------------------------------------------------------------------------


def test_a_restart_reinstalls_each_wait_and_a_missed_one_runs_at_once(market):
    ahead = _make(_config(name="Ahead"))
    missed = _make(_config(name="Missed"))
    assert _wait(ahead).waiting
    assert _wait(missed).waiting
    market.jobs["scheduled"].clear()

    with _at(DUE + timedelta(minutes=10)):
        # Push one wait's due time into the future, as a later entry would be.
        store.db_session.query(store.SmStrategy).filter_by(id=ahead).update(
            {"pending_entry_at": DUE + timedelta(hours=1)}
        )
        store.db_session.commit()
        summary = pending_entry.restore_all()

    assert summary["restored"] >= 2
    scheduled = dict(market.jobs["scheduled"])
    assert scheduled[ahead] == DUE + timedelta(hours=1)
    assert scheduled[missed] == DUE + timedelta(minutes=10, seconds=1)


def test_the_entry_job_is_installed_with_no_misfire_grace():
    scheduler = sched.start(paused=True)
    try:
        due = datetime.utcnow() + timedelta(hours=2)
        assert sched.schedule_entry(4242, due) is True
        job = scheduler.get_job(sched.entry_job_id(4242))
        assert job is not None
        assert job.misfire_grace_time is None
        assert job.func is pending_entry.fire
        assert job.args == (4242,)
        assert sched._strategy_id_from_job_id(job.id) == 4242
        assert sched.remove_entry_job(4242) is True
        assert scheduler.get_job(sched.entry_job_id(4242)) is None
    finally:
        sched.shutdown()


def test_a_scheduled_square_off_cancels_a_waiting_entry(market):
    sid = _make()
    assert _wait(sid).waiting

    with patch.object(engine, "stop_run") as stop:
        sched.run_scheduled_stop(sid)

    stop.assert_not_called()
    assert _row(sid).status == "stopped"
    assert "entry_cancelled" in _kinds(sid)


def test_a_scheduled_start_does_not_restart_a_waiting_strategy(market):
    sid = _make(_config(scheduler={"enabled": True, "days": ["MON"], "start_time": "09:00"}))
    assert _wait(sid).waiting

    with patch.object(engine, "start_run") as start:
        sched.run_scheduled_start(sid)

    start.assert_not_called()
