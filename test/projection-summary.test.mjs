// Deterministic rollups and milestone-bounded phases for get_projection.
//
// Run: npm run build && node --test test/projection-summary.test.mjs

import assert from "node:assert/strict";
import test from "node:test";

process.env.LOG_LEVEL = "error";

const { computeRollups, computePhases } = await import("../dist/projectionSummary.js");
const { registerProjectionTools } = await import("../dist/tools/projection.js");

const PLAN = { id: "plan_a", name: "Sample plan" };

const ROWS = [
  { year: 2030, age: 40, spouseAge: 38, netWorth: 100, liquidNetWorth: 50, income: 80, spending: 60, taxes: 10, shortfall: 0 },
  { year: 2031, age: 41, spouseAge: 39, netWorth: 70, liquidNetWorth: 40, income: 80, spending: 80, taxes: 12, shortfall: 15 },
  { year: 2032, age: 42, spouseAge: 40, netWorth: 90, liquidNetWorth: 30, income: 70, spending: 70, taxes: 20, shortfall: 5 },
  { year: 2033, age: 43, spouseAge: 41, netWorth: 120, liquidNetWorth: 90, income: 60, spending: 50, taxes: 8, shortfall: null },
];

test("computeRollups totals, shortfall years and extremes", () => {
  const rollups = computeRollups(ROWS);
  assert.equal(rollups.yearCount, 4);
  assert.equal(rollups.firstYear, 2030);
  assert.equal(rollups.lastYear, 2033);
  assert.deepEqual(rollups.totals, { income: 290, spending: 260, taxes: 50, shortfall: 20 });
  assert.equal(rollups.shortfallYears.count, 2);
  assert.deepEqual(rollups.shortfallYears.first, { year: 2031, age: 41, spouseAge: 39, amount: 15 });
  assert.deepEqual(rollups.shortfallYears.worst, { year: 2031, age: 41, spouseAge: 39, amount: 15 });
  assert.deepEqual(rollups.extremes.minNetWorth, { year: 2031, age: 41, spouseAge: 39, amount: 70 });
  assert.deepEqual(rollups.extremes.minLiquidNetWorth, { year: 2032, age: 42, spouseAge: 40, amount: 30 });
  assert.deepEqual(rollups.extremes.maxTaxes, { year: 2032, age: 42, spouseAge: 40, amount: 20 });
  assert.deepEqual(rollups.extremes.maxSpending, { year: 2031, age: 41, spouseAge: 39, amount: 80 });
});

test("computeRollups handles empty rows", () => {
  const rollups = computeRollups([]);
  assert.equal(rollups.yearCount, 0);
  assert.equal(rollups.firstYear, null);
  assert.equal(rollups.lastYear, null);
  assert.deepEqual(rollups.totals, { income: 0, spending: 0, taxes: 0, shortfall: 0 });
  assert.equal(rollups.shortfallYears.first, null);
  assert.equal(rollups.extremes.minNetWorth, null);
});

// ProjectionLab's first row is the starting-balance snapshot, sharing its
// calendar year with the first projected year.
const START_ROW = { year: 2030, age: 40, spouseAge: 38, netWorth: 10, liquidNetWorth: 5, income: 0, spending: 0, taxes: 0, shortfall: 0 };

test("computeRollups leaves out the starting-balance row", () => {
  const rollups = computeRollups([START_ROW, ...ROWS]);
  assert.equal(rollups.yearCount, 4);
  assert.equal(rollups.firstYear, 2030);
  assert.deepEqual(rollups.totals, { income: 290, spending: 260, taxes: 50, shortfall: 20 });
  assert.deepEqual(rollups.extremes.minNetWorth, { year: 2031, age: 41, spouseAge: 39, amount: 70 });
});

test("computePhases leaves out the starting-balance row", () => {
  const phases = computePhases([START_ROW, ...ROWS], [{ name: "Retire", year: 2031, critical: true, end: false }]);
  assert.deepEqual(phases.map((p) => p.label), ["Start to Retire", "Retire to End of Plan"]);
  assert.equal(phases[0].yearCount, 1);
  assert.deepEqual(phases[0].averages, { income: 80, spending: 60, taxes: 10 });
  assert.equal(phases[1].yearCount, 3);
});

test("computeRollups keeps a single first-year row", () => {
  assert.equal(computeRollups([START_ROW]).yearCount, 1);
  assert.equal(computeRollups(ROWS.slice(1)).yearCount, 3);
});

test("computePhases with no interior boundaries is one Full Plan chapter", () => {
  const phases = computePhases(ROWS, []);
  assert.equal(phases.length, 1);
  assert.equal(phases[0].label, "Full Plan");
  assert.equal(phases[0].fromYear, 2030);
  assert.equal(phases[0].toYear, 2033);
  assert.equal(phases[0].yearCount, 4);
  assert.equal(phases[0].endingNetWorth, 120);
  assert.equal(phases[0].shortfallYearCount, 2);
  assert.equal(phases[0].averages.income, 72.5);
});

test("computePhases splits at critical interior milestones and groups same-year names", () => {
  const milestones = [
    { name: "Retire", year: 2032, critical: true, end: false },
    { name: "Downsize", year: 2032, critical: true, end: false },
    { name: "Before start", year: 2030, critical: true, end: false },
    { name: "After end", year: 2035, critical: true, end: false },
    { name: "Not critical", year: 2031, critical: false, end: false },
    { name: "Event end", year: 2031, critical: true, end: true },
  ];
  const phases = computePhases(ROWS, milestones);
  assert.deepEqual(phases.map((p) => p.label), ["Start to Retire / Downsize", "Retire / Downsize to End of Plan"]);
  assert.equal(phases[0].fromYear, 2030);
  assert.equal(phases[0].toYear, 2031);
  assert.equal(phases[0].yearCount, 2);
  assert.equal(phases[0].totals.income, 160);
  assert.equal(phases[0].totals.shortfall, 15);
  assert.equal(phases[0].endingNetWorth, 70);
  assert.equal(phases[1].fromYear, 2032);
  assert.equal(phases[1].toYear, 2033);
  assert.equal(phases[1].yearCount, 2);
  assert.equal(phases[1].averages.taxes, 14);
});

test("computePhases labels a partial window with its actual years", () => {
  const partial = computePhases(ROWS.slice(1), [], {
    planStartYear: 2030,
    planEndYear: 2033,
  });
  assert.equal(partial.length, 1);
  assert.equal(partial[0].label, "2031 to 2033");
  assert.equal(partial[0].fromYear, 2031);
  assert.equal(partial[0].toYear, 2033);

  const milestones = [{ name: "Retire", year: 2032, critical: true, end: false }];
  const withBoundary = computePhases(ROWS.slice(1), milestones, {
    planStartYear: 2030,
    planEndYear: 2033,
  });
  assert.deepEqual(
    withBoundary.map((phase) => phase.label),
    ["2031 to Retire", "Retire to End of Plan"],
  );

  const cutAtEnd = computePhases(ROWS.slice(0, 3), milestones, {
    planStartYear: 2030,
    planEndYear: 2033,
  });
  assert.deepEqual(
    cutAtEnd.map((phase) => phase.label),
    ["Start to Retire", "Retire to 2032"],
  );
});

test("computePhases keeps whole-plan labels when rows run past the end-of-plan year", () => {
  const full = computePhases(ROWS, [], { planStartYear: 2030, planEndYear: 2032 });
  assert.equal(full.length, 1);
  assert.equal(full[0].label, "Full Plan");

  const milestones = [{ name: "Retire", year: 2032, critical: true, end: false }];
  const withBoundary = computePhases(ROWS, milestones, { planStartYear: 2030, planEndYear: 2032 });
  assert.deepEqual(
    withBoundary.map((phase) => phase.label),
    ["Start to Retire", "Retire to End of Plan"],
  );
});

function projectionRead(overrides = {}) {
  return {
    plan: PLAN,
    route: "/plan/overview",
    revision: 4,
    allFeatures: true,
    dollars: "today",
    noInflation: false,
    outcome: { status: "succeeded" },
    start: { year: 2030, age: 40, spouseAge: null },
    retirement: { year: 2050, age: 60, spouseAge: null },
    endOfPlan: { year: 2033, age: 43, spouseAge: null },
    netWorthAtRetirement: 1000,
    finalNetWorth: 2000,
    finalNetLegacy: 1900,
    years: ROWS,
    milestones: [{ name: "Retire", year: 2032, critical: true, end: false }],
    compare: { referenceName: "Other", whatIf: false, type: "plan", years: [{ year: 2030, netWorth: 1 }] },
    ...overrides,
  };
}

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

function register(bridge) {
  const tools = new Map();
  registerProjectionTools({ registerTool: (name, _def, handler) => tools.set(name, handler) }, bridge);
  return tools;
}

function scripted(read = projectionRead()) {
  return {
    async appRequest(method) {
      if (method === "appState") return appState();
      if (method === "getProjection") return read;
      throw new Error(`unexpected ${method}`);
    },
  };
}

const parse = (result) => JSON.parse(result.content[0].text);

test("get_projection always returns rollups, and phases on request", async () => {
  const bridge = scripted();
  const tool = register(bridge).get("projectionlab_get_projection");
  const plain = parse(await tool({}));
  assert.equal(plain.rollups.yearCount, 4);
  assert.equal(plain.rollups.totals.shortfall, 20);
  assert.equal(plain.phases, undefined);
  assert.ok(Array.isArray(plain.years));

  const grouped = parse(await tool({ groupByPhase: true }));
  assert.deepEqual(grouped.phases.map((p) => p.label), ["Start to Retire", "Retire to End of Plan"]);
  assert.ok(Array.isArray(grouped.years));
});

test("get_projection phase labels use the plan boundaries for a partial year window", async () => {
  const partial = projectionRead({ years: ROWS.slice(1) });
  const grouped = parse(
    await register(scripted(partial)).get("projectionlab_get_projection")({ groupByPhase: true }),
  );
  assert.deepEqual(
    grouped.phases.map((phase) => phase.label),
    ["2031 to Retire", "Retire to End of Plan"],
  );
});

test("get_projection omitYears removes yearly rows and marks yearsOmitted", async () => {
  const result = parse(await register(scripted()).get("projectionlab_get_projection")({ groupByPhase: true, omitYears: true }));
  assert.equal(result.yearsOmitted, true);
  assert.equal(result.years, undefined);
  assert.equal(result.compare.years, undefined);
  assert.equal(result.compare.referenceName, "Other");
  assert.equal(result.phases.length, 2);
  assert.equal(result.rollups.totals.taxes, 50);
});

test("omitYears without groupByPhase is refused before reading the page", async () => {
  const calls = [];
  const bridge = {
    async appRequest(method) {
      calls.push(method);
      return appState();
    },
  };
  const result = await register(bridge).get("projectionlab_get_projection")({ omitYears: true });
  assert.equal(result.isError, true);
  assert.equal(parse(result).error, "INVALID_INPUT");
  assert.deepEqual(calls, []);
});
