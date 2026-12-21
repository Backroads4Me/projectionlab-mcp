import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Bridge } from "../bridge.js";
import { SWITCHED_OFF_TOOL_NOTE, switchedOffField } from "./getPlan.js";
import { annotateAddressableValues } from "../dataModel.js";
import { errorResult } from "../errors.js";
import { toJson } from "../json.js";
import { textOrFile } from "../largeOutput.js";
import { redactSecrets } from "../redact.js";
import {
  PLAN_SETTING_SECTIONS,
  listPlanSettings,
  planSelection,
} from "../planSettings.js";
import {
  resolvePlan,
  planNotFoundError,
  requirePlans,
} from "../plans.js";

export function registerGetPlanSettingsTool(
  server: McpServer,
  bridge: Bridge,
) {
  server.registerTool(
    "projectionlab_get_plan_settings",
    {
      title: "Get Plan Settings",
      description:
        "Lists typed, path-addressable settings for one plan (`variables`, `montecarlo`, and `withdrawalStrategy`, which replaces most plan events while enabled) plus workspace `planSelection`, for use with projectionlab_update_plan_settings. " +
        "Flattens nested objects to dot-paths while keeping arrays intact (advanced rate schedules also expose indexed control points). " +
        "Lists only paths stored in the plan; unset optional settings may be absent (see projectionlab://data-model). " +
        SWITCHED_OFF_TOOL_NOTE,
      inputSchema: {
        planIdentifier: z
          .string()
          .trim()
          .min(1)
          .describe("Plan name (case-insensitive exact or unique partial match) or exact plan ID"),
        section: z
          .enum(PLAN_SETTING_SECTIONS)
          .optional()
          .describe("Return one settings section only (default: all)."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async ({ planIdentifier, section }) => {
      try {
        const data = await bridge.exportData();
        const plans = requirePlans(data);
        const plan = resolvePlan(plans, planIdentifier);
        if (!plan) throw planNotFoundError(plans, planIdentifier);

        const selected = section ? [section] : PLAN_SETTING_SECTIONS;
        const sections = selected.map((name) => {
          const settings = annotateAddressableValues(
            name,
            listPlanSettings(plan[name], name),
          );
          return {
            section: name,
            settingCount: settings.length,
            settings,
          };
        });
        // ProjectionLab 5 keeps the workspace's active/baseline plan ids,
        // alignment and tabs in documents.settings.plan.
        const selection = planSelection(data);
        const offField = switchedOffField(
          Object.fromEntries(selected.map((name) => [name, plan[name]])),
        );
        const output = {
          planName: plan.name,
          planId: plan.id,
          mutableWith: "projectionlab_update_plan_settings",
          layout: "v5",
          planSelection: selection,
          ...offField,
          sections,
        };

        return {
          content: [
            {
              type: "text",
              text: await textOrFile(
                toJson(redactSecrets(output, { byName: true })),
                "plan-settings",
                {
                  planName: plan.name,
                  section: section ?? "all",
                  ...offField,
                },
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
