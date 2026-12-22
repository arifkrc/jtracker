(function () {
  "use strict";

  const DEFAULT_CONFIG = {
    demo_mode: true,
    saved_filters: [],
    statuses: [
      { name: "To Do", category: "new" },
      { name: "In Progress", category: "indeterminate" },
      { name: "In Review", category: "indeterminate" },
      { name: "Blocked", category: "indeterminate" },
      { name: "Done", category: "done" }
    ],
    jira: {
      deployment_type: "datacenter",
      base_url: "demo://jira",
      auth_type: "bearer",
      email_or_username: "",
      api_token: "",
      jql: "Bu demo verileri gösterir",
      max_results: 50,
      verify_ssl: true,
      has_token: false
    },
    ui: {
      theme: "light",
      left_pane_width: 310,
      card_layout: "list",
      side_col_width: 295
    }
  };

  let tasks = [
    {
      key: "PAY-241",
      summary: "Ödeme ekranında 3D Secure dönüşünde oturum düşmesi",
      status: "In Progress",
      status_category: "indeterminate",
      priority: "High",
      issue_type: "Bug",
      assignee: "Arif",
      reporter: "Ayşe Yılmaz",
      sprint: "Sprint 24",
      labels: ["payments", "backend", "urgent"],
      source: "jira",
      jira_url: "",
      is_demo: true,
      order: 0,
      updated_at: "2026-12-19 16:40",
      description: "Kullanıcılar banka 3D Secure doğrulamasını tamamladıktan sonra geri yönlendirildiğinde oturum çerezi taşınmadığı için giriş ekranına atılıyor.\n\n**Beklenen Davranış:**\n- Callback sonrasında sipariş onay ekranı açılmalı.\n- Chrome, Safari ve mobil webview üzerinde sorunsuz çalışmalı.",
      notes: "### İnceleme Notları\n- Banka `POST` ile callback yapıyor, bu yüzden `SameSite=Strict` cookie gönderilmiyor.\n- [x] Staging loglarını kontrol et\n- [ ] Callback için tek kullanımlık token çözümünü test et",
      updates: [
        { timestamp: "2026-12-19 16:40", tag: "İlerleme", text: "Staging ortamında Chrome ve Safari üzerinde sorun birebir yeniden üretildi. Fix PR açıldı." },
        { timestamp: "2026-12-18 11:15", tag: "Karar", text: "Genel session cookie yerine 3DS dönüşüne özel tek kullanımlık signed state token kullanılacak." }
      ],
      links: [
        { title: "Kibana Hata Logları", url: "https://logs.example.internal/3ds-errors", note: "Son 24 saatlik callback kayıtları" },
        { title: "3DS Entegrasyon Dokümanı", url: "https://wiki.example.internal/payments/3ds", note: "Banka dönüş parametreleri" }
      ],
      images: []
    },
    {
      key: "CORE-118",
      summary: "Rapor dışa aktarma servisini asenkron kuyruğa taşıma",
      status: "To Do",
      status_category: "new",
      priority: "Medium",
      issue_type: "Story",
      assignee: "Arif",
      reporter: "Mehmet Demir",
      sprint: "Sprint 24",
      labels: ["performance", "reporting"],
      source: "jira",
      jira_url: "",
      is_demo: true,
      order: 1,
      updated_at: "2026-12-19 10:05",
      description: "50.000 satırdan büyük dışa aktarma istekleri API gateway'de 30 sn timeout'a düşüyor.\n\nİstek alındığında arka planda işlenip hazır olunca kullanıcıya bildirim ve indirme linki verilmesi gerekiyor.",
      notes: "1. Export job tablosu: `id`, `user_id`, `filters_json`, `status`, `file_url`, `created_at`\n2. Worker concurrency limit: ilk etapta 2 worker yeterli.\n- [ ] Dosya saklama süresi netleştirilecek",
      updates: [{ timestamp: "2026-12-19 10:05", tag: "Blokaj", text: "Depolama alanının 24 saatlik otomatik silme politikası bekleniyor." }],
      links: [{ title: "Mimari Tasarım Taslağı", url: "https://wiki.example.internal/rfc/async-export", note: "RFC-042" }],
      images: []
    },
    {
      key: "LOCAL-1",
      summary: "Haftalık ekip toplantısı & teknik borç listesi",
      status: "In Review",
      status_category: "indeterminate",
      priority: "Low",
      issue_type: "Task",
      assignee: "Arif",
      reporter: "Lokal",
      sprint: "Kişisel",
      labels: ["lokal", "planlama"],
      source: "local",
      jira_url: "",
      is_demo: true,
      order: 2,
      updated_at: "2026-12-19 09:30",
      description: "Jira'da kaydı olmayan ama bu hafta takip edilecek kişisel/ekip işleri.",
      notes: "### Konuşulacaklar\n- [ ] CI pipeline build süresini 8 dk'dan 3 dk'ya indirme fikri\n- [ ] Yeni başlayan geliştirici için onboarding checklist güncellemesi",
      updates: [{ timestamp: "2026-12-19 09:30", tag: "İlerleme", text: "Demo çalışma alanı oluşturuldu. Kartları sürükle-bırak ile sıralayabilirsiniz." }],
      links: [],
      images: []
    }
  ];

  let config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  let notes = [{
    id: "hos-geldiniz",
    title: "Çalışma Notlarım",
    category: "Genel",
    pinned: true,
    content: "<h2>Genel Not Alanı</h2><p>Bu alan Jira kartlarından bağımsız toplantı notları, teknik tasarım taslakları ve kişisel dokümanlar için kullanılabilir.</p><h3>Demo Özellikleri</h3><ul><li>Başlık hiyerarşisi</li><li>Zengin metin düzenleme</li><li>Görsel yerleşimleri</li><li>Yerel notlar</li></ul>",
    updated_at: "2026-12-19"
  }];
  let boards = [{
    id: "genel-tahta",
    title: "Fikir & Akış Tahtası",
    updated_at: "2026-12-19",
    viewport: { x: 0, y: 0, zoom: 1 },
    elements: [
      { id: "el-welcome", type: "sticky", x: 120, y: 110, w: 230, h: 130, fill: "#fef9c3", stroke: "#eab308", strokeWidth: 1.5, text: "Serbest Whiteboard\n\nŞekil, ok ve not ekleyin" },
      { id: "el-process", type: "rect", x: 430, y: 130, w: 190, h: 85, fill: "#e8f0fe", stroke: "#1a73e8", strokeWidth: 2, text: "Jira Kartı / Süreç" },
      { id: "el-arrow", type: "arrow", x: 355, y: 172, x2: 424, y2: 172, stroke: "#44546f", strokeWidth: 2 }
    ]
  }];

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

  function response(payload, status = 200) {
    return Promise.resolve(new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" }
    }));
  }

  window.fetch = (function (originalFetch) {
    return function demoFetch(input, options = {}) {
      let url = typeof input === "string" ? input : input.url;
      const method = (options.method || "GET").toUpperCase();
      let body = {};
      try { body = options.body ? (typeof options.body === "string" ? JSON.parse(options.body) : options.body) : {}; } catch (_) {}
      const pathname = (() => { try { return new URL(url, window.location.href).pathname; } catch (_) { return url; } })();
      if (!pathname.startsWith("/api/") && !pathname.includes("/api/")) return originalFetch(input, options);

      if (pathname.endsWith("/api/health")) return response({ ok: true, api_version: 2, mode: "demo" });
      if (pathname.endsWith("/api/config")) {
        if (method === "PUT") {
          deepMerge(config, body);
          if (Object.prototype.hasOwnProperty.call(body, "saved_filters")) config.saved_filters = body.saved_filters;
          return response(config);
        }
        return response(config);
      }
      if (pathname.endsWith("/api/tasks/reorder") && method === "POST") {
        const ranks = new Map((body.order || []).map((key, index) => [key, index]));
        tasks.sort((a, b) => (ranks.get(a.key) ?? 999) - (ranks.get(b.key) ?? 999));
        tasks.forEach((task, index) => { task.order = index; });
        return response({ tasks });
      }
      if (pathname.endsWith("/api/tasks") && method === "GET") return response({ tasks });
      if (pathname.endsWith("/api/tasks") && method === "POST") {
        const now = new Date();
        const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
        const key = `LOCAL-${tasks.length + 1}`;
        const task = {
          key, summary: body.summary || "Yeni Kart", description: body.description || "", notes: "", updates: [],
          status: body.status || "To Do", status_category: body.status_category || "new",
          priority: body.priority || "Medium", issue_type: body.issue_type || "Task",
          assignee: body.assignee || "Arif", reporter: "Lokal", sprint: body.sprint || "Kişisel",
          labels: body.labels ? body.labels.split(",").map(v => v.trim()).filter(Boolean) : [],
          source: "local", jira_url: "", is_demo: true, order: tasks.length, updated_at: stamp, links: [], images: []
        };
        tasks.unshift(task);
        return response({ task });
      }
      if (pathname.includes("/api/tasks/")) {
        const parts = pathname.split("/api/tasks/");
        const rest = decodeURIComponent(parts[1] || "");
        const key = rest.split("/")[0];
        const index = tasks.findIndex(task => task.key === key);
        if (method === "PUT") {
          if (index >= 0) Object.assign(tasks[index], body);
          return response({ task: tasks[index] });
        }
        if (method === "DELETE") {
          if (index >= 0) tasks.splice(index, 1);
          return response({ ok: true });
        }
        if (method === "GET" && index >= 0) return response({ task: tasks[index] });
      }
      if (pathname.endsWith("/api/filters") && method === "POST") {
        const item = { id: `flt_${Date.now()}`, name: body.name || "Yeni filtre", filters: body.filters || {} };
        config.saved_filters.unshift(item);
        return response({ filter: item, filters: config.saved_filters });
      }
      if (pathname.includes("/api/filters/")) {
        const id = decodeURIComponent(pathname.split("/api/filters/")[1]);
        if (method === "DELETE") config.saved_filters = config.saved_filters.filter(f => f.id !== id);
        if (method === "PUT") {
          const item = config.saved_filters.find(f => f.id === id);
          if (item) Object.assign(item, body);
        }
        return response({ filters: config.saved_filters });
      }
      if (pathname.endsWith("/api/notes") && method === "GET") return response({ notes });
      if (pathname.endsWith("/api/notes") && method === "POST") {
        const note = { id: `not-${Date.now()}`, title: body.title || "Yeni Not", category: body.category || "Genel", pinned: false, content: "", updated_at: "2026-12-19" };
        notes.unshift(note);
        return response({ note });
      }
      if (pathname.includes("/api/notes/")) {
        const id = decodeURIComponent(pathname.split("/api/notes/")[1].split("/")[0]);
        const index = notes.findIndex(note => note.id === id);
        if (method === "PUT" && index >= 0) { Object.assign(notes[index], body); return response({ note: notes[index] }); }
        if (method === "DELETE" && index >= 0) { notes.splice(index, 1); return response({ ok: true }); }
      }
      if (pathname.endsWith("/api/boards") && method === "GET") return response({ boards: boards.map(b => ({ id: b.id, title: b.title, updated_at: b.updated_at, element_count: b.elements.length })) });
      if (pathname.endsWith("/api/boards") && method === "POST") {
        const board = { id: `tahta-${Date.now()}`, title: body.title || "Yeni Tahta", updated_at: "2026-12-19", viewport: { x: 0, y: 0, zoom: 1 }, elements: [] };
        boards.unshift(board);
        return response({ board });
      }
      if (pathname.includes("/api/boards/")) {
        const id = decodeURIComponent(pathname.split("/api/boards/")[1].split("/")[0]);
        const index = boards.findIndex(board => board.id === id);
        if (method === "GET" && index >= 0) return response({ board: boards[index] });
        if (method === "PUT" && index >= 0) { Object.assign(boards[index], body); boards[index].updated_at = "2026-12-19"; return response({ board: boards[index] }); }
        if (method === "DELETE" && index >= 0) { boards.splice(index, 1); return response({ ok: true }); }
      }
      if (pathname.endsWith("/api/links/resolve") && method === "POST") {
        return response({ url: body.url || "", title: "Örnek Bağlantı", service: "web", service_label: "Web", host: "example.com", fetched: false });
      }
      if (pathname.endsWith("/api/jira/test") || pathname.endsWith("/api/jira/sync")) {
        if (pathname.endsWith("/api/jira/sync")) return response({ tasks, synced: tasks.length });
        return response({ ok: true, message: "Demo modunda Jira bağlantısı gerekli değil." });
      }
      if (pathname.endsWith("/api/open-folder") || pathname.endsWith("/api/pick-folder")) {
        return response({ ok: true, path: "Demo çalışma alanı" });
      }
      if (pathname.endsWith("/api/demo/seed") || pathname.endsWith("/api/demo/clear")) {
        if (pathname.endsWith("/api/demo/clear")) tasks = tasks.filter(task => !task.is_demo);
        return response({ ok: true, tasks });
      }
      if (pathname.includes("/images")) return response({ ok: true, task: tasks[0] || null, image: { filename: "demo-gorsel.png", url: "" } });
      return response({ ok: true });
    };
  })(window.fetch.bind(window));
})();
