import os
import sys
import tempfile
import time
from datetime import datetime
from unittest.mock import MagicMock, patch

import pytest
import pytz

# Ensure project root is on sys.path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


@pytest.fixture
def isolated_pnl_ticks_db(monkeypatch):
    """Point pnl_ticks_db at a temporary SQLite file for isolated tests."""
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = os.path.join(tmpdir, "test_pnl_ticks.db")
        db_url = f"sqlite:///{db_path}"

        import database.pnl_ticks_db as pnl_ticks_db
        from database.engine_factory import create_db_engine
        from sqlalchemy.orm import scoped_session, sessionmaker

        test_engine = create_db_engine(db_url)
        test_session = scoped_session(
            sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
        )

        monkeypatch.setattr(pnl_ticks_db, "engine", test_engine)
        monkeypatch.setattr(pnl_ticks_db, "db_session", test_session)
        pnl_ticks_db.Base.query = test_session.query_property()
        pnl_ticks_db.init_db()

        yield pnl_ticks_db

        test_session.remove()
        test_engine.dispose()


def test_insert_and_get_position_ticks(isolated_pnl_ticks_db):
    db = isolated_pnl_ticks_db
    rows = [
        {
            "symbol": "SENSEX31DEC2682000PE",
            "exchange": "BFO",
            "trade_date": "2026-12-28",
            "timestamp": 1798445100,
            "ltp": 215.5,
        },
        {
            "symbol": "SENSEX31DEC2682000PE",
            "exchange": "BFO",
            "trade_date": "2026-12-28",
            "timestamp": 1798445130,
            "ltp": 218.25,
        },
    ]
    assert db.insert_position_ticks(rows) == 2

    ticks = db.get_position_ticks("SENSEX31DEC2682000PE", "BFO", "2026-12-28")
    assert ticks == [
        {"timestamp": 1798445100, "close": 215.5},
        {"timestamp": 1798445130, "close": 218.25},
    ]


def test_record_ticks_once_from_websocket(isolated_pnl_ticks_db, monkeypatch):
    import services.pnl_tick_recorder_service as recorder

    monkeypatch.setattr(
        recorder, "_get_active_user_and_api_key", lambda: ("hit", "test-api-key")
    )

    mock_pos_response = {
        "status": "success",
        "data": [
            {"symbol": "SENSEX31DEC2682000PE", "exchange": "BFO", "quantity": 20},
            {"symbol": "CLOSED_SYM", "exchange": "BFO", "quantity": 0},
        ],
    }

    mock_mds = MagicMock()
    mock_mds.get_all_data.return_value = {
        "last_update": time.time(),
        "ltp": {"value": 242.75},
    }

    with (
        patch(
            "services.positionbook_service.get_positionbook",
            return_value=(True, mock_pos_response, 200),
        ),
        patch(
            "services.market_data_service.get_market_data_service",
            return_value=mock_mds,
        ),
    ):
        inserted = recorder.record_ticks_once()

    assert inserted == 1
    today_str = datetime.now(pytz.timezone("Asia/Kolkata")).date().strftime("%Y-%m-%d")
    ticks = isolated_pnl_ticks_db.get_position_ticks(
        "SENSEX31DEC2682000PE", "BFO", today_str
    )
    assert len(ticks) == 1
    assert ticks[0]["close"] == 242.75


def test_pnltracker_prefers_db_ticks_without_get_history(
    isolated_pnl_ticks_db, monkeypatch
):
    import blueprints.pnltracker as pnltracker

    isolated_pnl_ticks_db.insert_position_ticks(
        [
            {
                "symbol": "SENSEX31DEC2682800CE",
                "exchange": "BFO",
                "trade_date": "2026-12-28",
                "timestamp": 1798445100,
                "ltp": 242.0,
            }
        ]
    )

    with patch("blueprints.pnltracker.get_history") as mock_get_history:
        success, resp, status = pnltracker._fetch_symbol_history(
            "SENSEX31DEC2682800CE", "BFO", "2026-12-28", "test-api-key"
        )

    assert success is True
    assert status == 200
    assert resp["data"] == [{"timestamp": 1798445100, "close": 242.0}]
    mock_get_history.assert_not_called()


def test_pnltracker_does_not_call_get_history_by_default(isolated_pnl_ticks_db, monkeypatch):
    import blueprints.pnltracker as pnltracker

    monkeypatch.delenv("PNL_TRACKER_HISTORY_FALLBACK", raising=False)

    with patch("blueprints.pnltracker.get_history") as mock_get_history:
        success, _, status = pnltracker._fetch_symbol_history(
            "MISSING_SYM", "BFO", "2026-12-28", "test-api-key"
        )

    assert success is False
    assert status == 404
    mock_get_history.assert_not_called()


def _fake_auth_row(monkeypatch, name="hit"):
    import database.auth_db as auth_db

    row = MagicMock()
    row.name = name
    query = MagicMock()
    query.filter_by.return_value.first.return_value = row
    monkeypatch.setattr(auth_db.Auth, "query", query, raising=False)
    monkeypatch.setattr(auth_db, "get_api_key_for_tradingview", lambda _name: "test-api-key")


def test_record_ticks_skips_broker_when_no_login_since_rollover(monkeypatch):
    import services.pnl_tick_recorder_service as recorder

    _fake_auth_row(monkeypatch)
    monkeypatch.setattr(
        "utils.session.has_login_this_trading_session", lambda _username: False
    )

    with patch("services.positionbook_service.get_positionbook") as mock_positionbook:
        inserted = recorder.record_ticks_once()

    assert inserted == 0
    mock_positionbook.assert_not_called()


def test_active_user_returned_after_login_this_trading_session(monkeypatch):
    import services.pnl_tick_recorder_service as recorder

    _fake_auth_row(monkeypatch)
    monkeypatch.setattr(
        "utils.session.has_login_this_trading_session", lambda _username: True
    )

    assert recorder._get_active_user_and_api_key() == ("hit", "test-api-key")
