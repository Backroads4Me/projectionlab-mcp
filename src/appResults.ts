import type { AppBusy, Bridge, WriteContext } from "./bridge.js";
import { ProjectionLabError } from "./errors.js";
import { log } from "./logger.js";
import { isSecretFieldName } from "./redact.js";
import type {
  AppMethod,
  ReadStoresResult,
  StorePathSegment,
  StoreReadEntry,
  StoreSelection,
} from "./types/wire.js";

export interface PlanRef {
  id: string;
  name: string;
}

export interface AppState {
  route: string;
  planScreen: boolean;
  chanceOfSuccessScreen: boolean;
  dialogOpen: boolean;
  comparing: boolean;
  whatIf: boolean;
  activePlan: PlanRef;
  projection: { present: boolean; revision: number | null; allFeatures: boolean | null };
  monteCarlo: {
    running: boolean;
    completedTrials: number | null;
    totalTrials: number;
    runRevision: number | null;
    dirty: boolean;
    rerunRequired: boolean;
    hasResults: boolean;
  };
}

export interface YearRef {
  year: number;
  age: number | null;
  spouseAge: number | null;
}

export interface ProjectionRead {
  plan: PlanRef;
  route: string;
  revision: number | null;
  allFeatures: boolean;
  dollars: "today" | "future";
  noInflation: boolean;
  outcome: { status: string | null } & Record<string, unknown>;
  start: YearRef | null;
  retirement: YearRef | null;
  endOfPlan: YearRef | null;
  netWorthAtRetirement: number | null;
  finalNetWorth: number | null;
  finalNetLegacy: number | null;
  years: Record<string, unknown>[];
  milestones: Record<string, unknown>[];
  compare: { referenceName: string | null; whatIf: boolean; type: string | null; years: unknown } | null;
}

export interface ChanceOfSuccessRead extends Record<string, unknown> {
  plan: PlanRef;
  route: string;
  running: boolean;
  completedTrials: number | null;
  totalTrials: number;
  runRevision: number | null;
  dirty: boolean;
  rerunRequired: boolean;
  hasResults?: boolean;
  gated: boolean;
  ran?: boolean;
  stale?: boolean;
  chanceOfSuccessPercent?: number;
  trials?: number;
  outcomes?: Record<string, number | null>;
  dollars?: "today" | "future" | null;
  percentiles?: Record<string, unknown>;
  milestones?: unknown[];
  runConfig?: Record<string, unknown>;
}

export interface OpenScreenResult {
  moved: boolean;
  route: string;
}

export interface StartMonteCarloResult {
  pressed: string;
  runRevisionBefore: number | null;
  plan: PlanRef;
  route: string;
}

export interface ProjectionReadOptions {
  fromYear?: number;
  toYear?: number;
  fields?: string[];
}

export interface ChanceOfSuccessReadOptions {
  metric?: string;
  percentiles?: string[];
  fromYear?: number;
  toYear?: number;
}

export interface AppBusyReader {
  hasStoreReads?: boolean;
  hasAppResults: boolean;
  callReadStores?(select: StoreSelection[]): Promise<ReadStoresResult>;
  callAppState(): Promise<unknown>;
}

const TABLE_METRICS = ["netWorth", "liquidNetWorth", "income", "spending", "taxes"] as const;
const DEFAULT_PERCENTILES = ["Top 10%", "Top 25%", "Median", "Bottom 25%", "Bottom 10%"] as const;
const OUTCOME_FLAGS = [
  "succeeded",
  "failed",
  "failedEarly",
  "failedMid",
  "failedLate",
  "almostFailed",
  "comfortable",
  "largeSurplus",
  "unknown",
] as const;
const BASE_ROW_KEYS = new Set([
  "year",
  "age",
  "spouseAge",
  "netWorth",
  "liquidNetWorth",
  "income",
  "spending",
  "taxes",
  "shortfall",
]);
const DISALLOWED_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);
/** Segments src/storeReader.js refuses, which would fail the whole selection. */
const pageRefusesSegment = (segment: string): boolean =>
  DISALLOWED_SEGMENTS.has(segment) || isSecretFieldName(segment);

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const numberOrNull = (value: unknown): number | null => (isNumber(value) ? value : null);
const isPlanScreen = (path: string): boolean =>
  path === "/plan" || (path.startsWith("/plan/") && !path.startsWith("/plan/settings"));
const isChanceOfSuccessScreen = (path: string): boolean =>
  path === "/chance-of-success" || path.startsWith("/chance-of-success/");

function unavailable(what: string): ProjectionLabError {
  return new ProjectionLabError(
    "APP_RESULTS_UNAVAILABLE",
    `Projection results are not readable in this ProjectionLab version (${what}).`,
    "This ProjectionLab release stores its results differently from the one this server knows. " +
      "Ask the user to look at the result in ProjectionLab; an update to projectionlab-mcp may read it.",
  );
}

function runUnavailable(): ProjectionLabError {
  return new ProjectionLabError(
    "RUN_UNAVAILABLE",
    "ProjectionLab has no projection for the active plan yet.",
    "Ask the user to check the ProjectionLab screen: it may still be loading, or the plan may need attention before it runs.",
  );
}

function outdatedResultsError(): ProjectionLabError {
  return new ProjectionLabError(
    "EXECUTOR_OUTDATED",
    "This bridge cannot read ProjectionLab's results",
    "Results need the MCP Bridge for ProjectionLab extension or the console snippet.",
  );
}

function useStoreReads(bridge: Bridge): boolean {
  if (typeof bridge.readStores !== "function") return false;
  return typeof bridge.supportsStoreReads === "function" ? bridge.supportsStoreReads() : true;
}

async function legacyApp<T>(bridge: Bridge, method: AppMethod, options?: Record<string, unknown>): Promise<T> {
  if (!bridge.appRequest) throw outdatedResultsError();
  return (await bridge.appRequest(method, options)) as T;
}

function checkStoreErrors(res: ReadStoresResult, select: StoreSelection[]): void {
  for (const sel of select) {
    const entry = res.values?.[sel.id];
    if (!entry) throw unavailable(`missing response for ${sel.id}`);
    if (!entry.ok) {
      if (entry.reason === "no-store") throw unavailable(`no ${sel.store} store`);
      if (entry.reason === "too-large") throw unavailable(`${sel.id} exceeded the 4 MB transfer budget`);
      if (entry.reason === "not-allowed") throw unavailable(`disallowed path for ${sel.id}`);
    }
  }
}

function entryValue(res: ReadStoresResult, id: string): unknown {
  const entry = res.values?.[id];
  return entry?.ok ? entry.value : undefined;
}

function entryPresent(entry: StoreReadEntry | undefined): boolean {
  return Boolean(entry && (entry.ok || entry.reason === "gated"));
}

/**
 * Compare and What If from the compare store. ProjectionLab 5.0.0 defines
 * `isComparing` as `!!(...)`, so a value that is not a boolean means a store
 * this reader cannot parse, never "Compare off". `isWhatIf` is `active`
 * and-ed with a check of the comparison type, which need not be a boolean when
 * `active` is unset, so only `true` counts.
 */
function compareFlags(res: ReadStoresResult): { comparing: boolean; whatIf: boolean } {
  const isComparing = entryValue(res, "isComparing");
  if (typeof isComparing !== "boolean") throw unavailable("compare state");
  return {
    comparing: isComparing || entryValue(res, "cmpActive") === true,
    whatIf: entryValue(res, "isWhatIf") === true,
  };
}

const APP_STATE_SELECTIONS: StoreSelection[] = [
  { id: "planId", store: "plan", path: ["plan", "id"] },
  { id: "planName", store: "plan", path: ["plan", "name"] },
  { id: "simRev", store: "plan", path: ["simulationRunRevision"] },
  { id: "simMeta", store: "plan", path: ["simulationRun", "_meta"] },
  { id: "simOutcome", store: "plan", path: ["simulationRun", "outcome"] },
  { id: "simFirstYear", store: "plan", path: ["simulationRun", "data", 0, "calendarYear"] },
  { id: "isComparing", store: "compare", path: ["isComparing"] },
  { id: "isWhatIf", store: "compare", path: ["isWhatIf"] },
  { id: "cmpActive", store: "compare", path: ["compare", "active"] },
  { id: "mcRunRev", store: "monte-carlo", path: ["montecarlo", "runRevision"] },
  { id: "mcDirty", store: "monte-carlo", path: ["montecarlo", "dirty"] },
  { id: "mcRerun", store: "monte-carlo", path: ["montecarlo", "rerunRequired"] },
  { id: "mcTrialLen", store: "monte-carlo", path: ["montecarlo", "trialResults", "length"] },
  { id: "wRunning", store: "worker", path: ["monteCarloState", "running"] },
  { id: "wCompleted", store: "worker", path: ["monteCarloState", "completedTrialCount"] },
  { id: "wTotal", store: "worker", path: ["monteCarloState", "totalTrialCount"] },
  { id: "wStats", store: "worker", path: ["monteCarloState", "stats"] },
];

const APP_BUSY_SELECTIONS: StoreSelection[] = [
  { id: "planId", store: "plan", path: ["plan", "id"] },
  { id: "simRev", store: "plan", path: ["simulationRunRevision"] },
  { id: "isComparing", store: "compare", path: ["isComparing"] },
  { id: "isWhatIf", store: "compare", path: ["isWhatIf"] },
  { id: "cmpActive", store: "compare", path: ["compare", "active"] },
  { id: "mcRunRev", store: "monte-carlo", path: ["montecarlo", "runRevision"] },
];

function parseMonteCarloStatus(res: ReadStoresResult): AppState["monteCarlo"] {
  const mcRunRev = res.values.mcRunRev;
  const mcDirty = res.values.mcDirty;
  const mcRerun = res.values.mcRerun;
  const mcTrialLen = res.values.mcTrialLen;
  if (
    !entryPresent(mcRunRev) &&
    !entryPresent(mcDirty) &&
    !entryPresent(mcRerun) &&
    !entryPresent(mcTrialLen)
  ) {
    throw unavailable("Chance of Success stores");
  }
  const wRunning = res.values.wRunning;
  const wTotal = res.values.wTotal;
  const wStats = res.values.wStats;
  if (!wStats.ok && wStats.reason !== "gated") throw unavailable("Chance of Success stores");
  if (wStats.ok && !isObject(wStats.value)) throw unavailable("Chance of Success stores");
  if (!wRunning.ok || typeof wRunning.value !== "boolean" || !wTotal.ok || !isNumber(wTotal.value)) {
    throw unavailable("Chance of Success run state");
  }
  const stats = wStats.ok && isObject(wStats.value) ? wStats.value : null;
  const wCompleted = entryValue(res, "wCompleted");
  const finished =
    stats && isNumber(stats.succeeded) && isNumber(stats.failed)
      ? stats.succeeded + stats.failed
      : numberOrNull(wCompleted) ?? 0;
  return {
    running: wRunning.value,
    completedTrials: wRunning.value ? numberOrNull(wCompleted) ?? finished : finished,
    totalTrials: wTotal.value,
    runRevision: numberOrNull(entryValue(res, "mcRunRev")),
    dirty: entryValue(res, "mcDirty") === true,
    rerunRequired: entryValue(res, "mcRerun") === true,
    hasResults: isNumber(entryValue(res, "mcTrialLen")) && (entryValue(res, "mcTrialLen") as number) > 0,
  };
}

export function appStateFromStores(res: ReadStoresResult): AppState {
  checkStoreErrors(res, APP_STATE_SELECTIONS);
  if (typeof res.route !== "string") throw unavailable("no current route");
  const planId = entryValue(res, "planId");
  if (typeof planId !== "string") throw unavailable("no active plan");
  const planName = entryValue(res, "planName");
  const simPresent =
    entryPresent(res.values.simMeta) ||
    entryPresent(res.values.simOutcome) ||
    entryPresent(res.values.simFirstYear);
  const { comparing, whatIf } = compareFlags(res);
  return {
    route: res.route,
    planScreen: isPlanScreen(res.route),
    chanceOfSuccessScreen: isChanceOfSuccessScreen(res.route),
    dialogOpen: res.dialogOpen === true,
    comparing,
    whatIf,
    activePlan: { id: planId, name: typeof planName === "string" ? planName : "" },
    projection: {
      present: simPresent,
      revision: numberOrNull(entryValue(res, "simRev")),
      allFeatures: typeof res.allFeatures === "boolean" ? res.allFeatures : null,
    },
    monteCarlo: parseMonteCarloStatus(res),
  };
}

interface RowSummary {
  calendarYear: number;
  yearIndex: number;
  yearXVal: number | null;
  age: number | null;
  spouseAge: number | null;
  shortfall: number | null;
  metrics: Record<(typeof TABLE_METRICS)[number], number | null>;
  tuple: unknown[];
}

type FieldPlan =
  | { kind: "skip" }
  | { kind: "null"; field: string }
  | { kind: "simple"; field: string; summaryTotalIdx: number; rowFieldIdx: number }
  | { kind: "dotted"; field: string; selector: string; catIdx: number; pathIdx: number };

function buildFieldSubpaths(fields: string[]): { subpaths: StorePathSegment[][]; plans: FieldPlan[] } {
  const subpaths: StorePathSegment[][] = [
    ["calendarYear"],
    ["yearIndex"],
    ["yearXVal"],
    ["age"],
    ["spouseAge"],
    ["shortfall"],
    ["summary", "netWorth", "total"],
    ["summary", "liquidNetWorth", "total"],
    ["summary", "income", "total"],
    ["summary", "spending", "total"],
    ["summary", "taxes", "total"],
  ];
  const indexByKey = new Map<string, number>();
  subpaths.forEach((path, idx) => indexByKey.set(JSON.stringify(path), idx));
  const add = (path: StorePathSegment[]): number => {
    const key = JSON.stringify(path);
    const existing = indexByKey.get(key);
    if (existing !== undefined) return existing;
    const idx = subpaths.length;
    subpaths.push(path);
    indexByKey.set(key, idx);
    return idx;
  };

  const plans: FieldPlan[] = [];
  for (const field of fields) {
    if (BASE_ROW_KEYS.has(field)) {
      plans.push({ kind: "skip" });
      continue;
    }
    const dot = field.indexOf(".");
    if (dot < 0) {
      if (field === "" || field === "summary" || pageRefusesSegment(field)) {
        plans.push({ kind: "null", field });
        continue;
      }
      plans.push({
        kind: "simple",
        field,
        summaryTotalIdx: add(["summary", field, "total"]),
        rowFieldIdx: add([field]),
      });
      continue;
    }
    const cat = field.slice(0, dot);
    const selector = field.slice(dot + 1);
    const parts = field.split(".");
    if (
      dot === 0 ||
      pageRefusesSegment(cat) ||
      parts.some((part) => part === "" || part === "summary" || DISALLOWED_SEGMENTS.has(part))
    ) {
      plans.push({ kind: "null", field });
      continue;
    }
    // The selector filters category items on the server; only the direct-path
    // fallback sends it to the page, which refuses the whole selection for a
    // secret-named segment, so that fallback reads as null instead.
    plans.push({
      kind: "dotted",
      field,
      selector,
      catIdx: add(["summary", cat]),
      pathIdx: parts.some(pageRefusesSegment) ? -1 : add(parts),
    });
  }
  return { subpaths, plans };
}

function parseRowTuples(raw: unknown): RowSummary[] {
  if (!Array.isArray(raw) || raw.length === 0) throw unavailable("projection has no yearly data");
  const rows: RowSummary[] = [];
  for (const tuple of raw) {
    if (!Array.isArray(tuple) || !isNumber(tuple[0]) || !isNumber(tuple[1])) {
      throw unavailable("projection rows");
    }
    rows.push({
      calendarYear: tuple[0],
      yearIndex: tuple[1],
      yearXVal: numberOrNull(tuple[2]),
      age: numberOrNull(tuple[3]),
      spouseAge: numberOrNull(tuple[4]),
      shortfall: numberOrNull(tuple[5]),
      metrics: {
        netWorth: numberOrNull(tuple[6]),
        liquidNetWorth: numberOrNull(tuple[7]),
        income: numberOrNull(tuple[8]),
        spending: numberOrNull(tuple[9]),
        taxes: numberOrNull(tuple[10]),
      },
      tuple,
    });
  }
  return rows;
}

function rowAt(rows: RowSummary[], x: unknown): RowSummary | null {
  if (!isNumber(x)) return null;
  return (
    rows.find((row) => row.yearXVal !== null && Math.abs(row.yearXVal - x) < 1e-6) ??
    rows.find((row) => row.yearIndex === Math.floor(x)) ??
    null
  );
}

function yearOf(row: RowSummary | null): YearRef | null {
  return row ? { year: row.calendarYear, age: row.age, spouseAge: row.spouseAge } : null;
}

function categoryItems(category: Record<string, unknown>): Record<string, unknown>[] {
  const items: Record<string, unknown>[] = [];
  const visit = (node: unknown) => {
    if (!isObject(node)) return;
    if (Array.isArray(node.events)) {
      for (const event of node.events) if (isObject(event)) items.push(event);
    }
    if (isObject(node.sections)) {
      for (const section of Object.values(node.sections)) visit(section);
    }
  };
  visit(category);
  return items;
}

function evalFieldPlan(tuple: unknown[], plan: FieldPlan): unknown {
  if (plan.kind === "null") return null;
  if (plan.kind === "simple") {
    if (isNumber(tuple[plan.summaryTotalIdx])) return tuple[plan.summaryTotalIdx];
    const direct = tuple[plan.rowFieldIdx];
    return direct === undefined ? null : direct;
  }
  if (plan.kind === "dotted") {
    const cat = tuple[plan.catIdx];
    if (isObject(cat)) {
      return categoryItems(cat)
        .filter(
          (item) =>
            plan.selector === "*" ||
            item.id === plan.selector ||
            (typeof item.id === "string" && item.id.startsWith(`${plan.selector}:`)) ||
            item.type === plan.selector,
        )
        .map((item) => ({
          id: typeof item.id === "string" ? item.id : null,
          name: typeof item.name === "string" ? item.name : null,
          type: typeof item.type === "string" ? item.type : null,
          section: typeof item.section === "string" ? item.section : null,
          amount: numberOrNull(item.amount),
        }));
    }
    const direct = plan.pathIdx < 0 ? undefined : tuple[plan.pathIdx];
    return direct === undefined ? null : direct;
  }
  return null;
}

function yearTableFromRows(rows: RowSummary[], options: ProjectionReadOptions, plans: FieldPlan[]): Record<string, unknown>[] {
  if (rows[0].metrics.netWorth === null) throw unavailable("projection net worth");
  const from = isNumber(options.fromYear) ? options.fromYear : -Infinity;
  const to = isNumber(options.toYear) ? options.toYear : Infinity;
  return rows
    .filter((row) => row.calendarYear >= from && row.calendarYear <= to)
    .map((row) => {
      const out: Record<string, unknown> = {
        year: row.calendarYear,
        age: row.age,
        spouseAge: row.spouseAge,
      };
      for (const key of TABLE_METRICS) out[key] = row.metrics[key];
      out.shortfall = row.shortfall;
      for (const plan of plans) {
        if (plan.kind === "skip" || plan.field in out) continue;
        out[plan.field] = evalFieldPlan(row.tuple, plan);
      }
      return out;
    });
}

export async function readAppState(bridge: Bridge): Promise<AppState> {
  if (useStoreReads(bridge)) {
    const res = await bridge.readStores!(APP_STATE_SELECTIONS);
    return appStateFromStores(res);
  }
  return legacyApp<AppState>(bridge, "appState");
}

const COMPARISON_IDS = new Set(["cmpType", "cmpRefName", "cmpRows"]);

export function projectionFromStores(
  res: ReadStoresResult,
  select: StoreSelection[],
  options: ProjectionReadOptions,
  plans: FieldPlan[],
): ProjectionRead {
  // The comparison's selections are checked only while comparing, so an
  // oversized comparison left behind after Compare ends cannot fail the read.
  checkStoreErrors(res, select.filter((sel) => !COMPARISON_IDS.has(sel.id)));
  if (typeof res.route !== "string") throw unavailable("no current route");
  const planId = entryValue(res, "planId");
  if (typeof planId !== "string") throw unavailable("no active plan");
  const planName = entryValue(res, "planName");
  const plan: PlanRef = { id: planId, name: typeof planName === "string" ? planName : "" };
  const revision = numberOrNull(entryValue(res, "simRev"));
  const simPresent =
    entryPresent(res.values.simMeta) ||
    entryPresent(res.values.simOutcome) ||
    entryPresent(res.values.simRows);
  if (!simPresent) throw runUnavailable();
  if (res.allFeatures === null) throw unavailable("the account's features");
  if (res.allFeatures === false) {
    return {
      plan,
      route: res.route,
      revision,
      allFeatures: false,
      dollars: "today",
      noInflation: false,
      outcome: { status: null },
      start: null,
      retirement: null,
      endOfPlan: null,
      netWorthAtRetirement: null,
      finalNetWorth: null,
      finalNetLegacy: null,
      years: [],
      milestones: [],
      compare: null,
    };
  }

  const meta = entryValue(res, "simMeta");
  if (!isObject(meta)) throw unavailable("projection metadata");
  const rows = parseRowTuples(entryValue(res, "simRows"));
  const showFutureDollars = entryValue(res, "showFutureDollars");
  if (typeof showFutureDollars !== "boolean") throw unavailable("the plan's dollars setting");
  const cumulative = entryValue(res, "simInflation");
  const rawOutcome = entryValue(res, "simOutcome");
  const outcome = isObject(rawOutcome) ? rawOutcome : {};
  const flags: Record<string, boolean> = {};
  for (const flag of OUTCOME_FLAGS) flags[flag] = outcome[flag] === true;
  const rawEvents = entryValue(res, "simEvents");
  const events = Array.isArray(rawEvents) ? rawEvents : [];

  const { comparing, whatIf } = compareFlags(res);
  if (comparing) checkStoreErrors(res, select.filter((sel) => COMPARISON_IDS.has(sel.id)));
  const rawCmpType = entryValue(res, "cmpType");
  const cmpType = typeof rawCmpType === "string" ? rawCmpType : null;
  const rawCmpRefName = entryValue(res, "cmpRefName");
  const cmpRefName = typeof rawCmpRefName === "string" ? rawCmpRefName : null;

  let comparison: ProjectionRead["compare"] = null;
  if (comparing) {
    const rawCmpRows = entryValue(res, "cmpRows");
    let cmpYears: Record<string, unknown>[] | null = null;
    if (Array.isArray(rawCmpRows) && rawCmpRows.length > 0) {
      cmpYears = yearTableFromRows(parseRowTuples(rawCmpRows), options, plans);
    }
    comparison = {
      referenceName: cmpRefName,
      whatIf,
      type: cmpType,
      years: cmpYears,
    };
  }

  return {
    plan,
    route: res.route,
    revision,
    allFeatures: true,
    dollars: showFutureDollars ? "future" : "today",
    noInflation:
      Array.isArray(cumulative) && cumulative.length > 0 && cumulative.every((value) => value === 1),
    outcome: { status: typeof outcome.status === "string" ? outcome.status : null, ...flags },
    start: yearOf(rows[0]),
    retirement: yearOf(rowAt(rows, meta.retirementYearXVal)),
    endOfPlan: yearOf(rows.find((row) => row.yearIndex === meta.endOfPlanYearIndex) ?? rows[rows.length - 1]),
    netWorthAtRetirement: numberOrNull(meta.netWorthAtRetirement),
    finalNetWorth: numberOrNull(meta.finalNetWorth),
    finalNetLegacy: numberOrNull(meta.finalNetLegacy),
    years: yearTableFromRows(rows, options, plans),
    milestones: events
      .filter((event): event is Record<string, unknown> => isObject(event) && typeof event.name === "string")
      .map((event) => ({
        name: event.name,
        ...yearOf(rowAt(rows, isNumber(event.yearXVal) ? event.yearXVal : event.yearIndex)),
        critical: event.critical === true,
        end: event.end === true,
      })),
    compare: comparison,
  };
}

export async function readProjection(
  bridge: Bridge,
  options: ProjectionReadOptions = {},
): Promise<ProjectionRead> {
  if (useStoreReads(bridge)) {
    const fields = Array.isArray(options.fields) ? options.fields.filter((f) => typeof f === "string") : [];
    const { subpaths, plans } = buildFieldSubpaths(fields);
    const select: StoreSelection[] = [
      { id: "planId", store: "plan", path: ["plan", "id"] },
      { id: "planName", store: "plan", path: ["plan", "name"] },
      { id: "showFutureDollars", store: "plan", path: ["plan", "variables", "showFutureDollars"] },
      { id: "simRev", store: "plan", path: ["simulationRunRevision"] },
      { id: "simMeta", store: "plan", path: ["simulationRun", "_meta"] },
      { id: "simOutcome", store: "plan", path: ["simulationRun", "outcome"] },
      { id: "simEvents", store: "plan", path: ["simulationRun", "notableEvents"] },
      { id: "simInflation", store: "plan", path: ["simulationRun", "_inflation", "cumulative"] },
      { id: "simRows", store: "plan", path: ["simulationRun", "data"], each: subpaths },
      { id: "isComparing", store: "compare", path: ["isComparing"] },
      { id: "isWhatIf", store: "compare", path: ["isWhatIf"] },
      { id: "cmpActive", store: "compare", path: ["compare", "active"] },
      { id: "cmpType", store: "compare", path: ["compare", "type"] },
      { id: "cmpRefName", store: "compare", path: ["compare", "referenceName"] },
      { id: "cmpRows", store: "compare", path: ["compare", "simulationRun", "data"], each: subpaths },
    ];
    const res = await bridge.readStores!(select);
    return projectionFromStores(res, select, options, plans);
  }
  return legacyApp<ProjectionRead>(bridge, "getProjection", options as Record<string, unknown>);
}

const MONTE_CARLO_SELECTIONS: StoreSelection[] = [
  { id: "planId", store: "plan", path: ["plan", "id"] },
  { id: "planName", store: "plan", path: ["plan", "name"] },
  { id: "showFutureDollars", store: "plan", path: ["plan", "variables", "showFutureDollars"] },
  { id: "simMeta", store: "plan", path: ["simulationRun", "_meta"] },
  {
    id: "simRows",
    store: "plan",
    path: ["simulationRun", "data"],
    each: [["calendarYear"], ["yearIndex"], ["yearXVal"], ["age"], ["spouseAge"]],
  },
  { id: "mcRunRev", store: "monte-carlo", path: ["montecarlo", "runRevision"] },
  { id: "mcDirty", store: "monte-carlo", path: ["montecarlo", "dirty"] },
  { id: "mcRerun", store: "monte-carlo", path: ["montecarlo", "rerunRequired"] },
  { id: "mcTrialLen", store: "monte-carlo", path: ["montecarlo", "trialResults", "length"] },
  { id: "mcPlots", store: "monte-carlo", path: ["montecarlo", "percentilePlots"] },
  { id: "mcMilestones", store: "monte-carlo", path: ["montecarlo", "milestoneTable"] },
  { id: "mcConfig", store: "monte-carlo", path: ["montecarlo", "lastRunConfig"] },
  { id: "wRunning", store: "worker", path: ["monteCarloState", "running"] },
  { id: "wCompleted", store: "worker", path: ["monteCarloState", "completedTrialCount"] },
  { id: "wTotal", store: "worker", path: ["monteCarloState", "totalTrialCount"] },
  { id: "wStats", store: "worker", path: ["monteCarloState", "stats"] },
];

const MONTE_CARLO_RESULT_IDS = new Set([
  "showFutureDollars",
  "simMeta",
  "simRows",
  "mcPlots",
  "mcMilestones",
  "mcConfig",
]);

function parseMonteCarloRows(raw: unknown): RowSummary[] {
  if (!Array.isArray(raw) || raw.length === 0) throw unavailable("projection has no yearly data");
  const rows: RowSummary[] = [];
  for (const tuple of raw) {
    if (!Array.isArray(tuple) || !isNumber(tuple[0]) || !isNumber(tuple[1])) {
      throw unavailable("projection rows");
    }
    rows.push({
      calendarYear: tuple[0],
      yearIndex: tuple[1],
      yearXVal: numberOrNull(tuple[2]),
      age: numberOrNull(tuple[3]),
      spouseAge: numberOrNull(tuple[4]),
      shortfall: null,
      metrics: { netWorth: null, liquidNetWorth: null, income: null, spending: null, taxes: null },
      tuple,
    });
  }
  return rows;
}

export function chanceOfSuccessFromStores(
  res: ReadStoresResult,
  options: ChanceOfSuccessReadOptions,
): ChanceOfSuccessRead {
  // Results are checked only once the status says there are results to read,
  // so a run in progress or a gated account still reports its status.
  checkStoreErrors(res, MONTE_CARLO_SELECTIONS.filter((sel) => !MONTE_CARLO_RESULT_IDS.has(sel.id)));
  if (typeof res.route !== "string") throw unavailable("no current route");
  const planId = entryValue(res, "planId");
  if (typeof planId !== "string") throw unavailable("no active plan");
  const planName = entryValue(res, "planName");
  const plan: PlanRef = { id: planId, name: typeof planName === "string" ? planName : "" };
  const status = parseMonteCarloStatus(res);
  const base = { plan, route: res.route, ...status };
  if (res.allFeatures === null) throw unavailable("the account's features");
  if (!res.allFeatures) return { ...base, gated: true };
  if (status.running) return { ...base, gated: false, ran: status.hasResults };
  if (!status.hasResults) return { ...base, gated: false, ran: false };
  checkStoreErrors(res, MONTE_CARLO_SELECTIONS.filter((sel) => MONTE_CARLO_RESULT_IDS.has(sel.id)));

  const rows = parseMonteCarloRows(entryValue(res, "simRows"));
  const meta = entryValue(res, "simMeta");
  const showFutureDollars = entryValue(res, "showFutureDollars");
  const stats = entryValue(res, "wStats");
  if (!isObject(stats) || !isNumber(stats.succeeded) || !isNumber(stats.failed) || stats.succeeded + stats.failed === 0) {
    throw unavailable("Chance of Success counts");
  }
  const plots = entryValue(res, "mcPlots");
  const table = entryValue(res, "mcMilestones");
  if (!isObject(plots) || !isObject(table)) throw unavailable("Chance of Success results");

  const outcomes: Record<string, number | null> = {};
  for (const flag of OUTCOME_FLAGS) outcomes[flag] = numberOrNull(stats[flag]);

  const ranged = isNumber(options.fromYear) || isNumber(options.toYear);
  const from = isNumber(options.fromYear) ? options.fromYear : -Infinity;
  const to = isNumber(options.toYear) ? options.toYear : Infinity;
  const metaObj = isObject(meta) ? meta : undefined;
  const retirementRow = rowAt(rows, metaObj?.retirementYearXVal);
  // ProjectionLab's first row is the starting-balance snapshot when it shares
  // its calendar year with the next row. Every percentile is equal there, so
  // the bands leave it out and begin with the first projected year.
  const startRow = rows.length > 1 && rows[0].calendarYear === rows[1].calendarYear ? rows[0] : null;
  const firstRow = startRow ? rows[1] : rows[0];
  const endRow = rows.find((row) => row.yearIndex === metaObj?.endOfPlanYearIndex) ?? rows[rows.length - 1];
  const wanted = (row: RowSummary): boolean =>
    row !== startRow &&
    (ranged
      ? row.calendarYear >= from && row.calendarYear <= to
      : row === firstRow || row === retirementRow || row === endRow || row.yearIndex % 10 === 0);

  const labels =
    Array.isArray(options.percentiles) && options.percentiles.length > 0
      ? options.percentiles
      : [...DEFAULT_PERCENTILES];
  const metricKeys = typeof options.metric === "string" ? [options.metric] : Object.keys(plots);
  const percentiles: Record<string, { year: number; age: number | null; spouseAge: number | null; values: Record<string, number | null> }[]> = {};
  for (const key of metricKeys) {
    const plot = plots[key];
    if (!isObject(plot) || !Array.isArray(plot.datasets)) {
      if (typeof options.metric === "string") {
        throw new ProjectionLabError(
          "APP_RESULTS_UNAVAILABLE",
          `ProjectionLab's Chance of Success results have no "${key}" chart. Charts: ${Object.keys(plots).join(", ")}.`,
          "Pass one of the listed chart metric keys, or omit metric for all charts.",
        );
      }
      throw unavailable(`percentile chart ${key}`);
    }
    const byYear = new Map<RowSummary, { year: number; age: number | null; spouseAge: number | null; values: Record<string, number | null> }>();
    for (const dataset of plot.datasets) {
      if (!isObject(dataset) || typeof dataset.label !== "string" || !Array.isArray(dataset.data)) {
        throw unavailable("percentile datasets");
      }
      if (!labels.includes(dataset.label)) continue;
      for (const point of dataset.data) {
        const pt = isObject(point) ? point : undefined;
        const row = rowAt(rows, pt?.x);
        if (!row || !wanted(row)) continue;
        let entry = byYear.get(row);
        if (!entry) {
          entry = { ...(yearOf(row) as YearRef), values: {} };
          byYear.set(row, entry);
        }
        entry.values[dataset.label] = pt?.inapplicable === true ? null : numberOrNull(pt?.y);
      }
    }
    percentiles[key] = [...byYear.values()].sort((a, b) => a.year - b.year);
  }

  if (!Array.isArray(table.headers) || !Array.isArray(table.items)) throw unavailable("milestone table");
  const columns = table.headers.filter(
    (header): header is { title: string; value: string } =>
      isObject(header) && typeof header.value === "string" && header.value.startsWith("%-"),
  );
  const milestones = table.items.map((item) => {
    if (!isObject(item)) throw unavailable("milestone rows");
    const years: Record<string, number | null> = {};
    for (const column of columns) {
      const row = rowAt(rows, item[column.value]);
      years[String(column.title)] = row ? row.calendarYear : null;
    }
    return {
      name: typeof item.name === "string" ? item.name : "",
      occurrenceRate: numberOrNull(item.completionRate),
      years,
    };
  });

  const config: Record<string, unknown> = {};
  const rawConfig = entryValue(res, "mcConfig");
  if (isObject(rawConfig)) {
    for (const [key, value] of Object.entries(rawConfig)) {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        config[key] = value;
      } else if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) {
        config[key] = [...value];
      }
    }
  }

  const totalTrials = stats.succeeded + stats.failed;
  const fraction = stats.succeeded / totalTrials;
  return {
    ...base,
    gated: false,
    ran: true,
    stale: status.dirty || status.rerunRequired,
    chanceOfSuccessPercent: Math.round(fraction * 100),
    trials: totalTrials,
    outcomes,
    dollars: typeof showFutureDollars === "boolean" ? (showFutureDollars ? "future" : "today") : null,
    percentiles,
    milestones,
    runConfig: config,
  };
}

export async function readChanceOfSuccess(
  bridge: Bridge,
  options: ChanceOfSuccessReadOptions = {},
): Promise<ChanceOfSuccessRead> {
  if (useStoreReads(bridge)) {
    const res = await bridge.readStores!(MONTE_CARLO_SELECTIONS);
    return chanceOfSuccessFromStores(res, options);
  }
  return legacyApp<ChanceOfSuccessRead>(bridge, "getMonteCarlo", options as Record<string, unknown>);
}

export async function openAppScreen(
  bridge: Bridge,
  screen: "plan" | "chanceOfSuccess",
): Promise<OpenScreenResult> {
  return legacyApp<OpenScreenResult>(bridge, "openScreen", { screen });
}

export async function startMonteCarloRun(bridge: Bridge): Promise<StartMonteCarloResult> {
  return legacyApp<StartMonteCarloResult>(bridge, "startMonteCarlo");
}

export function appBusyFromState(state: unknown): AppBusy {
  const s = state as {
    comparing?: unknown;
    whatIf?: unknown;
    activePlan?: { id?: unknown };
    projection?: { revision?: unknown };
    monteCarlo?: { runRevision?: unknown };
  };
  const planId = typeof s?.activePlan?.id === "string" ? s.activePlan.id : undefined;
  const revision = typeof s?.projection?.revision === "number" ? s.projection.revision : undefined;
  const runRevision = typeof s?.monteCarlo?.runRevision === "number" ? s.monteCarlo.runRevision : undefined;
  const context: WriteContext = {};
  if (planId !== undefined && revision !== undefined) context.projection = { planId, revision };
  if (runRevision !== undefined) context.chanceOfSuccessRunRevision = runRevision;
  return { comparing: s?.comparing === true, whatIf: s?.whatIf === true, context };
}

export function appBusyFromStores(res: ReadStoresResult): AppBusy {
  checkStoreErrors(
    res,
    APP_BUSY_SELECTIONS.filter((sel) => sel.store === "compare"),
  );
  const { comparing, whatIf } = compareFlags(res);
  const planId = entryValue(res, "planId");
  const revision = entryValue(res, "simRev");
  const runRevision = entryValue(res, "mcRunRev");
  const context: WriteContext = {};
  if (typeof planId === "string" && isNumber(revision)) context.projection = { planId, revision };
  if (isNumber(runRevision)) context.chanceOfSuccessRunRevision = runRevision;
  return { comparing, whatIf, context };
}

/**
 * Reads Compare, What If, and current revisions for the bridge write gate.
 * Fails open (returns null) when the executor lacks store reads or the stores
 * cannot be read.
 */
export async function readAppBusy(reader: AppBusyReader): Promise<AppBusy | null> {
  if (reader.hasStoreReads && reader.callReadStores) {
    try {
      return appBusyFromStores(await reader.callReadStores(APP_BUSY_SELECTIONS));
    } catch (err) {
      if (err instanceof ProjectionLabError && ["APP_RESULTS_UNAVAILABLE", "UNKNOWN"].includes(err.code)) {
        log.warn("extension", `Compare and What If check skipped: ${err.code}: ${err.message}`);
        return null;
      }
      throw err;
    }
  }
  if (!reader.hasAppResults) {
    log.debug("extension", "Compare and What If check skipped: the executor cannot read the app's stores");
    return null;
  }
  try {
    return appBusyFromState(await reader.callAppState());
  } catch (err) {
    if (err instanceof ProjectionLabError && ["APP_RESULTS_UNAVAILABLE", "UNKNOWN"].includes(err.code)) {
      log.warn("extension", `Compare and What If check skipped: ${err.code}: ${err.message}`);
      return null;
    }
    throw err;
  }
}
