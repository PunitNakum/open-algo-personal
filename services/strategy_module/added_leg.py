"""Add a leg to a running batch strategy by hand, from its option chain.

The leg joins the open run and is managed exactly like a configured one: it
counts in the run's MTM and combined stop and target, carries its own optional
stop and target, and is squared off at the exit time, by Close all, by Close
leg and by the kill switch. It exists for this run only; the strategy's
configuration is not changed.

**The order goes through the engine's own entry path** (``_place_entries``),
so it is recorded before the broker is called, sent to the run's pinned mode
and bound broker and account, and its fill is matched to its own order row.

**The leg's risk is durable before its order.** Recovery rebuilds a leg from
its order rows and takes its stop and target from the newest checkpoint, and a
hand-added leg has no configured stop to fall back on. So the leg is written
to a checkpoint first, and an add whose checkpoint cannot be written places
nothing.

**A stop always wins.** The run lock refuses an add once a stop is requested,
and a leg whose entry is still pending keeps the run managed, so a stop that
lands between the install and the broker call stays pending and exits the leg
once its entry fills.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from database import strategy_module_db as store
from services.option_symbol_service import find_option_in_database
from services.strategy_module import state
from services.strategy_module.analysis import parse_contract
from services.strategy_module.symbol_resolver import derivatives_exchange
from utils.logging import get_logger

logger = get_logger(__name__)


@dataclass(frozen=True)
class AddedLegRequest:
    """A validated request to add one leg to the open run."""

    symbol: str
    exchange: str
    position: str
    lots: int
    #: The destination the trader saw on the page; refused if the run's differs.
    mode: str
    sl_pts: float | None
    target_pts: float | None


@dataclass(frozen=True)
class AddedLegResult:
    """What the add did: the leg it created and whether the broker took its entry."""

    ok: bool
    error: str | None = None
    leg_id: int | None = None
    broker_order_id: str | None = None


def _refuse(message: str) -> AddedLegResult:
    return AddedLegResult(ok=False, error=message)


def _lot_size(symbol: str, exchange: str) -> int | None:
    contract = find_option_in_database(symbol, exchange)
    if contract is None:
        return None
    lot_size = contract.get("lotsize")
    if isinstance(lot_size, bool) or not isinstance(lot_size, int | float):
        return None
    return int(lot_size) if lot_size > 0 and float(lot_size).is_integer() else None


def _contract_refusal(strategy_row: Any, request: AddedLegRequest) -> str | None:
    """Why the contract cannot be added to this strategy, or None."""
    contract = parse_contract(request.symbol)
    underlying = str(strategy_row.underlying or "").upper()
    venue = derivatives_exchange(str(strategy_row.underlying_exchange or ""))
    if contract is None or contract.underlying != underlying or request.exchange != venue:
        return (
            f"{request.symbol} on {request.exchange} is not a future or option of "
            f"{underlying} on {venue}. Add a leg from this strategy's own option chain."
        )
    return None


def add_leg(strategy_id: int, user_id: str, request: AddedLegRequest) -> AddedLegResult:
    """Add one leg to the strategy's open run and place its entry.

    Refused with a sentence when the strategy is not a batch strategy, has no
    open run, is stopping, trades another underlying, or the contract or its
    lot size cannot be read from the master contract.
    """
    from services.strategy_module import engine

    strategy_row = store.get_strategy(strategy_id, user_id)
    if strategy_row is None:
        return _refuse("Strategy not found")
    if (strategy_row.strategy_kind or "batch") == "signal":
        return _refuse(
            "Legs can be added to a batch strategy only. A signal strategy's legs "
            "are opened by its signals."
        )
    current = strategy_row.current_run_id
    run_id = int(current) if current else None
    run_row = store.get_run(run_id) if run_id else None
    if (
        run_id is None
        or strategy_row.status != "running"
        or run_row is None
        or run_row.stopped_at is not None
    ):
        return _refuse("The strategy is not running. Start a run, then add the leg.")
    mode = str(run_row.mode)
    if mode != request.mode:
        return _refuse(
            f"This run trades in {'Live' if mode == 'live' else 'Sandbox'}, not the mode "
            "the page showed. Reload the page and check the destination."
        )
    if mode == "live" and not strategy_row.live_enabled:
        return _refuse("This strategy is not enabled for live trading. Enable it first.")

    refusal = _contract_refusal(strategy_row, request)
    if refusal:
        return _refuse(refusal)
    lot_size = _lot_size(request.symbol, request.exchange)
    if lot_size is None:
        return _refuse(
            f"{request.symbol} could not be found in the master contract. "
            "Download the master contract, or pick a listed strike."
        )

    api_key = engine._api_key_for(user_id)
    if not api_key:
        return _refuse("No API key is configured for this user. Create one under API Key.")

    leg: dict[str, Any] = {
        "position": request.position,
        "symbol": request.symbol,
        "exchange": request.exchange,
        "lots": request.lots,
        "quantity": request.lots * lot_size,
        "position_ref": state.new_position_ref(),
        "sl_pts": request.sl_pts,
        "target_pts": request.target_pts,
        "trail": {},
        "risk_unit": "points",
    }
    installed = state.install_added_leg(run_id, leg)
    if installed is None:
        return _refuse("The run is stopping, so no leg can be added.")
    leg_id = int(installed["leg_id"])

    with state.run_state(run_id) as run:
        snapshot = state.snapshot_for_checkpoint(run) if run is not None else None
    if snapshot is None or not store.write_checkpoint(run_id, snapshot):
        state.discard_added_leg(run_id, leg_id, leg["position_ref"])
        return _refuse("The new leg could not be saved, so no order was placed. Try again.")

    if state.is_stopping(run_id):
        state.reject_entry_intent(run_id, leg_id, leg["position_ref"])
        return _refuse("The run began stopping, so the leg's order was not placed.")

    engine._emit(
        strategy_id,
        user_id,
        "leg_added",
        (
            f"Leg {leg_id} added by hand: {'Buy' if request.position == 'B' else 'Sell'} "
            f"{request.lots} {'lot' if request.lots == 1 else 'lots'} of {request.symbol}"
        ),
        run_id=run_id,
        leg_id=leg_id,
    )
    engine._subscribe_run(run_id, [installed])
    placed = engine._place_entries(
        run_id,
        store.strategy_to_dict(strategy_row),
        [installed],
        mode,
        api_key,
        user_id,
    )
    outcome = placed[0] if placed else {"ok": False, "error": "The order was not placed"}
    return AddedLegResult(
        ok=bool(outcome.get("ok")),
        error=None if outcome.get("ok") else str(outcome.get("error") or "The order was refused"),
        leg_id=leg_id,
        broker_order_id=outcome.get("broker_order_id"),
    )
