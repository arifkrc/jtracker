/* JiraNote — Zero-Server Browser Web App Backend (IndexedDB + File System Access API)
 * Works locally in Chrome/Edge/Safari/Firefox on both Windows and macOS without Python or Node.
 * On Chrome/Edge, picking a folder in Settings -> Klasör & Markdown writes real <KEY>/<KEY>.md & images/ files!
 */
(function () {
  "use strict";

  const DB_NAME = "jiranote_webapp_v1";
  const DB_STORE = "kv";

  const TR_MAP = {
    ç: "c", Ç: "c", ğ: "g", Ğ: "g", ı: "i", İ: "i",
    ö: "o", Ö: "o", ş: "s", Ş: "s", ü: "u", Ü: "u",
  };

  const DEFAULT_STATUSES = [
    { name: "To Do", category: "new" },
    { name: "In Progress", category: "indeterminate" },
    { name: "In Review", category: "indeterminate" },
    { name: "Blocked", category: "indeterminate" },
    { name: "Done", category: "done" },
  ];

  const DEFAULT_CONFIG = {
    vault_dir: "Tarayıcı Depolaması (IndexedDB)",
    resolved_vault_dir: "Tarayıcı Depolaması (IndexedDB)",
    saved_filters: [],
    statuses: DEFAULT_STATUSES,
    jira: {
      deployment_type: "datacenter",
      base_url: "",
      auth_type: "bearer",
      email_or_username: "",
      api_token: "",
      api_token_masked: "",
      has_token: false,
      jql: "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC",
      max_results: 50,
      verify_ssl: true,
    },
    ui: {
      theme: "light",
      left_pane_width: 310,
      card_layout: "list",
      side_col_width: 295,
    },
  };

  function nowIso() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function sanitizeSlug(raw, fallback = "item") {
    let s = String(raw || "").trim().replace(/[çÇğĞıİöÖşŞüÜ]/g, (c) => TR_MAP[c] || c).toLowerCase();
    s = s.replace(/[^a-z0-9_-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-_]+|[-_]+$/g, "");
    return (s || `${fallback}-${Date.now()}`).slice(0, 64);
  }

  function sanitizeKey(raw) {
    let s = String(raw || "").trim().replace(/[çÇğĞıİöÖşŞüÜ]/g, (c) => TR_MAP[c] || c).toUpperCase();
    s = s.replace(/[^A-Z0-9_-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-_]+|[-_]+$/g, "");
    return s.slice(0, 64);
  }

  function inferExt(filename, mimeType, dataBase64) {
    let mime = mimeType || "";
    if (!mime && typeof dataBase64 === "string" && dataBase64.startsWith("data:")) {
      const m = dataBase64.match(/^data:([^;]+)/);
      if (m) mime = m[1];
    }
    const fm = String(filename || "").toLowerCase().match(/\.(png|jpe?g|webp|gif|svg)$/);
    if (fm) return "." + (fm[1] === "jpeg" ? "jpg" : fm[1]);
    const map = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif", "image/svg+xml": ".svg" };
    return map[mime.toLowerCase()] || ".png";
  }

  function createDemoTasks() {
    const ts = nowIso();
    return [
      {
        key: "PAY-241",
        summary: "Ödeme ekranında 3D Secure dönüşünde oturum düşmesi",
        status: "In Progress",
        status_category: "indeterminate",
        priority: "High",
        issue_type: "Bug",
        assignee: "",
        reporter: "Ayşe Yılmaz",
        sprint: "Sprint 24",
        labels: ["payments", "backend", "urgent"],
        source: "jira",
        jira_url: "",
        is_demo: true,
        order: 0,
        created_at: ts,
        updated_at: ts,
        description:
          "Kullanıcılar banka 3D Secure doğrulamasını tamamladıktan sonra geri yönlendirildiğinde oturum çerezi taşınmadığı için giriş ekranına atılıyor.\n\n**Beklenen Davranış:**\n- Callback sonrasında sipariş onay ekranı açılmalı.\n- Chrome, Safari ve mobil webview üzerinde sorunsuz çalışmalı.",
        notes:
          "<h3>İnceleme Notları</h3><ul><li>Banka <code>POST</code> ile callback yapıyor, bu yüzden <code>SameSite=Strict</code> cookie gönderilmiyor.</li></ul><div class=\"rt-check-item checked\"><input type=\"checkbox\" checked=\"checked\"><span class=\"rt-check-text\">Staging loglarını kontrol et</span></div><div class=\"rt-check-item\"><input type=\"checkbox\"><span class=\"rt-check-text\">Callback için tek kullanımlık token çözümünü test et</span></div>",
        updates: [
          { timestamp: "2026-12-19 16:40", tag: "İlerleme", title: "Staging doğrulaması", text: "Chrome ve Safari üzerinde sorun birebir yeniden üretildi. Fix PR açıldı." },
          { timestamp: "2026-12-18 11:15", tag: "Karar", title: "Signed state token", text: "Genel session cookie yerine 3DS dönüşüne özel tek kullanımlık signed state token kullanılacak." },
        ],
        links: [
          { title: "Kibana Hata Logları", url: "https://logs.example.internal/3ds-errors", note: "Son 24 saatlik callback kayıtları" },
          { title: "3DS Entegrasyon Dokümanı", url: "https://wiki.example.internal/payments/3ds", note: "Banka dönüş parametreleri" },
        ],
        images: [],
      },
      {
        key: "CORE-118",
        summary: "Rapor dışa aktarma servisini asenkron kuyruğa taşıma",
        status: "To Do",
        status_category: "new",
        priority: "Medium",
        issue_type: "Story",
        assignee: "",
        reporter: "Mehmet Demir",
        sprint: "Sprint 24",
        labels: ["performance", "reporting"],
        source: "jira",
        jira_url: "",
        is_demo: true,
        order: 1,
        created_at: ts,
        updated_at: ts,
        description:
          "50.000 satırdan büyük Excel/CSV dışa aktarma istekleri API gateway'de 30 sn timeout'a düşüyor.\n\nİstek alındığında arka planda işlenip hazır olunca kullanıcıya bildirim ve indirme linki verilmesi gerekiyor.",
        notes:
          "<ol><li>Export job tablosu: <code>id</code>, <code>user_id</code>, <code>filters_json</code>, <code>status</code></li><li>Worker concurrency limit: ilk etapta 2 worker yeterli.</li></ol>",
        updates: [{ timestamp: "2026-12-19 10:05", tag: "Blokaj", title: "S3 TTL yetkisi", text: "24 saatlik otomatik silme politikası bekleniyor." }],
        links: [{ title: "Mimari Tasarım Taslağı", url: "https://wiki.example.internal/rfc/async-export", note: "RFC-042" }],
        images: [],
      },
      {
        key: "LOCAL-1",
        summary: "Haftalık ekip toplantısı & teknik borç listesi",
        status: "In Review",
        status_category: "indeterminate",
        priority: "Low",
        issue_type: "Task",
        assignee: "",
        reporter: "Lokal",
        sprint: "Kişisel",
        labels: ["lokal", "planlama"],
        source: "local",
        jira_url: "",
        is_demo: true,
        order: 2,
        created_at: ts,
        updated_at: ts,
        description:
          "Jira'da kaydı olmayan kişisel/ekip işleri.\n\n**İpucu:** Chrome veya Edge kullanıyorsanız **Ayarlar → Klasör & Markdown → Seç** ile bilgisayarınızdan bir klasör seçip tüm notları doğrudan `.md` olarak diske yazabilirsiniz (Windows & Mac, Python gerekmez).",
        notes:
          "<h3>Konuşulacaklar</h3><div class=\"rt-check-item\"><input type=\"checkbox\"><span class=\"rt-check-text\">CI pipeline build süresini kısaltma</span></div><div class=\"rt-check-item\"><input type=\"checkbox\"><span class=\"rt-check-text\">Onboarding checklist güncellemesi</span></div>",
        updates: [{ timestamp: "2026-12-19 09:30", tag: "İlerleme", title: "Çalışma alanı hazır", text: "Tüm değişiklikleriniz tarayıcıda kalıcı olarak saklanır." }],
        links: [],
        images: [],
      },
    ];
  }

  function createDefaultNotes() {
    const ts = nowIso();
    return [
      {
        id: "hos-geldiniz",
        title: "Çalışma Notlarım",
        category: "Genel",
        pinned: true,
        content:
          "<h2>Genel Not Alanı</h2><p>Bu alan hem <strong>Windows</strong> hem <strong>macOS</strong> tarayıcısında kurulumsuz çalışır ve tüm değişikliklerinizi kalıcı olarak saklar.</p><h3>Bilgisayardaki Klasöre Yazma</h3><ul><li>Chrome veya Edge'de <strong>Ayarlar → Klasör &amp; Markdown → Seç</strong> ile bilgisayarınızdan bir klasör seçtiğinizde tüm kartlar ve notlar doğrudan <code>.md</code> olarak diske kaydedilir.</li></ul>",
        created_at: ts,
        updated_at: ts,
        images: [],
      },
    ];
  }

  function createDefaultBoards() {
    const ts = nowIso();
    return [
      {
        id: "genel-tahta",
        title: "Fikir & Akış Tahtası",
        created_at: ts,
        updated_at: ts,
        viewport: { x: 0, y: 0, zoom: 1 },
        elements: [
          { id: "el-welcome", type: "sticky", x: 120, y: 110, w: 230, h: 130, fill: "#fef9c3", stroke: "#eab308", strokeWidth: 1.5, text: "Serbest Whiteboard\n\nŞekil, ok ve not ekleyin" },
          { id: "el-process", type: "rect", x: 430, y: 130, w: 190, h: 85, fill: "#e8f0fe", stroke: "#1a73e8", strokeWidth: 2, text: "Jira Kartı / Süreç" },
          { id: "el-arrow", type: "arrow", x: 355, y: 172, x2: 424, y2: 172, stroke: "#44546f", strokeWidth: 2 },
        ],
      },
    ];
  }

  // ---------- IndexedDB Persistence ----------
  let dbPromise = null;
  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(DB_STORE)) {
          req.result.createObjectStore(DB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function idbGet(key) {
    try {
      const db = await openDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readonly");
        const r = tx.objectStore(DB_STORE).get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    } catch {
      return undefined;
    }
  }

  async function idbSet(key, val) {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readwrite");
        tx.objectStore(DB_STORE).put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore quota/private-mode errors gracefully
    }
  }

  // ---------- Optional Real Disk Sync via File System Access API (Chrome/Edge) ----------
  let dirHandle = null;

  async function ensureDirPermission(handle) {
    if (!handle) return false;
    try {
      if ((await handle.queryPermission({ mode: "readwrite" })) === "granted") return true;
      return (await handle.requestPermission({ mode: "readwrite" })) === "granted";
    } catch {
      return false;
    }
  }

  async function writeDiskText(relSegments, content) {
    if (!dirHandle) return;
    try {
      if ((await dirHandle.queryPermission({ mode: "readwrite" })) !== "granted") return;
      let cur = dirHandle;
      for (let i = 0; i < relSegments.length - 1; i++) {
        cur = await cur.getDirectoryHandle(relSegments[i], { create: true });
      }
      const fh = await cur.getFileHandle(relSegments[relSegments.length - 1], { create: true });
      const w = await fh.createWritable();
      await w.write(content);
      await w.close();
    } catch {
      // ignore if permission not granted yet
    }
  }

  async function writeDiskBinaryFromDataUrl(relSegments, dataUrl) {
    if (!dirHandle) return;
    try {
      if ((await dirHandle.queryPermission({ mode: "readwrite" })) !== "granted") return;
      const b64 = dataUrl.includes(",") ? dataUrl.split(",", 2)[1] : dataUrl;
      const binStr = atob(b64);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      let cur = dirHandle;
      for (let i = 0; i < relSegments.length - 1; i++) {
        cur = await cur.getDirectoryHandle(relSegments[i], { create: true });
      }
      const fh = await cur.getFileHandle(relSegments[relSegments.length - 1], { create: true });
      const w = await fh.createWritable();
      await w.write(bytes);
      await w.close();
    } catch {
      // ignore
    }
  }

  async function removeDiskEntry(relSegments) {
    if (!dirHandle) return;
    try {
      if ((await dirHandle.queryPermission({ mode: "readwrite" })) !== "granted") return;
      let cur = dirHandle;
      for (let i = 0; i < relSegments.length - 1; i++) {
        cur = await cur.getDirectoryHandle(relSegments[i]);
      }
      await cur.removeEntry(relSegments[relSegments.length - 1], { recursive: true });
    } catch {
      // ignore missing
    }
  }

  function serializeTaskMd(task) {
    const labels = (task.labels || []).length
      ? "labels:\n" + task.labels.map((l) => `  - ${JSON.stringify(l)}`).join("\n")
      : "labels: []";
    const lines = [
      "---",
      `key: ${JSON.stringify(task.key)}`,
      `summary: ${JSON.stringify(task.summary || "")}`,
      `status: ${JSON.stringify(task.status || "To Do")}`,
      `status_category: ${JSON.stringify(task.status_category || "new")}`,
      `priority: ${JSON.stringify(task.priority || "Medium")}`,
      `issue_type: ${JSON.stringify(task.issue_type || "Task")}`,
      `assignee: ${JSON.stringify(task.assignee || "")}`,
      `sprint: ${JSON.stringify(task.sprint || "")}`,
      labels,
      `source: ${JSON.stringify(task.source || "local")}`,
      `order: ${Number(task.order || 0)}`,
      `created_at: ${JSON.stringify(task.created_at || nowIso())}`,
      `updated_at: ${JSON.stringify(task.updated_at || nowIso())}`,
      "---",
      "",
      `# ${task.key} — ${task.summary || ""}`,
      "",
      "<!-- jiranote:section:Talep İçeriği -->",
      "## Talep İçeriği",
      "",
      task.description || "",
      "",
      "<!-- jiranote:section:Notlar -->",
      "## Notlar",
      "",
      task.notes || "",
      "",
      "<!-- jiranote:section:İş Güncellemeleri -->",
      "## İş Güncellemeleri",
      "",
      ...(task.updates || []).map((u) => `- **${u.timestamp || ""}** \`[${u.tag || "İlerleme"}]\` ${u.title ? `**${u.title}** — ` : "— "}${u.text || ""}`),
      "",
      "<!-- jiranote:section:Linkler -->",
      "## Linkler",
      "",
      ...(task.links || []).map((l) => `- [${l.title || l.url}](<${l.url}>)${l.note ? ` — ${l.note}` : ""}`),
      "",
      "<!-- jiranote:section:Görseller -->",
      "## Görseller",
      "",
      ...(task.images || []).map((img) => `- ![${img.caption || img.filename}](./images/${img.filename})`),
      "",
    ];
    return lines.join("\n");
  }

  function serializeNoteMd(note) {
    return [
      "---",
      `id: ${JSON.stringify(note.id)}`,
      `title: ${JSON.stringify(note.title || "Başlıksız Not")}`,
      `category: ${JSON.stringify(note.category || "Genel")}`,
      `pinned: ${Boolean(note.pinned)}`,
      `created_at: ${JSON.stringify(note.created_at || nowIso())}`,
      `updated_at: ${JSON.stringify(note.updated_at || nowIso())}`,
      "---",
      "",
      note.content || "",
      "",
    ].join("\n");
  }

  // ---------- In-Memory State Hydrated from IndexedDB ----------
  let initialized = false;
  let initPromise = null;
  let config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  let tasks = [];
  let notes = [];
  let boards = [];
  let imageStore = {}; // key: "/vault-files/..." -> dataUrl

  function deepMerge(target, source) {
    for (const [key, value] of Object.entries(source || {})) {
      if (value && typeof value === "object" && !Array.isArray(value) && target[key] && typeof target[key] === "object") {
        deepMerge(target[key], value);
      } else {
        target[key] = value;
      }
    }
    return target;
  }

  function inferStatusCategory(statusName) {
    const low = String(statusName || "").trim().toLowerCase();
    const hit = (config.statuses || []).find((s) => String(s.name || "").toLowerCase() === low);
    if (hit) return hit.category;
    if (/done|closed|resolved|tamam|bitti/.test(low)) return "done";
    if (/progress|review|test|qa|devam|blocked/.test(low)) return "indeterminate";
    return "new";
  }

  async function ensureInit() {
    if (initialized) return;
    if (initPromise) return initPromise;
    initPromise = (async () => {
      const [savedCfg, savedTasks, savedNotes, savedBoards, savedImages, savedDir] = await Promise.all([
        idbGet("config"),
        idbGet("tasks"),
        idbGet("notes"),
        idbGet("boards"),
        idbGet("images"),
        idbGet("dirHandle"),
      ]);
      config = deepMerge(JSON.parse(JSON.stringify(DEFAULT_CONFIG)), savedCfg || {});
      tasks = Array.isArray(savedTasks) ? savedTasks : createDemoTasks();
      notes = Array.isArray(savedNotes) && savedNotes.length ? savedNotes : createDefaultNotes();
      boards = Array.isArray(savedBoards) && savedBoards.length ? savedBoards : createDefaultBoards();
      imageStore = savedImages && typeof savedImages === "object" ? savedImages : {};
      if (savedDir) {
        dirHandle = savedDir;
        config.vault_dir = `📁 ${savedDir.name} (Yerel Klasör)`;
        config.resolved_vault_dir = config.vault_dir;
      }
      initialized = true;
    })();
    return initPromise;
  }

  async function persistAll() {
    await Promise.all([
      idbSet("config", config),
      idbSet("tasks", tasks),
      idbSet("notes", notes),
      idbSet("boards", boards),
      idbSet("images", imageStore),
    ]);
  }

  async function syncAllToDisk() {
    if (!dirHandle) return;
    for (const t of tasks) {
      await writeDiskText([t.key, `${t.key}.md`], serializeTaskMd(t));
    }
    for (const n of notes) {
      await writeDiskText(["_notes", n.id, `${n.id}.md`], serializeNoteMd(n));
    }
    for (const b of boards) {
      await writeDiskText(["_boards", `${b.id}.json`], JSON.stringify(b, null, 2));
    }
  }

  function detectLinkInfo(rawUrl) {
    try {
      const u = new URL(rawUrl);
      const host = u.hostname.replace(/^www\./, "");
      const low = rawUrl.toLowerCase();
      let service = "web";
      let label = host || "Link";
      if (low.includes("docs.google.com/spreadsheets")) { service = "gsheets"; label = "Google Sheets"; }
      else if (low.includes("docs.google.com/document")) { service = "gdocs"; label = "Google Docs"; }
      else if (low.includes("drive.google.com")) { service = "gdrive"; label = "Google Drive"; }
      else if (low.includes("figma.com")) { service = "figma"; label = "Figma"; }
      else if (low.includes("github.com") || low.includes("gitlab")) { service = "git"; label = "Git"; }
      else if (low.includes("/browse/") || low.includes("jira")) { service = "jira"; label = "Jira"; }
      const seg = u.pathname.split("/").filter(Boolean).pop() || "";
      const title = seg ? decodeURIComponent(seg).replace(/[-_]+/g, " ").slice(0, 60) : label;
      return { url: rawUrl, title, service, service_label: label, host, fetched: false };
    } catch {
      return { url: rawUrl, title: rawUrl, service: "web", service_label: "Link", host: "", fetched: false };
    }
  }

  function jsonResp(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  // ---------- Fetch Interceptor ----------
  const originalFetch = window.fetch.bind(window);
  window.fetch = async function browserBackendFetch(input, options = {}) {
    const urlStr = typeof input === "string" ? input : input.url;
    const method = (options.method || "GET").toUpperCase();
    let pathname = urlStr;
    try { pathname = new URL(urlStr, window.location.href).pathname; } catch (_) {}

    if (!pathname.includes("/api/")) {
      return originalFetch(input, options);
    }

    await ensureInit();

    let body = {};
    try {
      body = options.body ? (typeof options.body === "string" ? JSON.parse(options.body) : options.body) : {};
    } catch (_) {}

    const apiPath = pathname.slice(pathname.indexOf("/api/"));

    if (apiPath === "/api/health") {
      return jsonResp({ ok: true, api_version: 2, mode: "browser_local" });
    }

    if (apiPath === "/api/config") {
      if (method === "PUT") {
        if (body.ui && typeof body.ui === "object") deepMerge(config.ui, body.ui);
        if (Array.isArray(body.statuses) && body.statuses.length) config.statuses = body.statuses;
        if (body.jira && typeof body.jira === "object") {
          deepMerge(config.jira, body.jira);
          if (body.jira.clear_token) {
            config.jira.api_token = "";
            config.jira.has_token = false;
            config.jira.api_token_masked = "";
          } else if (body.jira.api_token) {
            config.jira.has_token = true;
            config.jira.api_token_masked = "••••••••";
          }
        }
        if (body.vault_dir) {
          config.vault_dir = body.vault_dir;
          config.resolved_vault_dir = body.vault_dir;
        }
        await idbSet("config", config);
        return jsonResp(config);
      }
      return jsonResp(config);
    }

    // ---- Saved Filters ----
    if (apiPath === "/api/filters" && method === "POST") {
      const name = String(body.name || "").trim();
      if (!name) return jsonResp({ error: "Filtre adı boş olamaz." }, 400);
      const item = {
        id: `flt_${sanitizeSlug(name, "filtre")}_${Math.random().toString(36).slice(2, 8)}`,
        name,
        favorite: Boolean(body.favorite),
        filters: body.filters || {},
        jql: String(body.jql || "").trim(),
      };
      config.saved_filters.push(item);
      await idbSet("config", config);
      return jsonResp({ filter: item, filters: config.saved_filters }, 201);
    }

    if (apiPath.startsWith("/api/filters/")) {
      const fid = decodeURIComponent(apiPath.slice("/api/filters/".length));
      const idx = config.saved_filters.findIndex((f) => f.id === fid);
      if (idx === -1) return jsonResp({ error: "Filtre bulunamadı." }, 404);
      if (method === "PUT") {
        Object.assign(config.saved_filters[idx], body);
        await idbSet("config", config);
        return jsonResp({ filter: config.saved_filters[idx], filters: config.saved_filters });
      }
      if (method === "DELETE") {
        config.saved_filters.splice(idx, 1);
        await idbSet("config", config);
        return jsonResp({ ok: true, filters: config.saved_filters });
      }
    }

    // ---- Tasks ----
    if (apiPath === "/api/tasks/reorder" && method === "POST") {
      const order = Array.isArray(body.order) ? body.order : [];
      const rank = new Map(order.map((k, i) => [k, i]));
      tasks.sort((a, b) => (rank.get(a.key) ?? 9999) - (rank.get(b.key) ?? 9999));
      tasks.forEach((t, i) => { t.order = i; });
      await idbSet("tasks", tasks);
      for (const t of tasks) await writeDiskText([t.key, `${t.key}.md`], serializeTaskMd(t));
      return jsonResp({ tasks });
    }

    if (apiPath === "/api/tasks" && method === "GET") {
      tasks.sort((a, b) => (a.order || 0) - (b.order || 0));
      return jsonResp({ tasks, vault_dir: config.resolved_vault_dir });
    }

    if (apiPath === "/api/tasks" && method === "POST") {
      const ts = nowIso();
      let key = body.key ? sanitizeKey(body.key) : "";
      if (!key) {
        let maxN = 0;
        tasks.forEach((t) => {
          const m = /^LOCAL-(\d+)$/i.exec(t.key);
          if (m) maxN = Math.max(maxN, Number(m[1]));
        });
        key = `LOCAL-${maxN + 1}`;
      }
      if (tasks.some((t) => t.key === key)) {
        return jsonResp({ error: `'${key}' anahtarlı kart zaten mevcut.` }, 409);
      }
      const status = String(body.status || "To Do").trim();
      const labels = Array.isArray(body.labels)
        ? body.labels
        : String(body.labels || "").split(",").map((x) => x.trim()).filter(Boolean);
      const task = {
        key,
        summary: String(body.summary || "Başlıksız Görev").trim(),
        status,
        status_category: body.status_category || inferStatusCategory(status),
        priority: String(body.priority || "Medium").trim(),
        issue_type: String(body.issue_type || "Task").trim(),
        assignee: String(body.assignee || "").trim(),
        reporter: "Lokal",
        sprint: String(body.sprint || "").trim(),
        labels,
        source: "local",
        jira_url: "",
        is_demo: false,
        order: 0,
        created_at: ts,
        updated_at: ts,
        description: String(body.description || "").trim(),
        notes: String(body.notes || "").trim(),
        updates: [],
        links: [],
        images: [],
      };
      const rawPos = String(body.position || "1").trim().toLowerCase();
      let idx = 0;
      if (rawPos === "bottom") idx = tasks.length;
      else if (rawPos !== "top" && !Number.isNaN(Number(rawPos))) {
        idx = Math.max(0, Math.min(tasks.length, Number(rawPos) - 1));
      }
      tasks.splice(idx, 0, task);
      tasks.forEach((t, i) => { t.order = i; });
      await idbSet("tasks", tasks);
      await writeDiskText([task.key, `${task.key}.md`], serializeTaskMd(task));
      return jsonResp({ task, tasks }, 201);
    }

    // Task image upload: POST /api/tasks/<key>/images
    if (apiPath.startsWith("/api/tasks/") && apiPath.endsWith("/images") && method === "POST") {
      const key = decodeURIComponent(apiPath.slice("/api/tasks/".length, -"/images".length));
      const task = tasks.find((t) => t.key === key);
      if (!task) return jsonResp({ error: "Kart bulunamadı." }, 404);
      const stem = sanitizeSlug(body.name || "gorsel", "gorsel");
      const ext = inferExt(body.original_filename, body.mime_type, body.data_base64);
      const filename = `${stem}${ext}`;
      if ((task.images || []).some((img) => img.filename === filename) && !body.overwrite) {
        return jsonResp({ error: `'${filename}' zaten mevcut.`, code: "already_exists" }, 409);
      }
      const dataUrl = String(body.data_base64 || "");
      const imgObj = { filename, caption: String(body.caption || body.name || stem).trim(), url: dataUrl };
      imageStore[`/vault-files/${key}/images/${filename}`] = dataUrl;
      task.images = (task.images || []).filter((i) => i.filename !== filename).concat(imgObj);
      task.updated_at = nowIso();
      await persistAll();
      await writeDiskBinaryFromDataUrl([key, "images", filename], dataUrl);
      await writeDiskText([key, `${key}.md`], serializeTaskMd(task));
      return jsonResp({ task, image: imgObj }, 201);
    }

    // Task image rename/delete: PUT|DELETE /api/tasks/<key>/images/<filename>
    if (apiPath.startsWith("/api/tasks/") && apiPath.includes("/images/")) {
      const rest = apiPath.slice("/api/tasks/".length);
      const [rawKey, rawFile] = rest.split("/images/");
      const key = decodeURIComponent(rawKey);
      const oldFile = decodeURIComponent(rawFile);
      const task = tasks.find((t) => t.key === key);
      if (!task) return jsonResp({ error: "Kart bulunamadı." }, 404);

      if (method === "DELETE") {
        const removed = (task.images || []).find((i) => i.filename === oldFile);
        task.images = (task.images || []).filter((i) => i.filename !== oldFile);
        delete imageStore[`/vault-files/${key}/images/${oldFile}`];
        if (task.notes && removed) {
          const escFile = oldFile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          task.notes = task.notes
            .replace(new RegExp(`<figure\\b[^>]*>(?:(?!</figure>).)*?(?:\\./)?images/${escFile}(?:(?!</figure>).)*?</figure>`, "gi"), "")
            .replace(new RegExp(`<img\\b[^>]*src=["'][^"']*(?:\\./)?images/${escFile}[^"']*["'][^>]*>`, "gi"), "");
          if (removed.url && removed.url.startsWith("data:")) {
            const escUrl = removed.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            task.notes = task.notes
              .replace(new RegExp(`<figure\\b[^>]*>(?:(?!</figure>).)*?${escUrl}(?:(?!</figure>).)*?</figure>`, "gi"), "")
              .replace(new RegExp(`<img\\b[^>]*src=["']${escUrl}["'][^>]*>`, "gi"), "");
          }
        }
        task.updated_at = nowIso();
        await persistAll();
        await removeDiskEntry([key, "images", oldFile]);
        await writeDiskText([key, `${key}.md`], serializeTaskMd(task));
        return jsonResp({ task });
      }
      if (method === "PUT") {
        const ext = oldFile.includes(".") ? "." + oldFile.split(".").pop() : ".png";
        const newFile = `${sanitizeSlug(body.name || oldFile, "gorsel")}${ext}`;
        const img = (task.images || []).find((i) => i.filename === oldFile);
        if (!img) return jsonResp({ error: "Görsel bulunamadı." }, 404);
        if (newFile !== oldFile && (task.images || []).some((i) => i.filename === newFile)) {
          return jsonResp({ error: `'${newFile}' zaten mevcut.`, code: "already_exists" }, 409);
        }
        img.filename = newFile;
        if (body.caption !== undefined) img.caption = String(body.caption);
        if (newFile !== oldFile) {
          imageStore[`/vault-files/${key}/images/${newFile}`] = imageStore[`/vault-files/${key}/images/${oldFile}`] || img.url;
          delete imageStore[`/vault-files/${key}/images/${oldFile}`];
          await removeDiskEntry([key, "images", oldFile]);
          if (img.url && img.url.startsWith("data:")) {
            await writeDiskBinaryFromDataUrl([key, "images", newFile], img.url);
          }
        }
        task.updated_at = nowIso();
        await persistAll();
        await writeDiskText([key, `${key}.md`], serializeTaskMd(task));
        return jsonResp({ task });
      }
    }

    // Single Task GET/PUT/DELETE
    if (apiPath.startsWith("/api/tasks/")) {
      const key = decodeURIComponent(apiPath.slice("/api/tasks/".length));
      const idx = tasks.findIndex((t) => t.key === key);
      if (idx === -1) return jsonResp({ error: "Kart bulunamadı." }, 404);
      if (method === "GET") return jsonResp({ task: tasks[idx] });
      if (method === "PUT") {
        Object.assign(tasks[idx], body);
        if (body.status && !body.status_category) {
          tasks[idx].status_category = inferStatusCategory(body.status);
        }
        tasks[idx].updated_at = nowIso();
        await idbSet("tasks", tasks);
        await writeDiskText([key, `${key}.md`], serializeTaskMd(tasks[idx]));
        return jsonResp({ task: tasks[idx] });
      }
      if (method === "DELETE") {
        tasks.splice(idx, 1);
        await idbSet("tasks", tasks);
        await removeDiskEntry([key]);
        return jsonResp({ ok: true });
      }
    }

    // ---- General Notes ----
    if (apiPath === "/api/notes" && method === "GET") {
      notes.sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
      notes.sort((a, b) => (a.pinned ? 0 : 1) - (b.pinned ? 0 : 1));
      return jsonResp({ notes });
    }
    if (apiPath === "/api/notes" && method === "POST") {
      const ts = nowIso();
      const title = String(body.title || "Yeni Not").trim();
      const note = {
        id: `${sanitizeSlug(title, "not")}-${Math.random().toString(36).slice(2, 6)}`,
        title,
        category: String(body.category || "Genel").trim(),
        pinned: Boolean(body.pinned),
        content: String(body.content || ""),
        created_at: ts,
        updated_at: ts,
        images: [],
      };
      notes.unshift(note);
      await idbSet("notes", notes);
      await writeDiskText(["_notes", note.id, `${note.id}.md`], serializeNoteMd(note));
      return jsonResp({ note }, 201);
    }
    if (apiPath.startsWith("/api/notes/") && apiPath.endsWith("/images") && method === "POST") {
      const noteId = decodeURIComponent(apiPath.slice("/api/notes/".length, -"/images".length));
      const stem = sanitizeSlug(body.name || "gorsel", "gorsel");
      const ext = inferExt(body.original_filename, body.mime_type, body.data_base64);
      const filename = `${stem}${ext}`;
      const dataUrl = String(body.data_base64 || "");
      await writeDiskBinaryFromDataUrl(["_notes", noteId, "images", filename], dataUrl);
      return jsonResp({ image: { filename, caption: String(body.caption || body.name || stem), url: dataUrl } }, 201);
    }
    if (apiPath.startsWith("/api/notes/")) {
      const noteId = decodeURIComponent(apiPath.slice("/api/notes/".length));
      const idx = notes.findIndex((n) => n.id === noteId);
      if (idx === -1) return jsonResp({ error: "Not bulunamadı." }, 404);
      if (method === "GET") return jsonResp({ note: notes[idx] });
      if (method === "PUT") {
        Object.assign(notes[idx], body);
        notes[idx].updated_at = nowIso();
        await idbSet("notes", notes);
        await writeDiskText(["_notes", noteId, `${noteId}.md`], serializeNoteMd(notes[idx]));
        return jsonResp({ note: notes[idx] });
      }
      if (method === "DELETE") {
        notes.splice(idx, 1);
        await idbSet("notes", notes);
        await removeDiskEntry(["_notes", noteId]);
        return jsonResp({ ok: true });
      }
    }

    // ---- Whiteboards ----
    if (apiPath === "/api/boards" && method === "GET") {
      return jsonResp({
        boards: boards.map((b) => ({
          id: b.id,
          title: b.title,
          updated_at: b.updated_at,
          element_count: (b.elements || []).length,
        })),
      });
    }
    if (apiPath === "/api/boards" && method === "POST") {
      const ts = nowIso();
      const title = String(body.title || "Yeni Tahta").trim();
      const board = {
        id: `${sanitizeSlug(title, "tahta")}-${Math.random().toString(36).slice(2, 6)}`,
        title,
        created_at: ts,
        updated_at: ts,
        viewport: { x: 0, y: 0, zoom: 1 },
        elements: [],
      };
      boards.unshift(board);
      await idbSet("boards", boards);
      await writeDiskText(["_boards", `${board.id}.json`], JSON.stringify(board, null, 2));
      return jsonResp({ board }, 201);
    }
    if (apiPath === "/api/boards/images" && method === "POST") {
      const stem = sanitizeSlug(body.name || "gorsel", "gorsel");
      const ext = inferExt(body.original_filename, body.mime_type, body.data_base64);
      const filename = `${stem}${ext}`;
      const dataUrl = String(body.data_base64 || "");
      await writeDiskBinaryFromDataUrl(["_boards", "images", filename], dataUrl);
      return jsonResp({ image: { filename, url: dataUrl } }, 201);
    }
    if (apiPath.startsWith("/api/boards/")) {
      const boardId = decodeURIComponent(apiPath.slice("/api/boards/".length));
      const idx = boards.findIndex((b) => b.id === boardId);
      if (idx === -1) return jsonResp({ error: "Whiteboard bulunamadı." }, 404);
      if (method === "GET") return jsonResp({ board: boards[idx] });
      if (method === "PUT") {
        Object.assign(boards[idx], body);
        boards[idx].updated_at = nowIso();
        await idbSet("boards", boards);
        await writeDiskText(["_boards", `${boardId}.json`], JSON.stringify(boards[idx], null, 2));
        return jsonResp({ board: boards[idx] });
      }
      if (method === "DELETE") {
        boards.splice(idx, 1);
        await idbSet("boards", boards);
        await removeDiskEntry(["_boards", `${boardId}.json`]);
        return jsonResp({ ok: true });
      }
    }

    // ---- Utilities: Link Resolve, Folder Picker, Demo, Jira ----
    if (apiPath === "/api/links/resolve" && method === "POST") {
      return jsonResp(detectLinkInfo(String(body.url || "")));
    }

    if (apiPath === "/api/pick-folder" && method === "POST") {
      if (typeof window.showDirectoryPicker !== "function") {
        return jsonResp({
          error: "Bu tarayıcı doğrudan klasör seçimini desteklemiyor (Chrome veya Edge kullanın). Verileriniz tarayıcıda otomatik saklanıyor.",
        }, 400);
      }
      try {
        const picked = await window.showDirectoryPicker({ mode: "readwrite" });
        const ok = await ensureDirPermission(picked);
        if (!ok) return jsonResp({ cancelled: true, path: "" });
        dirHandle = picked;
        await idbSet("dirHandle", picked);
        const label = `📁 ${picked.name} (Yerel Klasör)`;
        config.vault_dir = label;
        config.resolved_vault_dir = label;
        await idbSet("config", config);
        await syncAllToDisk();
        return jsonResp({ cancelled: false, path: label });
      } catch (err) {
        if (err && err.name === "AbortError") return jsonResp({ cancelled: true, path: "" });
        return jsonResp({ error: err.message || "Klasör seçilemedi." }, 400);
      }
    }

    if (apiPath === "/api/open-folder" && method === "POST") {
      return jsonResp({
        error: dirHandle
          ? `Seçili yerel klasör: ${dirHandle.name} (Tarayıcı güvenlik nedeniyle Explorer/Finder penceresini otomatik açamaz).`
          : "Sunucusuz tarayıcı modundasınız. Gerçek diske yazmak için Ayarlar → Klasör & Markdown → Seç butonunu kullanın.",
      }, 400);
    }

    if (apiPath === "/api/demo/seed" && method === "POST") {
      const demos = createDemoTasks();
      let created = 0;
      demos.forEach((d) => {
        if (!tasks.some((t) => t.key === d.key)) {
          tasks.push(d);
          created += 1;
        }
      });
      await idbSet("tasks", tasks);
      return jsonResp({ created, tasks });
    }

    if (apiPath === "/api/demo/clear" && method === "POST") {
      const before = tasks.length;
      tasks = tasks.filter((t) => !t.is_demo);
      await idbSet("tasks", tasks);
      return jsonResp({ removed: before - tasks.length, tasks });
    }

    if (apiPath === "/api/jira/test" || apiPath === "/api/jira/sync") {
      return jsonResp({
        error:
          "Tarayıcı güvenlik kuralları (CORS) gereği canlı Jira API bağlantısı için lokal başlatıcıyı (Windows: Baslat.bat, Mac: Baslat.command) kullanın.",
      }, 400);
    }

    return jsonResp({ error: "Endpoint bulunamadı." }, 404);
  };
})();
