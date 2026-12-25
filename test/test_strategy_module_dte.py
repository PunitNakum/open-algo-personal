"""DTE-wise deployment: a schedule that starts only on chosen days to expiry.

DTE counts trading days to the underlying's nearest options expiry, so the
calendar is faked here rather than read: the cases name the holidays they need.
"""

from datetime import date
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from test_strategy_module_scheduler import _config, _make, _scheduler_config

# restx_api first: see the note in test_strategy_module_order_dispatch.py.
import restx_api  # noqa: F401
from blueprints import strategy_module as blueprint
from database import strategy_module_db as store
from services.strategy_module import dte, engine
from services.strategy_module import scheduler as sched
from services.strategy_module.engine import StartResult

EXPIRY_TUESDAY = date(2026, 12, 29)


def _calendar(holidays: frozenset[date] = frozenset()):
    """Weekends and the given holidays are closed, and nothing else."""
    return patch("utils.trading_calendar._calendar_entries", return_value=(holidays, frozenset()))


@pytest.fixture(autouse=True)
def clean_slate():
    from test_strategy_module_scheduler import _purge

    store.init_db()
    _purge()
    yield
    _purge()


# ------------------------------------------------------------------ counting


@pytest.mark.parametrize(
    ("today", "expected"),
    [
        (date(2026, 12, 29), 0),  # Tuesday, expiry day
        (date(2026, 12, 28), 1),  # Monday
        (date(2026, 12, 25), 2),  # Friday: the weekend is not counted
        (date(2026, 12, 24), 3),
        (date(2026, 12, 23), 4),
    ],
)
def test_dte_counts_trading_days_to_expiry(today, expected):
    with _calendar():
        assert dte.trading_days_to(today, EXPIRY_TUESDAY) == expected


def test_a_holiday_before_expiry_is_skipped_not_counted():
    with _calendar(frozenset({date(2026, 12, 28)})):
        assert dte.trading_days_to(date(2026, 12, 25), EXPIRY_TUESDAY) == 1


def _expiry(ok=True, expiry="29-DEC-26", error=None):
    return SimpleNamespace(ok=ok, expiry=expiry, error=error)


def test_today_dte_reads_the_nearest_options_expiry():
    with (
        _calendar(),
        patch(
            "services.strategy_module.symbol_resolver.resolve_expiry_rank",
            return_value=_expiry(),
        ) as resolve,
    ):
        result = dte.today_dte("NIFTY", "NSE_INDEX", today=date(2026, 12, 28))

    assert (result.dte, result.expiry, result.error) == (1, "29-DEC-26", None)
    resolve.assert_called_once_with("NIFTY", "NSE_INDEX", "options", "weekly")


def test_today_dte_is_refused_when_the_expiry_cannot_be_read():
    with (
        _calendar(),
        patch(
            "services.strategy_module.symbol_resolver.resolve_expiry_rank",
            return_value=_expiry(ok=False, expiry=None, error="No live options expiry"),
        ),
    ):
        result = dte.today_dte("NIFTY", "NSE_INDEX", today=date(2026, 12, 28))

    assert result.dte is None
    assert "master contract" in str(result.error)


def test_today_dte_is_refused_on_a_day_with_no_session():
    with _calendar():
        result = dte.today_dte("NIFTY", "NSE_INDEX", today=date(2026, 12, 27))  # Sunday

    assert result.dte is None
    assert result.error == "Today is not a trading day."


# ----------------------------------------------------------------- the gate


def _dte_strategy(chosen):
    return _make(_config(scheduler=_scheduler_config(dte=chosen)))


def test_a_chosen_dte_day_starts_the_run():
    sid = _dte_strategy([0])

    with (
        patch.object(dte, "today_dte", return_value=dte.TodayDte(dte=0, expiry="29-DEC-26")),
        patch.object(engine, "start_run", return_value=StartResult(ok=True, run_id=5)) as run,
    ):
        sched.run_scheduled_start(sid)

    run.assert_called_once()


def test_another_dte_day_starts_nothing_and_says_why():
    sid = _dte_strategy([0])

    with (
        patch.object(dte, "today_dte", return_value=dte.TodayDte(dte=2, expiry="29-DEC-26")),
        patch.object(engine, "start_run") as run,
    ):
        sched.run_scheduled_start(sid)

    run.assert_not_called()
    events = [e for e in store.list_events(sid) if e["kind"] == "scheduled_start_skipped"]
    assert len(events) == 1
    assert events[0]["severity"] == "info"
    assert events[0]["message"] == (
        "Scheduled start skipped: today is 2 DTE to the 29-DEC-26 expiry, "
        "and this strategy deploys on 0 DTE."
    )


def test_an_unknown_dte_starts_nothing_and_warns():
    sid = _dte_strategy([0, 1])

    with (
        patch.object(dte, "today_dte", return_value=dte.TodayDte(dte=None, error="No expiry.")),
        patch.object(engine, "start_run") as run,
    ):
        sched.run_scheduled_start(sid)

    run.assert_not_called()
    events = [e for e in store.list_events(sid) if e["kind"] == "scheduled_start_skipped"]
    assert [e["severity"] for e in events] == ["warn"]


def test_a_schedule_without_dte_days_starts_every_scheduled_day():
    sid = _make(_config(scheduler=_scheduler_config(dte=[])))

    with (
        patch.object(dte, "today_dte") as lookup,
        patch.object(engine, "start_run", return_value=StartResult(ok=True, run_id=5)) as run,
    ):
        sched.run_scheduled_start(sid)

    lookup.assert_not_called()
    run.assert_called_once()


# --------------------------------------------------------------- validation


def _scheduler_body() -> dict:
    return {
        "enabled": True,
        "days": ["MON", "TUE", "WED", "THU", "FRI"],
        "start_time": "09:15",
        "auto_stop_time": "15:20",
    }


def _scheduler(**fields):
    body = _scheduler_body()
    body.update(fields)
    if "default_mode" in body:
        return blueprint._validate_scheduler(body)
    with patch("database.settings_db.get_analyze_mode", return_value=True):
        return blueprint._validate_scheduler(body)


def test_the_dte_days_are_kept_in_order():
    scheduler = _scheduler(dte=[3, 0, 1])
    assert scheduler is not None
    assert scheduler["dte"] == [0, 1, 3]


def test_no_dte_field_means_every_day():
    scheduler = _scheduler()
    assert scheduler is not None
    assert scheduler["dte"] == []


@pytest.mark.parametrize("value", [[True], ["0"], [5], [-1], [1.0], [1, 1], "0", 0])
def test_a_dte_that_is_not_a_listed_whole_number_is_refused(value):
    with pytest.raises(blueprint.ValidationError):
        _scheduler(dte=value)


# ------------------------------------------------------ the scheduled mode


@pytest.mark.parametrize(("analyze", "expected"), [(True, "sandbox"), (False, "live")])
def test_a_schedule_without_a_mode_starts_where_openalgo_is_switched(analyze, expected):
    with patch("database.settings_db.get_analyze_mode", return_value=analyze):
        scheduler = blueprint._validate_scheduler(_scheduler_body())

    assert scheduler is not None
    assert scheduler["default_mode"] == expected


def test_a_mode_the_caller_sends_is_kept_whatever_the_switch_says():
    with patch("database.settings_db.get_analyze_mode", return_value=True) as switch:
        scheduler = _scheduler(default_mode="live")

    assert scheduler is not None
    assert scheduler["default_mode"] == "live"
    switch.assert_not_called()


def test_a_schedule_is_not_saved_when_the_switch_cannot_be_read():
    from sqlalchemy.exc import OperationalError

    failure = OperationalError("SELECT", {}, Exception("database is locked"))
    with (
        patch("database.settings_db.get_analyze_mode", side_effect=failure),
        pytest.raises(blueprint.ValidationError, match="Live or Sandbox"),
    ):
        blueprint._validate_scheduler(_scheduler_body())
