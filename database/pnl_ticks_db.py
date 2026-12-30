# database/pnl_ticks_db.py
"""
Database module for storing 30-second open-position LTP ticks from WebSocket.
Used by PnL Tracker to plot intraday MTM without hitting broker historical APIs.
"""

import os
from datetime import datetime, timedelta

import pytz
from sqlalchemy import Column, Float, Index, Integer, String
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import scoped_session, sessionmaker

from database.engine_factory import create_db_engine
from utils.logging import get_logger

logger = get_logger(__name__)

DATABASE_URL = os.getenv("DATABASE_URL")

engine = create_db_engine(DATABASE_URL)
db_session = scoped_session(sessionmaker(autocommit=False, autoflush=False, bind=engine))
Base = declarative_base()
Base.query = db_session.query_property()

_IST = pytz.timezone("Asia/Kolkata")


class PnLPositionTick(Base):
    """Stores periodic WebSocket LTP snapshots for open/traded positions."""

    __tablename__ = "pnl_position_ticks"

    id = Column(Integer, primary_key=True, autoincrement=True)
    symbol = Column(String(100), nullable=False)
    exchange = Column(String(20), nullable=False)
    trade_date = Column(String(10), nullable=False)  # YYYY-MM-DD in IST
    timestamp = Column(Integer, nullable=False)  # UTC epoch seconds
    ltp = Column(Float, nullable=False)

    __table_args__ = (
        Index(
            "idx_pnl_ticks_sym_exch_date_ts",
            "symbol",
            "exchange",
            "trade_date",
            "timestamp",
        ),
    )


def init_db():
    """Initialize the pnl_position_ticks table."""
    from database.db_init_helper import init_db_with_logging

    init_db_with_logging(Base, engine, "PnL Ticks DB", logger)


def insert_position_ticks(rows: list[dict]) -> int:
    """Bulk-insert a batch of LTP tick rows.

    Each item in ``rows`` must contain:
    ``symbol``, ``exchange``, ``trade_date``, ``timestamp``, ``ltp``.
    Returns the number of inserted rows.
    """
    if not rows:
        return 0

    try:
        objects = [
            PnLPositionTick(
                symbol=row["symbol"],
                exchange=row["exchange"],
                trade_date=row["trade_date"],
                timestamp=int(row["timestamp"]),
                ltp=float(row["ltp"]),
            )
            for row in rows
        ]
        db_session.bulk_save_objects(objects)
        db_session.commit()
        return len(objects)
    except Exception as e:
        db_session.rollback()
        logger.exception(f"Error inserting PnL position ticks: {e}")
        return 0


def get_position_ticks(symbol: str, exchange: str, trade_date: str) -> list[dict]:
    """Fetch stored LTP ticks for a symbol on a trade date, ordered by timestamp.

    Returns rows formatted with ``timestamp`` and ``close`` so they can be fed
    directly into PnL Tracker's DataFrame pipeline.
    """
    try:
        rows = (
            PnLPositionTick.query.filter_by(
                symbol=symbol,
                exchange=exchange,
                trade_date=trade_date,
            )
            .order_by(PnLPositionTick.timestamp.asc())
            .all()
        )
        return [{"timestamp": row.timestamp, "close": float(row.ltp)} for row in rows]
    except Exception as e:
        logger.exception(
            f"Error fetching PnL position ticks for {exchange}:{symbol} on {trade_date}: {e}"
        )
        return []


def cleanup_old_ticks(keep_days: int = 7) -> int:
    """Delete tick rows older than ``keep_days`` days."""
    try:
        cutoff_date = (datetime.now(_IST).date() - timedelta(days=keep_days)).strftime("%Y-%m-%d")
        deleted = (
            PnLPositionTick.query.filter(PnLPositionTick.trade_date < cutoff_date)
            .delete(synchronize_session=False)
        )
        db_session.commit()
        return deleted
    except Exception as e:
        db_session.rollback()
        logger.exception(f"Error cleaning up old PnL position ticks: {e}")
        return 0
