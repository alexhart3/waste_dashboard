"""Keep the backend-only deployment's schedule snapshot in sync with the widget."""
import argparse
from pathlib import Path

from utils.route_assignment import load_schedule


def main():
    root = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", nargs="?", type=Path,
                        default=root.parent / "frontend/public/pickup/pickup-data.json")
    parser.add_argument("--check", action="store_true", help="Fail if the bundled snapshot is out of date.")
    args = parser.parse_args()
    schedule = load_schedule(args.source)
    destination = root / "data/pickup-data.json"
    content = args.source.read_bytes()
    if args.check:
        if not destination.exists() or destination.read_bytes() != content:
            parser.exit(1, "Backend schedule data is stale. Run python backend/sync_schedule_data.py before deploying.\n")
    else:
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = destination.with_suffix(".json.tmp")
        temporary.write_bytes(content)
        temporary.replace(destination)
    print(f"Backend schedule snapshot verified: {len(schedule['schedule'])} services.")


if __name__ == "__main__":
    main()
