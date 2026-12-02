// Life expectancy timings on plan events: update_plan_event refuses a start
// or end ProjectionLab 5 could not place on the timeline. Every id and figure
// is made up.

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restorePlansIfUnchanged } from "./helpers/checked-restore.mjs";
import { asV5Export } from "./helpers/v5-envelope.mjs";

process.env.PL_API_KEY = "test-api-key";
process.env.PL_SNAPSHOT_DIR = join(mkdtempSync(join(tmpdir(), "plmcp-timing-")), "snapshots");
process.env.LOG_LEVEL = "error";

const { registerUpdatePlanEventTool } = await import("../dist/tools/updatePlanEvent.js");
const { timingWriteRefusal, planHousehold } = await import("../dist/eventFields.js");

const COUPLE = { people: { me: { id: "p-b" }, spouse: { id: "p-a" } } };
const SINGLE = { people: { me: { id: "p-b" } } };

function setup(household = COUPLE, planExtras = {}) {
  let plans = [
    {
      id: "plan-1",
      name: "main",
      milestones: [{ id: "retirement", name: "Retirement" }],
      expenses: {
        events: [
          {
            id: "rent-1", kind: "expense", type: "rent", name: "Rent", amount: 50,
            start: { type: "keyword", value: "now" },
            end: { type: "milestone", value: "retirement" },
          },
        ],
      },
      ...planExtras,
    },
  ];
  const bridge = {
    async apiContract() { return 2; },
    async editAccess() { return "enabled"; },
    async exportData() {
      return asV5Export({ plans: structuredClone(plans), currentFinances: { schema: 5, accounts: {}, household } });
    },
    restorePlansIfUnchanged,
    async restorePlans(next) { plans = structuredClone(next); },
  };
  const snapshots = { guard: (_s, write) => write(), async create() { return { id: "snap-1" }; } };
  const handlers = new Map();
  registerUpdatePlanEventTool({ registerTool: (name, _d, handler) => handlers.set(name, handler) }, bridge, snapshots);
  return {
    update: async (pathChanges, confirm = false) =>
      JSON.parse((await handlers.get("projectionlab_update_plan_event")({
        planIdentifier: "main", section: "expenses", eventIdentifier: "Rent", pathChanges, confirm,
      })).content[0].text),
    events: () => plans[0].expenses.events,
  };
}

test("a well-formed last life expectancy end is written", async () => {
  const { update, events } = setup();
  const end = { type: "lastLifeExpectancy", personIds: ["p-a", "p-b"] };
  const done = await update({ end }, true);
  assert.equal(done.verified, true);
  assert.deepEqual(events()[0].end, end);
});

test("a life expectancy end for one household person is written", async () => {
  const { update, events } = setup();
  const done = await update({ end: { type: "lifeExpectancy", personId: "p-a" } }, true);
  assert.equal(done.verified, true);
  assert.equal(events()[0].end.personId, "p-a");
});

test("malformed life expectancy timings are refused", async () => {
  const { update } = setup();
  for (const [pathChanges, pattern] of [
    [{ "end.type": "lastLifeExpectancy" }, /carries a value/],
    [{ end: { type: "lastLifeExpectancy", personIds: ["p-b", "p-a"] } }, /ascending order/],
    [{ end: { type: "lastLifeExpectancy", personIds: ["p-a", "p-a"] } }, /two different/],
    [{ end: { type: "lastLifeExpectancy", personIds: ["p-a", "p-z"] } }, /"p-z", not a household person/],
    [{ end: { type: "lifeExpectancy", personId: "p-z" } }, /not a household person/],
    [{ start: { type: "lifeExpectancy" } }, /needs personId/],
  ]) {
    const result = await update(pathChanges);
    assert.equal(result.error, "INVALID_INPUT", JSON.stringify(pathChanges));
    assert.match(result.message, pattern, JSON.stringify(pathChanges));
  }
});

test("a last life expectancy timing is refused for a one-person household", async () => {
  const { update } = setup(SINGLE);
  const result = await update({ end: { type: "lastLifeExpectancy", personIds: ["p-a", "p-b"] } });
  assert.equal(result.error, "INVALID_INPUT");
  assert.match(result.message, /household has one/);
});

test("a custom plan's household comes from its own starting conditions", () => {
  const custom = { startingConditionsType: "custom", startingConditions: { household: SINGLE } };
  assert.equal(planHousehold(custom, { household: COUPLE }), SINGLE);
  assert.equal(planHousehold({ startingConditionsType: "default" }, { household: COUPLE }), COUPLE);
});

test("timings other than life expectancy, and unchanged timings, pass", () => {
  const event = { end: { type: "lastLifeExpectancy", personIds: ["p-b", "p-a"] } };
  assert.equal(timingWriteRefusal(event, ["amount"], COUPLE), null);
  assert.equal(timingWriteRefusal({ end: { type: "year", value: 2040 } }, ["end"], COUPLE), null);
  // Without a readable household only the shape is checked.
  assert.equal(timingWriteRefusal({ end: { type: "lifeExpectancy", personId: "anyone" } }, ["end"], undefined), null);
});

test("a milestone timing naming no milestone of the plan is refused", async () => {
  const { update, events } = setup();
  const result = await update({ "end.value": "lastLifeExpectancy" });
  assert.equal(result.error, "INVALID_INPUT");
  assert.match(result.message, /names milestone "lastLifeExpectancy", which this plan does not have/);
  assert.match(result.hint ?? result.suggestion ?? JSON.stringify(result), /"type": "lastLifeExpectancy", "personIds"/);
  const done = await update({ "end.value": "retirement" }, true);
  assert.equal(done.error, undefined);
  assert.equal(events()[0].end.value, "retirement");
  // A plan-to-plan comparison token is not checked against the ids.
  assert.equal(timingWriteRefusal({ end: { type: "milestone", value: "@milestones:Retirement" } }, ["end"], COUPLE, ["retirement"]), null);
});
