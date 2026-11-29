import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { log } from "./logger.js";

/**
 * Deletes the files in `dir` ending in `extension` whose last modification is
 * older than `days`. Files with other extensions are left alone, and a file
 * it cannot read or delete is skipped with a warning. `scope` names the
 * caller in log lines. A `days` that is not a positive number deletes
 * nothing.
 */
export async function pruneOlderThan(
  dir: string,
  extension: string,
  days: number,
  scope: string,
): Promise<void> {
  if (!Number.isFinite(days) || days <= 0) {
    log.warn(scope, `Not pruning ${dir}: retention must be a positive number of days, not ${days}`);
    return;
  }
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
    } catch (err) {
      // A file that cannot be read or deleted is skipped and logged by name.
      log.warn(scope, `Could not prune ${file}: ${err}`);
    }
  }
}
