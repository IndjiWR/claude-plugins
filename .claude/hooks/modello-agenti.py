#!/usr/bin/env python3
"""PreToolUse hook (matcher: Agent): every subagent spawn must state `model` and `effort`.

Optional parameters (section "modello-agenti" in .claude/workflow-kit.json):
  opus_rules      {role | "*": "Label"}: an Opus spawn of that role needs a prompt line `Label: <reason>`
                  ("*" = any role). Default: analista/analyst/revisore/reviewer
                  need `Opus-motivo`.
  allowed_models  {role | "*": ["haiku", "sonnet"]}: substrings the model name must contain. Default: no rule.
  exempt_type_prefixes / exempt_prompt_prefixes: spawns launched by tooling (default: the auto-clear-context mod).
Forks and handoff relaunches are always exempt. Denies via permissionDecision JSON; any internal error allows.
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _kitconf  # noqa: E402

H = "modello-agenti"


def exempt(ti):
    kind = str(ti.get("subagent_type", ""))
    prompt = str(ti.get("prompt", ""))
    if kind == "fork":
        return True
    for p in _kitconf.get(H, "exempt_type_prefixes", ["auto-clear-context:"]):
        if kind.startswith(p):
            return True
    for p in _kitconf.get(H, "exempt_prompt_prefixes", ["Sei un teammate rilanciato dalla mod auto-clear-context"]):
        if prompt.startswith(p):
            return True
    return re.search(r"\.claude[/\\]handoff[/\\](pending|archive)[/\\]", prompt) is not None


def rule(table, kind):
    if isinstance(table, dict):
        return table.get(kind, table.get("*"))
    return None


def reason(ti):
    if exempt(ti):
        return None
    for field in ("model", "effort"):
        if not ti.get(field):
            return (f"Agent spawn without an explicit `{field}`: always set both `model` and `effort` "
                    "(only forks are exempt).")
    kind, model = str(ti.get("subagent_type", "")), str(ti["model"]).lower()
    allowed = rule(_kitconf.get(H, "allowed_models", {}), kind)
    if allowed and not any(str(a).lower() in model for a in allowed):
        return f"Role `{kind}` may only use these models: {', '.join(map(str, allowed))} (got `{ti['model']}`)."
    label = rule(_kitconf.get(H, "opus_rules", _kitconf.DEFAULTS[H]["opus_rules"]), kind)
    if label and "opus" in model:
        if not re.search(r"^\s*" + re.escape(str(label)) + r":[ \t]*\S+", str(ti.get("prompt", "")), re.I | re.M):
            return (f"`{kind}` on Opus needs an explicit reason: add the line `{label}: <reason>` to the prompt, "
                    "or use a cheaper model.")
    return None


if __name__ == "__main__":
    try:
        d = json.loads(sys.stdin.buffer.read())
        if d.get("tool_name") != "Agent":
            sys.exit(0)
        msg = reason(d.get("tool_input") or {})
    except Exception:
        sys.exit(0)
    if msg:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
              "permissionDecision": "deny", "permissionDecisionReason": msg}}))
