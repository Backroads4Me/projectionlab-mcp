// Server interpreters (src/appResults.ts) fed by storeReader.js and compared
// against the frozen legacy appResultsPage.js on the same synthetic store
// fixtures. Every figure is made up.
//
// Run: npm run build && node --test test/app-results.test.mjs

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

process.env.PL_API_KEY = "test-api-key";
process.env.LOG_LEVEL = "error";

const { appResultsRequest } = await import("../dist/appResultsPage.js");
const { storeReaderRequest } = await import("../dist/storeReader.js");
const { readAppState, readProjection, readChanceOfSuccess, readAppBusy } = await import("../dist/appResults.js");
const { registerProjectionTools } = await import("../dist/tools/projection.js");
const { ProjectionLabError } = await import("../dist/errors.js");
const { redactSecrets } = await import("../dist/redact.js");

const KEY = "test-api-key";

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

function install({ route = "/plan/overview", dialog = false, overrides = {} } = {}) {
  const stores = new Map([
    [
      "plan",
      {
        plan: { id: "plan_a", name: "Sample plan", variables: { showFutureDollars: false } },
        simulationRunRevision: 7,
        simulationRun: {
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
    querySelectorAll: () => [],
  };
  globalThis.projectionlabPluginAPI = {
    async validateApiKey({ key }) {
      if (key !== KEY) throw new Error("Invalid API key");
    },
  };
  page = { stores, router };
}

function makeBridges() {
  const toError = (err) => new ProjectionLabError(err.code, err.message, "check page");
  const storeBridge = {
    supportsStoreReads: () => true,
    async readStores(select) {
      const reply = await storeReaderRequest({ method: "readStores", params: [{ key: KEY, select }] });
      if (!reply.ok) throw toError(reply.error);
      return redactSecrets(reply.result, { byName: true });
    },
    async appRequest(method, options = {}) {
      const reply = await storeReaderRequest({ method, params: [{ key: KEY, ...options }] });
      if (!reply.ok) throw toError(reply.error);
      return reply.result;
    },
  };
  const legacyBridge = {
    supportsStoreReads: () => false,
    async appRequest(method, options = {}) {
      const reply = await appResultsRequest({ method, params: [{ key: KEY, ...options }] });
      if (!reply.ok) throw toError(reply.error);
      return reply.result;
    },
  };
  return { storeBridge, legacyBridge };
}

function registerTools(bridge) {
  const tools = new Map();
  registerProjectionTools({ registerTool: (name, _def, handler) => tools.set(name, handler) }, bridge);
  return tools;
}

const parseTool = (res) => JSON.parse(res.content[0].text);

beforeEach(() => install());

test("appState matches legacy output across screens, compare states, and revisions", async () => {
  const { storeBridge, legacyBridge } = makeBridges();
  assert.deepEqual(await readAppState(storeBridge), await readAppState(legacyBridge));

  install({ route: "/plan/settings/general" });
  const settingsState = await readAppState(storeBridge);
  assert.equal(settingsState.planScreen, false);
  assert.deepEqual(settingsState, await readAppState(legacyBridge));

  install({ overrides: { compare: { isComparing: false, isWhatIf: false } } });
  assert.deepEqual(await readAppState(storeBridge), await readAppState(legacyBridge));

  install({ overrides: { compare: { isComparing: true, isWhatIf: false } } });
  assert.deepEqual(await readAppState(storeBridge), await readAppState(legacyBridge));
});

test("readAppState refuses a missing store with APP_RESULTS_UNAVAILABLE", async () => {
  const { storeBridge, legacyBridge } = makeBridges();
  page.stores.delete("worker");
  await assert.rejects(readAppState(storeBridge), { code: "APP_RESULTS_UNAVAILABLE" });
  await assert.rejects(readAppState(legacyBridge), { code: "APP_RESULTS_UNAVAILABLE" });
});

test("readProjection matches legacy output for rows, fields, dotted paths, selectors, and Compare", async () => {
  const { storeBridge, legacyBridge } = makeBridges();

  // Basic + simple fields
  assert.deepEqual(
    await readProjection(storeBridge, { fields: ["wr", "endingValues", "nope"] }),
    await readProjection(legacyBridge, { fields: ["wr", "endingValues", "nope"] }),
  );

  // Category selectors + dotted paths + summary.* guard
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
  const fieldOpts = {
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
  };
  const projNew = await readProjection(storeBridge, fieldOpts);
  const projOld = await readProjection(legacyBridge, fieldOpts);
  assert.deepEqual(projNew, projOld);

  // Secret-named field segments read as null instead of failing the whole read
  const secretOpts = { fields: ["apiToken", "token.x", "income.token", "filerVariables.password"] };
  const secretNew = await readProjection(storeBridge, secretOpts);
  assert.deepEqual(secretNew, await readProjection(legacyBridge, secretOpts));
  assert.equal(secretNew.years[0].apiToken, null);
  assert.deepEqual(secretNew.years[0]["income.token"], []);

  // Filtered years + Compare active
  const reference = { ...page.stores.get("plan").simulationRun, data: rows().slice(1) };
  install({
    overrides: {
      compare: { isComparing: true, isWhatIf: true, compare: { active: true, type: "plan", referenceName: "Copy", simulationRun: reference } },
    },
  });
  assert.deepEqual(
    await readProjection(storeBridge, { fromYear: 2031, toYear: 2031 }),
    await readProjection(legacyBridge, { fromYear: 2031, toYear: 2031 }),
  );

  // Compare reference has not run yet
  install({
    overrides: {
      compare: { isComparing: true, isWhatIf: false, compare: { active: true, type: "plan", referenceName: "Copy", simulationRun: { data: [] } } },
    },
  });
  assert.deepEqual(await readProjection(storeBridge), await readProjection(legacyBridge));
});

test("readProjection refuses unreadable Compare rows and absent runs", async () => {
  const { storeBridge, legacyBridge } = makeBridges();
  install({
    overrides: {
      compare: { isComparing: true, isWhatIf: false, compare: { active: true, type: "plan", referenceName: "Copy", simulationRun: { data: [{ calendarYear: "x" }] } } },
    },
  });
  await assert.rejects(readProjection(storeBridge), { code: "APP_RESULTS_UNAVAILABLE" });
  await assert.rejects(readProjection(legacyBridge), { code: "APP_RESULTS_UNAVAILABLE" });

  install();
  page.stores.get("plan").simulationRun = null;
  await assert.rejects(readProjection(storeBridge), { code: "RUN_UNAVAILABLE" });
  await assert.rejects(readProjection(legacyBridge), { code: "RUN_UNAVAILABLE" });
});

test("readChanceOfSuccess matches legacy output across normal, dirty, running, no-results, gated, and missing-chart cases", async () => {
  const { storeBridge, legacyBridge } = makeBridges();

  assert.deepEqual(await readChanceOfSuccess(storeBridge), await readChanceOfSuccess(legacyBridge));
  assert.deepEqual(
    await readChanceOfSuccess(storeBridge, { metric: "netWorth", percentiles: ["Median"], fromYear: 2031, toYear: 2032 }),
    await readChanceOfSuccess(legacyBridge, { metric: "netWorth", percentiles: ["Median"], fromYear: 2031, toYear: 2032 }),
  );

  page.stores.get("monte-carlo").montecarlo.dirty = true;
  assert.deepEqual(await readChanceOfSuccess(storeBridge), await readChanceOfSuccess(legacyBridge));

  await assert.rejects(readChanceOfSuccess(storeBridge, { metric: "nothing" }), /Charts: netWorth/);
  await assert.rejects(readChanceOfSuccess(legacyBridge, { metric: "nothing" }), /Charts: netWorth/);

  // Running
  page.stores.get("worker").monteCarloState.running = true;
  page.stores.get("worker").monteCarloState.completedTrialCount = 2;
  assert.deepEqual(await readChanceOfSuccess(storeBridge), await readChanceOfSuccess(legacyBridge));

  // Not yet run
  page.stores.get("worker").monteCarloState.running = false;
  page.stores.get("worker").monteCarloState.completedTrialCount = 4;
  page.stores.get("monte-carlo").montecarlo.trialResults = [];
  assert.deepEqual(await readChanceOfSuccess(storeBridge), await readChanceOfSuccess(legacyBridge));

  // Gated account
  page.stores.get("monte-carlo").montecarlo.trialResults = [{}];
  page.stores.get("account").hasAllFeatures = false;
  assert.deepEqual(await readChanceOfSuccess(storeBridge), await readChanceOfSuccess(legacyBridge));
});

test("readChanceOfSuccess leaves out the starting-balance row that shares its year with the first projected year", async () => {
  const { storeBridge } = makeBridges();
  page.stores.get("plan").simulationRun.data[0].calendarYear = 2031;

  const full = await readChanceOfSuccess(storeBridge, { metric: "netWorth", percentiles: ["Median"] });
  assert.deepEqual(
    full.percentiles.netWorth.map((entry) => [entry.year, entry.values.Median]),
    [[2031, 200], [2032, null]],
  );

  const ranged = await readChanceOfSuccess(storeBridge, { metric: "netWorth", percentiles: ["Median"], fromYear: 2031, toYear: 2031 });
  assert.deepEqual(ranged.percentiles.netWorth.map((entry) => [entry.year, entry.values.Median]), [[2031, 200]]);
});

test("readChanceOfSuccess keeps a first row with its own year", async () => {
  const { storeBridge } = makeBridges();
  const result = await readChanceOfSuccess(storeBridge, { metric: "netWorth", percentiles: ["Median"] });
  assert.deepEqual(result.percentiles.netWorth[0].values.Median, 100);
});

test("account gate and missing account behave identically through projection tools", async () => {
  const { storeBridge, legacyBridge } = makeBridges();
  const newTools = registerTools(storeBridge);
  const oldTools = registerTools(legacyBridge);

  page.stores.get("account").hasAllFeatures = false;
  assert.deepEqual(
    parseTool(await newTools.get("projectionlab_get_projection")({})),
    parseTool(await oldTools.get("projectionlab_get_projection")({})),
  );
  assert.deepEqual(
    parseTool(await newTools.get("projectionlab_get_chance_of_success")({})),
    parseTool(await oldTools.get("projectionlab_get_chance_of_success")({})),
  );

  page.stores.delete("account");
  assert.deepEqual(await readAppState(storeBridge), await readAppState(legacyBridge));
  await assert.rejects(readProjection(storeBridge), { code: "APP_RESULTS_UNAVAILABLE" });
  await assert.rejects(readChanceOfSuccess(storeBridge), { code: "APP_RESULTS_UNAVAILABLE" });
});

test("readAppBusy reads Compare, What If, and revisions via readStores", async () => {
  const { storeBridge } = makeBridges();
  const busy = await readAppBusy({
    hasStoreReads: true,
    hasAppResults: false,
    callReadStores: (select) => storeBridge.readStores(select),
    callAppState: async () => {
      throw new Error("should not call appState");
    },
  });
  assert.deepEqual(busy, {
    comparing: false,
    whatIf: false,
    context: { projection: { planId: "plan_a", revision: 7 }, chanceOfSuccessRunRevision: 3 },
  });

  install({ overrides: { compare: { isComparing: true, isWhatIf: true } } });
  const whatIfBusy = await readAppBusy({
    hasStoreReads: true,
    hasAppResults: false,
    callReadStores: (select) => storeBridge.readStores(select),
    callAppState: async () => {
      throw new Error("should not call appState");
    },
  });
  assert.equal(whatIfBusy.comparing, true);
  assert.equal(whatIfBusy.whatIf, true);
});

function withEntries(bridge, entries) {
  return {
    ...bridge,
    async readStores(select) {
      const res = await bridge.readStores(select);
      for (const [id, entry] of Object.entries(entries)) {
        if (id in res.values) res.values[id] = entry;
      }
      return res;
    },
  };
}

test("the app busy read ignores plan and Monte Carlo store errors", async () => {
  const { storeBridge } = makeBridges();
  const withPlanErrors = withEntries(storeBridge, {
    planId: { ok: false, reason: "too-large" },
    simRev: { ok: false, reason: "too-large" },
    mcRunRev: { ok: false, reason: "too-large" },
    isComparing: { ok: true, value: true },
    isWhatIf: { ok: true, value: true },
    cmpActive: { ok: true, value: false },
  });
  const read = (bridge) =>
    readAppBusy({
      hasStoreReads: true,
      hasAppResults: false,
      callReadStores: (select) => bridge.readStores(select),
      callAppState: async () => {
        throw new Error("should not call appState");
      },
    });

  const busy = await read(withPlanErrors);
  assert.deepEqual(busy, { comparing: true, whatIf: true, context: {} });

  const withCompareError = withEntries(storeBridge, {
    isComparing: { ok: false, reason: "too-large" },
  });
  assert.equal(await read(withCompareError), null);
});

test("readProjection checks the comparison's selections only while comparing", async () => {
  const { storeBridge } = makeBridges();
  const oversized = withEntries(storeBridge, { cmpRows: { ok: false, reason: "too-large" } });
  assert.deepEqual(await readProjection(oversized), await readProjection(storeBridge));

  install({
    overrides: {
      compare: { isComparing: true, isWhatIf: false, compare: { active: true, type: "plan", referenceName: "Copy", simulationRun: { data: rows() } } },
    },
  });
  await assert.rejects(readProjection(oversized), { code: "APP_RESULTS_UNAVAILABLE", message: /cmpRows/ });
});

test("readChanceOfSuccess reports status before it checks the results selections", async () => {
  const { storeBridge } = makeBridges();
  const oversized = withEntries(storeBridge, { mcPlots: { ok: false, reason: "too-large" } });
  await assert.rejects(readChanceOfSuccess(oversized), { code: "APP_RESULTS_UNAVAILABLE", message: /mcPlots/ });

  page.stores.get("worker").monteCarloState.running = true;
  page.stores.get("worker").monteCarloState.completedTrialCount = 2;
  const running = await readChanceOfSuccess(oversized);
  assert.equal(running.running, true);
  assert.equal(running.completedTrials, 2);
  assert.deepEqual(running, await readChanceOfSuccess(storeBridge));
});

test("a Compare state the reader cannot parse is refused, and the write gate fails open", async () => {
  const { storeBridge, legacyBridge } = makeBridges();
  install({ overrides: { compare: { compare: "on" } } });
  for (const bridge of [storeBridge, legacyBridge]) {
    await assert.rejects(readAppState(bridge), { code: "APP_RESULTS_UNAVAILABLE" });
    await assert.rejects(readProjection(bridge), { code: "APP_RESULTS_UNAVAILABLE" });
  }

  install({ overrides: { compare: { isComparing: "yes", isWhatIf: false, compare: { active: false } } } });
  await assert.rejects(readAppState(storeBridge), { code: "APP_RESULTS_UNAVAILABLE", message: /compare state/ });
  const busy = await readAppBusy({
    hasStoreReads: true,
    hasAppResults: false,
    callReadStores: (select) => storeBridge.readStores(select),
    callAppState: async () => {
      throw new Error("should not call appState");
    },
  });
  assert.equal(busy, null);
});
