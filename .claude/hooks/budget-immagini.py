#!/usr/bin/env python3
"""PostToolUse hook (matcher: Read), optional: counts image reads per agent.

At `reminder_at` reads it adds a reminder, from `stop_at` on it asks to stop and write the handoff
(hookSpecificOutput.additionalContext). Silent for non-image files. Counters are kept per session and per agent
("main" when there is no agent_id) in a state file guarded by a lock. Any internal error is silent (exit 0).
Parameters (section "budget-immagini"): reminder_at (12), stop_at (15), extensions ([".png",".jpg",".jpeg"]),
state_dir (default <project>/.claude/hooks/.image-budget-state; $KIT_IMAGE_BUDGET_STATE overrides): git-ignore it.
"""
import json
import os
import re
import sys
from pathlib import Path

try:
    import fcntl
except ImportError:
    fcntl = None
    import msvcrt

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _kitconf  # noqa: E402

H = "budget-immagini"


def state_dir():
    d = os.environ.get("KIT_IMAGE_BUDGET_STATE") or _kitconf.get(H, "state_dir", None)
    return Path(d) if d else _kitconf.project_dir() / ".claude" / "hooks" / ".image-budget-state"


def lock(fh):
    if fcntl:
        fcntl.flock(fh, fcntl.LOCK_EX)
    else:
        msvcrt.locking(fh.fileno(), msvcrt.LK_LOCK, 1)


def unlock(fh):
    if not fcntl:
        fh.seek(0)
        msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)


def count(session, agent):
    folder = state_dir()
    folder.mkdir(parents=True, exist_ok=True)
    name = re.sub(r"[^A-Za-z0-9_.-]", "_", session).lstrip(".") or "session"
    path = folder / f"{name}.json"
    with open(folder / f"{name}.lock", "w") as fh:
        lock(fh)
        try:
            try:
                state = json.loads(path.read_text(encoding="utf-8"))
                if not isinstance(state, dict):
                    state = {}
            except (OSError, ValueError):
                state = {}
            prev = state.get(agent)
            n = state[agent] = (prev if isinstance(prev, int) else 0) + 1
            path.write_text(json.dumps(state), encoding="utf-8")
        finally:
            unlock(fh)
    return n


def main():
    try:
        ev = json.loads(sys.stdin.buffer.read())
        path = str((ev.get("tool_input") or {}).get("file_path") or "")
        exts = tuple(str(e).lower() for e in _kitconf.get(H, "extensions", [".png", ".jpg", ".jpeg"]))
        if not path.lower().endswith(exts):
            return
        n = count(str(ev.get("session_id") or "session"), str(ev.get("agent_id") or "main"))
        reminder = int(_kitconf.get(H, "reminder_at", 12))
        stop = int(_kitconf.get(H, "stop_at", 15))
    except Exception:
        return
    text = None
    if n == reminder:
        text = (f"Image budget: {n} images read in this context. Finish the current step and prepare the handoff: "
                "every extra image weighs on all following calls. Do not open more unless necessary.")
    elif n >= stop:
        text = (f"Image budget: {n} images read (limit {stop} exceeded). Stop: do not read more images, "
                "write the handoff now (state, modified files, next step) and end the turn.")
    if text:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": text}}))


if __name__ == "__main__":
    main()
