#!/usr/bin/env python3
"""Safe online SQLite backup script (keeps last 7 snapshots)."""
import argparse
import sqlite3
from datetime import datetime
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="Hot backup PaperFlow SQLite database")
    parser.add_argument("--db", default="/home/vege/paperflow/data/library.db")
    parser.add_argument("--out-dir", default="/home/vege/paperflow/backups")
    parser.add_argument("--keep", type=int, default=7)
    args = parser.parse_args()

    src_path = Path(args.db)
    if not src_path.exists():
        print(f"Database not found: {src_path}")
        return

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    dst_path = out_dir / f"library_{stamp}.db"

    src = sqlite3.connect(str(src_path), timeout=15.0)
    dst = sqlite3.connect(str(dst_path))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()

    print(f"Backup created: {dst_path} ({dst_path.stat().st_size} bytes)")

    snapshots = sorted(out_dir.glob("library_*.db"))
    for old in snapshots[: max(0, len(snapshots) - args.keep)]:
        old.unlink(missing_ok=True)
        print(f"Removed old backup: {old.name}")


if __name__ == "__main__":
    main()
