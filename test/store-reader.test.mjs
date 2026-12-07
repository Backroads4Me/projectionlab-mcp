// The page-side store reader (src/storeReader.js) run against made-up Pinia
// stores in the shapes ProjectionLab 5 uses. Every figure is made up.
//
// Run: npm run build && node --test test/store-reader.test.mjs

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

const { storeReaderRequest } = await import("../dist/storeReader.js");

const KEY = "test-api-key-12345";

function makeStores({ overrides = {} } = {}) {
  let planObj = {
    id: "plan_a",
    name: "Sample plan",
    variables: { showFutureDollars: false },
  };
  const planB = {
    id: "plan_b",
    name: "Early Retirement",
    variables: { showFutureDollars: false },
  };
  const simRun = {
    _meta: { retirementYearXVal: 1, endOfPlanYearIndex: 2 },
    _inflation: { cumulative: [1, 1.02] },
    outcome: { status: "succeeded", succeeded: true },
    notableEvents: [{ name: "Retire", yearXVal: 1, critical: true }],
    data: [
      {
        calendarYear: 2030,
        yearIndex: 0,
        yearXVal: 0.5,
        age: 40,
        spouseAge: null,
        shortfall: 0,
        summary: {
          netWorth: { total: 100 },
          liquidNetWorth: { total: 50 },
          income: { total: 5, events: [{ id: "salary", amount: 5 }] },
          spending: { total: 4 },
          taxes: { total: 1 },
        },
      },
    ],
  };

  // Use getters on store objects to match Pinia computed refs in ProjectionLab 5.
  const planStore = {
    get plan() {
      return planObj;
    },
    selectPlan(id) {
      if (id === "plan_a") {
        planObj = { id: "plan_a", name: "Sample plan", variables: { showFutureDollars: false } };
        return true;
      }
      if (id === "plan_b") {
        planObj = planB;
        return true;
      }
      return false;
    },
    get simulationRunRevision() {
      return 7;
    },
    get simulationRun() {
      return simRun;
    },
  };
  const accountStore = {
    get hasAllFeatures() {
      return true;
    },
    secretToken: "should-never-leak",
  };
  const compareStore = {
    compare: { active: false, type: "", referenceName: "", simulationRun: null },
    get isComparing() {
      return false;
    },
    get isWhatIf() {
      return false;
    },
  };
  const mcStore = {
    montecarlo: {
      runRevision: 3,
      dirty: false,
      rerunRequired: false,
      trialResults: [{ secretTrial: 1 }],
      lastRunConfig: { trials: 4, mode: "historical" },
      percentilePlots: { netWorth: { datasets: [] } },
      milestoneTable: { headers: [], items: [] },
    },
  };
  const workerStore = {
    monteCarloState: {
      running: false,
      completedTrialCount: 4,
      totalTrialCount: 4,
      stats: { succeeded: 3, failed: 1 },
    },
  };

  const stores = new Map([
    ["plan", planStore],
    ["account", accountStore],
    ["compare", compareStore],
    ["monte-carlo", mcStore],
    ["worker", workerStore],
  ]);
  for (const [id, value] of Object.entries(overrides)) {
    if (value === undefined) stores.delete(id);
    else stores.set(id, value);
  }
  return stores;
}

let page;

function install({ route = "/plan/overview", dialog = false, button = null, overrides = {} } = {}) {
  const stores = makeStores({ overrides });
  const router = {
    currentRoute: { value: { path: route } },
    async push(path) {
      this.currentRoute.value = { path };
    },
  };
  const vueApp = { config: { globalProperties: { $pinia: { _s: stores }, $router: router } } };
  globalThis.document = {
    querySelector: (selector) =>
      selector === "#app" ? { __vue_app__: vueApp } : selector === ".v-overlay--active.v-dialog" && dialog ? {} : null,
    querySelectorAll: () => (button ? [button] : []),
  };
  globalThis.projectionlabPluginAPI = {
    async validateApiKey({ key }) {
      if (key !== KEY) throw new Error("Invalid API key");
    },
  };
  page = { stores, router };
}

const readStores = (select, key = KEY) =>
  storeReaderRequest({ method: "readStores", params: [{ key, select }] });

beforeEach(() => install());

test("readStores reads allowlisted paths including Pinia getters and each projections", async () => {
  const { ok, result } = await readStores([
    { id: "rev", store: "plan", path: ["simulationRunRevision"] },
    { id: "cmp", store: "compare", path: ["isComparing"] },
    { id: "wif", store: "compare", path: ["isWhatIf"] },
    { id: "trials", store: "monte-carlo", path: ["montecarlo", "trialResults", "length"] },
    { id: "rows", store: "plan", path: ["simulationRun", "data"], each: [["calendarYear"], ["summary", "netWorth", "total"], ["missing"]] },
  ]);
  assert.equal(ok, true);
  assert.equal(result.route, "/plan/overview");
  assert.equal(result.dialogOpen, false);
  assert.equal(result.allFeatures, true);
  assert.deepEqual(result.values.rev, { ok: true, value: 7 });
  assert.deepEqual(result.values.cmp, { ok: true, value: false });
  assert.deepEqual(result.values.wif, { ok: true, value: false });
  assert.deepEqual(result.values.trials, { ok: true, value: 1 });
  assert.deepEqual(result.values.rows, { ok: true, value: [[2030, 100, null]] });
});

test("readStores refuses unallowlisted stores, roots, prototype keys, secret keys, and trialResults contents", async () => {
  const { ok, result } = await readStores([
    { id: "acct", store: "account", path: ["hasAllFeatures"] },
    { id: "otherStore", store: "settings", path: ["settings"] },
    { id: "badRoot", store: "plan", path: ["plans"] },
    { id: "proto", store: "plan", path: ["plan", "__proto__"] },
    { id: "ctor", store: "plan", path: ["plan", "constructor"] },
    { id: "protoSub", store: "plan", path: ["simulationRun", "data"], each: [["prototype"]] },
    { id: "secretSeg", store: "plan", path: ["plan", "apiKey"] },
    { id: "secretSub", store: "plan", path: ["simulationRun", "data"], each: [["auth_token"]] },
    { id: "trialsWhole", store: "monte-carlo", path: ["montecarlo", "trialResults"] },
    { id: "trialsItem", store: "monte-carlo", path: ["montecarlo", "trialResults", 0] },
    { id: "mcWhole", store: "monte-carlo", path: ["montecarlo"] },
  ]);
  assert.equal(ok, true);
  for (const key of ["acct", "otherStore", "badRoot", "proto", "ctor", "protoSub", "secretSeg", "secretSub", "trialsWhole", "trialsItem"]) {
    assert.deepEqual(result.values[key], { ok: false, reason: "not-allowed" }, key);
  }
  assert.equal(result.values.mcWhole.ok, true);
  assert.equal("trialResults" in result.values.mcWhole.value, false);
});

test("readStores reports missing stores and missing paths without throwing", async () => {
  page.stores.delete("worker");
  const { ok, result } = await readStores([
    { id: "w", store: "worker", path: ["monteCarloState", "running"] },
    { id: "m", store: "plan", path: ["plan", "doesNotExist", "deep"] },
  ]);
  assert.equal(ok, true);
  assert.deepEqual(result.values.w, { ok: false, reason: "no-store" });
  assert.deepEqual(result.values.m, { ok: false, reason: "missing" });
});

test("readStores enforces the premium gate in the page while keeping run status readable", async () => {
  install({
    overrides: {
      account: { hasAllFeatures: false },
      compare: {
        isComparing: true,
        isWhatIf: false,
        compare: { active: true, type: "plan", referenceName: "Ref", simulationRun: { data: [{ calendarYear: 2030 }] } },
      },
    },
  });
  const { result } = await readStores([
    { id: "sim", store: "plan", path: ["simulationRun"] },
    { id: "rev", store: "plan", path: ["simulationRunRevision"] },
    { id: "cmpWhole", store: "compare", path: ["compare"] },
    { id: "cmpRun", store: "compare", path: ["compare", "simulationRun"] },
    { id: "stats", store: "worker", path: ["monteCarloState", "stats"] },
    { id: "running", store: "worker", path: ["monteCarloState", "running"] },
    { id: "plots", store: "monte-carlo", path: ["montecarlo", "percentilePlots"] },
    { id: "mcRev", store: "monte-carlo", path: ["montecarlo", "runRevision"] },
    { id: "mcLen", store: "monte-carlo", path: ["montecarlo", "trialResults", "length"] },
  ]);
  assert.equal(result.allFeatures, false);
  assert.deepEqual(result.values.sim, { ok: false, reason: "gated" });
  assert.deepEqual(result.values.cmpRun, { ok: false, reason: "gated" });
  assert.deepEqual(result.values.stats, { ok: false, reason: "gated" });
  assert.deepEqual(result.values.plots, { ok: false, reason: "gated" });
  assert.deepEqual(result.values.rev, { ok: true, value: 7 });
  assert.deepEqual(result.values.running, { ok: true, value: false });
  assert.deepEqual(result.values.mcRev, { ok: true, value: 3 });
  assert.deepEqual(result.values.mcLen, { ok: true, value: 1 });
  assert.deepEqual(result.values.cmpWhole, {
    ok: true,
    value: { active: true, type: "plan", referenceName: "Ref" },
  });
});

test("readStores reports null simulationRun as missing even when gated", async () => {
  install({ overrides: { account: { hasAllFeatures: false } } });
  const planStore = page.stores.get("plan");
  Object.defineProperty(planStore, "simulationRun", { value: null });
  const { result } = await readStores([{ id: "sim", store: "plan", path: ["simulationRun"] }]);
  assert.deepEqual(result.values.sim, { ok: false, reason: "missing" });
});

test("readStores scrubs secret-named keys, the API key, cycles, non-finite numbers, and class instances", async () => {
  const shared = { tag: "shared" };
  const cyclic = { ok: 1 };
  cyclic.self = cyclic;
  class CustomThing {
    constructor() {
      this.x = 1;
    }
  }
  const planStore = page.stores.get("plan");
  planStore.plan.notes = `key=${KEY}`;
  planStore.plan.apiKey = "secret-val";
  planStore.plan.auth_token = "tok";
  planStore.plan.badNum = NaN;
  planStore.plan.infNum = Infinity;
  planStore.plan.when = new Date("2026-01-01T00:00:00.000Z");
  planStore.plan.custom = new CustomThing();
  planStore.plan.fn = () => 1;
  planStore.plan.cyclic = cyclic;
  planStore.plan.dagA = shared;
  planStore.plan.dagB = shared;

  const { result } = await readStores([{ id: "plan", store: "plan", path: ["plan"] }]);
  const val = result.values.plan.value;
  assert.equal(val.notes, "key=[REDACTED]");
  assert.equal("apiKey" in val, false);
  assert.equal("auth_token" in val, false);
  assert.equal(val.badNum, null);
  assert.equal(val.infNum, null);
  assert.equal(val.when, "2026-01-01T00:00:00.000Z");
  assert.equal(val.custom, null);
  assert.equal("fn" in val, false);
  assert.deepEqual(val.cyclic, { ok: 1, self: null });
  assert.deepEqual(val.dagA, { tag: "shared" });
  assert.deepEqual(val.dagB, { tag: "shared" });
});

test("readStores marks selections exceeding the 4 MB budget as too-large", async () => {
  const planStore = page.stores.get("plan");
  planStore.plan.big = "x".repeat(4 * 1024 * 1024 + 100);
  const { result } = await readStores([
    { id: "id", store: "plan", path: ["plan", "id"] },
    { id: "big", store: "plan", path: ["plan", "big"] },
  ]);
  assert.deepEqual(result.values.id, { ok: true, value: "plan_a" });
  assert.deepEqual(result.values.big, { ok: false, reason: "too-large" });
});

test("readStores rejects an invalid API key before reading stores", async () => {
  const reply = await readStores([{ id: "id", store: "plan", path: ["plan", "id"] }], "wrong-key");
  assert.equal(reply.ok, false);
  assert.equal(reply.error.code, "API_KEY_INVALID");
});

test("openScreen moves only when needed and refuses while a dialog is open", async () => {
  const call = (method, options = {}) => storeReaderRequest({ method, params: [{ key: KEY, ...options }] });
  assert.deepEqual((await call("openScreen", { screen: "plan" })).result, { moved: false, route: "/plan/overview" });
  assert.deepEqual((await call("openScreen", { screen: "chanceOfSuccess" })).result, {
    moved: true,
    route: "/chance-of-success",
  });
  install({ route: "/current-finances", dialog: true });
  assert.equal((await call("openScreen", { screen: "plan" })).error.code, "APP_BUSY");
  assert.equal(page.router.currentRoute.value.path, "/current-finances");
});

test("startMonteCarlo refuses when the running flag is unreadable and reads the revision before the click", async () => {
  const call = () => storeReaderRequest({ method: "startMonteCarlo", params: [{ key: KEY }] });
  assert.equal((await call()).error.code, "RUN_UNAVAILABLE");

  let clicks = 0;
  const button = { disabled: false, getClientRects: () => [{}], click: () => (clicks += 1), getAttribute: () => "Re-run" };
  install({ route: "/chance-of-success", button });
  const { result } = await call();
  assert.equal(clicks, 1);
  assert.equal(result.pressed, "Re-run");
  assert.equal(result.runRevisionBefore, 3);

  install({
    route: "/chance-of-success",
    button,
    overrides: { worker: { monteCarloState: { running: true } } },
  });
  assert.equal((await call()).error.code, "RUN_IN_PROGRESS");

  // An unreadable running flag refuses without pressing Run.
  clicks = 0;
  install({ route: "/chance-of-success", button, overrides: { worker: undefined } });
  assert.equal((await call()).error.code, "APP_RESULTS_UNAVAILABLE");
  install({ route: "/chance-of-success", button, overrides: { worker: { monteCarloState: { running: "no" } } } });
  assert.equal((await call()).error.code, "APP_RESULTS_UNAVAILABLE");
  assert.equal(clicks, 0);

  // A click that bumps the revision synchronously does not move the baseline.
  const bumping = {
    ...button,
    click: () => {
      clicks += 1;
      page.stores.get("monte-carlo").montecarlo.runRevision += 1;
    },
  };
  install({ route: "/chance-of-success", button: bumping });
  const bumped = await call();
  assert.equal(clicks, 1);
  assert.equal(bumped.result.runRevisionBefore, 3);
});

test("startMonteCarlo refuses a disabled or hidden Run button without pressing it", async () => {
  const call = () => storeReaderRequest({ method: "startMonteCarlo", params: [{ key: KEY }] });
  let clicks = 0;
  const base = { getAttribute: () => "Run", click: () => (clicks += 1) };

  install({ route: "/chance-of-success", button: { ...base, disabled: true, getClientRects: () => [{}] } });
  const disabled = await call();
  assert.equal(disabled.error.code, "RUN_UNAVAILABLE");
  assert.match(disabled.error.message, /missing or disabled/);

  install({ route: "/chance-of-success", button: { ...base, disabled: false, getClientRects: () => [] } });
  assert.equal((await call()).error.code, "RUN_UNAVAILABLE");

  install({ route: "/chance-of-success" });
  assert.equal((await call()).error.code, "RUN_UNAVAILABLE");
  assert.equal(clicks, 0);
});

test("openScreen supports expanded read-only workspace screens", async () => {
  const call = (screen) => storeReaderRequest({ method: "openScreen", params: [{ key: KEY, screen }] });
  for (const [screen, expectedRoute] of [
    ["home", "/home"],
    ["netWorth", "/net-worth"],
    ["cashFlow", "/cash-flow"],
    ["taxAnalytics", "/tax-analytics"],
    ["reports", "/reports"],
    ["estate", "/estate"],
    ["plans", "/plans"],
  ]) {
    assert.deepEqual((await call(screen)).result, { moved: true, route: expectedRoute });
    assert.deepEqual((await call(screen)).result, { moved: false, route: expectedRoute });
  }
  // Net Worth History and its subpaths are excluded from Net Worth, while sibling entity routes match.
  install({ route: "/net-worth/history" });
  assert.deepEqual((await call("netWorth")).result, { moved: true, route: "/net-worth" });
  install({ route: "/net-worth/history/2025" });
  assert.deepEqual((await call("netWorth")).result, { moved: true, route: "/net-worth" });
  install({ route: "/net-worth/history-import" });
  assert.deepEqual((await call("netWorth")).result, { moved: false, route: "/net-worth/history-import" });

  // Home aliases `/` and `/dashboard` count as Home already being open.
  install({ route: "/" });
  assert.deepEqual((await call("home")).result, { moved: false, route: "/" });
  install({ route: "/dashboard" });
  assert.deepEqual((await call("home")).result, { moved: false, route: "/dashboard" });

  // Newly added screens also honor the open-dialog guard.
  install({ route: "/reports", dialog: true });
  assert.equal((await call("cashFlow")).error.code, "APP_BUSY");
  assert.equal(page.router.currentRoute.value.path, "/reports");
});

test("selectPlan switches active plan via plan store and guards against dialogs, Compare/What If, and active runs", async () => {
  const call = (planId) => storeReaderRequest({ method: "selectPlan", params: [{ key: KEY, planId }] });
  install({ route: "/tax-analytics" });

  assert.deepEqual((await call("plan_a")).result, {
    switched: false,
    previousPlan: { id: "plan_a", name: "Sample plan" },
    activePlan: { id: "plan_a", name: "Sample plan" },
    route: "/tax-analytics",
  });
  assert.deepEqual((await call("plan_b")).result, {
    switched: true,
    previousPlan: { id: "plan_a", name: "Sample plan" },
    activePlan: { id: "plan_b", name: "Early Retirement" },
    route: "/tax-analytics",
  });
  assert.equal(page.stores.get("plan").plan.id, "plan_b");
  assert.equal(page.router.currentRoute.value.path, "/tax-analytics");

  // Unknown planId leaves active plan intact and returns INVALID_INPUT.
  install({ route: "/tax-analytics" });
  assert.equal((await call("missing_plan")).error.code, "INVALID_INPUT");
  assert.equal(page.stores.get("plan").plan.id, "plan_a");
  assert.equal((await call("")).error.code, "INVALID_INPUT");

  // Async selectPlan action that redirects the router reports the post-switch route.
  let asyncPlan = { id: "plan_a", name: "Sample plan" };
  install({
    route: "/tax-analytics",
    overrides: {
      plan: {
        get plan() {
          return asyncPlan;
        },
        async selectPlan(id) {
          asyncPlan = { id, name: "Early Retirement" };
          await page.router.push("/plan/overview");
          return true;
        },
      },
    },
  });
  assert.deepEqual((await call("plan_b")).result, {
    switched: true,
    previousPlan: { id: "plan_a", name: "Sample plan" },
    activePlan: { id: "plan_b", name: "Early Retirement" },
    route: "/plan/overview",
  });

  install({ dialog: true });
  assert.equal((await call("plan_b")).error.code, "APP_BUSY");

  // Test Compare and What If independently, and fail closed on unreadable compare state.
  install({ overrides: { compare: { isComparing: true, isWhatIf: false, compare: { active: false } } } });
  assert.equal((await call("plan_b")).error.code, "APP_BUSY");

  install({ overrides: { compare: { isComparing: false, isWhatIf: true, compare: { active: false } } } });
  assert.equal((await call("plan_b")).error.code, "APP_BUSY");

  install({ overrides: { compare: undefined } });
  assert.equal((await call("plan_b")).error.code, "APP_RESULTS_UNAVAILABLE");

  install({ overrides: { compare: { isComparing: "yes", isWhatIf: false, compare: { active: false } } } });
  assert.equal((await call("plan_b")).error.code, "APP_RESULTS_UNAVAILABLE");

  // Refuse when a Chance of Success run is in flight or its run state cannot be read.
  install({ overrides: { worker: { monteCarloState: { running: true } } } });
  assert.equal((await call("plan_b")).error.code, "RUN_IN_PROGRESS");

  install({ overrides: { worker: undefined } });
  assert.equal((await call("plan_b")).error.code, "APP_RESULTS_UNAVAILABLE");
  assert.equal(page.stores.get("plan").plan.id, "plan_a");

  install({ overrides: { worker: { monteCarloState: { running: "no" } } } });
  assert.equal((await call("plan_b")).error.code, "APP_RESULTS_UNAVAILABLE");
  assert.equal(page.stores.get("plan").plan.id, "plan_a");

  // Refuse when planStore lacks selectPlan or returns truthy without switching.
  install({ overrides: { plan: { plan: { id: "plan_a", name: "Sample plan" } } } });
  assert.equal((await call("plan_b")).error.code, "APP_RESULTS_UNAVAILABLE");

  install({
    overrides: {
      plan: {
        plan: { id: "plan_a", name: "Sample plan" },
        selectPlan: () => true,
      },
    },
  });
  assert.equal((await call("plan_b")).error.code, "APP_RESULTS_UNAVAILABLE");
});

test("openScreen and readStores answer UNKNOWN for requests outside their contract", async () => {
  const openUnknown = await storeReaderRequest({ method: "openScreen", params: [{ key: KEY, screen: "settings" }] });
  assert.equal(openUnknown.ok, false);
  assert.equal(openUnknown.error.code, "UNKNOWN");
  assert.equal(page.router.currentRoute.value.path, "/plan/overview");

  const badSelect = await storeReaderRequest({ method: "readStores", params: [{ key: KEY, select: { id: "x" } }] });
  assert.equal(badSelect.ok, false);
  assert.equal(badSelect.error.code, "UNKNOWN");
});
