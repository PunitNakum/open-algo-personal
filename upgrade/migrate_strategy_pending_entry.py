#!/usr/bin/env python3
"""
Migration: sm_strategy columns for a strategy waiting for its entry time

A batch strategy started before its entry time now waits for it instead of
entering at once: the scheduler can start it at 09:00 for a 10:00 entry, and
the strikes are chosen from the prices at 10:00. The wait is recorded on the
strategy row, so it survives a restart:

  pending_entry_at   when the strategy enters (UTC)
  pending_mode       the mode it enters in (live or sandbox)
  pending_trigger    what started it (manual or scheduler)

All three are NULL on every existing row, which is correct: no strategy is
waiting before this release. Nothing else is changed.

This migration is idempotent - safe to run multiple times.

Usage:
    cd upgrade
    uv run migrate_strategy_pending_entry.py           # Apply migration
    uv run migrate_strategy_pending_entry.py --status  # Report without changing anything
"""

import argparse
import os
import sys

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

sys.path.insert(0, PROJECT_ROOT)
# Register the app's SQLite pragmas on this process's engines, so a migration
# waits the same 15s for a write lock the running app does.
import _pragmas  # noqa: F401,E402
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.pool import NullPool

TABLE = "sm_strategy"

#: Mirrors _ADDED_STRATEGY_COLUMNS in database/strategy_module_db.py.
COLUMNS = (
    ("pending_entry_at", "DATETIME"),
    ("pending_mode", "VARCHAR(10)"),
    ("pending_trigger", "VARCHAR(20)"),
)


def resolve_sqlite_path(db_url):
    """Make a relative sqlite:/// path absolute against the project root.

    Run from upgrade/, a relative DATABASE_URL would otherwise point at
    upgrade/db/openalgo.db, which SQLAlchemy creates empty on connect.
    """
    prefix = "sqlite:///"
    if not db_url.startswith(prefix):
        return db_url
    path = db_url[len(prefix) :]
    if os.path.isabs(path):
        return db_url
    return prefix + os.path.join(PROJECT_ROOT, path).replace("\\", "/")


def get_database_url():
    """Read DATABASE_URL from the environment, with the project default."""
    from dotenv import load_dotenv

    load_dotenv(os.path.join(PROJECT_ROOT, ".env"))
    return resolve_sqlite_path(os.getenv("DATABASE_URL", "sqlite:///db/openalgo.db"))


def missing_columns(engine):
    """The columns still to add, or None when the table does not exist yet."""
    inspector = inspect(engine)
    if TABLE not in set(inspector.get_table_names()):
        return None
    existing = {column["name"] for column in inspector.get_columns(TABLE)}
    return [(name, ddl) for name, ddl in COLUMNS if name not in existing]


def show_status(engine):
    missing = missing_columns(engine)
    if missing is None:
        print(f"  [SKIP] {TABLE} does not exist yet. Run migrate_strategy_module.py first.")
        return True
    if not missing:
        print("  [OK] Every pending-entry column is present")
        return True
    print(f"  [PENDING] {len(missing)} column(s) would be added:")
    for name, ddl in missing:
        print(f"    {TABLE}.{name} {ddl}")
    return True


def apply_migration(engine):
    missing = missing_columns(engine)
    if missing is None:
        print(f"  [SKIP] {TABLE} does not exist yet. Run migrate_strategy_module.py first.")
        return True
    if not missing:
        print("  [OK] Every pending-entry column is present")
        return True
    try:
        with engine.begin() as connection:
            for name, ddl in missing:
                connection.execute(text(f"ALTER TABLE {TABLE} ADD COLUMN {name} {ddl}"))
    except Exception as exc:
        print(f"  [FAIL] Could not add the pending-entry columns: {exc}")
        return False
    for name, ddl in missing:
        print(f"  [OK] Added {TABLE}.{name} {ddl}")
    return True


def main():
    parser = argparse.ArgumentParser(description="Add the sm_strategy pending-entry columns")
    parser.add_argument(
        "--status", action="store_true", help="Report what would change without changing it"
    )
    args = parser.parse_args()

    print("Strategy module: wait for entry time")
    print("-" * 60)

    engine = create_engine(get_database_url(), poolclass=NullPool)
    try:
        ok = show_status(engine) if args.status else apply_migration(engine)
    finally:
        engine.dispose()

    print("-" * 60)
    print("Done" if ok else "Failed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
