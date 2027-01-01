import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Bridge, writeContextFields } from "../bridge.js";
import type { SnapshotManager } from "../snapshot.js";
import { requireEditsEnabled } from "../editAccess.js";
import { ProjectionLabError, errorResult } from "../errors.js";
import { toJson } from "../json.js";
import { log } from "../logger.js";
import {
  eventLabel,
  getEvents,
  planNotFoundError,
  requirePlans,
  resolveEventIndex,
  resolvePlanIndex,
  type PlanObj,
} from "../plans.js";
import { exportSections } from "../layout.js";
import { assertWritesSupported } from "./writeGuard.js";
import { planEventRemoveSummary } from "../changeSummary.js";
import { EVENT_TOOL_SECTIONS } from "../planEventTemplates.js";
import { effectsField, includeEffectsArg, readEffectsBaseline } from "../writeEffects.js";

/** ProjectionLab's built-in milestones, which it always keeps in a plan. */
const BUILT_IN_MILESTONE_IDS = new Set(["retirement", "spouseRetirement", "lifeExpectancy", "spouseLifeExpectancy"]);

/**
 * Whether a milestone is one the user added. ProjectionLab marks custom
 * milestones made in its current UI with a `createdOn` date and older ones
 * with `removable: true`; built-in milestones carry neither.
 */
function isCustomMilestone(event: PlanObj): boolean {
  if (typeof event.id === "string" && BUILT_IN_MILESTONE_IDS.has(event.id)) return false;
  if (event.removable === false) return false;
  return event.removable === true || (typeof event.createdOn === "string" && event.createdOn !== "");
}

/**
 * Why ProjectionLab would not let this event be deleted, or undefined when it
 * would. The app's delete rule refuses an event grounded in a Current
 * Finances item, which for an expense is one with a `debtId`, and one whose
 * `_meta.deletion` is "locked"; an event with `generated: true` is one the
 * app creates and keeps itself.
 */
function removalRefusal(section: string, event: PlanObj): string | undefined {
  if (event.generated === true) {
    return "ProjectionLab generates this item and keeps it in the plan";
  }
  if (section === "milestones" && !isCustomMilestone(event)) {
    return "ProjectionLab keeps built-in milestones; only custom milestones can be removed";
  }
  const meta = event._meta;
  if (meta && typeof meta === "object" && (meta as PlanObj).deletion === "locked") {
    return "ProjectionLab locks this item against deletion";
  }
  if (
    section === "expenses" &&
    typeof event.debtId === "string" &&
    event.debtId !== ""
  ) {
    return "it is the payment of a Current Finances debt; remove the debt in Current Finances instead";
  }
  return undefined;
}

/** The paths in `value` that hold exactly `id`, outside the skipped object. */
function referencePaths(
  value: unknown,
  id: string,
  skip: unknown,
  path = "",
  found: string[] = [],
): string[] {
  if (value === skip) return found;
  if (value === id && path !== "") {
    found.push(path);
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => referencePaths(item, id, skip, `${path}[${i}]`, found));
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      referencePaths(item, id, skip, path ? `${path}.${key}` : key, found);
    }
  }
  return found;
}

/** Rebuild a section with one event left out, keeping its container shape. */
function withoutEvent(sectionData: unknown, eventIndex: number): unknown {
  if (Array.isArray(sectionData)) {
    return sectionData.filter((_, i) => i !== eventIndex);
  }
  const obj = sectionData as PlanObj;
  return {
    ...obj,
    events: (obj.events as unknown[]).filter((_, i) => i !== eventIndex),
  };
}

export function registerRemovePlanEventTool(
  server: McpServer,
  bridge: Bridge,
  snapshots: SnapshotManager,
) {
  server.registerTool(
    "projectionlab_remove_plan_event",
    {
      title: "Remove Plan Event",
      description:
        "Removes ONE income, expense, or custom milestone item from ONE plan. Refuses items ProjectionLab " +
        "would not let you delete (generated or locked items, and debt payments tied to a " +
        "Current Finances debt), built-in milestones, and items another " +
        "part of the plan refers to by id. " +
        "When confirm is false (default), returns a dry run naming the item. " +
        "When confirm is true, auto-snapshots all plans, removes the item, and verifies; " +
        "projectionlab_rollback restores it.",
      inputSchema: {
        planIdentifier: z
          .string()
          .trim()
          .min(1)
          .describe(
            "Plan name (case-insensitive; a partial match must identify exactly one plan) or exact plan ID",
          ),
        section: z
          .enum(EVENT_TOOL_SECTIONS)
          .describe("Which section the item is in: income, expenses, or milestones"),
        eventIdentifier: z
          .string()
          .trim()
          .min(1)
          .describe(
            "Event name (case-insensitive; exact name preferred, a partial match must identify exactly one event) or exact event ID",
          ),
        includeEffects: includeEffectsArg,
        confirm: z
          .boolean()
          .default(false)
          .describe(
            "Set to true to execute. Default false returns a dry run.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ planIdentifier, section, eventIdentifier, confirm, includeEffects }) => {
      try {
        await requireEditsEnabled(bridge);
        await assertWritesSupported(bridge, ["restorePlans"]);
        const data = await bridge.exportData({ fresh: true });
        const plans = requirePlans(data);

        const planIndex = resolvePlanIndex(plans, planIdentifier);
        if (planIndex === -1) throw planNotFoundError(plans, planIdentifier);
        const plan = plans[planIndex] as PlanObj;

        const sectionData = plan[section];
        const events = getEvents(sectionData);
        const eventIndex =
          events.length === 0 ? -1 : resolveEventIndex(events, eventIdentifier);
        if (eventIndex === -1) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            `No event matching "${eventIdentifier}" in section "${section}" of plan "${plan.name}"`,
            events.length > 0
              ? `Available events: ${events.map(eventLabel).sort().join(", ")}`
              : `Section "${section}" of plan "${plan.name}" has no events`,
          );
        }
        const event = events[eventIndex] as PlanObj;
        const label = eventLabel(event);

        const refusal = removalRefusal(section, event);
        if (refusal) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            `"${label}" cannot be removed: ${refusal}`,
            "Change its amount or timing with projectionlab_update_plan_event instead",
          );
        }
        if (typeof event.id === "string" && event.id !== "") {
          const refs = referencePaths(plan, event.id, event);
          if (refs.length > 0) {
            throw new ProjectionLabError(
              "INVALID_INPUT",
              `"${label}" cannot be removed: the plan refers to it at ${refs.slice(0, 5).join(", ")}${refs.length > 5 ? ` and ${refs.length - 5} more` : ""}`,
              "Change or remove what refers to it first, in ProjectionLab",
            );
          }
        }

        const summary = planEventRemoveSummary({
          planName: plan.name,
          section,
          eventName: label,
        });

        if (!confirm) {
          return {
            content: [
              {
                type: "text",
                text: toJson({
                  dryRun: true,
                  operation: "removePlanEvent",
                  planName: plan.name,
                  planId: plan.id,
                  section,
                  event: label,
                  eventId: event.id,
                  summary,
                  warning: `This will remove "${label}" from "${section}" of plan "${plan.name}". Set confirm=true to proceed.`,
                }),
              },
            ],
          };
        }

        const effectsBaseline = includeEffects ? await readEffectsBaseline(bridge, String(plan.id)) : undefined;
        const snapshot = await snapshots.create("removePlanEvent", ["plans"], {
          plans,
        });

        const updatedPlans = [...plans];
        updatedPlans[planIndex] = {
          ...plan,
          [section]: withoutEvent(sectionData, eventIndex),
        };

        log.info(
          "removePlanEvent",
          `Removing event "${label}" from "${section}" of plan "${plan.name}"`,
        );

        const written = await snapshots.guard(snapshot, () => bridge.restorePlansIfUnchanged(plans, updatedPlans));

        // Verify on a fresh read: the plan is there, one event fewer, and none
        // carries the removed id.
        const verifyData = await bridge.exportData({ fresh: true });
        const verifiedPlan = exportSections(verifyData).plans.find(
          (p) => p && typeof p === "object" && (p as PlanObj).id === plan.id,
        ) as PlanObj | undefined;
        const remaining = verifiedPlan ? getEvents(verifiedPlan[section]) : [];
        const verified =
          verifiedPlan !== undefined &&
          remaining.length === events.length - 1 &&
          (event.id === undefined ||
            !remaining.some(
              (e) => e && typeof e === "object" && (e as PlanObj).id === event.id,
            ));

        return {
          content: [
            {
              type: "text",
              text: toJson({
                success: true,
                planName: plan.name,
                section,
                event: label,
                summary,
                verified,
                snapshotId: snapshot.id,
                ...writeContextFields(written),
                ...(await effectsField(bridge, effectsBaseline, written)),
                message: verified
                  ? "Event removed and verified. Snapshot saved automatically; roll back with projectionlab_rollback to restore it."
                  : "Removal sent but could not be verified. Check with projectionlab_get_plan_section; roll back with projectionlab_rollback if needed.",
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
