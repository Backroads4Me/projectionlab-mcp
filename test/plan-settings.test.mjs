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
