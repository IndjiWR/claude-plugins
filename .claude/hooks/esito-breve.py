#!/usr/bin/env python3
"""SubagentStop hook: a subagent's final report stays within a few non-empty lines.

If the last message is longer, answers {"decision": "block", "reason": ...} so the agent rewrites it and
puts the details in a file. Passes if stop_hook_active is set (no loops), the agent is not selected, the input is
not a JSON object or no text is found.
Parameters (section "esito-breve"): max_lines (default 15), roles (list; default: every non-built-in agent),
exclude (list), reason.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _kitconf  # noqa: E402

H = "esito-breve"


def main():
    try:
        ev = json.loads(sys.stdin.buffer.read())
        if not isinstance(ev, dict) or ev.get("stop_hook_active") or not _kitconf.agent_selected(ev, H):
            return
        limit = int(_kitconf.get(H, "max_lines", 15))
        lines = [r for r in str(ev.get("last_assistant_message") or "").splitlines() if r.strip()]
        if len(lines) > limit:
            reason = _kitconf.get(H, "reason", None) or (
                f"report too long: rewrite it in at most {limit} lines (outcome, hash, file paths); "
                "put diffs, logs and details in a file and give its path")
            print(json.dumps({"decision": "block", "reason": str(reason)}))
    except Exception:
        return


if __name__ == "__main__":
    main()
