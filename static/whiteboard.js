/* JiraNote Infinite Freespace Whiteboard (Excalidraw-inspired) */

(function (global) {
  "use strict";

  const STROKE_COLORS = ["#172b4d", "#1a73e8", "#0b8043", "#d93025", "#e37400", "#8e24aa"];
  const FILL_COLORS = ["transparent", "#e8f0fe", "#e6f4ea", "#fef9c3", "#fce8e6", "#f3e8ff", "#ffffff"];

  function uid() {
    return "el_" + Math.random().toString(36).slice(2, 10);
  }

  class Whiteboard {
    constructor(opts) {
      this.container = opts.container;
      this.canvas = opts.canvas;
      this.ctx = this.canvas.getContext("2d");
      this.onChange = opts.onChange || (() => {});
      this.onRequestImage = opts.onRequestImage || (() => {});

      this.elements = [];
      this.viewport = { x: 0, y: 0, zoom: 1 };
      this.tool = "select";
      this.strokeColor = "#172b4d";
      this.fillColor = "#e8f0fe";
      this.strokeWidth = 2;

      this.selectedId = null;
      this.history = [];
      this.redoStack = [];
      this.imageCache = new Map();

      this._isDragging = false;
      this._mode = null; // "pan" | "move" | "resize" | "draw"
      this._startWorld = null;
      this._startScreen = null;
      this._origViewport = null;
      this._origEl = null;
      this._draftEl = null;
      this._spaceDown = false;
      this._textEditor = null;

      this._bindEvents();
      this.resize();
    }

    resize() {
      const rect = this.container.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = window.devicePixelRatio || 1;
      this.canvas.width = Math.round(rect.width * dpr);
      this.canvas.height = Math.round(rect.height * dpr);
      this.canvas.style.width = `${rect.width}px`;
      this.canvas.style.height = `${rect.height}px`;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.render();
    }

    load(board) {
      this.elements = JSON.parse(JSON.stringify((board && board.elements) || []));
      this.viewport = Object.assign({ x: 0, y: 0, zoom: 1 }, (board && board.viewport) || {});
      this.selectedId = null;
      this.history = [];
      this.redoStack = [];
      this._closeInlineEditor();
      this.resize();
      this.render();
    }

    setTool(tool) {
      this.tool = tool;
      this._updateCursor();
      if (tool === "image") {
        this.onRequestImage(this);
        this.tool = "select";
      }
    }

    setStyle(patch) {
      if (patch.strokeColor !== undefined) this.strokeColor = patch.strokeColor;
      if (patch.fillColor !== undefined) this.fillColor = patch.fillColor;
      if (patch.strokeWidth !== undefined) this.strokeWidth = Number(patch.strokeWidth) || 2;
      const sel = this._getSelected();
      if (sel) {
        this._pushHistory();
        if (patch.strokeColor !== undefined) sel.stroke = patch.strokeColor;
        if (patch.fillColor !== undefined && sel.type !== "arrow" && sel.type !== "line" && sel.type !== "pen") {
          sel.fill = patch.fillColor;
        }
        if (patch.strokeWidth !== undefined) sel.strokeWidth = this.strokeWidth;
        this.render();
        this._emitChange();
      }
    }

    zoomBy(factor) {
      const rect = this.container.getBoundingClientRect();
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      this._zoomAt(cx, cy, factor);
    }

    resetView() {
      this.viewport = { x: 0, y: 0, zoom: 1 };
      this.render();
      this._emitChange();
    }

    undo() {
      if (!this.history.length) return;
      this.redoStack.push(JSON.stringify(this.elements));
      this.elements = JSON.parse(this.history.pop());
      this.selectedId = null;
      this.render();
      this._emitChange();
    }

    redo() {
      if (!this.redoStack.length) return;
      this.history.push(JSON.stringify(this.elements));
      this.elements = JSON.parse(this.redoStack.pop());
      this.selectedId = null;
      this.render();
      this._emitChange();
    }

    deleteSelected() {
      if (!this.selectedId) return;
      this._pushHistory();
      this.elements = this.elements.filter((e) => e.id !== this.selectedId);
      this.selectedId = null;
      this.render();
      this._emitChange();
    }

    clearAll() {
      if (!this.elements.length) return;
      this._pushHistory();
      this.elements = [];
      this.selectedId = null;
      this.render();
      this._emitChange();
    }

    addImage(url, label = "") {
      const rect = this.container.getBoundingClientRect();
      const center = this.screenToWorld(rect.width / 2, rect.height / 2);
      const img = new Image();
      img.onload = () => {
        const maxW = 360;
        const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
        const w = Math.max(80, Math.round(img.naturalWidth * scale));
        const h = Math.max(60, Math.round(img.naturalHeight * scale));
        this.imageCache.set(url, img);
        this._pushHistory();
        const el = {
          id: uid(),
          type: "image",
          x: Math.round(center.x - w / 2),
          y: Math.round(center.y - h / 2),
          w,
          h,
          src: url,
          label,
        };
        this.elements.push(el);
        this.selectedId = el.id;
        this.tool = "select";
        this.render();
        this._emitChange();
      };
      img.src = url;
    }

    exportPng(filename = "whiteboard.png") {
      const prevSel = this.selectedId;
      this.selectedId = null;
      this.render();
      const link = document.createElement("a");
      link.download = filename;
      link.href = this.canvas.toDataURL("image/png");
      link.click();
      this.selectedId = prevSel;
      this.render();
    }

    // ---------- Coordinate Transforms ----------
    screenToWorld(sx, sy) {
      return {
        x: (sx - this.viewport.x) / this.viewport.zoom,
        y: (sy - this.viewport.y) / this.viewport.zoom,
      };
    }

    worldToScreen(wx, wy) {
      return {
        x: wx * this.viewport.zoom + this.viewport.x,
        y: wy * this.viewport.zoom + this.viewport.y,
      };
    }

    _pushHistory() {
      this.history.push(JSON.stringify(this.elements));
      if (this.history.length > 60) this.history.shift();
      this.redoStack = [];
    }

    _emitChange() {
      this.onChange({ elements: this.elements, viewport: this.viewport });
    }

    _getSelected() {
      return this.elements.find((e) => e.id === this.selectedId) || null;
    }

    _updateCursor() {
      if (this._spaceDown || this.tool === "pan") {
        this.canvas.style.cursor = this._isDragging ? "grabbing" : "grab";
      } else if (this.tool === "select") {
        this.canvas.style.cursor = "default";
      } else if (this.tool === "text") {
        this.canvas.style.cursor = "text";
      } else {
        this.canvas.style.cursor = "crosshair";
      }
    }

    _zoomAt(sx, sy, factor) {
      const before = this.screenToWorld(sx, sy);
      const nextZoom = Math.max(0.25, Math.min(3.0, this.viewport.zoom * factor));
      this.viewport.zoom = nextZoom;
      this.viewport.x = sx - before.x * nextZoom;
      this.viewport.y = sy - before.y * nextZoom;
      this.render();
      if (this.onZoomChange) this.onZoomChange(nextZoom);
    }

    _bounds(el) {
      if (el.type === "arrow" || el.type === "line") {
        const minX = Math.min(el.x, el.x2);
        const minY = Math.min(el.y, el.y2);
        return { x: minX, y: minY, w: Math.max(12, Math.abs(el.x2 - el.x)), h: Math.max(12, Math.abs(el.y2 - el.y)) };
      }
      if (el.type === "pen") {
        const pts = el.points || [];
        if (!pts.length) return { x: 0, y: 0, w: 1, h: 1 };
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        pts.forEach((p) => {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        });
        return { x: minX - 4, y: minY - 4, w: Math.max(12, maxX - minX + 8), h: Math.max(12, maxY - minY + 8) };
      }
      return { x: el.x, y: el.y, w: el.w || 120, h: el.h || 40 };
    }

    _hitTest(wx, wy) {
      for (let i = this.elements.length - 1; i >= 0; i--) {
        const el = this.elements[i];
        const b = this._bounds(el);
        const pad = 6 / this.viewport.zoom;
        if (wx >= b.x - pad && wx <= b.x + b.w + pad && wy >= b.y - pad && wy <= b.y + b.h + pad) {
          return el;
        }
      }
      return null;
    }

    _hitResizeHandle(el, wx, wy) {
      if (!el || el.type === "pen") return false;
      const b = this._bounds(el);
      const hx = el.type === "arrow" || el.type === "line" ? el.x2 : b.x + b.w;
      const hy = el.type === "arrow" || el.type === "line" ? el.y2 : b.y + b.h;
      const tol = 10 / this.viewport.zoom;
      return Math.abs(wx - hx) <= tol && Math.abs(wy - hy) <= tol;
    }

    // ---------- Events ----------
    _bindEvents() {
      const c = this.canvas;

      c.addEventListener("mousedown", (e) => {
        this._closeInlineEditor();
        const rect = c.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const w = this.screenToWorld(sx, sy);

        this._isDragging = true;
        this._startScreen = { x: sx, y: sy };
        this._startWorld = w;

        if (e.button === 1 || this._spaceDown || this.tool === "pan") {
          this._mode = "pan";
          this._origViewport = { ...this.viewport };
          this._updateCursor();
          return;
        }

        if (this.tool === "select") {
          const sel = this._getSelected();
          if (sel && this._hitResizeHandle(sel, w.x, w.y)) {
            this._pushHistory();
            this._mode = "resize";
            this._origEl = JSON.parse(JSON.stringify(sel));
            return;
          }
          const hit = this._hitTest(w.x, w.y);
          this.selectedId = hit ? hit.id : null;
          if (hit) {
            this._pushHistory();
            this._mode = "move";
            this._origEl = JSON.parse(JSON.stringify(hit));
          } else {
            this._mode = "pan";
            this._origViewport = { ...this.viewport };
          }
          this.render();
          return;
        }

        if (this.tool === "text") {
          this._pushHistory();
          const el = {
            id: uid(),
            type: "text",
            x: Math.round(w.x),
            y: Math.round(w.y),
            w: 220,
            h: 44,
            stroke: this.strokeColor,
            text: "",
          };
          this.elements.push(el);
          this.selectedId = el.id;
          this._isDragging = false;
          this.tool = "select";
          this.render();
          this._openInlineEditor(el);
          return;
        }

        if (this.tool === "sticky") {
          this._pushHistory();
          const el = {
            id: uid(),
            type: "sticky",
            x: Math.round(w.x - 105),
            y: Math.round(w.y - 65),
            w: 210,
            h: 130,
            fill: "#fef9c3",
            stroke: "#eab308",
            strokeWidth: 1.5,
            text: "",
          };
          this.elements.push(el);
          this.selectedId = el.id;
          this._isDragging = false;
          this.tool = "select";
          this.render();
          this._openInlineEditor(el);
          return;
        }

        // Drawing shapes / arrows / pen
        this._mode = "draw";
        this._pushHistory();
        if (this.tool === "pen") {
          this._draftEl = {
            id: uid(),
            type: "pen",
            stroke: this.strokeColor,
            strokeWidth: this.strokeWidth,
            points: [{ x: w.x, y: w.y }],
          };
        } else if (this.tool === "arrow" || this.tool === "line") {
          this._draftEl = {
            id: uid(),
            type: this.tool,
            x: w.x,
            y: w.y,
            x2: w.x,
            y2: w.y,
            stroke: this.strokeColor,
            strokeWidth: this.strokeWidth,
          };
        } else {
          this._draftEl = {
            id: uid(),
            type: this.tool, // "rect" | "ellipse"
            x: w.x,
            y: w.y,
            w: 1,
            h: 1,
            fill: this.fillColor,
            stroke: this.strokeColor,
            strokeWidth: this.strokeWidth,
            text: "",
          };
        }
        this.elements.push(this._draftEl);
        this.selectedId = this._draftEl.id;
        this.render();
      });

      window.addEventListener("mousemove", (e) => {
        if (!this._isDragging) return;
        const rect = c.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const w = this.screenToWorld(sx, sy);

        if (this._mode === "pan") {
          this.viewport.x = this._origViewport.x + (sx - this._startScreen.x);
          this.viewport.y = this._origViewport.y + (sy - this._startScreen.y);
          this.render();
          return;
        }

        const sel = this._getSelected();
        if (this._mode === "move" && sel && this._origEl) {
          const dx = w.x - this._startWorld.x;
          const dy = w.y - this._startWorld.y;
          if (sel.type === "arrow" || sel.type === "line") {
            sel.x = this._origEl.x + dx;
            sel.y = this._origEl.y + dy;
            sel.x2 = this._origEl.x2 + dx;
            sel.y2 = this._origEl.y2 + dy;
          } else if (sel.type === "pen") {
            sel.points = this._origEl.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
          } else {
            sel.x = this._origEl.x + dx;
            sel.y = this._origEl.y + dy;
          }
          this.render();
          return;
        }

        if (this._mode === "resize" && sel && this._origEl) {
          if (sel.type === "arrow" || sel.type === "line") {
            sel.x2 = w.x;
            sel.y2 = w.y;
          } else {
            sel.w = Math.max(40, w.x - sel.x);
            sel.h = Math.max(30, w.y - sel.y);
          }
          this.render();
          return;
        }

        if (this._mode === "draw" && this._draftEl) {
          const el = this._draftEl;
          if (el.type === "pen") {
            el.points.push({ x: w.x, y: w.y });
          } else if (el.type === "arrow" || el.type === "line") {
            el.x2 = w.x;
            el.y2 = w.y;
          } else {
            el.x = Math.min(this._startWorld.x, w.x);
            el.y = Math.min(this._startWorld.y, w.y);
            el.w = Math.max(10, Math.abs(w.x - this._startWorld.x));
            el.h = Math.max(10, Math.abs(w.y - this._startWorld.y));
          }
          this.render();
        }
      });

      window.addEventListener("mouseup", () => {
        if (!this._isDragging) return;
        this._isDragging = false;
        const finishedMode = this._mode;
        this._mode = null;
        this._draftEl = null;
        this._origEl = null;
        this._updateCursor();
        if (finishedMode && finishedMode !== "pan") {
          this._emitChange();
        }
      });

      c.addEventListener("dblclick", (e) => {
        const rect = c.getBoundingClientRect();
        const w = this.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        const hit = this._hitTest(w.x, w.y);
        if (hit && ["rect", "ellipse", "sticky", "text"].includes(hit.type)) {
          this.selectedId = hit.id;
          this.render();
          this._openInlineEditor(hit);
        }
      });

      c.addEventListener(
        "wheel",
        (e) => {
          e.preventDefault();
          const rect = c.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          if (e.ctrlKey || e.metaKey) {
            this._zoomAt(sx, sy, e.deltaY < 0 ? 1.08 : 0.92);
          } else {
            // Trackpad two-finger pan like Excalidraw!
            this.viewport.x -= e.deltaX;
            this.viewport.y -= e.deltaY;
            this.render();
          }
        },
        { passive: false }
      );

      window.addEventListener("keydown", (e) => {
        if (this.container.offsetParent === null) return; // only active when whiteboard is visible
        if (["INPUT", "TEXTAREA"].includes(document.activeElement.tagName) || document.activeElement.isContentEditable) {
          return;
        }
        if (e.code === "Space") {
          this._spaceDown = true;
          this._updateCursor();
        } else if (e.key === "Delete" || e.key === "Backspace") {
          if (this.selectedId) {
            e.preventDefault();
            this.deleteSelected();
          }
        } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
          e.preventDefault();
          if (e.shiftKey) this.redo();
          else this.undo();
        }
      });

      window.addEventListener("keyup", (e) => {
        if (e.code === "Space") {
          this._spaceDown = false;
          this._updateCursor();
        }
      });

      window.addEventListener("resize", () => {
        if (this.container.offsetParent !== null) this.resize();
      });
    }

    _openInlineEditor(el) {
      this._closeInlineEditor();
      const ta = document.createElement("textarea");
      ta.className = "wb-inline-editor";
      ta.value = el.text || "";
      const pos = this.worldToScreen(el.x, el.y);
      ta.style.left = `${pos.x}px`;
      ta.style.top = `${pos.y}px`;
      ta.style.width = `${Math.max(120, (el.w || 180) * this.viewport.zoom)}px`;
      ta.style.height = `${Math.max(44, (el.h || 60) * this.viewport.zoom)}px`;
      ta.style.fontSize = `${Math.round(14 * this.viewport.zoom)}px`;

      const commit = () => {
        el.text = ta.value;
        if (el.type === "text" && !el.text.trim()) {
          this.elements = this.elements.filter((x) => x.id !== el.id);
        }
        this._closeInlineEditor();
        this.render();
        this._emitChange();
      };
      ta.addEventListener("blur", commit);
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Escape") commit();
      });

      this.container.appendChild(ta);
      this._textEditor = ta;
      setTimeout(() => ta.focus(), 10);
    }

    _closeInlineEditor() {
      if (this._textEditor) {
        this._textEditor.remove();
        this._textEditor = null;
      }
    }

    // ---------- Rendering ----------
    render() {
      const ctx = this.ctx;
      const rect = this.container.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      if (!w || !h) return;

      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      ctx.fillStyle = isDark ? "#18191c" : "#fafbfc";
      ctx.fillRect(0, 0, w, h);

      // Infinite subtle dot grid
      const step = 24 * this.viewport.zoom;
      if (step >= 10) {
        ctx.fillStyle = isDark ? "rgba(255,255,255,0.08)" : "rgba(23,43,77,0.12)";
        const ox = ((this.viewport.x % step) + step) % step;
        const oy = ((this.viewport.y % step) + step) % step;
        for (let x = ox; x < w; x += step) {
          for (let y = oy; y < h; y += step) {
            ctx.fillRect(x, y, 1.5, 1.5);
          }
        }
      }

      ctx.save();
      ctx.translate(this.viewport.x, this.viewport.y);
      ctx.scale(this.viewport.zoom, this.viewport.zoom);

      this.elements.forEach((el) => this._drawElement(ctx, el, isDark));

      const sel = this._getSelected();
      if (sel) this._drawSelection(ctx, sel);

      ctx.restore();
    }

    _drawElement(ctx, el, isDark) {
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const stroke = el.stroke || (isDark ? "#e2e8f0" : "#172b4d");
      ctx.strokeStyle = stroke;
      ctx.lineWidth = el.strokeWidth || 2;

      if (el.type === "rect" || el.type === "sticky") {
        const r = el.type === "sticky" ? 6 : 10;
        if (el.type === "sticky") {
          ctx.shadowColor = "rgba(0,0,0,0.12)";
          ctx.shadowBlur = 10;
          ctx.shadowOffsetY = 4;
        }
        this._roundRect(ctx, el.x, el.y, el.w, el.h, r);
        if (el.fill && el.fill !== "transparent") {
          ctx.fillStyle = el.fill;
          ctx.fill();
        }
        ctx.shadowColor = "transparent";
        if (el.strokeWidth) ctx.stroke();
        if (el.text) {
          this._drawWrappedText(ctx, el.text, el.x + 12, el.y + 14, el.w - 24, "#172b4d", el.type === "sticky" ? "left" : "center", el.h);
        }
      } else if (el.type === "ellipse") {
        ctx.beginPath();
        ctx.ellipse(el.x + el.w / 2, el.y + el.h / 2, Math.abs(el.w / 2), Math.abs(el.h / 2), 0, 0, Math.PI * 2);
        if (el.fill && el.fill !== "transparent") {
          ctx.fillStyle = el.fill;
          ctx.fill();
        }
        ctx.stroke();
        if (el.text) {
          this._drawWrappedText(ctx, el.text, el.x + 14, el.y + 14, el.w - 28, "#172b4d", "center", el.h);
        }
      } else if (el.type === "line" || el.type === "arrow") {
        ctx.beginPath();
        ctx.moveTo(el.x, el.y);
        ctx.lineTo(el.x2, el.y2);
        ctx.stroke();
        if (el.type === "arrow") {
          const angle = Math.atan2(el.y2 - el.y, el.x2 - el.x);
          const head = 11;
          ctx.beginPath();
          ctx.moveTo(el.x2, el.y2);
          ctx.lineTo(el.x2 - head * Math.cos(angle - Math.PI / 6), el.y2 - head * Math.sin(angle - Math.PI / 6));
          ctx.moveTo(el.x2, el.y2);
          ctx.lineTo(el.x2 - head * Math.cos(angle + Math.PI / 6), el.y2 - head * Math.sin(angle + Math.PI / 6));
          ctx.stroke();
        }
      } else if (el.type === "pen" && el.points && el.points.length > 1) {
        ctx.beginPath();
        ctx.moveTo(el.points[0].x, el.points[0].y);
        for (let i = 1; i < el.points.length; i++) {
          ctx.lineTo(el.points[i].x, el.points[i].y);
        }
        ctx.stroke();
      } else if (el.type === "text") {
        this._drawWrappedText(ctx, el.text || "", el.x, el.y + 4, el.w || 260, stroke, "left", 0);
      } else if (el.type === "image" && el.src) {
        let img = this.imageCache.get(el.src);
        if (!img) {
          img = new Image();
          img.onload = () => this.render();
          img.src = el.src;
          this.imageCache.set(el.src, img);
        }
        if (img.complete && img.naturalWidth) {
          ctx.drawImage(img, el.x, el.y, el.w, el.h);
          ctx.strokeStyle = "rgba(0,0,0,0.1)";
          ctx.lineWidth = 1;
          ctx.strokeRect(el.x, el.y, el.w, el.h);
        }
      }

      ctx.restore();
    }

    _drawSelection(ctx, el) {
      const b = this._bounds(el);
      ctx.save();
      ctx.strokeStyle = "#1a73e8";
      ctx.lineWidth = 1.5 / this.viewport.zoom;
      ctx.setLineDash([5 / this.viewport.zoom, 4 / this.viewport.zoom]);
      ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
      ctx.setLineDash([]);

      if (el.type !== "pen") {
        const hx = el.type === "arrow" || el.type === "line" ? el.x2 : b.x + b.w;
        const hy = el.type === "arrow" || el.type === "line" ? el.y2 : b.y + b.h;
        const sz = 8 / this.viewport.zoom;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(hx - sz / 2, hy - sz / 2, sz, sz);
        ctx.strokeRect(hx - sz / 2, hy - sz / 2, sz, sz);
      }
      ctx.restore();
    }

    _roundRect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    _drawWrappedText(ctx, text, x, y, maxW, color, align, boxH) {
      ctx.fillStyle = color;
      ctx.font = '500 14px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.textBaseline = "top";
      const lines = [];
      String(text).split("\n").forEach((para) => {
        const words = para.split(" ");
        let cur = "";
        words.forEach((word) => {
          const test = cur ? `${cur} ${word}` : word;
          if (ctx.measureText(test).width > maxW && cur) {
            lines.push(cur);
            cur = word;
          } else {
            cur = test;
          }
        });
        lines.push(cur);
      });
      const lineH = 20;
      let startY = y;
      if (align === "center" && boxH > 0) {
        const totalH = lines.length * lineH;
        startY = y - 14 + Math.max(10, (boxH - totalH) / 2);
      }
      lines.forEach((line, i) => {
        if (align === "center") {
          ctx.textAlign = "center";
          ctx.fillText(line, x + maxW / 2, startY + i * lineH);
        } else {
          ctx.textAlign = "left";
          ctx.fillText(line, x, startY + i * lineH);
        }
      });
    }
  }

  Whiteboard.STROKE_COLORS = STROKE_COLORS;
  Whiteboard.FILL_COLORS = FILL_COLORS;
  global.JiraNoteWhiteboard = Whiteboard;
})(window);
