"""Jira REST API client supporting both Jira Server/Data Center (v2) and Jira Cloud (v3).

Uses Python standard library only (urllib.request + ssl).
"""

from __future__ import annotations

import base64
import json
import re
import ssl
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional


class JiraError(RuntimeError):
    """User-friendly Jira API error."""

    def __init__(self, message: str, status_code: Optional[int] = None) -> None:
        super().__init__(message)
        self.status_code = status_code


def _build_ssl_context(verify_ssl: bool) -> ssl.SSLContext:
    if verify_ssl:
        return ssl.create_default_context()
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return ctx


def _build_headers(jira_cfg: Dict[str, Any]) -> Dict[str, str]:
    auth_type = (jira_cfg.get("auth_type") or "bearer").strip()
    token = (jira_cfg.get("api_token") or "").strip()
    user = (jira_cfg.get("email_or_username") or "").strip()

    headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": "JiraNote-Local/1.0",
    }

    if not token:
        raise JiraError("Jira API anahtarı / token girilmemiş.")

    if auth_type == "bearer":
        headers["Authorization"] = f"Bearer {token}"
    else:
        if not user:
            raise JiraError("Basic auth için e-posta veya kullanıcı adı gerekli.")
        creds = base64.b64encode(f"{user}:{token}".encode("utf-8")).decode("ascii")
        headers["Authorization"] = f"Basic {creds}"

    return headers


def _normalize_base_url(raw_url: str) -> str:
    url = (raw_url or "").strip().rstrip("/")
    if not url:
        raise JiraError("Jira Base URL boş olamaz (ör. https://jira.sirket.com).")
    if not url.startswith("http://") and not url.startswith("https://"):
        url = "https://" + url
    return url


def _http_json(
    url: str,
    headers: Dict[str, str],
    method: str = "GET",
    body: Optional[Dict[str, Any]] = None,
    verify_ssl: bool = True,
    timeout: int = 25,
) -> Any:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    ctx = _build_ssl_context(verify_ssl)
    try:
        with urllib.request.urlopen(req, context=ctx, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw) if raw.strip() else {}
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            err_body = exc.read().decode("utf-8", errors="replace")
            parsed = json.loads(err_body)
            msgs = parsed.get("errorMessages") or []
            errs = parsed.get("errors") or {}
            if msgs:
                detail = " ".join(str(m) for m in msgs)
            elif errs:
                detail = "; ".join(f"{k}: {v}" for k, v in errs.items())
            elif parsed.get("message"):
                detail = str(parsed["message"])
            else:
                detail = err_body[:240]
        except Exception:
            detail = exc.reason or ""

        if exc.code == 401:
            raise JiraError(
                f"Kimlik doğrulama hatası (401). Token / kullanıcı bilgilerini ve Auth yöntemini (Bearer vs Basic) kontrol edin. {detail}".strip(),
                status_code=401,
            ) from exc
        if exc.code == 403:
            raise JiraError(
                f"Yetki hatası (403): {detail or 'Bu işlem için izniniz yok.'}",
                status_code=403,
            ) from exc
        if exc.code == 404:
            raise JiraError(
                f"Endpoint bulunamadı (404): {url}. Jira URL ve ortam türünü (Cloud vs Server/DC) kontrol edin.",
                status_code=404,
            ) from exc
        raise JiraError(f"Jira HTTP {exc.code} hatası: {detail or exc.reason}", status_code=exc.code) from exc
    except urllib.error.URLError as exc:
        reason = str(exc.reason)
        if "CERTIFICATE_VERIFY_FAILED" in reason:
            raise JiraError(
                "SSL sertifikası doğrulanamadı (kurumsal self-signed sertifika olabilir). "
                "Ayarlar'da 'SSL sertifikasını doğrula' seçeneğini kapatıp tekrar deneyin."
            ) from exc
        raise JiraError(f"Jira sunucusuna bağlanılamadı: {reason}") from exc


def _adf_to_markdown(node: Any, list_indent: int = 0) -> str:
    """Convert Atlassian Document Format (Jira Cloud v3) to clean Markdown."""
    if node is None:
        return ""
    if isinstance(node, str):
        return node
    if not isinstance(node, dict):
        return ""

    ntype = node.get("type", "")
    content = node.get("content") or []

    def render_children(sep: str = "", indent: int = list_indent) -> str:
        return sep.join(_adf_to_markdown(c, indent) for c in content)

    if ntype == "doc":
        return "\n\n".join(
            part for part in (_adf_to_markdown(c, 0).strip() for c in content) if part
        )

    if ntype == "paragraph":
        return render_children("")

    if ntype == "text":
        text = node.get("text", "")
        marks = node.get("marks") or []
        for mark in marks:
            mtype = mark.get("type")
            if mtype == "code":
                text = f"`{text}`"
            elif mtype == "strong":
                text = f"**{text}**"
            elif mtype == "em":
                text = f"*{text}*"
            elif mtype == "strike":
                text = f"~~{text}~~"
            elif mtype == "link":
                href = (mark.get("attrs") or {}).get("href", "")
                if href:
                    text = f"[{text}]({href})"
        return text

    if ntype == "hardBreak":
        return "\n"

    if ntype == "heading":
        level = int((node.get("attrs") or {}).get("level", 3))
        level = max(1, min(6, level))
        # Shift down to h3+ so it doesn't collide with top-level sections
        hashes = "#" * min(6, max(3, level + 1))
        return f"{hashes} {render_children('')}"

    if ntype == "bulletList":
        lines = []
        for item in content:
            item_md = _adf_to_markdown(item, list_indent + 1).strip()
            if item_md:
                prefix = "  " * list_indent + "- "
                sublines = item_md.splitlines()
                lines.append(prefix + sublines[0])
                for s in sublines[1:]:
                    lines.append("  " * (list_indent + 1) + s)
        return "\n".join(lines)

    if ntype == "orderedList":
        lines = []
        for idx, item in enumerate(content, start=1):
            item_md = _adf_to_markdown(item, list_indent + 1).strip()
            if item_md:
                prefix = "  " * list_indent + f"{idx}. "
                sublines = item_md.splitlines()
                lines.append(prefix + sublines[0])
                for s in sublines[1:]:
                    lines.append("  " * (list_indent + 1) + s)
        return "\n".join(lines)

    if ntype == "listItem":
        return "\n".join(
            part for part in (_adf_to_markdown(c, list_indent).strip() for c in content) if part
        )

    if ntype == "codeBlock":
        lang = (node.get("attrs") or {}).get("language", "") or ""
        code = render_children("")
        return f"```{lang}\n{code}\n```"

    if ntype == "blockquote":
        inner = "\n".join(
            part for part in (_adf_to_markdown(c, list_indent).strip() for c in content) if part
        )
        return "\n".join(f"> {line}" for line in inner.splitlines())

    if ntype == "rule":
        return "---"

    if ntype == "inlineCard":
        url = (node.get("attrs") or {}).get("url", "")
        return f"[{url}]({url})" if url else ""

    if ntype == "mention":
        attrs = node.get("attrs") or {}
        return attrs.get("text") or attrs.get("displayName") or "@user"

    if ntype == "emoji":
        return (node.get("attrs") or {}).get("text") or ""

    if ntype == "panel":
        inner = "\n".join(
            part for part in (_adf_to_markdown(c, list_indent).strip() for c in content) if part
        )
        return "\n".join(f"> {line}" for line in inner.splitlines())

    if ntype in ("table", "tableRow", "tableHeader", "tableCell"):
        if ntype == "table":
            rows = []
            for r in content:
                cells = [
                    _adf_to_markdown(c, 0).replace("\n", " ").strip()
                    for c in (r.get("content") or [])
                ]
                rows.append("| " + " | ".join(cells) + " |")
            if len(rows) >= 1:
                col_count = max(1, len((content[0].get("content") or [])))
                sep = "| " + " | ".join(["---"] * col_count) + " |"
                rows.insert(1, sep)
            return "\n".join(rows)
        return render_children(" ")

    return render_children("\n")


def _jira_wiki_to_markdown(text: str) -> str:
    """Convert Jira Server/DC wiki markup to clean Markdown while preserving code blocks."""
    if not text:
        return ""
    s = text.replace("\r\n", "\n")

    code_blocks: List[str] = []

    def _stash_code(md_block: str) -> str:
        idx = len(code_blocks)
        code_blocks.append(md_block)
        return f"\x00CODEBLOCK{idx}\x00"

    # {code:lang}...{code} and {noformat}...{noformat}
    s = re.sub(
        r"\{code(?::([a-zA-Z0-9_+-]+))?\}\n?(.*?)\{code\}",
        lambda m: _stash_code(f"```{m.group(1) or ''}\n{m.group(2).strip()}\n```"),
        s,
        flags=re.DOTALL,
    )
    s = re.sub(
        r"\{noformat\}\n?(.*?)\{noformat\}",
        lambda m: _stash_code(f"```\n{m.group(1).strip()}\n```"),
        s,
        flags=re.DOTALL,
    )
    # Inline monospace {{code}}
    s = re.sub(r"\{\{([^}]+)\}\}", lambda m: _stash_code(f"`{m.group(1)}`"), s)
    # Bullet & numbered lists (* / ** and # / ##) BEFORE headings so converted #### isn't matched as #
    s = re.sub(
        r"^(\*{1,4})\s+(.*)$",
        lambda m: "  " * (len(m.group(1)) - 1) + "- " + m.group(2),
        s,
        flags=re.MULTILINE,
    )
    s = re.sub(
        r"^(#{1,4})\s+(?!#)(.*)$",
        lambda m: "  " * (len(m.group(1)) - 1) + "1. " + m.group(2),
        s,
        flags=re.MULTILINE,
    )
    # Headings h1. .. h6.
    s = re.sub(
        r"^h([1-6])\.\s+(.*)$",
        lambda m: "#" * min(6, int(m.group(1)) + 2) + " " + m.group(2),
        s,
        flags=re.MULTILINE,
    )
    # Links [label|url]
    s = re.sub(r"\[([^|\]]+)\|(https?://[^\]]+)\]", r"[\1](\2)", s)
    # Bold *text*, italic _text_, strikethrough -text-
    s = re.sub(r"(?<!\w)\*([^\s*][^*]*?[^\s*]|[^\s*])\*(?!\w)", r"**\1**", s)
    s = re.sub(r"(?<!\w)_([^\s_][^_]*?[^\s_]|[^\s_])_(?!\w)", r"*\1*", s)
    s = re.sub(r"(?<!\w)-([^\s-][^-]*?[^\s-])-(?!\w)", r"~~\1~~", s)

    for idx, block in enumerate(code_blocks):
        s = s.replace(f"\x00CODEBLOCK{idx}\x00", block)
    return s.strip()


def _extract_sprint(fields: Dict[str, Any]) -> str:
    """Best-effort sprint extraction across Jira Cloud and Server/DC custom fields."""
    # Direct sprint field if present
    sprint_val = fields.get("sprint")
    candidates = [sprint_val] if sprint_val else []

    # Scan customfield_* for sprint objects/strings
    for k, v in fields.items():
        if not k.startswith("customfield_") or not v:
            continue
        if isinstance(v, list) and v:
            first = v[0]
            if isinstance(first, dict) and "state" in first and "name" in first:
                candidates.append(v)
            elif isinstance(first, str) and "com.atlassian.greenhopper.service.sprint.Sprint" in first:
                candidates.append(v)
        elif isinstance(v, dict) and "state" in v and "name" in v:
            candidates.append(v)

    for cand in candidates:
        items = cand if isinstance(cand, list) else [cand]
        # Prefer active sprint, else last sprint
        active_name = ""
        last_name = ""
        for item in items:
            if isinstance(item, dict):
                name = str(item.get("name") or "")
                state = str(item.get("state") or "").lower()
                if name:
                    last_name = name
                    if state == "active":
                        active_name = name
            elif isinstance(item, str):
                m = re.search(r"name=([^,\]]+)", item)
                if m:
                    name = m.group(1).strip()
                    last_name = name
                    if "state=ACTIVE" in item:
                        active_name = name
        if active_name:
            return active_name
        if last_name:
            return last_name
    return ""


def _parse_issue(issue: Dict[str, Any], base_url: str) -> Dict[str, Any]:
    key = str(issue.get("key") or "")
    fields = issue.get("fields") or {}

    status_obj = fields.get("status") or {}
    status_name = str(status_obj.get("name") or "To Do")
    status_cat = str((status_obj.get("statusCategory") or {}).get("key") or "new")

    priority_obj = fields.get("priority") or {}
    priority_name = str(priority_obj.get("name") or "Medium")

    itype_obj = fields.get("issuetype") or {}
    issue_type = str(itype_obj.get("name") or "Task")

    assignee_obj = fields.get("assignee") or {}
    assignee = str(assignee_obj.get("displayName") or assignee_obj.get("name") or "")

    reporter_obj = fields.get("reporter") or {}
    reporter = str(reporter_obj.get("displayName") or reporter_obj.get("name") or "")

    raw_desc = fields.get("description")
    if isinstance(raw_desc, dict):
        description = _adf_to_markdown(raw_desc)
    elif isinstance(raw_desc, str):
        description = _jira_wiki_to_markdown(raw_desc)
    else:
        description = ""

    labels = fields.get("labels") or []
    if not isinstance(labels, list):
        labels = []

    sprint = _extract_sprint(fields)
    created = str(fields.get("created") or "")[:19]
    updated = str(fields.get("updated") or "")[:19]

    return {
        "key": key,
        "summary": str(fields.get("summary") or ""),
        "status": status_name,
        "status_category": status_cat,
        "priority": priority_name,
        "issue_type": issue_type,
        "assignee": assignee,
        "reporter": reporter,
        "sprint": sprint,
        "labels": [str(l) for l in labels],
        "jira_url": f"{base_url}/browse/{key}" if key else "",
        "description": description,
        "created_at": created,
        "updated_at": updated,
    }


def _api_version(jira_cfg: Dict[str, Any]) -> str:
    dep = (jira_cfg.get("deployment_type") or "datacenter").strip().lower()
    return "3" if dep == "cloud" else "2"


def test_connection(jira_cfg: Dict[str, Any]) -> Dict[str, Any]:
    base_url = _normalize_base_url(jira_cfg.get("base_url", ""))
    headers = _build_headers(jira_cfg)
    verify_ssl = bool(jira_cfg.get("verify_ssl", True))
    ver = _api_version(jira_cfg)

    url = f"{base_url}/rest/api/{ver}/myself"
    data = _http_json(url, headers=headers, method="GET", verify_ssl=verify_ssl)
    return {
        "ok": True,
        "display_name": data.get("displayName") or data.get("name") or "Bağlandı",
        "email": data.get("emailAddress") or "",
        "account_id": data.get("accountId") or data.get("key") or "",
        "api_version": ver,
    }


def fetch_issues(jira_cfg: Dict[str, Any], jql_override: Optional[str] = None) -> List[Dict[str, Any]]:
    base_url = _normalize_base_url(jira_cfg.get("base_url", ""))
    headers = _build_headers(jira_cfg)
    verify_ssl = bool(jira_cfg.get("verify_ssl", True))
    ver = _api_version(jira_cfg)

    jql = (jql_override if jql_override is not None else jira_cfg.get("jql") or "").strip()
    if not jql:
        jql = "assignee = currentUser() ORDER BY updated DESC"

    max_results = int(jira_cfg.get("max_results") or 50)
    max_results = max(1, min(500, max_results))
    page_size = min(100, max_results)

    issues_raw: List[Dict[str, Any]] = []

    if ver == "3":
        # Jira Cloud new /search/jql endpoint (paginated via nextPageToken) with fallback ONLY on 404/405/410
        fields = [
            "summary",
            "description",
            "status",
            "priority",
            "issuetype",
            "assignee",
            "reporter",
            "labels",
            "created",
            "updated",
            "sprint",
        ]
        try:
            url = f"{base_url}/rest/api/3/search/jql"
            next_token: Optional[str] = None
            while len(issues_raw) < max_results:
                req_body: Dict[str, Any] = {
                    "jql": jql,
                    "maxResults": min(page_size, max_results - len(issues_raw)),
                    "fields": fields,
                }
                if next_token:
                    req_body["nextPageToken"] = next_token
                resp = _http_json(
                    url,
                    headers=headers,
                    method="POST",
                    body=req_body,
                    verify_ssl=verify_ssl,
                )
                batch = resp.get("issues") or []
                issues_raw.extend(batch)
                next_token = resp.get("nextPageToken")
                if not batch or not next_token or resp.get("isLast"):
                    break
        except JiraError as exc:
            if exc.status_code not in (404, 405, 410):
                raise
            # Fallback for older Cloud instances using startAt pagination
            issues_raw = []
            start_at = 0
            while len(issues_raw) < max_results:
                qs = urllib.parse.urlencode({
                    "jql": jql,
                    "startAt": start_at,
                    "maxResults": min(page_size, max_results - len(issues_raw)),
                })
                url = f"{base_url}/rest/api/3/search?{qs}"
                resp = _http_json(url, headers=headers, method="GET", verify_ssl=verify_ssl)
                batch = resp.get("issues") or []
                issues_raw.extend(batch)
                total = int(resp.get("total") or 0)
                start_at += len(batch)
                if not batch or (total and start_at >= total):
                    break
    else:
        # Jira Server / Data Center API v2 with startAt pagination
        url = f"{base_url}/rest/api/2/search"
        start_at = 0
        while len(issues_raw) < max_results:
            resp = _http_json(
                url,
                headers=headers,
                method="POST",
                body={
                    "jql": jql,
                    "startAt": start_at,
                    "maxResults": min(page_size, max_results - len(issues_raw)),
                },
                verify_ssl=verify_ssl,
            )
            batch = resp.get("issues") or []
            issues_raw.extend(batch)
            total = int(resp.get("total") or 0)
            start_at += len(batch)
            if not batch or (total and start_at >= total):
                break

    return [_parse_issue(issue, base_url) for issue in issues_raw[:max_results] if issue.get("key")]
