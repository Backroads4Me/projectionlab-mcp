import type { AppBusy, Bridge, WriteContext } from "./bridge.js";
import { ProjectionLabError } from "./errors.js";
import { log } from "./logger.js";
import type { AppMethod } from "./types/wire.js";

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
  hasAppResults: boolean;
  callAppState(): Promise<unknown>;
}

function outdatedResultsError(): ProjectionLabError {
  return new ProjectionLabError(
    "EXECUTOR_OUTDATED",
    "This bridge cannot read ProjectionLab's results",
    "Results need the MCP Bridge for ProjectionLab extension or the console snippet.",
  );
}

async function legacyApp<T>(bridge: Bridge, method: AppMethod, options?: Record<string, unknown>): Promise<T> {
  if (!bridge.appRequest) throw outdatedResultsError();
  return (await bridge.appRequest(method, options)) as T;
}

export async function readAppState(bridge: Bridge): Promise<AppState> {
  return legacyApp<AppState>(bridge, "appState");
}

export async function readProjection(
  bridge: Bridge,
  options: ProjectionReadOptions = {},
): Promise<ProjectionRead> {
  return legacyApp<ProjectionRead>(bridge, "getProjection", options as Record<string, unknown>);
}

export async function readChanceOfSuccess(
  bridge: Bridge,
  options: ChanceOfSuccessReadOptions = {},
): Promise<ChanceOfSuccessRead> {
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

/**
 * Reads Compare, What If, and current revisions for the bridge write gate.
 * Fails open (returns null) when the executor lacks store reads or the stores
 * cannot be read.
 */
export async function readAppBusy(reader: AppBusyReader): Promise<AppBusy | null> {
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
