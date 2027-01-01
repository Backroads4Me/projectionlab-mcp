// A manual Roth conversion schedule on an account and a change of tax
// residence on a milestone: update_plan_event and add_plan_event may add them
// where they are absent, and refuse shapes ProjectionLab cannot run. Every
// figure is made up.
//
// Run: npm run build && node --test test/roth-schedule-relocation.test.mjs

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restorePlansIfUnchanged } from "./helpers/checked-restore.mjs";
import { asV5Export } from "./helpers/v5-envelope.mjs";

process.env.PL_API_KEY = "test-api-key";
process.env.PL_SNAPSHOT_DIR = join(mkdtempSync(join(tmpdir(), "plmcp-roth-")), "snapshots");
process.env.LOG_LEVEL = "error";

const { registerUpdatePlanEventTool } = await import("../dist/tools/updatePlanEvent.js");
const { registerAddPlanEventTool } = await import("../dist/tools/addPlanEvent.js");

function setup() {
  let state = {
    plans: [
      {
        id: "plan-1",
        name: "main",
        milestones: [
          { id: "retirement", name: "Retirement", criteria: [] },
          { id: "ms-move", name: "Downsize", criteria: [{ type: "year", value: "2040-01-01" }] },
        ],
        accounts: {
          events: [
            { id: "ira-1", kind: "account", type: "ira", name: "Old IRA" },
            { id: "roth-1", kind: "account", type: "roth-ira", name: "Roth" },
          ],
        },
        income: { events: [] },
        expenses: { events: [] },
      },
    ],
  };
  const bridge = {
    async apiContract() { return 2; },
    async editAccess() { return "enabled"; },
    async exportData() { return asV5Export(structuredClone(state)); },
    restorePlansIfUnchanged,
    async restorePlans(plans) { state = { plans: structuredClone(plans) }; },
  };
  const snapshots = { guard: (_snapshot, write) => write(), async create() { return { id: "snap-1" }; } };
  const handlers = new Map();
  const server = { registerTool: (name, _definition, handler) => handlers.set(name, handler) };
  registerUpdatePlanEventTool(server, bridge, snapshots);
  registerAddPlanEventTool(server, bridge, snapshots);
  const call = async (name, args) => JSON.parse((await handlers.get(name)({ planIdentifier: "main", ...args })).content[0].text);
  return {
    update: (section, eventIdentifier, changes, confirm = false, mode = "pathChanges") =>
      call("projectionlab_update_plan_event", { section, eventIdentifier, [mode]: changes, confirm }),
    add: (args) => call("projectionlab_add_plan_event", { confirm: false, ...args }),
    plan: () => state.plans[0],
  };
}

const schedule = (overrides = {}) => ({
  type: "$",
  start: { type: "milestone", value: "ms-move", modifier: "include" },
  data: [{ x: 1, y: 12_000 }],
  ...overrides,
});

test("pathChanges adds a schedule to an IRA that lacks one, in words the user can approve", async () => {
  const { update, plan } = setup();
  const dry = await update("accounts", "Old IRA", { rothConversions: schedule() });
  assert.equal(dry.dryRun, true);
  assert.match(dry.summary, /not set → starting at Downsize, year 1: \$12,000 \(future dollars\)/);
  const done = await update("accounts", "Old IRA", { rothConversions: schedule() }, true);
  assert.equal(done.success, true);
  assert.deepEqual(plan().accounts.events[0].rothConversions, { ...schedule(), amount: 0, amountType: "$" });
  const next = await update("accounts", "Old IRA", { "rothConversions.data": [{ x: 1, y: 9_000 }] }, true);
  assert.equal(next.success, true);
  assert.deepEqual(plan().accounts.events[0].rothConversions.data, [{ x: 1, y: 9_000 }]);
  const bad = await update("accounts", "Old IRA", { "rothConversions.data": [{ x: 1, y: -1 }] }, true);
  assert.equal(bad.error, "INVALID_INPUT");
  const replaced = await update("accounts", "Old IRA", { rothConversions: { ...schedule({ data: [{ x: 0, y: 1 }] }), amount: 0, amountType: "$" } }, true, "patch");
  assert.equal(replaced.error, "INVALID_INPUT");
});

test("a schedule ProjectionLab cannot run is refused, by either input", async () => {
  const { update, plan } = setup();
  const bad = [
    schedule({ type: "%" }),
    schedule({ start: undefined }),
    schedule({ data: [] }),
    schedule({ data: [{ x: 0, y: 5 }] }),
    schedule({ data: [{ x: 3, y: 5 }, { x: 2, y: 5 }] }),
    schedule({ data: [{ x: 1, y: -5 }] }),
    schedule({ start: { type: "milestone", value: "no-such-milestone" } }),
  ];
  for (const value of bad) {
    for (const mode of ["pathChanges", "patch"]) {
      const result = await update("accounts", "Old IRA", { rothConversions: value }, true, mode);
      assert.equal(result.error, "INVALID_INPUT", `${mode} ${JSON.stringify(value)}`);
    }
  }
  assert.equal("rothConversions" in plan().accounts.events[0], false);
});

test("a Roth account takes no conversion schedule", async () => {
  const { update } = setup();
  assert.ok((await update("accounts", "roth-1", { rothConversions: schedule() })).error);
  const patched = await update("accounts", "roth-1", { rothConversions: schedule() }, false, "patch");
  assert.equal(patched.error, "INVALID_INPUT");
  assert.match(patched.message, /tax-deferred/);
});

test("a relocation can be added to a milestone and to a new one", async () => {
  const { update, add, plan } = setup();
  const relocation = { config: { country: "US", state: "KY" } };
  const dry = await update("milestones", "Downsize", { relocation });
  assert.match(dry.summary, /not set → KY, US/);
  assert.equal((await update("milestones", "Downsize", { relocation }, true)).success, true);
  const stored = { config: { country: "US", state: "KY", locality: "default" }, enabled: true };
  assert.deepEqual(plan().milestones[1].relocation, stored);
  const added = await add({
    section: "milestones",
    type: "milestone",
    name: "Move",
    milestoneCriteria: [{ type: "year", value: "2045-01-01" }],
    pathChanges: { relocation },
    confirm: true,
  });
  assert.equal(added.success, true);
  assert.match(added.summary, /Relocation: KY, US/);
  assert.deepEqual(plan().milestones[2].relocation, stored);
});

test("a relocation without a usable location is refused", async () => {
  const { update } = setup();
  for (const relocation of [true, {}, { config: {} }, { config: { country: "Kentucky" } }, { config: { country: "US", state: "Kentucky" } }]) {
    const result = await update("milestones", "Downsize", { relocation });
    assert.equal(result.error, "INVALID_INPUT", JSON.stringify(relocation));
  }
});

test("patch stores the same schedule and relocation as pathChanges", async () => {
  const stored = [];
  for (const mode of ["pathChanges", "patch"]) {
    const { update, plan } = setup();
    const roth = await update("accounts", "Old IRA", { rothConversions: schedule({ type: "today$" }) }, true, mode);
    assert.equal(roth.success, true, mode);
    const move = await update("milestones", "Downsize", { relocation: { config: { country: "US", state: "KY" } } }, true, mode);
    assert.equal(move.success, true, mode);
    stored.push([plan().accounts.events[0].rothConversions, plan().milestones[1].relocation]);
  }
  assert.deepEqual(stored[0], stored[1]);
  assert.equal(stored[0][0].type, "today$");
  assert.equal(stored[0][0].amountType, "$");
  assert.equal(stored[0][1].enabled, true);
});
