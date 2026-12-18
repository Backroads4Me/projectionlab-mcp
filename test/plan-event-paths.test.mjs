import assert from "node:assert/strict";
import test from "node:test";
import { restorePlansIfUnchanged } from "./helpers/checked-restore.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asV5Export } from "./helpers/v5-envelope.mjs";

process.env.PL_API_KEY = "test-api-key";
process.env.PL_SNAPSHOT_DIR = join(
  mkdtempSync(join(tmpdir(), "plmcp-event-paths-")),
  "snapshots",
);
process.env.LOG_LEVEL = "error";

const { registerGetPlanSectionTool } = await import(
  "../dist/tools/getPlanSection.js"
);
const { registerUpdatePlanEventTool } = await import(
  "../dist/tools/updatePlanEvent.js"
);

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

function initialState() {
  return {
    plans: [
      {
        id: "plan-codex",
        name: "codex",
        income: {
          events: [
            {
              id: "income-1",
              name: "Salary",
              amount: 100000,
              taxHandling: {
                type: "wage",
                withholding: { mode: "fixed", rate: 0.1 },
              },
            },
          ],
        },
      },
    ],
  };
}

test("get plan section lists typed paths for one event", async () => {
  const server = fakeServer();
  const bridge = {
    async apiContract() { return 2; },
    async editAccess() {
      return "enabled";
    },
    async exportData() {
      return asV5Export(initialState());
    },
  };
  registerGetPlanSectionTool(server, bridge);

  const output = resultJson(
    await server.handlers.get("projectionlab_get_plan_section")({
      planIdentifier: "codex",
      section: "income",
      eventIdentifier: "Salary",
      listPaths: true,
    }),
  );
  assert.equal(output.planName, "codex");
  assert.equal(output.listPaths, true);
  assert.deepEqual(
    output.data.find((item) => item.path === "taxHandling.withholding.rate"),
    {
      path: "taxHandling.withholding.rate",
      type: "number",
      value: 0.1,
    },
  );
});

test("get plan section redacts a secret-named field read by its path or listed", async () => {
  const state = initialState();
  state.plans[0].income.events[0].sync = { authToken: "secret-value", source: "bank" };
  const server = fakeServer();
  const bridge = {
    async apiContract() { return 2; },
    async editAccess() {
      return "enabled";
    },
    async exportData() {
      return asV5Export(structuredClone(state));
    },
  };
  registerGetPlanSectionTool(server, bridge);
  const get = (args) =>
    server.handlers.get("projectionlab_get_plan_section")({
      planIdentifier: "codex",
      section: "income",
      eventIdentifier: "Salary",
      ...args,
    });

  const direct = await get({ path: "sync.authToken" });
  assert.doesNotMatch(direct.content[0].text, /secret-value/);
  assert.equal(resultJson(direct).data, "[REDACTED]");

  const listed = await get({ listPaths: true });
  assert.doesNotMatch(listed.content[0].text, /secret-value/);
  const entries = resultJson(listed).data;
  assert.equal(entries.find((item) => item.path === "sync.authToken").value, "[REDACTED]");
  assert.equal(entries.find((item) => item.path === "sync.source").value, "bank");

  const parent = await get({ path: "sync", listPaths: true });
  assert.doesNotMatch(parent.content[0].text, /secret-value/);
  assert.equal(resultJson(parent).data.find((item) => item.path === "authToken").value, "[REDACTED]");
});

test("event path changes preserve nested siblings, snapshot, and verify", async () => {
  const server = fakeServer();
  let state = initialState();
  const actions = [];
  const bridge = {
    async apiContract() { return 2; },
    async editAccess() {
      return "enabled";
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
      assert.equal(operation, "updatePlanEvent");
      assert.deepEqual(sections, ["plans"]);
      assert.equal(
        data.plans[0].income.events[0].taxHandling.withholding.rate,
        0.1,
      );
      return { id: "snap-event" };
    },
  };
  registerUpdatePlanEventTool(server, bridge, snapshots);
  const handler = server.handlers.get("projectionlab_update_plan_event");

  const dryRun = resultJson(
    await handler({
      planIdentifier: "codex",
      section: "income",
      eventIdentifier: "Salary",
      pathChanges: { "taxHandling.withholding.rate": 0.2 },
      confirm: false,
    }),
  );
  assert.equal(dryRun.dryRun, true);
  assert.deepEqual(dryRun.changes, {
    "taxHandling.withholding.rate": { before: 0.1, after: 0.2 },
  });
  assert.deepEqual(actions, []);
  assert.equal(
    state.plans[0].income.events[0].taxHandling.withholding.rate,
    0.1,
  );

  const executed = resultJson(
    await handler({
      planIdentifier: "codex",
      section: "income",
      eventIdentifier: "Salary",
      pathChanges: { "taxHandling.withholding.rate": 0.2 },
      confirm: true,
    }),
  );
  assert.deepEqual(actions, ["snapshot", "restore"]);
  assert.equal(executed.verified, true);
  assert.equal(executed.snapshotId, "snap-event");
  assert.deepEqual(
    state.plans[0].income.events[0].taxHandling,
    {
      type: "wage",
      withholding: { mode: "fixed", rate: 0.2 },
    },
  );

  actions.length = 0;
  const noOp = resultJson(
    await handler({
      planIdentifier: "codex",
      section: "income",
      eventIdentifier: "Salary",
      pathChanges: { "taxHandling.withholding.rate": 0.2 },
      confirm: true,
    }),
  );
  assert.equal(noOp.verified, true);
  assert.deepEqual(actions, []);
});

test("verification matches a same-named event with a usable id by id alone", async () => {
  const server = fakeServer();
  let state = {
    plans: [
      {
        id: "plan-codex",
        name: "codex",
        income: {
          events: [
            { id: "ev-1", name: "Salary", amount: 200 },
            { id: "ev-2", name: "Salary", amount: 100 },
          ],
        },
      },
    ],
  };
  const bridge = {
    async apiContract() { return 2; },
    async editAccess() {
      return "enabled";
    },
    async exportData() {
      return asV5Export(structuredClone(state));
    },
    restorePlansIfUnchanged,
    async restorePlans(plans) {
      // Simulate the app dropping the target event while the same-named
      // sibling already carries the requested value.
      const plan = structuredClone(plans[0]);
      plan.income.events = plan.income.events.filter((e) => e.id === "ev-1");
      state = { plans: [plan] };
    },
  };
  const snapshots = {
    guard: (_snapshot, write) => write(),
    async create() {
      return { id: "snap-event" };
    },
  };
  registerUpdatePlanEventTool(server, bridge, snapshots);

  const result = await server.handlers.get("projectionlab_update_plan_event")({
    planIdentifier: "codex",
    section: "income",
    eventIdentifier: "ev-2",
    pathChanges: { amount: 200 },
    confirm: true,
  });
  assert.equal(result.isError, undefined);
  const out = resultJson(result);
  assert.equal(out.verified, false);
  assert.ok(
    out.verificationIssues.some(
      (issue) => issue.path === "amount" && issue.reason === "absent",
    ),
    JSON.stringify(out.verificationIssues),
  );
});

test("event update requires exactly one patch mode before reading", async () => {
  const server = fakeServer();
  let bridgeCalled = false;
  const bridge = {
    async apiContract() {
      bridgeCalled = true;
      return 2;
    },
    async editAccess() {
      return "enabled";
    },
    async exportData() {
      bridgeCalled = true;
      return asV5Export(initialState());
    },
  };
  registerUpdatePlanEventTool(server, bridge, { create: async () => {}, guard: (_snapshot, write) => write(), });
  const handler = server.handlers.get("projectionlab_update_plan_event");

  for (const input of [
    {},
    { patch: { amount: 1 }, pathChanges: { amount: 1 } },
  ]) {
    const result = await handler({
      planIdentifier: "codex",
      section: "income",
      eventIdentifier: "Salary",
      confirm: false,
      ...input,
    });
    assert.equal(result.isError, true);
    assert.match(JSON.parse(result.content[0].text).message, /exactly one/);
  }
  assert.equal(bridgeCalled, false);
});
