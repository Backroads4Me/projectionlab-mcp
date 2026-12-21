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
  "Plan name (case-insensitive exact or unique partial match) or exact plan ID";

export function registerSettingsReportTool(server: McpServer, bridge: Bridge) {
  server.registerTool(
    "projectionlab_get_settings_report",
    {
      title: "Get Plan Settings Report",
      description:
        "Returns a human-readable markdown report of stored plan settings (`variables`, `montecarlo`, `withdrawalStrategy`), " +
        "or two plans side by side when `comparePlanIdentifier` is set. " +
        "Use this to show, review, or compare plan settings for the user (use projectionlab_get_plan_settings for writable paths/types, and projectionlab_diff for events and accounts). " +
        "Also saves an owner-only print-ready HTML copy under ~/.projectionlab-mcp/reports/ and returns its path and file:// link (open in a browser to Print or save as PDF); give the user the link and that step. " +
        "Present the report to the user as returned; it holds private figures, so never send it anywhere outside the conversation.",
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
          .describe("Report one settings section only (default: all)."),
        differencesOnly: z
          .boolean()
          .optional()
          .describe("With comparePlanIdentifier, list only differing settings."),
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
