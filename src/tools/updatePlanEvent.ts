import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Bridge, writeContextFields } from "../bridge.js";
import type { SnapshotManager } from "../snapshot.js";
import { requireEditsEnabled } from "../editAccess.js";
import {
  ProjectionLabError,
  errorResult,
  redactedSecretsError,
} from "../errors.js";
import {
  changedSwitchedOffPaths,
  switchedOffWriteError,
} from "../switchedOff.js";
import { toJson } from "../json.js";
import { log } from "../logger.js";
import {
  applyExistingPathChanges,
  enumRefusalForNewValue,
  listAddressableValues,
  pathValueUnchanged,
  findPathChangeMismatches,
  type PathChangeMismatch,
  type PathValueChange,
} from "../pathPatch.js";
import { enumRefusalError } from "../dataModel.js";
import {
  findRedactedSecretPaths,
  isSecretFieldName,
  redactSecrets,
} from "../redact.js";
import {
  eventLabel,
  resolveEventIndex,
  resolvePlanIndex,
  getEvents,
  planNotFoundError,
  requirePlans,
  EVENT_SECTIONS,
  milestoneNames,
  type PlanObj,
} from "../plans.js";
import { exportSections } from "../layout.js";
import { assertWritesSupported } from "./writeGuard.js";
import { planEventChangeSummary } from "../changeSummary.js";
import {
  accountGrowthNote,
  applyEventPathChanges,
  eventWriteRefusal,
  planHousehold,
  timingWriteRefusal,
} from "../eventFields.js";
import {
  baselinePlanId,
  eventLink,
  linkedFieldsError,
  linkedPathsChanged,
  linkedRecord,
} from "../linkedFields.js";

const EVENT_FIELD_CONTEXT = {
  label: "event field",
  discoveryTool: "projectionlab_get_plan_section with listPaths=true",
  example: '{ "taxHandling.withholding": "auto" }',
} as const;

function assertMutableEventPath(path: string): void {
  if (path === "id" || path.startsWith("id.")) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      "The event ID is immutable",
      "Use the ID only to select the event",
    );
  }
}

const UNSAFE_NEW_FIELDS = new Set([
  "__proto__",
  "prototype",
  "constructor",
  "id",
]);

/**
 * The legacy shallow top-level patch, validated like pathChanges. Existing
 * fields go through applyExistingPathChanges (same existence, JSON-type,
 * unsafe-key and secret-name checks); values replacing a whole nested object
 * are still checked leaf by leaf against the observed enums, except where the
 * event already holds the value the patch sends. New fields stay
 * allowed only as plain, non-secret names.
 */
function applyEventPatch(
  event: PlanObj,
  patch: Record<string, unknown>,
  section: string,
): { updated: PlanObj; changes: Record<string, PathValueChange> } {
  for (const key of Object.keys(patch)) {
    assertMutableEventPath(key);
  }
  for (const { path, value } of listAddressableValues(patch)) {
    if (pathValueUnchanged(event, path, value)) continue;
    const refusal = enumRefusalError(section, path, value);
    if (refusal) throw refusal;
  }
  const existing: Record<string, unknown> = {};
  const additions: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (Object.prototype.hasOwnProperty.call(event, key)) {
      existing[key] = value;
      continue;
    }
    if (
      key.length === 0 ||
      key.includes(".") ||
      UNSAFE_NEW_FIELDS.has(key) ||
      isSecretFieldName(key)
    ) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `Invalid new event field "${key}"`,
        "New top-level fields must be plain, non-secret names; use pathChanges to change existing nested values",
      );
    }
    const refusal = enumRefusalForNewValue(section, key, value);
    if (refusal) throw refusal;
    additions[key] = value;
  }

  // patch merges into the event, so a copy the patch leaves out stays on it.
  const changedOff = changedSwitchedOffPaths(event, { ...event, ...patch });
  if (changedOff.length > 0) throw switchedOffWriteError(changedOff);
  let updated = event;
  let changes: Record<string, PathValueChange> = {};
  if (Object.keys(existing).length > 0) {
    const result = applyExistingPathChanges(
      event,
      existing,
      EVENT_FIELD_CONTEXT,
      section,
    );
    updated = result.updated;
    changes = result.changes;
  }
  for (const [key, value] of Object.entries(additions)) {
    updated = { ...updated, [key]: value };
    changes[key] = { before: "[ABSENT]", after: value };
  }
  return { updated, changes };
}

/** Rebuild a section with one event replaced, preserving its container shape. */
function replaceEvent(
  sectionData: unknown,
  eventIndex: number,
  newEvent: PlanObj,
): unknown {
  if (Array.isArray(sectionData)) {
    const copy = [...sectionData];
    copy[eventIndex] = newEvent;
    return copy;
  }
  const obj = sectionData as PlanObj;
  const events = [...(obj.events as unknown[])];
  events[eventIndex] = newEvent;
  return { ...obj, events };
}

export function registerUpdatePlanEventTool(
  server: McpServer,
  bridge: Bridge,
  snapshots: SnapshotManager,
) {
  server.registerTool(
    "projectionlab_update_plan_event",
    {
      title: "Update Plan Event",
      description:
        "Patches ONE event (income source, expense, account, asset, milestone, or priority) " +
        "within ONE plan. Use pathChanges for nested fields so nested siblings are preserved; " +
        "get valid paths from projectionlab_get_plan_section with eventIdentifier and listPaths=true. " +
        "See projectionlab://data-model for field units and allowed values. " +
        "The legacy patch input shallowly merges top-level fields and replaces any nested object " +
        "supplied there; existing fields keep their JSON type and new fields must be plain, " +
        "non-secret names. Supply exactly one of patch or pathChanges. All sibling events are preserved. " +
        "On ProjectionLab 5, fields an account, asset or priority event takes from the item it " +
        "links to (such as an account event's name, balance and EWAge) are refused; change " +
        "them with projectionlab_update_account. " +
        "This is the PREFERRED write tool for single-event changes: much smaller and " +
        "safer than regenerating a whole section. " +
        "When confirm is false (default), returns a dry-run field-level diff. " +
        "When confirm is true, auto-snapshots all plans, applies the patch, and verifies.",
      inputSchema: {
        planIdentifier: z
          .string()
          .trim()
          .min(1)
          .describe(
            "Plan name (case-insensitive; a partial match must identify exactly one plan) or exact plan ID",
          ),
        section: z
          .enum(EVENT_SECTIONS)
          .describe("Which event-based section of the plan the event lives in"),
        eventIdentifier: z
          .string()
          .trim()
          .min(1)
          .describe(
            "Event name (case-insensitive; exact name preferred, a partial match must identify exactly one event) or exact event ID",
          ),
        patch: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            "Top-level fields to change, e.g. { amount: 5000 }. Existing fields keep their JSON type and are validated like pathChanges; a nested object supplied here replaces that complete nested object. New fields must be plain, non-secret names. Use pathChanges for nested fields.",
          ),
        pathChanges: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            'Preferred for nested fields. Dot-path to value map, e.g. { "taxHandling.withholding": "auto" }. Paths must exist and retain their current JSON types; an array index is a segment, criteria.0.value or criteria[0].value. Exceptions: the fields a type may add when absent: benchmarkAmount, advanceCreditPercent and householdSize on a health-care expense (see projectionlab://data-model).',
          ),
        confirm: z
          .boolean()
          .default(false)
          .describe(
            "Set to true to execute. Default false returns a dry-run field diff.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({
      planIdentifier,
      section,
      eventIdentifier,
      patch,
      pathChanges,
      confirm,
    }) => {
      try {
        await requireEditsEnabled(bridge);

        if ((patch === undefined) === (pathChanges === undefined)) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            "Supply exactly one of patch or pathChanges",
            "Use patch for top-level fields or pathChanges for nested dot paths",
          );
        }

        // A whole-object value can carry a secret-named key a read returned
        // as [REDACTED]; storing it would replace the real value.
        const inputName = pathChanges !== undefined ? "pathChanges" : "patch";
        const redactedPaths = findRedactedSecretPaths(pathChanges ?? patch);
        if (redactedPaths.length > 0) {
          throw redactedSecretsError(inputName, redactedPaths);
        }

        await assertWritesSupported(bridge, ["restorePlans"]);
        const data = await bridge.exportData({ fresh: true });
        const plans = requirePlans(data);

        const planIndex = resolvePlanIndex(plans, planIdentifier);
        if (planIndex === -1) throw planNotFoundError(plans, planIdentifier);
        const plan = plans[planIndex] as PlanObj;

        const sectionData = plan[section];
        const events = getEvents(sectionData);
        if (events.length === 0) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            `Section "${section}" of plan "${plan.name}" has no events`,
            "Check the section name with projectionlab_get_plan_section",
          );
        }

        const eventIndex = resolveEventIndex(events, eventIdentifier);
        if (eventIndex === -1) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            `No event matching "${eventIdentifier}" in section "${section}" of plan "${plan.name}"`,
            `Available events: ${events.map(eventLabel).sort().join(", ")}`,
          );
        }

        const event = events[eventIndex] as PlanObj;
        let patched: PlanObj;
        let changes: Record<string, PathValueChange>;
        if (pathChanges !== undefined) {
          for (const path of Object.keys(pathChanges)) {
            assertMutableEventPath(path);
          }
          const result = applyEventPathChanges(
            event,
            pathChanges,
            EVENT_FIELD_CONTEXT,
            section,
          );
          patched = result.updated;
          changes = result.changes;
        } else {
          const result = applyEventPatch(event, patch ?? {}, section);
          patched = result.updated;
          changes = result.changes;
        }
        const refusal = eventWriteRefusal(section, patched, Object.keys(changes));
        if (refusal) throw refusal;
        const timingRefusal = timingWriteRefusal(
          patched,
          Object.keys(changes),
          planHousehold(plan, exportSections(data).currentFinances),
          getEvents(plan.milestones)
            .map((milestone) => (milestone as PlanObj).id)
            .filter((id): id is string => typeof id === "string"),
        );
        if (timingRefusal) throw timingRefusal;
        const growthNote = accountGrowthNote(section, plan, patched, Object.keys(changes));

        // ProjectionLab 5 copies some fields onto a linked event from the
        // item it links to, so a plan value written there would not stay.
        const link = eventLink(section, event);
        if (link) {
          const linkedPaths = linkedPathsChanged(
            event,
            link,
            Object.keys(changes),
            plan.id === baselinePlanId(exportSections(data).settings),
          );
          if (linkedPaths.length > 0) {
            throw linkedFieldsError(
              eventLabel(event),
              link,
              linkedPaths,
              linkedRecord(link, plan, exportSections(data).currentFinances),
            );
          }
        }

        const renderedChanges = redactSecrets(changes, { byName: true });
        const summary = planEventChangeSummary({
          planName: plan.name,
          section,
          eventName: eventLabel(event),
          changes: renderedChanges,
          timing: {
            before: redactSecrets({ start: event.start, end: event.end }, { byName: true }),
            after: redactSecrets({ start: patched.start, end: patched.end }, { byName: true }),
            milestones: milestoneNames(plan),
          },
        });

        if (!confirm) {
          return {
            content: [
              {
                type: "text",
                text: toJson({
                  dryRun: true,
                  operation: "updatePlanEvent",
                  planName: plan.name,
                  planId: plan.id,
                  section,
                  event: eventLabel(event),
                  changes: renderedChanges,
                  summary,
                  ...(growthNote ? { note: growthNote } : {}),
                  warning:
                    Object.keys(changes).length === 0
                      ? "Patch matches the current event - nothing would change."
                      : `This will patch event "${eventLabel(event)}" in "${section}" of plan "${plan.name}". Set confirm=true to proceed.`,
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
                  event: eventLabel(event),
                  changes: renderedChanges,
                  summary,
                  verified: true,
                  message:
                    "The supplied values already match the event; no mutation was sent.",
                }),
              },
            ],
          };
        }

        const snapshot = await snapshots.create("updatePlanEvent", ["plans"], {
          plans,
        });

        const updatedPlan = {
          ...plan,
          [section]: replaceEvent(sectionData, eventIndex, patched),
        };
        const updatedPlans = [...plans];
        updatedPlans[planIndex] = updatedPlan;

        log.info(
          "updatePlanEvent",
          `Patching event "${eventLabel(event)}" in "${section}" of plan "${plan.name}" (${Object.keys(changes).length} fields)`,
        );

        const written = await snapshots.guard(snapshot, () => bridge.restorePlansIfUnchanged(plans, updatedPlans));

        // Verify the patched fields on a fresh read. A plan or event the read
        // no longer carries fails verification: with no event to look in, the
        // mismatch walk reports one absent issue per changed path.
        const verifyData = await bridge.exportData({ fresh: true });
        const verifiedPlan = (
          exportSections(verifyData).plans
        ).find(
          (p) => p && typeof p === "object" && (p as PlanObj).id === plan.id,
        ) as PlanObj | undefined;
        const eventId = event.id;
        const hasUsableId =
          eventId !== undefined && eventId !== null && eventId !== "";
        const verifiedEvent = verifiedPlan
          ? (getEvents(verifiedPlan[section]).find(
              (e) => {
                if (!e || typeof e !== "object") return false;
                return hasUsableId
                  ? (e as PlanObj).id === eventId
                  : eventLabel(e) === eventLabel(patched);
              },
            ) as PlanObj | undefined)
          : undefined;
        const verificationIssues: PathChangeMismatch[] =
          findPathChangeMismatches(verifiedEvent, changes, EVENT_FIELD_CONTEXT);
        const verified = verificationIssues.length === 0;

        return {
          content: [
            {
              type: "text",
              text: toJson({
                success: true,
                ...writeContextFields(written),
                planName: plan.name,
                section,
                event: eventLabel(patched),
                changes: renderedChanges,
                summary,
                ...(growthNote ? { note: growthNote } : {}),
                verified,
                snapshotId: snapshot.id,
                ...(verified
                  ? {}
                  : {
                      verificationIssues: redactSecrets(verificationIssues, {
                        byName: true,
                      }),
                    }),
                message: verified
                  ? "Event patched and verified. Snapshot saved automatically."
                  : `Patch sent but these fields did not verify: ${verificationIssues
                      .map((issue) => issue.path)
                      .join(", ")}. Check with projectionlab_get_plan_section.`,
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
