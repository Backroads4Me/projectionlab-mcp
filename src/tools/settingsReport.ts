import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Bridge } from "../bridge.js";
import { ProjectionLabError, errorResult } from "../errors.js";
import { PLAN_SETTING_SECTIONS } from "../planSettings.js";
import { planDisplayName, planNotFoundError, requirePlans, resolvePlan } from "../plans.js";
import { redactSecrets } from "../redact.js";
import { savePrintCopy } from "../reportCopy.js";
import { renderSettingsReport } from "../settingsReport.js";

const PLAN_IDENTIFIER =
  "Plan name (case-insensitive; a partial match must identify exactly one plan) or exact plan ID";

export function registerSettingsReportTool(server: McpServer, bridge: Bridge) {
  server.registerTool(
    "projectionlab_get_settings_report",
    {
      title: "Get Plan Settings Report",
      description:
        "Returns a human-readable markdown report of every stored plan setting (assumptions, " +
        "taxes and estate in variables; Chance of Success in montecarlo; the withdrawal " +
        "strategy), grouped by topic: main settings first (growth and inflation, spending " +
        "and withdrawals, the withdrawal strategy, tax strategy, taxes, bonds), then more " +
        "and advanced ones. Rows use the ProjectionLab 5 on-screen label where one is " +
        "recorded and a descriptive name in italics otherwise, with values shown as the app " +
        "shows them (percentages, dollars, On/Off, milestone and account names). Settings " +
        "the plan's current choices leave unused are listed near the end with the choice " +
        "that would use them, and stored paths with no name close the report. " +
        "Give comparePlanIdentifier to put a second plan in its own column with a Differs " +
        "marker and a count of differing settings. Use this when the user asks to see, " +
        "review or compare plan settings; use projectionlab_get_plan_settings for the " +
        "paths and types a write needs, and projectionlab_diff for events and accounts. " +
        "It also saves a print-ready HTML copy, owner-only, under ~/.projectionlab-mcp/reports/ " +
        "and gives its path and a file:// link: opened in a browser, its Print or save as " +
        "PDF button prints it. Give the user the link and that step. " +
        "Present the report to the user as returned; it holds private figures, so never " +
        "send it anywhere outside the conversation.",
      inputSchema: {
        planIdentifier: z.string().trim().min(1).describe(PLAN_IDENTIFIER),
        comparePlanIdentifier: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(`Second plan to compare against. ${PLAN_IDENTIFIER}`),
        section: z
          .enum(PLAN_SETTING_SECTIONS)
          .optional()
          .describe("Report only one settings section. Omit to report all of them."),
        differencesOnly: z
          .boolean()
          .optional()
          .describe(
            "With comparePlanIdentifier, list only the settings whose values differ. Ignored for a one-plan report.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async ({ planIdentifier, comparePlanIdentifier, section, differencesOnly }) => {
      try {
        const data = await bridge.exportData();
        const plans = requirePlans(data);
        const resolve = (identifier: string) => {
          const plan = resolvePlan(plans, identifier);
          if (!plan) throw planNotFoundError(plans, identifier);
          return plan;
        };
        const first = resolve(planIdentifier);
        const selected = [first];
        if (comparePlanIdentifier !== undefined) {
          const second = resolve(comparePlanIdentifier);
          if (second === first) {
            throw new ProjectionLabError(
              "INVALID_INPUT",
              `"${planIdentifier}" and "${comparePlanIdentifier}" name the same plan.`,
              "Give comparePlanIdentifier a different plan, or omit it for a one-plan report.",
            );
          }
          selected.push(second);
        }
        // Plan year 1 is the year the data was read, as in the plan report.
        const readAt = (data as { exportedAt?: unknown }).exportedAt;
        const firstPlanYear =
          typeof readAt === "number" && Number.isFinite(readAt)
            ? new Date(readAt).getFullYear()
            : new Date().getFullYear();
        const report = renderSettingsReport(selected, {
          section,
          differencesOnly,
          firstPlanYear,
        });
        const names = selected.map((plan) => redactSecrets(planDisplayName(plan), { byName: true }));
        const note = await savePrintCopy(
          report,
          `Plan settings: ${names.join(" vs ")}`,
          `settings ${names.join(" vs ")}`,
        );
        return {
          content: [
            { type: "text", text: report },
            { type: "text", text: note },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
