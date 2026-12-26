"""Automated unit and integration tests for JiraNote (stdlib unittest only)."""

from __future__ import annotations

import base64
import email.message
import io
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

import config_store
import jira_client
import server
import storage

TINY_PNG_B64 = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


class StorageIntegrityTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.vault = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_section_markers_prevent_heading_collision(self) -> None:
        desc = "Özet satırı\n\n## Notlar\nBu aslında talep içeriğidir.\n\n## Linkler\nBu da talep içeriğidir."
        notes = "Gerçek not\n\n## Linkler\nNot içindeki başlık."
        task = storage.create_local_task(
            self.vault,
            {"key": "TEST-1", "summary": "Bölüm testi", "description": desc, "notes": notes},
        )
        loaded = storage.load_task(self.vault, "TEST-1")
        self.assertIsNotNone(loaded)
        self.assertEqual(loaded["description"], desc)
        self.assertEqual(loaded["notes"], notes)
        self.assertEqual(loaded["links"], [])

    def test_links_with_parentheses_and_brackets_round_trip(self) -> None:
        storage.create_local_task(self.vault, {"key": "TEST-2", "summary": "Link testi"})
        links = [
            {
                "title": "Wiki [TR] Sayfası",
                "url": "https://en.wikipedia.org/wiki/Python_(programming_language)",
                "note": "Referans doküman",
            },
            {
                "title": "Düz Link",
                "url": "https://example.com/a/b",
                "note": "",
            },
        ]
        storage.update_task(self.vault, "TEST-2", {"links": links})
        loaded = storage.load_task(self.vault, "TEST-2")
        self.assertEqual(len(loaded["links"]), 2)
        self.assertEqual(loaded["links"][0]["title"], "Wiki [TR] Sayfası")
        self.assertEqual(loaded["links"][0]["url"], "https://en.wikipedia.org/wiki/Python_(programming_language)")
        self.assertEqual(loaded["links"][0]["note"], "Referans doküman")

    def test_updates_with_special_chars_in_title(self) -> None:
        storage.create_local_task(self.vault, {"key": "TEST-3", "summary": "Güncelleme testi"})
        updates = [
            {
                "timestamp": "2026-12-26 15:00",
                "tag": "Karar",
                "title": "PR **#42** — onaylandı",
                "text": "Detay satırı",
            }
        ]
        storage.update_task(self.vault, "TEST-3", {"updates": updates})
        loaded = storage.load_task(self.vault, "TEST-3")
        self.assertEqual(len(loaded["updates"]), 1)
        self.assertIn("#42", loaded["updates"][0]["title"])
        self.assertEqual(loaded["updates"][0]["text"], "Detay satırı")

    def test_reorder_preserves_updated_at(self) -> None:
        t1 = storage.create_local_task(self.vault, {"key": "ORD-1", "summary": "Bir", "position": "bottom"})
        t2 = storage.create_local_task(self.vault, {"key": "ORD-2", "summary": "İki", "position": "bottom"})
        # Pin known historical timestamps
        t1["updated_at"] = "2025-01-01T10:00:00"
        t2["updated_at"] = "2025-01-02T10:00:00"
        storage.save_task(self.vault, t1, touch_updated=False)
        storage.save_task(self.vault, t2, touch_updated=False)

        reordered = storage.reorder_tasks(self.vault, ["ORD-2", "ORD-1"])
        by_key = {t["key"]: t for t in reordered}
        self.assertEqual(by_key["ORD-2"]["order"], 0)
        self.assertEqual(by_key["ORD-1"]["order"], 1)
        self.assertEqual(by_key["ORD-1"]["updated_at"], "2025-01-01T10:00:00")
        self.assertEqual(by_key["ORD-2"]["updated_at"], "2025-01-02T10:00:00")

    def test_image_validation_and_dangling_reference_cleanup(self) -> None:
        storage.create_local_task(self.vault, {"key": "IMG-1", "summary": "Görsel testi"})

        # Invalid base64 rejected with ValueError
        with self.assertRaises(ValueError):
            storage.save_task_image(self.vault, "IMG-1", "bozuk", "!!!not-base64!!!")

        # JPEG data URL infers .jpg even when filename and mime_type are empty
        jpg_data = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff\xe0test").decode("ascii")
        res = storage.save_task_image(self.vault, "IMG-1", "ekran", jpg_data)
        self.assertEqual(res["image"]["filename"], "ekran.jpg")

        # Embed figure in notes, then delete image and verify reference is cleaned
        storage.update_task(
            self.vault,
            "IMG-1",
            {"notes": '<p>Önce</p><figure class="rt-figure"><img src="./images/ekran.jpg" alt="ekran" /></figure><p>Sonra</p>'},
        )
        after = storage.delete_task_image(self.vault, "IMG-1", "ekran.jpg")
        self.assertNotIn("ekran.jpg", after["notes"])
        self.assertIn("Önce", after["notes"])
        self.assertIn("Sonra", after["notes"])

        # Note and board image validation also rejects empty data
        note = storage.create_note(self.vault, {"title": "Test Not"})
        with self.assertRaises(ValueError):
            storage.save_note_image(self.vault, note["id"], "bos", "")
        with self.assertRaises(ValueError):
            storage.save_board_image(self.vault, "bos", "")

    def test_concurrent_task_writes_are_safe(self) -> None:
        storage.create_local_task(self.vault, {"key": "CONC-1", "summary": "Eşzamanlı"})
        errors = []

        def worker(idx: int) -> None:
            try:
                storage.update_task(self.vault, "CONC-1", {"summary": f"Başlık {idx}"})
            except Exception as exc:
                errors.append(exc)

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(12)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(errors, [])
        loaded = storage.load_task(self.vault, "CONC-1")
        self.assertTrue(loaded["summary"].startswith("Başlık "))


class JiraClientTests(unittest.TestCase):
    def test_wiki_to_markdown_conversions(self) -> None:
        wiki = (
            "h2. Başlık\n"
            "*kalın* ve _italik_ ve -üstü çizili-\n"
            "* Madde 1\n"
            "** Alt madde\n"
            "# Adım 1\n"
            "{code:python}\n*dokunma* _kal_\n{code}"
        )
        md = jira_client._jira_wiki_to_markdown(wiki)
        self.assertIn("#### Başlık", md)
        self.assertIn("**kalın**", md)
        self.assertIn("*italik*", md)
        self.assertIn("~~üstü çizili~~", md)
        self.assertIn("- Madde 1", md)
        self.assertIn("  - Alt madde", md)
        self.assertIn("1. Adım 1", md)
        self.assertIn("*dokunma* _kal_", md)

    def test_cloud_v3_does_not_mask_401_error(self) -> None:
        cfg = {
            "deployment_type": "cloud",
            "base_url": "https://example.atlassian.net",
            "auth_type": "bearer",
            "api_token": "bad-token",
            "jql": "project = TEST",
            "max_results": 10,
        }
        with mock.patch.object(
            jira_client,
            "_http_json",
            side_effect=jira_client.JiraError("Kimlik doğrulama hatası (401)", status_code=401),
        ) as mocked:
            with self.assertRaises(jira_client.JiraError) as ctx:
                jira_client.fetch_issues(cfg)
            self.assertEqual(ctx.exception.status_code, 401)
            # Must NOT retry /rest/api/3/search on 401
            self.assertEqual(mocked.call_count, 1)


class ServerSecurityAndApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_root = Path(self._tmp.name)
        self.orig_config_path = config_store.CONFIG_PATH
        config_store.CONFIG_PATH = self.tmp_root / "config.json"
        config_store._CONFIG_CACHE["mtime"] = -1.0
        config_store._CONFIG_CACHE["data"] = None
        config_store.save_config({"vault_dir": str(self.tmp_root / "vault"), "demo_initialized": True})

    def tearDown(self) -> None:
        config_store.CONFIG_PATH = self.orig_config_path
        config_store._CONFIG_CACHE["mtime"] = -1.0
        config_store._CONFIG_CACHE["data"] = None
        self._tmp.cleanup()

    def _req(self, method: str, path: str, body: bytes | None = None, headers: dict | None = None):
        """Invoke JiraNoteHandler directly in-memory without binding TCP sockets."""
        raw_body = body or b""
        hdrs = {"Host": "127.0.0.1:8765"}
        if raw_body:
            hdrs["Content-Length"] = str(len(raw_body))
        if headers:
            hdrs.update(headers)

        msg = email.message.Message()
        for k, v in hdrs.items():
            msg[k] = v

        handler = object.__new__(server.JiraNoteHandler)
        handler.command = method
        handler.path = path
        handler.request_version = "HTTP/1.1"
        handler.headers = msg
        handler.rfile = io.BytesIO(raw_body)
        handler.wfile = io.BytesIO()
        handler.client_address = ("127.0.0.1", 55555)
        handler.server = mock.MagicMock()

        resp_status = [200]
        resp_headers: dict[str, str] = {}

        def _send_response(code, message=None):
            resp_status[0] = int(code)

        def _send_header(key, value):
            resp_headers[key] = value

        def _end_headers():
            pass

        handler.send_response = _send_response
        handler.send_header = _send_header
        handler.end_headers = _end_headers
        handler.log_message = lambda *a, **kw: None

        getattr(handler, f"do_{method}")()
        return resp_status[0], resp_headers, handler.wfile.getvalue()

    def test_ssrf_blocks_local_and_private_hosts(self) -> None:
        for bad_url in (
            "http://127.0.0.1:8765/api/config",
            "http://localhost/secret",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/internal",
        ):
            with self.assertRaises(ValueError):
                server._validate_public_url(bad_url)

    def test_og_title_both_attribute_orders(self) -> None:
        h1 = '<meta property="og:title" content="Başlık A">'
        h2 = '<meta content="Başlık B" property="og:title">'
        self.assertEqual(server._extract_og_title(h1), "Başlık A")
        self.assertEqual(server._extract_og_title(h2), "Başlık B")

    def test_csrf_blocks_foreign_origin_and_non_json_post(self) -> None:
        status, _, _ = self._req(
            "POST",
            "/api/tasks",
            body=b'{"summary":"x"}',
            headers={"Origin": "https://evil.example", "Content-Type": "application/json"},
        )
        self.assertEqual(status, 403)

        status2, _, _ = self._req(
            "POST",
            "/api/tasks",
            body=b'{"summary":"x"}',
            headers={"Content-Type": "text/plain"},
        )
        self.assertEqual(status2, 415)

    def test_svg_vault_file_served_with_sandbox_headers(self) -> None:
        status, _, _ = self._req(
            "POST",
            "/api/tasks",
            body=json.dumps({"key": "SVG-1", "summary": "SVG test"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(status, 201)

        svg_b64 = "data:image/svg+xml;base64," + base64.b64encode(b"<svg><script>alert(1)</script></svg>").decode("ascii")
        status, _, _ = self._req(
            "POST",
            "/api/tasks/SVG-1/images",
            body=json.dumps({"name": "diagram", "data_base64": svg_b64, "mime_type": "image/svg+xml"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(status, 201)

        status, hdrs, _ = self._req("GET", "/vault-files/SVG-1/images/diagram.svg")
        self.assertEqual(status, 200)
        lower_hdrs = {k.lower(): v for k, v in hdrs.items()}
        self.assertEqual(lower_hdrs.get("content-security-policy"), "sandbox")
        self.assertEqual(lower_hdrs.get("x-content-type-options"), "nosniff")
        self.assertIn("attachment", lower_hdrs.get("content-disposition", ""))

    def test_saved_filters_unique_ids_and_404_on_missing_delete(self) -> None:
        hdrs = {"Content-Type": "application/json"}
        _, _, b1 = self._req("POST", "/api/filters", body=b'{"name":"Acil"}', headers=hdrs)
        _, _, b2 = self._req("POST", "/api/filters", body=b'{"name":"Acil"}', headers=hdrs)
        id1 = json.loads(b1)["filter"]["id"]
        id2 = json.loads(b2)["filter"]["id"]
        self.assertNotEqual(id1, id2)

        s_del, _, _ = self._req("DELETE", f"/api/filters/{id1}")
        self.assertEqual(s_del, 200)
        s_del_again, _, _ = self._req("DELETE", f"/api/filters/{id1}")
        self.assertEqual(s_del_again, 404)

        _, _, b3 = self._req("POST", "/api/filters", body=b'{"name":"Acil"}', headers=hdrs)
        id3 = json.loads(b3)["filter"]["id"]
        self.assertNotEqual(id3, id2)

    def test_invalid_nested_routes_return_404(self) -> None:
        hdrs = {"Content-Type": "application/json"}
        s1, _, _ = self._req("PUT", "/api/notes/foo/bar", body=b'{"title":"x"}', headers=hdrs)
        s2, _, _ = self._req("DELETE", "/api/boards/foo/bar")
        self.assertEqual(s1, 404)
        self.assertEqual(s2, 404)

    def test_windows_open_folder_and_pick_folder_support(self) -> None:
        hdrs = {"Content-Type": "application/json"}
        with mock.patch.object(server.sys, "platform", "win32"), \
             mock.patch.object(server.os, "startfile", create=True) as mock_startfile:
            status, _, body = self._req("POST", "/api/open-folder", body=b"{}", headers=hdrs)
            self.assertEqual(status, 200)
            self.assertTrue(json.loads(body)["ok"])
            mock_startfile.assert_called_once()

        fake_proc = mock.MagicMock(returncode=0, stdout="C:\\Users\\Test\\Notes\r\n")
        with mock.patch.object(server.sys, "platform", "win32"), \
             mock.patch.object(server.subprocess, "run", return_value=fake_proc) as mock_run:
            status, _, body = self._req("POST", "/api/pick-folder", body=b"{}", headers=hdrs)
            self.assertEqual(status, 200)
            data = json.loads(body)
            self.assertFalse(data["cancelled"])
            self.assertEqual(data["path"], "C:\\Users\\Test\\Notes")
            self.assertEqual(mock_run.call_args[0][0][0], "powershell")


if __name__ == "__main__":
    unittest.main()
