import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { log } from "./logger.js";

/**
 * Deletes the files in `dir` ending in `extension` whose last modification is
 * older than `days`. Files with other extensions, and files it cannot read,
 * are left alone. `scope` names the caller in log lines.
 */
export async function pruneOlderThan(
  dir: string,
  extension: string,
  days: number,
  scope: string,
): Promise<void> {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const files = await readdir(dir);

  for (const file of files) {
    if (!file.endsWith(extension)) continue;
    const filePath = join(dir, file);
    try {
      const info = await stat(filePath);
      if (info.mtimeMs < cutoff) {
        await unlink(filePath);
        log.info(scope, `Pruned expired file ${file}`);
      }
    } catch {
      // Skip unreadable files.
    }
  }
}
