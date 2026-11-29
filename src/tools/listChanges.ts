import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { toJson } from "../json.js";
import { parseBeforeTime, type SnapshotManager } from "../snapshot.js";
import { ProjectionLabError, errorResult } from "../errors.js";
import { redactSecrets } from "../redact.js";
import { textOrFile } from "../largeOutput.js";
import { changeSummary, rollbackSummary } from "../changeSummary.js";

/**
 * The instant this server process started.
 *
 * A snapshot folder is shared by every server process on the machine and
 * survives restarts, and a backup does not record which process took it.
 * The process start bounds the window instead: this server takes no write
 * before it is up, so every backup it takes is at or after this instant, and
 * backups left by an earlier server process fall outside it. A backup another
 * server process takes in the same folder after this instant, for another
 * MCP host running at the same time, falls inside it. A caller who wants a
 * different window passes `since`.
 */
const PROCESS_START_ISO = new Date(performance.timeOrigin).toISOString();

/** One confirmed write, as the snapshot that backs it out describes it. */
interface RecordedChange {
  at: number;
  snapshotId: string;
  timestamp: string;
  operation: string;
  sections: string[];
}

/**
 * The window to list, from the optional `since`. Both branches name a single
 * instant: the process start, or the caller's own time, read by the same
 * strict rule as `beforeTime` in projectionlab_rollback.
 */
function resolveWindow(since: string | undefined): {
  since: string;
  sinceSource: "processStart" | "since";
  cutoff: number;
} {
  if (since === undefined) {
    return {
      since: PROCESS_START_ISO,
      sinceSource: "processStart",
      cutoff: Date.parse(PROCESS_START_ISO),
    };
  }

  const cutoff = parseBeforeTime(since);
  if (Number.isNaN(cutoff)) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `since is not a usable time: ${since}`,
      "Pass an ISO 8601 time carrying an explicit Z or ±HH:MM offset, such as 2026-11-08T15:30:00Z " +
        "or 2026-11-08T15:30:00+02:00. Times without an offset and bare dates are refused " +
        "because their instant is ambiguous.",
    );
  }

  return { since: new Date(cutoff).toISOString(), sinceSource: "since", cutoff };
}

export function registerListChangesTool(
  server: McpServer,
  snapshots: SnapshotManager,
) {
  server.registerTool(
    "projectionlab_list_changes",
    {
      title: "List Recent Changes",
      description:
        "Lists the confirmed writes since this server process started, oldest first, each with " +
        "the projectionlab_rollback call that undoes it. A write counts once it is confirmed, " +
        "because that is when its backup is saved, so a dry run never appears here. Each entry " +
        "gives the time, the operation, the data sections the backup holds, the change in plain " +
        "words, and the undo. The backup records the operation and its sections, not which plan " +
        "or item changed, so use projectionlab_diff with the entry's snapshotId to see values. " +
        "A rollback restores a whole section, so undoing one change also undoes every later " +
        "write to the same section; it is itself a dry run until confirm is true. " +
        "The list comes from the snapshot folder every server process on this machine shares, " +
        "so a write another MCP host's server made in the same window is listed too. " +
        "Defaults to the changes made since this server process started; pass since to list a " +
        "wider or narrower window.",
      inputSchema: {
        since: z
          .string()
          .optional()
          .describe(
            "ISO 8601 time carrying an explicit Z or ±HH:MM offset, such as 2026-11-08T15:30:00Z " +
              "or 2026-11-08T15:30:00+02:00; lists the changes at or after it. Omit it to list " +
              "the changes taken since this server process started. Times " +
              "without an offset and bare dates are refused because their instant is ambiguous.",
          ),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ since }) => {
      try {
        const window = resolveWindow(since);

        const rows: RecordedChange[] = [];
        let outsideWindow = 0;
        for (const saved of await snapshots.list()) {
          const at = Date.parse(saved.timestamp);
          // A record with no readable time belongs to no window, and a
          // hand-edited or truncated file can omit or mistype either field;
          // such a record is counted, not listed.
          const operationOk = saved.operation === undefined || typeof saved.operation === "string";
          const sectionsOk =
            saved.sections === undefined ||
            (Array.isArray(saved.sections) && saved.sections.every((s) => typeof s === "string"));
          if (Number.isNaN(at) || at < window.cutoff || !operationOk || !sectionsOk) {
            outsideWindow += 1;
            continue;
          }
          rows.push({
            at,
            snapshotId: saved.id,
            timestamp: saved.timestamp,
            operation: saved.operation ?? "",
            sections: saved.sections ?? [],
          });
        }

        // Oldest first: a log of changes reads in the order it happened,
        // which is the reverse of projectionlab_list_snapshots. Equal
        // milliseconds keep the id order that list uses, so both tools rank
        // the same way.
        rows.sort(
          (a, b) =>
            a.at - b.at ||
            (a.snapshotId < b.snapshotId ? -1 : a.snapshotId > b.snapshotId ? 1 : 0),
        );

        const changes = rows.map((row) => ({
          snapshotId: row.snapshotId,
          timestamp: row.timestamp,
          operation: row.operation,
          sections: row.sections,
          summary: changeSummary({
            operation: row.operation,
            sections: row.sections,
          }),
          undo: {
            tool: "projectionlab_rollback",
            arguments: { snapshotId: row.snapshotId },
          },
          undoSummary: rollbackSummary({
            timestamp: row.timestamp,
            operation: row.operation,
            sections: row.sections,
          }),
        }));

        const result: Record<string, unknown> = {
          session: {
            serverStartedAt: PROCESS_START_ISO,
            since: window.since,
            sinceSource: window.sinceSource,
            changesOutsideWindow: outsideWindow,
          },
          count: changes.length,
          changes,
        };
        if (changes.length === 0) {
          result.message =
            `No confirmed writes since ${window.since}. A dry run saves no backup, so a change ` +
            "that was previewed but never confirmed is not listed here; pass since to widen " +
            "the window.";
        }

        // Nothing here comes from plan data: the entries are built from the
        // snapshot's own metadata, never its stored sections. The result is
        // redacted like every other read all the same, so no value can leave
        // the process carrying the Plugin API key.
        const text = await textOrFile(
          toJson(redactSecrets(result, { byName: true })),
          "list-changes",
          { session: result.session },
        );
        return {
          content: [{ type: "text", text }],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
