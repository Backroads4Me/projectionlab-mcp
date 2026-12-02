// projectionlab_add_plan_event builds a new income or expense item from
// ProjectionLab's own type defaults, and projectionlab_remove_plan_event
// removes one, refusing items the app would not let you delete.

import assert from "node:assert/strict";
import test from "node:test";
import { restorePlansIfUnchanged } from "./helpers/checked-restore.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asV5Export } from "./helpers/v5-envelope.mjs";

process.env.PL_API_KEY = "test-api-key";
process.env.PL_SNAPSHOT_DIR = join(
  mkdtempSync(join(tmpdir(), "plmcp-add-remove-")),
  "snapshots",
);
process.env.LOG_LEVEL = "error";

const { registerAddPlanEventTool } = await import("../dist/tools/addPlanEvent.js");
const { registerRemovePlanEventTool } = await import(
  "../dist/tools/removePlanEvent.js"
);
const { PLAN_EVENT_TEMPLATES, newPlanEvent } = await import(
  "../dist/planEventTemplates.js"
);

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function initialState() {
  return {
    plans: [
      {
        id: "plan-1",
        name: "main",
        milestones: [
          { id: "retirement", name: "Retirement" },
          { id: "ms-house", name: "Buy House" },
        ],
        income: {
          events: [
            { id: "income-1", kind: "income", type: "salary", name: "Salary", amount: 1 },
          ],
        },
        expenses: {
          events: [
            { id: "exp-1", kind: "expense", type: "rent", name: "Rent", amount: 1 },
            { id: "exp-2", kind: "expense", type: "medicare", name: "Medicare", generated: true },
            { id: "exp-3", kind: "expense", type: "debt", name: "Car Loan", debtId: "debt-1" },
            { id: "exp-4", kind: "expense", type: "other", name: "Locked", _meta: { deletion: "locked" } },
            { id: "exp-5", kind: "expense", type: "pets", name: "Pets", amount: 1 },
          ],
        },
        accounts: {
          events: [{ id: "acct-1", name: "Savings", fundingSource: "exp-5" }],
        },
      },
    ],
  };
}

function setup({ editAccess = "enabled", dropWrites = false } = {}) {
  let state = initialState();
  const actions = [];
  const bridge = {
    async apiContract() { return 2; },
    async editAccess() { return editAccess; },
    async exportData() { return asV5Export(structuredClone(state)); },
    restorePlansIfUnchanged,
    async restorePlans(plans) {
      actions.push("restore");
      if (!dropWrites) state = { plans: structuredClone(plans) };
    },
  };
  const snapshots = {
    guard: (_snapshot, write) => write(),
    async create(operation) {
      actions.push(`snapshot:${operation}`);
      return { id: "snap-1" };
    },
  };
  const handlers = new Map();
  const definitions = new Map();
  const server = {
    registerTool(name, definition, handler) {
      handlers.set(name, handler);
      definitions.set(name, definition);
    },
  };
  registerAddPlanEventTool(server, bridge, snapshots);
  registerRemovePlanEventTool(server, bridge, snapshots);
  const call = async (name, args) => {
    const result = await handlers.get(name)({ confirm: false, ...args });
    return { result, body: JSON.parse(result.content[0].text) };
  };
  return {
    actions,
    definitions,
    add: (args) => call("projectionlab_add_plan_event", { planIdentifier: "main", ...args }),
    remove: (args) => call("projectionlab_remove_plan_event", { planIdentifier: "main", ...args }),
    state: () => state,
  };
}

test("templates build events the way ProjectionLab does", () => {
  const event = newPlanEvent("expenses", "rent");
  assert.equal(event.kind, "expense");
  assert.equal(event.type, "rent");
  assert.equal(event.name, "Rent");
  assert.match(event.id, UUID_V4);
  assert.deepEqual(event.start, { type: "keyword", value: "beforeCurrentYear" });
  assert.equal(newPlanEvent("income", "salary").kind, "income");
  assert.notEqual(newPlanEvent("expenses", "rent").id, event.id);
  // A new event's nested values are its own, not the template's.
  event.yearlyChange.amount = 99;
  assert.notEqual(PLAN_EVENT_TEMPLATES.expenses.rent.defaults.yearlyChange.amount, 99);
});

test("annotations: add is not destructive, remove is", () => {
  const { definitions } = setup();
  assert.equal(definitions.get("projectionlab_add_plan_event").annotations.destructiveHint, false);
  assert.equal(definitions.get("projectionlab_add_plan_event").annotations.idempotentHint, false);
  assert.equal(definitions.get("projectionlab_remove_plan_event").annotations.destructiveHint, true);
});

test("add dry run previews the event and writes nothing", async () => {
  const { add, actions } = setup();
  const { body } = await add({
    section: "expenses",
    type: "vacation",
    name: "Trip",
    amount: 4000,
    start: { year: 2030 },
    end: { milestone: "retirement" },
  });
  assert.equal(body.dryRun, true);
  assert.equal(body.event.name, "Trip");
  assert.equal(body.event.amount, 4000);
  assert.deepEqual(body.event.start, { type: "year", value: "2030-01-01" });
  assert.deepEqual(body.event.end, {
    type: "milestone",
    value: "retirement",
    modifier: "include",
  });
  assert.match(body.summary, /add expenses item "Trip"/);
  assert.match(body.summary, /Starts: 2030/);
  assert.match(body.summary, /Ends: Retirement/);
  assert.deepEqual(actions, []);
});

test("add confirmed appends the event, snapshots first, and verifies", async () => {
  const { add, actions, state } = setup();
  const { body } = await add({
    section: "income",
    type: "side-hustle",
    amount: 500,
    pathChanges: { frequency: "monthly" },
    start: { year: 2027 },
    end: { milestone: "Buy House" },
    confirm: true,
  });
  assert.equal(body.success, true, JSON.stringify(body));
  assert.equal(body.verified, true);
  assert.deepEqual(actions, ["snapshot:addPlanEvent", "restore"]);
  const events = state().plans[0].income.events;
  assert.equal(events.length, 2);
  const added = events[1];
  assert.match(added.id, UUID_V4);
  assert.equal(added.type, "side-hustle");
  assert.equal(added.name, PLAN_EVENT_TEMPLATES.income["side-hustle"].title);
  assert.equal(added.frequency, "monthly");
  // A monthly event stores a year as a date.
  assert.deepEqual(added.start, { type: "date", value: "2027-01-01" });
  assert.equal(added.end.value, "ms-house");
});

test("add reports an unverified write", async () => {
  const { add } = setup({ dropWrites: true });
  const { body } = await add({ section: "expenses", type: "pets", confirm: true });
  assert.equal(body.success, true);
  assert.equal(body.verified, false);
});

test("add refuses types it does not support, with the reason", async () => {
  const { add, actions } = setup();
  for (const [section, type, pattern] of [
    ["expenses", "debt", /Current Finances/],
    ["expenses", "medicare", /generates/],
    ["income", "social-security", /birth dates/],
    ["expenses", "spaceship", /Unknown expenses type/],
  ]) {
    const { result } = await add({ section, type });
    assert.equal(result.isError, true, type);
    assert.match(result.content[0].text, pattern, type);
  }
  assert.deepEqual(actions, []);
});

test("add refuses reserved, duplicate and unknown paths, and unknown milestones", async () => {
  const { add, actions } = setup();
  const cases = [
    [{ pathChanges: { id: "x" } }, /set by the tool/],
    [{ pathChanges: { type: "rent" } }, /set by the tool/],
    [{ pathChanges: { "_meta.deletion": "locked" } }, /set by the tool/],
    [{ pathChanges: { amount: 5 } }, /amount input/],
    [{ start: { year: 2030 }, pathChanges: { "start.value": "2031-01-01" } }, /start input/],
    [{ pathChanges: { start: { type: "milestone", value: "nowhere" } } }, /start input/],
    [{ pathChanges: { "end.type": "keyword" } }, /end input/],
    [{ pathChanges: { notAField: 1 } }, /Unknown event field path/],
    [{ pathChanges: { frequency: 12 } }, /type|JSON/i],
    [{ end: { milestone: "Moon Landing" } }, /No milestone matching/],
  ];
  for (const [args, pattern] of cases) {
    const { result } = await add({ section: "expenses", type: "pets", ...args });
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(result.content[0].text, pattern, JSON.stringify(args));
  }
  assert.deepEqual(actions, []);
});

test("add refuses a redacted secret value", async () => {
  const { add } = setup();
  const { result } = await add({
    section: "expenses",
    type: "pets",
    pathChanges: { icon: "[REDACTED]", apiKey: "[REDACTED]" },
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /redacted secret values at: apiKey/);
});

test("add and remove refuse while plan edits are off", async () => {
  const { add, remove, actions } = setup({ editAccess: "disabled" });
  assert.equal((await add({ section: "expenses", type: "pets" })).result.isError, true);
  assert.equal(
    (await remove({ section: "expenses", eventIdentifier: "Rent" })).result.isError,
    true,
  );
  assert.deepEqual(actions, []);
});

test("remove dry run names the item and writes nothing", async () => {
  const { remove, actions } = setup();
  const { body } = await remove({ section: "expenses", eventIdentifier: "Rent" });
  assert.equal(body.dryRun, true);
  assert.equal(body.eventId, "exp-1");
  assert.match(body.summary, /remove expenses item "Rent"/);
  assert.deepEqual(actions, []);
});

test("remove confirmed drops only that event and verifies", async () => {
  const { remove, actions, state } = setup();
  const { body } = await remove({
    section: "expenses",
    eventIdentifier: "exp-1",
    confirm: true,
  });
  assert.equal(body.success, true, JSON.stringify(body));
  assert.equal(body.verified, true);
  assert.deepEqual(actions, ["snapshot:removePlanEvent", "restore"]);
  const ids = state().plans[0].expenses.events.map((e) => e.id);
  assert.deepEqual(ids, ["exp-2", "exp-3", "exp-4", "exp-5"]);
  assert.equal(state().plans[0].income.events.length, 1);
});

test("remove refuses generated, locked, debt and referenced items", async () => {
  const { remove, actions } = setup();
  for (const [name, pattern] of [
    ["Medicare", /generates/],
    ["Locked", /locks/],
    ["Car Loan", /Current Finances debt/],
    ["Pets", /refers to it at accounts\.events\[0\]\.fundingSource/],
  ]) {
    const { result } = await remove({ section: "expenses", eventIdentifier: name });
    assert.equal(result.isError, true, name);
    assert.match(result.content[0].text, pattern, name);
  }
  assert.deepEqual(actions, []);
});

test("remove refuses an unknown event", async () => {
  const { remove } = setup();
  const { result } = await remove({ section: "income", eventIdentifier: "Nope" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Available events: Salary/);
});

test("the add dry run summary lists the type's defaults the caller left alone", async () => {
  const { add } = setup();
  const { body } = await add({
    section: "expenses",
    type: "vacation",
    name: "Trip",
    amount: 4000,
    pathChanges: { spendingType: "essential" },
  });
  assert.match(body.summary, /Spending Type: .*essential/i);
  assert.doesNotMatch(body.summary, /Spending Type: .*\(default\)/);
  assert.match(body.summary, /\(default\)/);
  assert.match(body.summary, /Recurrence: .*\(default\)/);
  assert.doesNotMatch(body.summary, /Icon/i);
});
