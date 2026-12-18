import { ProjectionLabError } from "./errors.js";
import { exportSections } from "./layout.js";
import {
  applyExistingPathChanges,
  ABSENT_VALUE,
  listAddressableValues,
  normalizePathKeys,
  type AddressableValue,
  type PathValueChange,
} from "./pathPatch.js";
import { NOT_REPORTED, resolveMilestoneId, type PlanObj } from "./plans.js";
import { householdPersonIds } from "./eventFields.js";

export const PLAN_SETTING_SECTIONS = [
  "variables",
  "montecarlo",
  "withdrawalStrategy",
] as const;

export type PlanSettingSection = (typeof PLAN_SETTING_SECTIONS)[number];
export type PlanSetting = AddressableValue;
export type PlanSettingChange = PathValueChange;

/** Plan context needed to resolve the parts of a timing reference that name
 * other objects: milestone names resolve to the plan's milestone ids, and an
 * age's personId is checked against the plan's household when it is readable. */
export interface PlanSettingChangeContext {
  milestones?: ReadonlyMap<string, string>;
  planName?: unknown;
  household?: PlanObj;
}

const ADVANCED_RATE_SCHEDULES = new Set([
  "inflationCustom",
  "investmentReturnCustom",
  "dividendRateCustom",
  "bondInvestmentReturnCustom",
  "bondDividendRateCustom",
]);

export const PLAN_SETTING_CONTEXT = {
  label: "plan setting",
  discoveryTool: "projectionlab_get_plan_settings",
  example: '{ "inflation": 3 }',
} as const;

export function listPlanSettings(
  sectionData: unknown,
  section?: PlanSettingSection,
): PlanSetting[] {
  return listAddressableValues(
    sectionData,
    "",
    section === "variables"
      ? { expandArrayPaths: ADVANCED_RATE_SCHEDULES }
      : {},
  );
}

export function applyPlanSettingChanges(
  sectionData: unknown,
  incoming: Record<string, unknown>,
  section?: PlanSettingSection,
  context: PlanSettingChangeContext = {},
): {
  updated: Record<string, unknown>;
  changes: Record<string, PlanSettingChange>;
} {
  if (section === "variables") {
    const result = applyVariableSettingChanges(sectionData, incoming, context);
    if (
      Object.keys(result.changes).some(
        (path) => path === "flexSpending" || path === "flexSpending.points" || path.startsWith("flexSpending.points."),
      )
    ) {
      const flex = result.updated.flexSpending;
      const refusal = flexSpendingPointsRefusal(
        flex && typeof flex === "object" ? (flex as PlanObj).points : undefined,
      );
      if (refusal) throw refusal;
    }
    return result;
  }
  const result = applyExistingPathChanges(
    sectionData,
    incoming,
    PLAN_SETTING_CONTEXT,
    section,
  );
  return result;
}

type CreatableSettingRule =
  | { kind: "positive"; clearable?: boolean }
  | { kind: "fraction"; clearable?: boolean }
  | { kind: "threshold"; clearable?: boolean }
  | { kind: "choice"; choices: readonly string[]; clearable?: boolean }
  | { kind: "boolean"; clearable?: boolean }
  | { kind: "accountIds"; clearable?: boolean }
  | { kind: "timing"; clearable?: boolean };

/** Optional `variables` paths ProjectionLab omits until first toggled, which
 * `update_plan_settings` may create and (where noted) clear. Parent objects
 * must already exist in plan.variables. */
export const CREATABLE_SETTING_FIELDS: Readonly<Record<string, CreatableSettingRule>> = {
  "rothConversionStrategy.maxAnnualAmount": { kind: "positive", clearable: true },
  "gainHarvestingStrategy.maxAnnualGain": { kind: "positive", clearable: true },
  "taxStrategy.bracketRate": { kind: "fraction", clearable: false },
  "gainHarvestingStrategy.capGainsBracketRate": { kind: "fraction", clearable: true },
  "taxStrategy.incomeThreshold": { kind: "threshold" },
  "taxStrategy.incomeThresholdType": { kind: "choice", choices: ["today$", "$"] },
  "taxStrategy.enabled": { kind: "boolean" },
  "usDependentCareCredit": { kind: "boolean" },
  "rothConversionStrategy.sourceAccountIds": { kind: "accountIds" },
  "gainHarvestingStrategy.sourceAccountIds": { kind: "accountIds" },
  "rothConversionStrategy.start": { kind: "timing" },
  "rothConversionStrategy.end": { kind: "timing" },
  "taxStrategy.start": { kind: "timing" },
  "taxStrategy.end": { kind: "timing" },
  "gainHarvestingStrategy.start": { kind: "timing" },
  "gainHarvestingStrategy.end": { kind: "timing" },
  "drawdownBlendingStrategy.start": { kind: "timing" },
  "drawdownBlendingStrategy.end": { kind: "timing" },
  "flexSpending.start": { kind: "timing" },
  "flexSpending.end": { kind: "timing" },
};

const TIMING_TYPES = ["keyword", "milestone", "year", "date", "age"] as const;
const KEYWORD_VALUES = ["now", "beforeCurrentYear", "endOfPlan"] as const;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_PATTERN = /^\d{4}-01-01$/;
const TIMING_PARENTS = [
  "rothConversionStrategy",
  "taxStrategy",
  "gainHarvestingStrategy",
  "drawdownBlendingStrategy",
  "flexSpending",
] as const;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const hasOwn = (value: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

function invalidSetting(path: string, detail: string, hint: string): ProjectionLabError {
  return new ProjectionLabError("INVALID_INPUT", `${path}: ${detail}`, hint);
}

const TIMING_FIELDS: Readonly<Record<(typeof TIMING_TYPES)[number], readonly string[]>> = {
  keyword: ["type", "value", "modifier"],
  milestone: ["type", "value", "modifier"],
  year: ["type", "value"],
  date: ["type", "value"],
  age: ["type", "years", "value", "personId", "precision", "modifier"],
};

const TIMING_HINT =
  'Use { "type": "age", "personId": "me", "years": 65, "precision": "yearly", "modifier": "include" }, ' +
  '{ "type": "keyword", "value": "endOfPlan", "modifier": "include" }, ' +
  '{ "type": "milestone", "value": "<milestone id or name>", "modifier": "include" }, or ' +
  '{ "type": "year", "value": "2050-01-01" }';

function timingKeyRefusal(
  path: string,
  value: Record<string, unknown>,
  type: (typeof TIMING_TYPES)[number],
): ProjectionLabError | null {
  const allowed = TIMING_FIELDS[type];
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extra.length === 0) return null;
  return invalidSetting(
    path,
    `${type} timing has unsupported field(s): ${extra.join(", ")}`,
    `Allowed fields for ${type} timing: ${allowed.join(", ")}`,
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function keywordModifierRefusal(
  path: string,
  modifier: unknown,
): ProjectionLabError | null {
  if (modifier === "include" || isFiniteNumber(modifier)) return null;
  return invalidSetting(
    path,
    "keyword timing modifier must be \"include\" or a finite number of years",
    'Use "include" or a whole offset such as -2',
  );
}

function milestoneModifierRefusal(
  path: string,
  modifier: unknown,
): ProjectionLabError | null {
  if (modifier === "include" || modifier === "exclude" || isFiniteNumber(modifier)) return null;
  return invalidSetting(
    path,
    "milestone timing modifier must be \"include\", \"exclude\" or a finite number of years",
    'Use "include", "exclude" or an offset such as -2',
  );
}

function ageModifierRefusal(path: string, modifier: unknown): ProjectionLabError | null {
  if (modifier === "include" || modifier === "exclude") return null;
  return invalidSetting(
    path,
    "age timing modifier must be \"include\" or \"exclude\"",
    'Use "include" or "exclude"',
  );
}

/**
 * A timing reference in the exact shape ProjectionLab stores. Accepts the
 * legacy age alias `value` for `years`, fills the picker defaults, resolves a
 * milestone name or id to the plan's milestone id, and refuses fields the
 * app's timing objects do not carry.
 */
function normalizeTiming(
  path: string,
  value: unknown,
  context: PlanSettingChangeContext,
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw invalidSetting(
      path,
      "must be a timing object",
      TIMING_HINT,
    );
  }
  const type = value.type;
  if (typeof type !== "string" || !(TIMING_TYPES as readonly string[]).includes(type)) {
    throw invalidSetting(
      path,
      `timing type must be one of ${TIMING_TYPES.join(", ")}`,
      TIMING_HINT,
    );
  }
  const timingType = type as (typeof TIMING_TYPES)[number];
  const keyRefusal = timingKeyRefusal(path, value, timingType);
  if (keyRefusal) throw keyRefusal;

  if (type === "keyword") {
    if (typeof value.value !== "string" || !(KEYWORD_VALUES as readonly string[]).includes(value.value)) {
      throw invalidSetting(
        path,
        `keyword timing value must be one of ${KEYWORD_VALUES.join(", ")}`,
        'Use { "type": "keyword", "value": "now" }',
      );
    }
    let modifier = value.modifier;
    if (modifier !== undefined) {
      const refusal = keywordModifierRefusal(path, modifier);
      if (refusal) throw refusal;
    } else {
      modifier = value.value === "beforeCurrentYear" ? undefined : "include";
    }
    if (value.value === "beforeCurrentYear" && modifier === "include") modifier = undefined;
    return modifier === undefined
      ? { type: "keyword", value: value.value }
      : { type: "keyword", value: value.value, modifier };
  } else if (type === "milestone") {
    if (typeof value.value !== "string" || value.value.trim().length === 0) {
      throw invalidSetting(
        path,
        "milestone timing needs a non-empty milestone value",
        'Use { "type": "milestone", "value": "<milestone id>" }',
      );
    }
    if (value.modifier !== undefined) {
      const refusal = milestoneModifierRefusal(path, value.modifier);
      if (refusal) throw refusal;
    }
    return {
      type: "milestone",
      value: resolveMilestoneId(
        context.milestones ?? new Map<string, string>(),
        value.value,
        context.planName,
      ),
      modifier: value.modifier ?? "include",
    };
  } else if (type === "year" || type === "date") {
    const pattern = type === "year" ? YEAR_PATTERN : DATE_PATTERN;
    if (typeof value.value !== "string" || !pattern.test(value.value)) {
      throw invalidSetting(
        path,
        type === "year"
          ? "year timing value must be a date string matching YYYY-01-01"
          : "date timing value must be a date string matching YYYY-MM-DD",
        `Use { "type": "${type}", "value": "2050-${type === "year" ? "01" : "06"}-01" }`,
      );
    }
    return { type, value: value.value };
  } else {
    if (hasOwn(value, "years") && hasOwn(value, "value")) {
      throw invalidSetting(
        path,
        "age timing carries both years and value",
        'Pass years, or the legacy value alias, not both',
      );
    }
    const years = value.years ?? value.value;
    if (!isFiniteNumber(years)) {
      throw invalidSetting(
        path,
        "age timing needs a finite number in years",
        'Use { "type": "age", "personId": "me", "years": 65, "precision": "yearly", "modifier": "include" }',
      );
    }
    const personId = value.personId ?? "me";
    if (typeof personId !== "string" || personId.trim().length === 0) {
      throw invalidSetting(path, "age timing personId must be a non-empty string", 'Use "me" or a household person id');
    }
    const personIds = householdPersonIds(context.household);
    if (personIds && !personIds.includes(personId)) {
      throw invalidSetting(
        path,
        `age timing names personId "${personId}", which is not a household person (${personIds.join(", ")})`,
        "Use a household person id from Current Finances, or the plan's own Starting Conditions when it is custom",
      );
    }
    const precision = value.precision ?? "yearly";
    if (precision !== "yearly") {
      throw invalidSetting(path, 'age timing precision must be "yearly"', 'Use "yearly"');
    }
    const modifier = value.modifier ?? "include";
    const modifierRefusal = ageModifierRefusal(path, modifier);
    if (modifierRefusal) throw modifierRefusal;
    return { type: "age", personId, years, precision, modifier };
  }
}

function validateCreatableValue(
  path: string,
  rule: CreatableSettingRule,
  value: unknown,
  context: PlanSettingChangeContext,
): unknown {
  if (rule.kind === "timing") {
    return normalizeTiming(path, value, context);
  }
  if (rule.kind === "positive") {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      throw invalidSetting(path, "must be a positive finite number", "Pass a dollar amount greater than 0");
    }
  } else if (rule.kind === "fraction") {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      throw invalidSetting(
        path,
        "must be a decimal fraction from 0 to 1 (use 0.22 for 22%, not 22)",
        "Pass a fraction between 0 and 1, for example 0.22",
      );
    }
  } else if (rule.kind === "threshold") {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw invalidSetting(path, "must be a finite number of at least 0", "Pass a dollar threshold in dollars");
    }
  } else if (rule.kind === "choice") {
    if (typeof value !== "string" || !rule.choices.includes(value)) {
      throw invalidSetting(path, `must be one of ${rule.choices.join(", ")}`, `Use ${rule.choices.map((c) => `"${c}"`).join(" or ")}`);
    }
  } else if (rule.kind === "boolean") {
    if (typeof value !== "boolean") {
      throw invalidSetting(path, "must be true or false", "Pass a JSON boolean");
    }
  } else if (rule.kind === "accountIds") {
    if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || id.trim().length === 0)) {
      throw invalidSetting(
        path,
        "must be an array of non-empty account ID strings",
        "Pass plan account event IDs, or null when there is no filter",
      );
    }
  }
  return value;
}

function resultingKeyPresent(
  parentName: string,
  key: string,
  normalized: Record<string, unknown>,
  sectionData: unknown,
): boolean {
  const path = `${parentName}.${key}`;
  if (hasOwn(normalized, path)) return normalized[path] !== null;
  const parent = isPlainObject(sectionData) && hasOwn(sectionData, parentName) ? sectionData[parentName] : undefined;
  return isPlainObject(parent) && hasOwn(parent, key) && parent[key] !== null;
}

function assertTimeRangePair(
  prefix: string,
  normalized: Record<string, unknown>,
  sectionData: unknown,
): void {
  const start = resultingKeyPresent(prefix, "start", normalized, sectionData);
  const end = resultingKeyPresent(prefix, "end", normalized, sectionData);
  if (start === end) return;
  throw new ProjectionLabError(
    "INVALID_INPUT",
    `${prefix} time range is incomplete: start and end must either both be present or both be absent. ` +
      `Supply both ${prefix}.start and ${prefix}.end together, or set both to null to remove the time range.`,
    `Supply both ${prefix}.start and ${prefix}.end together, or set both to null to remove the time range`,
  );
}

function parentObjectFor(
  updated: Record<string, unknown>,
  path: string,
): { parentName: string | null; parent: Record<string, unknown> } {
  if (!path.includes(".")) return { parentName: null, parent: updated };
  const parentName = path.split(".")[0];
  const parent = updated[parentName];
  if (!hasOwn(updated, parentName) || !isPlainObject(parent)) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `Unknown plan setting path "${path}": its parent object "${parentName}" is not present in this plan's variables`,
      `Create or enable ${parentName} in ProjectionLab first, or patch an existing path returned by ${PLAN_SETTING_CONTEXT.discoveryTool}`,
    );
  }
  return { parentName, parent };
}

function withParent(
  updated: Record<string, unknown>,
  parentName: string | null,
  next: Record<string, unknown>,
): Record<string, unknown> {
  return parentName === null ? next : { ...updated, [parentName]: next };
}

const leafKeyOf = (path: string): string => {
  const dot = path.lastIndexOf(".");
  return dot === -1 ? path : path.slice(dot + 1);
};

function recordChange(
  changes: Record<string, PlanSettingChange>,
  path: string,
  before: unknown,
  after: unknown,
): void {
  if (JSON.stringify(before) !== JSON.stringify(after)) changes[path] = { before, after };
}

function applyVariableSettingChanges(
  sectionData: unknown,
  incoming: Record<string, unknown>,
  context: PlanSettingChangeContext,
): {
  updated: Record<string, unknown>;
  changes: Record<string, PlanSettingChange>;
} {
  if (!isPlainObject(sectionData)) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      "The selected plan setting container is not an object",
      `Inspect it with ${PLAN_SETTING_CONTEXT.discoveryTool}`,
    );
  }
  const normalized = normalizePathKeys(incoming);
  if (Object.keys(normalized).length === 0) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      "At least one plan setting change is required",
      `Supply changes such as ${PLAN_SETTING_CONTEXT.example}`,
    );
  }
  const allPaths = Object.keys(normalized).sort();
  const pathSet = new Set(allPaths);
  for (const path of allPaths) {
    const parts = path.split(".");
    for (let k = 1; k < parts.length; k++) {
      const parent = parts.slice(0, k).join(".");
      if (pathSet.has(parent)) {
        throw new ProjectionLabError(
          "INVALID_INPUT",
          `Overlapping plan setting paths "${parent}" and "${path}"`,
          "Change either the parent value or its nested paths in one request, not both",
        );
      }
    }
  }

  // Refuse one-sided null on a time range before any other work.
  for (const path of allPaths) {
    const rule = CREATABLE_SETTING_FIELDS[path];
    if (!rule || rule.kind !== "timing" || normalized[path] !== null) continue;
    const prefix = path.slice(0, path.lastIndexOf("."));
    const pair = [`${prefix}.start`, `${prefix}.end`];
    if (pair.some((p) => hasOwn(normalized, p) && normalized[p] === null) && !pair.every((p) => normalized[p] === null)) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `${prefix} time range: setting only one of start or end to null is not allowed. ` +
          `Set both ${prefix}.start and ${prefix}.end to null to remove the time range.`,
        `Set both ${prefix}.start and ${prefix}.end to null to remove the time range`,
      );
    }
  }

  const existingIncoming: Record<string, unknown> = {};
  let updated: Record<string, unknown> = { ...sectionData };
  const changes: Record<string, PlanSettingChange> = {};

  // Existing, non-allowlisted paths keep their ordinary path-patch checks.
  for (const path of allPaths) {
    if (!hasOwn(CREATABLE_SETTING_FIELDS, path)) existingIncoming[path] = normalized[path];
  }
  if (Object.keys(existingIncoming).length > 0) {
    const result = applyExistingPathChanges(updated, existingIncoming, PLAN_SETTING_CONTEXT, "variables");
    updated = result.updated;
    Object.assign(changes, result.changes);
  }

  const handledPairs = new Set<string>();
  for (const path of allPaths) {
    const rule = CREATABLE_SETTING_FIELDS[path];
    if (!rule) continue;
    const value = normalized[path];
    if (rule.kind === "timing") {
      const prefix = path.slice(0, path.lastIndexOf("."));
      const key = leafKeyOf(path);
      const pair = [`${prefix}.start`, `${prefix}.end`];
      if (value === null) {
        if (handledPairs.has(prefix)) continue;
        if (!pair.every((p) => normalized[p] === null)) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            `${prefix} time range: setting only one of start or end to null is not allowed. ` +
              `Set both ${prefix}.start and ${prefix}.end to null to remove the time range.`,
            `Set both ${prefix}.start and ${prefix}.end to null to remove the time range`,
          );
        }
        handledPairs.add(prefix);
        const { parentName, parent } = parentObjectFor(updated, path);
        const next = { ...parent };
        for (const p of pair) {
          const leaf = p.slice(prefix.length + 1);
          if (hasOwn(parent, leaf)) {
            delete next[leaf];
            recordChange(changes, p, parent[leaf], ABSENT_VALUE);
          }
        }
        updated = withParent(updated, parentName, next);
        continue;
      }
      const validated = validateCreatableValue(path, rule, value, context);
      assertTimeRangePair(prefix, normalized, updated);
      const { parentName, parent } = parentObjectFor(updated, path);
      const before = hasOwn(parent, key) ? parent[key] : ABSENT_VALUE;
      const next = { ...parent, [key]: validated };
      recordChange(changes, path, before, validated);
      updated = withParent(updated, parentName, next);
      continue;
    }
    if (value === null) {
      if (rule.kind !== "accountIds" && !rule.clearable) {
        throw invalidSetting(
          path,
          "cannot be cleared with null; supply a valid value",
          `Pass a ${rule.kind} value`,
        );
      }
      const { parentName, parent } = parentObjectFor(updated, path);
      const key = leafKeyOf(path);
      const before = hasOwn(parent, key) ? parent[key] : undefined;
      if (rule.kind === "accountIds") {
        const next = { ...parent, [key]: null };
        recordChange(changes, path, hasOwn(parent, key) ? before : ABSENT_VALUE, null);
        updated = withParent(updated, parentName, next);
        continue;
      }
      if (!hasOwn(parent, key)) continue;
      const next = { ...parent };
      delete next[key];
      recordChange(changes, path, before, ABSENT_VALUE);
      updated = withParent(updated, parentName, next);
      continue;
    }
    const validated = validateCreatableValue(path, rule, value, context);
    const { parentName, parent } = parentObjectFor(updated, path);
    const key = leafKeyOf(path);
    const before = hasOwn(parent, key) ? parent[key] : ABSENT_VALUE;
    const next = { ...parent, [key]: validated };
    recordChange(changes, path, before, validated);
    updated = withParent(updated, parentName, next);
  }

  // Enforce the time-range pair rule on every timing parent touched.
  for (const prefix of TIMING_PARENTS) {
    if (allPaths.some((path) => path.startsWith(`${prefix}.start`) || path.startsWith(`${prefix}.end`))) {
      assertTimeRangePair(prefix, normalized, sectionData);
    }
  }

  return { updated, changes };
}

// ProjectionLab 5.0.0's Flexible Spending rule controls keep Market Change
// and Spending Response each from -100 to 10000 percent, and store the
// rules sorted by Market Change.
const FLEX_POINT_MIN = -100;
const FLEX_POINT_MAX = 10000;

/**
 * Why a `variables.flexSpending.points` value is not one ProjectionLab's
 * rule editor could store, or null when it is.
 */
export function flexSpendingPointsRefusal(points: unknown): ProjectionLabError | null {
  const refuse = (message: string) =>
    new ProjectionLabError(
      "INVALID_INPUT",
      `flexSpending.points ${message}`,
      'Pass the rules as signed percentage points sorted by x, for example [{ "x": -40, "y": -50 }, { "x": -20, "y": -30 }]: x is the market change from the all-time high (negative is down), y the spending response (negative is a decrease)',
    );
  if (!Array.isArray(points) || points.length === 0) return refuse("must be a non-empty array of { x, y } rules");
  let previous = -Infinity;
  for (const [index, point] of points.entries()) {
    if (!point || typeof point !== "object" || Array.isArray(point)) return refuse(`[${index}] must be an { x, y } object`);
    const { x, y } = point as Record<string, unknown>;
    for (const [name, value] of [["x", x], ["y", y]] as const) {
      if (typeof value !== "number" || !Number.isFinite(value)) return refuse(`[${index}].${name} must be a number`);
      if (value < FLEX_POINT_MIN || value > FLEX_POINT_MAX) {
        return refuse(`[${index}].${name} must be from ${FLEX_POINT_MIN} to ${FLEX_POINT_MAX}`);
      }
    }
    if ((x as number) === previous) return refuse(`repeats x ${x as number}; each rule needs its own market change`);
    if ((x as number) < previous) return refuse("must be sorted by x, lowest first");
    previous = x as number;
  }
  return null;
}

/** Workspace plan settings as a ProjectionLab 5 export holds them. */
export interface PlanSelection {
  activeId: unknown;
  baselineId: unknown;
  alignment: unknown;
  tabs: unknown;
}

/**
 * The workspace-level plan settings of an export
 * (`documents.settings.plan`). A value the export leaves unset or null is
 * NOT_REPORTED; no plan is ever picked as the active or baseline one here.
 */
export function planSelection(raw: unknown): PlanSelection {
  const settings = exportSections(raw).settings;
  const held =
    settings && typeof settings === "object"
      ? (settings as PlanObj).plan
      : undefined;
  const plan: PlanObj =
    held && typeof held === "object" && !Array.isArray(held)
      ? (held as PlanObj)
      : {};
  const reported = <T>(value: T | null | undefined): T | typeof NOT_REPORTED =>
    value === undefined || value === null ? NOT_REPORTED : value;
  return {
    activeId: reported(plan.activeId),
    baselineId: reported(plan.baselineId),
    alignment: reported(plan.alignment),
    tabs: reported(plan.tabs),
  };
}
