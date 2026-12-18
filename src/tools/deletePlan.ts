import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Bridge, writeContextFields } from "../bridge.js";
import type { SnapshotManager } from "../snapshot.js";
import { requireEditsEnabled } from "../editAccess.js";
import {
  selectPlanForDeletion,
  verifyPlanDeletion,
  withoutPlan,
  workspaceBaselineId,
} from "../deletePlan.js";
import { errorResult } from "../errors.js";
import { log } from "../logger.js";
import { toJson } from "../json.js";
import { getEvents, requirePlans, type PlanObj } from "../plans.js";
import { exportSections } from "../layout.js";
import { readAppState } from "../appResults.js";
import { assertWritesSupported } from "./writeGuard.js";
import { deletePlanSummary } from "../changeSummary.js";

export function registerDeletePlanTool(
  server: McpServer,
  bridge: Bridge,
  snapshots: SnapshotManager,
) {
  server.registerTool(
    "projectionlab_delete_plan",
    {
      title: "Delete Plan",
      description:
        "Permanently removes one plan by exact plan ID; names are never matched, so get the ID " +
        "from projectionlab_describe_schema first. Refuses the last remaining plan, the plan open " +
        "in ProjectionLab (read from the page, not from workspace settings), and the workspace's " +
        "baseline (Main) plan. Switch the page away from a plan before deleting it. " +
        "When confirm is false (default), returns a dry-run preview. When confirm is true, " +
        "auto-snapshots all plans, writes the remaining plans, and verifies the deleted plan is " +
        "gone while every other plan is unchanged. projectionlab_rollback on the snapshot " +
        "restores the deleted plan.",
      inputSchema: {
        planId: z
          .string()
          .trim()
          .min(1)
          .describe(
            "Exact plan ID only (from projectionlab_describe_schema). Names are not accepted for deletion.",
          ),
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
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ planId, confirm }) => {
      try {
        await requireEditsEnabled(bridge);

        await assertWritesSupported(bridge, ["restorePlans"]);
        // Fail closed: without the page's open plan, the deletion safety
        // check would rely on stale workspace settings.
        const page = await readAppState(bridge);
        const data = await bridge.exportData({ fresh: true });
        const plans = requirePlans(data);
        const target = selectPlanForDeletion(plans, planId, {
          activePlanId: page.activePlan.id,
          baselineId: workspaceBaselineId(exportSections(data).settings),
        });

        const preview = {
          plan: { name: target.name, id: target.id },
          planCount: `${plans.length} → ${plans.length - 1}`,
          eventCounts: {
            income: getEvents(target.income).length,
            expenses: getEvents(target.expenses).length,
            accounts: getEvents(target.accounts).length,
            assets: getEvents(target.assets).length,
            milestones: getEvents(target.milestones).length,
            priorities: getEvents(target.priorities).length,
          },
        };

        const summary = deletePlanSummary({
          planName: target.name,
          counts: preview.eventCounts,
        });

        if (!confirm) {
          return {
            content: [
              {
                type: "text",
                text: toJson({
                  dryRun: true,
                  operation: "deletePlan",
                  ...preview,
                  summary,
                  warning: `This will delete plan "${String(target.name)}" and all of its events. Set confirm=true to proceed. The plans are snapshotted first, so projectionlab_rollback can restore the plan.`,
                }),
              },
            ],
          };
        }

        const snapshot = await snapshots.create("deletePlan", ["plans"], {
          plans,
        });
        log.info("deletePlan", `Deleting plan "${String(target.name)}"`);
        const written = await snapshots.guard(snapshot, () =>
          bridge.restorePlansIfUnchanged(plans, withoutPlan(plans, String(target.id))),
        );

        const verifyData = await bridge.exportData({ fresh: true });
        const after = exportSections(verifyData).plans;
        const problems = verifyPlanDeletion(plans, after, String(target.id));
        const verified = problems.length === 0;

        return {
          content: [
            {
              type: "text",
              text: toJson({
                success: true,
                ...writeContextFields(written),
                ...preview,
                summary,
                verified,
                ...(verified ? {} : { verificationProblems: problems }),
                snapshotId: snapshot.id,
                message: verified
                  ? "Plan deleted and verified. Snapshot saved; projectionlab_rollback with this snapshotId restores the plan."
                  : `Delete sent but verification found problems. Check the plans in ProjectionLab; projectionlab_rollback with snapshotId ${snapshot.id} restores the previous plans.`,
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
