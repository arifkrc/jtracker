/* JiraNote Rich WYSIWYG Editor — Google Docs-style formatting + flexible image text wrapping */

(function (global) {
  "use strict";

  const FONT_FAMILIES = [
    { label: "Varsayılan", value: "" },
    { label: "Sans", value: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' },
    { label: "Serif", value: 'Georgia, "Times New Roman", serif' },
    { label: "Mono", value: '"SF Mono", ui-monospace, Menlo, Consolas, monospace' },
    { label: "Yuvarlak", value: '"Avenir Next", "Nunito", ui-rounded, sans-serif' },
  ];

  const FONT_SIZES = [
    { label: "12", value: "2" },
    { label: "14", value: "3" },
    { label: "16", value: "4" },
    { label: "20", value: "5" },
    { label: "24", value: "6" },
  ];

  function looksLikeHtml(str) {
    return /<(p|div|h[1-6]|ul|ol|li|figure|img|strong|em|blockquote|br|span|table)\b/i.test(str || "");
  }

  const ALLOWED_TAGS = new Set([
    "P", "DIV", "BR", "SPAN", "STRONG", "B", "EM", "I", "U", "S", "DEL",
    "H1", "H2", "H3", "H4", "H5", "H6",
    "UL", "OL", "LI", "BLOCKQUOTE", "PRE", "CODE", "HR",
    "FIGURE", "FIGCAPTION", "IMG", "A", "INPUT",
    "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "FONT",
  ]);

  const SAFE_STYLE_PROPS = new Set([
    "color", "background-color", "font-family", "font-size", "text-align", "width",
  ]);

  function isSafeRichUrl(raw) {
    const u = String(raw || "").trim();
    if (!u) return false;
    return /^(https?:|mailto:|\/vault-files\/|\.?\/?images\/)/i.test(u);
  }

  function isSafeImageSrc(raw) {
    const u = String(raw || "").trim();
    if (isSafeRichUrl(u)) return true;
    // Allow raster base64 images for serverless browser mode (explicitly exclude SVG to prevent XSS)
    return /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(u);
  }

  function sanitizeStyleAttr(rawStyle) {
    const kept = [];
    String(rawStyle || "").split(";").forEach((decl) => {
      const idx = decl.indexOf(":");
      if (idx === -1) return;
      const prop = decl.slice(0, idx).trim().toLowerCase();
      const val = decl.slice(idx + 1).trim();
      if (!SAFE_STYLE_PROPS.has(prop)) return;
      if (/expression\s*\(|javascript:|url\s*\(/i.test(val)) return;
      kept.push(`${prop}: ${val}`);
    });
    return kept.join("; ");
  }

  function sanitizeRichHtml(rawHtml) {
    if (!rawHtml) return "";
    const doc = new DOMParser().parseFromString(`<div>${rawHtml}</div>`, "text/html");
    const root = doc.body.firstElementChild;
    if (!root) return "";

    function cleanNode(node) {
      if (node.nodeType === 3) return; // Text node
      if (node.nodeType !== 1) {
        node.remove();
        return;
      }
      const tag = node.tagName.toUpperCase();
      if (["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH", "LINK", "META"].includes(tag)) {
        node.remove();
        return;
      }
      if (!ALLOWED_TAGS.has(tag)) {
        const frag = doc.createDocumentFragment();
        while (node.firstChild) frag.appendChild(node.firstChild);
        node.replaceWith(frag);
        return;
      }

      // Clean attributes
      [...node.attributes].forEach((attr) => {
        const name = attr.name.toLowerCase();
        const val = attr.value;
        if (name.startsWith("on")) {
          node.removeAttribute(attr.name);
          return;
        }
        if (name === "style") {
          const cleanCss = sanitizeStyleAttr(val);
          if (cleanCss) node.setAttribute("style", cleanCss);
          else node.removeAttribute("style");
          return;
        }
        if (name === "class") {
          const safeClasses = val.split(/\s+/).filter((c) => /^rt-[a-z0-9_-]+$|^checked$|^task-item$/i.test(c));
          if (safeClasses.length) node.setAttribute("class", safeClasses.join(" "));
          else node.removeAttribute("class");
          return;
        }
        if (tag === "A" && (name === "href" || name === "target" || name === "rel")) {
          if (name === "href" && !isSafeRichUrl(val)) {
            node.setAttribute("href", "#");
          }
          return;
        }
        if (tag === "IMG" && (name === "src" || name === "alt" || name === "title")) {
          if (name === "src" && !isSafeImageSrc(val)) {
            node.removeAttribute("src");
          }
          return;
        }
        if (tag === "INPUT") {
          if (name === "type" && val.toLowerCase() === "checkbox") return;
          if (name === "checked") return;
          node.removeAttribute(attr.name);
          return;
        }
        if (tag === "FONT" && (name === "face" || name === "size" || name === "color")) {
          return;
        }
        if (name === "contenteditable" && (tag === "FIGURE" || tag === "FIGCAPTION")) {
          return;
        }
        node.removeAttribute(attr.name);
      });

      if (tag === "INPUT" && (node.getAttribute("type") || "").toLowerCase() !== "checkbox") {
        node.remove();
        return;
      }
      if (tag === "A") {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }

      [...node.childNodes].forEach(cleanNode);
    }

    [...root.childNodes].forEach(cleanNode);
    return root.innerHTML;
  }

  function resolveImagesToUrl(html, urlPrefix) {
    if (!html || !urlPrefix) return html || "";
    return html.replace(/(src=["'])(?:\.\/)?images\/([^"']+)(["'])/gi, (_, pre, fname, post) => {
      return `${pre}${urlPrefix}/images/${fname}${post}`;
    });
  }

  function normalizeImagesToRelative(html, urlPrefix) {
    if (!html || !urlPrefix) return html || "";
    const escaped = urlPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(src=["'])${escaped}/images/([^"'?]+)(?:\\?[^"']*)?(["'])`, "gi");
    return html.replace(re, "$1./images/$2$3");
  }

  class RichEditor {
    constructor(opts) {
      this.toolbarEl = opts.toolbarEl;
      this.editorEl = opts.editorEl;
      this.onChange = opts.onChange || (() => {});
      this.onRequestImage = opts.onRequestImage || (() => {});
      this.onLightbox = opts.onLightbox || (() => {});
      this.onOutlineChange = opts.onOutlineChange || (() => {});
      this.urlPrefix = "";
      this.savedRange = null;
      this.selectedFigure = null;
      this.imgBar = null;

      this._buildToolbar();
      this._buildImageFloatBar();
      this._bindEditorEvents();
    }

    _buildToolbar() {
      const tb = this.toolbarEl;
      tb.className = "rt-toolbar";
      tb.innerHTML = `
        <select class="rt-select rt-block" title="Başlık / Metin stili">
          <option value="P">Normal</option>
          <option value="H1">Başlık 1</option>
          <option value="H2">Başlık 2</option>
          <option value="H3">Başlık 3</option>
          <option value="BLOCKQUOTE">Alıntı</option>
        </select>
        <select class="rt-select rt-font" title="Yazı tipi">
          ${FONT_FAMILIES.map((f) => `<option value="${f.value.replace(/"/g, "&quot;")}">${f.label}</option>`).join("")}
        </select>
        <select class="rt-select rt-size" title="Yazı boyutu">
          <option value="">Boyut</option>
          ${FONT_SIZES.map((s) => `<option value="${s.value}">${s.label}px</option>`).join("")}
        </select>
        <span class="rt-sep"></span>
        <button type="button" class="rt-btn" data-cmd="bold" title="Kalın (Cmd+B)"><strong>B</strong></button>
        <button type="button" class="rt-btn" data-cmd="italic" title="İtalik (Cmd+I)"><em>I</em></button>
        <button type="button" class="rt-btn" data-cmd="underline" title="Altı çizili (Cmd+U)"><u>U</u></button>
        <button type="button" class="rt-btn" data-cmd="strikeThrough" title="Üstü çizili"><s>S</s></button>
        <label class="rt-color-btn" title="Yazı rengi">
          <span>A</span>
          <input type="color" class="rt-color-input" value="#172b4d" />
        </label>
        <button type="button" class="rt-btn" data-act="highlight" title="Sarı vurgu">
          <span class="rt-hl-mark">H</span>
        </button>
        <span class="rt-sep"></span>
        <button type="button" class="rt-btn" data-cmd="insertUnorderedList" title="Madde listesi">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/></svg>
        </button>
        <button type="button" class="rt-btn" data-cmd="insertOrderedList" title="Numaralı liste">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/></svg>
        </button>
        <button type="button" class="rt-btn" data-act="checklist" title="Yapılacak kutusu ekle">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="6" height="6" rx="1"/><path d="m5 8 1.2 1.2L8.5 7"/><path d="M13 8h8M13 16h8M3 15h6"/></svg>
        </button>
        <span class="rt-sep"></span>
        <button type="button" class="rt-btn" data-cmd="justifyLeft" title="Sola hizala">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M3 12h12M3 18h15"/></svg>
        </button>
        <button type="button" class="rt-btn" data-cmd="justifyCenter" title="Ortala">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M6 12h12M4 18h16"/></svg>
        </button>
        <button type="button" class="rt-btn" data-cmd="justifyRight" title="Sağa hizala">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M9 12h12M6 18h15"/></svg>
        </button>
        <span class="rt-sep"></span>
        <button type="button" class="rt-btn rt-btn-img" data-act="image" title="Görsel ekle (yazı hizalanabilir)">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
          <span>Görsel</span>
        </button>
      `;

      // Prevent toolbar clicks from stealing selection
      tb.addEventListener("mousedown", (e) => {
        if (e.target.tagName !== "SELECT" && e.target.tagName !== "INPUT") {
          e.preventDefault();
        }
      });

      tb.querySelector(".rt-block").addEventListener("change", (e) => {
        this._restoreSelection();
        this._unwrapChecklistIfInside();
        document.execCommand("formatBlock", false, e.target.value);
        this._emitChange();
      });

      tb.querySelector(".rt-font").addEventListener("change", (e) => {
        if (!e.target.value) return;
        this._restoreSelection();
        document.execCommand("fontName", false, e.target.value);
        this._emitChange();
      });

      tb.querySelector(".rt-size").addEventListener("change", (e) => {
        if (!e.target.value) return;
        this._restoreSelection();
        document.execCommand("fontSize", false, e.target.value);
        e.target.value = "";
        this._emitChange();
      });

      tb.querySelector(".rt-color-input").addEventListener("input", (e) => {
        this._restoreSelection();
        document.execCommand("foreColor", false, e.target.value);
        this._emitChange();
      });

      tb.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-cmd], [data-act]");
        if (!btn) return;
        const cmd = btn.dataset.cmd;
        const act = btn.dataset.act;
        if (cmd) {
          this._restoreSelection();
          if (cmd === "insertOrderedList" || cmd === "insertUnorderedList") {
            this._unwrapChecklistIfInside();
          }
          document.execCommand(cmd, false, null);
          this._saveSelection();
          this._emitChange();
        } else if (act === "highlight") {
          this._restoreSelection();
          const cur = document.queryCommandValue("hiliteColor");
          const clear = cur && (cur.includes("254, 240") || cur.includes("254, 249"));
          document.execCommand("hiliteColor", false, clear ? "transparent" : "#fef08a");
          this._emitChange();
        } else if (act === "checklist") {
          this._insertChecklistItem();
        } else if (act === "image") {
          this._saveSelection();
          this.onRequestImage(this);
        }
      });
    }

    _buildImageFloatBar() {
      const bar = document.createElement("div");
      bar.className = "rt-img-floatbar";
      bar.style.display = "none";
      bar.innerHTML = `
        <button type="button" data-align="left" title="Sola yasla — yazı sağdan akar">Sol akış</button>
        <button type="button" data-align="center" title="Ortala">Ortala</button>
        <button type="button" data-align="right" title="Sağa yasla — yazı soldan akar">Sağ akış</button>
        <button type="button" data-align="full" title="Tam genişlik">Tam</button>
        <span class="rt-sep"></span>
        <button type="button" data-width="28%">S</button>
        <button type="button" data-width="45%">M</button>
        <button type="button" data-width="70%">L</button>
        <button type="button" data-width="100%">100%</button>
        <span class="rt-sep"></span>
        <button type="button" data-imgact="zoom" title="Büyüt">Büyüt</button>
        <button type="button" data-imgact="delete" class="danger" title="Görseli kaldır">Sil</button>
      `;

      bar.addEventListener("mousedown", (e) => e.preventDefault());
      bar.addEventListener("click", (e) => {
        const btn = e.target.closest("button");
        if (!btn || !this.selectedFigure) return;
        const fig = this.selectedFigure;
        if (btn.dataset.align) {
          fig.classList.remove("rt-align-left", "rt-align-center", "rt-align-right", "rt-align-full");
          fig.classList.add(`rt-align-${btn.dataset.align}`);
          if (btn.dataset.align === "full") {
            fig.style.width = "100%";
          } else if (fig.style.width === "100%" || !fig.style.width) {
            fig.style.width = btn.dataset.align === "center" ? "65%" : "42%";
          }
          this._positionImageBar(fig);
          this._emitChange();
        } else if (btn.dataset.width) {
          fig.style.width = btn.dataset.width;
          this._positionImageBar(fig);
          this._emitChange();
        } else if (btn.dataset.imgact === "zoom") {
          const img = fig.querySelector("img");
          if (img) this.onLightbox(img.src, img.alt || "");
        } else if (btn.dataset.imgact === "delete") {
          fig.remove();
          this.hideImageBar();
          this._emitChange();
        }
      });

      document.body.appendChild(bar);
      this.imgBar = bar;
    }

    _bindEditorEvents() {
      const ed = this.editorEl;
      ed.contentEditable = "true";
      ed.classList.add("rt-editor");

      ed.addEventListener("input", () => {
        this._emitChange();
      });

      ed.addEventListener("scroll", () => {
        if (this.selectedFigure) this.hideImageBar();
      });

      ed.addEventListener("keyup", () => {
        this._saveSelection();
        this._syncToolbarState();
      });
      ed.addEventListener("mouseup", () => {
        this._saveSelection();
        this._syncToolbarState();
      });

      // Clean Enter handling inside checklist items (never nest checkboxes!)
      ed.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.shiftKey) return;
        const item = this._currentChecklistItem();
        if (!item) return;
        e.preventDefault();
        const span = item.querySelector(".rt-check-text") || item.querySelector("span");
        const txt = (span ? span.textContent : "").trim();
        if (!txt) {
          // Empty checklist item -> exit checklist cleanly into a normal paragraph
          const p = document.createElement("p");
          p.innerHTML = "<br>";
          item.replaceWith(p);
          this._placeCaretInside(p, false);
        } else {
          // Create a clean sibling checklist item right below
          const next = this._createChecklistNode("");
          item.insertAdjacentElement("afterend", next);
          const nextSpan = next.querySelector(".rt-check-text");
          this._placeCaretInside(nextSpan, false);
        }
        this._saveSelection();
        this._emitChange();
      });

      // Interactive checkboxes inside contenteditable
      ed.addEventListener("change", (e) => {
        const cb = e.target.closest('input[type="checkbox"]');
        if (!cb) return;
        if (cb.checked) cb.setAttribute("checked", "checked");
        else cb.removeAttribute("checked");
        const row = cb.closest(".rt-check-item");
        if (row) row.classList.toggle("checked", cb.checked);
        this._emitChange();
      });

      // Clicking an image selects its figure & shows alignment/wrap controls
      ed.addEventListener("click", (e) => {
        const img = e.target.closest("img");
        if (img && ed.contains(img)) {
          let fig = img.closest("figure.rt-figure");
          if (!fig) {
            fig = document.createElement("figure");
            fig.className = "rt-figure rt-align-center";
            fig.style.width = "60%";
            fig.contentEditable = "false";
            img.parentNode.insertBefore(fig, img);
            fig.appendChild(img);
          }
          this._selectFigure(fig);
          return;
        }
        this.hideImageBar();
      });

      ed.addEventListener("dblclick", (e) => {
        const img = e.target.closest("img");
        if (img && ed.contains(img)) {
          this.onLightbox(img.src, img.alt || "");
        }
      });

      // Paste image intercepts cleanly into mandatory naming modal
      ed.addEventListener("paste", (e) => {
        const items = (e.clipboardData && e.clipboardData.items) || [];
        for (const item of items) {
          if (item.type && item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (file) {
              e.preventDefault();
              this._saveSelection();
              this.onRequestImage(this, file);
              return;
            }
          }
        }
      });

      this._onDocClick = (e) => {
        if (
          this.selectedFigure &&
          !this.imgBar.contains(e.target) &&
          !this.selectedFigure.contains(e.target)
        ) {
          this.hideImageBar();
        }
      };
      this._onWinResize = () => {
        if (this.selectedFigure) this.hideImageBar();
      };
      this._onSelectionChange = () => {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && this.editorEl.contains(sel.getRangeAt(0).commonAncestorContainer)) {
          this._syncToolbarState();
        }
      };
      document.addEventListener("click", this._onDocClick);
      window.addEventListener("resize", this._onWinResize);
      document.addEventListener("selectionchange", this._onSelectionChange);
    }

    _syncToolbarState() {
      const tb = this.toolbarEl;
      if (!tb) return;
      ["bold", "italic", "underline", "strikeThrough", "insertUnorderedList", "insertOrderedList"].forEach((cmd) => {
        const btn = tb.querySelector(`[data-cmd="${cmd}"]`);
        if (!btn) return;
        try {
          btn.classList.toggle("active", document.queryCommandState(cmd));
        } catch {
          // ignore
        }
      });
      const blockSel = tb.querySelector(".rt-block");
      if (blockSel) {
        try {
          const val = String(document.queryCommandValue("formatBlock") || "P").toUpperCase().replace(/[<>]/g, "");
          if (["P", "H1", "H2", "H3", "BLOCKQUOTE"].includes(val)) {
            blockSel.value = val;
          } else {
            blockSel.value = "P";
          }
        } catch {
          // ignore
        }
      }
    }

    destroy() {
      this.hideImageBar();
      if (this._onDocClick) document.removeEventListener("click", this._onDocClick);
      if (this._onWinResize) window.removeEventListener("resize", this._onWinResize);
      if (this._onSelectionChange) document.removeEventListener("selectionchange", this._onSelectionChange);
      if (this.imgBar && this.imgBar.parentNode) this.imgBar.remove();
    }

    _selectFigure(fig) {
      if (this.selectedFigure && this.selectedFigure !== fig) {
        this.selectedFigure.classList.remove("rt-selected");
      }
      this.selectedFigure = fig;
      fig.classList.add("rt-selected");
      this._positionImageBar(fig);
    }

    _positionImageBar(fig) {
      if (!fig || !this.imgBar) return;
      const rect = fig.getBoundingClientRect();
      this.imgBar.style.display = "flex";
      const barW = this.imgBar.offsetWidth || 380;
      const left = Math.max(12, Math.min(window.innerWidth - barW - 12, rect.left + rect.width / 2 - barW / 2));
      const top = Math.max(12, rect.top - 44);
      this.imgBar.style.left = `${left}px`;
      this.imgBar.style.top = `${top}px`;

      // Highlight active alignment
      const aligns = ["left", "center", "right", "full"];
      aligns.forEach((a) => {
        const b = this.imgBar.querySelector(`[data-align="${a}"]`);
        if (b) b.classList.toggle("active", fig.classList.contains(`rt-align-${a}`));
      });
    }

    hideImageBar() {
      if (this.selectedFigure) {
        this.selectedFigure.classList.remove("rt-selected");
        this.selectedFigure = null;
      }
      if (this.imgBar) this.imgBar.style.display = "none";
    }

    _saveSelection() {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        if (this.editorEl.contains(range.commonAncestorContainer)) {
          this.savedRange = range.cloneRange();
        }
      }
    }

    _restoreSelection() {
      this.editorEl.focus();
      if (this.savedRange) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(this.savedRange);
      }
    }

    _findDirectChild(node) {
      let cur = node && node.nodeType === 3 ? node.parentElement : node;
      while (cur && cur !== this.editorEl && cur.parentElement !== this.editorEl) {
        cur = cur.parentElement;
      }
      return cur && cur.parentElement === this.editorEl ? cur : null;
    }

    _currentChecklistItem() {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return null;
      const node = sel.getRangeAt(0).startContainer;
      const el = node.nodeType === 3 ? node.parentElement : node;
      return el && this.editorEl.contains(el) ? el.closest(".rt-check-item") : null;
    }

    _unwrapChecklistIfInside() {
      const item = this._currentChecklistItem();
      if (!item) return;
      const span = item.querySelector(".rt-check-text") || item.querySelector("span");
      const p = document.createElement("p");
      p.textContent = (span ? span.textContent : item.textContent || "").trim() || "\u00A0";
      item.replaceWith(p);
      this._placeCaretInside(p, false);
      this._saveSelection();
    }

    _createChecklistNode(initialText = "Yapılacak madde") {
      const div = document.createElement("div");
      div.className = "rt-check-item";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      const span = document.createElement("span");
      span.className = "rt-check-text";
      if (initialText) span.textContent = initialText;
      else span.innerHTML = "<br>";
      div.appendChild(cb);
      div.appendChild(span);
      return div;
    }

    _placeCaretInside(el, selectAll = false) {
      if (!el) return;
      this.editorEl.focus();
      const range = document.createRange();
      if (selectAll) {
        range.selectNodeContents(el);
      } else {
        range.selectNodeContents(el);
        range.collapse(false);
      }
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      this.savedRange = range.cloneRange();
    }

    _insertChecklistItem() {
      this._restoreSelection();
      const sel = window.getSelection();
      const anchorNode = sel && sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
      const directBlock = this._findDirectChild(anchorNode);
      const item = this._createChecklistNode("Yapılacak madde");

      if (directBlock) {
        // Always insert as a clean top-level sibling — NEVER inside <ol>, <ul>, or another checklist!
        directBlock.insertAdjacentElement("afterend", item);
      } else {
        this.editorEl.appendChild(item);
      }

      const span = item.querySelector(".rt-check-text");
      this._placeCaretInside(span, true);
      this._emitChange();
    }

    insertImage(url, caption, align = "center", width = "60%") {
      if (!isSafeImageSrc(url)) return;
      this._restoreSelection();
      const safeCap = String(caption || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      const safeUrl = String(url || "").replace(/"/g, "&quot;");
      const figHtml = `<figure class="rt-figure rt-align-${align}" style="width: ${width};" contenteditable="false"><img src="${safeUrl}" alt="${safeCap}" />${
        safeCap ? `<figcaption contenteditable="true">${safeCap}</figcaption>` : ""
      }</figure><p><br></p>`;
      document.execCommand("insertHTML", false, figHtml);
      this._emitChange();
    }

    setContent(rawContent, urlPrefix, taskKeyForMd = "") {
      this.urlPrefix = urlPrefix || "";
      this.hideImageBar();
      const raw = String(rawContent || "").trim();
      if (!raw) {
        this.editorEl.innerHTML = "";
        this.onOutlineChange([]);
        return;
      }
      let html = "";
      if (looksLikeHtml(raw)) {
        html = sanitizeRichHtml(resolveImagesToUrl(raw, this.urlPrefix));
      } else if (global.JiraNoteMD) {
        // Convert existing Markdown seamlessly into clean editable HTML
        html = global.JiraNoteMD.renderMarkdown(raw, {
          taskKey: taskKeyForMd,
          interactiveChecks: true,
          emptyText: "",
        });
        // Convert task-item checkboxes to editable rt-check-item style
        html = html.replace(/class="task-item(\s+checked)?"/g, 'class="rt-check-item$1"');
      } else {
        html = `<p>${String(raw).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>`;
      }
      this.editorEl.innerHTML = html;
      this._healNestedChecklists();
      // Ensure figures are non-editable wrappers with editable captions
      this.editorEl.querySelectorAll("figure.rt-figure").forEach((f) => {
        f.contentEditable = "false";
        const cap = f.querySelector("figcaption");
        if (cap) cap.contentEditable = "true";
      });
      this.onOutlineChange(this.extractHeadings());
    }

    _healNestedChecklists() {
      // Flatten any corrupted nested .rt-check-item (e.g. inside <ol>, <li>, <p>, or another checklist)
      const nested = [...this.editorEl.querySelectorAll(".rt-check-item")].filter(
        (el) => el.parentElement !== this.editorEl
      );
      if (!nested.length) return;
      nested.forEach((item) => {
        const direct = this._findDirectChild(item);
        const cb = item.querySelector('input[type="checkbox"]');
        const checked = Boolean(cb && (cb.checked || cb.hasAttribute("checked")));
        // Extract direct text excluding any deeper nested .rt-check-item
        const clone = item.cloneNode(true);
        clone.querySelectorAll(".rt-check-item, input[type='checkbox']").forEach((x) => x.remove());
        const txt = (clone.textContent || "").trim();
        item.remove();
        if (!txt) return;
        const clean = this._createChecklistNode(txt);
        if (checked) {
          clean.classList.add("checked");
          const ncb = clean.querySelector('input[type="checkbox"]');
          ncb.checked = true;
          ncb.setAttribute("checked", "checked");
        }
        if (direct && direct.parentElement === this.editorEl) {
          direct.insertAdjacentElement("afterend", clean);
        } else {
          this.editorEl.appendChild(clean);
        }
      });
      // Remove empty leftover <ol>/<ul>/<p> shells
      this.editorEl.querySelectorAll("ol, ul, li, p").forEach((el) => {
        if (!el.textContent.trim() && !el.querySelector("img, input, br")) el.remove();
      });
    }

    getContent() {
      // Clone to remove temporary UI selection classes before saving
      const clone = this.editorEl.cloneNode(true);
      clone.querySelectorAll(".rt-selected").forEach((el) => el.classList.remove("rt-selected"));
      // Sync checkbox DOM attribute state
      const origCbs = this.editorEl.querySelectorAll('input[type="checkbox"]');
      const cloneCbs = clone.querySelectorAll('input[type="checkbox"]');
      origCbs.forEach((cb, i) => {
        if (!cloneCbs[i]) return;
        if (cb.checked) cloneCbs[i].setAttribute("checked", "checked");
        else cloneCbs[i].removeAttribute("checked");
      });
      const html = clone.innerHTML.trim();
      if (html === "<br>" || html === "<p><br></p>") return "";
      return normalizeImagesToRelative(html, this.urlPrefix);
    }

    extractHeadings() {
      const list = [];
      this.editorEl.querySelectorAll("h1, h2, h3").forEach((el) => {
        const text = (el.textContent || "").trim();
        if (text) {
          list.push({ level: Number(el.tagName[1]), text, el });
        }
      });
      return list;
    }

    _emitChange() {
      this.onOutlineChange(this.extractHeadings());
      this.onChange(this.getContent());
    }
  }

  global.JiraNoteRichEditor = RichEditor;
})(window);
