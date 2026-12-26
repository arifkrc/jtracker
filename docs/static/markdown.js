/* Lightweight, XSS-safe Markdown renderer for JiraNote */

(function (global) {
  "use strict";

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function sanitizeUrl(url, taskKey) {
    const trimmed = String(url || "").trim();
    if (!trimmed) return "#";
    // Resolve local task relative image path: ./images/foo.png or images/foo.png
    const imgMatch = trimmed.match(/^(?:\.\/)?images\/([^?#]+)$/);
    if (imgMatch && taskKey) {
      return `/vault-files/${encodeURIComponent(taskKey)}/images/${encodeURIComponent(imgMatch[1])}`;
    }
    if (/^(https?:|mailto:|\/vault-files\/)/i.test(trimmed)) {
      return trimmed;
    }
    return "#";
  }

  function renderInline(raw, taskKey) {
    let text = escapeHtml(raw);

    // Protect inline code spans first
    const codeSpans = [];
    text = text.replace(/`([^`]+)`/g, (_, code) => {
      const idx = codeSpans.length;
      codeSpans.push(`<code>${code}</code>`);
      return `\u0000CODE${idx}\u0000`;
    });

    // Images ![alt](<url>) or ![alt](url)
    text = text.replace(/!\[([^\]]*)\]\((?:&lt;([^&]+)&gt;|([^)\s]+(?:\([^)]*\)[^)\s]*)*))\)/g, (_, alt, angleUrl, stdUrl) => {
      const src = sanitizeUrl(angleUrl || stdUrl, taskKey);
      return `<img src="${escapeHtml(src)}" alt="${alt}" data-lightbox-src="${escapeHtml(src)}" data-lightbox-title="${alt}" />`;
    });

    // Links [label](<url>) or [label](url) (supports balanced parentheses in URLs)
    text = text.replace(/\[([^\]]+)\]\((?:&lt;([^&]+)&gt;|([^)\s]+(?:\([^)]*\)[^)\s]*)*))\)/g, (_, label, angleUrl, stdUrl) => {
      const href = sanitizeUrl(angleUrl || stdUrl, taskKey);
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });

    // Bold, italic, strikethrough
    text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    text = text.replace(/(^|[^\*])\*([^*]+)\*/g, "$1<em>$2</em>");
    text = text.replace(/(^|[^\w_])_([^_\n]+)_(?=[^\w_]|$)/g, "$1<em>$2</em>");

    // Restore code spans
    text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSpans[Number(idx)] || "");
    return text;
  }

  function renderMarkdown(mdText, options) {
    const opts = options || {};
    const taskKey = opts.taskKey || "";
    const interactiveChecks = Boolean(opts.interactiveChecks);
    const src = String(mdText || "").replace(/\r\n/g, "\n");

    if (!src.trim()) {
      return `<div class="md-empty">${escapeHtml(opts.emptyText || "Henüz içerik yok.")}</div>`;
    }

    const lines = src.split("\n");
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      const fenceMatch = line.match(/^```([a-zA-Z0-9_+-]*)\s*$/);
      if (fenceMatch) {
        const codeLines = [];
        i += 1;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1; // skip closing fence
        out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        continue;
      }

      // Blank line
      if (!line.trim()) {
        i += 1;
        continue;
      }

      // Horizontal rule
      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line.trim())) {
        out.push("<hr />");
        i += 1;
        continue;
      }

      // Heading
      const hMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (hMatch) {
        const lvl = hMatch[1].length;
        out.push(`<h${lvl}>${renderInline(hMatch[2].trim(), taskKey)}</h${lvl}>`);
        i += 1;
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(line)) {
        const bqLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          bqLines.push(lines[i].replace(/^>\s?/, ""));
          i += 1;
        }
        out.push(`<blockquote>${renderMarkdown(bqLines.join("\n"), { taskKey })}</blockquote>`);
        continue;
      }

      // Simple Markdown table
      if (
        line.includes("|") &&
        i + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
      ) {
        const parseRow = (r) =>
          r
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((c) => c.trim());
        const headers = parseRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
          rows.push(parseRow(lines[i]));
          i += 1;
        }
        let html = "<table><thead><tr>";
        headers.forEach((h) => {
          html += `<th>${renderInline(h, taskKey)}</th>`;
        });
        html += "</tr></thead><tbody>";
        rows.forEach((r) => {
          html += "<tr>";
          headers.forEach((_, idx) => {
            html += `<td>${renderInline(r[idx] || "", taskKey)}</td>`;
          });
          html += "</tr>";
        });
        html += "</tbody></table>";
        out.push(html);
        continue;
      }

      // Unordered / checklist list
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const lineIndex = i;
          const content = lines[i].replace(/^\s*[-*+]\s+/, "");
          const cbMatch = content.match(/^\[([ xX])\]\s+(.*)$/);
          if (cbMatch) {
            const checked = cbMatch[1].toLowerCase() === "x";
            const disabledAttr = interactiveChecks ? "" : "disabled";
            items.push(
              `<li class="task-item ${checked ? "checked" : ""}"><input type="checkbox" ${
                checked ? "checked" : ""
              } ${disabledAttr} data-md-line="${lineIndex}" /><span>${renderInline(
                cbMatch[2],
                taskKey
              )}</span></li>`
            );
          } else {
            items.push(`<li>${renderInline(content, taskKey)}</li>`);
          }
          i += 1;
        }
        out.push(`<ul>${items.join("")}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          const content = lines[i].replace(/^\s*\d+\.\s+/, "");
          items.push(`<li>${renderInline(content, taskKey)}</li>`);
          i += 1;
        }
        out.push(`<ol>${items.join("")}</ol>`);
        continue;
      }

      // Paragraph
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,6}\s|```|>\s?|\s*[-*+]\s+|\s*\d+\.\s+|(\*{3,}|-{3,}|_{3,})\s*$)/.test(lines[i])
      ) {
        paraLines.push(lines[i]);
        i += 1;
      }
      out.push(`<p>${paraLines.map((l) => renderInline(l, taskKey)).join("<br />")}</p>`);
    }

    return out.join("\n");
  }

  global.JiraNoteMD = { renderMarkdown, escapeHtml };
})(window);
