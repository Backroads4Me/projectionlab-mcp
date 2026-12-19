import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  openAppScreen,
  readAppState,
  readChanceOfSuccess,
  readProjection,
  startMonteCarloRun,
  type AppState,
  type ChanceOfSuccessRead,
  type PlanRef,
  type ProjectionRead,
  type ProjectionReadOptions,
  type YearRef,
} from "../appResults.js";
import type { Bridge } from "../bridge.js";
import { errorResult, ProjectionLabError } from "../errors.js";
import { toJson } from "../json.js";
import { computePhases, computeRollups } from "../projectionSummary.js";
import { redactSecrets } from "../redact.js";

/** How often the server reads the page while it waits. Each read is its own
 * operation, so the clock runs in Node and a hidden tab's throttled timers
 * cannot stretch it. */
const POLL_MS = 250;
/** A projection counts as settled once its revision has not changed for
 * this long (design 3.1: a run follows a write in about 0.14 s). */
const QUIET_MS = 1_500;
/** The longest wait for a projection run. */
const PROJECTION_WAIT_MS = 30_000;
/** How long the Chance of Success screen may take to show its Run button,
 * and a pressed Run to show as started. */
const RUN_START_WAIT_MS = 10_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function requireActivePlan(active: PlanRef, planId: string | undefined): void {
  if (planId === undefined || planId === active.id) return;
  throw new ProjectionLabError(
    "PLAN_NOT_ACTIVE",
    `Plan ${planId} is not the active plan. ProjectionLab computes results only for the plan open in the app, ` +
      `which is "${active.name}" (${active.id}).`,
    "Ask the user whether to switch to that plan with projectionlab_select_plan (note: switching plans resets any unsaved " +
      "in-session Chance of Success results for the previous plan), or ask them to open it in ProjectionLab's sidebar and try again.",
  );
}

const amount = (value: number | null): string =>
  value === null ? "not shown" : Math.round(value).toLocaleString("en-US");

function dollarsPhrase(dollars: "today" | "future" | null | undefined, noInflation = false): string {
  if (noInflation) return "the plan has no inflation, so today's and future dollars are the same";
  if (dollars === "today") return "in today's dollars, as the user's chart shows them";
  if (dollars === "future") return "in future dollars, as the user's chart shows them";
  return "in the units the user's chart shows";
}

const yearPhrase = (ref: YearRef | null): string =>
  ref ? `${ref.year}${ref.age === null ? "" : `, age ${ref.age}`}` : "year not shown";

function projectionSummary(read: ProjectionRead): string {
  const parts = [
    `ProjectionLab projects "${read.plan.name}"` +
      (read.outcome.status ? ` with the outcome "${read.outcome.status}".` : "."),
    `Net worth at retirement (${yearPhrase(read.retirement)}): ${amount(read.netWorthAtRetirement)}.`,
    `Net worth at the end of the plan (${yearPhrase(read.endOfPlan)}): ${amount(read.finalNetWorth)}.`,
    `Figures are ${dollarsPhrase(read.dollars, read.noInflation)}.`,
  ];
  if (read.compare) {
    parts.push(
      `Compare is on against "${read.compare.referenceName ?? "another plan"}"` +
        (read.compare.whatIf ? " (What If)" : "") +
        (read.compare.years ? "; its projection is in compare.years." : "; its projection is not readable yet."),
    );
  }
  parts.push(`The user is on ${read.route}.`);
  return parts.join(" ");
}

/**
 * Why a completed Chance of Success run is out of date, most specific first:
 * - "older-than-write": the run is no newer than the revision a confirmed
 *   write reported (`afterRunRevision`), so it predates the write.
 * - "older-than-run": the run is older than the revision a started run will
 *   have (`runRevision`), so that run has not completed.
 * - "rerun-required": ProjectionLab asks for a new run after a plan change.
 * - "page-dirty": ProjectionLab marks the shown results as out of date, as it
 *   does after a plan change and after a run that failed.
 * null when the run is current.
 */
/** The revision the next completed run will have: ProjectionLab adds 1 to `runRevision` per completed run. */
export function nextRunRevision(current: number | null): number | null {
  return current === null ? null : current + 1;
}

export type StaleReason = "older-than-write" | "older-than-run" | "rerun-required" | "page-dirty";

export function chanceOfSuccessStaleReason(
  read: { runRevision: number | null; dirty: boolean; rerunRequired: boolean },
  wait: { afterRunRevision?: number; runRevision?: number },
): StaleReason | null {
  const revision = read.runRevision;
  if (wait.afterRunRevision !== undefined && (revision === null || revision <= wait.afterRunRevision)) {
    return "older-than-write";
  }
  if (wait.runRevision !== undefined && (revision === null || revision < wait.runRevision)) return "older-than-run";
  if (read.rerunRequired) return "rerun-required";
  if (read.dirty) return "page-dirty";
  return null;
}

const STALE_PHRASES: Record<StaleReason, string> = {
  "older-than-write": "from a run that predates the plan change",
  "older-than-run": "from an earlier run than the one requested, which has not completed",
  "rerun-required": "from a run ProjectionLab marks as needing a re-run after a plan change",
  "page-dirty": "from a run ProjectionLab marks as out of date",
};

/**
 * The milestones to return, by year. ProjectionLab marks the plan's own
 * milestones and the events it treats as key (running out of money or of
 * liquidity, a sale the withdrawal strategy forces) as critical; the start
 * and end of each income, expense and asset event are not. A milestone with
 * no year sorts last, and one year keeps ProjectionLab's order.
 */
function milestoneList(
  milestones: Record<string, unknown>[],
  allEvents: boolean,
): { milestones: Record<string, unknown>[]; otherEvents: number } {
  const kept = allEvents ? milestones : milestones.filter((milestone) => milestone.critical === true);
  const yearOf = (milestone: Record<string, unknown>) =>
    typeof milestone.year === "number" ? milestone.year : Infinity;
  return {
    milestones: kept
      .map((milestone, index) => ({ milestone, index }))
      .sort((a, b) => yearOf(a.milestone) - yearOf(b.milestone) || a.index - b.index)
      .map(({ milestone }) => milestone),
    otherEvents: milestones.length - kept.length,
  };
}

/**
 * Waits until the projection revision is past `after` (when given) and has
 * not changed for QUIET_MS, then reads it. A revision that changed between
 * the wait and the read restarts the wait.
 */
async function settledProjection(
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

export function registerProjectionTools(server: McpServer, bridge: Bridge) {
  const planIdArg = z
    .string()
    .min(1)
    .optional()
    .describe("The plan to read. Must be the plan open in ProjectionLab; omit it to use that plan.");

  server.registerTool(
    "projectionlab_get_projection",
    {
      title: "Get Projection",
      description:
        "Reads ProjectionLab's own projection of the active plan from the user's ProjectionLab tab: " +
        "the outcome, retirement and end-of-plan net worth, a yearly table (net worth, liquid net worth, " +
        "income, spending, taxes, shortfall) and milestone years in order. ProjectionLab computes every figure; this " +
        "tool only reads them. Opens the plan overview when the user is not on a plan screen and leaves them " +
        "there (refused with APP_BUSY while a dialog is open). Waits for a settled run. After a confirmed plan " +
        "write, pass its `projection` result as `afterProjection` so the figures reflect the change. While " +
        "Compare is on, also returns the reference plan's projection. Figures are in the units the user's " +
        "chart shows (`dollars`). Relay `summary` as written and attribute every figure to ProjectionLab.",
      inputSchema: {
        planId: planIdArg,
        afterProjection: z
          .object({ planId: z.string(), revision: z.number().int() })
          .optional()
          .describe("The `projection` object a confirmed write returned; the tool waits for a newer run."),
        fromYear: z.number().int().optional().describe("First calendar year in the yearly table."),
        toYear: z.number().int().optional().describe("Last calendar year in the yearly table."),
        fields: z
          .array(z.string().min(1).max(64))
          .max(20)
          .optional()
          .describe(
            "More per-year values. A chart metric key (for example investableAssets, netIncome, " +
              "effectiveTaxRate, wr) gives its total. \"category.selector\" gives that category's line items " +
              "(id, name, type, section, amount) whose id is the selector or starts with \"selector:\", or whose " +
              "type is the selector; \"category.*\" gives all of them. ACA and tax examples: subsidies.acaSubsidies " +
              "(Premium Tax Credit), subsidies.acaMagi (ACA MAGI), subsidies.federalPovertyLevelPercent, " +
              "taxableIncome.acaPremiumTaxCredit, income.rothConversions (Roth conversions), " +
              "expenses.health-care. A row field or a dotted path into one (for example endingValues, " +
              "filerVariables.total.irmaaMagi) gives its value.",
          ),
        allEvents: z
          .boolean()
          .optional()
          .describe(
            "Also list the start and end of every income, expense and asset event. By default `milestones` " +
              "holds the plan's milestones and the events ProjectionLab marks as key, such as running out of money.",
          ),
        groupByPhase: z
          .boolean()
          .optional()
          .describe(
            "Group the yearly figures into lifecycle chapters bounded by the plan's key milestones, with " +
              "per-phase totals and annual averages. Chapters cover the returned fromYear/toYear window " +
              "(the whole plan when neither is set); labels show the actual years where the window is partial.",
          ),
        omitYears: z
          .boolean()
          .optional()
          .describe(
            "With groupByPhase=true, omit the raw yearly array and return only rollups, phases and milestones " +
              "to save context.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ planId, afterProjection, fromYear, toYear, fields, allEvents, groupByPhase, omitYears }) => {
      try {
        if (omitYears === true && groupByPhase !== true) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            "omitYears=true requires groupByPhase=true.",
            "Pass groupByPhase: true with omitYears: true, or omit omitYears.",
          );
        }
        const state = await readAppState(bridge);
        requireActivePlan(state.activePlan, planId);
        let moved = false;
        if (!state.planScreen) {
          moved = (await openAppScreen(bridge, "plan")).moved;
        }
        const notes: string[] = [];
        let after: number | undefined;
        if (afterProjection && afterProjection.planId === state.activePlan.id) after = afterProjection.revision;
        else if (afterProjection) {
          notes.push("afterProjection came from another plan and was not used.");
        }
        // A run stays readable while no plan screen is open, so one read just
        // after opening the screen can predate a change (design 2.6).
        if (after === undefined && moved) {
          notes.push(
            "This read opened the plan screen, so the run may predate a change made while no plan screen was open.",
          );
        }
        const read = await settledProjection(bridge, state.activePlan.id, after, { fromYear, toYear, fields });
        const base = {
          source: "ProjectionLab",
          plan: read.plan,
          screen: read.route,
          openedScreen: moved,
          revision: read.revision,
        };
        if (!read.allFeatures) {
          return text({
            ...base,
            gated: true,
            summary:
              `ProjectionLab shows the projection for "${read.plan.name}" on the user's screen (${read.route}). ` +
              "This account does not have all of ProjectionLab's features, so this tool returns no figures; " +
              "the user can read them in the app.",
          });
        }
        const events = milestoneList(read.milestones, allEvents === true);
        const rollups = computeRollups(read.years);
        const phases =
          groupByPhase === true
            ? computePhases(read.years, read.milestones, {
                planStartYear: read.start?.year ?? null,
                planEndYear: read.endOfPlan?.year ?? null,
              })
            : undefined;
        const yearsOmitted = omitYears === true;
        const compare =
          yearsOmitted && read.compare
            ? { referenceName: read.compare.referenceName, whatIf: read.compare.whatIf, type: read.compare.type }
            : read.compare;
        return text({
          ...base,
          gated: false,
          summary: projectionSummary(read),
          notes,
          dollars: read.dollars,
          noInflation: read.noInflation,
          outcome: read.outcome,
          start: read.start,
          retirement: read.retirement,
          endOfPlan: read.endOfPlan,
          netWorthAtRetirement: read.netWorthAtRetirement,
          finalNetWorth: read.finalNetWorth,
          finalNetLegacy: read.finalNetLegacy,
          ...(yearsOmitted ? { yearsOmitted: true } : { years: read.years }),
          rollups,
          ...(phases === undefined ? {} : { phases }),
          milestones: events.milestones,
          ...(allEvents === true ? {} : { otherEvents: events.otherEvents }),
          compare,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "projectionlab_run_chance_of_success",
    {
      title: "Run Chance of Success",
      description:
        "Starts ProjectionLab's own Chance of Success run for the active plan, the way the user would: " +
        "opens the Chance of Success screen (refused with APP_BUSY while a dialog is open), presses Run or " +
        "Re-run, and returns once the run has started, leaving the user on that screen. Then read the " +
        "result with projectionlab_get_chance_of_success. A new run replaces the previous results. The run " +
        "changes no plan input, but before it starts ProjectionLab resets the plan's stored chart metric if " +
        "that is not one of the plan's metrics, as it does when the user presses Run. It works with plan " +
        "edits off and takes no confirm step, so start a run only when the user asks for one.",
      inputSchema: { planId: planIdArg },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ planId }) => {
      try {
        const state = await readAppState(bridge);
        requireActivePlan(state.activePlan, planId);
        if (state.monteCarlo.running) {
          const next = nextRunRevision(state.monteCarlo.runRevision);
          throw new ProjectionLabError(
            "RUN_IN_PROGRESS",
            "A Chance of Success run is already in progress. ProjectionLab starts one on its own after a plan " +
              "change while its Chance of Success screen is open." +
              (next === null ? "" : ` That run will have run revision ${next} when it completes.`),
            next === null
              ? "Wait for it, then read it with projectionlab_get_chance_of_success."
              : "Wait for it, then read it with projectionlab_get_chance_of_success, passing details.runRevision as runRevision.",
            next === null ? undefined : { runRevision: next },
          );
        }
        await openAppScreen(bridge, "chanceOfSuccess");
        const pressDeadline = Date.now() + RUN_START_WAIT_MS;
        let pressed: { pressed: string; runRevisionBefore: number | null; route: string } | undefined;
        while (!pressed) {
          try {
            pressed = await startMonteCarloRun(bridge);
          } catch (err) {
            // The screen may still be mounting its Run button.
            if (!(err instanceof ProjectionLabError) || err.code !== "RUN_UNAVAILABLE" || Date.now() >= pressDeadline) throw err;
            await sleep(POLL_MS);
          }
        }
        // Waiting for the button and waiting for the run each get the full time.
        const startDeadline = Date.now() + RUN_START_WAIT_MS;
        for (;;) {
          const now = await readAppState(bridge);
          const revision = now.monteCarlo.runRevision;
          const before = pressed.runRevisionBefore;
          if (now.monteCarlo.running || (revision !== null && (before === null || revision > before))) {
            const runRevision = nextRunRevision(before);
            return text({
              source: "ProjectionLab",
              started: true,
              plan: now.activePlan,
              screen: now.route,
              totalTrials: now.monteCarlo.totalTrials,
              ...(runRevision === null ? {} : { runRevision }),
              summary:
                `ProjectionLab is running Chance of Success for "${now.activePlan.name}" ` +
                `(${now.monteCarlo.totalTrials.toLocaleString("en-US")} trials). The user is on ${now.route}.`,
              next:
                runRevision === null
                  ? "call projectionlab_get_chance_of_success"
                  : `call projectionlab_get_chance_of_success with runRevision ${runRevision}`,
            });
          }
          if (Date.now() >= startDeadline) break;
          await sleep(POLL_MS);
        }
        throw new ProjectionLabError(
          "RUN_UNAVAILABLE",
          "Run was pressed in ProjectionLab, but no Chance of Success run started.",
          "Ask the user to look at the Chance of Success screen; the plan may need attention before it runs.",
        );
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "projectionlab_get_chance_of_success",
    {
      title: "Get Chance of Success",
      description:
        "Reads the active plan's latest Chance of Success run from the user's ProjectionLab tab, without " +
        "starting one: progress while it runs; when done, ProjectionLab's Chance of Success figure, the " +
        "outcome counts, percentile bands of each chart metric (at the start, retirement, end of plan and " +
        "every tenth year, or a year range; the bands begin with the first projected year and leave out the " +
        "starting balance), the milestone table and the run's settings. `stale: true` means " +
        "the run is out of date and `staleReason` says why. To wait for a fresh run, pass exactly one of: " +
        "`afterRunRevision`, set to the `chanceOfSuccessRunRevision` a confirmed write returned (the run must " +
        "be newer than it), or `runRevision`, set to the `runRevision` projectionlab_run_chance_of_success or " +
        "its RUN_IN_PROGRESS error returned (the run must have at least that revision). The return sequences " +
        "come from the Random Sequences setting on the Chance of Success screen, which applies to every plan in " +
        "the account (stored in settings.montecarlo.randomSeed, not in the plan): Automatic and " +
        "Custom Seed use a fixed seed, so an unchanged plan gives the same result each run; New Sequences " +
        "Each Run draws a new seed every run. Changes nothing. " +
        "Relay `summary` as written and attribute every figure to ProjectionLab.",
      inputSchema: {
        planId: planIdArg,
        afterRunRevision: z
          .number()
          .int()
          .optional()
          .describe(
            "The `chanceOfSuccessRunRevision` a confirmed write returned, unchanged: a run no newer than it " +
              "comes back stale. Do not add 1 to it.",
          ),
        runRevision: z
          .number()
          .int()
          .optional()
          .describe(
            "The `runRevision` projectionlab_run_chance_of_success or its RUN_IN_PROGRESS error returned: a run " +
              "older than it comes back stale. Not with afterRunRevision.",
          ),
        metric: z.string().min(1).max(64).optional().describe("One chart metric (for example netWorth, wr) instead of all."),
        percentiles: z
          .array(z.string().min(1).max(20))
          .max(11)
          .optional()
          .describe('Percentile labels as ProjectionLab names them, "Top 1%" through "Median" to "Bottom 1%".'),
        fromYear: z.number().int().optional().describe("First calendar year for the percentile bands."),
        toYear: z.number().int().optional().describe("Last calendar year for the percentile bands."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ planId, afterRunRevision, runRevision, metric, percentiles, fromYear, toYear }) => {
      try {
        if (afterRunRevision !== undefined && runRevision !== undefined) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            "Pass afterRunRevision or runRevision, not both.",
            "Pass afterRunRevision after a confirmed write, or runRevision after projectionlab_run_chance_of_success.",
          );
        }
        const read = await readChanceOfSuccess(bridge, {
          metric,
          percentiles,
          fromYear,
          toYear,
        });
        requireActivePlan(read.plan, planId);
        const name = read.plan.name;
        if (read.gated) {
          return text({
            source: "ProjectionLab",
            gated: true,
            plan: read.plan,
            screen: read.route,
            summary:
              `ProjectionLab shows Chance of Success for "${name}" on its Chance of Success screen. This ` +
              "account does not have all of ProjectionLab's features, so this tool returns no figures; the " +
              "user can see what their account shows in the app.",
          });
        }
        if (read.running) {
          return text({
            source: "ProjectionLab",
            running: true,
            plan: read.plan,
            screen: read.route,
            completedTrials: read.completedTrials,
            totalTrials: read.totalTrials,
            summary:
              `ProjectionLab is still running Chance of Success for "${name}": ` +
              `${(read.completedTrials ?? 0).toLocaleString("en-US")} of ${read.totalTrials.toLocaleString("en-US")} trials.`,
            next: "call projectionlab_get_chance_of_success again in a few seconds",
          });
        }
        if (!read.ran) {
          return text({
            source: "ProjectionLab",
            ran: false,
            plan: read.plan,
            screen: read.route,
            summary: `ProjectionLab has no Chance of Success results for "${name}" in this session yet.`,
            next: "call projectionlab_run_chance_of_success when the user asks for a run",
          });
        }
        const staleReason = chanceOfSuccessStaleReason(read, { afterRunRevision, runRevision });
        const stale = staleReason !== null;
        // A started run that never reaches its revision, with nothing running and the results marked out of
        // date, is most likely a run ProjectionLab could not complete: a failed run leaves runRevision
        // unchanged and marks the results dirty. After a write alone the same marks are expected, since
        // ProjectionLab does not rerun while its Chance of Success screen is closed.
        const mayHaveFailed = staleReason === "older-than-run" && (read.dirty || read.rerunRequired);
        const { plan, route, stale: _pageStale, ...results } = read;
        return text({
          source: "ProjectionLab",
          summary:
            `ProjectionLab says the chance of success for "${name}" is ${read.chanceOfSuccessPercent}% ` +
            `(${(read.trials ?? 0).toLocaleString("en-US")} trials)` +
            (staleReason ? `, ${STALE_PHRASES[staleReason]}.` : ".") +
            (mayHaveFailed
              ? " No run is in progress, so the requested run may have failed; ProjectionLab's Chance of " +
                "Success screen shows the reason when it does."
              : "") +
            ` Currency figures are ${dollarsPhrase(read.dollars)}.`,
          plan,
          screen: route,
          ...results,
          stale,
          ...(staleReason ? { staleReason } : {}),
          ...(stale
            ? {
                next: mayHaveFailed
                  ? "tell the user the run may have failed and ask them to check ProjectionLab's Chance of Success screen"
                  : "call projectionlab_run_chance_of_success when the user asks for a fresh run",
              }
            : {}),
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}

/** A result, scrubbed like every other read of page data. */
function text(value: unknown) {
  return { content: [{ type: "text" as const, text: toJson(redactSecrets(value, { byName: true })) }] };
}
