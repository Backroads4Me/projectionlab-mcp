import { ProjectionLabError } from "./errors.js";
import { exportSections } from "./layout.js";
import {
  applyExistingPathChanges,
  listAddressableValues,
  type AddressableValue,
  type PathValueChange,
} from "./pathPatch.js";
import { NOT_REPORTED, type PlanObj } from "./plans.js";

export const PLAN_SETTING_SECTIONS = [
  "variables",
  "montecarlo",
  "withdrawalStrategy",
] as const;

export type PlanSettingSection = (typeof PLAN_SETTING_SECTIONS)[number];
export type PlanSetting = AddressableValue;
export type PlanSettingChange = PathValueChange;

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
): {
  updated: Record<string, unknown>;
  changes: Record<string, PlanSettingChange>;
} {
  const result = applyExistingPathChanges(
    sectionData,
    incoming,
    PLAN_SETTING_CONTEXT,
    section,
  );
  if (
    section === "variables" &&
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
