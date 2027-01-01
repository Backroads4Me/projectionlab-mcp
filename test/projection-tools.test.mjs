// The results tools against a scripted bridge: what they wait for, when they
// refuse, and what they return. Every figure is made up.
//
// Run: npm run build && node --test test/projection-tools.test.mjs

import assert from "node:assert/strict";
import test from "node:test";

process.env.LOG_LEVEL = "error";

const { registerProjectionTools } = await import("../dist/tools/projection.js");
const { ProjectionLabError } = await import("../dist/errors.js");

const PLAN = { id: "plan_a", name: "Sample plan" };

function appState(overrides = {}) {
  return {
    route: "/plan/overview",
    planScreen: true,
    chanceOfSuccessScreen: false,
    dialogOpen: false,
    comparing: false,
    whatIf: false,
    activePlan: PLAN,
    projection: { present: true, revision: 4, allFeatures: true },
    monteCarlo: {
      running: false,
      completedTrials: 0,
      totalTrials: 500,
      runRevision: 2,
      dirty: false,
      rerunRequired: false,
      hasResults: true,
    },
    ...overrides,
  };
}

function projectionRead(overrides = {}) {
  return {
    plan: PLAN,
    route: "/plan/overview",
    revision: 4,
    allFeatures: true,
    dollars: "today",
    noInflation: false,
    outcome: { status: "succeeded", succeeded: true },
    start: { year: 2030, age: 40, spouseAge: null },
    retirement: { year: 2050, age: 60, spouseAge: null },
    endOfPlan: { year: 2080, age: 90, spouseAge: null },
    netWorthAtRetirement: 1000,
    finalNetWorth: 2000,
    finalNetLegacy: 1900,
    years: [{ year: 2030, netWorth: 10 }],
    milestones: [],
    compare: null,
    ...overrides,
  };
}

/** A bridge whose `appRequest` answers from `handlers`, keyed by method. */
function scripted(handlers) {
  const calls = [];
  return {
    calls,
    async appRequest(method, options) {
      calls.push({ method, options });
      const handler = handlers[method];
      if (!handler) throw new Error(`unexpected ${method}`);
      return handler(options, calls);
    },
  };
}

function register(bridge) {
  const tools = new Map();
  registerProjectionTools({ registerTool: (name, _def, handler) => tools.set(name, handler) }, bridge);
  return tools;
}

const parse = (result) => JSON.parse(result.content[0].text);

test("get_projection waits for a run newer than afterProjection and attributes it", async () => {
  let reads = 0;
  // The run after the write shows up on the third read.
  const bridge = scripted({
    appState: () => {
      reads += 1;
      return appState({ projection: { present: true, revision: reads < 3 ? 4 : 5, allFeatures: true } });
    },
    getProjection: () => projectionRead({ revision: 5 }),
  });
  const result = parse(
    await register(bridge).get("projectionlab_get_projection")({ afterProjection: { planId: "plan_a", revision: 4 } }),
  );
  assert.equal(result.source, "ProjectionLab");
  assert.equal(result.revision, 5);
  assert.equal(result.gated, false);
  assert.equal(result.openedScreen, false);
  assert.match(result.summary, /^ProjectionLab projects "Sample plan"/);
  assert.match(result.summary, /today's dollars/);
  assert.deepEqual(result.notes, []);
  assert.ok(!bridge.calls.some((call) => call.method === "openScreen"));
});

test("get_projection opens the plan overview from another screen", async () => {
  const bridge = scripted({
    appState: (_o, calls) =>
      calls.some((call) => call.method === "openScreen")
        ? appState()
        : appState({ route: "/current-finances", planScreen: false }),
    openScreen: () => ({ moved: true, route: "/plan/overview" }),
    getProjection: () => projectionRead(),
  });
  const result = parse(await register(bridge).get("projectionlab_get_projection")({}));
  assert.equal(result.openedScreen, true);
  assert.deepEqual(bridge.calls.find((call) => call.method === "openScreen").options, { screen: "plan" });
  assert.equal(result.notes.length, 1);
});

test("a plain read on a plan screen carries no notes", async () => {
  const bridge = scripted({ appState: () => appState(), getProjection: () => projectionRead() });
  const result = parse(await register(bridge).get("projectionlab_get_projection")({}));
  assert.deepEqual(result.notes, []);
});

test("get_projection lists key milestones by year, and every event with allEvents", async () => {
  const milestones = [
    { name: "Retire", year: 2050, critical: true, end: false },
    { name: "Final year of Travel", year: 2049, critical: false, end: true },
    { name: "Out of Money", year: 2048, critical: true, end: false },
    { name: "No year", year: null, critical: true, end: false },
    { name: "Start of Travel", year: 2040, critical: false, end: false },
  ];
  const bridge = scripted({ appState: () => appState(), getProjection: () => projectionRead({ milestones }) });
  const tool = register(bridge).get("projectionlab_get_projection");
  const key = parse(await tool({}));
  assert.deepEqual(key.milestones.map((m) => m.name), ["Out of Money", "Retire", "No year"]);
  assert.equal(key.otherEvents, 2);
  const all = parse(await tool({ allEvents: true }));
  assert.deepEqual(all.milestones.map((m) => m.name), [
    "Start of Travel",
    "Out of Money",
    "Final year of Travel",
    "Retire",
    "No year",
  ]);
  assert.equal(all.otherEvents, undefined);
});

test("get_projection refuses a plan that is not open in ProjectionLab", async () => {
  const bridge = scripted({ appState: () => appState() });
  const result = await register(bridge).get("projectionlab_get_projection")({ planId: "plan_b" });
  assert.equal(result.isError, true);
  assert.equal(parse(result).error, "PLAN_NOT_ACTIVE");
  assert.deepEqual(bridge.calls.map((call) => call.method), ["appState"]);
});

test("get_projection returns no figures for an account without all features", async () => {
  const bridge = scripted({
    appState: () => appState(),
    getProjection: () => projectionRead({ allFeatures: false }),
  });
  const result = parse(await register(bridge).get("projectionlab_get_projection")({}));
  assert.equal(result.gated, true);
  assert.equal(result.years, undefined);
  assert.equal(result.finalNetWorth, undefined);
});

test("a bridge without the results reads answers EXECUTOR_OUTDATED", async () => {
  const tools = register({});
  for (const name of ["projectionlab_get_projection", "projectionlab_run_chance_of_success", "projectionlab_get_chance_of_success"]) {
    const result = await tools.get(name)({});
    assert.equal(result.isError, true, name);
    assert.equal(parse(result).error, "EXECUTOR_OUTDATED", name);
  }
});

test("run_chance_of_success retries while the Run button mounts, then reports the start", async () => {
  let presses = 0;
  let started = false;
  const bridge = scripted({
    appState: () =>
      appState({
        route: "/chance-of-success",
        chanceOfSuccessScreen: true,
        monteCarlo: { ...appState().monteCarlo, running: started, completedTrials: 0 },
      }),
    openScreen: () => ({ moved: true, route: "/chance-of-success" }),
    startMonteCarlo: () => {
      presses += 1;
      if (presses < 3) throw new ProjectionLabError("RUN_UNAVAILABLE", "no Run button yet");
      started = true;
      return { pressed: "Run", runRevisionBefore: 2, plan: PLAN, route: "/chance-of-success" };
    },
  });
  const result = parse(await register(bridge).get("projectionlab_run_chance_of_success")({}));
  assert.equal(result.started, true);
  assert.equal(result.pressedRun, true);
  assert.equal(result.source, "ProjectionLab");
  assert.equal(result.totalTrials, 500);
  assert.equal(presses, 3);
  assert.equal(result.runRevision, 3);
  assert.match(result.next, /projectionlab_get_chance_of_success with runRevision 3/);
});

test("run_chance_of_success reports the run ProjectionLab starts when its screen opens", async () => {
  let opened = false;
  let presses = 0;
  const bridge = scripted({
    appState: () =>
      appState({ route: opened ? "/chance-of-success" : "/plan/overview", monteCarlo: { ...appState().monteCarlo, running: opened } }),
    openScreen: () => {
      opened = true;
      return { moved: true, route: "/chance-of-success" };
    },
    startMonteCarlo: () => {
      presses += 1;
      throw new ProjectionLabError("RUN_IN_PROGRESS", "A Chance of Success run is already in progress.");
    },
  });
  const result = parse(await register(bridge).get("projectionlab_run_chance_of_success")({}));
  assert.equal(result.started, true);
  assert.equal(result.pressedRun, false);
  assert.equal(result.runRevision, 3);
  assert.equal(presses, 1);
  assert.match(result.summary, /began before Run was pressed/);
  assert.match(result.next, /with runRevision 3/);
});

test("run_chance_of_success refuses while a run is in progress", async () => {
  const bridge = scripted({
    appState: () => appState({ monteCarlo: { ...appState().monteCarlo, running: true } }),
  });
  const result = await register(bridge).get("projectionlab_run_chance_of_success")({});
  const error = parse(result);
  assert.equal(error.error, "RUN_IN_PROGRESS");
  assert.deepEqual(error.details, { runRevision: 3 });
  assert.match(error.message, /run revision 3/);
  assert.deepEqual(bridge.calls.map((call) => call.method), ["appState"]);
});

const finished = {
  plan: PLAN,
  route: "/chance-of-success",
  running: false,
  completedTrials: 500,
  totalTrials: 500,
  runRevision: 3,
  dirty: false,
  rerunRequired: false,
  hasResults: true,
  gated: false,
  ran: true,
  stale: false,
  chanceOfSuccessPercent: 87,
  trials: 500,
  outcomes: { succeeded: 435, failed: 65 },
  dollars: "future",
  percentiles: {},
  milestones: [],
  runConfig: {},
};

test("get_chance_of_success reads a finished run in ProjectionLab's words", async () => {
  const result = parse(
    await register(scripted({ getMonteCarlo: () => finished })).get("projectionlab_get_chance_of_success")({}),
  );
  assert.equal(result.source, "ProjectionLab");
  assert.equal(result.chanceOfSuccessPercent, 87);
  assert.equal(result.stale, false);
  assert.match(result.summary, /^ProjectionLab says the chance of success for "Sample plan" is 87%/);
  assert.match(result.summary, /future dollars/);
});

test("a run no newer than afterRunRevision comes back stale, older than the write", async () => {
  const tools = register(scripted({ getMonteCarlo: () => finished }));
  const stale = parse(await tools.get("projectionlab_get_chance_of_success")({ afterRunRevision: 3 }));
  assert.equal(stale.stale, true);
  assert.equal(stale.staleReason, "older-than-write");
  assert.match(stale.summary, /predates the plan change/);
  assert.match(stale.next, /run_chance_of_success/);
  const fresh = parse(await tools.get("projectionlab_get_chance_of_success")({ afterRunRevision: 2 }));
  assert.equal(fresh.stale, false);
  assert.equal(fresh.staleReason, undefined);
});

test("runRevision accepts a run with exactly that revision", async () => {
  const tools = register(scripted({ getMonteCarlo: () => finished }));
  const fresh = parse(await tools.get("projectionlab_get_chance_of_success")({ runRevision: 3 }));
  assert.equal(fresh.stale, false);
  const older = parse(await tools.get("projectionlab_get_chance_of_success")({ runRevision: 4 }));
  assert.equal(older.staleReason, "older-than-run");
});

test("afterRunRevision and runRevision together are refused", async () => {
  const bridge = scripted({ getMonteCarlo: () => finished });
  const result = parse(
    await register(bridge).get("projectionlab_get_chance_of_success")({ afterRunRevision: 2, runRevision: 3 }),
  );
  assert.equal(result.error, "INVALID_INPUT");
  assert.equal(bridge.calls.length, 0);
});

test("staleReason names what ProjectionLab marks", async () => {
  const read = (overrides) =>
    register(scripted({ getMonteCarlo: () => ({ ...finished, ...overrides }) })).get(
      "projectionlab_get_chance_of_success",
    )({});
  const rerun = parse(await read({ rerunRequired: true, dirty: true, stale: true }));
  assert.equal(rerun.staleReason, "rerun-required");
  const dirty = parse(await read({ dirty: true, stale: true }));
  assert.equal(dirty.staleReason, "page-dirty");
  assert.equal(dirty.stale, true);
});

test("a requested run that never arrived, on dirty results, may have failed", async () => {
  const result = parse(
    await register(scripted({ getMonteCarlo: () => ({ ...finished, dirty: true, stale: true }) })).get(
      "projectionlab_get_chance_of_success",
    )({ runRevision: 4 }),
  );
  assert.equal(result.staleReason, "older-than-run");
  assert.match(result.summary, /may have failed/);
  assert.match(result.next, /may have failed/);
});

test("results out of date after a write, on dirty results, ask for a rerun", async () => {
  const result = parse(
    await register(
      scripted({ getMonteCarlo: () => ({ ...finished, dirty: true, rerunRequired: true, stale: true }) }),
    ).get("projectionlab_get_chance_of_success")({ afterRunRevision: 3 }),
  );
  assert.equal(result.staleReason, "older-than-write");
  assert.doesNotMatch(result.summary, /may have failed/);
  assert.match(result.next, /run_chance_of_success/);
});

test("get_chance_of_success reports progress, no run, and a gated account", async () => {
  const running = parse(
    await register(
      scripted({ getMonteCarlo: () => ({ ...finished, running: true, completedTrials: 120, ran: false }) }),
    ).get("projectionlab_get_chance_of_success")({}),
  );
  assert.equal(running.running, true);
  assert.match(running.summary, /120 of 500 trials/);

  const none = parse(
    await register(scripted({ getMonteCarlo: () => ({ ...finished, ran: false, hasResults: false }) })).get(
      "projectionlab_get_chance_of_success",
    )({}),
  );
  assert.equal(none.ran, false);

  const gated = parse(
    await register(scripted({ getMonteCarlo: () => ({ ...finished, gated: true }) })).get(
      "projectionlab_get_chance_of_success",
    )({}),
  );
  assert.equal(gated.gated, true);
  assert.equal(gated.chanceOfSuccessPercent, undefined);
});

const { registerSelectPlanTool } = await import("../dist/tools/selectPlan.js");
const PLAN_B = { id: "plan_b", name: "Early Retirement" };

function registerSelect(bridge) {
  const tools = new Map();
  const server = { registerTool: (name, def, fn) => tools.set(name, { def, fn }) };
  registerSelectPlanTool(server, bridge);
  return tools.get("projectionlab_select_plan");
}

test("projectionlab_select_plan resolves plans, delegates to bridge.selectPlan, and formats results safely", async () => {
  let active = PLAN;
  const selectCalls = [];
  const exportOpts = [];
  const plans = [PLAN, PLAN_B];
  const bridge = {
    exportData: async (opts) => {
      exportOpts.push(opts);
      return { schema: 1, documents: { plans } };
    },
    selectPlan: async (planId) => {
      selectCalls.push(planId);
      const prev = active;
      const next = plans.find((p) => p.id === planId);
      if (prev.id === next.id) {
        return { switched: false, previousPlan: prev, activePlan: next, route: "/plan/overview" };
      }
      active = next;
      return { switched: true, previousPlan: prev, activePlan: next, route: "/plan/overview" };
    },
  };
  const { def, fn } = registerSelect(bridge);
  assert.equal(def.annotations.readOnlyHint, false);
  assert.equal(def.annotations.destructiveHint, false);
  assert.equal(def.annotations.idempotentHint, true);

  const switched = parse(await fn({ planIdentifier: "Early" }));
  assert.equal(switched.switched, true);
  assert.deepEqual(switched.previousPlan, PLAN);
  assert.deepEqual(switched.activePlan, PLAN_B);
  assert.equal(switched.screen, "/plan/overview");
  assert.match(switched.summary, /^Switched the active plan in ProjectionLab from "Sample plan" \(plan_a\) to "Early Retirement" \(plan_b\)\.$/);
  assert.deepEqual(exportOpts, [{ fresh: true }]);
  assert.deepEqual(selectCalls, ["plan_b"]);

  const already = parse(await fn({ planIdentifier: "plan_b" }));
  assert.equal(already.switched, false);
  assert.match(already.summary, /^Plan "Early Retirement" \(plan_b\) is already active in ProjectionLab\.$/);
  assert.deepEqual(selectCalls, ["plan_b", "plan_b"]);

  const missing = parse(await fn({ planIdentifier: "NoSuchPlan" }));
  assert.equal(missing.error, "INVALID_INPUT");

  const noId = parse(
    await registerSelect({
      exportData: async () => ({ schema: 1, documents: { plans: [PLAN, { name: "No Id" }] } }),
      selectPlan: async () => ({ switched: true, previousPlan: PLAN, activePlan: PLAN_B, route: "/plan/overview" }),
    }).fn({ planIdentifier: "No Id" }),
  );
  assert.equal(noId.error, "INVALID_INPUT");

  const emptyPrev = parse(
    await registerSelect({
      exportData: async () => ({ schema: 1, documents: { plans } }),
      selectPlan: async () => ({
        switched: true,
        previousPlan: { id: "", name: "" },
        activePlan: PLAN_B,
        route: "/tax-analytics",
      }),
    }).fn({ planIdentifier: "Early" }),
  );
  assert.equal(emptyPrev.summary, 'Switched the active plan in ProjectionLab from the previous plan to "Early Retirement" (plan_b).');

  const outdated = parse(
    await registerSelect({ exportData: async () => ({ schema: 1, documents: { plans } }) }).fn({
      planIdentifier: "Early",
    }),
  );
  assert.equal(outdated.error, "EXECUTOR_OUTDATED");
});

test("get_projection returns a table and drops milestones on request, and keeps rows by default", async () => {
  const years = [{ year: 2030, netWorth: 10 }, { year: 2031, netWorth: 20 }];
  const bridge = scripted({
    appState: () => appState(),
    getProjection: () =>
      projectionRead({ years, compare: { referenceName: "Other", whatIf: false, type: "reference", years } }),
  });
  const get = async (args) => parse(await register(bridge).get("projectionlab_get_projection")(args));
  const table = { columns: ["year", "netWorth"], rows: [[2030, 10], [2031, 20]] };
  const compact = await get({ format: "table", omitMilestones: true });
  assert.deepEqual(compact.table, table);
  assert.deepEqual(compact.compare.table, table);
  for (const key of ["years", "milestones"]) assert.equal(key in compact, false, key);
  assert.match(compact.summary, /its projection is in compare\./);
  assert.match((await get({ groupByPhase: true, omitYears: true })).summary, /its yearly figures were left out/);
  assert.equal("years" in compact.compare, false);
  const plain = await get({});
  assert.deepEqual(plain.years, years);
  assert.deepEqual(plain.compare.years, years);
  assert.ok("milestones" in plain);
});
