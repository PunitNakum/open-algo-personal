# services/python_strategy_analytics_service.py
"""MTM curve and Strategy Builder analysis for Python Strategies.

Reads fills tagged with the Python strategy's name (from SandboxTrades in
sandbox mode and OrderLog + tradebook in live mode) and computes MTM using
stored 30-second WebSocket LTP ticks from ``database.pnl_ticks_db`` (zero
broker historical API calls).
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import pytz

from database.pnl_ticks_db import get_position_ticks
from services.strategy_module import analysis, mtm_series
from services.strategy_module.symbol_resolver import lot_size_for
from utils.logging import get_logger

logger = get_logger(__name__)

_IST = pytz.timezone("Asia/Kolkata")


def _parse_iso_dt(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        if value.tzinfo is not None:
            return value.astimezone(UTC).replace(tzinfo=None)
        return value
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%d-%b-%Y %H:%M:%S"):
        try:
            dt = datetime.strptime(text, fmt)
            # Assume IST wall-clock if naive string
            return _IST.localize(dt).astimezone(UTC).replace(tzinfo=None)
        except ValueError:
            continue
    try:
        dt = datetime.fromisoformat(text)
        if dt.tzinfo is None:
            return _IST.localize(dt).astimezone(UTC).replace(tzinfo=None)
        return dt.astimezone(UTC).replace(tzinfo=None)
    except Exception:
        return None


def _to_naive_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is not None:
        return dt.astimezone(UTC).replace(tzinfo=None)
    return _IST.localize(dt).astimezone(UTC).replace(tzinfo=None)


def _get_sandbox_fills(strategy_names: set[str], day_start_utc: datetime) -> list[dict[str, Any]]:
    """Fetch today's SandboxTrades matching any name in ``strategy_names``."""
    if not strategy_names:
        return []
    try:
        from database.sandbox_db import SandboxTrades

        day_start_ist = day_start_utc.replace(tzinfo=UTC).astimezone(_IST).replace(tzinfo=None)
        rows = (
            SandboxTrades.query.filter(
                SandboxTrades.strategy.in_(list(strategy_names)),
                SandboxTrades.trade_timestamp >= day_start_ist,
            )
            .order_by(SandboxTrades.trade_timestamp.asc())
            .all()
        )
        fills: list[dict[str, Any]] = []
        # Track open net qty & earliest fill time per (strategy, symbol, exchange)
        # so we can also pick up manual "UI Exit Position" square-offs.
        open_by_key: dict[tuple[str, str, str], int] = {}
        first_ts_by_key: dict[tuple[str, str, str], datetime] = {}

        for r in rows:
            ts = _to_naive_utc(r.trade_timestamp) or day_start_utc
            action = (r.action or "").upper()
            qty = int(r.quantity or 0)
            fills.append(
                {
                    "strategy": r.strategy,
                    "symbol": r.symbol,
                    "exchange": r.exchange,
                    "action": action,
                    "quantity": qty,
                    "filled_quantity": qty,
                    "average_price": float(r.price or 0),
                    "product": r.product or "MIS",
                    "status": "complete",
                    "timestamp": ts,
                }
            )
            key = (r.strategy, r.symbol, r.exchange)
            signed = qty if action == "BUY" else -qty
            open_by_key[key] = open_by_key.get(key, 0) + signed
            if key not in first_ts_by_key:
                first_ts_by_key[key] = ts

        # Include manual UI exits ("UI Exit Position") for any contract left open
        open_symbols = list({sym for (_st, sym, _ex), q in open_by_key.items() if q != 0})
        if open_symbols:
            ui_exits = (
                SandboxTrades.query.filter(
                    SandboxTrades.strategy == "UI Exit Position",
                    SandboxTrades.symbol.in_(open_symbols),
                    SandboxTrades.trade_timestamp >= day_start_ist,
                )
                .order_by(SandboxTrades.trade_timestamp.asc())
                .all()
            )
            for ex in ui_exits:
                ex_ts = _to_naive_utc(ex.trade_timestamp) or day_start_utc
                ex_action = (ex.action or "").upper()
                ex_qty = int(ex.quantity or 0)
                if ex_qty <= 0:
                    continue
                for key, net_q in list(open_by_key.items()):
                    strat_name, sym, exch = key
                    if sym != ex.symbol or exch != ex.exchange or net_q == 0:
                        continue
                    if ex_ts < first_ts_by_key[key]:
                        continue
                    if (net_q > 0 and ex_action == "SELL") or (net_q < 0 and ex_action == "BUY"):
                        take_qty = min(abs(net_q), ex_qty)
                        fills.append(
                            {
                                "strategy": strat_name,
                                "symbol": ex.symbol,
                                "exchange": ex.exchange,
                                "action": ex_action,
                                "quantity": take_qty,
                                "filled_quantity": take_qty,
                                "average_price": float(ex.price or 0),
                                "status": "complete",
                                "timestamp": ex_ts,
                            }
                        )
                        open_by_key[key] = net_q + (take_qty if ex_action == "BUY" else -take_qty)
                        ex_qty -= take_qty
                        if ex_qty <= 0:
                            break

        fills.sort(key=lambda f: f["timestamp"])
        return fills
    except Exception as e:
        logger.debug(f"Error reading SandboxTrades for Python strategies: {e}")
        return []


def _get_live_fills(
    strategy_names: set[str],
    day_start_utc: datetime,
    api_key: str | None,
) -> list[dict[str, Any]]:
    """Fetch today's live fills tagged with ``strategy_names`` via OrderLog + tradebook."""
    if not strategy_names:
        return []

    order_map: dict[str, dict[str, Any]] = {}
    try:
        from database.apilog_db import OrderLog

        day_start_ist = day_start_utc.replace(tzinfo=UTC).astimezone(_IST).replace(tzinfo=None)
        logs = (
            OrderLog.query.filter(OrderLog.created_at >= day_start_ist)
            .order_by(OrderLog.created_at.asc())
            .all()
        )
        for log in logs:
            try:
                req = json.loads(log.request_data) if isinstance(log.request_data, str) else {}
                resp = json.loads(log.response_data) if isinstance(log.response_data, str) else {}
            except Exception:
                continue
            strat = (req.get("strategy") or "").strip()
            if strat not in strategy_names:
                continue
            orderid = str(resp.get("orderid") or "").strip()
            if not orderid or resp.get("status") != "success":
                continue
            ts = _to_naive_utc(log.created_at) or day_start_utc
            order_map[orderid] = {
                "strategy": strat,
                "symbol": req.get("symbol", ""),
                "exchange": req.get("exchange", ""),
                "action": (req.get("action") or "").upper(),
                "quantity": int(float(req.get("quantity") or 0)),
                "product": req.get("product") or "MIS",
                "timestamp": ts or day_start_utc,
            }
    except Exception as e:
        logger.debug(f"Error reading OrderLog for Python strategies: {e}")
        return []

    if not order_map:
        return []

    tradebook_by_order: dict[str, dict[str, Any]] = {}
    if api_key:
        try:
            from services.tradebook_service import get_tradebook

            ok, tb_resp, _ = get_tradebook(api_key=api_key)
            if ok and isinstance(tb_resp, dict):
                for tr in tb_resp.get("data") or []:
                    oid = str(tr.get("orderid") or "").strip()
                    if oid in order_map:
                        tradebook_by_order[oid] = tr
        except Exception as e:
            logger.debug(f"Error reading tradebook for Python strategy fills: {e}")

    fills: list[dict[str, Any]] = []
    for oid, base in order_map.items():
        tr = tradebook_by_order.get(oid)
        if tr:
            qty = int(float(tr.get("quantity") or base["quantity"] or 0))
            price = float(tr.get("average_price") or tr.get("price") or 0)
            ts = _parse_iso_dt(tr.get("timestamp") or tr.get("fill_timestamp")) or base["timestamp"]
        else:
            # If tradebook hasn't matched yet, skip unconfirmed fill
            continue
        if qty <= 0:
            continue
        fills.append(
            {
                "strategy": base["strategy"],
                "symbol": tr.get("symbol") or base["symbol"],
                "exchange": tr.get("exchange") or base["exchange"],
                "action": (tr.get("action") or base["action"]).upper(),
                "quantity": qty,
                "filled_quantity": qty,
                "average_price": price,
                "product": base.get("product") or tr.get("product") or "MIS",
                "status": "complete",
                "timestamp": ts,
            }
        )
    return fills


def _compute_trace_from_fills(
    strategy_idx: int,
    strategy_name: str,
    mode: str,
    fills: list[dict[str, Any]],
    now_utc: datetime,
) -> dict[str, Any] | None:
    """Build an ``mtm_series.build``-compatible trace from fills + DB ticks."""
    if not fills:
        return None

    fills_sorted = sorted(fills, key=lambda f: f["timestamp"])
    first_ts = mtm_series.floor_minute(fills_sorted[0]["timestamp"])
    end_ts = mtm_series.floor_minute(now_utc)
    if end_ts < first_ts:
        end_ts = first_ts

    today_ist = datetime.now(_IST).date().strftime("%Y-%m-%d")

    # Load stored 30s DB ticks per symbol and bucket to minute-level last LTP
    symbol_prices: dict[tuple[str, str], dict[datetime, float]] = {}
    for f in fills_sorted:
        key = (f["symbol"], f["exchange"])
        if key in symbol_prices:
            continue
        ticks = get_position_ticks(f["symbol"], f["exchange"], today_ist)
        by_min: dict[datetime, float] = {}
        for t in ticks:
            dt_min = mtm_series.floor_minute(
                datetime.fromtimestamp(int(t["timestamp"]), tz=UTC).replace(tzinfo=None)
            )
            by_min[dt_min] = float(t["close"])
        symbol_prices[key] = by_min

    # Walk minute by minute from first_ts to end_ts
    samples: list[dict[str, Any]] = []
    net_qty: dict[tuple[str, str], int] = {}
    avg_cost: dict[tuple[str, str], float] = {}
    last_price: dict[tuple[str, str], float] = {}
    realized = 0.0
    fill_idx = 0
    cursor = first_ts

    while cursor <= end_ts:
        while fill_idx < len(fills_sorted) and mtm_series.floor_minute(fills_sorted[fill_idx]["timestamp"]) <= cursor:
            f = fills_sorted[fill_idx]
            key = (f["symbol"], f["exchange"])
            qty = int(f["quantity"])
            px = float(f["average_price"])
            signed = qty if f["action"] == "BUY" else -qty

            cur_q = net_qty.get(key, 0)
            cur_avg = avg_cost.get(key, 0.0)

            if cur_q == 0 or (cur_q > 0 and signed > 0) or (cur_q < 0 and signed < 0):
                new_q = cur_q + signed
                if new_q != 0:
                    avg_cost[key] = (abs(cur_q) * cur_avg + abs(signed) * px) / abs(new_q)
                net_qty[key] = new_q
            else:
                close_q = min(abs(cur_q), abs(signed))
                if cur_q > 0:
                    realized += (px - cur_avg) * close_q
                else:
                    realized += (cur_avg - px) * close_q
                new_q = cur_q + signed
                net_qty[key] = new_q
                if new_q == 0:
                    avg_cost[key] = 0.0
                elif (cur_q > 0 and new_q < 0) or (cur_q < 0 and new_q > 0):
                    avg_cost[key] = px

            last_price[key] = px
            fill_idx += 1

        unrealized = 0.0
        open_count = 0
        for key, q in net_qty.items():
            if q == 0:
                continue
            open_count += 1
            px = symbol_prices.get(key, {}).get(cursor)
            if px is not None:
                last_price[key] = px
            else:
                px = last_price.get(key, avg_cost.get(key, 0.0))
            if q > 0:
                unrealized += (px - avg_cost[key]) * q
            else:
                unrealized += (avg_cost[key] - px) * abs(q)

        samples.append(
            (
                cursor,
                round(realized + unrealized, 2),
                open_count,
            )
        )
        cursor += timedelta(minutes=1)

    open_legs = [
        {
            "symbol": sym,
            "exchange": exch,
            "quantity": q,
            "avg_price": round(avg_cost[(sym, exch)], 4),
            "last_price": round(last_price.get((sym, exch), avg_cost[(sym, exch)]), 4),
        }
        for (sym, exch), q in net_qty.items()
        if q != 0
    ]

    return {
        "strategy_id": strategy_idx,
        "strategy_name": strategy_name,
        "mode": mode,
        "started_at": first_ts,
        "stopped_at": None,
        "baseline": 0.0,
        "final": None,
        "samples": samples,
        "live_state": {
            "realized": round(realized, 2),
            "open_legs": open_legs,
        },
    }


def build_python_strategies_mtm(
    strategies: list[dict[str, Any]],
    mode: str | None,
    api_key: str | None,
    target_strategy_id: str | None = None,
) -> dict[str, Any]:
    """Compute today's MTM payload for one or all Python strategies."""
    now_utc = datetime.now(UTC).replace(tzinfo=None)
    day_start = mtm_series.ist_day_start(now_utc)

    if target_strategy_id is not None:
        strategies = [s for s in strategies if s["id"] == target_strategy_id]

    names = {s["name"] for s in strategies if s.get("name")}
    name_to_idx = {s["name"]: idx + 1 for idx, s in enumerate(strategies) if s.get("name")}

    sandbox_fills = _get_sandbox_fills(names, day_start)
    live_fills = _get_live_fills(names, day_start, api_key)

    modes: list[str] = []
    if live_fills:
        modes.append("live")
    if sandbox_fills:
        modes.append("sandbox")

    selected_mode = mode
    if selected_mode is None:
        if target_strategy_id is not None:
            selected_mode = "live" if live_fills else ("sandbox" if sandbox_fills else None)
        else:
            selected_mode = "live"

    chosen_fills = live_fills if selected_mode == "live" else (sandbox_fills if selected_mode == "sandbox" else [])

    by_strategy: dict[str, list[dict[str, Any]]] = {}
    for f in chosen_fills:
        by_strategy.setdefault(f["strategy"], []).append(f)

    name_to_id = {s["name"]: s["id"] for s in strategies if s.get("name") and s.get("id")}
    traces: list[dict[str, Any]] = []
    live_legs: dict[str, dict[str, Any]] = {}
    for strat_name, s_fills in by_strategy.items():
        idx = name_to_idx.get(strat_name, 1)
        trace = _compute_trace_from_fills(idx, strat_name, selected_mode or "live", s_fills, now_utc)
        if trace:
            live_state = trace.pop("live_state", None)
            sid = name_to_id.get(strat_name)
            if sid and live_state is not None:
                live_legs[sid] = live_state
            traces.append(trace)

    curve = mtm_series.build(traces, now_utc)
    idx_to_name = {idx: name for name, idx in name_to_idx.items()}
    for item in curve["strategies"]:
        item["name"] = idx_to_name.get(item["strategy_id"], "")

    return {"data": curve, "mode": selected_mode, "modes": modes, "live_legs": live_legs}


def _build_analysis_from_fills(
    fills: list[dict[str, Any]],
    strategy_id: str,
    strategy_name: str,
    mode: str,
) -> tuple[bool, dict[str, Any], int]:
    normalized = [
        {
            **f,
            "side": f["action"],
            "qty": f["quantity"],
            "filled_qty": f["filled_quantity"],
            "avg_fill_price": f["average_price"],
            "filled_at": f["timestamp"].isoformat(),
        }
        for f in fills
    ]

    first = next(
        (c for o in normalized if (c := analysis.parse_contract(str(o.get("symbol") or "")))),
        None,
    )
    exchange = next((str(o.get("exchange") or "") for o in normalized), "")
    lot_size = None
    if first and exchange:
        try:
            from database.symbol import SymToken

            sym_row = SymToken.query.filter_by(symbol=first.symbol, exchange=exchange.upper()).first()
            if sym_row and sym_row.lotsize and int(sym_row.lotsize) > 0:
                lot_size = int(sym_row.lotsize)
        except Exception:
            lot_size = None
    if lot_size is None and first:
        lot_size = lot_size_for(first.underlying, exchange)
    legs = analysis.build(normalized, lot_size)
    if isinstance(legs, str):
        return False, {"status": "error", "message": legs}, 422

    return (
        True,
        {
            "status": "success",
            "data": {
                **legs,
                "strategy_id": strategy_id,
                "strategy_name": strategy_name,
                "run": {
                    "id": 0,
                    "mode": mode,
                    "started_at": fills[0]["timestamp"].isoformat(),
                    "status": "running",
                },
            },
        },
        200,
    )


def build_python_strategy_analysis(
    strategy_id: str,
    strategy_name: str,
    api_key: str | None,
) -> tuple[bool, dict[str, Any], int]:
    """Build Strategy Builder legs from today's fills for one Python strategy."""
    now_utc = datetime.now(UTC).replace(tzinfo=None)
    day_start = mtm_series.ist_day_start(now_utc)
    names = {strategy_name}

    live_fills = _get_live_fills(names, day_start, api_key)
    sandbox_fills = _get_sandbox_fills(names, day_start)

    if live_fills:
        return _build_analysis_from_fills(live_fills, strategy_id, strategy_name, "live")
    if sandbox_fills:
        return _build_analysis_from_fills(sandbox_fills, strategy_id, strategy_name, "sandbox")
    return (
        False,
        {
            "status": "error",
            "message": "This strategy has no filled orders today, so there is nothing to analyse.",
        },
        404,
    )


def build_all_python_strategies_analysis(
    strategies: list[dict[str, Any]],
    mode: str | None,
    api_key: str | None,
) -> tuple[bool, dict[str, Any], int]:
    """Build combined Strategy Builder legs across all Python strategies for today."""
    now_utc = datetime.now(UTC).replace(tzinfo=None)
    day_start = mtm_series.ist_day_start(now_utc)
    names = {s["name"] for s in strategies if s.get("name")}

    selected_mode = mode or "live"
    if selected_mode == "sandbox":
        fills = _get_sandbox_fills(names, day_start)
    else:
        fills = _get_live_fills(names, day_start, api_key)

    if not fills:
        return (
            False,
            {
                "status": "error",
                "message": f"No {selected_mode} Python strategy fills found today to analyse.",
            },
            404,
        )

    fills.sort(key=lambda f: f["timestamp"])
    return _build_analysis_from_fills(fills, "all", "All Python Strategies", selected_mode)


def close_python_strategy_positions(
    strategy_id: str,
    strategy_name: str,
    mode: str | None,
    api_key: str | None,
) -> tuple[bool, dict[str, Any], int]:
    """Square off all open legs for a Python strategy at MARKET."""
    if not api_key:
        return (
            False,
            {"status": "error", "message": "API key not configured for current user."},
            401,
        )

    now_utc = datetime.now(UTC).replace(tzinfo=None)
    day_start = mtm_series.ist_day_start(now_utc)
    names = {strategy_name}

    selected_mode = mode
    if selected_mode == "sandbox":
        fills = _get_sandbox_fills(names, day_start)
    elif selected_mode == "live":
        fills = _get_live_fills(names, day_start, api_key)
    else:
        live_fills = _get_live_fills(names, day_start, api_key)
        if live_fills:
            fills = live_fills
            selected_mode = "live"
        else:
            fills = _get_sandbox_fills(names, day_start)
            selected_mode = "sandbox"

    if not fills:
        return (
            True,
            {
                "status": "success",
                "message": "No open positions to close.",
                "closed": 0,
                "failed": 0,
                "orders": [],
            },
            200,
        )

    net_by_contract: dict[tuple[str, str], int] = {}
    product_by_contract: dict[tuple[str, str], str] = {}
    for f in sorted(fills, key=lambda x: x["timestamp"]):
        key = (f["symbol"], f["exchange"])
        qty = int(f["quantity"])
        signed = qty if f["action"] == "BUY" else -qty
        net_by_contract[key] = net_by_contract.get(key, 0) + signed
        if f.get("product"):
            product_by_contract[key] = str(f["product"])

    open_legs = [(sym, exch, q) for (sym, exch), q in net_by_contract.items() if q != 0]
    if not open_legs:
        return (
            True,
            {
                "status": "success",
                "message": "All positions for this strategy are already flat.",
                "closed": 0,
                "failed": 0,
                "orders": [],
            },
            200,
        )

    from services.place_order_service import place_order

    orders: list[dict[str, Any]] = []
    closed_count = 0
    failed_count = 0

    for sym, exch, net_q in open_legs:
        action = "SELL" if net_q > 0 else "BUY"
        qty = abs(net_q)
        product = product_by_contract.get((sym, exch), "MIS")
        order_payload = {
            "apikey": api_key,
            "strategy": strategy_name,
            "exchange": exch,
            "symbol": sym,
            "action": action,
            "quantity": str(qty),
            "pricetype": "MARKET",
            "product": product,
        }
        try:
            ok, resp, _ = place_order(
                order_data=dict(order_payload),
                api_key=api_key,
                original_data=dict(order_payload),
            )
            if ok:
                closed_count += 1
            else:
                failed_count += 1
            orders.append(
                {
                    "symbol": sym,
                    "exchange": exch,
                    "action": action,
                    "quantity": qty,
                    "status": "success" if ok else "error",
                    "orderid": resp.get("orderid") if isinstance(resp, dict) else None,
                    "message": resp.get("message") if isinstance(resp, dict) else None,
                }
            )
        except Exception as e:
            failed_count += 1
            logger.exception(f"Error closing {exch}:{sym} for Python strategy {strategy_name}: {e}")
            orders.append(
                {
                    "symbol": sym,
                    "exchange": exch,
                    "action": action,
                    "quantity": qty,
                    "status": "error",
                    "message": str(e),
                }
            )

    overall_ok = failed_count == 0
    msg = (
        f"Closed {closed_count} open position(s) at MARKET."
        if overall_ok
        else f"Closed {closed_count} position(s), {failed_count} failed."
    )
    return (
        overall_ok,
        {
            "status": "success" if overall_ok else "error",
            "message": msg,
            "mode": selected_mode,
            "closed": closed_count,
            "failed": failed_count,
            "orders": orders,
        },
        200 if overall_ok else 207,
    )
