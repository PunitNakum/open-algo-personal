"""Today's MTM charts: the curve, the samples behind it and the two endpoints.

The curve (``services/strategy_module/mtm_series.py``) is pure, so most of it
is tested with hand-built traces. The parts that need a database are the
minute samples the checkpoint writer stores, the prune that keeps each run's
opening mark, and the endpoints, which must never add Live and Sandbox
together and must never answer for another user's strategy.

Times are naive UTC throughout, as stored. 03:45 UTC is 09:15 IST.
"""

import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytest
import pytz
from flask import Flask

sys.path.insert(0, str(Path(__file__).parents[1]))

from blueprints import strategy_module  # noqa: E402
from database import strategy_module_db as store  # noqa: E402
from database.engine_factory import create_db_engine  # noqa: E402
from limiter import limiter  # noqa: E402
from services.strategy_module import checkpoint, mtm_series, state  # noqa: E402

USER = "tester"
OTHER = "somebody-else"

DAY = datetime(2026, 12, 24)
OPEN = DAY.replace(hour=3, minute=45)  # 09:15 IST


def at(minutes: int, seconds: int = 0) -> datetime:
    """``minutes`` after 09:15 IST, naive UTC."""
    return OPEN + timedelta(minutes=minutes, seconds=seconds)


def epoch(ts: datetime) -> int:
    return int(ts.replace(tzinfo=pytz.UTC).timestamp())


def trace(strategy_id=1, samples=(), baseline=0.0, stopped_at=None, final=None, mode="live"):
    return {
        "run_id": strategy_id * 100,
        "strategy_id": strategy_id,
        "strategy_name": f"S{strategy_id}",
        "mode": mode,
        "started_at": samples[0][0] if samples else OPEN,
        "stopped_at": stopped_at,
        "final_pnl": final,
        "baseline": baseline,
        "samples": [(ts, value, opens) for ts, value, opens in samples],
    }


# --------------------------------------------------------------------- the day


def test_the_day_starts_at_midnight_ist():
    # 20:00 UTC on the 23rd is 01:30 IST on the 24th.
    assert mtm_series.ist_day_start(datetime(2026, 12, 23, 20, 0)) == datetime(2026, 12, 23, 18, 30)
    # 18:00 UTC on the 23rd is 23:30 IST, still the 23rd.
    assert mtm_series.ist_day_start(datetime(2026, 12, 23, 18, 0)) == datetime(2026, 12, 22, 18, 30)


# --------------------------------------------------------------------- the curve


def test_nothing_recorded_today_draws_nothing():
    curve = mtm_series.build([], at(30))
    assert curve["points"] == []
    assert curve["mtm"] == 0.0
    assert curve["min"] is None and curve["max"] is None
    assert curve["max_drawdown"] == 0.0


def test_an_open_run_is_carried_forward_to_now_one_point_a_minute():
    run = trace(samples=[(at(0), 100.0, 2), (at(2), -50.0, 2)])
    curve = mtm_series.build([run], at(4, 30))

    assert [p["time"] for p in curve["points"]] == [epoch(at(m)) for m in range(5)]
    assert [p["mtm"] for p in curve["points"]] == [100.0, 100.0, -50.0, -50.0, -50.0]
    assert curve["mtm"] == -50.0
    assert curve["open_positions"] == 2


def test_a_stopped_run_keeps_its_final_pnl_and_ends_the_curve_at_the_stop():
    # The last sample says 80, the run then closed at 120: the booked figure wins
    # from the minute it stopped, and with nothing open the curve ends there.
    run = trace(samples=[(at(0), 50.0, 2), (at(1), 80.0, 2)], stopped_at=at(2, 40), final=120.0)
    curve = mtm_series.build([run], at(30))

    assert [p["mtm"] for p in curve["points"]] == [50.0, 80.0, 120.0]
    assert curve["mtm"] == 120.0
    assert curve["open_positions"] == 0


def test_a_stopped_run_still_counts_while_another_is_open():
    stopped = trace(1, samples=[(at(0), 200.0, 1)], stopped_at=at(1, 10), final=250.0)
    running = trace(2, samples=[(at(0), -100.0, 2), (at(3), -40.0, 2)])
    curve = mtm_series.build([stopped, running], at(3, 5))

    assert [p["mtm"] for p in curve["points"]] == [100.0, 150.0, 150.0, 210.0]
    assert curve["strategies"] == [
        {"strategy_id": 1, "mtm": 250.0},
        {"strategy_id": 2, "mtm": -40.0},
    ]
    assert curve["open_positions"] == 2


def test_a_run_carried_over_from_an_earlier_day_starts_today_at_zero():
    # Yesterday it closed the day at +1000. Today's MTM is what moved since.
    run = trace(samples=[(at(0), 1000.0, 1), (at(1), 900.0, 1)], baseline=1000.0)
    curve = mtm_series.build([run], at(1))
    assert [p["mtm"] for p in curve["points"]] == [0.0, -100.0]


def test_samples_from_before_today_are_never_drawn():
    yesterday = at(-24 * 60)
    run = trace(samples=[(yesterday, 999.0, 1), (at(0), 10.0, 1)])
    curve = mtm_series.build([run], at(0))
    assert [p["mtm"] for p in curve["points"]] == [10.0]


def test_min_max_and_drawdown_are_measured_from_a_flat_start():
    # Up to +300, down to -200, back to -100. Drawdown is from the best MTM,
    # which starts at zero, so the deepest is -500 at the low.
    values = [100.0, 300.0, -200.0, -100.0]
    run = trace(samples=[(at(m), v, 1) for m, v in enumerate(values)])
    curve = mtm_series.build([run], at(3))

    assert curve["max"] == {"value": 300.0, "time": epoch(at(1))}
    assert curve["min"] == {"value": -200.0, "time": epoch(at(2))}
    assert [p["drawdown"] for p in curve["points"]] == [0.0, 0.0, -500.0, -400.0]
    assert curve["max_drawdown"] == -500.0


def test_a_loss_from_the_first_minute_is_drawdown():
    run = trace(samples=[(at(0), -250.0, 1)])
    curve = mtm_series.build([run], at(0))
    # Entry at zero the minute before, then the loss.
    assert [p["drawdown"] for p in curve["points"]] == [0.0, -250.0]
    assert curve["max_drawdown"] == -250.0


def test_two_runs_of_one_strategy_today_are_added_together():
    first = trace(1, samples=[(at(0), 100.0, 1)], stopped_at=at(1), final=100.0)
    second = dict(trace(1, samples=[(at(5), 30.0, 1)]), run_id=101)
    curve = mtm_series.build([first, second], at(5))

    assert curve["points"][-1]["mtm"] == 130.0
    assert curve["strategies"] == [{"strategy_id": 1, "mtm": 130.0}]


def test_a_run_is_drawn_from_its_entry_at_zero_to_its_exit():
    # Entered 12:00 IST, first sample 12:02, exited 12:10 at -113.75.
    entry = at(165)
    run = dict(
        trace(samples=[(at(167), -40.0, 2)], stopped_at=at(175, 30), final=-113.75),
        started_at=entry,
    )
    curve = mtm_series.build([run], at(240))

    times = [p["time"] for p in curve["points"]]
    assert times[0] == epoch(entry)
    assert times[-1] == epoch(at(175))
    assert [p["mtm"] for p in curve["points"]][:3] == [0.0, 0.0, -40.0]
    assert curve["mtm"] == -113.75
    assert curve["max"]["value"] == 0.0


def test_a_run_with_only_its_exit_still_draws_a_line_from_its_entry():
    # No sample at all: what a run made before the sampler leaves behind.
    run = dict(trace(stopped_at=at(10, 5), final=-113.75), started_at=at(0, 20))
    curve = mtm_series.build([run], at(60))
    assert [p["mtm"] for p in curve["points"]] == [0.0] * 10 + [-113.75]


def test_a_run_inside_one_minute_draws_from_zero_the_minute_before():
    run = dict(trace(stopped_at=at(0, 50), final=25.0), started_at=at(0, 5))
    curve = mtm_series.build([run], at(5))
    assert [p["mtm"] for p in curve["points"]] == [0.0, 25.0]
    assert curve["points"][0]["time"] == epoch(at(-1))


# --------------------------------------------------------------------- database


@pytest.fixture(scope="module", autouse=True)
def isolated_store(tmp_path_factory):
    path = tmp_path_factory.mktemp("strategy-mtm") / "strategy-mtm-test.db"
    engine = create_db_engine(f"sqlite:///{path.as_posix()}")
    store.db_session.remove()
    store.db_session.configure(bind=engine)
    store.engine = engine
    store.Base.metadata.create_all(bind=engine)
    yield engine
    store.db_session.remove()
    engine.dispose()


@pytest.fixture(autouse=True)
def empty_tables(isolated_store):
    store.db_session.remove()
    with isolated_store.begin() as connection:
        for table in reversed(store.Base.metadata.sorted_tables):
            connection.execute(table.delete())
    yield
    store.db_session.remove()


def make_strategy(user=USER, name="Short Straddle"):
    config, error = strategy_module.validate_strategy_config(
        {
            "name": name,
            "underlying": "NIFTY",
            "underlying_exchange": "NSE_INDEX",
            "strategy_type": "intraday",
            "entry_time": "09:20",
            "exit_time": "15:10",
            "legs": [
                {
                    "segment": "options",
                    "position": "S",
                    "lots": 1,
                    "option_type": "CE",
                    "strike_mode": "atm",
                    "atm_offset": "ATM",
                    "expiry": "weekly",
                }
            ],
        }
    )
    assert error is None, error
    row, error = store.create_strategy(user, config)
    assert error is None, error
    return row["id"]


def make_run(strategy_id, mode="live", started_at=None, stopped_at=None, final=0.0):
    row = store.SmStrategyRun(
        strategy_id=strategy_id,
        mode=mode,
        broker="test",
        started_at=started_at or at(0),
        stopped_at=stopped_at,
        pnl_realized=final,
    )
    store.db_session.add(row)
    store.db_session.commit()
    return row.id


def sample(run_id, ts, value, opens=1):
    assert store.record_mtm_sample(run_id, ts, value, opens)


def test_a_minute_holds_the_last_mtm_seen_in_it():
    run_id = make_run(make_strategy())
    sample(run_id, at(0), 10.0)
    sample(run_id, at(0), 25.0, opens=2)
    sample(run_id, at(1), 30.0)

    rows = store.mtm_traces(USER, mtm_series.ist_day_start(at(0)))[0]["samples"]
    assert rows == [(at(0), 25.0, 2), (at(1), 30.0, 1)]


def test_the_prune_keeps_each_open_runs_opening_mark_and_nothing_else_from_before_today():
    sid = make_strategy()
    carried = make_run(sid, started_at=at(-2 * 24 * 60))
    ended = make_run(sid, started_at=at(-24 * 60), stopped_at=at(-24 * 60 + 30))
    day_start = mtm_series.ist_day_start(at(0))
    for minutes, value in ((-2 * 24 * 60, 10.0), (-24 * 60, 400.0), (-24 * 60 + 5, 500.0)):
        sample(carried, at(minutes), value)
    sample(ended, at(-24 * 60), 70.0)
    sample(carried, at(0), 520.0)

    # The carried run loses its two older rows; the run that ended yesterday is
    # not today's, so it keeps nothing, or every run ever made leaves a row.
    assert store.prune_mtm_samples(day_start) == 3

    left = store.db_session.query(store.SmStrategyMtm).order_by(store.SmStrategyMtm.id).all()
    assert [(r.run_id, float(r.pnl_total)) for r in left] == [
        (carried, 500.0),
        (carried, 520.0),
    ]
    traces = store.mtm_traces(USER, day_start)
    # The carried one reads its opening mark as the baseline.
    assert [t["run_id"] for t in traces] == [carried]
    assert traces[0]["baseline"] == 500.0
    assert traces[0]["samples"] == [(at(0), 520.0, 1)]


def test_traces_are_the_users_own_and_narrow_by_mode_and_strategy():
    mine = make_strategy()
    theirs = make_strategy(user=OTHER, name="Theirs")
    live = make_run(mine, "live")
    sandbox = make_run(mine, "sandbox")
    make_run(theirs, "live")
    day_start = mtm_series.ist_day_start(at(0))

    assert {t["run_id"] for t in store.mtm_traces(USER, day_start)} == {live, sandbox}
    assert [t["run_id"] for t in store.mtm_traces(USER, day_start, mode="sandbox")] == [sandbox]
    assert store.mtm_traces(USER, day_start, strategy_id=theirs) == []


def test_a_stopped_run_carries_its_final_pnl():
    sid = make_strategy()
    run_id = make_run(sid, stopped_at=at(10), final=1234.5)
    traces = store.mtm_traces(USER, mtm_series.ist_day_start(at(0)))
    assert traces[0]["run_id"] == run_id
    assert traces[0]["final_pnl"] == 1234.5
    assert traces[0]["stopped_at"] == at(10)


def test_minutes_with_no_sample_are_filled_from_the_runs_checkpoints():
    sid = make_strategy()
    run_id = make_run(sid, started_at=at(0), stopped_at=at(3, 10), final=-60.0)
    sample(run_id, at(1), -20.0, opens=2)
    for ts, value, status in (
        (at(0, 10), -5.0, "open"),
        (at(0, 50), -8.0, "open"),
        (at(1, 30), -999.0, "open"),  # minute 1 has its own sample, which wins
        (at(2, 40), -45.0, "closed"),
    ):
        store.db_session.add(
            store.SmStrategyCheckpoint(
                run_id=run_id,
                ts=ts,
                pnl_total=value,
                leg_state={"1": {"status": status}, "2": {"status": "closed"}},
            )
        )
    store.db_session.commit()

    trace_ = store.mtm_traces(USER, mtm_series.ist_day_start(at(0)))[0]
    assert trace_["samples"] == [(at(0), -8.0, 1), (at(1), -20.0, 2), (at(2), -45.0, 0)]


def test_the_checkpoint_pass_samples_each_runs_mtm_and_open_positions(monkeypatch):
    sid = make_strategy()
    run_id = make_run(sid)
    state.init_run_state(
        run_id,
        sid,
        [
            {"leg_id": 1, "position": "S", "symbol": "A", "exchange": "NFO", "quantity": 75},
            {"leg_id": 2, "position": "S", "symbol": "B", "exchange": "NFO", "quantity": 75},
        ],
    )
    monkeypatch.setattr(store, "utcnow", lambda: at(3, 42))
    try:
        with state.run_state(run_id) as run:
            run["pnl_total"] = -812.25
            run["legs"]["1"]["status"] = "open"
            run["legs"]["2"]["status"] = "closed"
        checkpoint.write_once(prune=False)
    finally:
        state.clear_run_state(run_id)

    rows = store.db_session.query(store.SmStrategyMtm).all()
    assert [(r.run_id, r.ts, float(r.pnl_total), r.open_positions) for r in rows] == [
        (run_id, at(3), -812.25, 1)
    ]


def test_the_prune_cycle_drops_yesterdays_samples(monkeypatch):
    sid = make_strategy()
    run_id = make_run(sid, started_at=at(-24 * 60))
    sample(run_id, at(-24 * 60), 1.0)
    sample(run_id, at(-24 * 60 + 1), 2.0)
    monkeypatch.setattr(store, "utcnow", lambda: at(0))

    checkpoint.write_once(prune=True)

    left = store.db_session.query(store.SmStrategyMtm).all()
    assert [float(r.pnl_total) for r in left] == [2.0]


# --------------------------------------------------------------------- endpoints


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(limiter, "enabled", False)
    monkeypatch.setattr(store, "utcnow", lambda: at(5))
    application = Flask(__name__)
    application.config.update(TESTING=True, SECRET_KEY="mtm-tests", PROPAGATE_EXCEPTIONS=True)
    application.register_blueprint(strategy_module.strategy_module_bp)
    test_client = application.test_client()
    with test_client.session_transaction() as flask_session:
        flask_session["logged_in"] = True
        flask_session["user"] = USER
        flask_session["login_time"] = datetime.now(pytz.timezone("Asia/Kolkata")).isoformat()
    return test_client


def test_the_total_never_adds_live_and_sandbox_together(client):
    a = make_strategy(name="A")
    b = make_strategy(name="B")
    sample(make_run(a, "live"), at(0), 100.0)
    sample(make_run(b, "live"), at(0), -30.0)
    sample(make_run(b, "sandbox"), at(0), 5000.0)

    live = client.get("/strategy/api/strategies/mtm").get_json()
    sandbox = client.get("/strategy/api/strategies/mtm?mode=sandbox").get_json()

    assert live["mode"] == "live"
    assert live["modes"] == ["live", "sandbox"]
    assert live["data"]["mtm"] == 70.0
    assert {s["name"]: s["mtm"] for s in live["data"]["strategies"]} == {"A": 100.0, "B": -30.0}
    assert sandbox["data"]["mtm"] == 5000.0


def test_the_total_leaves_out_another_users_strategies(client):
    sample(make_run(make_strategy(user=OTHER, name="Theirs")), at(0), 999.0)
    body = client.get("/strategy/api/strategies/mtm").get_json()
    assert body["data"]["points"] == []
    assert body["modes"] == []


def test_an_unknown_mode_is_refused(client):
    response = client.get("/strategy/api/strategies/mtm?mode=paper")
    assert response.status_code == 400


def test_a_strategy_chart_defaults_to_its_latest_runs_mode(client):
    sid = make_strategy()
    sample(make_run(sid, "sandbox", started_at=at(0), stopped_at=at(1), final=40.0), at(0), 40.0)
    sample(make_run(sid, "live", started_at=at(2)), at(2), -15.0)

    body = client.get(f"/strategy/api/strategies/{sid}/mtm").get_json()
    assert body["mode"] == "live"
    assert body["modes"] == ["live", "sandbox"]
    assert body["data"]["mtm"] == -15.0

    sandbox = client.get(f"/strategy/api/strategies/{sid}/mtm?mode=sandbox").get_json()
    assert sandbox["data"]["mtm"] == 40.0


def test_a_strategy_with_no_run_today_answers_an_empty_chart(client):
    sid = make_strategy()
    body = client.get(f"/strategy/api/strategies/{sid}/mtm").get_json()
    assert body["mode"] is None
    assert body["data"]["points"] == []


def test_another_users_strategy_chart_is_not_found(client):
    theirs = make_strategy(user=OTHER, name="Theirs")
    assert client.get(f"/strategy/api/strategies/{theirs}/mtm").status_code == 404
