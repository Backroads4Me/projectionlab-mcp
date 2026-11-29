import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Bridge } from "../bridge.js";
import { errorResult } from "../errors.js";
import { renderPlanReport } from "../planReport.js";
import { planNotFoundError, requirePlans, resolvePlan } from "../plans.js";
import { printableHtml } from "../printHtml.js";
import { secureMkdir, secureWriteFile } from "../secureFs.js";

/** Where the print-ready copies are kept, owner-only. */
function reportDir(): string {
  return join(homedir(), ".projectionlab-mcp", "reports");
}

/** A file name from a plan name and the local date: "main-plan-2026-11-28.html". */
function reportFileName(planName: string, now = new Date()): string {
  const slug =
    planName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "plan";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${slug}-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.html`;
}

export function registerPlanReportTool(server: McpServer, bridge: Bridge) {
  server.registerTool(
    "projectionlab_get_plan_report",
    {
      title: "Get Plan Report for Review",
      description:
        "Returns a markdown document, \"Retirement Plan Data and Assumptions\", recording one " +
        "plan's inputs and settings for an independent review, such as by a financial " +
        "advisor who builds their own plan from the same starting point: the household and " +
        "life expectancies, Current Finances (accounts, real assets and debts, shared by " +
        "every plan), each milestone with its date, income, expenses, flows, how the plan " +
        "treats each account and asset, and the plan settings in effect. It " +
        "holds no projections or Chance of Success. It also saves a print-ready HTML copy, " +
        "owner-only, under ~/.projectionlab-mcp/reports/ and gives its path and a file:// " +
        "link: opened in a browser, its Print or save as PDF button prints it. Give the " +
        "user the link and that step. " +
        "Names follow ProjectionLab 5's on-screen labels, and secret-named fields are " +
        "redacted. Use this when the user wants to share or print their plan's assumptions " +
        "for review; use projectionlab_get_settings_report to review or compare settings " +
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
        const markdown = renderPlanReport(data, plan);
        const dir = reportDir();
        await secureMkdir(dir);
        const htmlPath = join(dir, reportFileName(String(plan.name ?? plan.id ?? "plan")));
        await secureWriteFile(
          htmlPath,
          printableHtml(markdown, `Retirement Plan Data and Assumptions: ${String(plan.name ?? "")}`),
        );
        return {
          content: [
            { type: "text", text: markdown },
            {
              type: "text",
              text:
                `Print-ready copy: ${htmlPath}\n` +
                `Link: ${pathToFileURL(htmlPath).href}\n` +
                "Open the link, or paste it into a browser's address bar, then use the " +
                "page's Print or save as PDF button.",
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
