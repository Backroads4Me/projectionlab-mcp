import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Bridge } from "../bridge.js";
import { errorResult } from "../errors.js";
import { toJson } from "../json.js";
import { auditPlan } from "../planAudit.js";
import {
  planNotFoundError,
  requirePlans,
  resolvePlanIndex,
  type PlanObj,
} from "../plans.js";
import { redactSecrets } from "../redact.js";

export function registerAuditPlanTool(server: McpServer, bridge: Bridge) {
  server.registerTool(
    "projectionlab_audit_plan",
    {
      title: "Audit Plan for Modeling Pitfalls",
      description:
        "Read-only deterministic audit of ONE plan for common ProjectionLab modeling mistakes: " +
        "an ACA Marketplace expense without a benchmark premium, an ACA ceiling with no ACA expense, " +
        "a Maximize Contribution priority starving later priorities, Prioritize Accounts bond " +
        "placement shadowing an account's stock growth rate, grow$ compounding before an event starts, " +
        "Textbook Withdrawals overriding discretionary spending events, a manual expense that may repeat the " +
        "Medicare premiums ProjectionLab generates, ACA coverage ending before Medicare starts, income and expenses " +
        "that ended before this year, and custom milestones nothing uses. Returns findings with " +
        "severity, location and explanation; it changes nothing and starts no projection.",
      inputSchema: {
        planIdentifier: z
          .string()
          .trim()
          .min(1)
          .describe("Plan name or exact plan ID"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ planIdentifier }) => {
      try {
        const data = await bridge.exportData();
        const plans = requirePlans(data);
        const planIndex = resolvePlanIndex(plans, planIdentifier);
        if (planIndex === -1) throw planNotFoundError(plans, planIdentifier);
        const plan = plans[planIndex] as PlanObj;
        const result = auditPlan(plan);
        return {
          content: [
            {
              type: "text",
              text: toJson(
                redactSecrets(
                  {
                    planName: plan.name,
                    planId: plan.id,
                    ...result,
                  },
                  { byName: true },
                ),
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
