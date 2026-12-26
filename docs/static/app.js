/* JiraNote — Unified Application Controller (Cards + Saved Filters + Rich Notes + Whiteboard) */

(function () {
  "use strict";

  const { renderMarkdown, escapeHtml } = window.JiraNoteMD;
  const RichEditor = window.JiraNoteRichEditor;
  const Whiteboard = window.JiraNoteWhiteboard;

  const PRIORITY_WEIGHT = {
    highest: 1, critical: 1, blocker: 1,
    high: 2, medium: 3, normal: 3,
    low: 4, lowest: 5, trivial: 5,
  };

  const DEFAULT_FILTERS = [
    { id: "def_all", name: "Tüm kartlar", predicate: () => true, filters: {} },
    {
      id: "def_inprog",
      name: "Devam edenler",
      predicate: (t) => t.status_category === "indeterminate",
      filters: { status_category: "indeterminate" },
    },
    {
      id: "def_todo",
      name: "Yapılacaklar",
      predicate: (t) => t.status_category === "new",
      filters: { status_category: "new" },
    },
    {
      id: "def_high",
      name: "Yüksek öncelik",
      predicate: (t) => ["highest", "high", "critical", "blocker"].includes((t.priority || "").toLowerCase()),
      filters: { priority_high: true },
    },
    {
      id: "def_jira",
      name: "Sadece Jira",
      predicate: (t) => t.source === "jira",
      filters: { source: "jira" },
    },
    {
      id: "def_local",
      name: "Sadece lokal",
      predicate: (t) => t.source === "local",
      filters: { source: "local" },
    },
  ];

  const DEFAULT_STATUS_LIST = [
    { name: "To Do", category: "new" },
    { name: "In Progress", category: "indeterminate" },
    { name: "In Review", category: "indeterminate" },
    { name: "Blocked", category: "indeterminate" },
    { name: "Done", category: "done" },
  ];

  const state = {
    activeView: "cards", // "cards" | "notes" | "whiteboard"
    config: null,
    tasks: [],
    statuses: [...DEFAULT_STATUS_LIST],
    draftStatuses: [],
    savedFilters: [],
    activeNavFilterId: "def_all",
    activeNavFilterLabel: "Tüm kartlar",
    selectedKey: null,
    cardLayout: "list",
    filters: {
      search: "",
      status: "",
      status_category: "",
      priority: "",
      priority_high: false,
      assignee: "",
      sprint: "",
      label: "",
      source: "",
      sort: "custom",
    },
    descEditing: false,
    descUnfolded: false,
    linksUnfolded: false,
    notesUnfolded: false,
    expandedPane: null,
    collapsedPanes: {},
    metaDrawerOpen: false,
    linkFormOpen: false,
    linkAutoSuggested: false,
    taskNoteTab: "editor", // "editor" | "media"
    updatesShowAllContent: false,
    expandedUpdateIdx: new Set(),
    draggedKey: null,
    pendingUpload: null, // { context: "task"|"note"|"board", dataBase64, mimeType, originalFilename, size, ext }
    saveTimer: null,
    dirtyFields: {},

    // General Notes
    generalNotes: [],
    selectedNoteId: null,
    noteSearch: "",
    noteSaveTimer: null,
    noteDirty: {},

    // Whiteboards
    boards: [],
    activeBoard: null,
    boardSaveTimer: null,
    boardDirty: {},
    boardDirtyId: null,
  };

  let taskRichEditor = null;
  let generalRichEditor = null;
  let whiteboard = null;

  const $ = (id) => document.getElementById(id);

  // ---------- API & Toast ----------
  async function api(url, options = {}) {
    const opts = { headers: { "Content-Type": "application/json" }, ...options };
    if (opts.body && typeof opts.body !== "string") opts.body = JSON.stringify(opts.body);
    const resp = await fetch(url, opts);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err = new Error(data.error || `HTTP ${resp.status}`);
      err.status = resp.status;
      err.code = data.code || "";
      throw err;
    }
    return data;
  }

  function showToast(message, type = "info", duration = 3000) {
    const container = $("toastContainer");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.18s";
      setTimeout(() => el.remove(), 200);
    }, duration);
  }

  // ---------- Helpers ----------
  function sanitizePreviewStem(raw) {
    const trMap = {
      ç: "c", Ç: "c", ğ: "g", Ğ: "g", ı: "i", İ: "i",
      ö: "o", Ö: "o", ş: "s", Ş: "s", ü: "u", Ü: "u",
    };
    let s = String(raw || "").trim().replace(/\.(png|jpe?g|webp|gif|svg)$/i, "");
    s = s.replace(/[çÇğĞıİöÖşŞüÜ]/g, (c) => trMap[c] || c).toLowerCase();
    s = s.replace(/[^a-z0-9_-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-_]+|[-_]+$/g, "");
    return s;
  }

  function inferExtFromFile(filename, mimeType) {
    const m = String(filename || "").toLowerCase().match(/\.(png|jpe?g|webp|gif|svg)$/);
    if (m) return "." + (m[1] === "jpeg" ? "jpg" : m[1]);
    const map = {
      "image/png": ".png",
      "image/jpeg": ".jpg",
      "image/webp": ".webp",
      "image/gif": ".gif",
      "image/svg+xml": ".svg",
    };
    return map[(mimeType || "").toLowerCase()] || ".png";
  }

  function formatBytes(bytes) {
    if (!bytes) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function stripHtml(raw) {
    return String(raw || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }

  function nowDisplayTime() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function selectedTask() {
    return state.tasks.find((t) => t.key === state.selectedKey) || null;
  }

  function selectedGeneralNote() {
    return state.generalNotes.find((n) => n.id === state.selectedNoteId) || null;
  }

  // ---------- Theme & Layout ----------
  function applyTheme(theme) {
    const t = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", t);
    $("iconSun").style.display = t === "dark" ? "none" : "block";
    $("iconMoon").style.display = t === "dark" ? "block" : "none";
    if (whiteboard) whiteboard.render();
  }

  function applyCardLayout(layout) {
    const mode = layout === "grid" ? "grid" : "list";
    state.cardLayout = mode;
    const list = $("cardList");
    list.classList.toggle("layout-list", mode === "list");
    list.classList.toggle("layout-grid", mode === "grid");
    $("iconGrid").style.display = mode === "list" ? "block" : "none";
    $("iconList").style.display = mode === "grid" ? "block" : "none";
  }

  function applyLeftPaneWidth(px) {
    const clamped = Math.max(240, Math.min(Math.round(window.innerWidth * 0.55), Number(px) || 310));
    $("leftPane").style.width = `${clamped}px`;
  }

  function applySideColWidth(px) {
    const clamped = Math.max(240, Math.min(460, Number(px) || 295));
    $("sideCol").style.width = `${clamped}px`;
  }

  async function saveUiPref(patch) {
    try {
      state.config = await api("/api/config", { method: "PUT", body: { ui: patch } });
    } catch {
      // non-critical
    }
  }

  // ---------- View Switching (Cards / General Notes / Whiteboard) ----------
  async function switchView(viewName) {
    if (state.saveTimer) await flushPendingSave();
    if (state.noteSaveTimer) await flushGeneralNoteSave();
    if (state.boardSaveTimer) await flushBoardSave();
    if (taskRichEditor) taskRichEditor.hideImageBar();
    if (generalRichEditor) generalRichEditor.hideImageBar();

    state.activeView = viewName;
    $("viewCards").style.display = viewName === "cards" ? "flex" : "none";
    $("viewNotes").style.display = viewName === "notes" ? "flex" : "none";
    $("viewWhiteboard").style.display = viewName === "whiteboard" ? "flex" : "none";
    $("topbarSearchWrap").style.visibility = viewName === "cards" ? "visible" : "hidden";

    document.querySelectorAll(".nav-item[data-view]").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === viewName);
    });

    if (viewName === "notes") {
      await loadGeneralNotes();
    } else if (viewName === "whiteboard") {
      if (whiteboard) whiteboard.resize();
      await loadBoards();
      requestAnimationFrame(() => whiteboard && whiteboard.resize());
    }
  }

  // ---------- Sidebar Saved, Favorite & Default Filters ----------
  function resetFilterCriteria() {
    state.filters = {
      search: "",
      status: "",
      status_category: "",
      priority: "",
      priority_high: false,
      assignee: "",
      sprint: "",
      label: "",
      source: "",
      sort: state.filters.sort || "custom",
    };
    ["filterSearch", "filterStatus", "filterPriority", "filterAssignee", "filterSprint", "filterLabel", "filterSource"].forEach(
      (id) => ($(id).value = "")
    );
  }

  function applyDefaultFilter(def) {
    resetFilterCriteria();
    Object.assign(state.filters, def.filters || {});
    if (state.filters.source) $("filterSource").value = state.filters.source;
    state.activeNavFilterId = def.id;
    state.activeNavFilterLabel = def.name;
    if (state.activeView !== "cards") switchView("cards");
    renderSidebarFilters();
    renderCardList();
  }

  function applySavedFilter(flt) {
    resetFilterCriteria();
    Object.assign(state.filters, flt.filters || {});
    $("filterSearch").value = state.filters.search || "";
    $("filterStatus").value = state.filters.status || "";
    $("filterPriority").value = state.filters.priority || "";
    $("filterAssignee").value = state.filters.assignee || "";
    $("filterSprint").value = state.filters.sprint || "";
    $("filterLabel").value = state.filters.label || "";
    $("filterSource").value = state.filters.source || "";
    $("sortMode").value = state.filters.sort || "custom";

    state.activeNavFilterId = flt.id;
    state.activeNavFilterLabel = flt.name;
    if (state.activeView !== "cards") switchView("cards");
    renderSidebarFilters();
    renderCardList();

    if (flt.jql) {
      showToast(`'${flt.name}' uygulandı. JQL senkronize etmek için sağ üstteki yenile ikonunu kullanabilirsiniz.`);
    }
  }

  function renderSidebarFilters() {
    // 1. Default Filters
    const defList = $("navDefaultFiltersList");
    defList.innerHTML = "";
    DEFAULT_FILTERS.forEach((def) => {
      const count = state.tasks.filter(def.predicate).length;
      const row = document.createElement("div");
      row.className = `filter-nav-row${state.activeNavFilterId === def.id ? " active" : ""}`;
      row.innerHTML = `
        <button class="filter-nav-btn">
          <span class="filter-nav-name">${escapeHtml(def.name)}</span>
          <span class="filter-nav-count">${count}</span>
        </button>
      `;
      row.querySelector("button").addEventListener("click", () => applyDefaultFilter(def));
      defList.appendChild(row);
    });

    // 2. Favorite Filters
    const favs = state.savedFilters.filter((f) => f.favorite);
    const favSec = $("navFavFiltersSection");
    const favList = $("navFavFiltersList");
    favSec.style.display = favs.length ? "flex" : "none";
    favList.innerHTML = "";
    favs.forEach((flt) => favList.appendChild(buildSavedFilterRow(flt)));

    // 3. All Saved Filters
    const savedList = $("navSavedFiltersList");
    savedList.innerHTML = "";
    if (!state.savedFilters.length) {
      savedList.innerHTML = `<div class="nav-empty-hint">Henüz kayıtlı filtre yok.</div>`;
    } else {
      state.savedFilters.forEach((flt) => savedList.appendChild(buildSavedFilterRow(flt)));
    }
  }

  function buildSavedFilterRow(flt) {
    const row = document.createElement("div");
    row.className = `filter-nav-row${state.activeNavFilterId === flt.id ? " active" : ""}`;
    row.innerHTML = `
      <button class="filter-nav-btn" title="${escapeHtml(flt.jql || flt.name)}">
        <span class="filter-nav-name">${escapeHtml(flt.name)}</span>
      </button>
      <button class="filter-nav-act ${flt.favorite ? "starred" : ""}" data-act="star" title="Favorilere ekle / çıkar">${
      flt.favorite ? "★" : "☆"
    }</button>
      <button class="filter-nav-act del" data-act="del" title="Filtreyi sil">✕</button>
    `;
    row.querySelector(".filter-nav-btn").addEventListener("click", () => applySavedFilter(flt));
    row.querySelector('[data-act="star"]').addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        const res = await api(`/api/filters/${encodeURIComponent(flt.id)}`, {
          method: "PUT",
          body: { favorite: !flt.favorite },
        });
        state.savedFilters = res.filters || state.savedFilters;
        renderSidebarFilters();
      } catch (err) {
        showToast(err.message, "err");
      }
    });
    row.querySelector('[data-act="del"]').addEventListener("click", async (e) => {
      e.stopPropagation();
      if (!confirm(`'${flt.name}' filtresi silinsin mi?`)) return;
      try {
        const res = await api(`/api/filters/${encodeURIComponent(flt.id)}`, { method: "DELETE" });
        state.savedFilters = res.filters || [];
        if (state.activeNavFilterId === flt.id) {
          applyDefaultFilter(DEFAULT_FILTERS[0]);
        } else {
          renderSidebarFilters();
        }
        showToast("Filtre silindi.");
      } catch (err) {
        showToast(err.message, "err");
      }
    });
    return row;
  }

  function openSaveFilterModal() {
    closePopovers();
    $("saveFilterName").value = "";
    $("saveFilterJql").value = "";
    $("saveFilterFavorite").checked = true;
    const f = state.filters;
    const parts = [];
    if (f.search) parts.push(`Arama: "${f.search}"`);
    if (f.status) parts.push(`Durum: ${f.status}`);
    if (f.priority) parts.push(`Öncelik: ${f.priority}`);
    if (f.assignee) parts.push(`Atanan: ${f.assignee}`);
    if (f.sprint) parts.push(`Sprint: ${f.sprint}`);
    if (f.label) parts.push(`Etiket: ${f.label}`);
    if (f.source) parts.push(`Kaynak: ${f.source}`);
    $("saveFilterSummary").textContent = parts.length
      ? `Kaydedilecek kriterler: ${parts.join(" · ")}`
      : "Şu an özel filtre seçili değil — tüm kartlar veya JQL olarak kaydedebilirsiniz.";
    openModal("modalSaveFilter");
    setTimeout(() => $("saveFilterName").focus(), 40);
  }

  async function submitSaveFilter(e) {
    e.preventDefault();
    const name = $("saveFilterName").value.trim();
    if (!name) return;
    try {
      const res = await api("/api/filters", {
        method: "POST",
        body: {
          name,
          favorite: $("saveFilterFavorite").checked,
          jql: $("saveFilterJql").value.trim(),
          filters: { ...state.filters },
        },
      });
      state.savedFilters = res.filters || [];
      state.activeNavFilterId = res.filter.id;
      state.activeNavFilterLabel = res.filter.name;
      closeModal("modalSaveFilter");
      renderSidebarFilters();
      renderCardList();
      showToast(`Filtre kaydedildi: ${name}`);
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  // ---------- Dynamic Filter Dropdowns & Filtering ----------
  function populateSelect(selectEl, entries) {
    const prev = selectEl.value;
    selectEl.innerHTML = `<option value="">Tümü</option>`;
    entries.forEach(([val, count]) => {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = `${val} (${count})`;
      selectEl.appendChild(opt);
    });
    selectEl.value = [...selectEl.options].some((o) => o.value === prev) ? prev : "";
  }

  function countValues(extractor) {
    const m = new Map();
    state.tasks.forEach((t) => {
      extractor(t).forEach((v) => {
        const clean = String(v || "").trim();
        if (clean) m.set(clean, (m.get(clean) || 0) + 1);
      });
    });
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], "tr"));
  }

  function refreshFilterOptions() {
    populateSelect($("filterStatus"), countValues((t) => [t.status]));
    populateSelect($("filterPriority"), countValues((t) => [t.priority]));
    populateSelect($("filterAssignee"), countValues((t) => [t.assignee]));
    populateSelect($("filterSprint"), countValues((t) => [t.sprint]));
    populateSelect($("filterLabel"), countValues((t) => t.labels || []));
    renderSidebarFilters();
  }

  function hasManualFilters() {
    const f = state.filters;
    return Boolean(f.status || f.priority || f.assignee || f.sprint || f.label || f.source || f.status_category || f.priority_high);
  }

  function renderActiveFilterChips() {
    const f = state.filters;
    const row = $("activeFiltersRow");
    const items = [];
    if (f.status) items.push(["Durum: " + f.status, "status"]);
    if (f.priority) items.push(["Öncelik: " + f.priority, "priority"]);
    if (f.assignee) items.push(["Atanan: " + f.assignee, "assignee"]);
    if (f.sprint) items.push(["Sprint: " + f.sprint, "sprint"]);
    if (f.label) items.push(["Etiket: " + f.label, "label"]);
    if (f.source) items.push([f.source === "jira" ? "Jira" : "Lokal", "source"]);

    $("activeFilterDot").style.display = hasManualFilters() ? "inline-block" : "none";
    $("btnClearFilters").style.display = hasManualFilters() || f.search ? "inline-block" : "none";
    $("activeFilterBanner").textContent = state.activeNavFilterLabel || "Kartlar";

    if (!items.length) {
      row.style.display = "none";
      row.innerHTML = "";
      return;
    }

    row.style.display = "flex";
    row.innerHTML = "";
    items.forEach(([text, key]) => {
      const chip = document.createElement("span");
      chip.className = "active-chip";
      chip.innerHTML = `<span>${escapeHtml(text)}</span><button title="Kaldır">✕</button>`;
      chip.querySelector("button").addEventListener("click", () => {
        state.filters[key] = "";
        const sid = {
          status: "filterStatus", priority: "filterPriority", assignee: "filterAssignee",
          sprint: "filterSprint", label: "filterLabel", source: "filterSource",
        }[key];
        if (sid) $(sid).value = "";
        renderCardList();
      });
      row.appendChild(chip);
    });
  }

  function getFilteredTasks() {
    const f = state.filters;
    const q = f.search.trim().toLowerCase();

    let list = state.tasks.filter((t) => {
      if (f.status && t.status !== f.status) return false;
      if (f.status_category && t.status_category !== f.status_category) return false;
      if (f.priority && t.priority !== f.priority) return false;
      if (f.priority_high && !["highest", "high", "critical", "blocker"].includes((t.priority || "").toLowerCase())) return false;
      if (f.assignee && t.assignee !== f.assignee) return false;
      if (f.sprint && t.sprint !== f.sprint) return false;
      if (f.label && !(t.labels || []).includes(f.label)) return false;
      if (f.source && t.source !== f.source) return false;

      if (q) {
        const hay = [
          t.key, t.summary, t.status, t.assignee, t.sprint,
          (t.labels || []).join(" "), stripHtml(t.description), stripHtml(t.notes),
          (t.updates || []).map((u) => `${u.title || ""} ${u.text || ""}`).join(" "),
        ].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (f.sort === "priority") {
      list = [...list].sort((a, b) => {
        const wa = PRIORITY_WEIGHT[(a.priority || "").toLowerCase()] || 3;
        const wb = PRIORITY_WEIGHT[(b.priority || "").toLowerCase()] || 3;
        return wa !== wb ? wa - wb : (a.order || 0) - (b.order || 0);
      });
    } else if (f.sort === "updated") {
      list = [...list].sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
    } else if (f.sort === "key") {
      list = [...list].sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
    } else {
      list = [...list].sort((a, b) => (a.order || 0) - (b.order || 0));
    }
    return list;
  }

  // ---------- Card List ----------
  function renderCardList() {
    renderActiveFilterChips();
    const container = $("cardList");
    const visible = getFilteredTasks();
    const canReorder = state.filters.sort === "custom";

    $("filterCount").textContent =
      visible.length === state.tasks.length ? `${state.tasks.length}` : `${visible.length}/${state.tasks.length}`;

    if (!visible.length) {
      container.innerHTML = `<div class="empty-list-msg">${
        state.tasks.length ? "Eşleşen kart bulunamadı." : "Henüz kart yok."
      }</div>`;
      return;
    }

    // Compute global 1-indexed work-queue rank for every card
    const sortedAll = [...state.tasks].sort((a, b) => (a.order || 0) - (b.order || 0));
    const rankMap = new Map(sortedAll.map((t, i) => [t.key, i + 1]));

    container.innerHTML = "";
    visible.forEach((task) => {
      const card = document.createElement("article");
      const catClass = `cat-${task.status_category || "new"}`;
      card.className = `task-card${task.key === state.selectedKey ? " selected" : ""}`;
      card.dataset.key = task.key;
      card.draggable = canReorder;

      const prioLow = (task.priority || "").toLowerCase();
      let prioDot = "";
      if (prioLow.includes("highest") || prioLow.includes("high") || prioLow.includes("critical")) {
        prioDot = `<span class="prio-indicator high" title="Öncelik: ${escapeHtml(task.priority)}"></span>`;
      } else if (prioLow.includes("medium")) {
        prioDot = `<span class="prio-indicator medium" title="Öncelik: ${escapeHtml(task.priority)}"></span>`;
      }

      const rank = rankMap.get(task.key) || 1;
      const counts = [];
      if ((task.updates || []).length) counts.push(`${task.updates.length} günc.`);
      if ((task.images || []).length) counts.push(`${task.images.length} medya`);
      const footRight = counts.join(" · ");

      card.innerHTML = `
        <div class="card-head">
          <div class="card-key-line">
            ${canReorder ? '<span class="card-drag-grip" title="Sürükleyerek iş sırasını değiştir">⋮⋮</span>' : ""}
            <span class="card-rank" title="İş sırası: ${rank}">${rank}</span>
            ${prioDot}
            <span class="card-key">${escapeHtml(task.key)}</span>
          </div>
          <span class="card-status ${catClass}">${escapeHtml(task.status || "To Do")}</span>
        </div>
        <div class="card-title">${escapeHtml(task.summary || "Başlıksız görev")}</div>
        ${
          footRight
            ? `<div class="card-foot">
                 <span class="card-foot-left"></span>
                 <span class="card-foot-right">${escapeHtml(footRight)}</span>
               </div>`
            : ""
        }
      `;

      card.addEventListener("click", () => selectTask(task.key));

      if (canReorder) {
        card.addEventListener("dragstart", (e) => {
          state.draggedKey = task.key;
          card.classList.add("dragging");
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", task.key);
        });
        card.addEventListener("dragend", () => {
          state.draggedKey = null;
          card.classList.remove("dragging");
          container.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
        });
        card.addEventListener("dragover", (e) => {
          if (!state.draggedKey || state.draggedKey === task.key) return;
          e.preventDefault();
          card.classList.add("drag-over");
        });
        card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
        card.addEventListener("drop", (e) => {
          e.preventDefault();
          card.classList.remove("drag-over");
          const fromKey = state.draggedKey || e.dataTransfer.getData("text/plain");
          if (fromKey && fromKey !== task.key) reorderDrop(fromKey, task.key);
        });
      }

      container.appendChild(card);
    });
  }

  async function reorderDrop(fromKey, toKey) {
    const ordered = state.tasks.map((t) => t.key);
    const fromIdx = ordered.indexOf(fromKey);
    const toIdx = ordered.indexOf(toKey);
    if (fromIdx === -1 || toIdx === -1) return;
    ordered.splice(fromIdx, 1);
    ordered.splice(toIdx, 0, fromKey);
    try {
      const res = await api("/api/tasks/reorder", { method: "POST", body: { order: ordered } });
      state.tasks = res.tasks || state.tasks;
      renderCardList();
    } catch (err) {
      showToast(`Sıralama kaydedilemedi: ${err.message}`, "err");
    }
  }

  // ---------- Fit-to-Screen Expand & Collapse Panes ----------
  function applyPaneStates() {
    const grid = $("detailGrid");
    if (!grid) return;
    const panes = grid.querySelectorAll(".fit-pane[data-pane]");
    grid.querySelectorAll(".detail-col").forEach((c) => c.classList.remove("contains-expanded"));
    const exp = state.expandedPane;
    grid.classList.toggle("has-expanded", Boolean(exp));

    panes.forEach((p) => {
      const name = p.dataset.pane;
      const isExp = exp === name;
      const isCollapsed = !isExp && Boolean(state.collapsedPanes[name]);
      p.classList.toggle("expanded", isExp);
      p.classList.toggle("collapsed", isCollapsed);
      if (isExp && p.parentElement) p.parentElement.classList.add("contains-expanded");
    });

    const ds = $("descSplitter");
    if (ds) ds.style.display = state.collapsedPanes.desc || exp ? "none" : "";
    requestAnimationFrame(updateFadeMasks);
  }

  function toggleExpandPane(name) {
    if (state.expandedPane === name) {
      state.expandedPane = null;
    } else {
      state.expandedPane = name;
      state.collapsedPanes[name] = false;
    }
    applyPaneStates();
  }

  function toggleCollapsePane(name) {
    if (state.expandedPane === name) state.expandedPane = null;
    if (name === "desc") state.descUnfolded = false;
    if (name === "links") state.linksUnfolded = false;
    if (name === "notes") state.notesUnfolded = false;
    if (state.notesUnfolded && (name === "desc" || name === "links")) {
      state.notesUnfolded = false;
      state.collapsedPanes[name] = false;
      applyPaneStates();
      return;
    }
    state.collapsedPanes[name] = !state.collapsedPanes[name];
    applyPaneStates();
  }

  // ---------- Task Selection & Detail ----------
  async function selectTask(key) {
    if (state.saveTimer) await flushPendingSave();
    state.selectedKey = key;
    state.descEditing = false;
    state.descUnfolded = false;
    state.linksUnfolded = false;
    state.notesUnfolded = false;
    state.expandedPane = null;
    state.collapsedPanes = {};
    state.metaDrawerOpen = false;
    state.linkFormOpen = false;
    state.expandedUpdateIdx.clear();
    renderCardList();
    renderDetail();
  }

  function syncStatusInputs() {
    const list = state.statuses && state.statuses.length ? state.statuses : DEFAULT_STATUS_LIST;

    // 1. New task status select & Metadata drawer status select
    ["newTaskStatus", "metaStatus"].forEach((selId) => {
      const sel = $(selId);
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = "";
      list.forEach((st) => {
        const opt = document.createElement("option");
        opt.value = st.name;
        opt.textContent = st.name;
        sel.appendChild(opt);
      });
      if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
    });

    // 2. Quick status dropdown on card header
    const qm = $("statusQuickMenu");
    if (qm) {
      qm.innerHTML = "";
      list.forEach((st) => {
        const btn = document.createElement("button");
        btn.className = "menu-item status-quick-item";
        btn.innerHTML = `<span class="status-dot-sm cat-${escapeHtml(st.category)}"></span><span>${escapeHtml(st.name)}</span>`;
        btn.addEventListener("click", () => {
          closePopovers();
          queueTaskSave({ status: st.name, status_category: st.category }, true);
        });
        qm.appendChild(btn);
      });
    }
  }

  async function persistDraftStatuses(showConfirmToast = true) {
    const cleaned = state.draftStatuses
      .map((s) => ({ name: String(s.name || "").trim(), category: s.category || "new" }))
      .filter((s) => s.name);
    if (!cleaned.length) {
      showToast("En az bir durum gerekli.", "err");
      return false;
    }
    try {
      const cfg = await api("/api/config", { method: "PUT", body: { statuses: cleaned } });
      if (!Array.isArray(cfg.statuses)) {
        showToast("Sunucu eski sürümde çalışıyor — lütfen ./start.sh veya Baslat.command ile yeniden başlatın.", "err", 7000);
        return false;
      }
      state.config = cfg;
      state.statuses = cfg.statuses;
      state.draftStatuses = JSON.parse(JSON.stringify(state.statuses));
      syncStatusInputs();
      renderSettingsStatuses();
      if (selectedTask()) {
        $("metaStatus").value = ensureOption($("metaStatus"), selectedTask().status || "To Do");
      }
      if (showConfirmToast) showToast("Durum seçenekleri kaydedildi.");
      return true;
    } catch (err) {
      showToast(err.message, "err");
      return false;
    }
  }

  function renderSettingsStatuses() {
    const box = $("cfgStatusesList");
    if (!box) return;
    box.innerHTML = "";
    state.draftStatuses.forEach((st, idx) => {
      const row = document.createElement("div");
      row.className = "status-manage-row";
      row.innerHTML = `
        <span class="status-dot-sm cat-${escapeHtml(st.category)}"></span>
        <input type="text" class="st-name-inp" value="${escapeHtml(st.name)}" />
        <select class="st-cat-sel">
          <option value="new" ${st.category === "new" ? "selected" : ""}>Yapılacak (Gri)</option>
          <option value="indeterminate" ${st.category === "indeterminate" ? "selected" : ""}>Devam Ediyor (Mavi)</option>
          <option value="done" ${st.category === "done" ? "selected" : ""}>Tamamlandı (Yeşil)</option>
        </select>
        <div class="st-row-acts">
          <button type="button" class="icon-btn-sm" data-move="-1" title="Yukarı" ${idx === 0 ? "disabled" : ""}>▲</button>
          <button type="button" class="icon-btn-sm" data-move="1" title="Aşağı" ${idx === state.draftStatuses.length - 1 ? "disabled" : ""}>▼</button>
          <button type="button" class="icon-btn-sm danger-txt" data-del="1" title="Sil">✕</button>
        </div>
      `;
      row.querySelector(".st-name-inp").addEventListener("input", (e) => {
        state.draftStatuses[idx].name = e.target.value;
      });
      row.querySelector(".st-name-inp").addEventListener("change", () => {
        persistDraftStatuses(false);
      });
      row.querySelector(".st-cat-sel").addEventListener("change", (e) => {
        state.draftStatuses[idx].category = e.target.value;
        row.querySelector(".status-dot-sm").className = `status-dot-sm cat-${e.target.value}`;
        persistDraftStatuses(false);
      });
      row.querySelectorAll("[data-move]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const d = Number(btn.dataset.move);
          const targetIdx = idx + d;
          if (targetIdx < 0 || targetIdx >= state.draftStatuses.length) return;
          const [moved] = state.draftStatuses.splice(idx, 1);
          state.draftStatuses.splice(targetIdx, 0, moved);
          renderSettingsStatuses();
          persistDraftStatuses(false);
        });
      });
      row.querySelector("[data-del]").addEventListener("click", () => {
        if (state.draftStatuses.length <= 1) {
          showToast("En az bir durum bulunmalıdır.", "err");
          return;
        }
        state.draftStatuses.splice(idx, 1);
        renderSettingsStatuses();
        persistDraftStatuses(false);
      });
      box.appendChild(row);
    });
  }

  function renderDetail() {
    const task = selectedTask();
    if (!task) {
      $("emptyDetail").style.display = "block";
      $("taskDetail").style.display = "none";
      return;
    }
    $("emptyDetail").style.display = "none";
    $("taskDetail").style.display = "flex";

    $("detailKeyBadge").textContent = task.key;
    const sp = $("detailStatusPill");
    sp.textContent = `${task.status || "To Do"} ▾`;
    sp.className = `doc-status-pill cat-${task.status_category || "new"}`;
    $("detailMetaSummary").textContent = [task.priority, task.assignee, task.sprint].filter(Boolean).join(" · ");
    setSaveBadge("");

    const jiraBtn = $("btnOpenJira");
    if (task.jira_url) {
      jiraBtn.href = task.jira_url;
      jiraBtn.style.display = "inline-flex";
    } else {
      jiraBtn.style.display = "none";
    }

    $("detailSummaryInput").value = task.summary || "";
    $("talepCollapsedPreview").textContent = task.summary || "Başlıksız talep";
    $("metaEditorDrawer").style.display = state.metaDrawerOpen ? "block" : "none";
    $("metaStatus").value = ensureOption($("metaStatus"), task.status || "To Do");
    $("metaPriority").value = ensureOption($("metaPriority"), task.priority || "Medium");
    $("metaIssueType").value = task.issue_type || "Task";
    $("metaAssignee").value = task.assignee || "";
    $("metaSprint").value = task.sprint || "";
    $("metaLabels").value = (task.labels || []).join(", ");
    $("detailMdPath").textContent = task.md_path || "";

    // Populate metadata work-order selector
    const metaPos = $("metaPosition");
    if (metaPos) {
      const sorted = [...state.tasks].sort((a, b) => (a.order || 0) - (b.order || 0));
      const curRank = Math.max(1, sorted.findIndex((t) => t.key === task.key) + 1);
      metaPos.innerHTML = "";
      sorted.forEach((_, i) => {
        const opt = document.createElement("option");
        opt.value = String(i + 1);
        opt.textContent = `${i + 1}. sıra`;
        metaPos.appendChild(opt);
      });
      metaPos.value = String(curRank);
    }

    renderDescriptionSection(task);
    $("linkForm").style.display = state.linkFormOpen ? "grid" : "none";
    renderLinksSection(task);

    // Rich Notes Editor
    taskRichEditor.setContent(task.notes || "", `/vault-files/${encodeURIComponent(task.key)}`, task.key);
    renderTaskNoteTab();
    renderImagesSection(task);
    renderUpdatesSection(task);
    applyPaneStates();
  }

  function ensureOption(selectEl, value) {
    if (![...selectEl.options].some((o) => o.value === value)) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = value;
      selectEl.appendChild(opt);
    }
    return value;
  }

  function updateFadeMasks() {
    // 1. Talep: "Devamını gör" INSIDE content, "Daha az göster" IN title bar
    const paneDesc = $("paneDesc");
    const descBody = $("descBody");
    const descMask = $("descFadeMask");
    const descLess = $("btnDescShowLess");
    if (paneDesc && descBody && descMask && descLess) {
      const skip = state.descEditing || state.expandedPane === "desc" || state.collapsedPanes.desc || state.notesUnfolded;
      paneDesc.classList.toggle("is-unfolded", Boolean(state.descUnfolded && !skip));
      if (skip) {
        paneDesc.classList.remove("has-fade");
        descMask.style.display = "none";
        descLess.style.display = "none";
      } else if (state.descUnfolded) {
        paneDesc.classList.remove("has-fade");
        descMask.style.display = "none";
        descLess.style.display = "inline-flex";
      } else {
        descLess.style.display = "none";
        const overflows = descBody.scrollHeight > descBody.clientHeight + 8;
        paneDesc.classList.toggle("has-fade", overflows);
        descMask.style.display = overflows ? "flex" : "none";
      }
    }

    // 2. Linkler: "Devamını gör" INSIDE content, "Daha az göster" IN title bar
    const paneLinks = $("paneLinks");
    const linksBody = $("linksBody");
    const linksMask = $("linksFadeMask");
    const linksLess = $("btnLinksShowLess");
    if (paneLinks && linksBody && linksMask && linksLess) {
      const skip = state.expandedPane === "links" || state.collapsedPanes.links || state.linkFormOpen || state.notesUnfolded;
      paneLinks.classList.toggle("is-unfolded", Boolean((state.linksUnfolded || state.linkFormOpen) && state.expandedPane !== "links"));
      if (skip) {
        paneLinks.classList.remove("has-fade");
        linksMask.style.display = "none";
        linksLess.style.display = "none";
      } else if (state.linksUnfolded) {
        paneLinks.classList.remove("has-fade");
        linksMask.style.display = "none";
        linksLess.style.display = "inline-flex";
      } else {
        linksLess.style.display = "none";
        const overflows = linksBody.scrollHeight > linksBody.clientHeight + 6;
        paneLinks.classList.toggle("has-fade", overflows);
        linksMask.style.display = overflows ? "flex" : "none";
      }
    }

    // 3. Notlar: "Devamını gör" INSIDE content, "Daha az göster" IN title bar
    const primaryCol = $("primaryCol");
    const paneNotes = $("paneNotes");
    const notesEd = $("taskNotesEditor");
    const notesMask = $("notesFadeMask");
    const notesLess = $("btnNotesShowLess");
    if (primaryCol && paneNotes && notesEd && notesMask && notesLess) {
      const skip = state.expandedPane === "notes" || state.collapsedPanes.notes || state.taskNoteTab === "media";
      const unfolded = Boolean(state.notesUnfolded && !skip);
      primaryCol.classList.toggle("notes-unfolded", unfolded);
      paneNotes.classList.toggle("is-unfolded", unfolded);
      if (skip) {
        paneNotes.classList.remove("has-fade");
        notesMask.style.display = "none";
        notesLess.style.display = "none";
      } else if (unfolded) {
        paneNotes.classList.remove("has-fade");
        notesMask.style.display = "none";
        notesLess.style.display = "inline-flex";
      } else {
        notesLess.style.display = "none";
        const overflows = notesEd.scrollHeight > notesEd.clientHeight + 8;
        paneNotes.classList.toggle("has-fade", overflows);
        notesMask.style.display = overflows ? "flex" : "none";
      }
    }
  }

  function renderDescriptionSection(task) {
    const preview = $("descPreview");
    const editor = $("descEditor");
    $("btnToggleDescEdit").textContent = state.descEditing ? "Tamam" : "Düzenle";
    if (state.descEditing) {
      preview.style.display = "none";
      editor.style.display = "block";
      editor.value = task.description || "";
    } else {
      editor.style.display = "none";
      preview.style.display = "block";
      preview.innerHTML = renderMarkdown(task.description, {
        taskKey: task.key,
        emptyText: "Talep açıklaması girilmemiş.",
      });
    }
    requestAnimationFrame(updateFadeMasks);
  }

  function renderTaskNoteTab() {
    const isMedia = state.taskNoteTab === "media";
    $("taskNotesEditorWrap").style.display = isMedia ? "none" : "flex";
    $("taskMediaWrap").style.display = isMedia ? "block" : "none";
    $("btnTabTaskNotes").classList.toggle("active", !isMedia);
    $("btnTabTaskMedia").classList.toggle("active", isMedia);
    if (isMedia && taskRichEditor) taskRichEditor.hideImageBar();
    requestAnimationFrame(updateFadeMasks);
  }

  function detectLinkBadge(url) {
    const low = String(url || "").toLowerCase();
    if (low.includes("docs.google.com/spreadsheets")) return { cls: "srv-gsheets", icon: "S", label: "Google Sheets" };
    if (low.includes("docs.google.com/document")) return { cls: "srv-gdocs", icon: "D", label: "Google Docs" };
    if (low.includes("docs.google.com/presentation")) return { cls: "srv-gslides", icon: "P", label: "Google Slides" };
    if (low.includes("docs.google.com/forms")) return { cls: "srv-gforms", icon: "F", label: "Google Forms" };
    if (low.includes("drive.google.com")) return { cls: "srv-gdrive", icon: "▲", label: "Google Drive" };
    if (/\.(xlsx|xls|xlsm|csv)(\?|#|$)/.test(low) || low.includes("sharepoint.com") || low.includes("excel") || low.includes("1drv.ms")) {
      return { cls: "srv-excel", icon: "X", label: "Excel" };
    }
    if (low.includes("figma.com")) return { cls: "srv-figma", icon: "F", label: "Figma" };
    if (low.includes("github.com") || low.includes("gitlab")) return { cls: "srv-git", icon: "G", label: "Git" };
    if (low.includes("/browse/") || low.includes("atlassian.net") || low.includes("jira")) return { cls: "srv-jira", icon: "J", label: "Jira" };
    if (low.includes("confluence") || low.includes("/wiki/")) return { cls: "srv-wiki", icon: "W", label: "Wiki" };
    if (/\.pdf(\?|#|$)/.test(low)) return { cls: "srv-pdf", icon: "P", label: "PDF" };
    return { cls: "srv-web", icon: "↗", label: "Link" };
  }

  function shortDisplayTitle(title, url) {
    const t = String(title || "").trim();
    if (t && !/^https?:\/\//i.test(t)) return t;
    try {
      const u = new URL(url);
      const host = u.hostname.replace(/^www\./, "");
      const seg = u.pathname.split("/").filter(Boolean).pop() || "";
      return seg ? `${host}/${seg.slice(0, 22)}` : host;
    } catch {
      return t || url;
    }
  }

  function renderLinksSection(task) {
    const links = task.links || [];
    $("linksCountBadge").textContent = links.length ? `(${links.length})` : "";
    const list = $("linksList");
    if (!links.length) {
      list.innerHTML = `<span class="quiet-empty">Henüz link yok.</span>`;
      requestAnimationFrame(updateFadeMasks);
      return;
    }
    list.innerHTML = "";
    links.forEach((lnk, idx) => {
      const badge = detectLinkBadge(lnk.url);
      const label = shortDisplayTitle(lnk.title, lnk.url);
      const pill = document.createElement("div");
      pill.className = "link-pill";
      pill.innerHTML = `
        <span class="link-service-badge ${badge.cls}" title="${escapeHtml(badge.label)}">${badge.icon}</span>
        <a href="${escapeHtml(lnk.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(lnk.url)}">
          ${escapeHtml(label)}
        </a>
        ${lnk.note ? `<span class="link-pill-note">${escapeHtml(lnk.note)}</span>` : ""}
        <button class="pill-del" title="Sil">✕</button>
      `;
      pill.querySelector(".pill-del").addEventListener("click", () => deleteLink(idx));
      list.appendChild(pill);
    });
    requestAnimationFrame(updateFadeMasks);
  }

  function renderUpdatesSection(task) {
    const updates = task.updates || [];
    $("updatesCountBadge").textContent = updates.length ? `(${updates.length})` : "";
    $("btnToggleUpdatesFull").classList.toggle("active", state.updatesShowAllContent);
    const list = $("updatesList");
    if (!updates.length) {
      list.innerHTML = `<div class="quiet-empty">Henüz güncelleme yok.</div>`;
      return;
    }
    list.innerHTML = "";
    updates.forEach((upd, idx) => {
      const tagSlug = (upd.tag || "").toLowerCase().replace(/ı/g, "i").replace(/[^a-z]/g, "");
      const hasTitle = Boolean((upd.title || "").trim());
      const displayTitle = hasTitle ? upd.title : (upd.text || "").split("\n")[0];
      const displayBody = hasTitle ? (upd.text || "") : (upd.text || "").split("\n").slice(1).join("\n");
      const showFull = state.updatesShowAllContent || state.expandedUpdateIdx.has(idx);

      const card = document.createElement("div");
      card.className = "update-card";
      const isLongBody = displayBody.length > 72 || displayBody.includes("\n");
      const fadeActive = Boolean(displayBody && isLongBody && !showFull);
      card.innerHTML = `
        <div class="update-card-top">
          <div class="update-meta-line">
            <span class="update-time">${escapeHtml(upd.timestamp || "")}</span>
            <span class="update-tag tag-${tagSlug}">${escapeHtml(upd.tag || "İlerleme")}</span>
          </div>
          <button class="row-del" title="Sil">✕</button>
        </div>
        <div class="update-title">${escapeHtml(displayTitle)}</div>
        ${
          displayBody
            ? `<div class="update-body-wrap${fadeActive ? " is-faded" : ""}">
                 <div class="update-body">${escapeHtml(displayBody)}</div>
                 ${fadeActive ? '<div class="update-fade-overlay"><span class="update-fade-pill">Devamını gör</span></div>' : ""}
               </div>`
            : ""
        }
      `;
      card.querySelector(".row-del").addEventListener("click", (e) => {
        e.stopPropagation();
        deleteUpdate(idx);
      });
      card.addEventListener("click", () => {
        if (!displayBody) return;
        if (state.expandedUpdateIdx.has(idx)) state.expandedUpdateIdx.delete(idx);
        else state.expandedUpdateIdx.add(idx);
        renderUpdatesSection(task);
      });
      list.appendChild(card);
    });
  }

  function renderImagesSection(task) {
    const images = task.images || [];
    $("imagesCountBadge").textContent = images.length ? `(${images.length})` : "";
    const grid = $("imagesGrid");
    const emptyHint = $("imagesEmptyHint");
    if (!images.length) {
      grid.innerHTML = "";
      emptyHint.style.display = "block";
      return;
    }
    emptyHint.style.display = "none";
    grid.innerHTML = "";
    images.forEach((img) => {
      const tile = document.createElement("div");
      tile.className = "image-tile";
      const src = /^(data:|blob:)/i.test(img.url || "")
        ? img.url
        : `${img.url}?t=${encodeURIComponent(task.updated_at || "")}`;
      tile.innerHTML = `
        <div class="image-thumb" title="Büyüt">
          <img src="${escapeHtml(src)}" alt="${escapeHtml(img.caption || img.filename)}" loading="lazy" />
        </div>
        <div class="image-meta">
          <div class="image-name" title="${escapeHtml(img.filename)}">${escapeHtml(img.filename)}</div>
          ${img.caption ? `<div class="image-cap">${escapeHtml(img.caption)}</div>` : ""}
        </div>
        <div class="image-tile-acts">
          <button class="tile-act" data-act="insert" title="Not içine ekle">+ Nota ekle</button>
          <button class="tile-act" data-act="rename">Adlandır</button>
          <button class="tile-act danger" data-act="delete">Sil</button>
        </div>
      `;
      tile.querySelector(".image-thumb").addEventListener("click", () => openLightbox(src, `${task.key}/images/${img.filename}`));
      tile.querySelector('[data-act="insert"]').addEventListener("click", () => {
        state.taskNoteTab = "editor";
        renderTaskNoteTab();
        taskRichEditor.insertImage(img.url, img.caption || img.filename, "center", "60%");
        showToast("Görsel not içine yerleştirildi. Tıklayıp sola/sağa hizalayabilirsiniz.");
      });
      tile.querySelector('[data-act="rename"]').addEventListener("click", () => openRenameImageModal(img));
      tile.querySelector('[data-act="delete"]').addEventListener("click", () => deleteImage(img.filename));
      grid.appendChild(tile);
    });
  }

  // ---------- Task Autosave ----------
  function setSaveBadge(text) { $("saveStateBadge").textContent = text; }

  function queueTaskSave(patch, immediate = false) {
    const task = selectedTask();
    if (!task) return;
    Object.assign(state.dirtyFields, patch);
    Object.assign(task, patch);
    setSaveBadge("Kaydediliyor...");
    if (state.saveTimer) clearTimeout(state.saveTimer);
    if (immediate) flushPendingSave();
    else state.saveTimer = setTimeout(flushPendingSave, 550);
  }

  async function flushPendingSave() {
    if (state.saveTimer) { clearTimeout(state.saveTimer); state.saveTimer = null; }
    const key = state.selectedKey;
    const patch = { ...state.dirtyFields };
    if (!key || !Object.keys(patch).length) return;
    state.dirtyFields = {};
    try {
      const res = await api(`/api/tasks/${encodeURIComponent(key)}`, { method: "PUT", body: patch });
      replaceTaskInState(res.task);
      refreshFilterOptions();
      renderCardList();
      const t = res.task;
      const sp = $("detailStatusPill");
      sp.textContent = `${t.status || "To Do"} ▾`;
      sp.className = `doc-status-pill cat-${t.status_category || "new"}`;
      $("detailMetaSummary").textContent = [t.priority, t.assignee, t.sprint].filter(Boolean).join(" · ");
      setSaveBadge("Kaydedildi");
      setTimeout(() => { if ($("saveStateBadge").textContent === "Kaydedildi") setSaveBadge(""); }, 1600);
    } catch (err) {
      setSaveBadge("Hata");
      showToast(err.message, "err");
    }
  }

  function replaceTaskInState(updatedTask) {
    const idx = state.tasks.findIndex((t) => t.key === updatedTask.key);
    if (idx !== -1) state.tasks[idx] = updatedTask;
    else state.tasks.unshift(updatedTask);
  }

  // ---------- Updates & Links ----------
  function addUpdate(e) {
    e.preventDefault();
    const task = selectedTask();
    if (!task) return;
    const title = $("updateTitle").value.trim();
    const text = $("updateText").value.trim();
    const tag = $("updateTag").value;
    if (!title && !text) return;
    const updates = [{ timestamp: nowDisplayTime(), tag, title, text }, ...(task.updates || [])];
    $("updateTitle").value = "";
    $("updateText").value = "";
    task.updates = updates;
    renderUpdatesSection(task);
    queueTaskSave({ updates }, true);
  }

  function deleteUpdate(idx) {
    const task = selectedTask();
    if (!task) return;
    task.updates = (task.updates || []).filter((_, i) => i !== idx);
    renderUpdatesSection(task);
    queueTaskSave({ updates: task.updates }, true);
  }

  let linkResolveTimer = null;

  async function resolveLinkUrlSuggestion() {
    const url = $("linkUrl").value.trim();
    const hint = $("linkResolveHint");
    if (!/^https?:\/\/.+/i.test(url)) {
      hint.style.display = "none";
      return;
    }
    hint.textContent = "Link adı algılanıyor...";
    hint.style.display = "block";
    try {
      const info = await api("/api/links/resolve", { method: "POST", body: { url } });
      const titleInput = $("linkTitle");
      if (!titleInput.value.trim() || state.linkAutoSuggested) {
        titleInput.value = info.title || "";
        state.linkAutoSuggested = true;
      }
      hint.textContent = info.fetched
        ? `${info.service_label} başlığı çekildi — dilerseniz düzenleyebilirsiniz.`
        : `${info.service_label} algılandı — kısa isim önerildi.`;
    } catch {
      hint.style.display = "none";
    }
  }

  function addLink(e) {
    e.preventDefault();
    const task = selectedTask();
    if (!task) return;
    const title = $("linkTitle").value.trim();
    const url = $("linkUrl").value.trim();
    const note = $("linkNote").value.trim();
    if (!url) return;
    const links = [...(task.links || []), { title: title || shortDisplayTitle("", url), url, note }];
    $("linkForm").reset();
    $("linkResolveHint").style.display = "none";
    state.linkAutoSuggested = false;
    state.linkFormOpen = false;
    $("linkForm").style.display = "none";
    task.links = links;
    renderLinksSection(task);
    queueTaskSave({ links }, true);
  }

  function deleteLink(idx) {
    const task = selectedTask();
    if (!task) return;
    task.links = (task.links || []).filter((_, i) => i !== idx);
    renderLinksSection(task);
    queueTaskSave({ links: task.links }, true);
  }

  // ---------- Mandatory Image Naming (Tasks, General Notes, Whiteboard) ----------
  function openImageNamingForFile(file, context = "task", defaultInsert = true) {
    if (!file || !file.type.startsWith("image/")) {
      showToast("Geçerli bir görsel seçin (PNG, JPG, WebP, GIF, SVG).", "err");
      return;
    }
    if (context === "task" && !selectedTask()) {
      showToast("Önce bir görev kartı seçin.", "err");
      return;
    }
    if (context === "note" && !selectedGeneralNote()) {
      showToast("Önce bir not seçin.", "err");
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const ext = inferExtFromFile(file.name, file.type);
      state.pendingUpload = {
        context,
        dataBase64: dataUrl,
        mimeType: file.type,
        originalFilename: file.name || `image${ext}`,
        size: file.size,
        ext,
      };
      $("uploadPreviewImg").src = dataUrl;
      $("uploadPreviewMeta").textContent = `${file.type} · ${formatBytes(file.size)}`;
      $("uploadImageName").value = "";
      $("uploadImageCaption").value = "";
      $("uploadAppendRow").style.display = context === "task" ? "flex" : "none";
      $("uploadAppendNotes").checked = Boolean(defaultInsert);
      $("uploadConflictBox").style.display = "none";
      $("uploadOverwrite").checked = false;
      updateUploadPathPreview();
      openModal("modalImageName");
      setTimeout(() => $("uploadImageName").focus(), 40);
    };
    reader.readAsDataURL(file);
  }

  function updateUploadPathPreview() {
    const p = state.pendingUpload;
    const ext = p ? p.ext : ".png";
    const stem = sanitizePreviewStem($("uploadImageName").value) || "dosya-adi";
    let prefix = "images/";
    if (p && p.context === "task" && selectedTask()) prefix = `${selectedTask().key}/images/`;
    else if (p && p.context === "note" && selectedGeneralNote()) prefix = `_notes/${selectedGeneralNote().id}/images/`;
    else if (p && p.context === "board") prefix = `_boards/images/`;
    $("uploadPathPreview").textContent = `${prefix}${stem}${ext}`;
  }

  async function submitImageUpload(e) {
    e.preventDefault();
    const p = state.pendingUpload;
    if (!p) return;
    const rawName = $("uploadImageName").value.trim();
    if (!rawName || !sanitizePreviewStem(rawName)) {
      showToast("Anlamlı bir dosya adı girin.", "err");
      return;
    }
    const caption = $("uploadImageCaption").value.trim();
    const overwrite = $("uploadOverwrite").checked;
    const btn = $("btnConfirmUpload");
    btn.disabled = true;

    try {
      if (p.context === "task") {
        const task = selectedTask();
        await flushPendingSave();
        const res = await api(`/api/tasks/${encodeURIComponent(task.key)}/images`, {
          method: "POST",
          body: {
            name: rawName,
            caption,
            data_base64: p.dataBase64,
            original_filename: p.originalFilename,
            mime_type: p.mimeType,
            overwrite,
            append_to_notes: false,
          },
        });
        replaceTaskInState(res.task);
        closeModal("modalImageName");
        state.pendingUpload = null;
        renderImagesSection(res.task);
        renderCardList();
        if ($("uploadAppendNotes").checked) {
          state.taskNoteTab = "editor";
          renderTaskNoteTab();
          taskRichEditor.insertImage(res.image.url, res.image.caption || res.image.filename, "center", "60%");
        }
        showToast(`Kaydedildi: images/${res.image.filename}`);
      } else if (p.context === "note") {
        const note = selectedGeneralNote();
        const res = await api(`/api/notes/${encodeURIComponent(note.id)}/images`, {
          method: "POST",
          body: {
            name: rawName,
            caption,
            data_base64: p.dataBase64,
            original_filename: p.originalFilename,
            mime_type: p.mimeType,
            overwrite,
          },
        });
        closeModal("modalImageName");
        state.pendingUpload = null;
        generalRichEditor.insertImage(res.image.url, res.image.caption || res.image.filename, "center", "60%");
        showToast(`Kaydedildi: ${res.image.filename}`);
      } else if (p.context === "board") {
        const res = await api("/api/boards/images", {
          method: "POST",
          body: {
            name: rawName,
            data_base64: p.dataBase64,
            original_filename: p.originalFilename,
            mime_type: p.mimeType,
            overwrite,
          },
        });
        closeModal("modalImageName");
        state.pendingUpload = null;
        if (whiteboard) whiteboard.addImage(res.image.url, caption || res.image.filename);
        showToast(`Tahtaya eklendi: ${res.image.filename}`);
      }
    } catch (err) {
      if (err.status === 409 || err.code === "already_exists") {
        $("uploadConflictMsg").textContent = err.message;
        $("uploadConflictBox").style.display = "block";
      } else {
        showToast(err.message, "err");
      }
    } finally {
      btn.disabled = false;
    }
  }

  function openRenameImageModal(img) {
    $("renameOldFilename").value = img.filename;
    $("renameNewName").value = img.filename.replace(/\.[^.]+$/, "");
    $("renameNewCaption").value = img.caption || "";
    openModal("modalImageRename");
    setTimeout(() => $("renameNewName").focus(), 40);
  }

  async function submitImageRename(e) {
    e.preventDefault();
    const task = selectedTask();
    if (!task) return;
    try {
      await flushPendingSave();
      const res = await api(
        `/api/tasks/${encodeURIComponent(task.key)}/images/${encodeURIComponent($("renameOldFilename").value)}`,
        {
          method: "PUT",
          body: { name: $("renameNewName").value.trim(), caption: $("renameNewCaption").value.trim() },
        }
      );
      replaceTaskInState(res.task);
      closeModal("modalImageRename");
      renderDetail();
      showToast("Görsel adı güncellendi.");
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  async function deleteImage(filename) {
    const task = selectedTask();
    if (!task) return;
    if (!confirm(`'${filename}' silinsin mi?`)) return;
    try {
      await flushPendingSave();
      const res = await api(
        `/api/tasks/${encodeURIComponent(task.key)}/images/${encodeURIComponent(filename)}`,
        { method: "DELETE" }
      );
      replaceTaskInState(res.task);
      renderDetail();
      renderCardList();
      showToast("Görsel silindi.");
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  // ---------- VIEW 2: GENERAL NOTES ----------
  async function loadGeneralNotes() {
    try {
      const res = await api("/api/notes");
      state.generalNotes = res.notes || [];
      if (!selectedGeneralNote() && state.generalNotes.length) {
        state.selectedNoteId = state.generalNotes[0].id;
      }
      renderGeneralNotesList();
      renderGeneralNoteDetail();
    } catch (err) {
      if (err.status === 404) {
        showToast("Sunucu eski sürümde çalışıyor. Lütfen ./start.sh veya Baslat.command ile yeniden başlatın.", "err", 6500);
      } else {
        showToast(err.message, "err");
      }
    }
  }

  function renderGeneralNotesList() {
    const list = $("generalNotesList");
    const q = state.noteSearch.trim().toLowerCase();
    const filtered = state.generalNotes.filter((n) => {
      if (!q) return true;
      return `${n.title} ${n.category} ${stripHtml(n.content)}`.toLowerCase().includes(q);
    });
    if (!filtered.length) {
      list.innerHTML = `<div class="empty-list-msg">Not bulunamadı.</div>`;
      return;
    }
    list.innerHTML = "";
    filtered.forEach((n) => {
      const el = document.createElement("button");
      el.className = `gn-item${n.id === state.selectedNoteId ? " active" : ""}`;
      el.innerHTML = `
        <div class="gn-item-title">${n.pinned ? "📌 " : ""}${escapeHtml(n.title || "Başlıksız Not")}</div>
        <div class="gn-item-meta">
          <span>${escapeHtml(n.category || "Genel")}</span>
          <span>${escapeHtml((n.updated_at || "").slice(0, 10))}</span>
        </div>
      `;
      el.addEventListener("click", async () => {
        if (state.noteSaveTimer) await flushGeneralNoteSave();
        state.selectedNoteId = n.id;
        renderGeneralNotesList();
        renderGeneralNoteDetail();
      });
      list.appendChild(el);
    });
  }

  function renderGeneralNoteDetail() {
    const note = selectedGeneralNote();
    if (!note) {
      $("emptyGeneralNote").style.display = "block";
      $("generalNoteDetail").style.display = "none";
      $("generalNoteOutline").innerHTML = "";
      return;
    }
    $("emptyGeneralNote").style.display = "none";
    $("generalNoteDetail").style.display = "flex";
    $("gnTitleInput").value = note.title || "";
    $("gnCategoryInput").value = note.category || "Genel";
    $("btnPinGeneralNote").textContent = note.pinned ? "Sabiti kaldır" : "Sabitle";
    $("gnSaveState").textContent = "";
    generalRichEditor.setContent(note.content || "", `/vault-files/_notes/${encodeURIComponent(note.id)}`);
  }

  function renderGeneralOutline(headings) {
    const el = $("generalNoteOutline");
    if (!headings || !headings.length) {
      el.innerHTML = `<div class="nav-empty-hint">Başlık ekleyince burada görünür.</div>`;
      return;
    }
    el.innerHTML = "";
    headings.forEach((h) => {
      const btn = document.createElement("button");
      btn.className = `outline-btn lvl-${h.level}`;
      btn.textContent = h.text;
      btn.addEventListener("click", () => h.el.scrollIntoView({ behavior: "smooth", block: "center" }));
      el.appendChild(btn);
    });
  }

  function queueGeneralNoteSave(patch, immediate = false) {
    const note = selectedGeneralNote();
    if (!note) return;
    Object.assign(state.noteDirty, patch);
    Object.assign(note, patch);
    $("gnSaveState").textContent = "Kaydediliyor...";
    if (state.noteSaveTimer) clearTimeout(state.noteSaveTimer);
    if (immediate) flushGeneralNoteSave();
    else state.noteSaveTimer = setTimeout(flushGeneralNoteSave, 550);
  }

  async function flushGeneralNoteSave() {
    if (state.noteSaveTimer) { clearTimeout(state.noteSaveTimer); state.noteSaveTimer = null; }
    const id = state.selectedNoteId;
    const patch = { ...state.noteDirty };
    if (!id || !Object.keys(patch).length) return;
    state.noteDirty = {};
    try {
      const res = await api(`/api/notes/${encodeURIComponent(id)}`, { method: "PUT", body: patch });
      const idx = state.generalNotes.findIndex((n) => n.id === id);
      if (idx !== -1) state.generalNotes[idx] = res.note;
      renderGeneralNotesList();
      $("gnSaveState").textContent = "Kaydedildi";
      setTimeout(() => { if ($("gnSaveState").textContent === "Kaydedildi") $("gnSaveState").textContent = ""; }, 1500);
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  async function createGeneralNote() {
    try {
      if (state.noteSaveTimer) await flushGeneralNoteSave();
      const res = await api("/api/notes", { method: "POST", body: { title: "Yeni Not", category: "Genel" } });
      state.generalNotes.unshift(res.note);
      state.selectedNoteId = res.note.id;
      renderGeneralNotesList();
      renderGeneralNoteDetail();
      $("gnTitleInput").focus();
      $("gnTitleInput").select();
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  // ---------- VIEW 3: WHITEBOARD ----------
  async function loadBoards() {
    try {
      const res = await api("/api/boards");
      state.boards = res.boards || [];
      if (!state.activeBoard && state.boards.length) {
        await openBoard(state.boards[0].id);
      } else {
        renderBoardsList();
      }
    } catch (err) {
      if (err.status === 404) {
        showToast("Sunucu eski sürümde çalışıyor. Lütfen ./start.sh veya Baslat.command ile yeniden başlatın.", "err", 6500);
      } else {
        showToast(err.message, "err");
      }
    }
  }

  async function openBoard(boardId) {
    try {
      if (state.boardSaveTimer) await flushBoardSave();
      const res = await api(`/api/boards/${encodeURIComponent(boardId)}`);
      state.activeBoard = res.board;
      $("wbTitleInput").value = res.board.title || "Whiteboard";
      whiteboard.load(res.board);
      $("wbZoomLabel").textContent = `${Math.round((res.board.viewport?.zoom || 1) * 100)}%`;
      renderBoardsList();
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  function renderBoardsList() {
    const list = $("boardsList");
    if (!state.boards.length) {
      list.innerHTML = `<div class="empty-list-msg">Tahta yok.</div>`;
      return;
    }
    list.innerHTML = "";
    state.boards.forEach((b) => {
      const btn = document.createElement("button");
      btn.className = `gn-item${state.activeBoard && state.activeBoard.id === b.id ? " active" : ""}`;
      btn.innerHTML = `
        <div class="gn-item-title">${escapeHtml(b.title || "Adsız Tahta")}</div>
        <div class="gn-item-meta"><span>${b.element_count || 0} öğe</span><span>${escapeHtml((b.updated_at || "").slice(0, 10))}</span></div>
      `;
      btn.addEventListener("click", () => openBoard(b.id));
      list.appendChild(btn);
    });
  }

  function queueBoardSave(payload) {
    if (!state.activeBoard) return;
    const targetId = state.activeBoard.id;
    if (state.boardDirtyId && state.boardDirtyId !== targetId) {
      state.boardDirty = {};
    }
    state.boardDirtyId = targetId;
    Object.assign(state.boardDirty, payload);
    if (state.boardSaveTimer) clearTimeout(state.boardSaveTimer);
    state.boardSaveTimer = setTimeout(() => flushBoardSave(), 450);
  }

  async function flushBoardSave() {
    if (state.boardSaveTimer) {
      clearTimeout(state.boardSaveTimer);
      state.boardSaveTimer = null;
    }
    const targetId = state.boardDirtyId;
    const payload = { ...state.boardDirty };
    state.boardDirty = {};
    state.boardDirtyId = null;
    if (!targetId || !Object.keys(payload).length) return;
    try {
      const res = await api(`/api/boards/${encodeURIComponent(targetId)}`, {
        method: "PUT",
        body: payload,
      });
      if (state.activeBoard && state.activeBoard.id === res.board.id) {
        state.activeBoard = res.board;
      }
      const idx = state.boards.findIndex((b) => b.id === res.board.id);
      if (idx !== -1) {
        state.boards[idx].title = res.board.title;
        state.boards[idx].element_count = (res.board.elements || []).length;
        state.boards[idx].updated_at = res.board.updated_at;
        renderBoardsList();
      }
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  function initWhiteboardUI() {
    const syncToolButtons = (activeTool) => {
      document.querySelectorAll(".wb-tool[data-tool]").forEach((b) => {
        b.classList.toggle("active", b.dataset.tool === activeTool);
      });
    };

    whiteboard = new Whiteboard({
      container: $("wbCanvasWrap"),
      canvas: $("wbCanvas"),
      onChange: (data) => queueBoardSave(data),
      onRequestImage: () => $("wbImageInput").click(),
      onToolChange: syncToolButtons,
      onZoomChange: (z) => {
        $("wbZoomLabel").textContent = `${Math.round(z * 100)}%`;
      },
      onError: (msg) => showToast(msg, "err"),
    });

    // Swatches
    const strokeBox = $("wbStrokeSwatches");
    Whiteboard.STROKE_COLORS.forEach((col, i) => {
      const b = document.createElement("button");
      b.className = `wb-swatch${i === 0 ? " active" : ""}`;
      b.style.background = col;
      b.addEventListener("click", () => {
        strokeBox.querySelectorAll(".wb-swatch").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        whiteboard.setStyle({ strokeColor: col });
      });
      strokeBox.appendChild(b);
    });

    const fillBox = $("wbFillSwatches");
    Whiteboard.FILL_COLORS.forEach((col, i) => {
      const b = document.createElement("button");
      b.className = `wb-swatch${col === "transparent" ? " transparent" : ""}${i === 1 ? " active" : ""}`;
      if (col !== "transparent") b.style.background = col;
      b.addEventListener("click", () => {
        fillBox.querySelectorAll(".wb-swatch").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        whiteboard.setStyle({ fillColor: col });
      });
      fillBox.appendChild(b);
    });

    document.querySelectorAll(".wb-tool[data-tool]").forEach((btn) => {
      btn.addEventListener("click", () => {
        whiteboard.setTool(btn.dataset.tool);
      });
    });

    $("wbTitleInput").addEventListener("input", (e) => queueBoardSave({ title: e.target.value }));
    $("btnWbUndo").addEventListener("click", () => whiteboard.undo());
    $("btnWbRedo").addEventListener("click", () => whiteboard.redo());
    $("btnWbDelete").addEventListener("click", () => whiteboard.deleteSelected());
    $("btnWbZoomIn").addEventListener("click", () => whiteboard.zoomBy(1.15));
    $("btnWbZoomOut").addEventListener("click", () => whiteboard.zoomBy(0.87));
    $("btnWbZoomReset").addEventListener("click", () => {
      whiteboard.resetView();
      $("wbZoomLabel").textContent = "100%";
    });
    $("btnWbExport").addEventListener("click", () => {
      const name = sanitizePreviewStem($("wbTitleInput").value || "whiteboard") || "whiteboard";
      whiteboard.exportPng(`${name}.png`);
    });
    $("wbImageInput").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (file) openImageNamingForFile(file, "board", false);
    });
    $("btnNewBoard").addEventListener("click", async () => {
      try {
        const res = await api("/api/boards", { method: "POST", body: { title: "Yeni Tahta" } });
        state.boards.unshift({
          id: res.board.id, title: res.board.title, updated_at: res.board.updated_at, element_count: 0,
        });
        await openBoard(res.board.id);
      } catch (err) {
        showToast(err.message, "err");
      }
    });
    $("btnWbDeleteBoard").addEventListener("click", async () => {
      if (!state.activeBoard) return;
      if (!confirm(`'${state.activeBoard.title}' tahtası silinsin mi?`)) return;
      if (state.boardSaveTimer) {
        clearTimeout(state.boardSaveTimer);
        state.boardSaveTimer = null;
      }
      state.boardDirty = {};
      state.boardDirtyId = null;
      try {
        await api(`/api/boards/${encodeURIComponent(state.activeBoard.id)}`, { method: "DELETE" });
        state.boards = state.boards.filter((b) => b.id !== state.activeBoard.id);
        state.activeBoard = null;
        if (state.boards.length) await openBoard(state.boards[0].id);
        else {
          const created = await api("/api/boards", { method: "POST", body: { title: "Yeni Tahta" } });
          state.boards = [{ id: created.board.id, title: created.board.title, updated_at: created.board.updated_at, element_count: 0 }];
          await openBoard(created.board.id);
        }
        showToast("Tahta silindi.");
      } catch (err) {
        showToast(err.message, "err");
      }
    });
  }

  // ---------- Modals & Popovers ----------
  function openModal(id) {
    const el = $(id);
    if (!el) return;
    el.style.display = "flex";
    const body = el.querySelector(".modal-body");
    if (body) body.scrollTop = 0;
    syncVisualViewport();
  }
  function closeModal(id) {
    const el = $(id);
    if (!el) return;
    if (document.activeElement && el.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    el.style.display = "none";
  }
  function closeAllModals() {
    document.querySelectorAll(".modal-backdrop").forEach((m) => {
      if (document.activeElement && m.contains(document.activeElement)) {
        document.activeElement.blur();
      }
      m.style.display = "none";
    });
  }
  function closePopovers() {
    $("filterPopover").style.display = "none";
    $("btnToggleFilters").classList.remove("open");
    $("btnToggleFilters").setAttribute("aria-expanded", "false");
    $("moreMenu").style.display = "none";
    const qm = $("statusQuickMenu");
    if (qm) qm.style.display = "none";
  }
  function openLightbox(src, title) {
    $("lightboxImg").src = src;
    $("lightboxTitle").textContent = title || "";
    openModal("modalLightbox");
  }

  function populateNewTaskPositionOptions() {
    const sel = $("newTaskPosition");
    if (!sel) return;
    const total = state.tasks.length;
    sel.innerHTML = "";
    const topOpt = document.createElement("option");
    topOpt.value = "1";
    topOpt.textContent = "1. sıra (En üst)";
    sel.appendChild(topOpt);
    for (let i = 2; i <= total; i++) {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = `${i}. sıra`;
      sel.appendChild(opt);
    }
    if (total >= 1) {
      const botOpt = document.createElement("option");
      botOpt.value = String(total + 1);
      botOpt.textContent = `${total + 1}. sıra (En son)`;
      sel.appendChild(botOpt);
    }
    sel.value = "1";
  }

  function openNewTaskModal() {
    populateNewTaskPositionOptions();
    openModal("modalNewTask");
    setTimeout(() => $("newTaskSummary").focus(), 40);
  }

  // ---------- New Task & Settings ----------
  async function submitNewTask(e) {
    e.preventDefault();
    const payload = {
      key: $("newTaskKey").value.trim(),
      summary: $("newTaskSummary").value.trim(),
      status: $("newTaskStatus").value,
      priority: $("newTaskPriority").value,
      position: $("newTaskPosition").value,
      sprint: $("newTaskSprint").value.trim(),
      labels: $("newTaskLabels").value.trim(),
      description: $("newTaskDesc").value.trim(),
    };
    if (!payload.summary) return;
    try {
      const res = await api("/api/tasks", { method: "POST", body: payload });
      if (Array.isArray(res.tasks)) {
        state.tasks = res.tasks;
      } else {
        state.tasks.unshift(res.task);
      }
      closeModal("modalNewTask");
      $("newTaskForm").reset();
      refreshFilterOptions();
      if (state.activeView !== "cards") await switchView("cards");
      await selectTask(res.task.key);
      showToast(`Oluşturuldu: ${res.task.key}`);
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  function populateSettingsForm() {
    const cfg = state.config || {};
    const j = cfg.jira || {};
    $("cfgDeployment").value = j.deployment_type || "datacenter";
    $("cfgAuthType").value = j.auth_type || "bearer";
    $("cfgBaseUrl").value = j.base_url || "";
    $("cfgEmailUser").value = j.email_or_username || "";
    $("cfgApiToken").value = "";
    $("cfgJql").value = j.jql || "";
    $("cfgMaxResults").value = j.max_results || 50;
    $("cfgVerifySsl").checked = j.verify_ssl !== false;
    $("tokenStatusTag").textContent = j.has_token ? `(${j.api_token_masked})` : "";
    $("btnClearToken").style.display = j.has_token ? "inline-flex" : "none";
    $("cfgVaultDir").value = cfg.resolved_vault_dir || cfg.vault_dir || "";
    $("jiraTestResult").style.display = "none";
    $("cfgUserGroup").style.opacity = $("cfgAuthType").value === "bearer" ? "0.6" : "1";
    state.draftStatuses = JSON.parse(JSON.stringify(state.statuses || DEFAULT_STATUS_LIST));
    renderSettingsStatuses();
  }

  function readJiraFormValues() {
    const payload = {
      deployment_type: $("cfgDeployment").value,
      auth_type: $("cfgAuthType").value,
      base_url: $("cfgBaseUrl").value.trim(),
      email_or_username: $("cfgEmailUser").value.trim(),
      jql: $("cfgJql").value.trim(),
      max_results: Number($("cfgMaxResults").value) || 50,
      verify_ssl: $("cfgVerifySsl").checked,
    };
    const token = $("cfgApiToken").value.trim();
    if (token) payload.api_token = token;
    return payload;
  }

  async function testJiraConnection() {
    const banner = $("jiraTestResult");
    banner.className = "status-banner";
    banner.textContent = "Test ediliyor...";
    banner.style.display = "block";
    try {
      const info = await api("/api/jira/test", { method: "POST", body: { jira: readJiraFormValues() } });
      banner.className = "status-banner ok";
      banner.textContent = `Bağlandı: ${info.display_name}${info.email ? ` (${info.email})` : ""}`;
    } catch (err) {
      banner.className = "status-banner err";
      banner.textContent = err.message;
    }
  }

  async function saveJiraSettings(andSync = false) {
    try {
      state.config = await api("/api/config", { method: "PUT", body: { jira: readJiraFormValues() } });
      populateSettingsForm();
      showToast("Ayarlar kaydedildi.");
      if (andSync) {
        closeModal("modalSettings");
        await syncJira();
      }
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  async function syncJira() {
    const j = (state.config && state.config.jira) || {};
    if (!j.base_url || !j.has_token) {
      openSettings("tabJira");
      showToast("Önce Jira URL ve Bearer Token bilgisini girin.");
      return;
    }
    const activeSaved = state.savedFilters.find((f) => f.id === state.activeNavFilterId);
    const jqlOverride = activeSaved && activeSaved.jql ? activeSaved.jql : undefined;

    const btn = $("btnSyncJira");
    const icon = btn.querySelector(".icon-sync");
    btn.disabled = true;
    icon.classList.add("spinning");
    try {
      await flushPendingSave();
      const res = await api("/api/jira/sync", { method: "POST", body: jqlOverride ? { jql: jqlOverride } : {} });
      state.tasks = res.tasks || [];
      refreshFilterOptions();
      if (!selectedTask() && state.tasks.length) state.selectedKey = state.tasks[0].key;
      renderCardList();
      renderDetail();
      const st = res.stats || {};
      showToast(`Jira senkronize edildi (${st.total || 0} kart). Notlarınız korundu.`);
    } catch (err) {
      showToast(err.message, "err", 4500);
    } finally {
      btn.disabled = false;
      icon.classList.remove("spinning");
    }
  }

  function openSettings(tabId = "tabJira") {
    closePopovers();
    populateSettingsForm();
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabId));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === tabId));
    openModal("modalSettings");
  }

  // ---------- Unified Optimized Splitters (Single window mousemove/mouseup) ----------
  function initSplitters() {
    const splitter = $("splitter");
    const leftPane = $("leftPane");
    const descSplitter = $("descSplitter");
    const paneDesc = $("paneDesc");
    const colSplitter = $("detailColSplitter");
    const sideCol = $("sideCol");

    let activeDrag = null; // "left" | "desc" | "col" | null

    splitter.addEventListener("mousedown", (e) => {
      e.preventDefault();
      activeDrag = "left";
      splitter.classList.add("resizing");
      document.body.style.cursor = "col-resize";
    });
    descSplitter.addEventListener("mousedown", (e) => {
      e.preventDefault();
      activeDrag = "desc";
      descSplitter.classList.add("resizing");
      document.body.style.cursor = "row-resize";
    });
    colSplitter.addEventListener("mousedown", (e) => {
      e.preventDefault();
      activeDrag = "col";
      colSplitter.classList.add("resizing");
      document.body.style.cursor = "col-resize";
    });

    window.addEventListener("mousemove", (e) => {
      if (!activeDrag) return;
      if (activeDrag === "left") {
        const railLeft = leftPane.getBoundingClientRect().left;
        const w = Math.max(240, Math.min(Math.round(window.innerWidth * 0.55), Math.round(e.clientX - railLeft)));
        leftPane.style.width = `${w}px`;
      } else if (activeDrag === "desc") {
        const top = $("primaryCol").getBoundingClientRect().top;
        const maxH = Math.round($("primaryCol").getBoundingClientRect().height * 0.55);
        paneDesc.style.height = `${Math.max(84, Math.min(maxH, Math.round(e.clientY - top)))}px`;
      } else if (activeDrag === "col") {
        const gridRect = $("detailGrid").getBoundingClientRect();
        const nextW = Math.max(240, Math.min(Math.round(gridRect.width * 0.48), Math.round(gridRect.right - e.clientX)));
        sideCol.style.width = `${nextW}px`;
      }
    });

    window.addEventListener("mouseup", () => {
      if (!activeDrag) return;
      const done = activeDrag;
      activeDrag = null;
      document.body.style.cursor = "";
      if (done === "left") {
        splitter.classList.remove("resizing");
        saveUiPref({ left_pane_width: Math.round(leftPane.getBoundingClientRect().width) });
      } else if (done === "desc") {
        descSplitter.classList.remove("resizing");
        state.descUnfolded = false;
        requestAnimationFrame(updateFadeMasks);
      } else if (done === "col") {
        colSplitter.classList.remove("resizing");
        saveUiPref({ side_col_width: Math.round(sideCol.getBoundingClientRect().width) });
      }
    });
  }

  // ---------- Load Initial ----------
  async function loadAll(preserveSelection = true) {
    const [health, cfg, taskData] = await Promise.all([
      api("/api/health").catch(() => ({})),
      api("/api/config"),
      api("/api/tasks"),
    ]);
    if (!health || Number(health.api_version || 0) < 2) {
      showToast("Sunucu eski sürümde çalışıyor — lütfen ./start.sh veya Baslat.command ile yeniden başlatın.", "err", 9000);
    }
    state.config = cfg;
    state.savedFilters = cfg.saved_filters || [];
    state.statuses = (cfg.statuses && cfg.statuses.length) ? cfg.statuses : [...DEFAULT_STATUS_LIST];
    state.tasks = taskData.tasks || [];

    syncStatusInputs();
    applyTheme((cfg.ui && cfg.ui.theme) || "light");
    applyCardLayout((cfg.ui && cfg.ui.card_layout) || "list");
    applyLeftPaneWidth((cfg.ui && cfg.ui.left_pane_width) || 310);
    applySideColWidth((cfg.ui && cfg.ui.side_col_width) || 295);
    if (window.innerWidth <= 780) {
      $("navSidebarWrap").classList.add("collapsed");
    }

    refreshFilterOptions();
    if (!preserveSelection || !selectedTask()) {
      state.selectedKey = state.tasks.length ? state.tasks[0].key : null;
    }
    renderCardList();
    renderDetail();
  }

  // ---------- Bind Events ----------
  function bindEvents() {
    // Rich Editors
    taskRichEditor = new RichEditor({
      toolbarEl: $("taskNotesToolbar"),
      editorEl: $("taskNotesEditor"),
      onChange: (html) => {
        queueTaskSave({ notes: html });
        requestAnimationFrame(updateFadeMasks);
      },
      onRequestImage: (_, pastedFile) => {
        if (pastedFile) openImageNamingForFile(pastedFile, "task", true);
        else {
          $("imageFileInput").dataset.context = "task";
          $("imageFileInput").dataset.insert = "1";
          $("imageFileInput").click();
        }
      },
      onLightbox: openLightbox,
    });

    generalRichEditor = new RichEditor({
      toolbarEl: $("gnToolbar"),
      editorEl: $("gnEditor"),
      onChange: (html) => queueGeneralNoteSave({ content: html }),
      onOutlineChange: renderGeneralOutline,
      onRequestImage: (_, pastedFile) => {
        if (pastedFile) openImageNamingForFile(pastedFile, "note", true);
        else {
          $("imageFileInput").dataset.context = "note";
          $("imageFileInput").dataset.insert = "1";
          $("imageFileInput").click();
        }
      },
      onLightbox: openLightbox,
    });

    initWhiteboardUI();

    // Sidebar Toggle (topbar button + right-border arrow + clicking collapsed rail)
    const toggleSidebar = () => {
      $("navSidebarWrap").classList.toggle("collapsed");
      if (state.activeView === "whiteboard" && whiteboard) setTimeout(() => whiteboard.resize(), 40);
      requestAnimationFrame(updateFadeMasks);
    };
    $("btnToggleSidebar").addEventListener("click", toggleSidebar);
    $("btnSidebarEdgeToggle").addEventListener("click", (e) => {
      e.stopPropagation();
      toggleSidebar();
    });
    $("navSidebarWrap").addEventListener("click", (e) => {
      if ($("navSidebarWrap").classList.contains("collapsed") && e.target === $("navSidebarWrap")) {
        toggleSidebar();
      }
    });
    document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    // Save Filter Triggers
    $("btnOpenSaveFilter").addEventListener("click", openSaveFilterModal);
    $("btnSaveFilterFromPop").addEventListener("click", openSaveFilterModal);
    $("saveFilterForm").addEventListener("submit", submitSaveFilter);

    // Topbar actions
    $("btnSyncJira").addEventListener("click", syncJira);
    $("btnNewTask").addEventListener("click", () => {
      closePopovers();
      if (state.activeView === "notes") {
        createGeneralNote();
      } else if (state.activeView === "whiteboard") {
        $("btnNewBoard").click();
      } else {
        openNewTaskModal();
      }
    });
    $("btnEmptyNew").addEventListener("click", openNewTaskModal);
    $("btnEmptyJira").addEventListener("click", () => openSettings("tabJira"));
    $("btnSettings").addEventListener("click", () => openSettings("tabJira"));
    $("btnTheme").addEventListener("click", () => {
      const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      applyTheme(next);
      saveUiPref({ theme: next });
    });

    // Filter Popover
    $("btnToggleFilters").addEventListener("click", (e) => {
      e.stopPropagation();
      const pop = $("filterPopover");
      const open = pop.style.display === "none";
      closePopovers();
      if (open) {
        pop.style.display = "block";
        $("btnToggleFilters").classList.add("open");
        $("btnToggleFilters").setAttribute("aria-expanded", "true");
      }
    });
    $("filterPopover").addEventListener("click", (e) => e.stopPropagation());

    let searchDebounce = null;
    [
      ["filterSearch", "search"], ["filterStatus", "status"], ["filterPriority", "priority"],
      ["filterAssignee", "assignee"], ["filterSprint", "sprint"], ["filterLabel", "label"],
      ["filterSource", "source"], ["sortMode", "sort"],
    ].forEach(([id, key]) => {
      const el = $(id);
      el.addEventListener(el.tagName === "INPUT" ? "input" : "change", () => {
        state.filters[key] = el.value;
        state.filters.status_category = "";
        state.filters.priority_high = false;
        state.activeNavFilterId = "";
        state.activeNavFilterLabel = "Özel filtre";
        if (key === "search") {
          clearTimeout(searchDebounce);
          searchDebounce = setTimeout(() => {
            renderSidebarFilters();
            renderCardList();
          }, 90);
        } else {
          renderSidebarFilters();
          renderCardList();
        }
      });
    });

    $("btnClearFilters").addEventListener("click", () => applyDefaultFilter(DEFAULT_FILTERS[0]));

    // Layout Toggle
    $("btnLayoutToggle").addEventListener("click", () => {
      const next = state.cardLayout === "list" ? "grid" : "list";
      applyCardLayout(next);
      if (next === "grid" && $("leftPane").getBoundingClientRect().width < 460) {
        const wider = Math.min(540, Math.round(window.innerWidth * 0.44));
        applyLeftPaneWidth(wider);
        saveUiPref({ card_layout: next, left_pane_width: wider });
      } else {
        saveUiPref({ card_layout: next });
      }
    });

    // Task Header Status Quick Picker & Menu
    $("detailStatusPill").addEventListener("click", (e) => {
      e.stopPropagation();
      const qm = $("statusQuickMenu");
      const open = qm.style.display === "none";
      closePopovers();
      if (open) qm.style.display = "block";
    });
    $("statusQuickMenu").addEventListener("click", (e) => e.stopPropagation());
    $("btnCloseMetaDrawer").addEventListener("click", () => {
      state.metaDrawerOpen = false;
      $("metaEditorDrawer").style.display = "none";
    });
    $("btnMoreMenu").addEventListener("click", (e) => {
      e.stopPropagation();
      const menu = $("moreMenu");
      const open = menu.style.display === "none";
      closePopovers();
      if (open) menu.style.display = "block";
    });
    $("moreMenu").addEventListener("click", (e) => e.stopPropagation());
    $("menuEditMeta").addEventListener("click", () => {
      closePopovers();
      state.metaDrawerOpen = !state.metaDrawerOpen;
      $("metaEditorDrawer").style.display = state.metaDrawerOpen ? "block" : "none";
    });
    $("menuOpenFolder").addEventListener("click", async () => {
      closePopovers();
      if (!selectedTask()) return;
      try { await api("/api/open-folder", { method: "POST", body: { key: selectedTask().key } }); }
      catch (err) { showToast(err.message, "err"); }
    });
    $("menuReload").addEventListener("click", async () => {
      closePopovers();
      if (!selectedTask()) return;
      try {
        const res = await api(`/api/tasks/${encodeURIComponent(selectedTask().key)}`);
        replaceTaskInState(res.task);
        renderDetail();
        renderCardList();
        showToast("Diskten yenilendi.");
      } catch (err) { showToast(err.message, "err"); }
    });
    $("menuDeleteTask").addEventListener("click", async () => {
      closePopovers();
      const task = selectedTask();
      if (!task || !confirm(`'${task.key}' kartı ve klasörü silinsin mi?`)) return;
      if (state.saveTimer) {
        clearTimeout(state.saveTimer);
        state.saveTimer = null;
      }
      state.dirtyFields = {};
      try {
        await api(`/api/tasks/${encodeURIComponent(task.key)}`, { method: "DELETE" });
        state.tasks = state.tasks.filter((t) => t.key !== task.key);
        state.selectedKey = state.tasks.length ? state.tasks[0].key : null;
        refreshFilterOptions();
        renderCardList();
        renderDetail();
        showToast(`${task.key} silindi.`);
      } catch (err) { showToast(err.message, "err"); }
    });

    // Task Metadata Autosave
    $("detailSummaryInput").addEventListener("input", (e) => {
      $("talepCollapsedPreview").textContent = e.target.value || "Başlıksız talep";
      queueTaskSave({ summary: e.target.value });
    });
    $("metaStatus").addEventListener("change", (e) => {
      const nextName = e.target.value.trim() || "To Do";
      const matched = (state.statuses || []).find((s) => s.name.toLowerCase() === nextName.toLowerCase());
      const patch = matched ? { status: nextName, status_category: matched.category } : { status: nextName };
      queueTaskSave(patch, true);
    });
    $("metaPriority").addEventListener("change", (e) => queueTaskSave({ priority: e.target.value }, true));
    $("metaIssueType").addEventListener("change", (e) => queueTaskSave({ issue_type: e.target.value.trim() || "Task" }, true));
    $("metaAssignee").addEventListener("change", (e) => queueTaskSave({ assignee: e.target.value.trim() }, true));
    $("metaSprint").addEventListener("change", (e) => queueTaskSave({ sprint: e.target.value.trim() }, true));
    $("metaPosition").addEventListener("change", async (e) => {
      const task = selectedTask();
      if (!task) return;
      const targetPos = Number(e.target.value);
      const ordered = [...state.tasks].sort((a, b) => (a.order || 0) - (b.order || 0)).map((t) => t.key).filter((k) => k !== task.key);
      ordered.splice(Math.max(0, Math.min(ordered.length, targetPos - 1)), 0, task.key);
      try {
        const res = await api("/api/tasks/reorder", { method: "POST", body: { order: ordered } });
        state.tasks = res.tasks || state.tasks;
        renderCardList();
        showToast(`İş sırası ${targetPos}. sıraya taşındı.`);
      } catch (err) {
        showToast(err.message, "err");
      }
    });
    $("metaLabels").addEventListener("change", (e) => {
      queueTaskSave({ labels: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) }, true);
    });

    // Pane Collapse & Expand Controls
    document.querySelectorAll("[data-expand]").forEach((btn) => {
      btn.addEventListener("click", (e) => { e.stopPropagation(); toggleExpandPane(btn.dataset.expand); });
    });
    document.querySelectorAll("[data-collapse]").forEach((btn) => {
      btn.addEventListener("click", () => toggleCollapsePane(btn.dataset.collapse));
    });
    document.querySelectorAll(".fit-pane .pane-head").forEach((head) => {
      head.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        const pane = head.closest(".fit-pane");
        if (pane && pane.dataset.pane) toggleCollapsePane(pane.dataset.pane);
      });
      head.addEventListener("dblclick", (e) => {
        if (e.target.closest("button")) return;
        const pane = head.closest(".fit-pane");
        if (pane && pane.dataset.pane) toggleExpandPane(pane.dataset.pane);
      });
    });

    // Description edit & Medium-style fade Devamını gör
    $("btnToggleDescEdit").addEventListener("click", () => {
      const task = selectedTask();
      if (!task) return;
      state.descEditing = !state.descEditing;
      if (state.descEditing) { state.collapsedPanes.desc = false; applyPaneStates(); }
      renderDescriptionSection(task);
    });
    $("descEditor").addEventListener("input", (e) => queueTaskSave({ description: e.target.value }));
    // Content-open ("Devamını gör") & Title-close ("Daha az göster") for Talep, Linkler, Notlar
    $("btnDescReadMore").addEventListener("click", (e) => {
      e.stopPropagation();
      state.descUnfolded = true;
      updateFadeMasks();
    });
    $("btnDescShowLess").addEventListener("click", (e) => {
      e.stopPropagation();
      state.descUnfolded = false;
      updateFadeMasks();
    });
    $("descBody").addEventListener("click", (e) => {
      if (e.target.closest("a, button, textarea, input")) return;
      if ($("paneDesc").classList.contains("has-fade") && !state.descUnfolded) {
        state.descUnfolded = true;
        updateFadeMasks();
      }
    });
    $("btnLinksReadMore").addEventListener("click", (e) => {
      e.stopPropagation();
      state.linksUnfolded = true;
      updateFadeMasks();
    });
    $("btnLinksShowLess").addEventListener("click", (e) => {
      e.stopPropagation();
      state.linksUnfolded = false;
      updateFadeMasks();
    });
    $("btnNotesReadMore").addEventListener("click", (e) => {
      e.stopPropagation();
      state.notesUnfolded = true;
      updateFadeMasks();
    });
    $("btnNotesShowLess").addEventListener("click", (e) => {
      e.stopPropagation();
      state.notesUnfolded = false;
      updateFadeMasks();
    });
    $("taskNotesEditor").addEventListener("focus", () => {
      if ($("paneNotes").classList.contains("has-fade") && !state.notesUnfolded) {
        state.notesUnfolded = true;
        updateFadeMasks();
      }
    });
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => requestAnimationFrame(updateFadeMasks), 80);
    });

    // Notes / Medyalar Tab inside Task Notes Pane
    ["btnTabTaskNotes", "btnTabTaskMedia"].forEach((id) => {
      $(id).addEventListener("click", (e) => {
        state.taskNoteTab = e.currentTarget.dataset.notetab;
        if (state.collapsedPanes.notes) { state.collapsedPanes.notes = false; applyPaneStates(); }
        renderTaskNoteTab();
      });
    });

    // Updates & Links
    $("updateForm").addEventListener("submit", addUpdate);
    $("btnToggleUpdatesFull").addEventListener("click", () => {
      state.updatesShowAllContent = !state.updatesShowAllContent;
      if (selectedTask()) renderUpdatesSection(selectedTask());
    });
    $("btnToggleLinkForm").addEventListener("click", () => {
      state.linkFormOpen = !state.linkFormOpen;
      if (state.linkFormOpen && state.collapsedPanes.links) { state.collapsedPanes.links = false; applyPaneStates(); }
      $("linkForm").style.display = state.linkFormOpen ? "grid" : "none";
      $("linkResolveHint").style.display = "none";
      state.linkAutoSuggested = false;
      if (state.linkFormOpen) $("linkUrl").focus();
      requestAnimationFrame(updateFadeMasks);
    });
    $("linkUrl").addEventListener("input", () => {
      if (linkResolveTimer) clearTimeout(linkResolveTimer);
      linkResolveTimer = setTimeout(resolveLinkUrlSuggestion, 350);
    });
    $("linkUrl").addEventListener("paste", () => {
      setTimeout(resolveLinkUrlSuggestion, 40);
    });
    $("linkTitle").addEventListener("input", () => {
      state.linkAutoSuggested = false;
    });
    $("linkForm").addEventListener("submit", addLink);

    // Media File Input & Drag-Drop onto Task Workspace
    $("btnPickImage").addEventListener("click", () => {
      $("imageFileInput").dataset.context = "task";
      $("imageFileInput").dataset.insert = "0";
      $("imageFileInput").click();
    });
    $("imageFileInput").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      const ctx = e.target.dataset.context || "task";
      const ins = e.target.dataset.insert !== "0";
      e.target.value = "";
      if (file) openImageNamingForFile(file, ctx, ins);
    });

    let dragDepth = 0;
    const rp = $("rightPane");
    rp.addEventListener("dragenter", (e) => {
      if (!selectedTask() || !e.dataTransfer || !e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      dragDepth += 1;
      $("dropOverlay").style.display = "grid";
    });
    rp.addEventListener("dragover", (e) => {
      if (!selectedTask() || !e.dataTransfer || !e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
    });
    rp.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) $("dropOverlay").style.display = "none";
    });
    rp.addEventListener("drop", (e) => {
      if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
      e.preventDefault();
      dragDepth = 0;
      $("dropOverlay").style.display = "none";
      openImageNamingForFile(e.dataTransfer.files[0], "task", true);
    });

    // Global paste fallback when focus is outside editors (e.g. on card or whiteboard)
    window.addEventListener("paste", (e) => {
      if ([...document.querySelectorAll(".modal-backdrop")].some((m) => m.style.display !== "none")) return;
      if (document.activeElement && document.activeElement.isContentEditable) return; // handled by RichEditor
      const items = (e.clipboardData && e.clipboardData.items) || [];
      for (const item of items) {
        if (item.type && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            if (state.activeView === "cards" && selectedTask()) openImageNamingForFile(file, "task", true);
            else if (state.activeView === "notes" && selectedGeneralNote()) openImageNamingForFile(file, "note", true);
            else if (state.activeView === "whiteboard" && state.activeBoard) openImageNamingForFile(file, "board", false);
            return;
          }
        }
      }
    });

    // Image Naming & Rename
    $("uploadImageName").addEventListener("input", () => {
      $("uploadConflictBox").style.display = "none";
      $("uploadOverwrite").checked = false;
      updateUploadPathPreview();
    });
    $("imageUploadForm").addEventListener("submit", submitImageUpload);
    $("imageRenameForm").addEventListener("submit", submitImageRename);
    $("newTaskForm").addEventListener("submit", submitNewTask);

    // General Notes Controls
    $("btnNewGeneralNote").addEventListener("click", createGeneralNote);
    $("btnEmptyNewGeneralNote").addEventListener("click", createGeneralNote);
    $("generalNoteSearch").addEventListener("input", (e) => {
      state.noteSearch = e.target.value;
      renderGeneralNotesList();
    });
    $("gnTitleInput").addEventListener("input", (e) => queueGeneralNoteSave({ title: e.target.value }));
    $("gnCategoryInput").addEventListener("change", (e) => queueGeneralNoteSave({ category: e.target.value.trim() || "Genel" }, true));
    $("btnPinGeneralNote").addEventListener("click", () => {
      const n = selectedGeneralNote();
      if (!n) return;
      const nextPinned = !n.pinned;
      queueGeneralNoteSave({ pinned: nextPinned }, true);
      $("btnPinGeneralNote").textContent = nextPinned ? "Sabiti kaldır" : "Sabitle";
      renderGeneralNotesList();
    });
    $("btnDeleteGeneralNote").addEventListener("click", async () => {
      const n = selectedGeneralNote();
      if (!n || !confirm(`'${n.title}' notu silinsin mi?`)) return;
      if (state.noteSaveTimer) {
        clearTimeout(state.noteSaveTimer);
        state.noteSaveTimer = null;
      }
      state.noteDirty = {};
      try {
        await api(`/api/notes/${encodeURIComponent(n.id)}`, { method: "DELETE" });
        state.generalNotes = state.generalNotes.filter((x) => x.id !== n.id);
        state.selectedNoteId = state.generalNotes.length ? state.generalNotes[0].id : null;
        renderGeneralNotesList();
        renderGeneralNoteDetail();
        showToast("Not silindi.");
      } catch (err) { showToast(err.message, "err"); }
    });

    // Settings Modal
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.tab;
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === target));
      });
    });
    $("cfgDeployment").addEventListener("change", (e) => {
      $("cfgAuthType").value = e.target.value === "cloud" ? "basic_email_token" : "bearer";
      $("cfgUserGroup").style.opacity = $("cfgAuthType").value === "bearer" ? "0.6" : "1";
    });
    $("cfgAuthType").addEventListener("change", () => {
      $("cfgUserGroup").style.opacity = $("cfgAuthType").value === "bearer" ? "0.6" : "1";
    });
    document.querySelectorAll(".chip-btn[data-jql]").forEach((btn) => {
      btn.addEventListener("click", () => ($("cfgJql").value = btn.dataset.jql));
    });
    $("btnClearToken").addEventListener("click", async () => {
      if (!confirm("Kayıtlı token temizlensin mi?")) return;
      try {
        state.config = await api("/api/config", { method: "PUT", body: { jira: { clear_token: true } } });
        populateSettingsForm();
        showToast("Token temizlendi.");
      } catch (err) { showToast(err.message, "err"); }
    });
    $("btnTestJira").addEventListener("click", testJiraConnection);
    $("btnSaveJiraOnly").addEventListener("click", () => saveJiraSettings(false));
    $("btnSaveAndSync").addEventListener("click", () => saveJiraSettings(true));

    // Statuses Tab in Settings (auto-saves immediately on add/edit/move/delete/reset)
    $("addStatusForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("newStatusName").value.trim();
      const category = $("newStatusCat").value;
      if (!name) return;
      if (state.draftStatuses.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
        showToast("Bu isimde bir durum zaten var.", "err");
        return;
      }
      state.draftStatuses.push({ name, category });
      $("newStatusName").value = "";
      renderSettingsStatuses();
      await persistDraftStatuses(true);
    });
    $("btnResetStatuses").addEventListener("click", async () => {
      state.draftStatuses = JSON.parse(JSON.stringify(DEFAULT_STATUS_LIST));
      renderSettingsStatuses();
      await persistDraftStatuses(true);
    });
    $("btnSaveStatuses").addEventListener("click", async () => {
      const ok = await persistDraftStatuses(true);
      if (ok) closeModal("modalSettings");
    });
    $("btnPickVaultFolder").addEventListener("click", async () => {
      try {
        const res = await api("/api/pick-folder", { method: "POST", body: {} });
        if (!res.cancelled && res.path) $("cfgVaultDir").value = res.path;
      } catch (err) { showToast(err.message, "err"); }
    });
    $("btnSaveVault").addEventListener("click", async () => {
      const path = $("cfgVaultDir").value.trim();
      if (!path) return;
      try {
        await flushPendingSave();
        await flushGeneralNoteSave();
        await flushBoardSave();
        await api("/api/config", { method: "PUT", body: { vault_dir: path } });
        state.generalNotes = [];
        state.selectedNoteId = null;
        state.boards = [];
        state.activeBoard = null;
        closeModal("modalSettings");
        await loadAll(false);
        if (state.activeView === "notes") await loadGeneralNotes();
        else if (state.activeView === "whiteboard") await loadBoards();
        showToast("Klasör güncellendi.");
      } catch (err) { showToast(err.message, "err"); }
    });
    $("btnOpenVaultInFinder").addEventListener("click", async () => {
      try { await api("/api/open-folder", { method: "POST", body: {} }); }
      catch (err) { showToast(err.message, "err"); }
    });
    $("btnSeedDemo").addEventListener("click", async () => {
      try {
        const res = await api("/api/demo/seed", { method: "POST", body: {} });
        state.tasks = res.tasks || [];
        refreshFilterOptions();
        if (!selectedTask() && state.tasks.length) state.selectedKey = state.tasks[0].key;
        renderCardList();
        renderDetail();
        showToast(`${res.created} örnek kart eklendi.`);
      } catch (err) { showToast(err.message, "err"); }
    });
    $("btnClearDemo").addEventListener("click", async () => {
      if (!confirm("Demo kartları temizlensin mi?")) return;
      try {
        const res = await api("/api/demo/clear", { method: "POST", body: {} });
        state.tasks = res.tasks || [];
        if (!selectedTask()) state.selectedKey = state.tasks.length ? state.tasks[0].key : null;
        refreshFilterOptions();
        renderCardList();
        renderDetail();
        showToast(`${res.removed} demo kart silindi.`);
      } catch (err) { showToast(err.message, "err"); }
    });

    // Global closes & shortcuts
    document.addEventListener("click", closePopovers);
    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.close));
    });
    document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeModal(backdrop.id);
      });
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        const anyModalOpen = [...document.querySelectorAll(".modal-backdrop")].some((m) => m.style.display !== "none");
        closePopovers();
        if (anyModalOpen) closeAllModals();
        else if (state.expandedPane) { state.expandedPane = null; applyPaneStates(); }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (state.activeView === "cards") flushPendingSave().then(() => showToast("Kaydedildi", "info", 1300));
        else if (state.activeView === "notes") flushGeneralNoteSave().then(() => showToast("Kaydedildi", "info", 1300));
      }
    });
  }

  // ---------- Global Safe Area, Keyboard Avoidance & Auto-Scroll to Focused Input ----------
  function isFocusableField(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (tag === "INPUT") {
      const t = (el.type || "text").toLowerCase();
      return !["checkbox", "radio", "button", "submit", "reset", "file", "hidden", "color"].includes(t);
    }
    return Boolean(el.isContentEditable);
  }

  function findScrollableAncestor(el) {
    let cur = el && el.isContentEditable ? el : el && el.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const style = window.getComputedStyle(cur);
      const oy = style.overflowY;
      if ((oy === "auto" || oy === "scroll" || oy === "overlay") && cur.scrollHeight > cur.clientHeight + 2) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function getTargetRectForScroll(el) {
    if (el.isContentEditable) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const rects = range.getClientRects();
        const caretRect = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
        if (caretRect && (caretRect.height > 0 || caretRect.top > 0)) {
          return {
            top: caretRect.top,
            bottom: caretRect.bottom || caretRect.top + 24,
            height: caretRect.height || 24,
          };
        }
        // Fallback to active block element (e.g. empty <p><br></p>) instead of jumping to editor bottom
        const node = range.startContainer;
        const blockEl = node && node.nodeType === 1 ? node : node && node.parentElement;
        if (blockEl && blockEl !== el && el.contains(blockEl)) {
          const bRect = blockEl.getBoundingClientRect();
          if (bRect && bRect.height > 0) return bRect;
        }
        return null;
      }
    }
    return el.getBoundingClientRect();
  }

  function ensureFocusedVisible(el, smooth = true) {
    if (!isFocusableField(el)) return;
    const container = findScrollableAncestor(el);
    if (!container) return;

    const vv = window.visualViewport;
    const vvt = vv ? vv.offsetTop : 0;
    const vvh = vv ? vv.height : window.innerHeight;
    const cRect = container.getBoundingClientRect();
    const tRect = getTargetRectForScroll(el);
    if (!tRect || !cRect.height) return;

    // Effective visible window inside the scroll container AND above the virtual keyboard
    const visibleTop = Math.max(cRect.top, vvt) + 16;
    const visibleBottom = Math.min(cRect.bottom, vvt + vvh) - 28;
    if (visibleBottom <= visibleTop) return;

    let delta = 0;
    if (tRect.bottom > visibleBottom) {
      // Push focused input cleanly above keyboard / modal bottom edge
      delta = tRect.bottom - visibleBottom;
    } else if (tRect.top < visibleTop) {
      delta = tRect.top - visibleTop;
    }

    if (Math.abs(delta) > 2) {
      const nextTop = Math.max(0, Math.min(container.scrollHeight - container.clientHeight, container.scrollTop + delta));
      if (typeof container.scrollTo === "function") {
        container.scrollTo({ top: nextTop, behavior: smooth ? "smooth" : "auto" });
      } else {
        container.scrollTop = nextTop;
      }
    }
  }

  let kbScrollTimer = null;
  function scheduleFocusScroll(el, smooth = true) {
    if (!isFocusableField(el)) return;
    requestAnimationFrame(() => ensureFocusedVisible(el, smooth));
    clearTimeout(kbScrollTimer);
    // Re-run after virtual keyboard slide-up animation finishes (iOS/Android ~250-300ms)
    kbScrollTimer = setTimeout(() => {
      if (document.activeElement === el) {
        ensureFocusedVisible(el, smooth);
      }
    }, 280);
  }

  function syncVisualViewport() {
    const vv = window.visualViewport;
    const root = document.documentElement.style;
    const vvh = vv ? Math.round(vv.height) : window.innerHeight;
    const vvt = vv ? Math.round(vv.offsetTop) : 0;
    const kbInset = vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;

    root.setProperty("--vvh", `${vvh}px`);
    root.setProperty("--vvt", `${vvt}px`);
    root.setProperty("--kb-inset", `${kbInset}px`);
    document.body.classList.toggle("keyboard-open", kbInset > 80);

    if (document.activeElement && isFocusableField(document.activeElement)) {
      ensureFocusedVisible(document.activeElement, false);
    }
  }

  function initViewportAndKeyboardAvoidance() {
    syncVisualViewport();
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", syncVisualViewport);
      window.visualViewport.addEventListener("scroll", syncVisualViewport);
    }
    window.addEventListener("resize", syncVisualViewport);

    // Auto-scroll ANY focused input/textarea/select/contenteditable into view above keyboard
    document.addEventListener("focusin", (e) => {
      if (isFocusableField(e.target)) {
        scheduleFocusScroll(e.target, true);
      }
    });

    // Keep typing caret visible when typing near bottom of a long contenteditable/textarea
    document.addEventListener("input", (e) => {
      if (isFocusableField(e.target)) {
        ensureFocusedVisible(e.target, false);
      }
    });
  }

  initViewportAndKeyboardAvoidance();
  initSplitters();
  bindEvents();
  loadAll(false).catch((err) => showToast(`Başlatma hatası: ${err.message}`, "err", 5000));
})();
