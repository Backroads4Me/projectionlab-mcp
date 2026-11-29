import { z } from "zod";
import { toJson } from "../json.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Bridge, type WriteContext, writeContextFields } from "../bridge.js";
import { refusedBeforeWrite, resolveSnapshot, type SnapshotManager } from "../snapshot.js";
import { requireEditsEnabled } from "../editAccess.js";
import { ProjectionLabError, errorResult } from "../errors.js";
import { REDACTED, containsText, hasApiKeyPlaceholder } from "../redact.js";
import { v5AccountsKept } from "../currentFinances.js";
import { log } from "../logger.js";
import { assertPlansUnchanged } from "../planVersion.js";
import { restoredSectionMatches } from "./restore.js";
import { assertSnapshotLayout, exportSections, sectionOf } from "../layout.js";
import type { WireMethod } from "../types/wire.js";
import { assertWritesSupported } from "./writeGuard.js";
import { rollbackSummary } from "../changeSummary.js";

/** The Plugin API method that writes each snapshot section back. */
const RESTORE_METHODS: Partial<Record<string, WireMethod>> = {
  currentFinances: "restoreCurrentFinances",
  plans: "restorePlans",
  settings: "restoreSettings",
};

/**
 * A rollback that stopped after writing some of its sections: names the
 * sections restored and those left as they were, and the pre-rollback
 * snapshot that holds the state before the rollback began.
 */
function partialRollbackError(
  err: unknown,
  restored: readonly string[],
  sections: readonly string[],
  preRollbackId: string,
): ProjectionLabError {
  const left = sections.filter((section) => !restored.includes(section));
  const cause = err instanceof Error ? err.message : String(err);
  return new ProjectionLabError(
    err instanceof ProjectionLabError ? err.code : "UNKNOWN",
    `Rollback stopped partway: ${restored.join(", ")} restored, ${left.join(", ") || "none"} not. ${cause}`,
    `Snapshot ${preRollbackId} holds the data from before this rollback; pass it to projectionlab_rollback to undo the part that was written, or fix the cause and run this rollback again.`,
  );
}

export function registerSnapshotTools(
  server: McpServer,
  bridge: Bridge,
  snapshots: SnapshotManager,
) {
  server.registerTool(
    "projectionlab_list_snapshots",
    {
      title: "List Snapshots",
      description:
        "Returns a list of available data snapshots with timestamps, the operation that " +
        "triggered them, and which data sections were saved. Snapshots are created automatically " +
        "before any write operation.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const list = await snapshots.list();
        return {
          content: [{ type: "text", text: toJson(list) }],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "projectionlab_rollback",
    {
      title: "Rollback to Snapshot",
      description:
        "Restores ProjectionLab data from a previously saved snapshot. " +
        "Choose the snapshot with exactly one of snapshotId (an exact ID), " +
        "nBack (how many snapshots back, 1 being the most recent) or " +
        "beforeTime (the latest snapshot strictly before an ISO 8601 time " +
        "carrying an explicit Z or ±HH:MM offset). " +
        "nBack and beforeTime rank snapshots newest first, the order " +
        "projectionlab_list_snapshots shows, and count every saved snapshot " +
        "including the pre-rollback snapshot a confirmed rollback writes, so " +
        "nBack 1 is the top of that list. " +
        "When confirm is false (default), shows the resolved snapshot and what " +
        "the rollback would restore. " +
        "When confirm is true, applies the rollback by calling the appropriate restore methods. " +
        "Use projectionlab_list_snapshots to find available snapshot IDs.",
      inputSchema: {
        snapshotId: z
          .string()
          .optional()
          .describe(
            "Exact ID of the snapshot to restore. Supply exactly one of snapshotId, nBack or beforeTime.",
          ),
        nBack: z
          .number()
          .optional()
          .describe(
            "How many snapshots back to restore, a positive integer with 1 as the most recent. " +
              "Counts every saved snapshot, including the pre-rollback snapshot a confirmed rollback writes, " +
              "in the same newest-first order as projectionlab_list_snapshots. " +
              "Supply exactly one of snapshotId, nBack or beforeTime.",
          ),
        beforeTime: z
          .string()
          .optional()
          .describe(
            "ISO 8601 time carrying an explicit Z or ±HH:MM offset, such as 2026-11-08T15:30:00Z or " +
              "2026-11-08T15:30:00+02:00; restores the latest snapshot taken strictly before it. " +
              "Times without an offset and bare dates are refused because their instant is ambiguous. " +
              "Supply exactly one of snapshotId, nBack or beforeTime.",
          ),
        confirm: z
          .boolean()
          .default(false)
          .describe(
            "Set to true to execute rollback. Default false returns a preview.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async ({ snapshotId, nBack, beforeTime, confirm }) => {
      try {
        await requireEditsEnabled(bridge);

        const snapshot = await resolveSnapshot(snapshots, {
          snapshotId,
          nBack,
          beforeTime,
        });

        // A placeholder that SnapshotManager.get could not restore means no
        // PL_API_KEY is configured; writing it would store the placeholder.
        if (hasApiKeyPlaceholder(snapshot.data)) {
          throw new ProjectionLabError(
            "API_KEY_MISSING",
            `Snapshot ${snapshot.id} holds the Plugin API key placeholder and PL_API_KEY is not set, so the real key cannot be restored`,
            "Set PL_API_KEY to the Plugin API key the exported state carried, then roll back again",
          );
        }
        // Snapshots written before the placeholder existed hold [REDACTED]
        // where the key was; restoring that settings data would store the
        // sentinel as if it were the value. These refusals run before the
        // dry-run preview so the preview fails exactly like the confirmed
        // call would.
        if (containsText(snapshot.data.settings, REDACTED)) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            `Snapshot ${snapshot.id} holds the ${REDACTED} marker inside its settings data, which would be restored in place of the Plugin API key`,
            "Roll back to a snapshot created by the current server version, or replace settings with projectionlab_restore_settings using values typed in full",
          );
        }

        // A ProjectionLab 4 snapshot cannot be written back through the
        // Plugin API; refuse it in the preview as well.
        assertSnapshotLayout(snapshot.layout);
        const currentData = await bridge.exportData({ fresh: true });
        await assertWritesSupported(
          bridge,
          snapshot.sections.flatMap((section) => RESTORE_METHODS[section] ?? []),
        );

        // ProjectionLab 5 restores Current Finances account by account and
        // keeps an account the snapshot does not hold, such as one added
        // since; name those so the preview does not promise to remove them.
        const keptAccounts =
          snapshot.data.currentFinances !== undefined
            ? v5AccountsKept(
                snapshot.data.currentFinances,
                sectionOf(currentData, "currentFinances"),
              )
            : [];
        const kept = keptAccounts.length > 0 ? { keptAccounts } : {};
        // The sections the write below restores: those the backup holds
        // data for and that have a restore method.
        const summary = rollbackSummary({
          timestamp: snapshot.timestamp,
          operation: snapshot.operation,
          sections: snapshot.sections.filter(
            (section) =>
              RESTORE_METHODS[section] !== undefined && snapshot.data[section] !== undefined,
          ),
          keptAccounts,
        });

        if (!confirm) {
          return {
            content: [
              {
                type: "text",
                text: toJson(
                  {
                    dryRun: true,
                    snapshotId: snapshot.id,
                    timestamp: snapshot.timestamp,
                    operation: snapshot.operation,
                    sections: snapshot.sections,
                    ...kept,
                    summary,
                    message:
                      keptAccounts.length > 0
                        ? "This will restore the data sections listed above. The Current Finances accounts in keptAccounts are not in the snapshot and stay as they are. Set confirm=true to proceed."
                        : "This will restore the data sections listed above. Set confirm=true to proceed.",
                  },
                ),
              },
            ],
          };
        }

        // Snapshot current state before rolling back
        const sectionsToBackup: Record<string, unknown> = {};
        for (const section of snapshot.sections) {
          sectionsToBackup[section] = sectionOf(currentData, section);
        }
        const preRollback = await snapshots.create(
          `rollback_pre_${snapshot.id}`,
          snapshot.sections,
          sectionsToBackup,
        );

        const restoredSections: string[] = [];
        let written: WriteContext | void = undefined;
        try {
          // restorePlans replaces every plan, so refuse when a plan was saved
          // in ProjectionLab since the read above. This early check refuses
          // before any section is applied; the plans write below checks again,
          // atomically with the write.
          const currentPlans = exportSections(currentData).plans;
          if (
            snapshot.sections.includes("plans") &&
            snapshot.data.plans !== undefined
          ) {
            await assertPlansUnchanged(bridge, currentPlans);
          }

          // Apply the rollback
          // Plans go first: their conflict check compares against the read
          // above, and a refusal then leaves every section untouched.
          const ordered = [...snapshot.sections].sort(
            (a, b) => Number(b === "plans") - Number(a === "plans"),
          );
          for (const section of ordered) {
            const sectionData = snapshot.data[section];
            if (sectionData === undefined) continue;

            switch (section) {
              case "currentFinances":
                written = await bridge.restoreCurrentFinances(sectionData);
                break;
              case "plans":
                written = await bridge.restorePlansIfUnchanged(
                  currentPlans,
                  sectionData as unknown[],
                );
                break;
              case "settings":
                written = await bridge.restoreSettings(sectionData);
                break;
              default:
                continue;
            }
            restoredSections.push(section);
          }
        } catch (err) {
          if (restoredSections.length === 0) {
            if (refusedBeforeWrite(err)) await snapshots.discard(preRollback.id);
            throw err;
          }
          throw partialRollbackError(err, restoredSections, snapshot.sections, preRollback.id);
        }

        // Re-read and confirm each restored section landed.
        let unverifiedSections: string[] = restoredSections;
        try {
          await new Promise((r) => setTimeout(r, 1000));
          const fresh = await bridge.exportData({ fresh: true });
          unverifiedSections = restoredSections.filter(
            (section) =>
              !restoredSectionMatches(
                section,
                snapshot.data[section],
                sectionOf(fresh, section),
              ),
          );
        } catch (err) {
          log.warn("rollback", `Post-write verification failed: ${err}`);
        }
        const verified = unverifiedSections.length === 0;

        return {
          content: [
            {
              type: "text",
              text: toJson(
                {
                  // true means the write was accepted; `verified` says
                  // whether the re-read matched.
                  success: true,
                  ...writeContextFields(written),
                  verified,
                  restoredSections,
                  ...(verified ? {} : { unverifiedSections }),
                  ...kept,
                  summary,
                  fromSnapshot: snapshot.id,
                  message: verified
                    ? "Rollback complete and verified. A pre-rollback snapshot was also saved."
                    : "Rollback was written but the re-read did not match the snapshot for the sections in unverifiedSections. A pre-rollback snapshot was saved; check the data in ProjectionLab.",
                },
              ),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
