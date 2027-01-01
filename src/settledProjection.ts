import { readAppState, readProjection, type PlanRef, type ProjectionRead, type ProjectionReadOptions } from "./appResults.js";
import type { Bridge } from "./bridge.js";
import { ProjectionLabError } from "./errors.js";

/** How often the server reads the page while it waits. Each read is its own
 * operation, so the clock runs in Node and a hidden tab's throttled timers
 * cannot stretch it. */
export const POLL_MS = 250;
/** A projection counts as settled once its revision has not changed for
 * this long (design 3.1: a run follows a write in about 0.14 s). */
const QUIET_MS = 1_500;
/** The longest wait for a projection run. */
const PROJECTION_WAIT_MS = 30_000;

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function requireActivePlan(active: PlanRef, planId: string | undefined): void {
  if (planId === undefined || planId === active.id) return;
  throw new ProjectionLabError(
    "PLAN_NOT_ACTIVE",
    `Plan ${planId} is not the active plan. ProjectionLab computes results only for the plan open in the app, ` +
      `which is "${active.name}" (${active.id}).`,
    "Ask the user whether to switch to that plan with projectionlab_select_plan (note: switching plans resets any unsaved " +
      "in-session Chance of Success results for the previous plan), or ask them to open it in ProjectionLab's sidebar and try again.",
  );
}

/**
 * Waits until the projection revision is past `after` (when given) and has
 * not changed for QUIET_MS, then reads it. A revision that changed between
 * the wait and the read restarts the wait.
 */
export async function settledProjection(
  bridge: Bridge,
  planId: string,
  after: number | undefined,
  options: ProjectionReadOptions,
): Promise<ProjectionRead> {
  const deadline = Date.now() + PROJECTION_WAIT_MS;
  let seen: number | null | undefined;
  let since = Date.now();
  let route = "";
  for (;;) {
    const state = await readAppState(bridge);
    route = state.route;
    requireActivePlan(state.activePlan, planId);
    const revision = state.projection.present ? state.projection.revision : null;
    if (revision !== seen) {
      seen = revision;
      since = Date.now();
    }
    const ready = revision !== null && (after === undefined || revision > after);
    if (ready && Date.now() - since >= QUIET_MS) {
      const read = await readProjection(bridge, options);
      if (read.revision === revision) return read;
      seen = read.revision;
      since = Date.now();
    }
    if (Date.now() >= deadline) break;
    await sleep(POLL_MS);
  }
  if (after !== undefined && seen === after) {
    throw new ProjectionLabError(
      "PROJECTION_TIMEOUT",
      `ProjectionLab has not re-run the projection since the write within ${PROJECTION_WAIT_MS / 1000} seconds. The user is on ${route}.`,
      "A change the projection does not depend on leaves it as it was: read it again without afterProjection.",
    );
  }
  throw new ProjectionLabError(
    "PROJECTION_TIMEOUT",
    `ProjectionLab did not finish a projection run within ${PROJECTION_WAIT_MS / 1000} seconds. The user is on ${route}.`,
    "Ask the user to check that the plan screen has loaded in ProjectionLab, then try again.",
  );
}
