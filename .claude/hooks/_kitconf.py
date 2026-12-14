"""Shared parameter reader for the kit hooks.

Parameters live in the optional file `<project>/.claude/workflow-kit.json`, section "hooks":

    {"hooks": {"esito-breve": {"max_lines": 12}, "report_keywords": ["RESULT"]}}

A parameter is looked up in the hook's own section first, then at the top of "hooks" (shared values such as
`report_keywords`), then the default given by the caller. A missing or broken file never raises: defaults apply.
The project directory is $CLAUDE_PROJECT_DIR, falling back to the current directory.
"""
import json
import os
from pathlib import Path

# Built-in agent types that are never subject to the team-only hooks.
BUILTIN_AGENTS = ["Explore", "Plan", "general-purpose", "claude-code-guide", "statusline-setup", "fork"]

# Every parameter the hooks read, with the default each hook uses when the key is missing. Mirrors the
# defaults passed to get() in the hooks; the installer writes it as the model of `.claude/workflow-kit.json`
# (a test keeps the model and this table identical).
DEFAULTS = {
    "report_keywords": ["ESITO", "OUTCOME"],
    "attese-con-scadenza": {"check_bsd_alternation": "auto"},
    "budget-immagini": {"state_dir": None, "extensions": [".png", ".jpg", ".jpeg"], "reminder_at": 12, "stop_at": 15},
    "chiusura-agente": {"roles": None, "exclude": [], "reason": None},
    "esito-breve": {"max_lines": 15, "roles": None, "exclude": [], "reason": None},
    "modello-agenti": {"exempt_type_prefixes": ["auto-clear-context:"],
                       "exempt_prompt_prefixes": ["Sei un teammate rilanciato dalla mod auto-clear-context"],
                       "allowed_models": {},
                       "opus_rules": {r: "Opus-motivo" for r in ("analista", "analyst", "revisore", "reviewer")}},
    "test-allentato": {"flag_trailer": "Loosened-test", "approval_trailer": "Reviewer-approved"},
}


def project_dir():
    return Path(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd())


def _section(project=None):
    try:
        path = Path(project or project_dir()) / ".claude" / "workflow-kit.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        sec = data.get("hooks") if isinstance(data, dict) else None
        return sec if isinstance(sec, dict) else {}
    except (OSError, ValueError):
        return {}


def get(hook, key, default, project=None):
    sec = _section(project)
    own = sec.get(hook)
    if isinstance(own, dict) and key in own:
        return own[key]
    if key in sec and not isinstance(sec[key], dict):  # shared value (hook sections are dicts)
        return sec[key]
    return default


def agent_selected(event, hook):
    """True if the SubagentStop `event` concerns an agent this hook applies to.

    `roles` (list) restricts the hook to those agent types; when unset, every agent applies except the built-in
    ones, plugin agents (`agent_type` containing ":", e.g. "superpowers:code-reviewer") and those in `exclude`.
    With `roles` set, a plugin prefix ("plugin:role") is ignored when matching.
    """
    kind = str(event.get("agent_type") or "")
    if not kind:
        return False
    roles = get(hook, "roles", None)
    if isinstance(roles, list):
        return kind.split(":")[-1] in roles
    if ":" in kind:
        return False
    excluded = BUILTIN_AGENTS + list(get(hook, "exclude", []) or [])
    return kind not in excluded
