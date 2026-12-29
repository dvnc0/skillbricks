#!/usr/bin/env python3
"""Group conventional-commit lines from stdin into release note sections."""
import re
import sys

SECTIONS = {"feat": "Added", "fix": "Fixed", "perf": "Fixed"}
LINE = re.compile(r"^(?:[-*]\s*)?(?:[0-9a-f]{7,40}\s+)?(\w+)(?:\([^)]*\))?(!)?:\s*(.+)$")


def main() -> int:
    groups = {"Breaking": [], "Added": [], "Fixed": [], "Internal": []}
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        match = LINE.match(line)
        if not match:
            print(f"cannot parse: {line}", file=sys.stderr)
            return 1
        kind, breaking, text = match.groups()
        section = "Breaking" if breaking else SECTIONS.get(kind, "Internal")
        groups[section].append(text)
    for name, items in groups.items():
        if items:
            print(f"{name}:")
            for item in items:
                print(f"  {item}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
