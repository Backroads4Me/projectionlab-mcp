import { z } from "zod";
import { openAppScreen, readAppState, type ProjectionRead } from "./appResults.js";
import type { Bridge, WriteContext } from "./bridge.js";
import { redactSecrets } from "./redact.js";
import { settledProjection } from "./settledProjection.js";

/** Years listed per figure before the rest are only counted. */
const YEAR_CAP = 8;

/** The yearly figures compared, by result name: a row field or category items. */
const FIGURES = {
  income: "income",
  taxes: "taxes",
  shortfall: "shortfall",
  acaMagi: "subsidies.acaMagi",
  acaSubsidies: "subsidies.acaSubsidies",
  rothConversions: "income.rothConversions",
} as const;

type FigureName = keyof typeof FIGURES;

const CATEGORY_FIELDS = Object.values(FIGURES).filter((field) => field.includes("."));

export const includeEffectsArg = z
  .boolean()
  .optional()
  .describe(
    "With confirm=true, also read ProjectionLab's projection before and after the write and return what moved in " +
      "`effects`: final net worth and, by year, income, taxes, shortfall, Roth conversions, ACA subsidies, and ACA MAGI in the years with a subsidy. " +
      "Works for the plan open in ProjectionLab and opens the plan screen when needed. It adds a few seconds, or up to 30 " +
      "when ProjectionLab does not run the projection again.",
  );

export interface FigureEffect {
  totalBefore: number;
  totalAfter: number;
  /** The years that moved most, in year order. */
  years: { year: number; before: number; after: number }[];
  /** Changed years left out of `years`. */
  omittedYears?: number;
}

export type WriteEffects =
  | { available: false; reason: string }
  | {
      available: true;
      source: "ProjectionLab";
      dollars: ProjectionRead["dollars"];
      outcome: { before: string | null; after: string | null };
      finalNetWorth: { before: number | null; after: number | null };
      /** Only the figures that moved. */
      changed: Partial<Record<FigureName, FigureEffect>>;
      unchanged: FigureName[];
      /** Figures the connected extension cannot read. */
      notReadable?: FigureName[];
      notes?: string[];
    };

/** The projection before a write, or why it could not be read. */
export type EffectsBaseline = { read: ProjectionRead; notes: string[] } | { reason: string };

const reasonOf = (err: unknown): string => redactSecrets(err instanceof Error ? err.message : String(err));

/**
 * Reads the settled projection before a write. `planId` is the plan being
 * written; omit it for a Current Finances write, which is measured on the
 * open plan. It never throws, so a page that cannot show a projection does
 * not stop the write.
 */
export async function readEffectsBaseline(bridge: Bridge, planId?: string): Promise<EffectsBaseline> {
  try {
    const state = await readAppState(bridge);
    if (planId !== undefined && state.activePlan.id !== planId) {
      return {
        reason:
          `ProjectionLab computes results only for the plan open in the app, which is "${state.activePlan.name}", ` +
          "not the plan that was written.",
      };
    }
    const notes: string[] = [];
    if (!state.planScreen && (await openAppScreen(bridge, "plan")).moved) {
      notes.push("The plan screen was opened for this read, so the figures before the write may be from an earlier run.");
    }
    const read = await settledProjection(bridge, state.activePlan.id, undefined, { fields: CATEGORY_FIELDS });
    if (!read.allFeatures) {
      return { reason: "This account does not have all of ProjectionLab's features, so its projection is not readable." };
    }
    return { read, notes };
  } catch (err) {
    return { reason: reasonOf(err) };
  }
}

/** One figure for one year: a number, or category items added up. */
function figureOf(row: Record<string, unknown>, field: string): number {
  const value = row[field];
  if (typeof value === "number") return value;
  if (!Array.isArray(value)) return 0;
  return value.reduce<number>((sum, item) => {
    const amount = (item as { amount?: unknown } | null)?.amount;
    return sum + (typeof amount === "number" ? amount : 0);
  }, 0);
}

/** Rounded figures by year. The starting-balance row shares its year with the
 * first projected year, which comes later and replaces it. */
function byYear(read: ProjectionRead, field: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const row of read.years) {
    if (typeof row.year === "number") out.set(row.year, Math.round(figureOf(row, field)));
  }
  return out;
}

const total = (values: Map<number, number>): number => [...values.values()].reduce((sum, value) => sum + value, 0);

/** What moved between two reads of one plan's projection. */
export function compareProjections(
  before: ProjectionRead,
  after: ProjectionRead,
  notes: string[] = [],
): WriteEffects {
  const changed: Partial<Record<FigureName, FigureEffect>> = {};
  const unchanged: FigureName[] = [];
  const notReadable: FigureName[] = [];
  // ProjectionLab reports ACA MAGI for every year; it matters only in the
  // years either projection has a subsidy.
  const subsidized = new Set(
    [before, after].flatMap((read) =>
      [...byYear(read, FIGURES.acaSubsidies)].filter(([, amount]) => amount !== 0).map(([year]) => year),
    ),
  );
  for (const [name, field] of Object.entries(FIGURES) as [FigureName, string][]) {
    if ([before, after].some((read) => read.years.length > 0 && read.years.every((row) => row[field] == null))) {
      notReadable.push(name);
      continue;
    }
    const figures = (read: ProjectionRead) => {
      const all = byYear(read, field);
      return name === "acaMagi" ? new Map([...all].filter(([year]) => subsidized.has(year))) : all;
    };
    const was = figures(before);
    const is = figures(after);
    const moved = [...new Set([...was.keys(), ...is.keys()])]
      .map((year) => ({ year, before: was.get(year) ?? 0, after: is.get(year) ?? 0 }))
      .filter((entry) => entry.before !== entry.after);
    if (moved.length === 0) {
      unchanged.push(name);
      continue;
    }
    const size = (entry: { before: number; after: number }) => Math.abs(entry.after - entry.before);
    changed[name] = {
      totalBefore: total(was),
      totalAfter: total(is),
      years: [...moved]
        .sort((a, b) => size(b) - size(a) || a.year - b.year)
        .slice(0, YEAR_CAP)
        .sort((a, b) => a.year - b.year),
      ...(moved.length > YEAR_CAP ? { omittedYears: moved.length - YEAR_CAP } : {}),
    };
  }
  const rounded = (value: number | null) => (value === null ? null : Math.round(value));
  return {
    available: true,
    source: "ProjectionLab",
    dollars: after.dollars,
    outcome: { before: before.outcome.status, after: after.outcome.status },
    finalNetWorth: { before: rounded(before.finalNetWorth), after: rounded(after.finalNetWorth) },
    changed,
    unchanged,
    ...(notReadable.length > 0 ? { notReadable } : {}),
    ...(notes.length > 0 ? { notes } : {}),
  };
}

/**
 * The `effects` field of a confirmed write: waits for the run that follows
 * the write and compares it with the baseline. It never throws, because the
 * write has already happened.
 */
export async function effectsField(
  bridge: Bridge,
  baseline: EffectsBaseline | undefined,
  written: WriteContext | void,
): Promise<{ effects?: WriteEffects }> {
  if (!baseline) return {};
  if ("reason" in baseline) return { effects: { available: false, reason: baseline.reason } };
  const planId = baseline.read.plan.id;
  const revision = written?.projection?.planId === planId ? written.projection.revision : baseline.read.revision;
  try {
    const read = await settledProjection(bridge, planId, revision ?? undefined, { fields: CATEGORY_FIELDS });
    return { effects: compareProjections(baseline.read, read, baseline.notes) };
  } catch (err) {
    return {
      effects: { available: false, reason: `The write is saved, but its effects could not be read: ${reasonOf(err)}` },
    };
  }
}
