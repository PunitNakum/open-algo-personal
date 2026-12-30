import os
import sys
import time
from datetime import UTC, datetime
from unittest.mock import patch

import pytz

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def test_compute_trace_from_fills_and_db_ticks():
    from services.python_strategy_analytics_service import _compute_trace_from_fills

    now_utc = datetime(2026, 12, 28, 9, 5, 0)
    fills = [
        {
            "strategy": "sensex_stbt_11am_rbo",
            "symbol": "SENSEX31DEC2682000PE",
            "exchange": "BFO",
            "action": "SELL",
            "quantity": 20,
            "filled_quantity": 20,
            "average_price": 240.0,
            "status": "complete",
            "timestamp": datetime(2026, 12, 28, 9, 0, 10),
        }
    ]
    ts_901 = int(datetime(2026, 12, 28, 9, 1, 30, tzinfo=UTC).timestamp())
    ts_902 = int(datetime(2026, 12, 28, 9, 2, 30, tzinfo=UTC).timestamp())

    with patch(
        "services.python_strategy_analytics_service.get_position_ticks",
        return_value=[
            {"timestamp": ts_901, "close": 230.0},
            {"timestamp": ts_902, "close": 225.0},
        ],
    ):
        trace = _compute_trace_from_fills(
            strategy_idx=1,
            strategy_name="sensex_stbt_11am_rbo",
            mode="live",
            fills=fills,
            now_utc=now_utc,
        )

    assert trace is not None
    assert trace["strategy_name"] == "sensex_stbt_11am_rbo"
    # At 09:00: entry price 240 -> MTM 0.0
    # At 09:01: tick 230 -> (240 - 230) * 20 = +200.0
    # At 09:02: tick 225 -> (240 - 225) * 20 = +300.0
    by_time = {s[0]: s[1] for s in trace["samples"]}
    assert by_time[datetime(2026, 12, 28, 9, 0)] == 0.0
    assert by_time[datetime(2026, 12, 28, 9, 1)] == 200.0
    assert by_time[datetime(2026, 12, 28, 9, 2)] == 300.0


def test_build_python_strategy_analysis_returns_legs():
    from services.python_strategy_analytics_service import build_python_strategy_analysis

    fills = [
        {
            "strategy": "sensex_stbt_11am_rbo",
            "symbol": "SENSEX31DEC2682000PE",
            "exchange": "BFO",
            "action": "SELL",
            "quantity": 20,
            "filled_quantity": 20,
            "average_price": 240.0,
            "status": "complete",
            "timestamp": datetime(2026, 12, 28, 9, 0, 10),
        }
    ]

    with (
        patch("services.python_strategy_analytics_service._get_live_fills", return_value=fills),
        patch("services.python_strategy_analytics_service._get_sandbox_fills", return_value=[]),
        patch("services.python_strategy_analytics_service.lot_size_for", return_value=20),
    ):
        ok, body, status = build_python_strategy_analysis(
            strategy_id="strat-1",
            strategy_name="sensex_stbt_11am_rbo",
            api_key="test-key",
        )

    assert ok is True
    assert status == 200
    assert body["data"]["underlying"] == "SENSEX"
    assert body["data"]["strategy_id"] == "strat-1"
    assert len(body["data"]["legs"]) == 1
    assert body["data"]["legs"][0]["side"] == "SELL"
    assert body["data"]["legs"][0]["lots"] == 1


def test_close_python_strategy_positions_places_market_exits():
    from types import SimpleNamespace
    from unittest.mock import MagicMock

    from services.python_strategy_analytics_service import close_python_strategy_positions

    fills = [
        {
            "strategy": "sensex_stbt_11am_rbo",
            "symbol": "SENSEX31DEC2682100PE",
            "exchange": "BFO",
            "action": "SELL",
            "quantity": 20,
            "filled_quantity": 20,
            "average_price": 234.3,
            "product": "NRML",
            "status": "complete",
            "timestamp": datetime(2026, 12, 28, 9, 0, 10),
        }
    ]

    mock_place_order = MagicMock(
        return_value=(True, {"status": "success", "orderid": "ORD123"}, 200)
    )
    fake_module = SimpleNamespace(place_order=mock_place_order)

    with (
        patch("services.python_strategy_analytics_service._get_sandbox_fills", return_value=fills),
        patch.dict(sys.modules, {"services.place_order_service": fake_module}),
    ):
        ok, body, status = close_python_strategy_positions(
            strategy_id="strat-1",
            strategy_name="sensex_stbt_11am_rbo",
            mode="sandbox",
            api_key="test-key",
        )

    assert ok is True
    assert status == 200
    assert body["closed"] == 1
    assert body["failed"] == 0
    mock_place_order.assert_called_once()
    order_arg = mock_place_order.call_args.kwargs["order_data"]
    assert order_arg["action"] == "BUY"
    assert order_arg["quantity"] == "20"
    assert order_arg["pricetype"] == "MARKET"
    assert order_arg["product"] == "NRML"
    assert order_arg["strategy"] == "sensex_stbt_11am_rbo"
