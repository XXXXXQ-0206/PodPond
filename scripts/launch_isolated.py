"""Spawn a detached Windows development service with isolated env vars and log file."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path


def main() -> int:
    if len(sys.argv) < 5:
        print("Usage: launch_isolated.py <env_json> <log_file> <cwd> <command...>", file=sys.stderr)
        return 2
    env_file = Path(sys.argv[1])
    log_file = Path(sys.argv[2])
    cwd = Path(sys.argv[3])
    cmd = sys.argv[4:]

    env_overrides = json.loads(env_file.read_text(encoding="utf-8"))
    env = dict(os.environ)
    env.update({str(k): str(v) for k, v in env_overrides.items()})

    log_file.parent.mkdir(parents=True, exist_ok=True)
    with open(log_file, "ab") as stream:
        proc = subprocess.Popen(
            cmd,
            cwd=str(cwd),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=stream,
            stderr=subprocess.STDOUT,
            creationflags=subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW,
        )
    print(proc.pid)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
