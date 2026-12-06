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
  assert.equal(result.source, "ProjectionLab");
  assert.equal(result.totalTrials, 500);
  assert.equal(presses, 3);
  assert.equal(result.runRevision, 3);
  assert.match(result.next, /projectionlab_get_chance_of_success with runRevision 3/);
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

const { registerSelectPlanTool, selectPlanInApp } = await import("../dist/tools/selectPlan.js");
const PLAN_B = { id: "plan_b", name: "Early Retirement" };

function switchableBridge({ writesEnabled = true, switchAfter = 1, neverSwitch = false } = {}) {
  let active = PLAN;
  let pending = null;
  let reads = 0;
  let mcRunning = false;
  const restored = [];
  const settings = { plan: { activeId: PLAN.id, baselineId: PLAN.id }, montecarlo: { randomSeed: "auto" } };
  const plans = [PLAN, PLAN_B];
  return {
    restored,
    editAccess: async () => (writesEnabled ? "enabled" : "disabled"),
    apiContract: async () => ({ apiVersion: "5.0.0", layout: "v5", methods: ["exportData", "restoreSettings"] }),
    exportData: async () => ({ schema: 5, documents: { plans, settings: structuredClone(settings) } }),
    restoreSettings: async (next) => {
      restored.push(structuredClone(next));
      settings.plan = structuredClone(next.plan);
      if (!neverSwitch) [pending, reads] = [plans.find((p) => p.id === next.plan?.activeId) ?? null, 0];
      return {};
    },
    appRequest: async (method, options) => {
      if (method === "appState") {
        if (pending && ++reads >= switchAfter) [active, pending] = [pending, null];
        return appState({ activePlan: active, monteCarlo: { ...appState().monteCarlo, running: mcRunning } });
      }
      if (method === "openScreen") return { moved: false, route: options.screen === "plan" ? "/plan/overview" : "/chance-of-success" };
      if (method === "getProjection") return projectionRead({ plan: active });
      if (method === "getMonteCarlo") return { ...finished, plan: active };
      if (method === "startMonteCarlo") {
        mcRunning = true;
        return { pressed: "Run", runRevisionBefore: 2, plan: active, route: "/chance-of-success" };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
}

function registerWithSelect(bridge) {
  const snaps = [];
  const snapshots = {
    create: async (op, sections) => {
      const s = { id: `snap_${snaps.length + 1}`, op, sections };
      snaps.push(s);
      return s;
    },
    guard: async (_s, fn) => fn(),
  };
  const tools = new Map();
  const server = { registerTool: (name, _def, fn) => tools.set(name, fn) };
  registerSelectPlanTool(server, bridge, snapshots);
  registerProjectionTools(server, bridge, snapshots);
  return { tools, snaps, snapshots };
}

test("select_plan switches plans, preserves settings, no-ops when active, and enforces guards", async () => {
  const bridge = switchableBridge({ switchAfter: 2 });
  const { tools, snaps, snapshots } = registerWithSelect(bridge);
  const select = tools.get("projectionlab_select_plan");

  const switched = parse(await select({ planIdentifier: "Early" }));
  assert.equal(switched.switched, true);
  assert.deepEqual(switched.activePlan, PLAN_B);
  assert.deepEqual(bridge.restored[0], { plan: { activeId: PLAN_B.id, baselineId: PLAN.id }, montecarlo: { randomSeed: "auto" } });
  assert.equal(snaps.length, 1);

  assert.equal(parse(await select({ planIdentifier: PLAN_B.id })).switched, false);
  assert.equal(bridge.restored.length, 1);
  assert.equal(parse(await select({ planIdentifier: "Missing" })).error, "INVALID_INPUT");

  const ro = registerWithSelect(switchableBridge({ writesEnabled: false })).tools.get("projectionlab_select_plan");
  assert.equal(parse(await ro({ planIdentifier: PLAN_B.id })).error, "READ_ONLY_MODE");

  await assert.rejects(
    () => selectPlanInApp(switchableBridge({ neverSwitch: true }), snapshots, PLAN_B.id, { pollMs: 5, timeoutMs: 20 }),
    (err) => err instanceof ProjectionLabError && err.code === "TIMEOUT",
  );
});

test("projection tools auto-switch plans when edits are enabled and return PLAN_NOT_ACTIVE when read-only", async () => {
  const bridge = switchableBridge();
  const { tools } = registerWithSelect(bridge);

  assert.equal(parse(await tools.get("projectionlab_get_projection")({ planId: "Early" })).plan.id, PLAN_B.id);
  assert.equal(parse(await tools.get("projectionlab_get_chance_of_success")({ planId: "Early" })).plan.id, PLAN_B.id);
  assert.equal(parse(await tools.get("projectionlab_run_chance_of_success")({ planId: PLAN.name })).plan.id, PLAN.id);
  assert.equal(bridge.restored.length, 2);

  const roTools = registerWithSelect(switchableBridge({ writesEnabled: false })).tools;
  assert.equal(parse(await roTools.get("projectionlab_get_projection")({ planId: PLAN_B.id })).error, "PLAN_NOT_ACTIVE");
});
