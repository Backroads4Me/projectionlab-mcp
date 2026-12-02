// The page code that reads ProjectionLab's results, run against made-up
// Pinia stores in the shapes ProjectionLab 5 uses. Every figure is made up.
//
// Run: npm run build && node --test test/app-results-page.test.mjs

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

const { appResultsRequest } = await import("../dist/appResultsPage.js");

const KEY = "test-api-key";

/** Three yearly rows: a partial first year, then whole years. */
function rows() {
  const row = (yearIndex, yearXVal, netWorth) => ({
    calendarYear: 2030 + yearIndex,
    yearIndex,
    yearXVal,
    age: 40 + yearIndex,
    spouseAge: null,
    shortfall: 0,
    endingValues: { a: yearIndex },
    summary: {
      netWorth: { total: netWorth },
      liquidNetWorth: { total: netWorth / 2 },
      income: { total: 5 },
      spending: { total: 4 },
      taxes: { total: 1 },
      wr: { total: 0.04 },
    },
  });
  return [row(0, 0.5, 100), row(1, 1, 200), row(2, 2, 300)];
}

let page;

function install({ route = "/plan/overview", dialog = false, button = null, overrides = {} } = {}) {
  const stores = new Map([
    [
      "plan",
      {
        plan: { id: "plan_a", name: "Sample plan", variables: { showFutureDollars: false } },
        simulationRunRevision: 7,
        simulationRun: {
          // ProjectionLab 5.0.0 leaves a run's own flag false on every tier.
          _meta: {
            hasAllFeatures: false,
            retirementYearXVal: 1,
            endOfPlanYearIndex: 2,
            netWorthAtRetirement: 200,
            finalNetWorth: 300,
            finalNetLegacy: 290,
          },
          _inflation: { cumulative: [1, 1.02, 1.04] },
          outcome: { status: "succeeded", succeeded: true },
          notableEvents: [{ name: "Retire", yearXVal: 1, critical: true }],
          data: rows(),
        },
      },
    ],
    ["account", { hasAllFeatures: true }],
    ["compare", { isComparing: false, isWhatIf: false, compare: { active: false } }],
    [
      "monte-carlo",
      {
        montecarlo: {
          runRevision: 3,
          dirty: false,
          rerunRequired: false,
          trialResults: [{}],
          lastRunConfig: { trials: 4, mode: "historical", nested: { skip: true } },
          percentilePlots: {
            netWorth: {
              datasets: [
                { label: "Top 10%", data: [{ x: 0.5, y: 150 }, { x: 1, y: 260 }, { x: 2, y: 400 }] },
                { label: "Median", data: [{ x: 0.5, y: 100 }, { x: 1, y: 200 }, { x: 2, y: 300, inapplicable: true }] },
                { label: "Top 1%", data: [{ x: 0.5, y: 999 }] },
              ],
            },
          },
          milestoneTable: {
            headers: [{ title: "Name", value: "name" }, { title: "Median", value: "%-50" }],
            items: [{ name: "Retire", completionRate: 0.75, "%-50": 1 }],
          },
        },
      },
    ],
    [
      "worker",
      { monteCarloState: { running: false, completedTrialCount: 4, totalTrialCount: 4, stats: { succeeded: 3, failed: 1 } } },
    ],
  ]);
  for (const [id, value] of Object.entries(overrides)) stores.set(id, value);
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

const call = (method, options = {}) => appResultsRequest({ method, params: [{ key: KEY, ...options }] });

beforeEach(() => install());

test("appState reports the screen, modes, plan and revisions", async () => {
  const { ok, result } = await call("appState");
  assert.equal(ok, true);
  assert.equal(result.planScreen, true);
  assert.equal(result.chanceOfSuccessScreen, false);
  assert.deepEqual(result.activePlan, { id: "plan_a", name: "Sample plan" });
  assert.deepEqual(result.projection, { present: true, revision: 7, allFeatures: true });
  assert.equal(result.monteCarlo.runRevision, 3);
  assert.equal(result.monteCarlo.completedTrials, 4);
});

test("Plan Settings is not a plan screen", async () => {
  install({ route: "/plan/settings/general" });
  assert.equal((await call("appState")).result.planScreen, false);
});

test("a wrong key reads nothing", async () => {
  const reply = await appResultsRequest({ method: "appState", params: [{ key: "wrong" }] });
  assert.deepEqual(reply.ok, false);
  assert.equal(reply.error.code, "API_KEY_INVALID");
});

test("a missing store answers APP_RESULTS_UNAVAILABLE", async () => {
  page.stores.delete("worker");
  const reply = await call("appState");
  assert.equal(reply.error.code, "APP_RESULTS_UNAVAILABLE");
});

test("getProjection maps chart x values to years and reads the user's units", async () => {
  const { result } = await call("getProjection", { fields: ["wr", "endingValues", "nope"] });
  assert.equal(result.dollars, "today");
  assert.equal(result.noInflation, false);
  assert.deepEqual(result.retirement, { year: 2031, age: 41, spouseAge: null });
  assert.deepEqual(result.endOfPlan, { year: 2032, age: 42, spouseAge: null });
  assert.equal(result.finalNetWorth, 300);
  assert.equal(result.outcome.status, "succeeded");
  assert.equal(result.outcome.failed, false);
  assert.deepEqual(result.milestones, [{ name: "Retire", year: 2031, age: 41, spouseAge: null, critical: true, end: false }]);
  assert.equal(result.years.length, 3);
  assert.deepEqual(result.years[0], {
    year: 2030,
    age: 40,
    spouseAge: null,
    netWorth: 100,
    liquidNetWorth: 50,
    income: 5,
    spending: 4,
    taxes: 1,
    shortfall: 0,
    wr: 0.04,
    endingValues: { a: 0 },
    nope: null,
  });
  assert.equal(result.compare, null);
});

test("getProjection lists a category's line items by selector and reads dotted row paths", async () => {
  const first = page.stores.get("plan").simulationRun.data[0];
  first.summary.subsidies = {
    total: 30,
    events: [
      { id: "acaMagi", name: "ACA MAGI", section: "total", amount: 70, excludeFromTotal: true },
      { id: "acaSubsidies", name: "ACA Subsidies", amount: 30, creditType: "acaSubsidies" },
    ],
  };
  first.summary.taxableIncome = {
    total: 0,
    events: [],
    sections: {
      taxCredits: {
        events: [{ id: "acaPremiumTaxCredit:total", name: "ACA Premium Tax Credit", amount: 30, section: "total" }],
      },
    },
  };
  first.summary.income.events = [
    { id: "rothConversion:acct_1", name: "Roth Conversion", type: "rothConversions", amount: 9 },
    { id: "salary_1", name: "Salary", type: "salary", amount: 5 },
  ];
  first.filerVariables = { total: { irmaaMagi: 60 } };
  const { result } = await call("getProjection", {
    fields: [
      "subsidies.acaSubsidies",
      "subsidies.acaMagi",
      "taxableIncome.acaPremiumTaxCredit",
      "income.rothConversions",
      "income.*",
      "filerVariables.total.irmaaMagi",
      "filerVariables.total.missing",
      "summary.netWorth",
    ],
  });
  const year = result.years[0];
  assert.deepEqual(year["subsidies.acaSubsidies"], [
    { id: "acaSubsidies", name: "ACA Subsidies", type: null, section: null, amount: 30 },
  ]);
  assert.equal(year["subsidies.acaMagi"][0].amount, 70);
  assert.deepEqual(year["taxableIncome.acaPremiumTaxCredit"], [
    { id: "acaPremiumTaxCredit:total", name: "ACA Premium Tax Credit", type: null, section: "total", amount: 30 },
  ]);
  assert.deepEqual(year["income.rothConversions"].map((item) => item.amount), [9]);
  assert.equal(year["income.*"].length, 2);
  assert.equal(year["filerVariables.total.irmaaMagi"], 60);
  assert.equal(year["filerVariables.total.missing"], null);
  assert.equal(year["summary.netWorth"], null);
  assert.deepEqual(result.years[1]["subsidies.acaSubsidies"], null);
});

test("getProjection filters years and carries the Compare reference's projection", async () => {
  const reference = { ...page.stores.get("plan").simulationRun, data: rows().slice(1) };
  install({ overrides: { compare: { isComparing: true, isWhatIf: true, compare: { active: true, type: "plan", referenceName: "Copy", simulationRun: reference } } } });
  const { result } = await call("getProjection", { fromYear: 2031, toYear: 2031 });
  assert.deepEqual(result.years.map((year) => year.year), [2031]);
  assert.equal(result.compare.referenceName, "Copy");
  assert.equal(result.compare.whatIf, true);
  assert.deepEqual(result.compare.years.map((year) => year.year), [2031]);
});

test("getProjection reads while the Compare reference has not run yet", async () => {
  install({ overrides: { compare: { isComparing: true, isWhatIf: false, compare: { active: true, type: "plan", referenceName: "Copy", simulationRun: { data: [] } } } } });
  const { result } = await call("getProjection");
  assert.equal(result.compare.referenceName, "Copy");
  assert.equal(result.compare.years, null);
  assert.ok(result.years.length > 0);
});

test("appState reads a compare store with no comparison state as Compare off", async () => {
  install({ overrides: { compare: { isComparing: false, isWhatIf: false } } });
  const { result } = await call("appState");
  assert.equal(result.comparing, false);
  assert.equal(result.whatIf, false);
  install({ overrides: { compare: { isComparing: true, isWhatIf: false } } });
  assert.equal((await call("appState")).result.comparing, true);
});

test("appState refuses comparison state it cannot parse", async () => {
  install({ overrides: { compare: { isComparing: false, isWhatIf: false, compare: "on" } } });
  const { error } = await call("appState");
  assert.equal(error.code, "APP_RESULTS_UNAVAILABLE");
});

test("getProjection refuses a Compare reference with unreadable rows", async () => {
  install({ overrides: { compare: { isComparing: true, isWhatIf: false, compare: { active: true, type: "plan", referenceName: "Copy", simulationRun: { data: [{ calendarYear: "x" }] } } } } });
  const { error } = await call("getProjection");
  assert.equal(error.code, "APP_RESULTS_UNAVAILABLE");
});

test("getProjection without a run answers RUN_UNAVAILABLE", async () => {
  page.stores.get("plan").simulationRun = null;
  assert.equal((await call("getProjection")).error.code, "RUN_UNAVAILABLE");
});

test("getMonteCarlo reads the gauge, bands, milestone years and run settings", async () => {
  const { result } = await call("getMonteCarlo");
  assert.equal(result.ran, true);
  assert.equal(result.stale, false);
  assert.equal(result.chanceOfSuccessPercent, 75);
  assert.equal(result.trials, 4);
  assert.equal(result.dollars, "today");
  // The default labels leave out Top 1%; an inapplicable point reads null.
  assert.deepEqual(result.percentiles.netWorth, [
    { year: 2030, age: 40, spouseAge: null, values: { "Top 10%": 150, Median: 100 } },
    { year: 2031, age: 41, spouseAge: null, values: { "Top 10%": 260, Median: 200 } },
    { year: 2032, age: 42, spouseAge: null, values: { "Top 10%": 400, Median: null } },
  ]);
  assert.deepEqual(result.milestones, [{ name: "Retire", occurrenceRate: 0.75, years: { Median: 2031 } }]);
  assert.deepEqual(result.runConfig, { trials: 4, mode: "historical" });
});

test("getMonteCarlo marks a run ProjectionLab flags as dirty stale, and gates a limited account", async () => {
  page.stores.get("monte-carlo").montecarlo.dirty = true;
  assert.equal((await call("getMonteCarlo")).result.stale, true);
  page.stores.get("account").hasAllFeatures = false;
  const gated = (await call("getMonteCarlo")).result;
  assert.equal(gated.gated, true);
  assert.equal(gated.chanceOfSuccessPercent, undefined);
});

test("the account store, not the run, says whether the account has all features", async () => {
  assert.equal((await call("appState")).result.projection.allFeatures, true);
  assert.equal((await call("getProjection")).result.allFeatures, true);
  page.stores.get("account").hasAllFeatures = false;
  assert.equal((await call("appState")).result.projection.allFeatures, false);
  assert.equal((await call("getProjection")).result.allFeatures, false);
  // Unreadable: appState says null, and the results reads refuse.
  page.stores.delete("account");
  assert.equal((await call("appState")).result.projection.allFeatures, null);
  assert.equal((await call("getProjection")).error.code, "APP_RESULTS_UNAVAILABLE");
  assert.equal((await call("getMonteCarlo")).error.code, "APP_RESULTS_UNAVAILABLE");
});

test("getMonteCarlo names the charts when asked for one that is not there", async () => {
  const reply = await call("getMonteCarlo", { metric: "nothing" });
  assert.equal(reply.error.code, "APP_RESULTS_UNAVAILABLE");
  assert.match(reply.error.message, /Charts: netWorth/);
});

test("openScreen moves only when needed and never past an open dialog", async () => {
  assert.deepEqual((await call("openScreen", { screen: "plan" })).result, { moved: false, route: "/plan/overview" });
  assert.deepEqual((await call("openScreen", { screen: "chanceOfSuccess" })).result, {
    moved: true,
    route: "/chance-of-success",
  });
  install({ route: "/current-finances", dialog: true });
  assert.equal((await call("openScreen", { screen: "plan" })).error.code, "APP_BUSY");
  assert.equal(page.router.currentRoute.value.path, "/current-finances");
});

test("startMonteCarlo presses an enabled, visible Run button on its screen", async () => {
  assert.equal((await call("startMonteCarlo")).error.code, "RUN_UNAVAILABLE");

  let clicks = 0;
  const button = { disabled: false, getClientRects: () => [{}], click: () => (clicks += 1), getAttribute: () => "Re-run" };
  install({ route: "/chance-of-success", button });
  const { result } = await call("startMonteCarlo");
  assert.equal(clicks, 1);
  assert.equal(result.pressed, "Re-run");
  assert.equal(result.runRevisionBefore, 3);

  install({ route: "/chance-of-success", button: { ...button, disabled: true } });
  assert.equal((await call("startMonteCarlo")).error.code, "RUN_UNAVAILABLE");

  install({ route: "/chance-of-success", button: { ...button, getClientRects: () => [] } });
  assert.equal((await call("startMonteCarlo")).error.code, "RUN_UNAVAILABLE");

  install({
    route: "/chance-of-success",
    button,
    overrides: { worker: { monteCarloState: { running: true, totalTrialCount: 4, stats: { succeeded: 0, failed: 0 } } } },
  });
  assert.equal((await call("startMonteCarlo")).error.code, "RUN_IN_PROGRESS");
});
