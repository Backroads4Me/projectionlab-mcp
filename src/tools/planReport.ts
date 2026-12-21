import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Bridge } from "../bridge.js";
import { errorResult } from "../errors.js";
import { renderPlanReport } from "../planReport.js";
import { planDisplayName, planNotFoundError, requirePlans, resolvePlan } from "../plans.js";
import { redactSecrets } from "../redact.js";
import { savePrintCopy } from "../reportCopy.js";

export function registerPlanReportTool(server: McpServer, bridge: Bridge) {
  server.registerTool(
    "projectionlab_get_plan_report",
    {
      title: "Get Plan Inputs and Assumptions Report",
      description:
        "Returns a markdown document, \"Plan Inputs and Assumptions\", recording one plan's household, Current Finances, milestones, income, expenses, flows, account/asset handling, and active settings (with no projections or Chance of Success). " +
        "Use this to export, print, or share a full plan input summary (use projectionlab_get_settings_report for settings alone). " +
        "Also saves an owner-only print-ready HTML copy under ~/.projectionlab-mcp/reports/ and returns its path and file:// link (open in a browser to Print or save as PDF); give the user the link and that step. " +
        "Present the report to the user as returned; it holds private figures, so never send it anywhere outside the conversation.",
      inputSchema: {
        planIdentifier: z
          .string()
          .trim()
          .min(1)
          .describe("Plan name (case-insensitive exact or unique partial match) or exact plan ID"),
      },
      annotations: {
        readOnlyHint: false,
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
        const markdown = renderPlanReport(data, plan);
        // The name the report shows, so the saved copy's title and file name
        // are scrubbed the way its body is.
        const name = redactSecrets(planDisplayName(plan), { byName: true });
        const note = await savePrintCopy(markdown, `Plan Inputs and Assumptions: ${name}`, name);
        return {
          content: [
            { type: "text", text: markdown },
            { type: "text", text: note },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
