// The ACA Marketplace fields of a health-care expense: the data model
// describes them, update_plan_event and add_plan_event may add them to an
// expense that lacks them, and both refuse values ProjectionLab cannot model.
// Every figure is made up.

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restorePlansIfUnchanged } from "./helpers/checked-restore.mjs";
import { asV5Export } from "./helpers/v5-envelope.mjs";

process.env.PL_API_KEY = "test-api-key";
process.env.PL_SNAPSHOT_DIR = join(mkdtempSync(join(tmpdir(), "plmcp-aca-")), "snapshots");
process.env.LOG_LEVEL = "error";

const { registerUpdatePlanEventTool } = await import("../dist/tools/updatePlanEvent.js");
const { registerAddPlanEventTool } = await import("../dist/tools/addPlanEvent.js");
const { DATA_MODEL_V5_GROUPS } = await import("../dist/dataModel.js");

function initialState() {
  return {
    plans: [
      {
        id: "plan-1",
        name: "main",
        milestones: [{ id: "retirement", name: "Retirement" }],
        expenses: {
          events: [
            { id: "hc-1", kind: "expense", type: "health-care", name: "Health Insurance", amount: 100, healthcareType: "standard" },
            { id: "rent-1", kind: "expense", type: "rent", name: "Rent", amount: 50 },
          ],
        },
      },
    ],
  };
}

function setup() {
  let state = initialState();
  const actions = [];
  const bridge = {
    async apiContract() { return 2; },
    async editAccess() { return "enabled"; },
    async exportData() { return asV5Export(structuredClone(state)); },
    restorePlansIfUnchanged,
    async restorePlans(plans) {
      actions.push("restore");
      state = { plans: structuredClone(plans) };
    },
  };
  const snapshots = {
    guard: (_snapshot, write) => write(),
    async create() {
      actions.push("snapshot");
      return { id: "snap-1" };
    },
  };
  const handlers = new Map();
  const server = { registerTool: (name, _definition, handler) => handlers.set(name, handler) };
  registerUpdatePlanEventTool(server, bridge, snapshots);
  registerAddPlanEventTool(server, bridge, snapshots);
  const call = async (name, args) => JSON.parse((await handlers.get(name)({ confirm: false, ...args })).content[0].text);
  return {
    actions,
    update: (eventIdentifier, pathChanges, confirm = false) =>
      call("projectionlab_update_plan_event", { planIdentifier: "main", section: "expenses", eventIdentifier, pathChanges, confirm }),
    add: (args) => call("projectionlab_add_plan_event", { planIdentifier: "main", section: "expenses", ...args }),
    events: () => state.plans[0].expenses.events,
  };
}

function expenseField(path) {
  return DATA_MODEL_V5_GROUPS.find((group) => group.scope === "expenses").fields[path];
}

test("the data model describes the ACA fields with their labels", () => {
  const benchmark = expenseField("benchmarkAmount");
  assert.equal(benchmark.uiLabel, "Benchmark Premium");
  assert.equal(benchmark.units, "dollars per month");
  assert.match(benchmark.note, /healthcareType is "aca"/);
  assert.equal(expenseField("advanceCreditPercent").uiLabel, "Advance Credit");
  assert.equal(expenseField("advanceCreditPercent").evidence, "app-code");
  assert.equal(expenseField("householdSize").uiLabel, "Household Size");
});

test("update_plan_event adds benchmarkAmount to a health-care expense that lacks it", async () => {
  const { update, actions, events } = setup();
  const dry = await update("Health Insurance", { healthcareType: "aca", benchmarkAmount: 40 });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.changes.benchmarkAmount, { before: "[ABSENT]", after: 40 });
  assert.deepEqual(actions, []);
  const done = await update("Health Insurance", { healthcareType: "aca", benchmarkAmount: 40 }, true);
  assert.equal(done.verified, true);
  assert.equal(events()[0].benchmarkAmount, 40);
  assert.equal(events()[0].healthcareType, "aca");
});

test("an absent field the type does not create is still refused", async () => {
  const { update } = setup();
  const onRent = await update("Rent", { benchmarkAmount: 40 });
  assert.equal(onRent.error, "INVALID_INPUT");
  const unknown = await update("Health Insurance", { madeUpField: 1 });
  assert.equal(unknown.error, "INVALID_INPUT");
});

test("ACA values out of range are refused", async () => {
  const { update } = setup();
  for (const [pathChanges, pattern] of [
    [{ benchmarkAmount: 0 }, /greater than 0/],
    [{ benchmarkAmount: "40" }, /greater than 0/],
    [{ advanceCreditPercent: 120 }, /0 to 100/],
    [{ householdSize: 2.5 }, /whole number/],
  ]) {
    const result = await update("Health Insurance", pathChanges);
    assert.equal(result.error, "INVALID_INPUT", JSON.stringify(pathChanges));
    assert.match(result.message, pattern);
  }
});

test("switching to ACA Marketplace without a benchmark is refused", async () => {
  const { update } = setup();
  const result = await update("Health Insurance", { healthcareType: "aca" });
  assert.equal(result.error, "INVALID_INPUT");
  assert.match(result.message, /needs benchmarkAmount/);
});

test("add_plan_event takes the ACA fields and requires the benchmark for ACA", async () => {
  const { add } = setup();
  const refused = await add({ type: "health-care", name: "Marketplace", pathChanges: { healthcareType: "aca" } });
  assert.equal(refused.error, "INVALID_INPUT");
  assert.match(refused.message, /needs benchmarkAmount/);

  const dry = await add({
    type: "health-care",
    name: "Marketplace",
    amount: 90,
    pathChanges: { healthcareType: "aca", benchmarkAmount: 40, advanceCreditPercent: 50 },
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.event.benchmarkAmount, 40);
  assert.equal(dry.event.advanceCreditPercent, 50);
});
