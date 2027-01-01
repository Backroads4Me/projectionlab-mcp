import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Bridge, writeContextFields } from "../bridge.js";
import type { SnapshotManager } from "../snapshot.js";
import { requireEditsEnabled } from "../editAccess.js";
import { errorResult, redactedSecretsError } from "../errors.js";
import { toJson } from "../json.js";
import { log } from "../logger.js";
import { findRedactedSecretPaths, redactSecrets } from "../redact.js";
import {
  PLAN_SETTING_CONTEXT,
  PLAN_SETTING_SECTIONS,
  applyPlanSettingChanges,
} from "../planSettings.js";
import { findPathChangeMismatches } from "../pathPatch.js";
import {
  milestoneNames,
  resolvePlanIndex,
  planNotFoundError,
  requirePlans,
  type PlanObj,
} from "../plans.js";
import { planHousehold } from "../eventFields.js";
import { exportSections } from "../layout.js";
import { assertWritesSupported } from "./writeGuard.js";
import { planSettingsChangeSummary } from "../changeSummary.js";
import { effectsField, includeEffectsArg, readEffectsBaseline } from "../writeEffects.js";

export function registerUpdatePlanSettingsTool(
  server: McpServer,
  bridge: Bridge,
  snapshots: SnapshotManager,
) {
  server.registerTool(
    "projectionlab_update_plan_settings",
    {
      title: "Update Plan Settings",
      description:
        "Patches discrete settings in ONE configuration section of ONE plan while preserving siblings (get paths from projectionlab_get_plan_settings; see projectionlab://data-model for units and allowed values). " +
        "Unknown paths, JSON type changes, and disallowed values are refused. " +
        "In `variables`, may also create optional settings ProjectionLab omits until toggled: rothConversionStrategy.maxAnnualAmount, gainHarvestingStrategy.maxAnnualGain, gainHarvestingStrategy.capGainsBracketRate, and their sourceAccountIds (all clearable with null); " +
        "start/end pairs for rothConversionStrategy, taxStrategy, gainHarvestingStrategy, drawdownBlendingStrategy, and flexSpending (supply both together, or both null to clear); " +
        "plus taxStrategy bracketRate, incomeThreshold, incomeThresholdType, enabled, and usDependentCareCredit (not null-clearable). " +
        "confirm=false (default) returns a dry-run diff; confirm=true auto-snapshots all plans, applies, and verifies.",
      inputSchema: {
        planIdentifier: z
          .string()
          .trim()
          .min(1)
          .describe("Plan name (case-insensitive exact or unique partial match) or exact plan ID"),
        section: z
          .enum(PLAN_SETTING_SECTIONS)
          .describe("Configuration section to patch"),
        changes: z
          .record(z.string(), z.unknown())
          .describe(
            'Dot-path to value map preserving JSON types, e.g. { "inflation": 3, "estate.enabled": true }. Match the existing rate scale: most are percentage points (inflation 3 = 3%), while some are fractions (taxStrategy.bracketRate 0.22 = 22%, not 22).',
          ),
        includeEffects: includeEffectsArg,
        confirm: z
          .boolean()
          .default(false)
          .describe(
            "Set to true to execute. Default false returns a dry-run preview.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ planIdentifier, section, changes: incoming, confirm, includeEffects }) => {
      try {
        await requireEditsEnabled(bridge);

        // A whole-object value can carry a secret-named key a read returned
        // as [REDACTED]; storing it would replace the real value.
        const redactedPaths = findRedactedSecretPaths(incoming);
        if (redactedPaths.length > 0) {
          throw redactedSecretsError("changes", redactedPaths);
        }

        await assertWritesSupported(bridge, ["restorePlans"]);
        const data = await bridge.exportData({ fresh: true });
        const plans = requirePlans(data);
        const planIndex = resolvePlanIndex(plans, planIdentifier);
        if (planIndex === -1) throw planNotFoundError(plans, planIdentifier);
        const plan = plans[planIndex] as PlanObj;
        const { updated, changes } = applyPlanSettingChanges(
          plan[section],
          incoming,
          section,
          {
            milestones: milestoneNames(plan),
            planName: plan.name,
            household: planHousehold(plan, exportSections(data).currentFinances),
          },
        );

        const renderedChanges = redactSecrets(changes, { byName: true });
        const summary = planSettingsChangeSummary({
          planName: plan.name,
          section,
          changes: renderedChanges,
        });

        if (!confirm) {
          return {
            content: [
              {
                type: "text",
                text: toJson({
                  dryRun: true,
                  operation: "updatePlanSettings",
                  planName: plan.name,
                  planId: plan.id,
                  section,
                  changes: renderedChanges,
                  summary,
                  warning:
                    Object.keys(changes).length === 0
                      ? "All supplied values already match the plan - nothing would change."
                      : `This will patch ${Object.keys(changes).length} setting(s) in "${section}" of plan "${plan.name}". Set confirm=true to proceed.`,
                }),
              },
            ],
          };
        }

        if (Object.keys(changes).length === 0) {
          return {
            content: [
              {
                type: "text",
                text: toJson({
                  success: true,
                  planName: plan.name,
                  section,
                  changes: renderedChanges,
                  summary,
                  verified: true,
                  message: "All supplied values already match the plan; no mutation was sent.",
                }),
              },
            ],
          };
        }

        const effectsBaseline = includeEffects ? await readEffectsBaseline(bridge, String(plan.id)) : undefined;
        const snapshot = await snapshots.create("updatePlanSettings", ["plans"], {
          plans,
        });

        const updatedPlans = [...plans];
        updatedPlans[planIndex] = { ...plan, [section]: updated };
        log.info(
          "updatePlanSettings",
          `Patching ${Object.keys(changes).length} setting(s) in "${section}" of plan "${plan.name}"`,
        );
        const written = await snapshots.guard(snapshot, () => bridge.restorePlansIfUnchanged(plans, updatedPlans));

        const verifyData = await bridge.exportData({ fresh: true });
        const verifiedPlan = (
          exportSections(verifyData).plans
        ).find(
          (item) =>
            item &&
            typeof item === "object" &&
            (item as PlanObj).id === plan.id,
        ) as PlanObj | undefined;
        // A plan the fresh read no longer carries fails verification: with no
        // section to look in, the mismatch walk reports one absent issue per
        // changed setting.
        const verificationIssues = findPathChangeMismatches(
          verifiedPlan?.[section],
          changes,
          PLAN_SETTING_CONTEXT,
        );
        const verified = verificationIssues.length === 0;

        return {
          content: [
            {
              type: "text",
              text: toJson({
                success: true,
                ...writeContextFields(written),
                ...(await effectsField(bridge, effectsBaseline, written)),
                planName: plan.name,
                section,
                changes: renderedChanges,
                summary,
                verified,
                ...(verified
                  ? {}
                  : {
                      verificationIssues: redactSecrets(verificationIssues, {
                        byName: true,
                      }),
                    }),
                snapshotId: snapshot.id,
                message: verified
                  ? "Plan settings patched and verified. Snapshot saved automatically."
                  : `Plan settings update was sent but these settings did not verify: ${verificationIssues
                      .map((issue) => issue.path)
                      .join(", ")}. A snapshot was saved; inspect the plan settings and roll back if needed.`,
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
