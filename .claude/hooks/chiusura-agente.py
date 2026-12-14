#!/usr/bin/env python3
"""SubagentStop hook: a subagent does not end its turn without the final report.

If the last text has neither a report keyword (default ESITO or OUTCOME) nor a question (`?`), answers
{"decision": "block", "reason": ...} and the agent continues. Typical stall: an agent ending its turn "waiting for
the notification" of a background command that never wakes it up. Passes if stop_hook_active is set, the agent is
not selected, no readable text exists or the input is not JSON.
Text: last_assistant_message, else the last assistant text in agent_transcript_path (JSONL), else transcript_path.
Parameters (section "chiusura-agente"): roles (default: every non-built-in agent), exclude, report_keywords
(also readable at the top of "hooks"), reason.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _kitconf  # noqa: E402

H = "chiusura-agente"


def last_text(path):
    try:
        lines = open(path, encoding="utf-8").read().splitlines()
    except (OSError, TypeError):
        return ""
    for line in reversed(lines):
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        msg = ev.get("message") or {}
        if ev.get("type") != "assistant" and msg.get("role") != "assistant":
            continue
        content = msg.get("content")
        if isinstance(content, str) and content.strip():
            return content
        if isinstance(content, list):
            texts = [b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text"]
            text = "\n".join(t for t in texts if t.strip())
            if text:
                return text
    return ""


def main():
    try:
        ev = json.loads(sys.stdin.buffer.read())
        if not isinstance(ev, dict) or ev.get("stop_hook_active") or not _kitconf.agent_selected(ev, H):
            return
        text = ev.get("last_assistant_message") or ""
        if not text.strip():
            text = last_text(ev.get("agent_transcript_path")) or last_text(ev.get("transcript_path"))
        keywords = _kitconf.get(H, "report_keywords", ["ESITO", "OUTCOME"])
        if not text.strip() or "?" in text or any(str(k) in text for k in keywords):
            return
        reason = _kitconf.get(H, "reason", None) or (
            f"run tests and commands in the foreground and end with the final report ({keywords[0]}: ...)")
        print(json.dumps({"decision": "block", "reason": str(reason)}))
    except Exception:
        return


if __name__ == "__main__":
    main()
