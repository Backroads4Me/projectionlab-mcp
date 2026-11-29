/**
 * A markdown report as a print-ready HTML page. It reads the markdown the
 * report renderers write: headings, paragraphs with two-space line breaks,
 * bullet lists, pipe tables with `\|` escapes, and inline bold, italics and
 * code. It is not a general markdown converter. A button at the top opens
 * the browser's print dialog and is hidden in print.
 */
export function printableHtml(markdown: string, title: string): string {
  const body: string[] = [];
  const lines = markdown.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      body.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }
    if (line.startsWith("|")) {
      const rows: string[] = [];
      while (i < lines.length && lines[i].startsWith("|")) rows.push(lines[i++]);
      body.push(table(rows));
      continue;
    }
    if (/^- /.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^- /.test(lines[i])) items.push(lines[i++].slice(2));
      body.push(`<ul>${items.map((item) => `<li>${inline(item)}</li>`).join("")}</ul>`);
      continue;
    }
    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^#{1,6}\s/.test(lines[i]) &&
      !lines[i].startsWith("|") &&
      !/^- /.test(lines[i])
    ) {
      paragraph.push(lines[i++]);
    }
    body.push(
      `<p>${paragraph
        .map((text) => (text.endsWith("  ") ? `${inline(text.trimEnd())}<br>` : inline(text)))
        .join("\n")}</p>`,
    );
  }
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${STYLE}</style>`,
    "</head>",
    "<body>",
    '<button class="print-button" type="button" onclick="window.print()">Print or save as PDF</button>',
    ...body,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

const STYLE = `
@page { size: letter; margin: 0.6in 0.5in; }
body { font: 10pt/1.4 -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; color: #111; max-width: 10in; margin: 0 auto; padding: 0 0.25in; }
h1 { font-size: 18pt; margin: 0 0 0.4em; }
h2 { font-size: 14pt; margin: 1.4em 0 0.4em; padding-bottom: 0.15em; border-bottom: 1px solid #999; break-after: avoid; }
h3 { font-size: 12pt; margin: 1.1em 0 0.3em; break-after: avoid; }
h4 { font-size: 10.5pt; margin: 1em 0 0.3em; break-after: avoid; }
h2 + p, h3 + p { break-after: avoid; }
p { margin: 0.4em 0 0.6em; }
table { border-collapse: collapse; width: 100%; margin: 0.3em 0 0.8em; font-size: 9pt; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th, td { border: 1px solid #bbb; padding: 3px 5px; text-align: left; vertical-align: top; }
th { background: #eee; }
code { font: 8.5pt ui-monospace, Menlo, Consolas, monospace; }
.print-button { float: right; margin: 0 0 0.5em 1em; padding: 6px 14px; font: inherit; font-weight: 600; color: #fff; background: #1f5fbf; border: 0; border-radius: 4px; cursor: pointer; }
.print-button:hover { background: #174a96; }
@media print { body { padding: 0; max-width: none; } .print-button { display: none; } }
`.trim();

function table(rows: readonly string[]): string {
  const cells = rows.map(splitRow);
  const isSeparator = (row: string[]) => row.every((c) => /^:?-{3,}:?$/.test(c.trim()));
  const header = cells.length > 1 && isSeparator(cells[1]) ? cells[0] : undefined;
  const bodyRows = header ? cells.slice(2) : cells;
  const parts = ["<table>"];
  if (header) {
    parts.push(`<thead><tr>${header.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead>`);
  }
  parts.push("<tbody>");
  for (const row of bodyRows) {
    parts.push(`<tr>${row.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`);
  }
  parts.push("</tbody></table>");
  return parts.join("");
}

/**
 * A table row's cells. `\|` is a pipe and `\\` a backslash inside a cell,
 * as `cell` in settingsReport.ts escapes them.
 */
function splitRow(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  const text = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\" && (text[i + 1] === "|" || text[i + 1] === "\\")) {
      current += text[i + 1];
      i++;
    } else if (text[i] === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += text[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

/** Inline code, bold and italics; everything else is escaped text. */
function inline(text: string): string {
  return text
    .split(/(`[^`]*`)/)
    .map((part) =>
      part.startsWith("`") && part.endsWith("`") && part.length > 1
        ? `<code>${escapeHtml(part.slice(1, -1))}</code>`
        : escapeHtml(part)
            .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
            .replace(/\*([^*]+)\*/g, "<em>$1</em>"),
    )
    .join("");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
