"""Add leg: a leg added by hand to a running batch strategy's open run.

The leg joins the run's own state and entry path, so these tests check what
the add places, in which mode, what it writes before the broker is called, and
what it refuses and leaves behind.
"""

import dataclasses
from datetime import datetime
from typing import Any
from unittest.mock import patch

import pytest
import pytz
from flask import Flask
from test_strategy_module_engine import USER, _config, _make, _mark_kind, _start

# restx_api first: see the note in test_strategy_module_order_dispatch.py.
import restx_api  # noqa: F401
from blueprints import strategy_module as blueprint
from database import strategy_module_db as store
from limiter import limiter
from services.strategy_module import added_leg, engine, state
from services.strategy_module.added_leg import AddedLegRequest
from services.strategy_module.order_dispatch import DispatchResult

SYMBOL = "NIFTY28MAY2624100PE"


@pytest.fixture(autouse=True)
def clean_slate():
    store.db_session.remove()
    store.init_db()

    def purge():
        for row in store.list_strategies(USER):
            if row["current_run_id"]:
                state.clear_run_state(row["current_run_id"])
            store.set_strategy_status(row["id"], "stopped", None)
            store.delete_strategy(row["id"], USER)
        store.clear_strategy_module_cache()

    purge()
    yield
    purge()


@pytest.fixture
def api_key():
    with patch.object(engine, "_api_key_for", return_value="test-api-key"):
        yield "test-api-key"


@pytest.fixture
def master_contract():
    """The master contract lists the contract with a lot size of 75."""
    with patch.object(
        added_leg, "find_option_in_database", return_value={"symbol": SYMBOL, "lotsize": 75}
    ) as lookup:
        yield lookup


@pytest.fixture
def broker():
    """Placement goes to a fake broker that accepts and records every call."""
    calls: list[dict] = []

    def dispatch(**kwargs):
        calls.append(kwargs)
        return DispatchResult(ok=True, broker_order_id=f"SB-ADD-{len(calls)}", response={})

    with (
        patch.object(engine.order_dispatch, "dispatch_order", side_effect=dispatch),
        patch.object(engine, "_broker_for", return_value="sandbox"),
        patch.object(engine, "_subscribe_run"),
    ):
        yield calls


BASE_REQUEST = AddedLegRequest(
    symbol=SYMBOL,
    exchange="NFO",
    position="S",
    lots=2,
    mode="sandbox",
    sl_pts=30.0,
    target_pts=45.0,
)


def _request(**overrides: Any) -> AddedLegRequest:
    return dataclasses.replace(BASE_REQUEST, **overrides)


def _running(mode="sandbox"):
    sid = _make()
    started = _start(sid, mode=mode)
    assert started.ok is True, started.error
    row = store.get_strategy(sid, USER)
    assert row is not None
    return sid, int(row.current_run_id)


def _run_legs(run_id: int) -> dict[str, Any]:
    """The run's in-memory legs, asserted to exist."""
    with state.run_state(run_id) as run:
        assert run is not None
        return dict(run["legs"])


def _added_orders(sid, leg_id):
    return [row for row in store.list_orders_for_strategy(sid) if row["leg_id"] == leg_id]


# ----------------------------------------------------------------- service


def test_an_added_leg_joins_the_run_and_its_entry_is_placed(api_key, master_contract, broker):
    sid, run_id = _running()

    result = added_leg.add_leg(sid, USER, _request())

    assert result.ok is True, result.error
    assert result.leg_id == 1001
    assert result.broker_order_id == "SB-ADD-1"
    assert len(broker) == 1
    leg = _run_legs(run_id)["1001"]
    assert leg["symbol"] == SYMBOL
    assert leg["position"] == "S"
    assert leg["qty"] == 150
    orders = _added_orders(sid, 1001)
    assert [(row["kind"], row["action"], row["qty"]) for row in orders] == [("entry", "SELL", 150)]


def test_the_leg_stop_and_target_are_checkpointed_before_its_order(
    api_key, master_contract, broker
):
    sid, run_id = _running()
    seen_at_dispatch: list[dict | None] = []
    original = engine.order_dispatch.dispatch_order

    def dispatch(**kwargs):
        seen_at_dispatch.append(store.latest_checkpoint(run_id))
        return original(**kwargs)

    with patch.object(engine.order_dispatch, "dispatch_order", side_effect=dispatch):
        result = added_leg.add_leg(sid, USER, _request())

    assert result.ok is True, result.error
    checkpoint = seen_at_dispatch[0]
    assert checkpoint is not None
    saved = checkpoint["leg_state"]["1001"]
    assert saved["sl_pts"] == 30.0
    assert saved["target_pts"] == 45.0


def test_two_adds_take_the_next_free_ids(api_key, master_contract, broker):
    sid, _run_id = _running()

    first = added_leg.add_leg(sid, USER, _request())
    second = added_leg.add_leg(sid, USER, _request(position="B", sl_pts=None, target_pts=None))

    assert (first.leg_id, second.leg_id) == (1001, 1002)
    assert [row["action"] for row in _added_orders(sid, 1002)] == ["BUY"]


def test_an_add_is_refused_when_the_strategy_is_not_running(api_key, master_contract, broker):
    sid = _make()

    result = added_leg.add_leg(sid, USER, _request())

    assert result.ok is False
    assert result.leg_id is None
    assert "not running" in str(result.error)
    assert broker == []


def test_an_add_is_refused_for_a_signal_strategy(api_key, master_contract, broker):
    sid, _run_id = _running()
    _mark_kind(sid, "signal")

    result = added_leg.add_leg(sid, USER, _request())

    assert result.leg_id is None
    assert "batch strategy" in str(result.error)
    assert broker == []


def test_an_add_is_refused_when_the_page_showed_another_mode(api_key, master_contract, broker):
    sid, run_id = _running(mode="sandbox")

    result = added_leg.add_leg(sid, USER, _request(mode="live"))

    assert result.leg_id is None
    assert "Sandbox" in str(result.error)
    assert "1001" not in _run_legs(run_id)


@pytest.mark.parametrize(
    ("symbol", "exchange"),
    [
        ("BANKNIFTY28MAY2650000CE", "NFO"),
        (SYMBOL, "BFO"),
        ("SBIN", "NFO"),
    ],
)
def test_an_add_is_refused_for_another_underlying_or_venue(
    api_key, master_contract, broker, symbol, exchange
):
    sid, _run_id = _running()

    result = added_leg.add_leg(sid, USER, _request(symbol=symbol, exchange=exchange))

    assert result.leg_id is None
    assert "not a future or option of NIFTY on NFO" in str(result.error)
    master_contract.assert_not_called()


@pytest.mark.parametrize("contract", [None, {"lotsize": 0}, {"lotsize": "75"}, {"lotsize": 7.5}])
def test_an_add_is_refused_when_the_lot_size_cannot_be_read(api_key, broker, contract):
    sid, run_id = _running()

    with patch.object(added_leg, "find_option_in_database", return_value=contract):
        result = added_leg.add_leg(sid, USER, _request())

    assert result.leg_id is None
    assert "master contract" in str(result.error)
    assert "1001" not in _run_legs(run_id)


def test_an_add_whose_checkpoint_fails_places_nothing_and_leaves_no_leg(
    api_key, master_contract, broker
):
    sid, run_id = _running()

    with patch.object(store, "write_checkpoint", return_value=False):
        result = added_leg.add_leg(sid, USER, _request())

    assert result.ok is False
    assert result.leg_id is None
    assert "no order was placed" in str(result.error)
    assert broker == []
    assert _added_orders(sid, 1001) == []
    assert "1001" not in _run_legs(run_id)


def test_an_add_is_refused_once_the_run_is_stopping(api_key, master_contract, broker):
    sid, run_id = _running()
    assert state.mark_stopping(run_id) is True

    result = added_leg.add_leg(sid, USER, _request())

    assert result.leg_id is None
    assert "stopping" in str(result.error)
    assert broker == []


def test_a_stop_landing_after_the_install_cancels_the_order(api_key, master_contract, broker):
    # The stop arrives between the install (which checked the flag) and the
    # broker call: the leg must not be sent, and must not stay pending.
    sid, run_id = _running()
    original = store.write_checkpoint

    def checkpoint_then_stop(run, snapshot):
        written = original(run, snapshot)
        state.mark_stopping(run_id)
        return written

    with patch.object(store, "write_checkpoint", side_effect=checkpoint_then_stop):
        result = added_leg.add_leg(sid, USER, _request())

    assert result.leg_id is None
    assert "began stopping" in str(result.error)
    assert broker == []
    assert _added_orders(sid, 1001) == []
    leg = _run_legs(run_id).get("1001")
    assert leg is None or leg.get("entry_status") != "pending"


def test_a_refused_entry_reports_the_leg_and_the_reason(api_key, master_contract):
    sid, _run_id = _running()

    with (
        patch.object(
            engine.order_dispatch,
            "dispatch_order",
            return_value=DispatchResult(ok=False, error="Insufficient funds"),
        ),
        patch.object(engine, "_broker_for", return_value="sandbox"),
        patch.object(engine, "_subscribe_run"),
    ):
        result = added_leg.add_leg(sid, USER, _request())

    assert result.ok is False
    assert result.leg_id == 1001
    assert "Insufficient funds" in str(result.error)


# ------------------------------------------------------------------- route


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(limiter, "enabled", False)
    application = Flask(__name__)
    application.config.update(TESTING=True, SECRET_KEY="added-leg-tests", PROPAGATE_EXCEPTIONS=True)
    application.register_blueprint(blueprint.strategy_module_bp)
    test_client = application.test_client()
    with test_client.session_transaction() as flask_session:
        flask_session["logged_in"] = True
        flask_session["user"] = USER
        flask_session["login_time"] = datetime.now(pytz.timezone("Asia/Kolkata")).isoformat()
    return test_client


def _body(**overrides):
    body = {
        "symbol": SYMBOL,
        "exchange": "NFO",
        "side": "SELL",
        "lots": 1,
        "mode": "sandbox",
        "sl_pts": 25,
        "target_pts": None,
    }
    body.update(overrides)
    return body


def _post(client, sid, body):
    return client.post(f"/strategy/api/strategies/{sid}/legs", json=body)


def test_the_route_adds_a_leg_and_answers_with_its_id(client, api_key, master_contract, broker):
    sid, _run_id = _running()

    response = _post(client, sid, _body())

    assert response.status_code == 201, response.get_json()
    body = response.get_json()
    assert body is not None
    assert (body["leg_id"], body["broker_order_id"]) == (1001, "SB-ADD-1")


@pytest.mark.parametrize(
    "overrides",
    [
        {"lots": True},
        {"lots": "1"},
        {"lots": 1.0},
        {"lots": 0},
        {"lots": 51},
        {"side": "buy"},
        {"mode": "paper"},
        {"exchange": "NSE"},
        {"symbol": ""},
        {"symbol": 123},
        {"sl_pts": 0},
        {"sl_pts": -5},
        {"sl_pts": "25"},
        {"target_pts": True},
        {"quantity": 75},
    ],
)
def test_the_route_refuses_a_field_of_the_wrong_type_or_value(
    client, api_key, master_contract, broker, overrides
):
    sid, _run_id = _running()

    response = _post(client, sid, _body(**overrides))

    assert response.status_code == 400, response.get_json()
    assert broker == []


def test_the_route_refuses_a_body_that_is_not_an_object(client, api_key, broker):
    sid, _run_id = _running()

    response = _post(client, sid, [_body()])

    assert response.status_code == 400


def test_the_route_answers_409_when_nothing_was_added(client, api_key, master_contract, broker):
    sid = _make()

    response = _post(client, sid, _body())

    assert response.status_code == 409
    body = response.get_json()
    assert body is not None
    assert "not running" in body["message"]


def test_the_route_answers_422_with_the_leg_when_the_broker_refuses(
    client, api_key, master_contract
):
    sid, _run_id = _running()

    with (
        patch.object(
            engine.order_dispatch,
            "dispatch_order",
            return_value=DispatchResult(ok=False, error="Insufficient funds"),
        ),
        patch.object(engine, "_broker_for", return_value="sandbox"),
        patch.object(engine, "_subscribe_run"),
    ):
        response = _post(client, sid, _body())

    assert response.status_code == 422
    body = response.get_json()
    assert body is not None
    assert "Insufficient funds" in body["message"]
    assert body["leg_id"] == 1001


def test_the_route_does_not_reach_another_users_strategy(client, api_key, master_contract, broker):
    created, error = store.create_strategy("someone-else", _config(name="Not yours"))
    assert error is None, error
    assert created is not None

    response = _post(client, created["id"], _body())

    assert response.status_code == 404
    store.delete_strategy(created["id"], "someone-else")
