// Bracketed array indexes in write paths, and milestone criteria listed by
// index. Every id and figure is made up.

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restorePlansIfUnchanged } from "./helpers/checked-restore.mjs";
import { asV5Export } from "./helpers/v5-envelope.mjs";

process.env.PL_API_KEY = "test-api-key";
process.env.PL_SNAPSHOT_DIR = join(mkdtempSync(join(tmpdir(), "plmcp-indexed-")), "snapshots");
process.env.LOG_LEVEL = "error";

const { applyExistingPathChanges, normalizePath } = await import("../dist/pathPatch.js");
const { registerUpdatePlanEventTool } = await import("../dist/tools/updatePlanEvent.js");
const { registerGetPlanSectionTool } = await import("../dist/tools/getPlanSection.js");

const CONTEXT = { label: "event field", discoveryTool: "listPaths", example: "{}" };

function setup() {
  let plans = [
    {
      id: "plan-1",
      name: "main",
      milestones: [
        {
          id: "ms-1",
          name: "Retirement",
          criteria: [
            { type: "age", value: 60, modifier: "include" },
            { type: "year", value: 2040, modifier: "include" },
          ],
        },
      ],
    },
  ];
  const bridge = {
    async apiContract() { return 2; },
    async editAccess() { return "enabled"; },
    async exportData() { return asV5Export({ plans: structuredClone(plans) }); },
    restorePlansIfUnchanged,
    async restorePlans(next) { plans = structuredClone(next); },
  };
  const snapshots = { guard: (_s, write) => write(), async create() { return { id: "snap-1" }; } };
  const handlers = new Map();
  const server = { registerTool: (name, _d, handler) => handlers.set(name, handler) };
  registerUpdatePlanEventTool(server, bridge, snapshots);
  registerGetPlanSectionTool(server, bridge);
  const call = async (name, args) => JSON.parse((await handlers.get(name)(args)).content[0].text);
  return { call, milestone: () => plans[0].milestones[0] };
}

test("a bracketed index addresses the same value as a dot segment", () => {
  assert.equal(normalizePath("criteria[0].value"), "criteria.0.value");
  assert.equal(normalizePath("a[1][2].b"), "a.1.2.b");
  const { updated, changes } = applyExistingPathChanges(
    { criteria: [{ value: 1 }] },
    { "criteria[0].value": 2 },
    CONTEXT,
  );
  assert.equal(updated.criteria[0].value, 2);
  assert.deepEqual(changes, { "criteria.0.value": { before: 1, after: 2 } });
});

test("two spellings of one path in a request are refused", () => {
  assert.throws(
    () => applyExistingPathChanges({ criteria: [{ value: 1 }] }, { "criteria[0].value": 2, "criteria.0.value": 3 }, CONTEXT),
    /both address "criteria.0.value"/,
  );
});

test("update_plan_event changes one milestone criterion by indexed path", async () => {
  const { call, milestone } = setup();
  const done = await call("projectionlab_update_plan_event", {
    planIdentifier: "main", section: "milestones", eventIdentifier: "Retirement",
    pathChanges: { "criteria[1].value": 2041 }, confirm: true,
  });
  assert.equal(done.verified, true);
  assert.equal(milestone().criteria[1].value, 2041);
  assert.equal(milestone().criteria[0].value, 60);
});

test("get_plan_section lists a milestone's criteria by index", async () => {
  const { call } = setup();
  const listed = await call("projectionlab_get_plan_section", {
    planIdentifier: "main", section: "milestones", eventIdentifier: "Retirement", listPaths: true,
  });
  const paths = listed.data.map((entry) => entry.path);
  assert.ok(paths.includes("criteria.0.value"), JSON.stringify(paths));
  assert.ok(paths.includes("criteria.1.type"));
  const value = listed.data.find((entry) => entry.path === "criteria.0.value");
  assert.ok(value.description, "criteria fields carry their data model description");
});
