"""Local Markdown + folder storage engine for JiraNote.

Each task lives in its own directory under <vault_dir>/<KEY>/:
  <KEY>/
    <KEY>.md        (YAML frontmatter + standard Markdown sections)
    images/         (User-named screenshots & images)
"""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import tempfile
import threading
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

_STORAGE_LOCK = threading.RLock()
MAX_IMAGE_BYTES = 25 * 1024 * 1024


def _atomic_write_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Optional[str] = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=str(path.parent),
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp.write(content)
            tmp.flush()
            os.fsync(tmp.fileno())
            tmp_path = tmp.name
        os.replace(tmp_path, path)
        tmp_path = None
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Optional[str] = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb",
            dir=str(path.parent),
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
            tmp_path = tmp.name
        os.replace(tmp_path, path)
        tmp_path = None
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def _decode_and_validate_image(
    data_base64: str,
    original_filename: str = "",
    mime_type: str = "",
) -> Tuple[bytes, str]:
    raw_b64 = data_base64 or ""
    detected_mime = mime_type or ""
    if "," in raw_b64 and raw_b64.startswith("data:"):
        header, raw_b64 = raw_b64.split(",", 1)
        if not detected_mime:
            m = re.match(r"data:([^;]+)", header)
            if m:
                detected_mime = m.group(1)

    ext = infer_image_ext(original_filename, detected_mime)
    try:
        binary = base64.b64decode(raw_b64, validate=False)
    except Exception as exc:
        raise ValueError(f"Görsel verisi çözümlenemedi: {exc}") from exc

    if len(binary) == 0:
        raise ValueError("Boş görsel yüklenemez.")
    if len(binary) > MAX_IMAGE_BYTES:
        raise ValueError("Görsel boyutu 25 MB sınırını aşıyor.")
    return binary, ext

SECTION_HEADERS = (
    "Talep İçeriği",
    "Notlar",
    "İş Güncellemeleri",
    "Linkler",
    "Görseller",
)

ALLOWED_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"}

TR_CHAR_MAP = str.maketrans({
    "ç": "c", "Ç": "c",
    "ğ": "g", "Ğ": "g",
    "ı": "i", "İ": "i",
    "ö": "o", "Ö": "o",
    "ş": "s", "Ş": "s",
    "ü": "u", "Ü": "u",
})


def now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%dT%H:%M:%S")


def now_display() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M")


def sanitize_key(raw_key: str) -> str:
    cleaned = raw_key.strip().translate(TR_CHAR_MAP).upper()
    cleaned = re.sub(r"[^A-Z0-9_-]+", "-", cleaned)
    cleaned = re.sub(r"-{2,}", "-", cleaned).strip("-_")
    if not cleaned:
        raise ValueError("Geçerli bir kart anahtarı gerekli (ör. PROJ-101 veya LOCAL-1).")
    if len(cleaned) > 64:
        cleaned = cleaned[:64]
    return cleaned


def sanitize_image_stem(raw_name: str) -> str:
    """Convert user-provided image name into a clean, readable filename stem."""
    name = raw_name.strip()
    # Strip extension if user typed one
    for ext in ALLOWED_IMAGE_EXTS:
        if name.lower().endswith(ext):
            name = name[: -len(ext)]
            break
    name = name.translate(TR_CHAR_MAP).lower()
    name = re.sub(r"[^a-z0-9_-]+", "-", name)
    name = re.sub(r"-{2,}", "-", name).strip("-_")
    if not name:
        raise ValueError("Lütfen görsel için anlamlı bir isim girin (ör. hata-ekrani).")
    if len(name) > 100:
        name = name[:100]
    return name


def infer_image_ext(filename: str = "", mime_type: str = "") -> str:
    if filename:
        ext = Path(filename).suffix.lower()
        if ext in ALLOWED_IMAGE_EXTS:
            return ext
    mime_map = {
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/jpg": ".jpg",
        "image/webp": ".webp",
        "image/gif": ".gif",
        "image/svg+xml": ".svg",
    }
    if mime_type:
        base_mime = mime_type.split(";")[0].strip().lower()
        if base_mime in mime_map:
            return mime_map[base_mime]
    return ".png"


def _yaml_scalar(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    text = "" if value is None else str(value)
    return json.dumps(text, ensure_ascii=False)


def _parse_yaml_scalar(raw: str) -> Any:
    val = raw.strip()
    if val == "":
        return ""
    if val in ("true", "True"):
        return True
    if val in ("false", "False"):
        return False
    if re.fullmatch(r"-?\d+", val):
        try:
            return int(val)
        except ValueError:
            pass
    if (val.startswith('"') and val.endswith('"')) or (
        val.startswith("'") and val.endswith("'")
    ):
        if val.startswith('"'):
            try:
                return json.loads(val)
            except Exception:
                return val[1:-1]
        return val[1:-1]
    return val


def _parse_frontmatter(text: str) -> Tuple[Dict[str, Any], str]:
    if not text.startswith("---\n") and not text.startswith("---\r\n"):
        return {}, text
    lines = text.splitlines()
    end_idx = -1
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            end_idx = i
            break
    if end_idx == -1:
        return {}, text

    meta: Dict[str, Any] = {}
    fm_lines = lines[1:end_idx]
    current_list_key: Optional[str] = None
    for line in fm_lines:
        if not line.strip():
            continue
        list_match = re.match(r"^\s*-\s+(.*)$", line)
        if list_match and current_list_key:
            meta.setdefault(current_list_key, []).append(
                str(_parse_yaml_scalar(list_match.group(1)))
            )
            continue
        kv_match = re.match(r"^([A-Za-z0-9_]+)\s*:\s*(.*)$", line)
        if kv_match:
            k, v = kv_match.group(1), kv_match.group(2).strip()
            if v == "[]":
                meta[k] = []
                current_list_key = None
            elif v == "":
                meta[k] = []
                current_list_key = k
            else:
                meta[k] = _parse_yaml_scalar(v)
                current_list_key = None

    body = "\n".join(lines[end_idx + 1 :]).lstrip("\n")
    return meta, body


_SECTION_MARKER_RE = re.compile(r"^<!--\s*jiranote:section:(.+?)\s*-->$")


def _split_sections(body: str) -> Dict[str, str]:
    sections: Dict[str, List[str]] = {h: [] for h in SECTION_HEADERS}
    header_set = set(SECTION_HEADERS)
    lines = body.splitlines()

    # Prefer explicit section markers so user/Jira content containing "## Notlar" etc. never splits sections
    has_markers = any(
        (m := _SECTION_MARKER_RE.match(ln.strip())) and m.group(1).strip() in header_set
        for ln in lines
    )

    current: Optional[str] = None
    skip_next_header: Optional[str] = None

    if has_markers:
        for line in lines:
            m = _SECTION_MARKER_RE.match(line.strip())
            if m and m.group(1).strip() in header_set:
                current = m.group(1).strip()
                skip_next_header = current
                continue
            if skip_next_header is not None:
                hm = re.match(r"^##\s+(.+?)\s*$", line)
                if hm and hm.group(1).strip() == skip_next_header:
                    skip_next_header = None
                    continue
                if line.strip() == "":
                    continue
                skip_next_header = None
            if current is not None:
                sections[current].append(line)
    else:
        for line in lines:
            m = re.match(r"^##\s+(.+?)\s*$", line)
            if m and m.group(1).strip() in header_set:
                current = m.group(1).strip()
                continue
            if current is not None:
                sections[current].append(line)

    return {k: "\n".join(v).strip() for k, v in sections.items()}


def _escape_md_title(text: str) -> str:
    return text.replace("\\", "\\\\").replace("]", "\\]")


def _unescape_md_title(text: str) -> str:
    return text.replace("\\]", "]").replace("\\\\", "\\")


def _escape_upd_title(text: str) -> str:
    return text.replace("**", "∗∗").replace("—", "-").replace("\n", " ").strip()


def _parse_updates(section_text: str) -> List[Dict[str, str]]:
    updates: List[Dict[str, str]] = []
    if not section_text.strip():
        return updates

    current_item: Optional[Dict[str, str]] = None
    for line in section_text.splitlines():
        # Match: - **2026-12-19 14:20** `[Tag]` **Title** — Text
        m_titled = re.match(
            r"^-\s+\*\*(.+?)\*\*(?:\s+`\[(.+?)\]`)?\s+\*\*(.+?)\*\*(?:\s*(?:—|--|-)\s*(.*))?$",
            line.strip(),
        )
        if m_titled:
            if current_item:
                updates.append(current_item)
            current_item = {
                "timestamp": m_titled.group(1).strip(),
                "tag": (m_titled.group(2) or "İlerleme").strip(),
                "title": m_titled.group(3).strip().replace("∗∗", "**"),
                "text": (m_titled.group(4) or "").strip(),
            }
            continue
        # Legacy: - **2026-12-19 14:20** `[Tag]` — Text
        m = re.match(
            r"^-\s+\*\*(.+?)\*\*(?:\s+`\[(.+?)\]`)?\s*(?:—|--|-)\s*(.*)$",
            line.strip(),
        )
        if m:
            if current_item:
                updates.append(current_item)
            current_item = {
                "timestamp": m.group(1).strip(),
                "tag": (m.group(2) or "İlerleme").strip(),
                "title": "",
                "text": m.group(3).strip(),
            }
        elif line.startswith("  ") and current_item is not None:
            current_item["text"] = (current_item["text"] + "\n" + line[2:]).strip()
        elif line.strip().startswith("- "):
            if current_item:
                updates.append(current_item)
            current_item = {
                "timestamp": "",
                "tag": "İlerleme",
                "title": "",
                "text": line.strip()[2:].strip(),
            }
    if current_item:
        updates.append(current_item)
    return updates


def _parse_links(section_text: str) -> List[Dict[str, str]]:
    links: List[Dict[str, str]] = []
    if not section_text.strip():
        return links

    for line in section_text.splitlines():
        s = line.strip()
        if not s.startswith("- "):
            continue
        # 1. Angle-bracketed URL: - [title](<url>) — note (safely supports parentheses in URL)
        m_angle = re.match(
            r"^-\s+\[((?:\\\]|[^\]])+)\]\(<([^>]+)>\)(?:\s*(?:—|--|-)\s*(.*))?$",
            s,
        )
        if m_angle:
            links.append({
                "title": _unescape_md_title(m_angle.group(1).strip()),
                "url": m_angle.group(2).strip(),
                "note": (m_angle.group(3) or "").strip(),
            })
            continue
        # 2. Standard link: - [title](url) — note (supports balanced parentheses in URL)
        m = re.match(
            r"^-\s+\[((?:\\\]|[^\]])+)\]\((.+)\)(?:\s+(?:—|--|-)\s+(.*))?$",
            s,
        )
        if m:
            raw_url = m.group(2).strip()
            note = (m.group(3) or "").strip()
            # If greedy (.+) swallowed ") — note", split cleanly
            if not note:
                split_m = re.match(r"^(.+?)\)\s+(?:—|--|-)\s+(.*)$", raw_url)
                if split_m:
                    raw_url = split_m.group(1).strip()
                    note = split_m.group(2).strip()
            links.append({
                "title": _unescape_md_title(m.group(1).strip()),
                "url": raw_url,
                "note": note,
            })
        else:
            # Bare URL fallback
            url_m = re.match(r"^-\s+(https?://\S+)(?:\s+(.*))?$", s)
            if url_m:
                links.append({
                    "title": url_m.group(1).strip(),
                    "url": url_m.group(1).strip(),
                    "note": (url_m.group(2) or "").strip(),
                })
    return links


def _parse_images_section(section_text: str) -> Dict[str, str]:
    """Return mapping filename -> caption parsed from ## Görseller."""
    captions: Dict[str, str] = {}
    if not section_text.strip():
        return captions
    for line in section_text.splitlines():
        m = re.search(r"!\[([^\]]*)\]\(\.?/?images/([^)]+)\)", line)
        if m:
            caption = m.group(1).strip()
            filename = m.group(2).strip()
            captions[filename] = caption
    return captions


def _serialize_task_markdown(task: Dict[str, Any]) -> str:
    labels = task.get("labels") or []
    if isinstance(labels, str):
        labels = [x.strip() for x in labels.split(",") if x.strip()]

    fm_lines = [
        "---",
        f"key: {_yaml_scalar(task['key'])}",
        f"summary: {_yaml_scalar(task.get('summary', ''))}",
        f"status: {_yaml_scalar(task.get('status', 'To Do'))}",
        f"status_category: {_yaml_scalar(task.get('status_category', 'new'))}",
        f"priority: {_yaml_scalar(task.get('priority', 'Medium'))}",
        f"issue_type: {_yaml_scalar(task.get('issue_type', 'Task'))}",
        f"assignee: {_yaml_scalar(task.get('assignee', ''))}",
        f"reporter: {_yaml_scalar(task.get('reporter', ''))}",
        f"sprint: {_yaml_scalar(task.get('sprint', ''))}",
    ]
    if labels:
        fm_lines.append("labels:")
        for lbl in labels:
            fm_lines.append(f"  - {_yaml_scalar(lbl)}")
    else:
        fm_lines.append("labels: []")

    fm_lines.extend([
        f"source: {_yaml_scalar(task.get('source', 'local'))}",
        f"jira_url: {_yaml_scalar(task.get('jira_url', ''))}",
        f"is_demo: {_yaml_scalar(bool(task.get('is_demo', False)))}",
        f"order: {_yaml_scalar(int(task.get('order', 0)))}",
        f"created_at: {_yaml_scalar(task.get('created_at') or now_iso())}",
        f"updated_at: {_yaml_scalar(task.get('updated_at') or now_iso())}",
        f"synced_at: {_yaml_scalar(task.get('synced_at', ''))}",
        "---",
    ])

    summary = task.get("summary", "").strip()
    description = (task.get("description") or "").strip()
    notes = (task.get("notes") or "").strip()
    updates = task.get("updates") or []
    links = task.get("links") or []
    images = task.get("images") or []

    parts: List[str] = [
        "\n".join(fm_lines),
        "",
        f"# {task['key']} — {summary}" if summary else f"# {task['key']}",
        "",
        "<!-- jiranote:section:Talep İçeriği -->",
        "## Talep İçeriği",
        "",
        description,
        "",
        "<!-- jiranote:section:Notlar -->",
        "## Notlar",
        "",
        notes,
        "",
        "<!-- jiranote:section:İş Güncellemeleri -->",
        "## İş Güncellemeleri",
        "",
    ]

    if updates:
        for upd in updates:
            ts = (upd.get("timestamp") or now_display()).strip()
            tag = (upd.get("tag") or "İlerleme").strip()
            title = _escape_upd_title(upd.get("title") or "")
            raw_text = (upd.get("text") or "").strip()
            if not title and not raw_text:
                continue
            text_lines = raw_text.splitlines() if raw_text else [""]
            first = text_lines[0]
            if title:
                if first:
                    parts.append(f"- **{ts}** `[{tag}]` **{title}** — {first}")
                else:
                    parts.append(f"- **{ts}** `[{tag}]` **{title}**")
            else:
                parts.append(f"- **{ts}** `[{tag}]` — {first}")
            for extra in text_lines[1:]:
                parts.append(f"  {extra}")

    parts.extend(["", "<!-- jiranote:section:Linkler -->", "## Linkler", ""])
    if links:
        for lnk in links:
            title = _escape_md_title((lnk.get("title") or lnk.get("url") or "").strip())
            url = (lnk.get("url") or "").strip()
            note = (lnk.get("note") or "").strip()
            if not url:
                continue
            url_md = f"<{url}>" if (")" in url or "(" in url or " " in url) else url
            if note:
                parts.append(f"- [{title}]({url_md}) — {note}")
            else:
                parts.append(f"- [{title}]({url_md})")

    parts.extend(["", "<!-- jiranote:section:Görseller -->", "## Görseller", ""])
    if images:
        for img in images:
            fname = img.get("filename", "").strip()
            if not fname:
                continue
            caption = (img.get("caption") or Path(fname).stem).strip()
            parts.append(f"- ![{caption}](./images/{fname})")

    return "\n".join(parts).rstrip() + "\n"


def _task_dir(vault_dir: Path, key: str) -> Path:
    safe_key = sanitize_key(key)
    target = (vault_dir / safe_key).resolve()
    if vault_dir.resolve() not in target.parents:
        raise ValueError("Geçersiz görev klasörü yolu.")
    return target


def _list_disk_images(task_dir: Path, captions: Dict[str, str], key: str) -> List[Dict[str, Any]]:
    images_dir = task_dir / "images"
    result: List[Dict[str, Any]] = []
    if not images_dir.exists() or not images_dir.is_dir():
        return result

    seen = set()
    # Preserve order from Markdown captions first
    for fname, caption in captions.items():
        fpath = images_dir / fname
        if fpath.is_file() and fpath.suffix.lower() in ALLOWED_IMAGE_EXTS:
            stat = fpath.stat()
            result.append({
                "filename": fname,
                "caption": caption or fpath.stem,
                "url": f"/vault-files/{key}/images/{fname}",
                "markdown": f"![{caption or fpath.stem}](./images/{fname})",
                "size": stat.st_size,
                "modified_at": datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M"),
            })
            seen.add(fname)

    # Include any image placed directly in images/ folder on disk
    for fpath in sorted(images_dir.iterdir(), key=lambda p: p.name.lower()):
        if (
            fpath.is_file()
            and fpath.suffix.lower() in ALLOWED_IMAGE_EXTS
            and fpath.name not in seen
        ):
            stat = fpath.stat()
            result.append({
                "filename": fpath.name,
                "caption": fpath.stem,
                "url": f"/vault-files/{key}/images/{fpath.name}",
                "markdown": f"![{fpath.stem}](./images/{fpath.name})",
                "size": stat.st_size,
                "modified_at": datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M"),
            })

    return result


def load_task(vault_dir: Path, key: str) -> Optional[Dict[str, Any]]:
    tdir = _task_dir(vault_dir, key)
    if not tdir.is_dir():
        return None
    md_path = tdir / f"{tdir.name}.md"
    if not md_path.is_file():
        # Fallback: first .md file in directory
        md_files = sorted(tdir.glob("*.md"))
        if not md_files:
            return None
        md_path = md_files[0]

    raw = md_path.read_text(encoding="utf-8")
    meta, body = _parse_frontmatter(raw)
    sections = _split_sections(body)

    resolved_key = str(meta.get("key") or tdir.name)
    captions = _parse_images_section(sections["Görseller"])
    images = _list_disk_images(tdir, captions, resolved_key)

    labels = meta.get("labels")
    if not isinstance(labels, list):
        labels = []

    return {
        "key": resolved_key,
        "summary": str(meta.get("summary") or ""),
        "status": str(meta.get("status") or "To Do"),
        "status_category": str(meta.get("status_category") or "new"),
        "priority": str(meta.get("priority") or "Medium"),
        "issue_type": str(meta.get("issue_type") or "Task"),
        "assignee": str(meta.get("assignee") or ""),
        "reporter": str(meta.get("reporter") or ""),
        "sprint": str(meta.get("sprint") or ""),
        "labels": [str(x) for x in labels],
        "source": str(meta.get("source") or "local"),
        "jira_url": str(meta.get("jira_url") or ""),
        "is_demo": bool(meta.get("is_demo", False)),
        "order": int(meta.get("order") or 0),
        "created_at": str(meta.get("created_at") or ""),
        "updated_at": str(meta.get("updated_at") or ""),
        "synced_at": str(meta.get("synced_at") or ""),
        "description": sections["Talep İçeriği"],
        "notes": sections["Notlar"],
        "updates": _parse_updates(sections["İş Güncellemeleri"]),
        "links": _parse_links(sections["Linkler"]),
        "images": images,
        "folder_path": str(tdir),
        "md_path": str(md_path),
    }


def list_tasks(vault_dir: Path) -> List[Dict[str, Any]]:
    vault_dir.mkdir(parents=True, exist_ok=True)
    tasks: List[Dict[str, Any]] = []
    for entry in sorted(vault_dir.iterdir(), key=lambda p: p.name.lower()):
        if not entry.is_dir() or entry.name.startswith(".") or entry.name.startswith("_"):
            continue
        try:
            task = load_task(vault_dir, entry.name)
            if task:
                tasks.append(task)
        except Exception:
            continue
    tasks.sort(key=lambda t: (t.get("order", 0), t.get("key", "")))
    return tasks


def save_task(
    vault_dir: Path,
    task: Dict[str, Any],
    touch_updated: bool = True,
    reload: bool = True,
) -> Dict[str, Any]:
    with _STORAGE_LOCK:
        safe_key = sanitize_key(task["key"])
        task["key"] = safe_key
        tdir = _task_dir(vault_dir, safe_key)
        tdir.mkdir(parents=True, exist_ok=True)
        (tdir / "images").mkdir(exist_ok=True)

        if touch_updated or not task.get("updated_at"):
            task["updated_at"] = now_iso()
        if not task.get("created_at"):
            task["created_at"] = task["updated_at"]

        md_path = tdir / f"{safe_key}.md"
        content = _serialize_task_markdown(task)
        _atomic_write_text(md_path, content)
        if reload:
            return load_task(vault_dir, safe_key) or task
        return task


def next_local_key(vault_dir: Path, prefix: str = "LOCAL") -> str:
    existing = list_tasks(vault_dir)
    max_num = 0
    pattern = re.compile(rf"^{re.escape(prefix.upper())}-(\d+)$")
    for t in existing:
        m = pattern.match(t["key"].upper())
        if m:
            max_num = max(max_num, int(m.group(1)))
    return f"{prefix.upper()}-{max_num + 1}"


def create_local_task(vault_dir: Path, payload: Dict[str, Any]) -> Dict[str, Any]:
    with _STORAGE_LOCK:
        raw_key = (payload.get("key") or "").strip()
        key = sanitize_key(raw_key) if raw_key else next_local_key(vault_dir)
        if _task_dir(vault_dir, key).exists():
            raise FileExistsError(f"'{key}' anahtarlı kart zaten mevcut.")

        existing = list_tasks(vault_dir)
        labels = payload.get("labels") or []
        if isinstance(labels, str):
            labels = [x.strip() for x in labels.split(",") if x.strip()]

        status = (payload.get("status") or "To Do").strip()
        status_category = infer_status_category(status)

        raw_pos = payload.get("position")
        ordered_keys = [t["key"] for t in existing]
        if raw_pos is None or str(raw_pos).strip() == "" or str(raw_pos).strip().lower() == "top":
            insert_idx = 0
        elif str(raw_pos).strip().lower() == "bottom":
            insert_idx = len(ordered_keys)
        else:
            try:
                pos_int = int(raw_pos)
                insert_idx = max(0, min(len(ordered_keys), pos_int - 1))
            except (TypeError, ValueError):
                insert_idx = 0

        now_ts = now_iso()
        task = {
            "key": key,
            "summary": (payload.get("summary") or "Başlıksız Görev").strip(),
            "status": status,
            "status_category": status_category,
            "priority": (payload.get("priority") or "Medium").strip(),
            "issue_type": (payload.get("issue_type") or "Task").strip(),
            "assignee": (payload.get("assignee") or "").strip(),
            "reporter": (payload.get("reporter") or "Lokal").strip(),
            "sprint": (payload.get("sprint") or "").strip(),
            "labels": labels,
            "source": "local",
            "jira_url": "",
            "is_demo": False,
            "order": insert_idx,
            "created_at": now_ts,
            "updated_at": now_ts,
            "synced_at": "",
            "description": (payload.get("description") or "").strip(),
            "notes": (payload.get("notes") or "").strip(),
            "updates": [],
            "links": [],
            "images": [],
        }

        # Shift only existing tasks at or after insert_idx without modifying their updated_at
        for idx, ex in enumerate(existing):
            new_order = idx if idx < insert_idx else idx + 1
            if ex.get("order") != new_order:
                ex["order"] = new_order
                save_task(vault_dir, ex, touch_updated=False, reload=False)

        return save_task(vault_dir, task, touch_updated=False, reload=True)


def infer_status_category(status: str) -> str:
    target = (status or "").strip().lower()
    try:
        import config_store

        for item in config_store.load_config().get("statuses") or []:
            if str(item.get("name") or "").strip().lower() == target:
                cat = str(item.get("category") or "").strip()
                if cat in ("new", "indeterminate", "done"):
                    return cat
    except Exception:
        pass
    if any(w in target for w in ("done", "closed", "resolved", "tamam", "kapalı", "bitti", "deploy")):
        return "done"
    if any(w in target for w in ("progress", "review", "test", "qa", "devam", "inceleme", "aktif", "blocked")):
        return "indeterminate"
    return "new"


def update_task(vault_dir: Path, key: str, patch: Dict[str, Any]) -> Dict[str, Any]:
    task = load_task(vault_dir, key)
    if not task:
        raise FileNotFoundError(f"'{key}' bulunamadı.")

    editable_fields = [
        "summary",
        "status",
        "status_category",
        "priority",
        "issue_type",
        "assignee",
        "reporter",
        "sprint",
        "labels",
        "description",
        "notes",
        "updates",
        "links",
        "images",
        "order",
    ]
    for field in editable_fields:
        if field in patch:
            task[field] = patch[field]

    if "status" in patch and "status_category" not in patch:
        task["status_category"] = infer_status_category(str(patch["status"]))

    saved = save_task(vault_dir, task)

    if "position" in patch:
        try:
            pos_int = int(patch["position"])
            all_keys = [t["key"] for t in list_tasks(vault_dir) if t["key"] != saved["key"]]
            idx = max(0, min(len(all_keys), pos_int - 1))
            all_keys.insert(idx, saved["key"])
            reorder_tasks(vault_dir, all_keys)
            return load_task(vault_dir, saved["key"]) or saved
        except (TypeError, ValueError):
            pass

    return saved


def delete_task(vault_dir: Path, key: str) -> None:
    tdir = _task_dir(vault_dir, key)
    if not tdir.exists():
        raise FileNotFoundError(f"'{key}' bulunamadı.")
    shutil.rmtree(tdir)


def reorder_tasks(vault_dir: Path, ordered_keys: List[str]) -> List[Dict[str, Any]]:
    with _STORAGE_LOCK:
        tasks_by_key = {t["key"]: t for t in list_tasks(vault_dir)}
        order_idx = 0
        seen = set()

        for raw_k in ordered_keys:
            if raw_k in tasks_by_key and raw_k not in seen:
                task = tasks_by_key[raw_k]
                if task.get("order") != order_idx:
                    task["order"] = order_idx
                    save_task(vault_dir, task, touch_updated=False, reload=False)
                seen.add(raw_k)
                order_idx += 1

        for k, task in tasks_by_key.items():
            if k not in seen:
                if task.get("order") != order_idx:
                    task["order"] = order_idx
                    save_task(vault_dir, task, touch_updated=False, reload=False)
                order_idx += 1

        return list_tasks(vault_dir)


def save_task_image(
    vault_dir: Path,
    key: str,
    custom_name: str,
    data_base64: str,
    original_filename: str = "",
    mime_type: str = "",
    caption: str = "",
    overwrite: bool = False,
    append_to_notes: bool = False,
) -> Dict[str, Any]:
    with _STORAGE_LOCK:
        task = load_task(vault_dir, key)
        if not task:
            raise FileNotFoundError(f"'{key}' bulunamadı.")

        stem = sanitize_image_stem(custom_name)
        binary, ext = _decode_and_validate_image(data_base64, original_filename, mime_type)
        filename = f"{stem}{ext}"

        tdir = _task_dir(vault_dir, key)
        images_dir = tdir / "images"
        images_dir.mkdir(parents=True, exist_ok=True)
        target = images_dir / filename

        if target.exists() and not overwrite:
            raise FileExistsError(
                f"'{filename}' isimli görsel zaten var. Lütfen farklı bir isim verin veya üzerine yazmayı onaylayın."
            )

        _atomic_write_bytes(target, binary)

        display_caption = (caption or custom_name).strip() or stem
        images = [img for img in task.get("images", []) if img["filename"] != filename]
        images.append({
            "filename": filename,
            "caption": display_caption,
        })
        task["images"] = images

        if append_to_notes:
            md_embed = f"![{display_caption}](./images/{filename})"
            existing_notes = (task.get("notes") or "").rstrip()
            task["notes"] = f"{existing_notes}\n\n{md_embed}" if existing_notes else md_embed

        updated_task = save_task(vault_dir, task)
        saved_img = next(
            (img for img in updated_task["images"] if img["filename"] == filename),
            {
                "filename": filename,
                "caption": display_caption,
                "url": f"/vault-files/{task['key']}/images/{filename}",
                "markdown": f"![{display_caption}](./images/{filename})",
            },
        )
        return {"task": updated_task, "image": saved_img}


def rename_task_image(
    vault_dir: Path,
    key: str,
    old_filename: str,
    new_name: str,
    new_caption: Optional[str] = None,
) -> Dict[str, Any]:
    task = load_task(vault_dir, key)
    if not task:
        raise FileNotFoundError(f"'{key}' bulunamadı.")

    tdir = _task_dir(vault_dir, key)
    images_dir = tdir / "images"
    old_path = (images_dir / Path(old_filename).name).resolve()
    if not old_path.is_file() or images_dir.resolve() not in old_path.parents:
        raise FileNotFoundError("Görsel bulunamadı.")

    stem = sanitize_image_stem(new_name)
    new_filename = f"{stem}{old_path.suffix.lower()}"
    new_path = images_dir / new_filename

    if new_filename != old_path.name and new_path.exists():
        raise FileExistsError(f"'{new_filename}' zaten mevcut.")

    if new_filename != old_path.name:
        old_path.rename(new_path)

    # Update references in notes and images list
    if new_filename != old_path.name and task.get("notes"):
        task["notes"] = task["notes"].replace(
            f"./images/{old_path.name}", f"./images/{new_filename}"
        )

    new_images = []
    for img in task.get("images", []):
        if img["filename"] == old_path.name:
            new_images.append({
                "filename": new_filename,
                "caption": (new_caption if new_caption is not None else img.get("caption") or stem).strip(),
            })
        else:
            new_images.append(img)
    task["images"] = new_images
    return save_task(vault_dir, task)


def delete_task_image(vault_dir: Path, key: str, filename: str) -> Dict[str, Any]:
    with _STORAGE_LOCK:
        task = load_task(vault_dir, key)
        if not task:
            raise FileNotFoundError(f"'{key}' bulunamadı.")

        clean_name = Path(filename).name
        tdir = _task_dir(vault_dir, key)
        images_dir = tdir / "images"
        target = (images_dir / clean_name).resolve()
        if target.is_file() and images_dir.resolve() in target.parents:
            target.unlink()

        task["images"] = [
            img for img in task.get("images", []) if img["filename"] != clean_name
        ]
        # Clean dangling image references from notes so broken images don't remain
        if task.get("notes"):
            esc = re.escape(clean_name)
            notes = task["notes"]
            notes = re.sub(
                rf"<figure\b[^>]*>(?:(?!</figure>).)*?(?:\./)?images/{esc}(?:(?!</figure>).)*?</figure>",
                "",
                notes,
                flags=re.IGNORECASE | re.DOTALL,
            )
            notes = re.sub(
                rf"<img\b[^>]*src=[\"'][^\"']*(?:\./)?images/{esc}[^\"']*[\"'][^>]*>",
                "",
                notes,
                flags=re.IGNORECASE,
            )
            notes = re.sub(rf"!\[[^\]]*\]\(\.?/?images/{esc}\)", "", notes)
            task["notes"] = notes.strip()
        return save_task(vault_dir, task)


def upsert_jira_tasks(vault_dir: Path, jira_items: List[Dict[str, Any]]) -> Dict[str, int]:
    """Merge fetched Jira cards into local Markdown folders without losing user notes/updates/links/images."""
    existing_tasks = list_tasks(vault_dir)
    max_order = max((t.get("order", 0) for t in existing_tasks), default=-1)
    created_count = 0
    updated_count = 0
    sync_ts = now_iso()

    for item in jira_items:
        key = sanitize_key(item["key"])
        existing = load_task(vault_dir, key)
        if existing:
            existing["summary"] = item.get("summary", existing["summary"])
            existing["status"] = item.get("status", existing["status"])
            existing["status_category"] = item.get("status_category", existing["status_category"])
            existing["priority"] = item.get("priority", existing["priority"])
            existing["issue_type"] = item.get("issue_type", existing["issue_type"])
            existing["assignee"] = item.get("assignee", existing["assignee"])
            existing["reporter"] = item.get("reporter", existing["reporter"])
            existing["sprint"] = item.get("sprint", existing["sprint"])
            existing["labels"] = item.get("labels", existing["labels"])
            existing["jira_url"] = item.get("jira_url", existing["jira_url"])
            existing["description"] = item.get("description", existing["description"])
            existing["source"] = "jira"
            existing["is_demo"] = False
            existing["synced_at"] = sync_ts
            save_task(vault_dir, existing)
            updated_count += 1
        else:
            max_order += 1
            new_task = {
                "key": key,
                "summary": item.get("summary", ""),
                "status": item.get("status", "To Do"),
                "status_category": item.get("status_category", "new"),
                "priority": item.get("priority", "Medium"),
                "issue_type": item.get("issue_type", "Task"),
                "assignee": item.get("assignee", ""),
                "reporter": item.get("reporter", ""),
                "sprint": item.get("sprint", ""),
                "labels": item.get("labels", []),
                "source": "jira",
                "jira_url": item.get("jira_url", ""),
                "is_demo": False,
                "order": max_order,
                "created_at": item.get("created_at") or sync_ts,
                "updated_at": item.get("updated_at") or sync_ts,
                "synced_at": sync_ts,
                "description": item.get("description", ""),
                "notes": "",
                "updates": [],
                "links": [],
                "images": [],
            }
            save_task(vault_dir, new_task)
            created_count += 1

    return {"created": created_count, "updated": updated_count, "total": len(jira_items)}


def seed_demo_tasks(vault_dir: Path) -> int:
    """Create realistic Turkish demo cards so the user can test immediately before connecting Jira."""
    demos = [
        {
            "key": "PAY-241",
            "summary": "Ödeme ekranında 3D Secure dönüşünde oturum düşmesi",
            "status": "In Progress",
            "status_category": "indeterminate",
            "priority": "High",
            "issue_type": "Bug",
            "assignee": "",
            "reporter": "Ayşe Yılmaz",
            "sprint": "Sprint 24",
            "labels": ["payments", "backend", "urgent"],
            "source": "jira",
            "jira_url": "",
            "is_demo": True,
            "order": 0,
            "description": (
                "Kullanıcılar banka 3D Secure doğrulamasını tamamladıktan sonra geri yönlendirildiğinde "
                "oturum çerezi taşınmadığı için giriş ekranına atılıyor.\n\n"
                "**Beklenen Davranış:**\n"
                "- Callback sonrasında sipariş onay ekranı açılmalı.\n"
                "- Chrome, Safari ve mobil webview üzerinde sorunsuz çalışmalı."
            ),
            "notes": (
                "### İnceleme Notları\n"
                "- Banka `POST` ile callback yapıyor, bu yüzden `SameSite=Strict` cookie gönderilmiyor.\n"
                "- [x] Staging loglarından hata kaydını doğrula\n"
                "- [ ] Callback endpoint'i için kısa ömürlü token / `SameSite=None; Secure` çözümünü test et\n"
                "- [ ] Güvenlik ekibinden onay al"
            ),
            "updates": [
                {
                    "timestamp": "2026-12-19 16:40",
                    "tag": "İlerleme",
                    "text": "Staging ortamında Chrome ve Safari üzerinde sorun birebir yeniden üretildi. Fix PR açıldı.",
                },
                {
                    "timestamp": "2026-12-18 11:15",
                    "tag": "Karar",
                    "text": "Genel session cookie yerine sadece 3DS dönüşüne özel tek kullanımlık signed state token kullanılacak.",
                },
            ],
            "links": [
                {
                    "title": "Kibana Hata Logları",
                    "url": "https://logs.example.internal/3ds-errors",
                    "note": "Son 24 saatlik 401 callback kayıtları",
                },
                {
                    "title": "3DS Entegrasyon Dokümanı",
                    "url": "https://wiki.example.internal/payments/3ds",
                    "note": "Banka dönüş parametreleri",
                },
            ],
            "images": [],
        },
        {
            "key": "CORE-118",
            "summary": "Rapor dışa aktarma servisini asenkron kuyruğa taşıma",
            "status": "To Do",
            "status_category": "new",
            "priority": "Medium",
            "issue_type": "Story",
            "assignee": "",
            "reporter": "Mehmet Demir",
            "sprint": "Sprint 24",
            "labels": ["performance", "reporting"],
            "source": "jira",
            "jira_url": "",
            "is_demo": True,
            "order": 1,
            "description": (
                "50.000 satırdan büyük Excel/CSV dışa aktarma istekleri API gateway'de 30 sn timeout'a düşüyor.\n\n"
                "İstek alındığında arka planda işlenip hazır olunca kullanıcıya bildirim ve indirme linki verilmesi gerekiyor."
            ),
            "notes": (
                "1. Export job tablosu: `id`, `user_id`, `filters_json`, `status`, `file_url`, `created_at`\n"
                "2. Worker concurrency limit: ilk etapta 2 worker yeterli.\n"
                "- [ ] Dosya saklama süresi (TTL 24 saat) netleştirilecek"
            ),
            "updates": [
                {
                    "timestamp": "2026-12-19 10:05",
                    "tag": "Blokaj",
                    "text": "DevOps ekibinden S3 bucket lifecycle (24 saat otomatik silme) yetkisi bekleniyor.",
                },
            ],
            "links": [
                {
                    "title": "Mimari Tasarım Taslağı",
                    "url": "https://wiki.example.internal/rfc/async-export",
                    "note": "RFC-042",
                }
            ],
            "images": [],
        },
        {
            "key": "LOCAL-1",
            "summary": "Haftalık ekip toplantısı & teknik borç listesi",
            "status": "In Review",
            "status_category": "indeterminate",
            "priority": "Low",
            "issue_type": "Task",
            "assignee": "",
            "reporter": "Lokal",
            "sprint": "Kişisel",
            "labels": ["lokal", "planlama"],
            "source": "local",
            "jira_url": "",
            "is_demo": True,
            "order": 2,
            "description": (
                "Jira'da kaydı olmayan ama bu hafta takip edilecek kişisel/ekip işleri.\n"
                "İsterseniz bu demo kartları **Ayarlar → Depolama** sekmesinden tek tıkla temizleyebilirsiniz."
            ),
            "notes": (
                "### Konuşulacaklar\n"
                "- [ ] CI pipeline build süresini 8 dk'dan 3 dk'ya indirme fikri\n"
                "- [ ] Yeni başlayan geliştirici için onboarding checklist güncellemesi\n\n"
                "> **İpucu:** Herhangi bir ekran görüntüsünü kopyalayıp bu kart açıkken `Cmd+V` / `Ctrl+V` yapın — size dosya adını sorarak bu kartın `images/` klasörüne temiz isimle kaydeder."
            ),
            "updates": [
                {
                    "timestamp": "2026-12-19 09:30",
                    "tag": "İlerleme",
                    "text": "Örnek çalışma alanı oluşturuldu. Kartları sol tarafta sürükle-bırak ile sıralayabilirsiniz.",
                }
            ],
            "links": [],
            "images": [],
        },
    ]

    created = 0
    for d in demos:
        if not _task_dir(vault_dir, d["key"]).exists():
            save_task(vault_dir, d)
            created += 1
    return created


def clear_demo_tasks(vault_dir: Path) -> int:
    removed = 0
    for task in list_tasks(vault_dir):
        if task.get("is_demo"):
            delete_task(vault_dir, task["key"])
            removed += 1
    return removed



# =====================================================================
# General Rich Notes (<vault_dir>/_notes/<id>/<id>.md + images/)
# =====================================================================

def _notes_root(vault_dir: Path) -> Path:
    root = vault_dir / "_notes"
    root.mkdir(parents=True, exist_ok=True)
    return root


def sanitize_slug(raw: str, fallback_prefix: str = "not") -> str:
    s = raw.strip().translate(TR_CHAR_MAP).lower()
    s = re.sub(r"[^a-z0-9_-]+", "-", s)
    s = re.sub(r"-{2,}", "-", s).strip("-_")
    if not s:
        s = f"{fallback_prefix}-{datetime.now().strftime('%Y%m%d-%H%M%S')}"
    return s[:64]


_sanitize_slug = sanitize_slug


def get_note_dir(vault_dir: Path, note_id: str) -> Path:
    safe_id = sanitize_slug(note_id, "not")
    root = _notes_root(vault_dir).resolve()
    target = (root / safe_id).resolve()
    if root not in target.parents:
        raise ValueError("Geçersiz not klasörü.")
    return target


_note_dir = get_note_dir


def _serialize_general_note(note: Dict[str, Any]) -> str:
    fm = [
        "---",
        f"id: {_yaml_scalar(note['id'])}",
        f"title: {_yaml_scalar(note.get('title', 'Başlıksız Not'))}",
        f"category: {_yaml_scalar(note.get('category', 'Genel'))}",
        f"pinned: {_yaml_scalar(bool(note.get('pinned', False)))}",
        f"created_at: {_yaml_scalar(note.get('created_at') or now_iso())}",
        f"updated_at: {_yaml_scalar(note.get('updated_at') or now_iso())}",
        "---",
        "",
    ]
    body = (note.get("content") or "").strip()
    return "\n".join(fm) + body + "\n"


def load_note(vault_dir: Path, note_id: str) -> Optional[Dict[str, Any]]:
    ndir = _note_dir(vault_dir, note_id)
    if not ndir.is_dir():
        return None
    md_path = ndir / f"{ndir.name}.md"
    if not md_path.is_file():
        return None
    raw = md_path.read_text(encoding="utf-8")
    meta, body = _parse_frontmatter(raw)
    resolved_id = str(meta.get("id") or ndir.name)

    images_dir = ndir / "images"
    images: List[Dict[str, Any]] = []
    if images_dir.is_dir():
        for fpath in sorted(images_dir.iterdir(), key=lambda p: p.name.lower()):
            if fpath.is_file() and fpath.suffix.lower() in ALLOWED_IMAGE_EXTS:
                images.append({
                    "filename": fpath.name,
                    "url": f"/vault-files/_notes/{resolved_id}/images/{fpath.name}",
                    "size": fpath.stat().st_size,
                })

    return {
        "id": resolved_id,
        "title": str(meta.get("title") or "Başlıksız Not"),
        "category": str(meta.get("category") or "Genel"),
        "pinned": bool(meta.get("pinned", False)),
        "created_at": str(meta.get("created_at") or ""),
        "updated_at": str(meta.get("updated_at") or ""),
        "content": body.strip(),
        "images": images,
        "md_path": str(md_path),
    }


def list_notes(vault_dir: Path) -> List[Dict[str, Any]]:
    root = _notes_root(vault_dir)
    notes: List[Dict[str, Any]] = []
    for entry in sorted(root.iterdir(), key=lambda p: p.name.lower()):
        if not entry.is_dir() or entry.name.startswith("."):
            continue
        n = load_note(vault_dir, entry.name)
        if n:
            notes.append(n)
    # Pinned first, then newest updated_at first
    notes.sort(key=lambda n: n.get("updated_at", ""), reverse=True)
    notes.sort(key=lambda n: 0 if n.get("pinned") else 1)
    return notes


def save_note(vault_dir: Path, note: Dict[str, Any]) -> Dict[str, Any]:
    with _STORAGE_LOCK:
        ndir = get_note_dir(vault_dir, note["id"])
        ndir.mkdir(parents=True, exist_ok=True)
        (ndir / "images").mkdir(exist_ok=True)
        note["id"] = ndir.name
        note["updated_at"] = now_iso()
        if not note.get("created_at"):
            note["created_at"] = note["updated_at"]
        md_path = ndir / f"{ndir.name}.md"
        _atomic_write_text(md_path, _serialize_general_note(note))
        return load_note(vault_dir, ndir.name) or note


def create_note(vault_dir: Path, payload: Dict[str, Any]) -> Dict[str, Any]:
    title = (payload.get("title") or "Yeni Not").strip()
    base_slug = _sanitize_slug(payload.get("id") or title, "not")
    slug = base_slug
    idx = 2
    while (_notes_root(vault_dir) / slug).exists():
        slug = f"{base_slug}-{idx}"
        idx += 1
    note = {
        "id": slug,
        "title": title,
        "category": (payload.get("category") or "Genel").strip(),
        "pinned": bool(payload.get("pinned", False)),
        "content": (payload.get("content") or "").strip(),
        "created_at": now_iso(),
        "updated_at": now_iso(),
    }
    return save_note(vault_dir, note)


def update_note(vault_dir: Path, note_id: str, patch: Dict[str, Any]) -> Dict[str, Any]:
    note = load_note(vault_dir, note_id)
    if not note:
        raise FileNotFoundError("Not bulunamadı.")
    for field in ("title", "category", "pinned", "content"):
        if field in patch:
            note[field] = patch[field]
    return save_note(vault_dir, note)


def delete_note(vault_dir: Path, note_id: str) -> None:
    ndir = _note_dir(vault_dir, note_id)
    if not ndir.exists():
        raise FileNotFoundError("Not bulunamadı.")
    shutil.rmtree(ndir)


def save_note_image(
    vault_dir: Path,
    note_id: str,
    custom_name: str,
    data_base64: str,
    original_filename: str = "",
    mime_type: str = "",
    caption: str = "",
    overwrite: bool = False,
) -> Dict[str, Any]:
    with _STORAGE_LOCK:
        note = load_note(vault_dir, note_id)
        if not note:
            raise FileNotFoundError("Not bulunamadı.")
        stem = sanitize_image_stem(custom_name)
        binary, ext = _decode_and_validate_image(data_base64, original_filename, mime_type)
        filename = f"{stem}{ext}"

        ndir = get_note_dir(vault_dir, note_id)
        images_dir = ndir / "images"
        images_dir.mkdir(parents=True, exist_ok=True)
        target = images_dir / filename
        if target.exists() and not overwrite:
            raise FileExistsError(f"'{filename}' zaten mevcut. Farklı bir isim seçin veya üzerine yazmayı onaylayın.")

        _atomic_write_bytes(target, binary)
        return {
            "image": {
                "filename": filename,
                "caption": (caption or custom_name).strip() or stem,
                "url": f"/vault-files/_notes/{note['id']}/images/{filename}",
                "rel_path": f"./images/{filename}",
            }
        }


def ensure_default_general_note(vault_dir: Path) -> None:
    if list_notes(vault_dir):
        return
    create_note(
        vault_dir,
        {
            "id": "hos-geldiniz",
            "title": "Çalışma Notlarım",
            "category": "Genel",
            "pinned": True,
            "content": (
                "<h2>Genel Not Alanı</h2>"
                "<p>Burada Jira kartlarından bağımsız olarak toplantı notlarınızı, teknik tasarım taslaklarınızı "
                "ve kişisel dokümanlarınızı <strong>başlıklar, alt başlıklar, yazı tipleri ve esnek görsel yerleşimi</strong> ile tutabilirsiniz.</p>"
                "<h3>İpuçları</h3>"
                "<ul>"
                "<li>Yukarıdaki araç çubuğundan <strong>Başlık 1 / 2 / 3</strong> ekleyince sol taraftaki <em>İçindekiler</em> ağacı otomatik güncellenir.</li>"
                "<li>Ekran görüntüsünü <code>Cmd+V</code> ile yapıştırın; isim verdikten sonra görsele tıklayıp sola/sağa yaslayarak yazıyı görselin etrafından akıtabilirsiniz.</li>"
                "</ul>"
            ),
        },
    )


# =====================================================================
# Whiteboards (<vault_dir>/_boards/<id>.json + images/)
# =====================================================================

def _boards_root(vault_dir: Path) -> Path:
    root = vault_dir / "_boards"
    root.mkdir(parents=True, exist_ok=True)
    (root / "images").mkdir(exist_ok=True)
    return root


def _board_path(vault_dir: Path, board_id: str) -> Path:
    safe = _sanitize_slug(board_id, "tahta")
    root = _boards_root(vault_dir).resolve()
    target = (root / f"{safe}.json").resolve()
    if root not in target.parents:
        raise ValueError("Geçersiz tahta yolu.")
    return target


def load_board(vault_dir: Path, board_id: str) -> Optional[Dict[str, Any]]:
    path = _board_path(vault_dir, board_id)
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            data.setdefault("id", path.stem)
            data.setdefault("title", "Adsız Tahta")
            data.setdefault("elements", [])
            data.setdefault("viewport", {"x": 0, "y": 0, "zoom": 1})
            return data
    except Exception:
        return None
    return None


def list_boards(vault_dir: Path) -> List[Dict[str, Any]]:
    root = _boards_root(vault_dir)
    boards: List[Dict[str, Any]] = []
    for fpath in sorted(root.glob("*.json"), key=lambda p: p.name.lower()):
        b = load_board(vault_dir, fpath.stem)
        if b:
            boards.append({
                "id": b["id"],
                "title": b.get("title", "Adsız Tahta"),
                "updated_at": b.get("updated_at", ""),
                "element_count": len(b.get("elements") or []),
            })
    boards.sort(key=lambda b: b.get("updated_at", ""), reverse=True)
    return boards


def create_board(vault_dir: Path, payload: Dict[str, Any]) -> Dict[str, Any]:
    with _STORAGE_LOCK:
        title = (payload.get("title") or "Yeni Whiteboard").strip()
        base = sanitize_slug(payload.get("id") or title, "tahta")
        slug = base
        idx = 2
        while (_boards_root(vault_dir) / f"{slug}.json").exists():
            slug = f"{base}-{idx}"
            idx += 1
        board = {
            "id": slug,
            "title": title,
            "created_at": now_iso(),
            "updated_at": now_iso(),
            "viewport": {"x": 0, "y": 0, "zoom": 1},
            "elements": payload.get("elements") or [],
        }
        _atomic_write_text(_board_path(vault_dir, slug), json.dumps(board, ensure_ascii=False, indent=2))
        return board


def save_board(vault_dir: Path, board_id: str, patch: Dict[str, Any]) -> Dict[str, Any]:
    with _STORAGE_LOCK:
        board = load_board(vault_dir, board_id)
        if not board:
            raise FileNotFoundError("Whiteboard bulunamadı.")
        for field in ("title", "elements", "viewport"):
            if field in patch:
                board[field] = patch[field]
        board["updated_at"] = now_iso()
        _atomic_write_text(_board_path(vault_dir, board["id"]), json.dumps(board, ensure_ascii=False, indent=2))
        return board


def delete_board(vault_dir: Path, board_id: str) -> None:
    with _STORAGE_LOCK:
        path = _board_path(vault_dir, board_id)
        if not path.is_file():
            raise FileNotFoundError("Whiteboard bulunamadı.")
        path.unlink()


def save_board_image(
    vault_dir: Path,
    custom_name: str,
    data_base64: str,
    original_filename: str = "",
    mime_type: str = "",
    overwrite: bool = False,
) -> Dict[str, Any]:
    with _STORAGE_LOCK:
        stem = sanitize_image_stem(custom_name)
        binary, ext = _decode_and_validate_image(data_base64, original_filename, mime_type)
        filename = f"{stem}{ext}"
        images_dir = _boards_root(vault_dir) / "images"
        images_dir.mkdir(parents=True, exist_ok=True)
        target = images_dir / filename
        if target.exists() and not overwrite:
            raise FileExistsError(f"'{filename}' zaten mevcut. Farklı bir isim verin veya üzerine yazmayı onaylayın.")
        _atomic_write_bytes(target, binary)
        return {
            "image": {
                "filename": filename,
                "url": f"/vault-files/_boards/images/{filename}",
            }
        }


def ensure_default_board(vault_dir: Path) -> None:
    if list_boards(vault_dir):
        return
    create_board(
        vault_dir,
        {
            "id": "genel-tahta",
            "title": "Fikir & Akış Tahtası",
            "elements": [
                {
                    "id": "el_welcome_1",
                    "type": "sticky",
                    "x": 120,
                    "y": 110,
                    "w": 230,
                    "h": 130,
                    "fill": "#fef9c3",
                    "stroke": "#eab308",
                    "strokeWidth": 1.5,
                    "text": "Serbest Whiteboard\n\n• Boşluk+Sürükle veya El aracı ile kaydırın\n• Scroll ile yakınlaştırın\n• Şekil, ok, not veya görsel ekleyin",
                },
                {
                    "id": "el_welcome_2",
                    "type": "rect",
                    "x": 430,
                    "y": 130,
                    "w": 190,
                    "h": 85,
                    "fill": "#e8f0fe",
                    "stroke": "#1a73e8",
                    "strokeWidth": 2,
                    "text": "Jira Kartı / Süreç",
                },
                {
                    "id": "el_welcome_3",
                    "type": "arrow",
                    "x": 355,
                    "y": 172,
                    "x2": 424,
                    "y2": 172,
                    "stroke": "#44546f",
                    "strokeWidth": 2,
                },
            ],
        },
    )
