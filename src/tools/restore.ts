import { z } from "zod";
import { toJson } from "../json.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Bridge, writeContextFields } from "../bridge.js";
import type { SnapshotManager } from "../snapshot.js";
import { requireEditsEnabled } from "../editAccess.js";
import {
  ProjectionLabError,
  errorResult,
  redactedSecretsError,
} from "../errors.js";
import { exportSections, sectionOf } from "../layout.js";
import { v5AccountsKept } from "../currentFinances.js";
import { log } from "../logger.js";
import { containsSubset } from "../plans.js";
import { findRedactedSecretPaths, keepStoredSecrets, redactSecrets } from "../redact.js";
import {
  createDiffBudget,
  diffPlan,
  type DiffBudget,
  type EventSectionDiff,
  type FieldSectionDiff,
} from "../diff.js";
import { assertWritesSupported } from "./writeGuard.js";
import {
  restoreCurrentFinancesSummary,
  restorePlansSummary,
  restoreSettingsSummary,
} from "../changeSummary.js";

type Obj = Record<string, unknown>;

/** Strip the `lastUpdated` stamp ProjectionLab sets when it saves a plan. */
function withoutPlanStamps(plans: unknown): unknown {
  if (!Array.isArray(plans)) return plans;
  return plans.map((p) => {
    if (!p || typeof p !== "object" || Array.isArray(p)) return p;
    const { lastUpdated: _stamp, ...rest } = p as Obj;
    return rest;
  });
}

/** Strip the top-level `lastUpdated` stamp ProjectionLab sets when it saves a document. */
function withoutStamp(document: unknown): unknown {
  if (!document || typeof document !== "object" || Array.isArray(document)) return document;
  const { lastUpdated: _stamp, ...rest } = document as Obj;
  return rest;
}

/**
 * True when a fresh export shows the restored `expected` data for `section`.
 * The app may add fields of its own and re-stamps `lastUpdated` on each saved
 * plan and on the Current Finances and Settings documents, so this checks that every
 * restored value other than those stamps is present rather than requiring
 * byte-for-byte equality.
 */
export function restoredSectionMatches(
  section: string,
  expected: unknown,
  actual: unknown,
): boolean {
  if (section === "plans") {
    return containsSubset(withoutPlanStamps(expected), actual);
  }
  if (section === "currentFinances" || section === "settings") {
    return containsSubset(withoutStamp(expected), actual);
  }
  return containsSubset(expected, actual);
}

async function verify(
  bridge: Bridge,
  section: string,
  expected: unknown,
): Promise<{ verified: boolean; detail?: string }> {
  try {
    await new Promise((r) => setTimeout(r, 1000));
    const fresh = await bridge.exportData({ fresh: true });
    const actual = sectionOf(fresh, section);
    if (actual === undefined) {
      return {
        verified: false,
        detail: `Section "${section}" not found after restore`,
      };
    }
    if (restoredSectionMatches(section, expected, actual)) {
      return { verified: true };
    }
    return {
      verified: false,
      detail: `Section "${section}" did not match the requested restore payload`,
    };
  } catch (err) {
    log.warn("restore", `Post-write verification failed: ${err}`);
    return { verified: false, detail: "Verification re-read failed" };
  }
}

// --- Plan diff for the dry run and the confirmed result ---

function planName(plan: Obj): string {
  return String(plan.name ?? plan.id ?? "unnamed");
}

interface PlanDiffEntry {
  name: string;
  status: "unchanged" | "modified" | "added" | "removed";
  /** The plan sections whose contents differ, in plan-section order. */
  changedSections?: string[];
  /** The field-level diff of each changed section. */
  sections?: Record<string, EventSectionDiff | FieldSectionDiff>;
  /** Plan fields outside the sections that differ, as `path: "before → after"`. */
  changes?: Record<string, string>;
  /** Plan field changes the diff budget left out of `changes`. */
  omittedChanges?: number;
}

/**
 * Compare the plans a restore would write with the live plans, matched by id.
 * A matched plan is compared field by field with `diffPlan` (the
 * projectionlab_diff engine, computed fields left out), so a plan reads as
 * unchanged only when its contents match. One budget bounds the whole preview.
 */
function diffPlans(
  current: unknown[],
  incoming: Obj[],
): { entries: PlanDiffEntry[]; budget: DiffBudget } {
  const budget = createDiffBudget();
  const currentMap = new Map<string, Obj>();
  for (const p of current) {
    if (p && typeof p === "object") {
      const obj = p as Obj;
      const id = String(obj.id ?? "");
      if (id) currentMap.set(id, obj);
    }
  }

  const incomingMap = new Map<string, Obj>();
  for (const p of incoming) {
    const id = String(p.id ?? "");
    if (id) incomingMap.set(id, p);
  }

  const result: PlanDiffEntry[] = [];

  for (const [id, inPlan] of incomingMap) {
    const curPlan = currentMap.get(id);
    if (!curPlan) {
      result.push({ name: planName(inPlan), status: "added" });
      continue;
    }

    const diff = diffPlan(curPlan, inPlan, budget);
    if (!diff.changed) {
      result.push({ name: planName(inPlan), status: "unchanged" });
      continue;
    }
    const changedSections = diff.changedSections ?? [];
    const sections: Record<string, EventSectionDiff | FieldSectionDiff> = {};
    for (const section of changedSections) {
      const sectionDiff = diff.sections?.[section];
      if (sectionDiff) sections[section] = sectionDiff;
    }
    result.push({
      name: planName(inPlan),
      status: "modified",
      ...(changedSections.length > 0 ? { changedSections, sections } : {}),
      ...(diff.changes ? { changes: diff.changes } : {}),
      ...(diff.omittedChanges ? { omittedChanges: diff.omittedChanges } : {}),
    });
  }

  for (const [id, curPlan] of currentMap) {
    if (!incomingMap.has(id)) {
      result.push({ name: planName(curPlan), status: "removed" });
    }
  }

  return { entries: result, budget };
}

export function registerRestoreTools(
  server: McpServer,
  bridge: Bridge,
  snapshots: SnapshotManager,
) {
  // --- Restore Current Finances ---
  server.registerTool(
    "projectionlab_restore_current_finances",
    {
      title: "Restore Current Finances",
      description:
        "REPLACES the Current Finances state with the provided data. " +
        "Every non-account field and each submitted account is replaced whole, but an " +
        "account missing from the submission is kept, not deleted; the preview lists those as keptAccounts. " +
        "When confirm is false (default), returns a dry-run preview WITHOUT modifying anything. " +
        "When confirm is true, auto-snapshots current state then applies the replacement. " +
        "Use projectionlab_rollback with that snapshot to undo it; a manual export first is not needed.",
      inputSchema: {
        currentFinances: z
          .record(z.string(), z.unknown())
          .describe("Complete Current Finances object to replace with"),
        confirm: z
          .boolean()
          .default(false)
          .describe(
            "Set to true to execute. Default false returns a dry-run preview.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async ({ currentFinances, confirm }) => {
      try {
        await requireEditsEnabled(bridge);
        const redactedPaths = findRedactedSecretPaths(currentFinances);
        if (redactedPaths.length > 0) {
          throw redactedSecretsError("currentFinances", redactedPaths);
        }

        await assertWritesSupported(bridge, ["restoreCurrentFinances"]);
        const exportData = await bridge.exportData({ fresh: true });
        const stored = sectionOf(exportData, "currentFinances");
        const keptAccounts = v5AccountsKept(currentFinances, stored);
        const summary = restoreCurrentFinancesSummary({
          topLevelKeys: Object.keys(currentFinances),
          keptAccounts,
        });
        if (!confirm) {
          const topKeys = Object.keys(currentFinances);
          return {
            content: [
              {
                type: "text",
                text: toJson(
                  {
                    dryRun: true,
                    operation: "restoreCurrentFinances",
                    topLevelKeys: topKeys,
                    keptAccounts,
                    summary,
                    warning:
                      "This will replace every Current Finances field and each submitted account. Accounts in keptAccounts are not in the submission and stay as they are. Set confirm=true to proceed.",
                  },
                ),
              },
            ],
          };
        }

        const snapshot = await snapshots.create("restoreCurrentFinances", ["currentFinances"], {
          currentFinances: stored,
        });

        const written = await snapshots.guard(snapshot, () => bridge.restoreCurrentFinances(currentFinances));

        const { verified, detail } = await verify(
          bridge,
          "currentFinances",
          currentFinances,
        );

        return {
          content: [
            {
              type: "text",
              text: toJson(
                {
                  success: true,
                  ...writeContextFields(written),
                  verified,
                  ...(detail ? { verificationDetail: detail } : {}),
                  keptAccounts,
                  summary,
                  message: verified
                    ? "Current Finances replaced and verified. Snapshot saved."
                    : "Current Finances replaced. Snapshot saved. Verification inconclusive - check with projectionlab_get_current_finances.",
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

  // --- Restore Plans ---
  server.registerTool(
    "projectionlab_restore_plans",
    {
      title: "Restore Plans",
      description:
        "REPLACES ALL plans with the provided array. " +
        "This is a FULL REPLACEMENT - every existing plan is overwritten. " +
        "An empty array is refused. " +
        "When confirm is false (default), returns a detailed dry-run diff showing plans " +
        "added/removed/modified with per-section event count changes. " +
        "When confirm is true, auto-snapshots current plans then applies the replacement. " +
        "Use projectionlab_rollback with that snapshot to undo it; a manual export first is not needed.",
      inputSchema: {
        plans: z
          .array(z.record(z.string(), z.unknown()))
          .describe("Complete array of plan objects to replace with"),
        confirm: z
          .boolean()
          .default(false)
          .describe(
            "Set to true to execute. Default false returns a dry-run preview.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async ({ plans, confirm }) => {
      try {
        await requireEditsEnabled(bridge);
        const redactedPaths = findRedactedSecretPaths(plans);
        if (redactedPaths.length > 0) {
          throw redactedSecretsError("plans", redactedPaths);
        }
        // restorePlans deletes every plan the array leaves out, and
        // ProjectionLab always keeps at least one plan.
        if (plans.length === 0) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            "plans is empty; replacing the plans with an empty array would delete every plan",
            "Send the complete array of plans to keep. To remove one plan, use projectionlab_delete_plan. Nothing was written.",
          );
        }

        await assertWritesSupported(bridge, ["restorePlans"]);
        const exportData = await bridge.exportData({ fresh: true });
        const currentPlans = exportSections(exportData).plans;
        const { entries, budget } = diffPlans(currentPlans, plans);
        const planDiff = redactSecrets(entries, { byName: true });
        const summary = restorePlansSummary({
          currentCount: currentPlans.length,
          incomingCount: plans.length,
          planDiff,
        });

        if (!confirm) {
          return {
            content: [
              {
                type: "text",
                text: toJson(
                  {
                    dryRun: true,
                    operation: "restorePlans",
                    currentPlanCount: currentPlans.length,
                    incomingPlanCount: plans.length,
                    planDiff,
                    ...(budget.omittedFieldChanges > 0
                      ? { omittedFieldChanges: budget.omittedFieldChanges }
                      : {}),
                    ...(budget.omittedEntries > 0
                      ? { omittedEntries: budget.omittedEntries }
                      : {}),
                    summary,
                    warning:
                      "This will REPLACE ALL plans. Set confirm=true to proceed.",
                  },
                ),
              },
            ],
          };
        }

        const snapshot = await snapshots.create("restorePlans", ["plans"], {
          plans: sectionOf(exportData, "plans"),
        });

        const written = await snapshots.guard(snapshot, () => bridge.restorePlansIfUnchanged(currentPlans, plans));

        const { verified, detail } = await verify(bridge, "plans", plans);

        return {
          content: [
            {
              type: "text",
              text: toJson(
                {
                  success: true,
                  ...writeContextFields(written),
                  verified,
                  ...(detail ? { verificationDetail: detail } : {}),
                  planDiff,
                  summary,
                  message: verified
                    ? "All plans replaced and verified. Snapshot saved."
                    : "All plans replaced. Snapshot saved. Verification inconclusive - check with projectionlab_describe_schema.",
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

  // --- Restore Settings ---
  server.registerTool(
    "projectionlab_restore_settings",
    {
      title: "Restore Settings",
      description:
        "REPLACES the Settings state with the provided data. " +
        "This is a FULL REPLACEMENT, not a patch. " +
        "A secret field that a read returned as [REDACTED], such as the Plugin API key, keeps its stored value; " +
        "leave it as [REDACTED]. A payload that leaves out a stored secret is refused, since the replacement would erase it. " +
        "When confirm is false (default), returns a dry-run preview. " +
        "When confirm is true, auto-snapshots then applies the replacement. " +
        "Use projectionlab_rollback with that snapshot to undo it; a manual export first is not needed.",
      inputSchema: {
        settings: z
          .record(z.string(), z.unknown())
          .describe("Complete settings object to replace with"),
        confirm: z
          .boolean()
          .default(false)
          .describe(
            "Set to true to execute. Default false returns a dry-run preview.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async ({ settings: submitted, confirm }) => {
      try {
        await requireEditsEnabled(bridge);
        await assertWritesSupported(bridge, ["restoreSettings"]);

        // Settings hold the Plugin API key, which every read hides. Each
        // hidden secret takes its stored value, and a payload that leaves a
        // stored secret out is refused: the whole-document replace would
        // erase it, and an erased key disconnects this server.
        const exportData = await bridge.exportData({ fresh: true });
        const stored = sectionOf(exportData, "settings");
        const { value: settings, kept, unfilled, dropped } = keepStoredSecrets(submitted, stored);
        if (unfilled.length > 0) {
          throw redactedSecretsError("settings", unfilled);
        }
        if (dropped.length > 0) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            `settings leaves out stored secret values at: ${dropped.join(", ")}`,
            "projectionlab_restore_settings replaces the whole settings document, so a secret left out is erased, and erasing the Plugin API key disconnects this server. " +
              "Include each of these fields as the [REDACTED] value the read returned; the stored value is kept. Nothing was written.",
          );
        }
        const keptSecrets = kept.length > 0 ? { keptSecrets: kept } : {};
        const summary = restoreSettingsSummary({
          topLevelKeys: Object.keys(settings),
          keptSecrets: kept,
        });

        if (!confirm) {
          return {
            content: [
              {
                type: "text",
                text: toJson(
                  {
                    dryRun: true,
                    operation: "restoreSettings",
                    topLevelKeys: Object.keys(settings),
                    ...keptSecrets,
                    summary,
                    warning:
                      "This will REPLACE all Settings. Set confirm=true to proceed.",
                  },
                ),
              },
            ],
          };
        }

        const snapshot = await snapshots.create("restoreSettings", ["settings"], {
          settings: stored,
        });

        const written = await snapshots.guard(snapshot, () => bridge.restoreSettings(settings));

        const { verified, detail } = await verify(bridge, "settings", settings);

        return {
          content: [
            {
              type: "text",
              text: toJson(
                {
                  success: true,
                  ...writeContextFields(written),
                  verified,
                  ...(detail ? { verificationDetail: detail } : {}),
                  ...keptSecrets,
                  summary,
                  message: verified
                    ? "Settings replaced and verified. Snapshot saved."
                    : "Settings replaced. Snapshot saved. Verification inconclusive.",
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
