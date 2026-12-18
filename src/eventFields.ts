import { ProjectionLabError } from "./errors.js";
import {
  applyExistingPathChanges,
  normalizePathKeys,
  type PathPatchContext,
  type PathValueChange,
} from "./pathPatch.js";
import type { PlanObj } from "./plans.js";

/**
 * Event fields ProjectionLab 5.0.0 stores only once a user enters them, so a
 * write may add them to an event that lacks them. Keyed by section, then by
 * the event's `type`. Each is documented in `src/dataModel.ts`.
 */
const CREATABLE_EVENT_FIELDS: Record<string, Record<string, readonly string[]>> = {
  expenses: {
    // The health-care type template has none of these; the ACA Marketplace
    // form adds them (ProjectionLab 5.0.0 expense type registry).
    "health-care": ["benchmarkAmount", "advanceCreditPercent", "householdSize"],
  },
};

export function creatableEventFields(section: string, event: PlanObj): readonly string[] {
  const type = typeof event.type === "string" ? event.type : "";
  return CREATABLE_EVENT_FIELDS[section]?.[type] ?? [];
}

/** The ACA fields' ranges, as ProjectionLab 5.0.0's form and engine use them. */
function acaValueRefusal(path: string, value: unknown): ProjectionLabError | null {
  const finite = typeof value === "number" && Number.isFinite(value);
  if (path === "benchmarkAmount" && !(finite && (value as number) > 0)) {
    return new ProjectionLabError(
      "INVALID_INPUT",
      "benchmarkAmount must be a number greater than 0: the monthly benchmark (SLCSP) premium",
      "Pass the monthly premium of the second-lowest-cost Silver plan, for example 650",
    );
  }
  if (path === "advanceCreditPercent" && !(finite && (value as number) >= 0 && (value as number) <= 100)) {
    return new ProjectionLabError(
      "INVALID_INPUT",
      "advanceCreditPercent must be a number from 0 to 100",
      "Pass the percent of the estimated credit paid in advance, for example 100",
    );
  }
  if (path === "householdSize" && !(Number.isInteger(value) && (value as number) >= 1)) {
    return new ProjectionLabError(
      "INVALID_INPUT",
      "householdSize must be a whole number of at least 1",
      "Pass the household size, or leave it unset so ProjectionLab derives it from the plan's household",
    );
  }
  return null;
}

/**
 * Applies path changes to one event: existing paths through
 * applyExistingPathChanges, and absent top-level fields the event's type
 * may create (see CREATABLE_EVENT_FIELDS) as additions.
 */
export function applyEventPathChanges(
  event: PlanObj,
  incoming: Record<string, unknown>,
  context: PathPatchContext,
  section: string,
): { updated: PlanObj; changes: Record<string, PathValueChange> } {
  const creatable = creatableEventFields(section, event);
  const existing: Record<string, unknown> = {};
  const additions: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(normalizePathKeys(incoming))) {
    if (creatable.includes(path) && !Object.prototype.hasOwnProperty.call(event, path)) {
      additions[path] = value;
    } else {
      existing[path] = value;
    }
  }
  let updated = event;
  let changes: Record<string, PathValueChange> = {};
  if (Object.keys(existing).length > 0) {
    ({ updated, changes } = applyExistingPathChanges(event, existing, context, section));
  }
  for (const [path, value] of Object.entries(additions)) {
    updated = { ...updated, [path]: value };
    changes[path] = { before: "[ABSENT]", after: value };
  }
  return { updated, changes };
}

/**
 * Refuses an event write ProjectionLab 5.0.0 could not model: an ACA field
 * out of range, or an ACA Marketplace health-care expense without a
 * benchmark premium, which ProjectionLab runs with the warning "ACA
 * marketplace expenses require a benchmark premium" and no credit.
 */
export function eventWriteRefusal(
  section: string,
  event: PlanObj,
  changedPaths: readonly string[],
): ProjectionLabError | null {
  if (section !== "expenses" || event.type !== "health-care") return null;
  for (const path of changedPaths) {
    const refusal = acaValueRefusal(path, event[path]);
    if (refusal) return refusal;
  }
  const touchesAca = changedPaths.some((path) => path === "healthcareType" || path === "benchmarkAmount");
  if (touchesAca && event.healthcareType === "aca" && !(typeof event.benchmarkAmount === "number" && event.benchmarkAmount > 0)) {
    return new ProjectionLabError(
      "INVALID_INPUT",
      'An ACA Marketplace health-care expense (healthcareType "aca") needs benchmarkAmount, the monthly benchmark (SLCSP) premium',
      'Set benchmarkAmount in the same pathChanges, for example { "healthcareType": "aca", "benchmarkAmount": 650 }',
    );
  }
  return null;
}

const GROWTH_FIELDS = ["investmentGrowthType", "investmentGrowthRate", "investmentGrowthCustom", "dividendType", "dividendRate", "dividendRateCustom"];

/**
 * A note for a write to an account event's growth or dividend settings,
 * which ProjectionLab 5.0.0 applies to the account's stock share only.
 * Each year the simulation gives every bond-eligible account (taxable,
 * tax-deferred and tax-free) a bond share: its own bond allocation when it
 * has one, otherwise its part of the plan's bond allocation, spread evenly
 * ("Distribute Evenly") or filled in account order ("Prioritize Accounts").
 * The bond share grows at the plan's bond rates. In Chance of Success, an
 * account whose Monte Carlo treatment is Auto (the default) uses the plan's
 * sampled returns whatever its growth type. null when no such path changed.
 */
export function accountGrowthNote(
  section: string,
  plan: PlanObj,
  event: PlanObj,
  changedPaths: readonly string[],
): string | null {
  if (section !== "accounts") return null;
  const touched = changedPaths.some((path) => GROWTH_FIELDS.some((field) => path === field || path.startsWith(`${field}.`)));
  if (!touched) return null;
  const variables = plan.variables as PlanObj | undefined;
  const planBonds = (variables?.bondSettings as PlanObj | undefined)?.allocationType;
  const ownBonds = (event.bondSettings as PlanObj | undefined)?.allocation;
  const bondsApply = planBonds !== "none" || ownBonds !== undefined;
  return (
    (bondsApply
      ? "ProjectionLab applies an account's growth and dividend settings to its stock share only. Each year " +
        "the account's bond share, from its own bond allocation or its part of the plan's (Plan Settings > " +
        "Bonds, Bond Placement), grows at the plan's bond rates instead, so this change may have partial or " +
        "no effect; under Prioritize Accounts an account early in the order can be all bonds. "
      : "") +
    "In Chance of Success, an account whose Monte Carlo treatment is Auto, the default, uses the plan's " +
    "sampled returns, so its own growth settings may have no effect there. Check the change with " +
    "projectionlab_get_projection."
  );
}

/**
 * The household whose people a plan's timing bindings name: a custom
 * plan's own Starting Conditions, otherwise Current Finances
 * (ProjectionLab 5.0.0 resolves a plan's starting conditions this way).
 */
export function planHousehold(plan: PlanObj, currentFinances: unknown): PlanObj | undefined {
  const source =
    plan.startingConditionsType === "custom" ? plan.startingConditions : currentFinances;
  const household = (source as PlanObj | undefined)?.household;
  return household && typeof household === "object" && !Array.isArray(household)
    ? (household as PlanObj)
    : undefined;
}

/** The person ids of a household, or undefined when its people cannot be read. */
export function householdPersonIds(household: PlanObj | undefined): string[] | undefined {
  const people = household?.people;
  if (!people || typeof people !== "object" || Array.isArray(people)) return undefined;
  const ids: string[] = [];
  for (const person of Object.values(people as PlanObj)) {
    const id = (person as PlanObj | null)?.id;
    if (typeof id === "string") ids.push(id);
  }
  return ids;
}

function lifeExpectancyBindingProblem(binding: PlanObj, ids: string[] | undefined): string | null {
  if (Object.prototype.hasOwnProperty.call(binding, "value")) {
    return "carries a value; a life expectancy timing names people instead";
  }
  if (binding.type === "lifeExpectancy") {
    const id = binding.personId;
    if (typeof id !== "string") return "needs personId, a household person id";
    if (ids && !ids.includes(id)) return `names personId "${id}", which is not a household person (${ids.join(", ")})`;
    return null;
  }
  if (ids && ids.length < 2) {
    return "needs two household people, and this plan's household has one";
  }
  const personIds = binding.personIds;
  if (
    !Array.isArray(personIds) ||
    personIds.length !== 2 ||
    !personIds.every((id) => typeof id === "string") ||
    personIds[0] === personIds[1]
  ) {
    return "needs personIds, two different household person ids";
  }
  if (ids) {
    const unknown = (personIds as string[]).filter((id) => !ids.includes(id));
    if (unknown.length > 0) return `names ${unknown.map((id) => `"${id}"`).join(", ")}, not a household person (${ids.join(", ")})`;
  }
  if ((personIds[0] as string) > (personIds[1] as string)) {
    return "needs personIds in ascending order";
  }
  return null;
}

/**
 * Refuses a write that leaves an event's start or end as a timing
 * ProjectionLab 5.0.0 cannot resolve: a milestone timing whose value names
 * no milestone of the plan (the built-in ones are stored too, with ids such
 * as "retirement" and "lifeExpectancy"; there is no "lastLifeExpectancy"
 * milestone), or a malformed life expectancy timing. The app stores "at a person's
 * life expectancy" as { type: "lifeExpectancy", personId } and "at the
 * later of both life expectancies" as { type: "lastLifeExpectancy",
 * personIds: [a, b] } with the two ids sorted, and logs "failed to resolve
 * date for time binding" for one it cannot place. The household check is
 * skipped when the household cannot be read.
 */
export function timingWriteRefusal(
  event: PlanObj,
  changedPaths: readonly string[],
  household: PlanObj | undefined,
  milestoneIds?: readonly string[],
): ProjectionLabError | null {
  const ids = householdPersonIds(household);
  for (const root of ["start", "end"] as const) {
    if (!changedPaths.some((path) => path === root || path.startsWith(`${root}.`))) continue;
    const binding = event[root] as PlanObj | undefined;
    if (!binding || typeof binding !== "object") continue;
    if (
      binding.type === "milestone" &&
      milestoneIds &&
      milestoneIds.length > 0 &&
      typeof binding.value === "string" &&
      !binding.value.startsWith("@milestones:") &&
      !milestoneIds.includes(binding.value)
    ) {
      const lastHint =
        binding.value === "lastLifeExpectancy"
          ? `For the later of two life expectancies write { "${root}": { "type": "lastLifeExpectancy", "personIds": [<id>, <id>] } }. `
          : "";
      return new ProjectionLabError(
        "INVALID_INPUT",
        `${root} names milestone "${binding.value}", which this plan does not have (milestones: ${milestoneIds.join(", ")})`,
        `${lastHint}Use a milestone id from projectionlab_get_plan_section section milestones`,
      );
    }
    if (binding.type !== "lifeExpectancy" && binding.type !== "lastLifeExpectancy") continue;
    const problem = lifeExpectancyBindingProblem(binding, ids);
    if (problem) {
      const example = ids && ids.length >= 2 ? [...ids].sort().slice(0, 2) : ["<id>", "<id>"];
      return new ProjectionLabError(
        "INVALID_INPUT",
        `${root} of type "${binding.type}" ${problem}`,
        `Write the whole ${root} object, for example { "${root}": { "type": "lifeExpectancy", "personId": "${ids?.[0] ?? "<id>"}" } } ` +
          `or { "${root}": { "type": "lastLifeExpectancy", "personIds": ${JSON.stringify(example)} } }; ` +
          "person ids are household.people.*.id in projectionlab_get_current_finances",
      );
    }
  }
  return null;
}
