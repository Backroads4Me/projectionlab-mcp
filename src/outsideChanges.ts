import { createDiffBudget, diffPlan, type ChangeEntry } from "./diff.js";
import type { PlanObj } from "./plans.js";

/** Field changes reported before the rest are only counted. */
const FIELD_CAP = 20;
/** Added, removed and changed items reported before the rest are only counted. */
const ITEM_CAP = 20;

/** One plan item or group of settings that changed outside this server. */
export interface OutsideChange {
  planId: string;
  planName: string;
  /** The plan section, or "settings" for the plan's own fields. */
  section: string;
  /** The item's name; absent for settings. */
  item?: string;
  change: "added" | "removed" | "changed";
  /** `path: "before → after"`, with credentials redacted. */
  fields?: Record<string, string>;
}

export interface OutsideChanges {
  changes: OutsideChange[];
  /** Differences the caps left out of `changes`. */
  omitted?: number;
}

/**
 * What differs between two reads of the plans, for plans present in both,
 * leaving out the fields ProjectionLab computes. Undefined when nothing does.
 */
export function outsideChanges(before: unknown[], now: unknown[]): OutsideChanges | undefined {
  const isPlan = (plan: unknown): plan is PlanObj =>
    !!plan && typeof plan === "object" && typeof (plan as PlanObj).id === "string";
  const previous = new Map(before.filter(isPlan).map((plan) => [plan.id, plan]));
  const budget = createDiffBudget({ fieldChangeCap: FIELD_CAP, entryCap: ITEM_CAP });
  const changes: OutsideChange[] = [];

  for (const plan of now.filter(isPlan)) {
    const was = previous.get(plan.id);
    if (!was) continue;
    const diff = diffPlan(was, plan, budget);
    if (!diff.changed) continue;
    const where = { planId: diff.id, planName: diff.name };
    if (diff.changes) {
      changes.push({ ...where, section: "settings", change: "changed", fields: diff.changes });
    }
    for (const section of diff.changedSections ?? []) {
      const result = diff.sections?.[section];
      if (!result) continue;
      if (result.kind === "fields") {
        if (result.changes) changes.push({ ...where, section, change: "changed", fields: result.changes });
        continue;
      }
      for (const item of result.added ?? []) changes.push({ ...where, section, item, change: "added" });
      for (const item of result.removed ?? []) changes.push({ ...where, section, item, change: "removed" });
      for (const entry of (result.modified ?? []) as ChangeEntry[]) {
        changes.push({
          ...where,
          section,
          item: entry.name,
          change: "changed",
          ...(entry.changes ? { fields: entry.changes } : {}),
        });
      }
    }
  }

  const omitted = budget.omittedFieldChanges + budget.omittedEntries;
  if (changes.length === 0 && omitted === 0) return undefined;
  return { changes, ...(omitted > 0 ? { omitted } : {}) };
}
