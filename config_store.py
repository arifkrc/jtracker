"""Configuration store for JiraNote local web app."""

from __future__ import annotations

import json
import os
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict

APP_DIR = Path(__file__).resolve().parent
CONFIG_PATH = APP_DIR / "config.json"
DEFAULT_VAULT_DIR = APP_DIR / "vault"

DEFAULT_STATUSES = [
    {"name": "To Do", "category": "new"},
    {"name": "In Progress", "category": "indeterminate"},
    {"name": "In Review", "category": "indeterminate"},
    {"name": "Blocked", "category": "indeterminate"},
    {"name": "Done", "category": "done"},
]

DEFAULT_CONFIG: Dict[str, Any] = {
    "vault_dir": str(DEFAULT_VAULT_DIR),
    "demo_initialized": False,
    "saved_filters": [],
    "statuses": DEFAULT_STATUSES,
    "jira": {
        "deployment_type": "datacenter",  # "cloud" | "datacenter"
        "base_url": "",
        "auth_type": "bearer",  # "bearer" | "basic_email_token" | "basic_user_pass"
        "email_or_username": "",
        "api_token": "",
        "jql": "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC",
        "max_results": 50,
        "verify_ssl": True,
    },
    "ui": {
        "theme": "light",
        "left_pane_width": 310,
        "card_layout": "list",  # "list" | "grid"
        "side_col_width": 295,
    },
}


def _deep_merge(base: Dict[str, Any], override: Dict[str, Any]) -> Dict[str, Any]:
    result = dict(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(result.get(k), dict):
            result[k] = _deep_merge(result[k], v)
        else:
            result[k] = v
    return result


_CONFIG_LOCK = threading.RLock()
_CONFIG_CACHE: Dict[str, Any] = {"mtime": -1.0, "data": None}


def load_config() -> Dict[str, Any]:
    with _CONFIG_LOCK:
        if not CONFIG_PATH.exists():
            cfg = json.loads(json.dumps(DEFAULT_CONFIG))
            save_config(cfg)
            return cfg
        try:
            mtime = CONFIG_PATH.stat().st_mtime
            if _CONFIG_CACHE["data"] is not None and _CONFIG_CACHE["mtime"] == mtime:
                return json.loads(json.dumps(_CONFIG_CACHE["data"]))
            raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                raw = {}
        except Exception:
            mtime = -1.0
            raw = {}
        merged = _deep_merge(DEFAULT_CONFIG, raw)
        _CONFIG_CACHE["mtime"] = mtime
        _CONFIG_CACHE["data"] = json.loads(json.dumps(merged))
        return merged


def save_config(cfg: Dict[str, Any]) -> Dict[str, Any]:
    with _CONFIG_LOCK:
        merged = _deep_merge(DEFAULT_CONFIG, cfg)
        payload = json.dumps(merged, ensure_ascii=False, indent=2) + "\n"
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=str(CONFIG_PATH.parent),
                prefix=".config.",
                suffix=".tmp",
                delete=False,
            ) as tmp:
                tmp.write(payload)
                tmp.flush()
                os.fsync(tmp.fileno())
                tmp_path = tmp.name
            try:
                os.chmod(tmp_path, 0o600)
            except OSError:
                pass
            os.replace(tmp_path, CONFIG_PATH)
            tmp_path = None
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
        try:
            _CONFIG_CACHE["mtime"] = CONFIG_PATH.stat().st_mtime
        except OSError:
            _CONFIG_CACHE["mtime"] = -1.0
        _CONFIG_CACHE["data"] = json.loads(json.dumps(merged))
        return merged


def get_vault_dir(cfg: Dict[str, Any] | None = None) -> Path:
    config = cfg if cfg is not None else load_config()
    raw_dir = (config.get("vault_dir") or str(DEFAULT_VAULT_DIR)).strip()
    path = Path(raw_dir).expanduser()
    if not path.is_absolute():
        path = (APP_DIR / path).resolve()
    path.mkdir(parents=True, exist_ok=True)
    return path


def mask_config_for_client(cfg: Dict[str, Any]) -> Dict[str, Any]:
    """Return config with token masked indicator while keeping editable UX smooth."""
    safe = json.loads(json.dumps(cfg))
    token = safe.get("jira", {}).get("api_token", "") or ""
    safe["jira"]["has_token"] = bool(token)
    if token:
        if len(token) > 8:
            safe["jira"]["api_token_masked"] = f"{token[:4]}••••{token[-4:]}"
        else:
            safe["jira"]["api_token_masked"] = "••••••••"
    else:
        safe["jira"]["api_token_masked"] = ""
    # Do not expose raw secret in GET responses
    safe["jira"]["api_token"] = ""
    return safe
