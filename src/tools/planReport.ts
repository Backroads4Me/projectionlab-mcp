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
        "Returns a markdown document, \"Plan Inputs and Assumptions\", recording one plan's " +
        "inputs and settings, to keep, print, or share, for example with a financial " +
        "advisor who builds their own plan from the same starting point: the household and " +
        "life expectancies, Current Finances (accounts, real assets and debts, shared by " +
        "every plan), each milestone with its date, income, expenses, flows, how the plan " +
        "treats each account and asset, and the plan settings in effect. It " +
        "holds no projections or Chance of Success. It also saves a print-ready HTML copy, " +
        "owner-only, under ~/.projectionlab-mcp/reports/ and gives its path and a file:// " +
        "link: opened in a browser, its Print or save as PDF button prints it. Give the " +
        "user the link and that step. " +
        "Names follow ProjectionLab 5's on-screen labels, and secret-named fields are " +
        "redacted. Use this when the user wants a document of a plan's inputs and assumptions, " +
        "to export, print, keep, or share for review; use projectionlab_get_settings_report " +
        "to review or compare settings " +
        "alone. Present the report to the user as returned; it holds private figures, so " +
        "never send it anywhere outside the conversation.",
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
