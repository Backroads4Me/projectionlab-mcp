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
  assertNotSwitchedOffPath,
  changedSwitchedOffPaths,
  switchedOffWriteError,
} from "../switchedOff.js";
import { toJson } from "../json.js";
import { log } from "../logger.js";
import {
  findPathChangeMismatches,
  listAddressableValues,
  type PathValueChange,
} from "../pathPatch.js";
import { findRedactedSecretPaths, redactSecrets } from "../redact.js";
import {
  getEvents,
  milestoneNames,
  planNotFoundError,
  requirePlans,
  resolveMilestoneId,
  resolvePlanIndex,
  type PlanObj,
} from "../plans.js";
import { exportSections } from "../layout.js";
import { assertWritesSupported } from "./writeGuard.js";
import { planEventAddSummary } from "../changeSummary.js";
import {
  applyEventPathChanges,
  eventWriteRefusal,
  householdPersonIds,
  planHousehold,
} from "../eventFields.js";
import {
  ADDABLE_EVENT_SECTIONS,
  EVENT_TOOL_SECTIONS,
  MILESTONE_TYPES,
  PLAN_EVENT_TEMPLATES,
  UNSUPPORTED_EVENT_TYPES,
  addableEventTypes,
  newCustomMilestone,
  newPlanEvent,
  type AddableEventSection,
  type EventToolSection,
} from "../planEventTemplates.js";

const EVENT_FIELD_CONTEXT = {
  label: "event field",
  discoveryTool:
    "the dry run's event, or projectionlab_get_plan_section with listPaths=true on an event of the same type",
  example: '{ "frequency": "monthly" }',
} as const;

/** Fields the tool sets itself, which pathChanges cannot address. */
const RESERVED_PATHS = ["id", "kind", "type", "_meta", "generated"];

const START_KEYWORDS = ["beforeCurrentYear", "now"] as const;
const END_KEYWORDS = ["endOfPlan"] as const;

const MIN_YEAR = 1900;
const MAX_YEAR = 2200;

function timingSchema(keywords: readonly [string, ...string[]], which: string) {
  return z
    .union([
      z.object({ year: z.number().int().min(MIN_YEAR).max(MAX_YEAR) }).strict(),
      z.object({ milestone: z.string().trim().min(1) }).strict(),
      z.object({ keyword: z.enum(keywords) }).strict(),
    ])
    .optional()
    .describe(
      `When the event ${which}: { year: 2030 }, { milestone: "<milestone name or id>" }, or { keyword: ${keywords
        .map((k) => `"${k}"`)
        .join(" | ")} }. Omit to keep the type's default.`,
    );
}

type TimingInput =
  | { year: number }
  | { milestone: string }
  | { keyword: string };

const milestoneCriterionSchema = z.union([
  z
    .object({ type: z.literal("year"), value: z.string().regex(/^\d{4}-01-01$/) })
    .strict(),
  z
    .object({ type: z.literal("date"), value: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
    .strict(),
  z
    .object({
      type: z.literal("age"),
      personId: z.string().trim().min(1).optional(),
      years: z.number().int().min(0).max(130),
      precision: z.literal("yearly").optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("milestone"),
      value: z.string().trim().min(1),
      modifier: z.union([z.number().int(), z.enum(["include", "exclude"])]).optional(),
    })
    .strict(),
  z
    .object({
      type: z.enum(["netWorth", "totalDebt"]),
      value: z.number().finite().min(0),
    })
    .strict(),
]);

const milestoneCriteriaSchema = z
  .array(milestoneCriterionSchema)
  .min(1)
  .max(5)
  .describe(
    "Required for section milestones. One or more criteria (at most five): year as { type: 'year', value: '2035-01-01' }; " +
      "date as { type: 'date', value: '2035-06-01' }; age as { type: 'age', personId: 'me'|<id>, years: 65, precision: 'yearly' }; " +
      "a milestone reference as { type: 'milestone', value: '<milestone name or id>', modifier?: number|'include'|'exclude' }; " +
      "or a balance target as { type: 'netWorth'|'totalDebt', value: 1000000 }.",
  );

/**
 * A start or end in the shape ProjectionLab stores: a year as
 * { type: "year", value: "YYYY-01-01" }, or on a monthly event as the date
 * { type: "date", value: "YYYY-01-01" }; a milestone or the "now" and
 * "endOfPlan" keywords with modifier "include", as the app's own new events
 * carry them.
 */
function timingValue(
  input: TimingInput,
  frequency: unknown,
  milestones: ReadonlyMap<string, string>,
  planName: unknown,
): PlanObj {
  if ("year" in input) {
    return {
      type: frequency === "monthly" ? "date" : "year",
      value: `${input.year}-01-01`,
    };
  }
  if ("milestone" in input) {
    return {
      type: "milestone",
      value: resolveMilestoneId(milestones, input.milestone, planName),
      modifier: "include",
    };
  }
  return input.keyword === "beforeCurrentYear"
    ? { type: "keyword", value: input.keyword }
    : { type: "keyword", value: input.keyword, modifier: "include" };
}

/**
 * A milestone criterion in ProjectionLab's stored shape: age criteria carry
 * `personId`, `years` and `precision`, a milestone reference is resolved to
 * an id, and a balance target carries only its value. Fields the app does not
 * store on a criterion are refused even if a caller bypasses the schema.
 */
function normalizeMilestoneCriteria(
  criteria: readonly z.infer<typeof milestoneCriterionSchema>[],
  milestones: ReadonlyMap<string, string>,
  planName: unknown,
  household: PlanObj | undefined,
): PlanObj[] {
  return criteria.map((criterion) => {
    const raw = criterion as unknown as Record<string, unknown>;
    const allowed: readonly string[] =
      criterion.type === "age"
        ? ["type", "personId", "years", "precision"]
        : criterion.type === "netWorth" || criterion.type === "totalDebt"
          ? ["type", "value"]
          : criterion.type === "milestone"
            ? ["type", "value", "modifier"]
            : ["type", "value"];
    const extra = Object.keys(raw).filter((key) => !allowed.includes(key));
    if (extra.length > 0) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `${criterion.type} criterion has unsupported field(s): ${extra.join(", ")}`,
        `Allowed fields for ${criterion.type}: ${allowed.join(", ")}`,
      );
    }
    if (criterion.type === "age") {
      const personId = criterion.personId ?? "me";
      if (typeof personId !== "string" || personId.trim().length === 0) {
        throw new ProjectionLabError(
          "INVALID_INPUT",
          "age criterion personId must be a non-empty household person id",
          'Use "me" or a person id from the plan\'s household',
        );
      }
      const personIds = householdPersonIds(household);
      if (personIds && !personIds.includes(personId)) {
        throw new ProjectionLabError(
          "INVALID_INPUT",
          `age criterion names personId "${personId}", which is not a household person (${personIds.join(", ")})`,
          "Use a household person id from Current Finances, or the plan's own Starting Conditions when it is custom",
        );
      }
      const precision = criterion.precision ?? "yearly";
      if (precision !== "yearly") {
        throw new ProjectionLabError(
          "INVALID_INPUT",
          'age criterion precision must be "yearly"',
          'Use "yearly"',
        );
      }
      return {
        type: "age",
        personId,
        years: criterion.years,
        precision,
      };
    }
    if (criterion.type === "milestone") {
      return {
        type: "milestone",
        value: resolveMilestoneId(milestones, criterion.value, planName),
        ...(criterion.modifier !== undefined ? { modifier: criterion.modifier } : {}),
      };
    }
    if (criterion.type === "netWorth" || criterion.type === "totalDebt") {
      return {
        type: criterion.type,
        value: criterion.value,
      };
    }
    return { type: criterion.type, value: criterion.value };
  });
}

function assertSupportedType(section: EventToolSection, type: string): void {
  if (section === "milestones") {
    if ((MILESTONE_TYPES as readonly string[]).includes(type)) return;
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `A milestone type must be "milestone" or "custom", not "${type}"`,
      'Pass type "milestone" (or "custom") together with milestoneCriteria.',
    );
  }
  if (Object.hasOwn(PLAN_EVENT_TEMPLATES[section], type)) return;
  const reason = Object.hasOwn(UNSUPPORTED_EVENT_TYPES[section], type)
    ? UNSUPPORTED_EVENT_TYPES[section][type]
    : undefined;
  throw new ProjectionLabError(
    "INVALID_INPUT",
    reason
      ? `This tool does not add a "${type}" ${section} item: ${reason}`
      : `Unknown ${section} type "${type}"`,
    `Types this tool adds to ${section}: ${addableEventTypes(section).join(", ")}`,
  );
}

// Fields the summary shows elsewhere or that only identify the item.
const SHOWN_ELSEWHERE = new Set(["id", "kind", "type", "name", "icon", "amount", "frequency", "start", "end"]);

/** The template's values the caller left as they are, by path. */
function templateDefaults(event: PlanObj, set: Record<string, unknown>): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const { path, value } of listAddressableValues(event)) {
    if (SHOWN_ELSEWHERE.has(path.split(".")[0])) continue;
    if (Object.keys(set).some((changed) => path === changed || path.startsWith(`${changed}.`))) continue;
    defaults[path] = value;
  }
  return defaults;
}

function assertAllowedPaths(
  pathChanges: Record<string, unknown>,
  section: EventToolSection,
): void {
  for (const [path, value] of Object.entries(pathChanges)) {
    assertNotSwitchedOffPath(path);
    const nestedOff = changedSwitchedOffPaths(undefined, value, path);
    if (nestedOff.length > 0) throw switchedOffWriteError(nestedOff);
    const root = path.split(".")[0];
    if (RESERVED_PATHS.includes(root)) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `The new event's "${root}" is set by the tool`,
        "Choose the kind of item with section and type; the id is assigned",
      );
    }
    if (root === "start" || root === "end") {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `Set "${root}" with the ${root} input, not pathChanges`,
        `Pass ${root} as { year }, { milestone } or { keyword }; for another timing, such as an age, add the item and then set ${root}.type and ${root}.value with projectionlab_update_plan_event`,
      );
    }
    if (root === "name" || root === "amount") {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `Set "${root}" with the ${root} input, not pathChanges`,
        `Pass ${root} directly`,
      );
    }
    if (section === "milestones" && root === "criteria") {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        'Set a milestone\'s criteria with the milestoneCriteria input, not pathChanges',
        "Pass milestoneCriteria as an array of criteria objects",
      );
    }
    if (section === "milestones" && root === "removable") {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        "A custom milestone is always created removable",
        "The tool sets removable: true so it can be undone later",
      );
    }
  }
}

/** Rebuild a section with one event appended, keeping its container shape. */
function appendEvent(section: EventToolSection, sectionData: unknown, event: PlanObj): unknown {
  if (section === "milestones") {
    return Array.isArray(sectionData) ? [...sectionData, event] : [event];
  }
  if (Array.isArray(sectionData)) return [...sectionData, event];
  if (sectionData && typeof sectionData === "object") {
    const obj = sectionData as PlanObj;
    return { ...obj, events: [...getEvents(obj), event] };
  }
  return { events: [event] };
}

export function registerAddPlanEventTool(
  server: McpServer,
  bridge: Bridge,
  snapshots: SnapshotManager,
) {
  server.registerTool(
    "projectionlab_add_plan_event",
    {
      title: "Add Plan Event",
      description:
        "Adds ONE new income, expense, or custom milestone item to ONE plan, built from ProjectionLab's own " +
        "defaults for the chosen type, the way the app's Add button builds one. " +
        "Set name, amount, start and end directly; other fields of the type (such as " +
        "frequency or spendingType) through pathChanges, which can change only fields the " +
        "type already has, plus benchmarkAmount, advanceCreditPercent and householdSize on a " +
        "health-care expense; an ACA Marketplace one (healthcareType \"aca\") needs benchmarkAmount. Accounts, assets and priorities link to Current Finances items " +
        "and are not added here; add those in ProjectionLab. A milestone uses section \"milestones\", " +
        "type \"milestone\" (or \"custom\"), name, and milestoneCriteria (no amount, start or end); " +
        "the new milestone is always removable so it can be removed while nothing references it. " +
        "When confirm is false (default), returns a dry run with the event that would be " +
        "added. When confirm is true, auto-snapshots all plans, adds the event, and verifies.",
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
          .describe("Which section the new item goes in: income, expenses, or milestones"),
        type: z
          .string()
          .trim()
          .min(1)
          .describe(
            `The ProjectionLab type of the new item. expenses: ${addableEventTypes("expenses").join(", ")}. income: ${addableEventTypes("income").join(", ")}. milestones: "milestone" or "custom".`,
          ),
        name: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .optional()
          .describe("The item's name. Omit to use the type's title, as the app does."),
        amount: z
          .number()
          .finite()
          .min(0)
          .optional()
          .describe(
            "The amount per period, in the type's amountType (today's dollars by default)",
          ),
        start: timingSchema(START_KEYWORDS, "starts"),
        end: timingSchema(END_KEYWORDS, "ends"),
        milestoneCriteria: milestoneCriteriaSchema.optional().describe(
          "Required when section is milestones and refused otherwise. The criteria objects the milestone is reached by; " +
            "milestone references are resolved by name or id against the plan.",
        ),
        pathChanges: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            'Other fields of the new item as a dot-path to value map, e.g. { "frequency": "monthly" }. Paths must exist on the type and keep their JSON types; see projectionlab://data-model for allowed values.',
          ),
        confirm: z
          .boolean()
          .default(false)
          .describe(
            "Set to true to execute. Default false returns a dry run.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({
      planIdentifier,
      section,
      type,
      name,
      amount,
      start,
      end,
      milestoneCriteria,
      pathChanges,
      confirm,
    }) => {
      try {
        await requireEditsEnabled(bridge);
        if (section === "milestones") {
          if (name === undefined) {
            throw new ProjectionLabError(
              "INVALID_INPUT",
              "A custom milestone needs a name",
              "Pass name together with milestoneCriteria",
            );
          }
          if (milestoneCriteria === undefined) {
            throw new ProjectionLabError(
              "INVALID_INPUT",
              "A custom milestone needs criteria",
              "Pass milestoneCriteria, for example [{ type: \"year\", value: \"2035-01-01\" }]",
            );
          }
          const forbidden = [
            amount !== undefined ? "amount" : undefined,
            start !== undefined ? "start" : undefined,
            end !== undefined ? "end" : undefined,
          ].filter((field): field is string => field !== undefined);
          if (forbidden.length > 0) {
            throw new ProjectionLabError(
              "INVALID_INPUT",
              `A milestone does not take ${forbidden.join(", ")}`,
              "Describe when it is reached with milestoneCriteria instead",
            );
          }
        } else if (milestoneCriteria !== undefined) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            "milestoneCriteria applies only when section is milestones",
            `Remove milestoneCriteria from this ${section} item`,
          );
        }
        assertSupportedType(section, type);
        if (pathChanges !== undefined) {
          assertAllowedPaths(pathChanges, section);
          const redactedPaths = findRedactedSecretPaths(pathChanges);
          if (redactedPaths.length > 0) {
            throw redactedSecretsError("pathChanges", redactedPaths);
          }
        }

        await assertWritesSupported(bridge, ["restorePlans"]);
        const data = await bridge.exportData({ fresh: true });
        const plans = requirePlans(data);

        const planIndex = resolvePlanIndex(plans, planIdentifier);
        if (planIndex === -1) throw planNotFoundError(plans, planIdentifier);
        const plan = plans[planIndex] as PlanObj;
        const milestones = milestoneNames(plan);
        const household = planHousehold(plan, exportSections(data).currentFinances);

        let event: PlanObj;
        if (section === "milestones") {
          event = newCustomMilestone({
            name: name as string,
            criteria: normalizeMilestoneCriteria(
              milestoneCriteria as z.infer<typeof milestoneCriterionSchema>[],
              milestones,
              plan.name,
              household,
            ),
          });
        } else {
          event = newPlanEvent(section, type);
          if (name !== undefined) event = { ...event, name };
          if (amount !== undefined) event = { ...event, amount };
        }
        const set: Record<string, unknown> = {};
        if (pathChanges !== undefined && Object.keys(pathChanges).length > 0) {
          event = applyEventPathChanges(
            event,
            pathChanges,
            EVENT_FIELD_CONTEXT,
            section,
          ).updated;
          Object.assign(set, pathChanges);
        }
        if (start !== undefined) {
          event = {
            ...event,
            start: timingValue(start, event.frequency, milestones, plan.name),
          };
        }
        if (end !== undefined) {
          event = {
            ...event,
            end: timingValue(end, event.frequency, milestones, plan.name),
          };
        }

        const refusal = eventWriteRefusal(section, event, ["healthcareType", ...Object.keys(set)]);
        if (refusal) throw refusal;

        const shown = redactSecrets(event, { byName: true }) as PlanObj;
        let summary: string;
        if (section === "milestones") {
          const defaults: Record<string, unknown> = {};
          for (const field of ["icon", "color", "removable", "version"]) {
            if (event[field] === undefined) continue;
            if (
              Object.keys(set).some(
                (changed) => field === changed || field.startsWith(`${changed}.`),
              )
            ) {
              continue;
            }
            defaults[field] = event[field];
          }
          summary = planEventAddSummary({
            planName: plan.name,
            section,
            eventName: event.name,
            typeTitle: type === "custom" ? "Custom milestone" : "Milestone",
            fields: redactSecrets(set, { byName: true }),
            defaults: redactSecrets(defaults, { byName: true }) as Record<string, unknown>,
            criteria: redactSecrets(event.criteria, { byName: true }) as unknown[],
            timing: { start: undefined, end: undefined, milestones },
          });
        } else {
          summary = planEventAddSummary({
            planName: plan.name,
            section,
            eventName: event.name,
            typeTitle: PLAN_EVENT_TEMPLATES[section][type].title,
            fields: redactSecrets(
              {
                amount: event.amount,
                ...(event.frequency !== undefined
                  ? { frequency: event.frequency }
                  : {}),
                ...set,
              },
              { byName: true },
            ),
            defaults: redactSecrets(templateDefaults(event, set), { byName: true }) as Record<string, unknown>,
            timing: { start: event.start, end: event.end, milestones },
          });
        }

        if (!confirm) {
          return {
            content: [
              {
                type: "text",
                text: toJson({
                  dryRun: true,
                  operation: "addPlanEvent",
                  planName: plan.name,
                  planId: plan.id,
                  section,
                  event: shown,
                  summary,
                  warning: `This will add "${event.name}" to "${section}" of plan "${plan.name}". Set confirm=true to proceed. The confirmed event gets a new id.`,
                }),
              },
            ],
          };
        }

        const snapshot = await snapshots.create("addPlanEvent", ["plans"], {
          plans,
        });

        const updatedPlans = [...plans];
        updatedPlans[planIndex] = {
          ...plan,
          [section]: appendEvent(section, plan[section], event),
        };

        log.info(
          "addPlanEvent",
          `Adding a "${type}" event to "${section}" of plan "${plan.name}"`,
        );

        const written = await snapshots.guard(snapshot, () => bridge.restorePlansIfUnchanged(plans, updatedPlans));

        // Verify every leaf of the new event on a fresh read, matched by id.
        const verifyData = await bridge.exportData({ fresh: true });
        const verifiedPlan = exportSections(verifyData).plans.find(
          (p) => p && typeof p === "object" && (p as PlanObj).id === plan.id,
        ) as PlanObj | undefined;
        const verifiedEvent = verifiedPlan
          ? (getEvents(verifiedPlan[section]).find(
              (e) =>
                e && typeof e === "object" && (e as PlanObj).id === event.id,
            ) as PlanObj | undefined)
          : undefined;
        const expected: Record<string, PathValueChange> = {};
        for (const { path, value } of listAddressableValues(event)) {
          expected[path] = { before: "[ABSENT]", after: value };
        }
        const issues = findPathChangeMismatches(
          verifiedEvent,
          expected,
          EVENT_FIELD_CONTEXT,
        );
        const verified = verifiedEvent !== undefined && issues.length === 0;

        return {
          content: [
            {
              type: "text",
              text: toJson({
                success: true,
                planName: plan.name,
                section,
                event: shown,
                summary,
                verified,
                snapshotId: snapshot.id,
                ...writeContextFields(written),
                ...(verified
                  ? {}
                  : {
                      verificationIssues: redactSecrets(issues, {
                        byName: true,
                      }),
                    }),
                message: verified
                  ? "Event added and verified. Snapshot saved automatically."
                  : verifiedEvent === undefined
                    ? "Event sent but not found on a fresh read. Check with projectionlab_get_plan_section; roll back with projectionlab_rollback if needed."
                    : `Event added but these fields did not verify: ${issues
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
