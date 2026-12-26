/* JiraNote Infinite Freespace Whiteboard (Excalidraw-inspired, Optimized & Movable) */

(function (global) {
  "use strict";

  const STROKE_COLORS = ["#172b4d", "#0c66e4", "#216e4e", "#c9372c", "#e56910", "#8e24aa"];
  const FILL_COLORS = ["transparent", "#e9f2ff", "#dcfff1", "#fef9c3", "#ffeceb", "#f3e8ff", "#ffffff"];

  function uid() {
    return "el_" + Math.random().toString(36).slice(2, 10);
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  class Whiteboard {
    constructor(opts) {
      this.container = opts.container;
      this.canvas = opts.canvas;
      this.ctx = this.canvas.getContext("2d");
      this.onChange = opts.onChange || (() => {});
      this.onRequestImage = opts.onRequestImage || (() => {});
      this.onToolChange = opts.onToolChange || (() => {});
      this.onZoomChange = opts.onZoomChange || (() => {});
      this.onError = opts.onError || (() => {});
      this._wheelSaveTimer = null;

      this.elements = [];
      this.viewport = { x: 0, y: 0, zoom: 1 };
      this.tool = "select";
      this.strokeColor = "#172b4d";
      this.fillColor = "#e9f2ff";
      this.strokeWidth = 2;

      this.selectedId = null;
      this.history = [];
      this.redoStack = [];
      this.imageCache = new Map();

      this._isDragging = false;
      this._moved = false;
      this._mode = null; // "pan" | "move" | "resize" | "draw"
      this._resizeHandle = null; // "nw"|"ne"|"sw"|"se"|"start"|"end"
      this._startWorld = null;
      this._startScreen = null;
      this._origViewport = null;
      this._origEl = null;
      this._draftEl = null;
      this._spaceDown = false;
      this._textEditor = null;
      this._editingEl = null;
      this._rafId = null;

      this._bindEvents();
      if (typeof ResizeObserver !== "undefined") {
        this._ro = new ResizeObserver(() => this.resize());
        this._ro.observe(this.container);
      }
      this.resize();
    }

    scheduleRender() {
      if (this._rafId) return;
      this._rafId = requestAnimationFrame(() => {
        this._rafId = null;
        this.render();
      });
    }

    resize() {
      const rect = this.container.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
        this.canvas.style.width = `${rect.width}px`;
        this.canvas.style.height = `${rect.height}px`;
      }
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.render();
    }

    load(board) {
      this._commitAndCloseInlineEditor();
      this.elements = JSON.parse(JSON.stringify((board && board.elements) || []));
      this.viewport = Object.assign({ x: 0, y: 0, zoom: 1 }, (board && board.viewport) || {});
      this.selectedId = null;
      this.history = [];
      this.redoStack = [];
      this.setTool("select");
      this.resize();
      this.render();
      this.onZoomChange(this.viewport.zoom);
    }

    setTool(tool) {
      if (tool === "image") {
        this.onRequestImage(this);
        this.tool = "select";
        this.onToolChange("select");
        this._updateCursor();
        return;
      }
      this.tool = tool;
      this.onToolChange(tool);
      this._updateCursor();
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
        this.scheduleRender();
        this._emitChange();
      }
    }

    zoomBy(factor) {
      const rect = this.container.getBoundingClientRect();
      this._zoomAt(rect.width / 2, rect.height / 2, factor);
    }

    resetView() {
      this.viewport = { x: 0, y: 0, zoom: 1 };
      this.render();
      this.onZoomChange(1);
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

    addImage(url, label = "") {
      const rect = this.container.getBoundingClientRect();
      const center = this.screenToWorld((rect.width || 600) / 2, (rect.height || 400) / 2);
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
        this.setTool("select");
        this.render();
        this._emitChange();
      };
      img.onerror = () => {
        this.onError("Görsel yüklenemedi.");
      };
      img.src = url;
    }

    exportPng(filename = "whiteboard.png") {
      const prevSel = this.selectedId;
      this.selectedId = null;

      // Export full bounding box of all elements so nothing outside the viewport is clipped
      if (this.elements.length > 0) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        this.elements.forEach((el) => {
          const b = this._bounds(el);
          if (b.x < minX) minX = b.x;
          if (b.y < minY) minY = b.y;
          if (b.x + b.w > maxX) maxX = b.x + b.w;
          if (b.y + b.h > maxY) maxY = b.y + b.h;
        });
        const pad = 48;
        const expW = Math.max(320, Math.min(4096, Math.ceil(maxX - minX + pad * 2)));
        const expH = Math.max(240, Math.min(4096, Math.ceil(maxY - minY + pad * 2)));
        const off = document.createElement("canvas");
        off.width = expW * 2;
        off.height = expH * 2;
        const octx = off.getContext("2d");
        const isDark = document.documentElement.getAttribute("data-theme") === "dark";
        octx.scale(2, 2);
        octx.fillStyle = isDark ? "#14181d" : "#fafbfc";
        octx.fillRect(0, 0, expW, expH);
        octx.save();
        octx.translate(-minX + pad, -minY + pad);
        for (let i = 0; i < this.elements.length; i++) {
          this._drawElement(octx, this.elements[i], isDark);
        }
        octx.restore();
        const link = document.createElement("a");
        link.download = filename;
        link.href = off.toDataURL("image/png");
        link.click();
        this.selectedId = prevSel;
        this.render();
        return;
      }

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

    _updateCursor(hoverWorld = null) {
      if (this._spaceDown || this.tool === "pan" || this._mode === "pan") {
        this.canvas.style.cursor = this._isDragging ? "grabbing" : "grab";
        return;
      }
      if (this._mode === "move") {
        this.canvas.style.cursor = "grabbing";
        return;
      }
      if (this.tool === "select") {
        if (hoverWorld) {
          const sel = this._getSelected();
          const handle = sel ? this._hitHandle(sel, hoverWorld.x, hoverWorld.y) : null;
          if (handle) {
            this.canvas.style.cursor =
              handle === "nw" || handle === "se"
                ? "nwse-resize"
                : handle === "ne" || handle === "sw"
                ? "nesw-resize"
                : "grab";
            return;
          }
          if (this._hitTest(hoverWorld.x, hoverWorld.y)) {
            this.canvas.style.cursor = "move";
            return;
          }
        }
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
      this.scheduleRender();
      this.onZoomChange(nextZoom);
    }

    _bounds(el) {
      if (el.type === "arrow" || el.type === "line") {
        const minX = Math.min(el.x, el.x2);
        const minY = Math.min(el.y, el.y2);
        return {
          x: minX,
          y: minY,
          w: Math.abs(el.x2 - el.x),
          h: Math.abs(el.y2 - el.y),
        };
      }
      if (el.type === "pen") {
        const pts = el.points || [];
        if (!pts.length) return { x: 0, y: 0, w: 1, h: 1 };
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
        return { x: minX - 4, y: minY - 4, w: Math.max(12, maxX - minX + 8), h: Math.max(12, maxY - minY + 8) };
      }
      return { x: el.x, y: el.y, w: el.w || 140, h: el.h || 44 };
    }

    _hitTest(wx, wy) {
      const tol = 9 / this.viewport.zoom;
      for (let i = this.elements.length - 1; i >= 0; i--) {
        const el = this.elements[i];
        if (el.type === "arrow" || el.type === "line") {
          if (distToSegment(wx, wy, el.x, el.y, el.x2, el.y2) <= tol) return el;
          continue;
        }
        if (el.type === "pen") {
          const pts = el.points || [];
          for (let j = 1; j < pts.length; j++) {
            if (distToSegment(wx, wy, pts[j - 1].x, pts[j - 1].y, pts[j].x, pts[j].y) <= tol) return el;
          }
          continue;
        }
        const b = this._bounds(el);
        if (wx >= b.x - tol && wx <= b.x + b.w + tol && wy >= b.y - tol && wy <= b.y + b.h + tol) {
          return el;
        }
      }
      return null;
    }

    _getHandles(el) {
      if (!el || el.type === "pen") return [];
      if (el.type === "arrow" || el.type === "line") {
        return [
          { name: "start", x: el.x, y: el.y },
          { name: "end", x: el.x2, y: el.y2 },
        ];
      }
      const b = this._bounds(el);
      return [
        { name: "nw", x: b.x, y: b.y },
        { name: "ne", x: b.x + b.w, y: b.y },
        { name: "sw", x: b.x, y: b.y + b.h },
        { name: "se", x: b.x + b.w, y: b.y + b.h },
      ];
    }

    _hitHandle(el, wx, wy) {
      const tol = 10 / this.viewport.zoom;
      const handles = this._getHandles(el);
      for (let i = 0; i < handles.length; i++) {
        if (Math.hypot(wx - handles[i].x, wy - handles[i].y) <= tol) {
          return handles[i].name;
        }
      }
      return null;
    }

    // ---------- Events ----------
    _bindEvents() {
      const c = this.canvas;

      c.addEventListener("mousedown", (e) => {
        if (e.button !== 0 && e.button !== 1) return;
        // Commit any open text edit BEFORE handling canvas click!
        this._commitAndCloseInlineEditor();
        // Ensure canvas resolution matches layout right before interaction
        const rect = c.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const dpr = window.devicePixelRatio || 1;
        if (Math.abs(c.width - Math.round(rect.width * dpr)) > 2) {
          this.resize();
        }

        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const w = this.screenToWorld(sx, sy);

        this._isDragging = true;
        this._moved = false;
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
          const handle = sel ? this._hitHandle(sel, w.x, w.y) : null;
          if (sel && handle) {
            this._pushHistory();
            this._mode = "resize";
            this._resizeHandle = handle;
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
          this._updateCursor(w);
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
          this.setTool("select");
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
          this.setTool("select");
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
        if (this.container.offsetParent === null) return;
        const rect = c.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const w = this.screenToWorld(sx, sy);

        if (!this._isDragging) {
          if (sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height) {
            this._updateCursor(w);
          }
          return;
        }

        if (Math.hypot(sx - this._startScreen.x, sy - this._startScreen.y) > 3) {
          this._moved = true;
        }

        if (this._mode === "pan") {
          this.viewport.x = this._origViewport.x + (sx - this._startScreen.x);
          this.viewport.y = this._origViewport.y + (sy - this._startScreen.y);
          this.scheduleRender();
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
          this.scheduleRender();
          return;
        }

        if (this._mode === "resize" && sel && this._origEl) {
          const h = this._resizeHandle;
          if (sel.type === "arrow" || sel.type === "line") {
            if (h === "start") {
              sel.x = w.x;
              sel.y = w.y;
            } else {
              sel.x2 = w.x;
              sel.y2 = w.y;
            }
          } else {
            const origRight = this._origEl.x + this._origEl.w;
            const origBottom = this._origEl.y + this._origEl.h;
            if (h === "se") {
              sel.w = Math.max(40, w.x - sel.x);
              sel.h = Math.max(30, w.y - sel.y);
            } else if (h === "nw") {
              const nx = Math.min(origRight - 40, w.x);
              const ny = Math.min(origBottom - 30, w.y);
              sel.x = nx;
              sel.y = ny;
              sel.w = origRight - nx;
              sel.h = origBottom - ny;
            } else if (h === "ne") {
              const ny = Math.min(origBottom - 30, w.y);
              sel.y = ny;
              sel.w = Math.max(40, w.x - sel.x);
              sel.h = origBottom - ny;
            } else if (h === "sw") {
              const nx = Math.min(origRight - 40, w.x);
              sel.x = nx;
              sel.w = origRight - nx;
              sel.h = Math.max(30, w.y - sel.y);
            }
          }
          this.scheduleRender();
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
          this.scheduleRender();
        }
      });

      window.addEventListener("mouseup", () => {
        if (!this._isDragging) return;
        this._isDragging = false;
        const finishedMode = this._mode;
        const draft = this._draftEl;
        const moved = this._moved;

        this._mode = null;
        this._resizeHandle = null;
        this._draftEl = null;
        this._origEl = null;

        if (finishedMode === "draw" && draft) {
          if (draft.type === "rect" || draft.type === "ellipse") {
            if (!moved || (draft.w < 12 && draft.h < 12)) {
              draft.w = 160;
              draft.h = 84;
              draft.x -= 80;
              draft.y -= 42;
            }
            // Auto-return to Select so the user can immediately drag/move the shape!
            this.setTool("select");
          } else if (draft.type === "arrow" || draft.type === "line") {
            if (Math.hypot(draft.x2 - draft.x, draft.y2 - draft.y) < 8) {
              this.elements = this.elements.filter((e) => e.id !== draft.id);
              this.selectedId = null;
            } else {
              this.setTool("select");
            }
          } else if (draft.type === "pen" && draft.points.length < 2) {
            this.elements = this.elements.filter((e) => e.id !== draft.id);
            this.selectedId = null;
          }
          this.render();
          this._emitChange();
        } else if (finishedMode === "move" || finishedMode === "resize") {
          if (moved) {
            this._emitChange();
          } else {
            // Clicked without dragging — don't pollute undo stack
            this.history.pop();
          }
        } else if (finishedMode === "pan" && moved) {
          this._emitChange();
        }
        this._updateCursor();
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
            this.viewport.x -= e.deltaX;
            this.viewport.y -= e.deltaY;
            this.scheduleRender();
          }
          if (this._wheelSaveTimer) clearTimeout(this._wheelSaveTimer);
          this._wheelSaveTimer = setTimeout(() => this._emitChange(), 400);
        },
        { passive: false }
      );

      window.addEventListener("keydown", (e) => {
        if (this.container.offsetParent === null) return;
        const active = document.activeElement;
        if (active && (["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName) || active.isContentEditable)) {
          return;
        }
        const key = e.key.toLowerCase();
        if (e.code === "Space") {
          e.preventDefault();
          this._spaceDown = true;
          this._updateCursor();
        } else if (e.key === "Delete" || e.key === "Backspace") {
          if (this.selectedId) {
            e.preventDefault();
            this.deleteSelected();
          }
        } else if ((e.metaKey || e.ctrlKey) && key === "z") {
          e.preventDefault();
          if (e.shiftKey) this.redo();
          else this.undo();
        } else if (!e.metaKey && !e.ctrlKey && !e.altKey) {
          const toolKeys = { v: "select", h: "pan", r: "rect", o: "ellipse", a: "arrow", l: "line", p: "pen", t: "text", s: "sticky" };
          if (toolKeys[key]) {
            e.preventDefault();
            this.setTool(toolKeys[key]);
          }
        }
      });

      window.addEventListener("keyup", (e) => {
        if (e.code === "Space") {
          this._spaceDown = false;
          this._updateCursor();
        }
      });
    }

    _openInlineEditor(el) {
      this._commitAndCloseInlineEditor();
      this._editingOrigText = el.text || "";
      this._pushHistory();
      const ta = document.createElement("textarea");
      ta.className = "wb-inline-editor";
      ta.value = el.text || "";
      const pos = this.worldToScreen(el.x, el.y);
      ta.style.left = `${pos.x}px`;
      ta.style.top = `${pos.y}px`;
      ta.style.width = `${Math.max(140, (el.w || 180) * this.viewport.zoom)}px`;
      ta.style.height = `${Math.max(48, (el.h || 60) * this.viewport.zoom)}px`;
      ta.style.fontSize = `${Math.max(12, Math.round(14 * this.viewport.zoom))}px`;

      ta.addEventListener("blur", () => this._commitAndCloseInlineEditor());
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key === "Enter")) {
          e.preventDefault();
          this._commitAndCloseInlineEditor();
        }
      });

      this.container.appendChild(ta);
      this._textEditor = ta;
      this._editingEl = el;
      setTimeout(() => ta.focus(), 10);
    }

    _commitAndCloseInlineEditor() {
      if (!this._textEditor) return;
      const ta = this._textEditor;
      const el = this._editingEl;
      const origText = this._editingOrigText;
      this._textEditor = null;
      this._editingEl = null;
      this._editingOrigText = null;
      let changed = true;
      if (el) {
        el.text = ta.value;
        changed = el.text !== origText;
        if (el.type === "text" && !el.text.trim()) {
          this.elements = this.elements.filter((x) => x.id !== el.id);
          if (this.selectedId === el.id) this.selectedId = null;
          changed = true;
        }
      }
      if (!changed && this.history.length) {
        this.history.pop();
      }
      ta.remove();
      this.render();
      if (changed) this._emitChange();
    }

    // ---------- Rendering ----------
    render() {
      const ctx = this.ctx;
      const rect = this.container.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      if (!w || !h) return;

      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      ctx.fillStyle = isDark ? "#14181d" : "#fafbfc";
      ctx.fillRect(0, 0, w, h);

      // Infinite subtle dot grid
      const step = 24 * this.viewport.zoom;
      if (step >= 10) {
        ctx.fillStyle = isDark ? "rgba(255,255,255,0.09)" : "rgba(23,43,77,0.12)";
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

      for (let i = 0; i < this.elements.length; i++) {
        this._drawElement(ctx, this.elements[i], isDark);
      }

      const sel = this._getSelected();
      if (sel) this._drawSelection(ctx, sel);

      ctx.restore();
    }

    _drawElement(ctx, el, isDark) {
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const rawStroke = el.stroke || (isDark ? "#e6edf3" : "#172b4d");
      const hasLightFill = Boolean(el.fill && el.fill !== "transparent");
      // Adapt default dark navy stroke (#172b4d) for dark-mode visibility when not on a light fill
      const stroke = isDark && rawStroke.toLowerCase() === "#172b4d" && !hasLightFill ? "#e6edf3" : rawStroke;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = el.strokeWidth || 2;

      if (el.type === "rect" || el.type === "sticky") {
        const r = el.type === "sticky" ? 6 : 10;
        if (el.type === "sticky") {
          ctx.shadowColor = "rgba(0,0,0,0.14)";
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
          const txtColor = el.fill && el.fill !== "transparent" ? "#172b4d" : stroke;
          this._drawWrappedText(ctx, el.text, el.x + 12, el.y + 14, el.w - 24, txtColor, el.type === "sticky" ? "left" : "center", el.h);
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
          const txtColor = el.fill && el.fill !== "transparent" ? "#172b4d" : stroke;
          this._drawWrappedText(ctx, el.text, el.x + 14, el.y + 14, el.w - 28, txtColor, "center", el.h);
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
        const txtColor = isDark && stroke === "#172b4d" ? "#e6edf3" : stroke;
        this._drawWrappedText(ctx, el.text || "", el.x, el.y + 4, el.w || 260, txtColor, "left", 0);
      } else if (el.type === "image" && el.src) {
        let img = this.imageCache.get(el.src);
        if (!img) {
          img = new Image();
          img.onload = () => this.scheduleRender();
          img.src = el.src;
          this.imageCache.set(el.src, img);
        }
        if (img.complete && img.naturalWidth) {
          ctx.drawImage(img, el.x, el.y, el.w, el.h);
          ctx.strokeStyle = "rgba(0,0,0,0.12)";
          ctx.lineWidth = 1;
          ctx.strokeRect(el.x, el.y, el.w, el.h);
        }
      }

      ctx.restore();
    }

    _drawSelection(ctx, el) {
      const b = this._bounds(el);
      ctx.save();
      ctx.strokeStyle = "#0c66e4";
      ctx.lineWidth = 1.5 / this.viewport.zoom;
      if (el.type !== "arrow" && el.type !== "line") {
        ctx.setLineDash([5 / this.viewport.zoom, 4 / this.viewport.zoom]);
        ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
        ctx.setLineDash([]);
      }

      const handles = this._getHandles(el);
      const sz = 8 / this.viewport.zoom;
      ctx.fillStyle = "#ffffff";
      handles.forEach((h) => {
        ctx.beginPath();
        ctx.rect(h.x - sz / 2, h.y - sz / 2, sz, sz);
        ctx.fill();
        ctx.stroke();
      });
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
      ctx.font = '500 14px "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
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
