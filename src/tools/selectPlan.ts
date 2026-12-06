import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readAppState, type AppState, type PlanRef } from "../appResults.js";
import type { Bridge } from "../bridge.js";
import { requireEditsEnabled } from "../editAccess.js";
import { ProjectionLabError, errorResult } from "../errors.js";
import { toJson } from "../json.js";
import { exportSections } from "../layout.js";
import { planNotFoundError, requirePlans, resolvePlan, type PlanObj } from "../plans.js";
import type { SnapshotManager } from "../snapshot.js";
import { assertWritesSupported } from "./writeGuard.js";

const SWITCH_POLL_MS = 200;
const SWITCH_TIMEOUT_MS = 5_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface SelectPlanResult {
  switched: boolean;
  previousPlan: PlanRef;
  activePlan: PlanRef;
  state: AppState;
  snapshotId?: string;
}

/**
 * Resolve `planIdentifier` (ID, name, or unique substring) and switch
 * ProjectionLab's active plan by updating `settings.plan.activeId` via
 * `restoreSettings`, waiting until the live store reflects the change.
 */
export async function selectPlanInApp(
  bridge: Bridge,
  snapshots: SnapshotManager,
  planIdentifier: string,
  { pollMs = SWITCH_POLL_MS, timeoutMs = SWITCH_TIMEOUT_MS } = {},
): Promise<SelectPlanResult> {
  const before = await readAppState(bridge);
  const data = await bridge.exportData({ fresh: true });
  const plans = requirePlans(data);
  const target = resolvePlan(plans, planIdentifier);
  if (!target) throw planNotFoundError(plans, planIdentifier);

  const targetId = String(target.id ?? "");
  if (before.activePlan.id === targetId) {
    return { switched: false, previousPlan: before.activePlan, activePlan: before.activePlan, state: before };
  }

  await requireEditsEnabled(bridge);
  await assertWritesSupported(bridge, ["restoreSettings"]);

  const storedSettings = exportSections(data).settings;
  if (!storedSettings || typeof storedSettings !== "object" || Array.isArray(storedSettings)) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      "Settings object not found in export.",
      "Verify that ProjectionLab is loaded and try again.",
    );
  }

  const nextSettings = structuredClone(storedSettings) as PlanObj;
  const prevPlan =
    nextSettings.plan && typeof nextSettings.plan === "object" && !Array.isArray(nextSettings.plan)
      ? (nextSettings.plan as PlanObj)
      : {};
  nextSettings.plan = { ...prevPlan, activeId: targetId };

  const snapshot = await snapshots.create("selectPlan", ["settings"], { settings: storedSettings });
  await snapshots.guard(snapshot, () => bridge.restoreSettings(nextSettings));

  const deadline = Date.now() + timeoutMs;
  let after = await readAppState(bridge);
  while (after.activePlan.id !== targetId && Date.now() < deadline) {
    await sleep(pollMs);
    after = await readAppState(bridge);
  }
  if (after.activePlan.id !== targetId) {
    throw new ProjectionLabError(
      "TIMEOUT",
      `Updated settings.plan.activeId to "${String(target.name ?? targetId)}" (${targetId}), but ProjectionLab still reports "${after.activePlan.name}" (${after.activePlan.id}) as active.`,
      "Reload the ProjectionLab tab or select the plan in the sidebar, then try again.",
    );
  }

  return {
    switched: true,
    previousPlan: before.activePlan,
    activePlan: after.activePlan,
    state: after,
    snapshotId: snapshot.id,
  };
}

export function registerSelectPlanTool(
  server: McpServer,
  bridge: Bridge,
  snapshots: SnapshotManager,
) {
  server.registerTool(
    "projectionlab_select_plan",
    {
      title: "Select Active Plan",
      description:
        "Switches the active plan open in ProjectionLab (by plan ID or name) by updating " +
        "settings.plan.activeId and waiting until ProjectionLab activates it. Changes no financial " +
        "data, requires Enable agent plan edits, and snapshots settings first.",
      inputSchema: {
        planIdentifier: z.string().trim().min(1).describe("Plan ID or name (exact or unique substring)"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ planIdentifier }) => {
      try {
        const result = await selectPlanInApp(bridge, snapshots, planIdentifier);
        return {
          content: [
            {
              type: "text",
              text: toJson({
                success: true,
                switched: result.switched,
                previousPlan: result.previousPlan,
                activePlan: result.activePlan,
                screen: result.state.route,
                ...(result.snapshotId ? { snapshotId: result.snapshotId } : {}),
                summary: result.switched
                  ? `Switched active plan in ProjectionLab: "${result.previousPlan.name}" → "${result.activePlan.name}".`
                  : `Plan "${result.activePlan.name}" is already active in ProjectionLab.`,
              }),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
