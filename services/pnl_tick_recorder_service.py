# services/pnl_tick_recorder_service.py
"""Background service that records open-position WebSocket LTPs every 30s.

Instead of hitting the broker's historical candle REST API (getCandleData)
every time /pnltracker is opened or refreshed, this service samples the live
WebSocket LTP for all currently open positions at a fixed interval (default 30s)
and persists them to ``pnl_position_ticks``.
"""

import os
import threading
import time
from datetime import datetime

import pytz

from database.pnl_ticks_db import cleanup_old_ticks, insert_position_ticks
from utils.db_sessions import remove_all_scoped_sessions
from utils.logging import get_logger

logger = get_logger(__name__)

_IST = pytz.timezone("Asia/Kolkata")

_ENABLED = os.getenv("PNL_TICK_RECORDER_ENABLED", "TRUE").strip().upper() in (
    "TRUE",
    "1",
    "YES",
)
_INTERVAL_SECONDS = max(5, int(os.getenv("PNL_TICK_INTERVAL", "30")))
_WINDOW = os.getenv("PNL_TICK_WINDOW", "09:00-23:30")
_WS_DATA_MAX_AGE = 60

_thread = None
_thread_lock = threading.Lock()
_subscribed_symbols: set[tuple[str, str]] = set()
_last_cleanup_date: str | None = None
_stale_token_reported = False


def _parse_window(spec: str) -> tuple[int, int]:
    """Parse 'HH:MM-HH:MM' into start/end minutes-of-day."""
    try:
        start_s, end_s = spec.split("-")
        sh, sm = (int(x) for x in start_s.strip().split(":"))
        eh, em = (int(x) for x in end_s.strip().split(":"))
        return sh * 60 + sm, eh * 60 + em
    except (ValueError, AttributeError):
        logger.warning(f"Invalid PNL_TICK_WINDOW '{spec}', using 09:00-23:30")
        return 9 * 60, 23 * 60 + 30


_WINDOW_START, _WINDOW_END = _parse_window(_WINDOW)


def _in_market_window() -> bool:
    now = datetime.now(_IST)
    if now.weekday() >= 5:  # Saturday/Sunday
        return False
    minutes = now.hour * 60 + now.minute
    return _WINDOW_START <= minutes <= _WINDOW_END


def _get_active_user_and_api_key() -> tuple[str | None, str | None]:
    """Return (username, api_key) for a broker session logged in this trading day.

    Returns (None, None) when there is no unrevoked session, or when nobody has
    logged in since today's rollover: the stored token died at the rollover, and
    the row is only flagged revoked by a sweep that needs a browser request, so
    without this check a restart sends the broker a dead token every interval.
    """
    global _stale_token_reported
    from database.auth_db import Auth, get_api_key_for_tradingview
    from utils.session import has_login_this_trading_session

    auth_obj = Auth.query.filter_by(is_revoked=False).first()
    if not auth_obj:
        return None, None

    if not has_login_this_trading_session(auth_obj.name):
        if not _stale_token_reported:
            logger.info(
                "PnL tick recorder is waiting: nobody has logged in to the broker "
                "since today's session rollover, so the stored token no longer works. "
                "Recording starts after the next broker login."
            )
            _stale_token_reported = True
        return None, None

    _stale_token_reported = False
    api_key = get_api_key_for_tradingview(auth_obj.name)
    return auth_obj.name, api_key


def _extract_ltp_from_payload(payload: dict) -> float | None:
    """Extract numeric LTP from a MarketDataService or WebSocketClient dict."""
    if not isinstance(payload, dict):
        return None

    # MarketDataService format: {"ltp": {"value": 123.45}, ...}
    ltp_entry = payload.get("ltp")
    if isinstance(ltp_entry, dict):
        val = ltp_entry.get("value")
        if val is not None and float(val) > 0:
            return float(val)
    elif isinstance(ltp_entry, (int, float)) and ltp_entry > 0:
        return float(ltp_entry)

    # Flat WebSocketClient cache format: {"ltp": 123.45} or {"last_price": 123.45}
    for key in ("last_price", "lp", "close"):
        val = payload.get(key)
        if isinstance(val, (int, float)) and val > 0:
            return float(val)

    return None


def _get_ws_ltps(
    symbols: list[tuple[str, str]],
    api_key: str,
) -> dict[tuple[str, str], float]:
    """Fetch fresh LTPs for symbols from MarketDataService or WebSocketClient."""
    ltps: dict[tuple[str, str], float] = {}
    if not symbols:
        return ltps

    now_ts = time.time()
    missing: list[tuple[str, str]] = []

    # 1. Try in-process MarketDataService first (zero overhead when WS runs in-process)
    try:
        from services.market_data_service import get_market_data_service

        mds = get_market_data_service()
        for sym, exch in symbols:
            data = mds.get_all_data(sym, exch)
            if data and (now_ts - data.get("last_update", 0)) <= _WS_DATA_MAX_AGE:
                ltp = _extract_ltp_from_payload(data)
                if ltp is not None:
                    ltps[(sym, exch)] = ltp
                    continue
            missing.append((sym, exch))
    except Exception as e:
        logger.debug(f"MarketDataService lookup failed in PnL tick recorder: {e}")
        missing = list(symbols)

    if not missing:
        return ltps

    # 2. Fallback to WebSocketClient (handles subprocess proxy & ensures subscription)
    try:
        from services.websocket_client import get_websocket_client
        from services.websocket_service import WS_HOST, WS_PORT

        ws_client = get_websocket_client(api_key, WS_HOST, WS_PORT)
        if not ws_client or not ws_client.connected or not ws_client.authenticated:
            return ltps

        to_subscribe = [
            {"symbol": sym, "exchange": exch}
            for sym, exch in missing
            if (sym, exch) not in _subscribed_symbols
        ]
        if to_subscribe:
            ws_client.subscribe(to_subscribe, mode="LTP")
            for item in to_subscribe:
                _subscribed_symbols.add((item["symbol"], item["exchange"]))

        for sym, exch in missing:
            payload = ws_client.get_market_data(sym, exch)
            ltp = _extract_ltp_from_payload(payload)
            if ltp is not None:
                ltps[(sym, exch)] = ltp
    except Exception as e:
        logger.debug(f"WebSocketClient lookup failed in PnL tick recorder: {e}")

    return ltps


def record_ticks_once() -> int:
    """Sample open positions once and persist their WebSocket LTPs to DB."""
    global _last_cleanup_date

    username, api_key = _get_active_user_and_api_key()
    if not username or not api_key:
        return 0

    from services.positionbook_service import get_positionbook

    success, pos_response, _ = get_positionbook(api_key=api_key)
    if not success or not isinstance(pos_response, dict):
        return 0

    positions_data = pos_response.get("data") or []
    open_symbols: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()

    for pos in positions_data:
        try:
            qty = float(pos.get("quantity", 0))
        except (TypeError, ValueError):
            qty = 0.0
        if qty == 0:
            continue
        sym = pos.get("symbol")
        exch = pos.get("exchange")
        if sym and exch and (sym, exch) not in seen:
            seen.add((sym, exch))
            open_symbols.append((sym, exch))

    if not open_symbols:
        return 0

    ltps = _get_ws_ltps(open_symbols, api_key)
    if not ltps:
        return 0

    now_ist = datetime.now(_IST)
    trade_date = now_ist.date().strftime("%Y-%m-%d")
    ts_epoch = int(time.time())

    rows = [
        {
            "symbol": sym,
            "exchange": exch,
            "trade_date": trade_date,
            "timestamp": ts_epoch,
            "ltp": ltp,
        }
        for (sym, exch), ltp in ltps.items()
    ]
    inserted = insert_position_ticks(rows)

    if _last_cleanup_date != trade_date:
        cleanup_old_ticks(keep_days=7)
        _last_cleanup_date = trade_date

    if inserted:
        logger.debug(f"Recorded {inserted} open-position LTP tick(s) for {trade_date}")

    return inserted


def _recorder_loop(db_ready: threading.Event | None = None):
    if db_ready is not None:
        db_ready.wait()

    logger.info(
        f"PnL tick recorder started (interval={_INTERVAL_SECONDS}s, window={_WINDOW})"
    )

    while True:
        try:
            if _in_market_window():
                record_ticks_once()
        except Exception as e:
            logger.debug(f"PnL tick recorder iteration error: {e}")
        finally:
            remove_all_scoped_sessions()

        time.sleep(_INTERVAL_SECONDS)


def start_pnl_tick_recorder(db_ready: threading.Event | None = None):
    """Start the background PnL tick recorder thread (idempotent)."""
    if not _ENABLED:
        logger.info("PnL tick recorder disabled via PNL_TICK_RECORDER_ENABLED")
        return None

    with _thread_lock:
        global _thread
        if _thread is not None and _thread.is_alive():
            return _thread

        _thread = threading.Thread(
            target=_recorder_loop,
            args=(db_ready,),
            name="pnl-tick-recorder",
            daemon=True,
        )
        _thread.start()
        return _thread
