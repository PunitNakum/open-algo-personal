"""A strategy run's positions as Strategy Builder legs, for the Analyse page.

No I/O. The store reads the run's fills and the lot size; this pairs the
fills of each contract into what is still open and what was squared off, so
the Strategy Builder can draw the payoff, Greeks and P&L of the position the
strategy actually holds.

**Pairing is per contract and FIFO**, by the side of each fill: a SELL fill
against an open long closes it, otherwise it opens or adds to a short. The
leg id is not used, because the builder shows contracts, and two legs of one
strategy on the same strike are one position at the broker.

**A squared-off contract keeps its exit price**, so the builder freezes its
P&L at ``(exit - entry) * qty`` and shows it as realized, beside the open
legs' live P&L.

**Every leg is whole lots of one underlying.** The builder analyses one
underlying on one exchange, and counts in lots; a fill that is not a whole
number of lots, a symbol that is not a future or an option, or a second
underlying is refused with a sentence saying so, never rounded or dropped.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any

_OPTION_RE = re.compile(r"^([A-Z0-9&-]+?)(\d{2}[A-Z]{3}\d{2})(\d+(?:\.\d+)?)(CE|PE)$")
_FUTURE_RE = re.compile(r"^([A-Z0-9&-]+?)(\d{2}[A-Z]{3}\d{2})FUT$")
_MONTHS = ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC")


@dataclass(frozen=True)
class Contract:
    """A derivative symbol split into the parts the builder needs."""

    symbol: str
    underlying: str
    expiry: str
    segment: str
    strike: float | None
    option_type: str | None


@dataclass
class _Lot:
    side: str
    qty: int
    price: Decimal


@dataclass
class _Closed:
    qty: int = 0
    entry_value: Decimal = field(default_factory=lambda: Decimal(0))
    exit_value: Decimal = field(default_factory=lambda: Decimal(0))


def parse_contract(symbol: str) -> Contract | None:
    """The future or option a symbol names, or None for anything else."""
    text = (symbol or "").strip().upper()
    option = _OPTION_RE.match(text)
    if option:
        underlying, expiry, strike, option_type = option.groups()
        if expiry[2:5] not in _MONTHS:
            return None
        return Contract(text, underlying, expiry, "OPTION", float(strike), option_type)
    future = _FUTURE_RE.match(text)
    if future:
        underlying, expiry = future.groups()
        if expiry[2:5] not in _MONTHS:
            return None
        return Contract(text, underlying, expiry, "FUTURE", None, None)
    return None


def _decimal(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    return number if number.is_finite() else None


def filled_quantity(order: dict[str, Any]) -> int:
    """Units an order filled: its filled quantity, else its quantity when complete."""
    qty = order.get("filled_qty")
    if qty is None and str(order.get("status") or "").lower() == "complete":
        qty = order.get("qty")
    return qty if isinstance(qty, int) and not isinstance(qty, bool) and qty > 0 else 0


def _fills(orders: list[dict[str, Any]]) -> list[dict[str, Any]]:
    usable = []
    for order in orders:
        price = _decimal(order.get("avg_fill_price"))
        if filled_quantity(order) > 0 and price is not None and price > 0:
            usable.append(order)
    return sorted(usable, key=lambda o: o.get("filled_at") or o.get("placed_at") or "")


def _expiry_key(expiry: str) -> tuple[int, int, int]:
    return int(expiry[5:7]), _MONTHS.index(expiry[2:5]), int(expiry[0:2])


def _avg(value: Decimal, qty: int) -> float:
    return float((value / qty).quantize(Decimal("0.0001")))


def _leg(
    contract: Contract,
    side: str,
    qty: int,
    lot_size: int,
    price: float,
    exit_price: float | None,
) -> dict[str, Any]:
    leg: dict[str, Any] = {
        "id": f"{contract.symbol}:{side}:{'closed' if exit_price is not None else 'open'}",
        "segment": contract.segment,
        "side": side,
        "lots": qty // lot_size,
        "lotSize": lot_size,
        "expiry": contract.expiry,
        "price": price,
        "symbol": contract.symbol,
        "active": True,
    }
    if contract.strike is not None:
        leg["strike"] = contract.strike
        leg["optionType"] = contract.option_type
    if exit_price is not None:
        leg["exitPrice"] = exit_price
    return leg


def _pair(fills: list[dict[str, Any]]) -> tuple[list[_Lot], dict[str, _Closed]]:
    """FIFO-pair one contract's fills into its open lots and closed totals per side."""
    open_lots: list[_Lot] = []
    closed: dict[str, _Closed] = {}
    for order in fills:
        side = str(order.get("action") or "").upper()
        qty = filled_quantity(order)
        price = _decimal(order.get("avg_fill_price")) or Decimal(0)
        while qty > 0 and open_lots and open_lots[0].side != side:
            lot = open_lots[0]
            matched = min(qty, lot.qty)
            totals = closed.setdefault(lot.side, _Closed())
            totals.qty += matched
            totals.entry_value += lot.price * matched
            totals.exit_value += price * matched
            lot.qty -= matched
            qty -= matched
            if lot.qty == 0:
                open_lots.pop(0)
        if qty > 0:
            open_lots.append(_Lot(side, qty, price))
    return open_lots, closed


def _contracts(fills: list[dict[str, Any]]) -> tuple[dict[str, Contract], set[str]] | str:
    """Each filled symbol's contract and the exchanges traded, or why not."""
    contracts: dict[str, Contract] = {}
    exchanges: set[str] = set()
    for order in fills:
        contract = parse_contract(str(order.get("symbol") or ""))
        if contract is None:
            return (
                f"{order.get('symbol')} is not a future or an option, and the "
                "analysis covers futures and options only."
            )
        if str(order.get("action") or "").upper() not in ("BUY", "SELL"):
            return f"An order for {contract.symbol} has no buy or sell side recorded."
        contracts[contract.symbol] = contract
        exchanges.add(str(order.get("exchange") or "").upper())
    return contracts, exchanges


def _contract_legs(
    contract: Contract, fills: list[dict[str, Any]], lot_size: int
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]] | str:
    """One contract's open and closed legs, or why its quantity cannot be shown."""
    open_lots, closed = _pair(fills)
    open_legs: list[dict[str, Any]] = []
    closed_legs: list[dict[str, Any]] = []
    for side in ("BUY", "SELL"):
        lots = [lot for lot in open_lots if lot.side == side]
        qty = sum(lot.qty for lot in lots)
        if qty:
            if qty % lot_size:
                return (
                    f"{contract.symbol} holds {qty} units, which is not a whole "
                    f"number of lots of {lot_size}."
                )
            value = sum((lot.price * lot.qty for lot in lots), Decimal(0))
            open_legs.append(_leg(contract, side, qty, lot_size, _avg(value, qty), None))
        totals = closed.get(side)
        if totals and totals.qty:
            if totals.qty % lot_size:
                return (
                    f"{contract.symbol} squared off {totals.qty} units, which is not a "
                    f"whole number of lots of {lot_size}."
                )
            entry, exit_price = (
                _avg(totals.entry_value, totals.qty),
                _avg(totals.exit_value, totals.qty),
            )
            closed_legs.append(_leg(contract, side, totals.qty, lot_size, entry, exit_price))
    return open_legs, closed_legs


def build(orders: list[dict[str, Any]], lot_size: int | None) -> dict[str, Any] | str:
    """The builder's legs for one run's orders, or a sentence saying why not.

    ``lot_size`` is the underlying's lot size from the master contract; None
    means it could not be read. Returns ``underlying``, ``exchange``,
    ``expiry`` (the nearest one an open leg holds, else the nearest of all)
    and ``legs``, open legs first.
    """
    fills = _fills(orders)
    if not fills:
        return "This run has no filled orders yet, so there is nothing to analyse."
    found = _contracts(fills)
    if isinstance(found, str):
        return found
    contracts, exchanges = found

    underlyings = {contract.underlying for contract in contracts.values()}
    if len(underlyings) > 1 or len(exchanges) > 1:
        return (
            "This run trades more than one underlying or exchange, and the "
            "analysis shows one underlying at a time."
        )
    if lot_size is None or lot_size <= 0:
        return (
            f"The lot size for {next(iter(underlyings))} could not be read. "
            "Download the master contract and try again."
        )

    open_legs: list[dict[str, Any]] = []
    closed_legs: list[dict[str, Any]] = []
    for symbol, contract in contracts.items():
        own = [order for order in fills if str(order.get("symbol")).upper() == symbol]
        legs = _contract_legs(contract, own, lot_size)
        if isinstance(legs, str):
            return legs
        open_legs.extend(legs[0])
        closed_legs.extend(legs[1])

    held = open_legs or closed_legs
    expiry = min((leg["expiry"] for leg in held), key=_expiry_key)
    return {
        "underlying": next(iter(underlyings)),
        "exchange": next(iter(exchanges)),
        "expiry": expiry,
        "legs": open_legs + closed_legs,
    }
