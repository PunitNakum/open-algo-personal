"""The History page's data: the range it covers, trade dates and estimated taxes.

The page pairs fills into trades itself, with the same function the strategy's
Trades tab uses, so the server's part is choosing the runs (the user's own,
one mode, started inside the range, the strategies asked for), returning their
fills, and estimating what each fill paid in taxes and statutory charges.

Times are naive UTC as stored. 03:45 UTC is 09:15 IST.
"""

import sys
from datetime import date, datetime
from pathlib import Path

import pytest
import pytz
from flask import Flask

sys.path.insert(0, str(Path(__file__).parents[1]))

from blueprints import strategy_module  # noqa: E402
from database import strategy_module_db as store  # noqa: E402
from database.engine_factory import create_db_engine  # noqa: E402
from limiter import limiter  # noqa: E402
from services.strategy_module import history  # noqa: E402

USER = "tester"
OTHER = "somebody-else"


# --------------------------------------------------------------------- pure


def test_the_range_defaults_to_three_months_up_to_today():
    assert history.parse_range(None, None, date(2026, 12, 24)) == (
        date(2026, 9, 25),
        date(2026, 12, 24),
    )


@pytest.mark.parametrize(
    ("start", "end", "message"),
    [
        ("24-12-2026", None, "Dates must be written as YYYY-MM-DD."),
        ("2026-12-24", "2026-12-01", "The start date is after the end date."),
        ("2025-01-01", "2026-12-24", "Choose a range of at most 400 days."),
    ],
)
def test_a_range_that_cannot_be_used_says_why(start, end, message):
    assert history.parse_range(start, end, date(2026, 12, 24)) == message


def test_the_range_runs_from_ist_midnight_to_the_midnight_after_the_last_day():
    assert history.utc_bounds(date(2026, 12, 23), date(2026, 12, 24)) == (
        datetime(2026, 12, 22, 18, 30),
        datetime(2026, 12, 24, 18, 30),
    )


def test_a_run_belongs_to_the_ist_day_it_started():
    # 15:00 IST on the 23rd, exiting the next morning: the 23rd's trade.
    assert history.trade_date("2026-12-23T09:30:00+00:00") == "2026-12-23"
    # 01:30 IST on the 24th is still the 23rd in UTC.
    assert history.trade_date("2026-12-23T20:00:00+00:00") == "2026-12-24"
    assert history.trade_date(None) is None


def order(**overrides):
    body = {
        "symbol": "NIFTY29DEC2625350CE",
        "exchange": "NFO",
        "action": "SELL",
        "product": "NRML",
        "status": "complete",
        "qty": 65,
        "filled_qty": 65,
        "avg_fill_price": 205.0,
    }
    body.update(overrides)
    return body


def test_an_option_sale_pays_more_tax_than_its_purchase():
    # STT on options is charged on the sell side.
    sell = history.fill_taxes(order(action="SELL"), "NRML")
    buy = history.fill_taxes(order(action="BUY"), "NRML")
    assert sell > buy > 0


def test_a_fill_with_nothing_traded_pays_nothing():
    assert history.fill_taxes(order(filled_qty=0), "NRML") == 0.0
    assert history.fill_taxes(order(avg_fill_price=None), "NRML") == 0.0
    assert history.fill_taxes(order(exchange="NSE_INDEX"), "NRML") == 0.0


def test_an_old_complete_row_without_a_filled_quantity_is_charged_on_its_quantity():
    assert history.fill_taxes(order(filled_qty=None), "NRML") == history.fill_taxes(order(), "NRML")


# --------------------------------------------------------------------- endpoint


@pytest.fixture(scope="module", autouse=True)
def isolated_store(tmp_path_factory):
    path = tmp_path_factory.mktemp("strategy-history") / "strategy-history-test.db"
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


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(limiter, "enabled", False)
    monkeypatch.setattr(store, "utcnow", lambda: datetime(2026, 12, 24, 6, 0))
    application = Flask(__name__)
    application.config.update(TESTING=True, SECRET_KEY="history-tests", PROPAGATE_EXCEPTIONS=True)
    application.register_blueprint(strategy_module.strategy_module_bp)
    test_client = application.test_client()
    with test_client.session_transaction() as flask_session:
        flask_session["logged_in"] = True
        flask_session["user"] = USER
        flask_session["login_time"] = datetime.now(pytz.timezone("Asia/Kolkata")).isoformat()
    return test_client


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


def make_run(strategy_id, started_at, mode="live"):
    row = store.SmStrategyRun(
        strategy_id=strategy_id, mode=mode, broker="kotak", started_at=started_at
    )
    store.db_session.add(row)
    store.db_session.commit()
    return row.id


def make_order(run_id, kind="entry", action="SELL", filled_qty=65, price=205.0, status="complete"):
    row = store.SmStrategyOrder(
        run_id=run_id,
        leg_id=1,
        kind=kind,
        symbol="NIFTY29DEC2625350CE",
        exchange="NFO",
        action=action,
        qty=65,
        product="NRML",
        status=status,
        avg_fill_price=price,
        filled_qty=filled_qty,
    )
    store.db_session.add(row)
    store.db_session.commit()
    return row.id


def test_history_returns_the_runs_in_range_and_their_fills_with_taxes(client):
    sid = make_strategy()
    inside = make_run(sid, datetime(2026, 12, 23, 9, 30))  # 15:00 IST on the 23rd
    make_run(sid, datetime(2026, 11, 1, 4, 0))  # before the range
    entry = make_order(inside, "entry", "SELL", price=205.0)
    exit_ = make_order(inside, "exit_manual", "BUY", price=209.85)
    make_order(inside, "entry", "SELL", filled_qty=0, status="rejected")

    body = client.get("/strategy/api/history?start=2026-12-01&end=2026-12-24").get_json()

    assert body["start"] == "2026-12-01" and body["end"] == "2026-12-24"
    assert [(r["id"], r["trade_date"], r["strategy_name"]) for r in body["runs"]] == [
        (inside, "2026-12-23", "Short Straddle")
    ]
    assert [o["id"] for o in body["orders"]] == [entry, exit_]
    assert all(o["taxes"] > 0 for o in body["orders"])
    assert [s["name"] for s in body["strategies"]] == ["Short Straddle"]


def test_history_never_mixes_live_and_sandbox(client):
    sid = make_strategy()
    live = make_run(sid, datetime(2026, 12, 23, 4, 0), "live")
    sandbox = make_run(sid, datetime(2026, 12, 23, 5, 0), "sandbox")

    live_body = client.get("/strategy/api/history").get_json()
    sandbox_body = client.get("/strategy/api/history?mode=sandbox").get_json()

    assert live_body["mode"] == "live"
    assert [r["id"] for r in live_body["runs"]] == [live]
    assert [r["id"] for r in sandbox_body["runs"]] == [sandbox]


def test_history_narrows_to_the_strategies_asked_for(client):
    a = make_strategy(name="A")
    b = make_strategy(name="B")
    run_a = make_run(a, datetime(2026, 12, 23, 4, 0))
    make_run(b, datetime(2026, 12, 23, 4, 0))

    picked = client.get(f"/strategy/api/history?strategy_ids={a}").get_json()
    none = client.get("/strategy/api/history?strategy_ids=").get_json()

    assert [r["id"] for r in picked["runs"]] == [run_a]
    assert none["runs"] == [] and none["orders"] == []
    assert {s["name"] for s in none["strategies"]} == {"A", "B"}


def test_history_leaves_out_another_users_runs(client):
    theirs = make_strategy(user=OTHER, name="Theirs")
    make_run(theirs, datetime(2026, 12, 23, 4, 0))
    body = client.get(f"/strategy/api/history?strategy_ids={theirs}").get_json()
    assert body["runs"] == []
    assert body["strategies"] == []


@pytest.mark.parametrize(
    "query",
    ["start=2026/12/01", "start=2026-12-24&end=2026-12-01", "mode=paper", "strategy_ids=a,b"],
)
def test_history_refuses_what_it_cannot_read(client, query):
    assert client.get(f"/strategy/api/history?{query}").status_code == 400
