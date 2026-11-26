"""Use Nebula Memory Spaces to read confirmed data-agent project memory."""

import subprocess
import sys
from pathlib import Path


def main():
    entry = Path(__file__).with_name("project-memory.mjs")
    try:
        return subprocess.run(
            ["node", str(entry), "search", *sys.argv[1:]], check=False
        ).returncode
    except FileNotFoundError:
        print("请安装 Node.js，并确认 node 可从 PATH 运行。", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
