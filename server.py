#!/usr/bin/env python3
"""JiraNote Local Web App Server (Python 3 stdlib, zero external dependencies)."""

from __future__ import annotations

import argparse
import html as html_lib
import ipaddress
import json
import mimetypes
import os
import re
import socket
import ssl
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Optional

import config_store
import jira_client
import storage

APP_DIR = Path(__file__).resolve().parent
STATIC_DIR = APP_DIR / "static"


def _detect_link_service(url: str) -> Dict[str, str]:
    parsed = urllib.parse.urlparse(url)
    host = (parsed.netloc or "").lower()
    path = urllib.parse.unquote(parsed.path or "")
    low_path = path.lower()

    if "docs.google.com" in host:
        if "/spreadsheets" in low_path:
            return {"service": "gsheets", "label": "Google Sheets"}
        if "/document" in low_path:
            return {"service": "gdocs", "label": "Google Docs"}
        if "/presentation" in low_path:
            return {"service": "gslides", "label": "Google Slides"}
        if "/forms" in low_path:
            return {"service": "gforms", "label": "Google Forms"}
    if "drive.google.com" in host:
        return {"service": "gdrive", "label": "Google Drive"}
    if low_path.endswith((".xlsx", ".xls", ".xlsm", ".csv")) or "excel" in host or "sharepoint.com" in host or "1drv.ms" in host:
        return {"service": "excel", "label": "Excel"}
    if "figma.com" in host:
        return {"service": "figma", "label": "Figma"}
    if "github.com" in host or "gitlab" in host:
        return {"service": "git", "label": "Git"}
    if "/browse/" in low_path or "atlassian.net" in host or "jira" in host:
        return {"service": "jira", "label": "Jira"}
    if "confluence" in host or "/wiki/" in low_path:
        return {"service": "wiki", "label": "Wiki"}
    if low_path.endswith(".pdf"):
        return {"service": "pdf", "label": "PDF"}
    return {"service": "web", "label": host.replace("www.", "") or "Link"}


def _fallback_title_from_url(url: str, service_info: Dict[str, str]) -> str:
    parsed = urllib.parse.urlparse(url)
    host = (parsed.netloc or "").replace("www.", "")
    path = urllib.parse.unquote(parsed.path or "").strip("/")
    parts = [p for p in path.split("/") if p]

    # Jira key
    m_jira = re.search(r"/browse/([A-Za-z][A-Za-z0-9_]+-\d+)", parsed.path or "")
    if m_jira:
        return m_jira.group(1).upper()

    # GitHub PR / Issue
    m_gh = re.search(r"github\.com/([^/]+/[^/]+)/(pull|issues)/(\d+)", url)
    if m_gh:
        kind = "PR" if m_gh.group(2) == "pull" else "Issue"
        return f"{m_gh.group(1)} {kind} #{m_gh.group(3)}"

    # Figma design name in path: /design/<id>/<Name> or /file/<id>/<Name>
    if service_info["service"] == "figma" and len(parts) >= 3:
        return parts[2].replace("-", " ").strip()

    # Google Drive/Docs/Sheets private link fallback (clean short label + ID prefix)
    if service_info["service"] in ("gsheets", "gdocs", "gslides", "gforms", "gdrive"):
        m_id = re.search(r"/d/([A-Za-z0-9_-]{6,})", parsed.path or "")
        if m_id:
            return f"{service_info['label']} ({m_id.group(1)[:6]}…)"
        return service_info["label"]

    # File name at end of path (e.g. rapor.xlsx, mimari.pdf)
    if parts:
        last = parts[-1]
        if "." in last and len(last) <= 60:
            return last
        cleaned = re.sub(r"[-_]+", " ", last).strip()
        if cleaned and len(cleaned) <= 60 and not re.fullmatch(r"[0-9a-f]{16,}", cleaned, re.I):
            return cleaned.title() if cleaned.islower() else cleaned

    return host or url


def _clean_fetched_title(raw_title: str) -> str:
    t = html_lib.unescape(re.sub(r"\s+", " ", raw_title or "")).strip()
    # Ignore generic sign-in pages
    low = t.lower()
    if any(b in low for b in ("sign in", "oturum aç", "log in", "login", "access denied", "403 forbidden", "404 not found", "google accounts")):
        return ""
    for suffix in (
        " - Google Sheets",
        " - Google E-Tablolar",
        " - Google Docs",
        " - Google Dokümanlar",
        " - Google Slides",
        " - Google Slaytlar",
        " - Google Drive",
        " – Figma",
        " - Figma",
    ):
        if t.endswith(suffix):
            t = t[: -len(suffix)].strip()
    return t[:120]


def _validate_public_url(url: str) -> None:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("Geçerli bir http:// veya https:// linki girin.")
    hostname = (parsed.hostname or "").strip().lower()
    if not hostname or hostname in ("localhost", "ip6-localhost", "ip6-loopback") or hostname.endswith(".local"):
        raise ValueError("Yerel/iç ağ adresleri güvenlik nedeniyle çözümlenemez.")
    try:
        infos = socket.getaddrinfo(hostname, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError("Alan adı çözümlenemedi.") from exc
    if not infos:
        raise ValueError("Alan adı çözümlenemedi.")
    for info in infos:
        ip_str = info[4][0]
        ip_obj = ipaddress.ip_address(ip_str)
        if not ip_obj.is_global:
            raise ValueError("Özel veya yerel ağ adreslerine sunucu isteği engellendi.")


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        resolved = urllib.parse.urljoin(req.full_url, newurl)
        _validate_public_url(resolved)
        return super().redirect_request(req, fp, code, msg, headers, resolved)


def _extract_og_title(chunk: str) -> str:
    patterns = (
        r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']+)["\']',
        r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:title["\']',
    )
    for pat in patterns:
        m = re.search(pat, chunk, flags=re.IGNORECASE)
        if m:
            return m.group(1)
    return ""


def _resolve_link_metadata(raw_url: str) -> Dict[str, Any]:
    url = (raw_url or "").strip()
    if not url.startswith("http://") and not url.startswith("https://"):
        raise ValueError("Geçerli bir http:// veya https:// linki girin.")

    service_info = _detect_link_service(url)
    suggested = ""
    fetched = False

    try:
        _validate_public_url(url)
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
                "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "tr-TR,tr;q=0.9,en;q=0.8",
            },
        )
        ctx = ssl.create_default_context()
        opener = urllib.request.build_opener(
            _SafeRedirectHandler(),
            urllib.request.HTTPSHandler(context=ctx),
        )
        with opener.open(req, timeout=2.5) as resp:
            ctype = (resp.headers.get("Content-Type") or "").lower()
            if "text/html" in ctype or "application/xhtml" in ctype:
                chunk = resp.read(32768).decode("utf-8", errors="replace")
                m_title = re.search(r"<title[^>]*>(.*?)</title>", chunk, flags=re.IGNORECASE | re.DOTALL)
                candidate = _extract_og_title(chunk) or (m_title.group(1) if m_title else "")
                cleaned = _clean_fetched_title(candidate)
                if cleaned:
                    suggested = cleaned
                    fetched = True
    except Exception:
        pass

    if not suggested:
        suggested = _fallback_title_from_url(url, service_info)

    parsed = urllib.parse.urlparse(url)
    host = (parsed.netloc or "").replace("www.", "")
    return {
        "url": url,
        "title": suggested,
        "service": service_info["service"],
        "service_label": service_info["label"],
        "host": host,
        "fetched": fetched,
    }


def _ensure_initial_demo() -> None:
    cfg = config_store.load_config()
    vault_dir = config_store.get_vault_dir(cfg)
    if not cfg.get("demo_initialized"):
        existing = storage.list_tasks(vault_dir)
        if not existing:
            storage.seed_demo_tasks(vault_dir)
        cfg["demo_initialized"] = True
        config_store.save_config(cfg)
    storage.ensure_default_general_note(vault_dir)
    storage.ensure_default_board(vault_dir)


class JiraNoteHandler(BaseHTTPRequestHandler):
    server_version = "JiraNote/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        # Clean concise request logs
        sys.stdout.write(f"[JiraNote] {self.command} {self.path} -> {args[1] if len(args) > 1 else ''}\n")
        sys.stdout.flush()

    def _send_json(self, payload: Any, status: int = HTTPStatus.OK) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _send_error_json(self, message: str, status: int = HTTPStatus.BAD_REQUEST, code: str = "") -> None:
        body: Dict[str, Any] = {"error": message}
        if code:
            body["code"] = code
        self._send_json(body, status=status)

    def _check_csrf(self, require_json: bool = False) -> bool:
        """Block cross-origin CSRF attempts from external websites."""
        host_hdr = (self.headers.get("Host") or "").split(":", 1)[0].strip().lower()
        allowed_hosts = {"127.0.0.1", "localhost", "::1"}
        if host_hdr:
            allowed_hosts.add(host_hdr)

        origin = (self.headers.get("Origin") or "").strip()
        if origin:
            o_host = (urllib.parse.urlparse(origin).hostname or "").lower()
            if o_host not in allowed_hosts:
                self._send_error_json("Çapraz kaynak (Origin) isteği reddedildi.", HTTPStatus.FORBIDDEN, code="csrf_blocked")
                return False
        else:
            referer = (self.headers.get("Referer") or "").strip()
            if referer:
                r_host = (urllib.parse.urlparse(referer).hostname or "").lower()
                if r_host not in allowed_hosts:
                    self._send_error_json("Çapraz kaynak (Referer) isteği reddedildi.", HTTPStatus.FORBIDDEN, code="csrf_blocked")
                    return False

        if require_json:
            length = int(self.headers.get("Content-Length") or "0")
            if length > 0:
                ctype = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
                if ctype != "application/json":
                    self._send_error_json(
                        "Content-Type application/json olmalıdır.",
                        HTTPStatus.UNSUPPORTED_MEDIA_TYPE,
                        code="invalid_content_type",
                    )
                    return False
        return True

    def _read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            return {}
        if length > 40 * 1024 * 1024:
            raise ValueError("İstek boyutu çok büyük (maks. 40 MB).")
        raw = self.rfile.read(length)
        if not raw:
            return {}
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("Geçersiz JSON gövdesi.")
        return data

    def _serve_file(self, file_path: Path, cache: bool = False, is_vault_file: bool = False) -> None:
        if not file_path.is_file():
            self._send_error_json("Dosya bulunamadı.", HTTPStatus.NOT_FOUND)
            return
        mime, _ = mimetypes.guess_type(str(file_path))
        suffix = file_path.suffix.lower()
        if suffix == ".svg":
            mime = "image/svg+xml"
        elif suffix == ".webp":
            mime = "image/webp"
        elif suffix == ".js":
            mime = "application/javascript; charset=utf-8"
        elif suffix == ".css":
            mime = "text/css; charset=utf-8"
        elif suffix == ".html":
            mime = "text/html; charset=utf-8"
        content = file_path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("X-Content-Type-Options", "nosniff")
        if is_vault_file and suffix == ".svg":
            self.send_header("Content-Security-Policy", "sandbox")
            safe_name = re.sub(r'[^A-Za-z0-9._-]', '_', file_path.name)
            self.send_header("Content-Disposition", f'attachment; filename="{safe_name}"')
        self.send_header("Cache-Control", "public, max-age=3600" if cache else "no-store, no-cache, must-revalidate, max-age=0")
        self.end_headers()
        self.wfile.write(content)

    def _effective_jira_cfg(self, override: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        stored = config_store.load_config().get("jira", {})
        merged = dict(stored)
        if override:
            for k, v in override.items():
                if k == "api_token":
                    if v:
                        merged["api_token"] = v
                elif k in (
                    "deployment_type",
                    "base_url",
                    "auth_type",
                    "email_or_username",
                    "jql",
                    "max_results",
                    "verify_ssl",
                ):
                    merged[k] = v
        return merged

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(parsed.path)

        try:
            if path == "/" or path == "/index.html":
                self._serve_file(STATIC_DIR / "index.html")
                return

            if path.startswith("/static/"):
                rel = path[len("/static/"):]
                target = (STATIC_DIR / rel).resolve()
                if STATIC_DIR.resolve() not in target.parents and target != STATIC_DIR.resolve():
                    self._send_error_json("Yasak yol.", HTTPStatus.FORBIDDEN)
                    return
                self._serve_file(target)
                return

            if path.startswith("/vault-files/"):
                rel = path[len("/vault-files/"):]
                parts = [p for p in rel.split("/") if p]
                vault_dir = config_store.get_vault_dir()
                # /vault-files/_notes/<id>/images/<filename>
                if len(parts) == 4 and parts[0] == "_notes" and parts[2] == "images":
                    ndir = storage.get_note_dir(vault_dir, parts[1])
                    target = (ndir / "images" / Path(parts[3]).name).resolve()
                    if (ndir / "images").resolve() not in target.parents:
                        self._send_error_json("Yasak yol.", HTTPStatus.FORBIDDEN)
                        return
                    self._serve_file(target, is_vault_file=True)
                    return
                # /vault-files/_boards/images/<filename>
                if len(parts) == 3 and parts[0] == "_boards" and parts[1] == "images":
                    bimg = (vault_dir / "_boards" / "images").resolve()
                    target = (bimg / Path(parts[2]).name).resolve()
                    if bimg not in target.parents:
                        self._send_error_json("Yasak yol.", HTTPStatus.FORBIDDEN)
                        return
                    self._serve_file(target, is_vault_file=True)
                    return
                # /vault-files/<key>/images/<filename>
                if len(parts) != 3 or parts[1] != "images":
                    self._send_error_json("Geçersiz medya yolu.", HTTPStatus.BAD_REQUEST)
                    return
                key, _, filename = parts
                tdir = (vault_dir / storage.sanitize_key(key)).resolve()
                target = (tdir / "images" / Path(filename).name).resolve()
                if (tdir / "images").resolve() not in target.parents:
                    self._send_error_json("Yasak yol.", HTTPStatus.FORBIDDEN)
                    return
                self._serve_file(target, is_vault_file=True)
                return

            if path == "/api/health":
                self._send_json({"ok": True, "api_version": 2})
                return

            if path == "/api/config":
                cfg = config_store.load_config()
                safe = config_store.mask_config_for_client(cfg)
                safe["resolved_vault_dir"] = str(config_store.get_vault_dir(cfg))
                self._send_json(safe)
                return

            if path == "/api/filters":
                cfg = config_store.load_config()
                self._send_json({"filters": cfg.get("saved_filters") or []})
                return

            if path == "/api/notes":
                vault_dir = config_store.get_vault_dir()
                storage.ensure_default_general_note(vault_dir)
                self._send_json({"notes": storage.list_notes(vault_dir)})
                return

            if path.startswith("/api/notes/"):
                note_id = path[len("/api/notes/"):].strip("/")
                if "/" in note_id:
                    self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                vault_dir = config_store.get_vault_dir()
                note = storage.load_note(vault_dir, note_id)
                if not note:
                    self._send_error_json("Not bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                self._send_json({"note": note})
                return

            if path == "/api/boards":
                vault_dir = config_store.get_vault_dir()
                storage.ensure_default_board(vault_dir)
                self._send_json({"boards": storage.list_boards(vault_dir)})
                return

            if path.startswith("/api/boards/"):
                board_id = path[len("/api/boards/"):].strip("/")
                if "/" in board_id:
                    self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                vault_dir = config_store.get_vault_dir()
                board = storage.load_board(vault_dir, board_id)
                if not board:
                    self._send_error_json("Whiteboard bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                self._send_json({"board": board})
                return

            if path == "/api/tasks":
                vault_dir = config_store.get_vault_dir()
                tasks = storage.list_tasks(vault_dir)
                self._send_json({"tasks": tasks, "vault_dir": str(vault_dir)})
                return

            if path.startswith("/api/tasks/"):
                key = path[len("/api/tasks/"):].strip("/")
                if "/" in key:
                    self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                vault_dir = config_store.get_vault_dir()
                task = storage.load_task(vault_dir, key)
                if not task:
                    self._send_error_json("Kart bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                self._send_json({"task": task})
                return

            self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
        except ValueError as exc:
            self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self._send_error_json(f"Sunucu hatası: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_POST(self) -> None:
        if not self._check_csrf(require_json=True):
            return
        parsed = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(parsed.path)

        try:
            body = self._read_json_body()

            if path == "/api/links/resolve":
                url = str(body.get("url") or "").strip()
                info = _resolve_link_metadata(url)
                self._send_json(info)
                return

            if path == "/api/filters":
                name = str(body.get("name") or "").strip()
                if not name:
                    self._send_error_json("Filtre adı boş olamaz.", HTTPStatus.BAD_REQUEST)
                    return
                cfg = config_store.load_config()
                items = list(cfg.get("saved_filters") or [])
                fid = f"flt_{storage.sanitize_slug(name, 'filtre')}_{uuid.uuid4().hex[:8]}"
                item = {
                    "id": fid,
                    "name": name,
                    "favorite": bool(body.get("favorite", False)),
                    "filters": body.get("filters") if isinstance(body.get("filters"), dict) else {},
                    "jql": str(body.get("jql") or "").strip(),
                }
                items.append(item)
                cfg["saved_filters"] = items
                config_store.save_config(cfg)
                self._send_json({"filter": item, "filters": items}, HTTPStatus.CREATED)
                return

            if path == "/api/notes":
                vault_dir = config_store.get_vault_dir()
                note = storage.create_note(vault_dir, body)
                self._send_json({"note": note}, HTTPStatus.CREATED)
                return

            if path.startswith("/api/notes/") and path.endswith("/images"):
                note_id = path[len("/api/notes/") : -len("/images")].strip("/")
                vault_dir = config_store.get_vault_dir()
                custom_name = str(body.get("name") or "").strip()
                if not custom_name:
                    self._send_error_json("Görsel için dosya adı zorunludur.", HTTPStatus.BAD_REQUEST, code="name_required")
                    return
                res = storage.save_note_image(
                    vault_dir=vault_dir,
                    note_id=note_id,
                    custom_name=custom_name,
                    data_base64=str(body.get("data_base64") or ""),
                    original_filename=str(body.get("original_filename") or ""),
                    mime_type=str(body.get("mime_type") or ""),
                    caption=str(body.get("caption") or ""),
                    overwrite=bool(body.get("overwrite", False)),
                )
                self._send_json(res, HTTPStatus.CREATED)
                return

            if path == "/api/boards":
                vault_dir = config_store.get_vault_dir()
                board = storage.create_board(vault_dir, body)
                self._send_json({"board": board}, HTTPStatus.CREATED)
                return

            if path == "/api/boards/images":
                vault_dir = config_store.get_vault_dir()
                custom_name = str(body.get("name") or "").strip()
                if not custom_name:
                    self._send_error_json("Görsel için dosya adı zorunludur.", HTTPStatus.BAD_REQUEST, code="name_required")
                    return
                res = storage.save_board_image(
                    vault_dir=vault_dir,
                    custom_name=custom_name,
                    data_base64=str(body.get("data_base64") or ""),
                    original_filename=str(body.get("original_filename") or ""),
                    mime_type=str(body.get("mime_type") or ""),
                    overwrite=bool(body.get("overwrite", False)),
                )
                self._send_json(res, HTTPStatus.CREATED)
                return

            if path == "/api/tasks":
                vault_dir = config_store.get_vault_dir()
                task = storage.create_local_task(vault_dir, body)
                tasks = storage.list_tasks(vault_dir)
                self._send_json({"task": task, "tasks": tasks}, HTTPStatus.CREATED)
                return

            if path == "/api/tasks/reorder":
                order = body.get("order") or []
                if not isinstance(order, list):
                    self._send_error_json("'order' listesi gerekli.", HTTPStatus.BAD_REQUEST)
                    return
                vault_dir = config_store.get_vault_dir()
                tasks = storage.reorder_tasks(vault_dir, [str(k) for k in order])
                self._send_json({"tasks": tasks})
                return

            # POST /api/tasks/<key>/images
            if path.startswith("/api/tasks/") and path.endswith("/images"):
                key = path[len("/api/tasks/") : -len("/images")].strip("/")
                vault_dir = config_store.get_vault_dir()
                custom_name = str(body.get("name") or "").strip()
                if not custom_name:
                    self._send_error_json(
                        "Görsel için bir dosya adı girmeniz zorunludur.",
                        HTTPStatus.BAD_REQUEST,
                        code="name_required",
                    )
                    return
                res = storage.save_task_image(
                    vault_dir=vault_dir,
                    key=key,
                    custom_name=custom_name,
                    data_base64=str(body.get("data_base64") or ""),
                    original_filename=str(body.get("original_filename") or ""),
                    mime_type=str(body.get("mime_type") or ""),
                    caption=str(body.get("caption") or ""),
                    overwrite=bool(body.get("overwrite", False)),
                    append_to_notes=bool(body.get("append_to_notes", False)),
                )
                self._send_json(res, HTTPStatus.CREATED)
                return

            if path == "/api/jira/test":
                jira_cfg = self._effective_jira_cfg(body.get("jira") if isinstance(body.get("jira"), dict) else body)
                info = jira_client.test_connection(jira_cfg)
                self._send_json(info)
                return

            if path == "/api/jira/sync":
                jira_cfg = self._effective_jira_cfg(body.get("jira") if isinstance(body.get("jira"), dict) else None)
                jql_override = body.get("jql")
                issues = jira_client.fetch_issues(jira_cfg, jql_override=jql_override)
                vault_dir = config_store.get_vault_dir()
                stats = storage.upsert_jira_tasks(vault_dir, issues)
                tasks = storage.list_tasks(vault_dir)
                self._send_json({"ok": True, "stats": stats, "tasks": tasks})
                return

            if path == "/api/demo/seed":
                vault_dir = config_store.get_vault_dir()
                created = storage.seed_demo_tasks(vault_dir)
                tasks = storage.list_tasks(vault_dir)
                self._send_json({"created": created, "tasks": tasks})
                return

            if path == "/api/demo/clear":
                vault_dir = config_store.get_vault_dir()
                removed = storage.clear_demo_tasks(vault_dir)
                tasks = storage.list_tasks(vault_dir)
                self._send_json({"removed": removed, "tasks": tasks})
                return

            if path == "/api/pick-folder":
                if sys.platform == "darwin":
                    proc = subprocess.run(
                        [
                            "osascript",
                            "-e",
                            'POSIX path of (choose folder with prompt "Notlar / Vault klasörünü seçin")',
                        ],
                        capture_output=True,
                        text=True,
                        timeout=120,
                    )
                    if proc.returncode != 0:
                        self._send_json({"cancelled": True, "path": ""})
                        return
                    chosen = proc.stdout.strip().rstrip("/")
                    self._send_json({"cancelled": False, "path": chosen})
                    return

                if sys.platform.startswith("win"):
                    ps_script = (
                        "Add-Type -AssemblyName System.Windows.Forms; "
                        "$d = New-Object System.Windows.Forms.FolderBrowserDialog; "
                        "$d.Description = 'Notlar / Vault klasörünü seçin'; "
                        "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }"
                    )
                    proc = subprocess.run(
                        ["powershell", "-NoProfile", "-STA", "-Command", ps_script],
                        capture_output=True,
                        text=True,
                        timeout=120,
                    )
                    chosen = (proc.stdout or "").strip()
                    if proc.returncode != 0 or not chosen:
                        self._send_json({"cancelled": True, "path": ""})
                        return
                    self._send_json({"cancelled": False, "path": chosen})
                    return

                self._send_error_json(
                    "Klasör seçici bu işletim sisteminde desteklenmiyor. Yolu manuel girebilirsiniz.",
                    HTTPStatus.BAD_REQUEST,
                )
                return

            if path == "/api/open-folder":
                vault_dir = config_store.get_vault_dir()
                key = str(body.get("key") or "").strip()
                target = (vault_dir / storage.sanitize_key(key)).resolve() if key else vault_dir.resolve()
                if not target.exists():
                    self._send_error_json("Klasör bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                if sys.platform == "darwin":
                    subprocess.Popen(["open", str(target)])
                elif sys.platform.startswith("win"):
                    os.startfile(str(target))  # type: ignore[attr-defined]
                elif sys.platform.startswith("linux"):
                    subprocess.Popen(["xdg-open", str(target)])
                self._send_json({"ok": True, "path": str(target)})
                return

            self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
        except FileExistsError as exc:
            self._send_error_json(str(exc), HTTPStatus.CONFLICT, code="already_exists")
        except FileNotFoundError as exc:
            self._send_error_json(str(exc), HTTPStatus.NOT_FOUND)
        except jira_client.JiraError as exc:
            self._send_error_json(str(exc), HTTPStatus.BAD_GATEWAY, code="jira_error")
        except ValueError as exc:
            self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self._send_error_json(f"Sunucu hatası: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_PUT(self) -> None:
        if not self._check_csrf(require_json=True):
            return
        parsed = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(parsed.path)

        try:
            body = self._read_json_body()

            if path.startswith("/api/filters/"):
                fid = path[len("/api/filters/"):].strip("/")
                if "/" in fid or not fid:
                    self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                cfg = config_store.load_config()
                items = list(cfg.get("saved_filters") or [])
                found = None
                for it in items:
                    if it.get("id") == fid:
                        if "name" in body and str(body["name"]).strip():
                            it["name"] = str(body["name"]).strip()
                        if "favorite" in body:
                            it["favorite"] = bool(body["favorite"])
                        if isinstance(body.get("filters"), dict):
                            it["filters"] = body["filters"]
                        if "jql" in body:
                            it["jql"] = str(body["jql"] or "").strip()
                        found = it
                        break
                if not found:
                    self._send_error_json("Filtre bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                cfg["saved_filters"] = items
                config_store.save_config(cfg)
                self._send_json({"filter": found, "filters": items})
                return

            if path.startswith("/api/notes/"):
                note_id = path[len("/api/notes/"):].strip("/")
                if "/" in note_id or not note_id:
                    self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                vault_dir = config_store.get_vault_dir()
                note = storage.update_note(vault_dir, note_id, body)
                self._send_json({"note": note})
                return

            if path.startswith("/api/boards/"):
                board_id = path[len("/api/boards/"):].strip("/")
                if "/" in board_id or not board_id:
                    self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                vault_dir = config_store.get_vault_dir()
                board = storage.save_board(vault_dir, board_id, body)
                self._send_json({"board": board})
                return

            if path == "/api/config":
                cfg = config_store.load_config()
                if "vault_dir" in body and str(body["vault_dir"]).strip():
                    new_vault = Path(str(body["vault_dir"]).strip()).expanduser()
                    if not new_vault.is_absolute():
                        new_vault = (APP_DIR / new_vault).resolve()
                    new_vault.mkdir(parents=True, exist_ok=True)
                    cfg["vault_dir"] = str(new_vault)

                if isinstance(body.get("ui"), dict):
                    cfg.setdefault("ui", {}).update(body["ui"])

                if isinstance(body.get("statuses"), list):
                    cleaned_statuses = []
                    seen_names = set()
                    for st in body["statuses"]:
                        if not isinstance(st, dict):
                            continue
                        name = str(st.get("name") or "").strip()
                        cat = str(st.get("category") or "new").strip()
                        if cat not in ("new", "indeterminate", "done"):
                            cat = "new"
                        if name and name.lower() not in seen_names:
                            cleaned_statuses.append({"name": name, "category": cat})
                            seen_names.add(name.lower())
                    if cleaned_statuses:
                        cfg["statuses"] = cleaned_statuses

                if isinstance(body.get("jira"), dict):
                    j = body["jira"]
                    jira_cfg = cfg.setdefault("jira", {})
                    for field in (
                        "deployment_type",
                        "base_url",
                        "auth_type",
                        "email_or_username",
                        "jql",
                        "max_results",
                        "verify_ssl",
                    ):
                        if field in j:
                            jira_cfg[field] = j[field]
                    if j.get("clear_token"):
                        jira_cfg["api_token"] = ""
                    elif j.get("api_token"):
                        jira_cfg["api_token"] = str(j["api_token"]).strip()

                saved = config_store.save_config(cfg)
                safe = config_store.mask_config_for_client(saved)
                safe["resolved_vault_dir"] = str(config_store.get_vault_dir(saved))
                self._send_json(safe)
                return

            # PUT /api/tasks/<key>/images/<filename>
            if path.startswith("/api/tasks/") and "/images/" in path:
                rest = path[len("/api/tasks/"):]
                key, filename = rest.split("/images/", 1)
                vault_dir = config_store.get_vault_dir()
                task = storage.rename_task_image(
                    vault_dir=vault_dir,
                    key=key.strip("/"),
                    old_filename=filename.strip("/"),
                    new_name=str(body.get("name") or ""),
                    new_caption=body.get("caption"),
                )
                self._send_json({"task": task})
                return

            # PUT /api/tasks/<key>
            if path.startswith("/api/tasks/"):
                key = path[len("/api/tasks/"):].strip("/")
                if "/" in key or not key:
                    self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                vault_dir = config_store.get_vault_dir()
                task = storage.update_task(vault_dir, key, body)
                self._send_json({"task": task})
                return

            self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
        except FileExistsError as exc:
            self._send_error_json(str(exc), HTTPStatus.CONFLICT, code="already_exists")
        except FileNotFoundError as exc:
            self._send_error_json(str(exc), HTTPStatus.NOT_FOUND)
        except ValueError as exc:
            self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self._send_error_json(f"Sunucu hatası: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_DELETE(self) -> None:
        if not self._check_csrf(require_json=False):
            return
        parsed = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(parsed.path)

        try:
            if path.startswith("/api/filters/"):
                fid = path[len("/api/filters/"):].strip("/")
                if "/" in fid or not fid:
                    self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                cfg = config_store.load_config()
                existing_items = list(cfg.get("saved_filters") or [])
                items = [it for it in existing_items if it.get("id") != fid]
                if len(items) == len(existing_items):
                    self._send_error_json("Filtre bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                cfg["saved_filters"] = items
                config_store.save_config(cfg)
                self._send_json({"ok": True, "filters": items})
                return

            if path.startswith("/api/notes/"):
                note_id = path[len("/api/notes/"):].strip("/")
                if "/" in note_id or not note_id:
                    self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                vault_dir = config_store.get_vault_dir()
                storage.delete_note(vault_dir, note_id)
                self._send_json({"ok": True})
                return

            if path.startswith("/api/boards/"):
                board_id = path[len("/api/boards/"):].strip("/")
                if "/" in board_id or not board_id:
                    self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                vault_dir = config_store.get_vault_dir()
                storage.delete_board(vault_dir, board_id)
                self._send_json({"ok": True})
                return

            # DELETE /api/tasks/<key>/images/<filename>
            if path.startswith("/api/tasks/") and "/images/" in path:
                rest = path[len("/api/tasks/"):]
                key, filename = rest.split("/images/", 1)
                vault_dir = config_store.get_vault_dir()
                task = storage.delete_task_image(vault_dir, key.strip("/"), filename.strip("/"))
                self._send_json({"task": task})
                return

            # DELETE /api/tasks/<key>
            if path.startswith("/api/tasks/"):
                key = path[len("/api/tasks/"):].strip("/")
                if "/" in key or not key:
                    self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
                    return
                vault_dir = config_store.get_vault_dir()
                storage.delete_task(vault_dir, key)
                self._send_json({"ok": True})
                return

            self._send_error_json("Endpoint bulunamadı.", HTTPStatus.NOT_FOUND)
        except FileNotFoundError as exc:
            self._send_error_json(str(exc), HTTPStatus.NOT_FOUND)
        except ValueError as exc:
            self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self._send_error_json(f"Sunucu hatası: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True


def main() -> None:
    parser = argparse.ArgumentParser(description="JiraNote lokal web sunucusu")
    parser.add_argument("--host", default="127.0.0.1", help="Dinlenecek host (varsayılan: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Port numarası (varsayılan: 8765)")
    parser.add_argument("--open", action="store_true", help="Başlatınca tarayıcıyı otomatik aç")
    args = parser.parse_args()

    _ensure_initial_demo()
    vault_dir = config_store.get_vault_dir()

    server = ReusableThreadingHTTPServer((args.host, args.port), JiraNoteHandler)
    url = f"http://{args.host}:{args.port}"
    print(f"JiraNote çalışıyor: {url}")
    print(f"Aktif Not Klasörü (Vault): {vault_dir}")
    print("Durdurmak için Ctrl+C")
    sys.stdout.flush()

    if args.open:
        webbrowser.open(url)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nJiraNote kapatılıyor...")
        server.server_close()


if __name__ == "__main__":
    main()
