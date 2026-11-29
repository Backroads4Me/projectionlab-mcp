import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { log } from "./logger.js";
import { printableHtml } from "./printHtml.js";
import { pruneOlderThan } from "./retention.js";
import { secureMkdir, secureWriteFile } from "./secureFs.js";

/** How long a print-ready copy is kept after it was last written. */
export const REPORT_RETENTION_DAYS = 30;

/** Where the print-ready report copies are kept, owner-only. */
export function reportDir(): string {
  return join(homedir(), ".projectionlab-mcp", "reports");
}

/** A file name from a name and the local date and time, to the second, so
 * each report keeps its own copy: "main-plan-2026-11-28-143005.html". */
export function reportFileName(name: string, now = new Date()): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "plan";
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${slug}-${date}-${time}.html`;
}

/**
 * Saves a markdown report as a print-ready HTML page, owner-only, under
 * reportDir(), and returns the note a report tool gives with it: the path,
 * a file:// link, how to print it, and how long it is kept. Copies older
 * than REPORT_RETENTION_DAYS are pruned in the background. When the copy
 * cannot be written, the note says so instead, and the report it goes with
 * is still returned.
 */
export async function savePrintCopy(markdown: string, title: string, name: string): Promise<string> {
  const dir = reportDir();
  const htmlPath = join(dir, reportFileName(name));
  try {
    await secureMkdir(dir);
    await secureWriteFile(htmlPath, printableHtml(markdown, title));
  } catch (err) {
    log.warn("reportCopy", `Could not save the print-ready copy: ${err}`);
    return (
      `The print-ready copy could not be saved under ${dir}; the report above is ` +
      "complete. Copy it from here to keep it."
    );
  }
  pruneOlderThan(dir, ".html", REPORT_RETENTION_DAYS, "reportCopy").catch((err) =>
    log.warn("reportCopy", `Prune failed: ${err}`),
  );
  return (
    `Print-ready copy: ${htmlPath}\n` +
    `Link: ${pathToFileURL(htmlPath).href}\n` +
    "Open the link, or paste it into a browser's address bar, then use the " +
    "page's Print or save as PDF button.\n" +
    `This copy is kept for ${REPORT_RETENTION_DAYS} days; save the PDF wherever you ` +
    "want to keep it."
  );
}
