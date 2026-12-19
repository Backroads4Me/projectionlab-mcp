/** Deterministic rollups and lifecycle phases for projectionlab_get_projection.
 *
 * ProjectionLab returns 40-60 yearly rows; these helpers pre-compute the
 * totals, extremes, shortfall summary and optional milestone-bounded chapters
 * for the returned year window, so an agent does not have to add the rows up
 * itself. With fromYear/toYear set, these cover only that window.
 *
 * ProjectionLab's first row is the starting-balance snapshot: it shares its
 * calendar year with the first projected year and carries no income, spending
 * or taxes. The rollups and phases cover projected years only, so they leave
 * that row out; the yearly table still shows it.
 */

export interface YearPoint {
  year: number;
  age: number | null;
  spouseAge: number | null;
  amount: number;
}

export interface ProjectionRollups {
  yearCount: number;
  firstYear: number | null;
  lastYear: number | null;
  totals: {
    income: number;
    spending: number;
    taxes: number;
    shortfall: number;
  };
  shortfallYears: {
    count: number;
    first: YearPoint | null;
    worst: YearPoint | null;
  };
  extremes: {
    minNetWorth: YearPoint | null;
    minLiquidNetWorth: YearPoint | null;
    maxTaxes: YearPoint | null;
    maxSpending: YearPoint | null;
  };
}

export interface PhaseTotals {
  income: number;
  spending: number;
  taxes: number;
  shortfall: number;
}

export interface ProjectionPhase {
  label: string;
  fromYear: number;
  toYear: number;
  fromAge: number | null;
  toAge: number | null;
  yearCount: number;
  totals: PhaseTotals;
  averages: { income: number; spending: number; taxes: number };
  shortfallYearCount: number;
  endingNetWorth: number | null;
  endingLiquidNetWorth: number | null;
}

type Row = Record<string, unknown>;

const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const rowYear = (row: Row): number | null => finite(row.year);

const rowPoint = (row: Row, amount: number | null): YearPoint | null => {
  const year = rowYear(row);
  if (year === null || amount === null) return null;
  return {
    year,
    age: finite(row.age),
    spouseAge: finite(row.spouseAge),
    amount,
  };
};

const isRow = (row: unknown): row is Row => row !== null && typeof row === "object" && !Array.isArray(row);

/** The object rows, without a leading starting-balance row (a first row whose
 * year repeats the next row's year). */
function projectedRows(rows: unknown[]): Row[] {
  const yearRows = rows.filter(isRow);
  if (yearRows.length >= 2) {
    const first = rowYear(yearRows[0]);
    if (first !== null && first === rowYear(yearRows[1])) return yearRows.slice(1);
  }
  return yearRows;
}

function sumField(rows: Row[], field: string): number {
  let total = 0;
  for (const row of rows) {
    const value = finite(row[field]);
    if (value !== null) total += value;
  }
  return total;
}

function shortfallOf(row: Row): number | null {
  const value = finite(row.shortfall);
  return value !== null && value > 0 ? value : null;
}

export function computeRollups(rows: unknown[]): ProjectionRollups {
  const yearRows = projectedRows(rows);
  const years = yearRows.map(rowYear).filter((year): year is number => year !== null);
  const shortfall = { count: 0, first: null as YearPoint | null, worst: null as YearPoint | null };
  const extremes = {
    minNetWorth: null as YearPoint | null,
    minLiquidNetWorth: null as YearPoint | null,
    maxTaxes: null as YearPoint | null,
    maxSpending: null as YearPoint | null,
  };
  const extreme = (key: "minNetWorth" | "minLiquidNetWorth" | "maxTaxes" | "maxSpending", row: Row, field: string, pick: (a: number, b: number) => boolean) => {
    const value = finite(row[field]);
    if (value === null) return;
    const point = rowPoint(row, value);
    if (point === null) return;
    const current = extremes[key];
    if (current === null || pick(value, current.amount)) extremes[key] = point;
  };

  for (const row of yearRows) {
    const amount = shortfallOf(row);
    if (amount !== null) {
      shortfall.count += 1;
      const point = rowPoint(row, amount);
      if (point !== null) {
        if (shortfall.first === null) shortfall.first = point;
        if (shortfall.worst === null || amount > shortfall.worst.amount) shortfall.worst = point;
      }
    }
    extreme("minNetWorth", row, "netWorth", (a, b) => a < b);
    extreme("minLiquidNetWorth", row, "liquidNetWorth", (a, b) => a < b);
    extreme("maxTaxes", row, "taxes", (a, b) => a > b);
    extreme("maxSpending", row, "spending", (a, b) => a > b);
  }

  return {
    yearCount: yearRows.length,
    firstYear: years.length > 0 ? years[0] : null,
    lastYear: years.length > 0 ? years[years.length - 1] : null,
    totals: {
      income: sumField(yearRows, "income"),
      spending: sumField(yearRows, "spending"),
      taxes: sumField(yearRows, "taxes"),
      shortfall: sumField(yearRows, "shortfall"),
    },
    shortfallYears: shortfall,
    extremes,
  };
}

interface Boundary {
  year: number;
  label: string;
}

/** Critical, non-end milestones strictly inside the plan's year span, grouped
 * by year and sorted ascending. */
export function phaseBoundaries(milestones: unknown[], rows: Row[]): Boundary[] {
  const years = rows.map(rowYear).filter((year): year is number => year !== null);
  if (years.length === 0) return [];
  const firstYear = Math.min(...years);
  const lastYear = Math.max(...years);
  const byYear = new Map<number, string[]>();
  for (const entry of milestones) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
    const milestone = entry as Row;
    if (milestone.critical !== true || milestone.end === true) continue;
    const year = finite(milestone.year);
    if (year === null || !(firstYear < year && year <= lastYear)) continue;
    const name = typeof milestone.name === "string" && milestone.name.trim() ? milestone.name.trim() : "(unnamed milestone)";
    const names = byYear.get(year) ?? [];
    if (!names.includes(name)) names.push(name);
    byYear.set(year, names);
  }
  return [...byYear.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([year, names]) => ({ year, label: names.join(" / ") }));
}

function summarizePhase(label: string, rows: Row[]): ProjectionPhase | null {
  const years = rows.map(rowYear).filter((year): year is number => year !== null);
  if (rows.length === 0 || years.length === 0) return null;
  const first = rows[0];
  const last = rows[rows.length - 1];
  const totals: PhaseTotals = {
    income: sumField(rows, "income"),
    spending: sumField(rows, "spending"),
    taxes: sumField(rows, "taxes"),
    shortfall: sumField(rows, "shortfall"),
  };
  const yearCount = rows.length;
  return {
    label,
    fromYear: Math.min(...years),
    toYear: Math.max(...years),
    fromAge: finite(first.age),
    toAge: finite(last.age),
    yearCount,
    totals,
    averages: {
      income: totals.income / yearCount,
      spending: totals.spending / yearCount,
      taxes: totals.taxes / yearCount,
    },
    shortfallYearCount: rows.filter((row) => shortfallOf(row) !== null).length,
    endingNetWorth: finite(last.netWorth),
    endingLiquidNetWorth: finite(last.liquidNetWorth),
  };
}

export interface PhaseLabelOptions {
  /** The plan's first year, when known. A window that starts later is labeled
   * with its actual first year instead of "Start". */
  planStartYear?: number | null;
  /** The plan's last year, when known. A window that ends earlier is labeled
   * with its actual last year instead of "End of Plan". */
  planEndYear?: number | null;
}

export function computePhases(
  rows: unknown[],
  milestones: unknown[],
  options: PhaseLabelOptions = {},
): ProjectionPhase[] {
  const yearRows = projectedRows(rows);
  const boundaries = phaseBoundaries(milestones, yearRows);
  const windowYears = yearRows.map(rowYear).filter((year): year is number => year !== null);
  const windowStart = windowYears.length > 0 ? Math.min(...windowYears) : null;
  const windowEnd = windowYears.length > 0 ? Math.max(...windowYears) : null;
  const planStart = finite(options.planStartYear);
  const planEnd = finite(options.planEndYear);
  if (windowStart === null || windowEnd === null) return [];
  // Rows may run past the end-of-plan year, so only a window that starts
  // after the plan's first year or stops before its last year is partial.
  const startsLate = planStart !== null && windowStart > planStart;
  const endsEarly = planEnd !== null && windowEnd < planEnd;
  const partialWindow = startsLate || endsEarly;

  if (boundaries.length === 0) {
    const label = partialWindow ? `${windowStart} to ${windowEnd}` : "Full Plan";
    const phase = summarizePhase(label, yearRows);
    return phase ? [phase] : [];
  }
  const firstPrefix = startsLate ? String(windowStart) : "Start";
  const lastSuffix = endsEarly ? String(windowEnd) : "End of Plan";
  const ranges: { label: string; from: number; to: number }[] = [];
  const labels = boundaries.map((boundary) => boundary.label);
  ranges.push({ label: `${firstPrefix} to ${labels[0]}`, from: -Infinity, to: boundaries[0].year - 1 });
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    ranges.push({
      label: `${labels[i]} to ${labels[i + 1]}`,
      from: boundaries[i].year,
      to: boundaries[i + 1].year - 1,
    });
  }
  ranges.push({ label: `${labels[labels.length - 1]} to ${lastSuffix}`, from: boundaries[boundaries.length - 1].year, to: Infinity });

  const phases: ProjectionPhase[] = [];
  for (const range of ranges) {
    const slice = yearRows.filter((row) => {
      const year = rowYear(row);
      return year !== null && year >= range.from && year <= range.to;
    });
    const phase = summarizePhase(range.label, slice);
    if (phase) phases.push(phase);
  }
  return phases;
}
