import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Bridge } from "../bridge.js";
import { errorResult } from "../errors.js";
import { toJson } from "../json.js";
import { textOrFile } from "../largeOutput.js";
import { redactSecrets } from "../redact.js";
import { switchedOffNote } from "../switchedOff.js";
import {
  NOT_REPORTED,
  resolvePlan,
  getEvents,
  planNotFoundError,
  requirePlans,
} from "../plans.js";

/** `{ switchedOffKeys }` when `value` holds switched-off copies, else `{}`. */
export function switchedOffField(
  value: unknown,
  prefix = "",
): { switchedOffKeys?: ReturnType<typeof switchedOffNote> } {
  const note = switchedOffNote(value, prefix);
  return note ? { switchedOffKeys: note } : {};
}

/** The sentence each raw read tool's description carries about the note. */
export const SWITCHED_OFF_TOOL_NOTE =
  'When the data holds keys starting with "_" (other than _meta), the result adds a ' +
  "top-level switchedOffKeys note listing their paths: they are switched-off copies " +
  "ProjectionLab keeps so a feature can be turned back on, and ProjectionLab ignores them.";

export function registerGetPlanTool(server: McpServer, bridge: Bridge) {
  server.registerTool(
    "projectionlab_get_plan",
    {
      title: "Get Plan",
      description:
        "Returns a single plan by name or ID. Much smaller than export_data. " +
        "Use this for deep analysis of a specific plan; prefer " +
        "projectionlab_get_plan_section when only one aspect is needed. " +
        "Accepts a plan name (case-insensitive; a partial match must identify exactly one plan) or exact plan ID. " +
        SWITCHED_OFF_TOOL_NOTE,
      inputSchema: {
        planIdentifier: z
          .string()
          .trim()
          .min(1)
          .describe(
            "Plan name (case-insensitive; a partial match must identify exactly one plan) or exact plan ID",
          ),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async ({ planIdentifier }) => {
      try {
        const data = await bridge.exportData();
        const plans = requirePlans(data);
        const plan = resolvePlan(plans, planIdentifier);
        if (!plan) throw planNotFoundError(plans, planIdentifier);

        const header = {
          name: plan.name,
          id: plan.id,
          milestoneCount: getEvents(plan.milestones).length,
          incomeEventCount: getEvents(plan.income).length,
          expenseEventCount: getEvents(plan.expenses).length,
          accountEventCount: getEvents(plan.accounts).length,
          assetEventCount: getEvents(plan.assets).length,
          sections: Object.keys(plan).sort(),
          // A ProjectionLab 5 plan carries no `active` flag, so the header
          // says so rather than implying the plan is inactive.
          layout: "v5",
          active: NOT_REPORTED,
          ...switchedOffField(plan),
        };

        const output = `Plan summary: ${toJson(header)}\n\nFull plan data:\n${toJson(redactSecrets(plan, { byName: true }))}`;

        return {
          content: [
            {
              type: "text",
              text: await textOrFile(output, "plan", { planSummary: header }),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
