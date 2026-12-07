import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Bridge } from "../bridge.js";
import { errorResult, ProjectionLabError } from "../errors.js";
import { toJson } from "../json.js";
import { planNotFoundError, requirePlans, resolvePlan } from "../plans.js";
import { redactSecrets } from "../redact.js";

import type { PlanRef } from "../types/wire.js";

function planLabel(plan: PlanRef): string {
  const name = plan.name.trim();
  if (name && plan.id) return `"${name}" (${plan.id})`;
  if (plan.id) return plan.id;
  if (name) return `"${name}"`;
  return "the previous plan";
}

/**
 * Registers `projectionlab_select_plan`, which switches the active plan open
 * in the user's ProjectionLab tab via the in-page `selectPlan` action.
 */
export function registerSelectPlanTool(server: McpServer, bridge: Bridge) {
  server.registerTool(
    "projectionlab_select_plan",
    {
      title: "Select Active Plan",
      description:
        "Switches the active plan open in ProjectionLab (by plan ID, name, or unique substring). " +
        "Acts in the tab with plan edits off and no confirm step, changes no plan inputs or settings, " +
        "and leaves ProjectionLab on its current screen. Refused with APP_BUSY while a dialog, Compare, or " +
        "What If is open, and with RUN_IN_PROGRESS while a Chance of Success run is active. Switching plans " +
        "resets any unsaved in-session Chance of Success results for the previous plan, so switch plans only " +
        "when the user asks.",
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
        if (typeof bridge.selectPlan !== "function") {
          throw new ProjectionLabError(
            "EXECUTOR_OUTDATED",
            "This bridge cannot switch plans in ProjectionLab",
            "Ask the user to update the MCP Bridge for ProjectionLab extension, or paste a fresh snippet from projectionlab_get_bootstrap.",
          );
        }
        const data = await bridge.exportData({ fresh: true });
        const plans = requirePlans(data);
        const target = resolvePlan(plans, planIdentifier);
        if (!target) throw planNotFoundError(plans, planIdentifier);

        const targetId = String(target.id ?? "");
        if (!targetId) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            `Plan "${String(target.name ?? planIdentifier)}" has no id.`,
            "Choose another plan or check the export.",
          );
        }

        const result = await bridge.selectPlan(targetId);
        const summary = result.switched
          ? `Switched the active plan in ProjectionLab from ${planLabel(result.previousPlan)} to ${planLabel(result.activePlan)}.`
          : `Plan ${planLabel(result.activePlan)} is already active in ProjectionLab.`;
        const payload = {
          source: "ProjectionLab",
          switched: result.switched,
          previousPlan: result.previousPlan,
          activePlan: result.activePlan,
          screen: result.route,
          summary,
        };
        return {
          content: [
            {
              type: "text" as const,
              text: toJson(redactSecrets(payload, { byName: true })),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
