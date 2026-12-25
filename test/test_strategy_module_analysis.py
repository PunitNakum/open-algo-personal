"""The Analyse page's data: a strategy run's positions as Strategy Builder legs.

Fills are paired per contract, FIFO, by side. What is still held becomes an
open leg at its average entry; what was squared off becomes a closed leg with
its average exit, so the builder freezes that P&L as realized.

Times are naive UTC as stored.
"""

import sys
from datetime import datetime
from pathlib import Path

import pytest
import pytz
from flask import Flask

sys.path.insert(0, str(Path(__file__).parents[1]))

from blueprints import strategy_module  # noqa: E402
from database import strategy_module_db as store  # noqa: E402
from database.engine_factory import create_db_engine  # noqa: E402
from limiter import limiter  # noqa: E402
from services.strategy_module import analysis  # noqa: E402

USER = "tester"
OTHER = "somebody-else"


def fill(symbol, action, qty, price, at, **overrides):
    body = {
        "symbol": symbol,
        "exchange": "NFO",
        "action": action,
        "status": "complete",
        "qty": qty,
        "filled_qty": qty,
        "avg_fill_price": price,
        "filled_at": at,
        "placed_at": at,
    }
    body.update(overrides)
    return body


def built(orders, lot_size=65):
    """The build result, asserted to be legs rather than a refusal."""
    result = analysis.build(orders, lot_size)
    assert isinstance(result, dict), result
    return result


# --------------------------------------------------------------------- pure


def test_an_option_and_a_future_are_read_from_their_symbols():
    assert analysis.parse_contract("NIFTY29DEC2625450CE") == analysis.Contract(
        "NIFTY29DEC2625450CE", "NIFTY", "29DEC26", "OPTION", 25450.0, "CE"
    )
    currency = analysis.parse_contract("USDINR29DEC2683.50PE")
    assert currency is not None
    assert currency.strike == 83.5
    assert analysis.parse_contract("BANKNIFTY29DEC26FUT") == analysis.Contract(
        "BANKNIFTY29DEC26FUT", "BANKNIFTY", "29DEC26", "FUTURE", None, None
    )
    assert analysis.parse_contract("SBIN") is None
    assert analysis.parse_contract("NIFTY29XYZ2625450CE") is None


def test_open_legs_keep_their_entry_and_squared_off_legs_their_exit():
    orders = [
        fill("NIFTY29DEC2625450CE", "SELL", 65, 85.75, "2026-12-24T04:00:00"),
        fill("NIFTY29DEC2626600CE", "BUY", 65, 2.0, "2026-12-24T04:00:01"),
        fill("NIFTY29DEC2625300PE", "SELL", 65, 70.0, "2026-12-24T04:00:02"),
        fill("NIFTY29DEC2625300PE", "BUY", 65, 118.45, "2026-12-24T06:00:00"),
    ]
    result = analysis.build(orders, 65)
    assert result == {
        "underlying": "NIFTY",
        "exchange": "NFO",
        "expiry": "29DEC26",
        "legs": [
            {
                "id": "NIFTY29DEC2625450CE:SELL:open",
                "segment": "OPTION",
                "side": "SELL",
                "lots": 1,
                "lotSize": 65,
                "expiry": "29DEC26",
                "price": 85.75,
                "symbol": "NIFTY29DEC2625450CE",
                "active": True,
                "strike": 25450.0,
                "optionType": "CE",
            },
            {
                "id": "NIFTY29DEC2626600CE:BUY:open",
                "segment": "OPTION",
                "side": "BUY",
                "lots": 1,
                "lotSize": 65,
                "expiry": "29DEC26",
                "price": 2.0,
                "symbol": "NIFTY29DEC2626600CE",
                "active": True,
                "strike": 26600.0,
                "optionType": "CE",
            },
            {
                "id": "NIFTY29DEC2625300PE:SELL:closed",
                "segment": "OPTION",
                "side": "SELL",
                "lots": 1,
                "lotSize": 65,
                "expiry": "29DEC26",
                "price": 70.0,
                "symbol": "NIFTY29DEC2625300PE",
                "active": True,
                "strike": 25300.0,
                "optionType": "PE",
                "exitPrice": 118.45,
            },
        ],
    }


def test_a_partial_exit_splits_into_what_is_held_and_what_was_closed():
    orders = [
        fill("NIFTY29DEC2625450CE", "SELL", 65, 80.0, "2026-12-24T04:00:00"),
        fill("NIFTY29DEC2625450CE", "SELL", 65, 90.0, "2026-12-24T04:05:00"),
        fill("NIFTY29DEC2625450CE", "BUY", 65, 50.0, "2026-12-24T05:00:00"),
    ]
    legs = built(orders)["legs"]
    # FIFO: the 80.00 sale is the one bought back; the 90.00 sale is still held.
    assert [(leg["side"], leg["lots"], leg["price"], leg.get("exitPrice")) for leg in legs] == [
        ("SELL", 1, 90.0, None),
        ("SELL", 1, 80.0, 50.0),
    ]


def test_the_nearest_expiry_an_open_leg_holds_is_the_one_analysed():
    orders = [
        fill("NIFTY26JAN2725000CE", "SELL", 65, 100.0, "2026-12-24T04:00:00"),
        fill("NIFTY29DEC2625000CE", "BUY", 65, 50.0, "2026-12-24T04:00:01"),
        fill("NIFTY24DEC2625000CE", "BUY", 65, 5.0, "2026-12-24T04:00:02"),
        fill("NIFTY24DEC2625000CE", "SELL", 65, 6.0, "2026-12-24T04:10:00"),
    ]
    assert built(orders)["expiry"] == "29DEC26"


def test_orders_that_filled_nothing_are_left_out():
    orders = [
        fill("NIFTY29DEC2625450CE", "SELL", 65, 85.0, "2026-12-24T04:00:00"),
        fill("NIFTY29DEC2625450CE", "BUY", 65, 0, "2026-12-24T05:00:00", status="rejected"),
        fill("NIFTY29DEC2625450CE", "BUY", 65, 40.0, "2026-12-24T05:01:00", filled_qty=0),
    ]
    legs = built(orders)["legs"]
    assert [(leg["side"], leg.get("exitPrice")) for leg in legs] == [("SELL", None)]


@pytest.mark.parametrize(
    ("orders", "lot_size", "message"),
    [
        ([], 65, "This run has no filled orders yet, so there is nothing to analyse."),
        (
            [fill("SBIN", "BUY", 1, 800.0, "t", exchange="NSE")],
            65,
            "SBIN is not a future or an option, and the analysis covers futures and options only.",
        ),
        (
            [
                fill("NIFTY29DEC2625450CE", "SELL", 65, 85.0, "a"),
                fill("BANKNIFTY29DEC2655000CE", "SELL", 30, 85.0, "b"),
            ],
            65,
            "This run trades more than one underlying or exchange, and the analysis "
            "shows one underlying at a time.",
        ),
        (
            [fill("NIFTY29DEC2625450CE", "SELL", 65, 85.0, "a")],
            None,
            "The lot size for NIFTY could not be read. Download the master contract and try again.",
        ),
        (
            [fill("NIFTY29DEC2625450CE", "SELL", 70, 85.0, "a")],
            65,
            "NIFTY29DEC2625450CE holds 70 units, which is not a whole number of lots of 65.",
        ),
    ],
)
def test_a_run_that_cannot_be_analysed_says_why(orders, lot_size, message):
    assert analysis.build(orders, lot_size) == message


# --------------------------------------------------------------------- endpoint


@pytest.fixture(scope="module", autouse=True)
def isolated_store(tmp_path_factory):
    path = tmp_path_factory.mktemp("strategy-analysis") / "strategy-analysis-test.db"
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
    from services.strategy_module import symbol_resolver

    monkeypatch.setattr(limiter, "enabled", False)
    monkeypatch.setattr(symbol_resolver, "lot_size_for", lambda symbol, exchange: 65)
    application = Flask(__name__)
    application.config.update(TESTING=True, SECRET_KEY="analysis-tests", PROPAGATE_EXCEPTIONS=True)
    application.register_blueprint(strategy_module.strategy_module_bp)
    test_client = application.test_client()
    with test_client.session_transaction() as flask_session:
        flask_session["logged_in"] = True
        flask_session["user"] = USER
        flask_session["login_time"] = datetime.now(pytz.timezone("Asia/Kolkata")).isoformat()
    return test_client


def make_strategy(user=USER, name="NIFTY STBT"):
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
    assert config is not None
    row, error = store.create_strategy(user, config)
    assert error is None, error
    assert row is not None
    return row["id"]


def make_run(strategy_id, started_at, mode="live"):
    row = store.SmStrategyRun(
        strategy_id=strategy_id, mode=mode, broker="kotak", started_at=started_at
    )
    store.db_session.add(row)
    store.db_session.commit()
    return row.id


def make_order(run_id, symbol, action, price, filled_qty=65, status="complete", at=None):
    row = store.SmStrategyOrder(
        run_id=run_id,
        leg_id=1,
        kind="entry",
        symbol=symbol,
        exchange="NFO",
        action=action,
        qty=65,
        product="NRML",
        status=status,
        avg_fill_price=price,
        filled_qty=filled_qty,
        placed_at=at or datetime(2026, 12, 24, 4, 0),
    )
    store.db_session.add(row)
    store.db_session.commit()
    return row.id


def test_analysis_returns_the_newest_run_that_filled_an_order(client):
    sid = make_strategy()
    older = make_run(sid, datetime(2026, 12, 23, 4, 0), mode="sandbox")
    make_order(older, "NIFTY29DEC2625000CE", "SELL", 100.0)
    current = make_run(sid, datetime(2026, 12, 24, 4, 0))
    make_order(current, "NIFTY29DEC2625450CE", "SELL", 85.75)
    unfilled = make_run(sid, datetime(2026, 12, 24, 5, 0))
    make_order(unfilled, "NIFTY29DEC2625500CE", "SELL", 0, filled_qty=0, status="rejected")

    reply = client.get(f"/strategy/api/strategies/{sid}/analysis")
    assert reply.status_code == 200
    data = reply.get_json()["data"]
    assert data["strategy_name"] == "NIFTY STBT"
    assert data["run"]["id"] == current
    assert data["run"]["mode"] == "live"
    assert data["underlying"] == "NIFTY"
    assert data["exchange"] == "NFO"
    assert [leg["symbol"] for leg in data["legs"]] == ["NIFTY29DEC2625450CE"]


def test_analysis_reads_the_run_asked_for(client):
    sid = make_strategy()
    older = make_run(sid, datetime(2026, 12, 23, 4, 0), mode="sandbox")
    make_order(older, "NIFTY29DEC2625000CE", "SELL", 100.0)
    newer = make_run(sid, datetime(2026, 12, 24, 4, 0))
    make_order(newer, "NIFTY29DEC2625450CE", "SELL", 85.75)

    data = client.get(f"/strategy/api/strategies/{sid}/analysis?run_id={older}").get_json()["data"]
    assert data["run"]["mode"] == "sandbox"
    assert [leg["symbol"] for leg in data["legs"]] == ["NIFTY29DEC2625000CE"]


def test_analysis_without_a_filled_order_says_there_is_nothing_yet(client):
    sid = make_strategy()
    make_run(sid, datetime(2026, 12, 24, 4, 0))
    reply = client.get(f"/strategy/api/strategies/{sid}/analysis")
    assert reply.status_code == 404
    assert reply.get_json()["message"] == (
        "This strategy has no filled orders yet, so there is nothing to analyse."
    )


def test_analysis_refuses_another_strategys_run(client):
    sid = make_strategy()
    other_sid = make_strategy(name="Other")
    other_run = make_run(other_sid, datetime(2026, 12, 24, 4, 0))
    make_order(other_run, "NIFTY29DEC2625450CE", "SELL", 85.75)
    reply = client.get(f"/strategy/api/strategies/{sid}/analysis?run_id={other_run}")
    assert reply.status_code == 404
    assert reply.get_json()["message"] == "That run does not belong to this strategy."


def test_analysis_hides_another_users_strategy(client):
    sid = make_strategy(user=OTHER)
    run = make_run(sid, datetime(2026, 12, 24, 4, 0))
    make_order(run, "NIFTY29DEC2625450CE", "SELL", 85.75)
    assert client.get(f"/strategy/api/strategies/{sid}/analysis").status_code == 404


def test_analysis_refuses_a_run_id_that_is_not_a_number(client):
    sid = make_strategy()
    assert client.get(f"/strategy/api/strategies/{sid}/analysis?run_id=abc").status_code == 400


def test_analysis_reports_a_failed_read_instead_of_no_trades(client, monkeypatch):
    sid = make_strategy()
    monkeypatch.setattr(store, "analysis_run_and_orders", lambda strategy_id, run_id: None)
    reply = client.get(f"/strategy/api/strategies/{sid}/analysis")
    assert reply.status_code == 500
    assert reply.get_json()["message"] == (
        "The strategy's trades could not be read. Try again in a moment."
    )


def test_analysis_says_why_a_run_cannot_be_analysed(client, monkeypatch):
    from services.strategy_module import symbol_resolver

    monkeypatch.setattr(symbol_resolver, "lot_size_for", lambda symbol, exchange: None)
    sid = make_strategy()
    run = make_run(sid, datetime(2026, 12, 24, 4, 0))
    make_order(run, "NIFTY29DEC2625450CE", "SELL", 85.75)
    reply = client.get(f"/strategy/api/strategies/{sid}/analysis")
    assert reply.status_code == 422
    assert reply.get_json()["message"] == (
        "The lot size for NIFTY could not be read. Download the master contract and try again."
    )
