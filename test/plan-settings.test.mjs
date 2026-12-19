import assert from "node:assert/strict";
import test from "node:test";
import { restorePlansIfUnchanged } from "./helpers/checked-restore.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asV5Export } from "./helpers/v5-envelope.mjs";

process.env.PL_API_KEY = "test-api-key";
process.env.PL_SNAPSHOT_DIR = join(
  mkdtempSync(join(tmpdir(), "plmcp-settings-")),
  "snapshots",
);
process.env.LOG_LEVEL = "error";

const {
  PLAN_SETTING_CONTEXT,
  applyPlanSettingChanges,
  listPlanSettings,
} = await import("../dist/planSettings.js");
const { findPathChangeMismatches } = await import("../dist/pathPatch.js");
const { registerGetPlanSettingsTool } = await import(
  "../dist/tools/getPlanSettings.js"
);
const { registerUpdatePlanSettingsTool } = await import(
  "../dist/tools/updatePlanSettings.js"
);
const { config } = await import("../dist/config.js");

/** What every fake bridge here reports as its executor's edit access. */
const editAccess = { value: "enabled" };

test("settings inventory flattens nested objects and preserves arrays", () => {
  const settings = listPlanSettings({
    inflation: 0.03,
    estate: { enabled: true, strategy: { mode: "fixed" } },
    drawdownOrder: ["taxable", "ira"],
  });

  assert.deepEqual(settings, [
    {
      path: "drawdownOrder",
      type: "array",
      value: ["taxable", "ira"],
    },
    { path: "estate.enabled", type: "boolean", value: true },
    { path: "estate.strategy.mode", type: "string", value: "fixed" },
    { path: "inflation", type: "number", value: 0.03 },
  ]);
});

test("variables inventory exposes advanced-rate control points without losing the atomic schedule", () => {
  const schedule = [
    { year: 2026, rate: 0.05 },
    { year: 2035, rate: 0.04 },
  ];
  const settings = listPlanSettings(
    {
      investmentReturnCustom: schedule,
      drawdownOrder: ["taxable", "ira"],
    },
    "variables",
  );

  assert.deepEqual(settings, [
    {
      path: "drawdownOrder",
      type: "array",
      value: ["taxable", "ira"],
    },
    {
      path: "investmentReturnCustom",
      type: "array",
      value: schedule,
    },
    {
      path: "investmentReturnCustom.0.rate",
      type: "number",
      value: 0.05,
    },
    {
      path: "investmentReturnCustom.0.year",
      type: "number",
      value: 2026,
    },
    {
      path: "investmentReturnCustom.1.rate",
      type: "number",
      value: 0.04,
    },
    {
      path: "investmentReturnCustom.1.year",
      type: "number",
      value: 2035,
    },
  ]);
});

test("settings inventory redacts secret-named fields and blocks their mutation", () => {
  const settings = listPlanSettings({
    integration: { authToken: "sensitive" },
  });
  assert.deepEqual(settings, [
    {
      path: "integration.authToken",
      type: "string",
      value: "[REDACTED]",
      redacted: true,
    },
  ]);
  assert.throws(
    () =>
      applyPlanSettingChanges(
        { integration: { authToken: "sensitive" } },
        { "integration.authToken": "replacement" },
      ),
    /Invalid plan setting path/,
  );
});

test("path patches are immutable and preserve sibling settings", () => {
  const original = {
    inflation: 0.03,
    estate: { enabled: false, beneficiary: "family" },
  };
  const result = applyPlanSettingChanges(original, {
    inflation: 0.025,
    "estate.enabled": true,
  });

  assert.deepEqual(result.updated, {
    inflation: 0.025,
    estate: { enabled: true, beneficiary: "family" },
  });
  assert.deepEqual(original, {
    inflation: 0.03,
    estate: { enabled: false, beneficiary: "family" },
  });
  assert.deepEqual(result.changes, {
    inflation: { before: 0.03, after: 0.025 },
    "estate.enabled": { before: false, after: true },
  });
  assert.deepEqual(
    findPathChangeMismatches(result.updated, result.changes, PLAN_SETTING_CONTEXT),
    [],
  );
});

test("path patches update one array control point and preserve schedule siblings", () => {
  const original = {
    investmentReturnCustom: [
      { year: 2026, rate: 0.05 },
      { year: 2035, rate: 0.04 },
    ],
  };
  const result = applyPlanSettingChanges(original, {
    "investmentReturnCustom.1.rate": 0.045,
  });

  assert.deepEqual(result.updated, {
    investmentReturnCustom: [
      { year: 2026, rate: 0.05 },
      { year: 2035, rate: 0.045 },
    ],
  });
  assert.deepEqual(original.investmentReturnCustom[1], {
    year: 2035,
    rate: 0.04,
  });
  assert.deepEqual(
    findPathChangeMismatches(result.updated, result.changes, PLAN_SETTING_CONTEXT),
    [],
  );
});

test("path patches reject unknown, unsafe, empty, and type-changing input", () => {
  assert.throws(
    () => applyPlanSettingChanges({ inflation: 0.03 }, { inflaton: 0.04 }),
    /Unknown plan setting path/,
  );
  assert.throws(
    () =>
      applyPlanSettingChanges(
        { estate: { enabled: true } },
        { "__proto__.enabled": false },
      ),
    /Invalid plan setting path/,
  );
  assert.throws(
    () => applyPlanSettingChanges({ inflation: 0.03 }, {}),
    /At least one/,
  );
  assert.throws(
    () => applyPlanSettingChanges({ inflation: 0.03 }, { inflation: "3%" }),
    /expects number/,
  );
  assert.throws(
    () =>
      applyPlanSettingChanges(
        { estate: { enabled: true } },
        { estate: { enabled: false }, "estate.enabled": false },
      ),
    /Overlapping plan setting paths/,
  );
});

function fakeServer() {
  const handlers = new Map();
  return {
    handlers,
    registerTool(name, _definition, handler) {
      handlers.set(name, handler);
    },
  };
}

function resultJson(result) {
  assert.equal(result.isError, undefined);
  return JSON.parse(result.content[0].text);
}

test("get settings tool returns supported sections as addressable values", async () => {
  const server = fakeServer();
  const bridge = {
    async editAccess() {
      return editAccess.value;
    },
    async exportData() {
      return asV5Export({
        plans: [
          {
            id: "plan-codex",
            name: "codex",
            variables: { inflation: 0.03 },
            montecarlo: { iterations: 1000 },
            withdrawalStrategy: { enabled: true },
          },
        ],
      });
    },
  };
  registerGetPlanSettingsTool(server, bridge);

  const result = await server.handlers.get("projectionlab_get_plan_settings")({
    planIdentifier: "codex",
    section: "variables",
  });
  const output = resultJson(result);
  assert.equal(output.planName, "codex");
  assert.equal(output.sections[0].section, "variables");
  assert.deepEqual(output.sections[0].settings, [
    {
      path: "inflation",
      type: "number",
      value: 0.03,
      description:
        "Annual baseline inflation rate applied to living expenses and cost escalations.",
      units: "percentage points",
      uiLabel: "Inflation Rate",
      uiLocation: "Plan Settings > Rates (Fixed mode)",
    },
  ]);
});

test("update settings tool dry-runs, snapshots before mutation, and verifies", async () => {
  const server = fakeServer();
  let state = {
    plans: [
      {
        id: "plan-codex",
        name: "codex",
        variables: {
          inflation: 0.03,
          estate: { enabled: false, beneficiary: "family" },
        },
      },
    ],
  };
  const actions = [];
  const bridge = {
    async apiContract() { return 2; },
    async editAccess() {
      return editAccess.value;
    },
    async exportData() {
      return asV5Export(state);
    },
    restorePlansIfUnchanged,
    async restorePlans(plans) {
      actions.push("restore");
      state = { plans };
    },
  };
  const snapshots = {
    guard: (_snapshot, write) => write(),
    async create(operation, sections, data) {
      actions.push("snapshot");
      assert.equal(operation, "updatePlanSettings");
      assert.deepEqual(sections, ["plans"]);
      assert.equal(data.plans[0].variables.inflation, 0.03);
      return { id: "snap-settings" };
    },
  };
  registerUpdatePlanSettingsTool(server, bridge, snapshots);
  const handler = server.handlers.get("projectionlab_update_plan_settings");

  const dryRun = resultJson(
    await handler({
      planIdentifier: "codex",
      section: "variables",
      changes: { inflation: 0.025, "estate.enabled": true },
      confirm: false,
    }),
  );
  assert.equal(dryRun.dryRun, true);
  assert.deepEqual(actions, []);
  assert.equal(state.plans[0].variables.inflation, 0.03);

  const executed = resultJson(
    await handler({
      planIdentifier: "codex",
      section: "variables",
      changes: { inflation: 0.025, "estate.enabled": true },
      confirm: true,
    }),
  );
  assert.deepEqual(actions, ["snapshot", "restore"]);
  assert.equal(executed.verified, true);
  assert.equal(executed.snapshotId, "snap-settings");
  assert.deepEqual(state.plans[0].variables, {
    inflation: 0.025,
    estate: { enabled: true, beneficiary: "family" },
  });

  actions.length = 0;
  const noOp = resultJson(
    await handler({
      planIdentifier: "codex",
      section: "variables",
      changes: { inflation: 0.025 },
      confirm: true,
    }),
  );
  assert.equal(noOp.verified, true);
  assert.deepEqual(actions, []);
});

test("update settings tool resolves timing names and household people from the plan", async () => {
  const server = fakeServer();
  let state = {
    plans: [
      {
        id: "plan-codex",
        name: "codex",
        milestones: [{ id: "retirement", name: "Retirement" }],
        variables: {
          taxStrategy: { enabled: true },
          rothConversionStrategy: { enabled: true },
        },
      },
    ],
    currentFinances: {
      schema: 5,
      accounts: {},
      household: { people: { me: { id: "me" }, spouse: { id: "spouse" } } },
    },
  };
  const bridge = {
    async apiContract() { return 2; },
    async editAccess() {
      return editAccess.value;
    },
    async exportData() {
      return asV5Export(state);
    },
    restorePlansIfUnchanged,
    async restorePlans(plans) {
      state = { ...state, plans };
    },
  };
  const snapshots = {
    guard: (_snapshot, write) => write(),
    async create() {
      return { id: "snap-settings" };
    },
  };
  registerUpdatePlanSettingsTool(server, bridge, snapshots);
  const handler = server.handlers.get("projectionlab_update_plan_settings");
  const executed = resultJson(
    await handler({
      planIdentifier: "codex",
      section: "variables",
      changes: {
        "taxStrategy.start": { type: "milestone", value: "Retirement", modifier: -1 },
        "taxStrategy.end": { type: "age", personId: "spouse", years: 67, precision: "yearly", modifier: "include" },
        "rothConversionStrategy.start": { type: "keyword", value: "beforeCurrentYear" },
        "rothConversionStrategy.end": { type: "keyword", value: "endOfPlan" },
      },
      confirm: true,
    }),
  );
  assert.equal(executed.verified, true);
  assert.deepEqual(state.plans[0].variables.taxStrategy.start, {
    type: "milestone",
    value: "retirement",
    modifier: -1,
  });
  assert.deepEqual(state.plans[0].variables.taxStrategy.end, {
    type: "age",
    personId: "spouse",
    years: 67,
    precision: "yearly",
    modifier: "include",
  });
  assert.deepEqual(state.plans[0].variables.rothConversionStrategy.start, {
    type: "keyword",
    value: "beforeCurrentYear",
  });
  assert.deepEqual(state.plans[0].variables.rothConversionStrategy.end, {
    type: "keyword",
    value: "endOfPlan",
    modifier: "include",
  });
});

test("update settings tool refuses while plan edits are off, before reading or writing", async () => {
  const server = fakeServer();
  let bridgeCalled = false;
  const bridge = {
    async editAccess() {
      return editAccess.value;
    },
    async exportData() {
      bridgeCalled = true;
      throw new Error("must not read");
    },
    restorePlansIfUnchanged,
    async restorePlans() {
      bridgeCalled = true;
      throw new Error("must not restore");
    },
  };
  let snapshotCalled = false;
  const snapshots = {
    guard: (_snapshot, write) => write(),
    async create() {
      snapshotCalled = true;
    },
  };
  registerUpdatePlanSettingsTool(server, bridge, snapshots);

  editAccess.value = "disabled";
  try {
    const result = await server.handlers.get(
      "projectionlab_update_plan_settings",
    )({
      planIdentifier: "codex",
      section: "variables",
      changes: { inflation: 0.025 },
      confirm: true,
    });
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).error, "READ_ONLY_MODE");
    assert.equal(bridgeCalled, false);
    assert.equal(snapshotCalled, false);
  } finally {
    editAccess.value = "enabled";
  }
});

const flexVariables = () => ({
  flexSpending: { enabled: true, scope: "discretionary", interpolation: "none", points: [{ x: -20, y: -30 }] },
});

test("flexSpending.points takes sorted signed rules", () => {
  const rules = [{ x: -40, y: -50 }, { x: -20, y: -30 }, { x: 25, y: 10 }];
  const { updated } = applyPlanSettingChanges(flexVariables(), { "flexSpending.points": rules }, "variables");
  assert.deepEqual(updated.flexSpending.points, rules);
});

test("flexSpending.points refuses rules ProjectionLab's editor could not store", () => {
  const cases = [
    [[], /non-empty/],
    [[{ x: -20 }], /\[0\]\.y must be a number/],
    [[{ x: -20, y: "-30" }], /\[0\]\.y must be a number/],
    [[{ x: -120, y: -30 }], /from -100 to 10000/],
    [[{ x: -20, y: -30 }, { x: -40, y: -50 }], /sorted by x/],
    [[{ x: -20, y: -30 }, { x: -20, y: -40 }], /repeats x -20/],
    [[[-20, -30]], /must be an \{ x, y \} object/],
  ];
  for (const [points, pattern] of cases) {
    assert.throws(
      () => applyPlanSettingChanges(flexVariables(), { "flexSpending.points": points }, "variables"),
      (err) => err.code === "INVALID_INPUT" && pattern.test(err.message),
      JSON.stringify(points),
    );
  }
});

const variablesWith = (variables) => ({ taxStrategy: { enabled: true }, rothConversionStrategy: { enabled: true }, gainHarvestingStrategy: { enabled: true }, drawdownBlendingStrategy: {}, flexSpending: {}, ...variables });

test("optional numeric caps can be created, updated, cleared and verified", () => {
  const original = { variables: variablesWith({}) };
  const created = applyPlanSettingChanges(
    original.variables,
    { "rothConversionStrategy.maxAnnualAmount": 25000 },
    "variables",
  );
  assert.equal(created.updated.rothConversionStrategy.maxAnnualAmount, 25000);
  assert.deepEqual(created.changes, {
    "rothConversionStrategy.maxAnnualAmount": { before: "[ABSENT]", after: 25000 },
  });
  assert.deepEqual(findPathChangeMismatches(created.updated, created.changes, PLAN_SETTING_CONTEXT), []);

  const updated = applyPlanSettingChanges(
    created.updated,
    { "rothConversionStrategy.maxAnnualAmount": 30000 },
    "variables",
  );
  assert.deepEqual(updated.changes, {
    "rothConversionStrategy.maxAnnualAmount": { before: 25000, after: 30000 },
  });
  assert.deepEqual(findPathChangeMismatches(updated.updated, updated.changes, PLAN_SETTING_CONTEXT), []);

  const cleared = applyPlanSettingChanges(
    updated.updated,
    { "rothConversionStrategy.maxAnnualAmount": null },
    "variables",
  );
  assert.equal(Object.hasOwn(cleared.updated.rothConversionStrategy, "maxAnnualAmount"), false);
  assert.deepEqual(cleared.changes, {
    "rothConversionStrategy.maxAnnualAmount": { before: 30000, after: "[ABSENT]" },
  });
  assert.deepEqual(findPathChangeMismatches(cleared.updated, cleared.changes, PLAN_SETTING_CONTEXT), []);
  // A re-read that still holds a non-null value is a mismatch; absent or null verifies.
  assert.equal(
    findPathChangeMismatches(
      { rothConversionStrategy: { maxAnnualAmount: 30000 } },
      cleared.changes,
      PLAN_SETTING_CONTEXT,
    ).length,
    1,
  );
  assert.deepEqual(
    findPathChangeMismatches(
      { rothConversionStrategy: { maxAnnualAmount: null } },
      cleared.changes,
      PLAN_SETTING_CONTEXT,
    ),
    [],
  );
});

test("time-range pairs must be created and removed together", () => {
  const original = variablesWith({});
  const created = applyPlanSettingChanges(
    original,
    {
      "taxStrategy.start": { type: "keyword", value: "beforeCurrentYear" },
      "taxStrategy.end": { type: "age", personId: "me", years: 70, precision: "yearly", modifier: "include" },
    },
    "variables",
  );
  assert.deepEqual(created.updated.taxStrategy.start, { type: "keyword", value: "beforeCurrentYear" });
  assert.deepEqual(created.updated.taxStrategy.end, {
    type: "age",
    personId: "me",
    years: 70,
    precision: "yearly",
    modifier: "include",
  });
  assert.deepEqual(findPathChangeMismatches(created.updated, created.changes, PLAN_SETTING_CONTEXT), []);

  assert.throws(
    () => applyPlanSettingChanges(original, { "taxStrategy.start": { type: "keyword", value: "now" } }, "variables"),
    (err) => err.code === "INVALID_INPUT" && /both .*start and .*end/i.test(err.message),
  );
  assert.throws(
    () => applyPlanSettingChanges(created.updated, { "taxStrategy.start": null }, "variables"),
    (err) => err.code === "INVALID_INPUT" && /both .*start and .*end.*null/i.test(err.message),
  );
  const removed = applyPlanSettingChanges(
    created.updated,
    { "taxStrategy.start": null, "taxStrategy.end": null },
    "variables",
  );
  assert.equal(Object.hasOwn(removed.updated.taxStrategy, "start"), false);
  assert.equal(Object.hasOwn(removed.updated.taxStrategy, "end"), false);
  assert.deepEqual(findPathChangeMismatches(removed.updated, removed.changes, PLAN_SETTING_CONTEXT), []);
});

test("timings normalize to ProjectionLab's stored shapes", () => {
  const original = variablesWith({});
  const context = {
    milestones: new Map([
      ["retirement", "Retirement"],
      ["ms-college", "College"],
    ]),
    planName: "Main",
    household: {
      people: { me: { id: "me" }, spouse: { id: "spouse" } },
    },
  };
  const { updated } = applyPlanSettingChanges(
    original,
    {
      "rothConversionStrategy.start": { type: "age", value: 65, modifier: "exclude" },
      "rothConversionStrategy.end": { type: "keyword", value: "endOfPlan" },
      "taxStrategy.start": { type: "keyword", value: "beforeCurrentYear", modifier: "include" },
      "taxStrategy.end": { type: "milestone", value: "college", modifier: -2 },
      "gainHarvestingStrategy.start": { type: "milestone", value: "ms-college", modifier: "exclude" },
      "gainHarvestingStrategy.end": { type: "keyword", value: "now", modifier: -1 },
      "drawdownBlendingStrategy.start": { type: "year", value: "2035-01-01" },
      "drawdownBlendingStrategy.end": { type: "year", value: "2040-01-01" },
    },
    "variables",
    context,
  );
  assert.deepEqual(updated.rothConversionStrategy.start, {
    type: "age",
    personId: "me",
    years: 65,
    precision: "yearly",
    modifier: "exclude",
  });
  assert.deepEqual(updated.rothConversionStrategy.end, {
    type: "keyword",
    value: "endOfPlan",
    modifier: "include",
  });
  assert.deepEqual(updated.taxStrategy.start, { type: "keyword", value: "beforeCurrentYear" });
  assert.deepEqual(updated.taxStrategy.end, {
    type: "milestone",
    value: "ms-college",
    modifier: -2,
  });
  assert.deepEqual(updated.gainHarvestingStrategy.start, {
    type: "milestone",
    value: "ms-college",
    modifier: "exclude",
  });
  assert.deepEqual(updated.gainHarvestingStrategy.end, {
    type: "keyword",
    value: "now",
    modifier: -1,
  });
  assert.deepEqual(updated.drawdownBlendingStrategy.start, { type: "year", value: "2035-01-01" });
  assert.deepEqual(updated.drawdownBlendingStrategy.end, { type: "year", value: "2040-01-01" });
});

test("age timings default personId, precision and modifier, and identify the household person", () => {
  const original = variablesWith({});
  const household = {
    people: { me: { id: "me" }, spouse: { id: "spouse" } },
  };
  const created = applyPlanSettingChanges(
    original,
    {
      "taxStrategy.start": { type: "age", value: 65 },
      "taxStrategy.end": { type: "age", personId: "spouse", years: 67, precision: "yearly", modifier: "exclude" },
    },
    "variables",
    { household },
  );
  assert.deepEqual(created.updated.taxStrategy.start, {
    type: "age",
    personId: "me",
    years: 65,
    precision: "yearly",
    modifier: "include",
  });
  assert.deepEqual(created.updated.taxStrategy.end, {
    type: "age",
    personId: "spouse",
    years: 67,
    precision: "yearly",
    modifier: "exclude",
  });
});

test("timings refuse fields ProjectionLab does not store, unknown people and unknown milestones", () => {
  const original = variablesWith({});
  const context = {
    milestones: new Map([["retirement", "Retirement"]]),
    planName: "Main",
    household: { people: { me: { id: "me" }, spouse: { id: "spouse" } } },
  };
  const cases = [
    [{ type: "age", years: 65, owner: "me" }, /unsupported field.*owner/],
    [{ type: "keyword", value: "now", personId: "me" }, /unsupported field.*personId/],
    [{ type: "age", personId: "ghost", years: 65 }, /not a household person/],
    [{ type: "age", personId: "me", years: 65, precision: "monthly" }, /precision must be "yearly"/],
    [{ type: "age", personId: "me", years: 65, modifier: "sometimes" }, /modifier must be "include" or "exclude"/],
    [{ type: "keyword", value: "now", modifier: "exclude" }, /keyword timing modifier/],
    [{ type: "milestone", value: "Unknown", modifier: "include" }, /No milestone matching/],
    [{ type: "year", value: "2035-06-01" }, /YYYY-01-01/],
    [{ type: "date", value: "2035-06-15" }, /timing type must be one of keyword, milestone, year, age/],
  ];
  for (const [timing, pattern] of cases) {
    assert.throws(
      () =>
        applyPlanSettingChanges(
          original,
          {
            "taxStrategy.start": timing,
            "taxStrategy.end": { type: "keyword", value: "endOfPlan" },
          },
          "variables",
          context,
        ),
      (err) => err.code === "INVALID_INPUT" && pattern.test(err.message),
      JSON.stringify(timing),
    );
  }
});

test("optional bracket rate must be a decimal fraction", () => {
  assert.throws(
    () => applyPlanSettingChanges(variablesWith({}), { "taxStrategy.bracketRate": 22 }, "variables"),
    (err) =>
      err.code === "INVALID_INPUT" &&
      /decimal fraction from 0 to 1/.test(err.message) &&
      /0\.22 for 22%/.test(err.message),
  );
  const accepted = applyPlanSettingChanges(
    variablesWith({}),
    { "taxStrategy.bracketRate": 0.22, "gainHarvestingStrategy.capGainsBracketRate": 0.15 },
    "variables",
  );
  assert.equal(accepted.updated.taxStrategy.bracketRate, 0.22);
  assert.equal(accepted.updated.gainHarvestingStrategy.capGainsBracketRate, 0.15);
});

test("optional account filters, switches and missing parents behave as specified", () => {
  const created = applyPlanSettingChanges(
    variablesWith({}),
    {
      "rothConversionStrategy.sourceAccountIds": ["acct-1", "acct-2"],
      usDependentCareCredit: true,
      "taxStrategy.incomeThresholdType": "$",
    },
    "variables",
  );
  assert.deepEqual(created.updated.rothConversionStrategy.sourceAccountIds, ["acct-1", "acct-2"]);
  assert.equal(created.updated.usDependentCareCredit, true);
  assert.equal(created.updated.taxStrategy.incomeThresholdType, "$");

  const cleared = applyPlanSettingChanges(
    created.updated,
    { "rothConversionStrategy.sourceAccountIds": null },
    "variables",
  );
  assert.equal(cleared.updated.rothConversionStrategy.sourceAccountIds, null);
  assert.equal(cleared.changes["rothConversionStrategy.sourceAccountIds"].after, null);
  assert.deepEqual(findPathChangeMismatches(cleared.updated, cleared.changes, PLAN_SETTING_CONTEXT), []);

  assert.throws(
    () => applyPlanSettingChanges({}, { "rothConversionStrategy.maxAnnualAmount": 1000 }, "variables"),
    (err) => err.code === "INVALID_INPUT" && /parent object "rothConversionStrategy"/.test(err.message),
  );
  assert.throws(
    () => applyPlanSettingChanges(variablesWith({}), { "taxStrategy.enabled": null }, "variables"),
    (err) => err.code === "INVALID_INPUT" && /cannot be cleared with null/.test(err.message),
  );
});

test("an indexed write into flexSpending.points is checked against the whole array", () => {
  const variables = flexVariables();
  variables.flexSpending.points.push({ x: -10, y: -10 });
  assert.throws(
    () => applyPlanSettingChanges(variables, { "flexSpending.points.0.x": -5 }, "variables"),
    /sorted by x/,
  );
});

test("the data model describes each flexSpending field with a UI label", async () => {
  const { DATA_MODEL_V5_GROUPS } = await import("../dist/dataModel.js");
  const fields = DATA_MODEL_V5_GROUPS.find((group) => group.scope === "variables").fields;
  for (const path of ["enabled", "scope", "interpolation", "points", "start", "end"]) {
    const field = fields[`flexSpending.${path}`];
    assert.ok(field?.description, path);
    assert.ok(field.uiLabel, path);
  }
  assert.deepEqual(fields["flexSpending.scope"].allowedValues, ["discretionary", "all"]);
  assert.deepEqual(fields["flexSpending.interpolation"].allowedValues, ["none", "linear"]);
});

test("a bracketed flexSpending point path is validated like a dotted one", () => {
  const original = { flexSpending: { enabled: true, points: [{ x: -30, y: -40 }, { x: -20, y: -30 }] } };
  assert.throws(
    () => applyPlanSettingChanges(original, { "flexSpending.points[0].x": 5 }, "variables"),
    /sorted|ascending/,
  );
});
