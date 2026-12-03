// Switched-off copies: keys starting with "_" (other than _meta), such as an
// account event's `_rothConversions` or `variables.bondSettings._allocation`.
// Every raw read adds a top-level switchedOffKeys note listing their paths,
// leaves the data itself as stored, and every write refuses to change them.
// All values are synthetic.

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { v5Export } from "./fixtures/v5-export.mjs";

process.env.PL_API_KEY = "test-api-key";
process.env.HOME = mkdtempSync(join(tmpdir(), "plmcp-switched-off-home-"));
process.env.PL_SNAPSHOT_DIR = join(process.env.HOME, "snapshots");
process.env.LOG_LEVEL = "error";

const { registerGetPlanTool } = await import("../dist/tools/getPlan.js");
const { registerGetPlanSectionTool } = await import("../dist/tools/getPlanSection.js");
const { registerGetPlanSettingsTool } = await import("../dist/tools/getPlanSettings.js");
const { registerGetCurrentFinancesTool } = await import("../dist/tools/getCurrentFinances.js");
const { registerExportTool } = await import("../dist/tools/export.js");
const { registerUpdatePlanEventTool } = await import("../dist/tools/updatePlanEvent.js");
const { registerUpdatePlanSettingsTool } = await import("../dist/tools/updatePlanSettings.js");
const { registerUpdatePlanSectionTool } = await import("../dist/tools/updatePlanSection.js");
const { registerUpdateAccountTool } = await import("../dist/tools/updateAccount.js");
const { registerAddPlanEventTool } = await import("../dist/tools/addPlanEvent.js");
const { FILE_THRESHOLD } = await import("../dist/largeOutput.js");
const {
  SWITCHED_OFF_MEANING,
  changedSwitchedOffPaths,
  findSwitchedOffPaths,
} = await import("../dist/switchedOff.js");

/** The fixture with switched-off copies nested in a plan and an account. */
function withSwitchedOff() {
  const state = v5Export();
  const plan = state.documents.plans[0];
  plan.accounts.events[0]._rothConversions = {
    type: "$",
    amount: 1000,
    start: { type: "keyword", value: "now", modifier: "include" },
  };
  plan.accounts.events[0].rothConversions = { type: "$", amount: 0 };
  plan.variables = {
    estimateTaxes: true,
    bondSettings: { _allocation: { data: [] }, allocation: { data: [] } },
  };
  plan.expenses.events[0]._meta = { deletion: "locked" };
  state.documents.currentFinances.accounts.acct_401k._legacyFlag = { on: false };
  return state;
}

function bridgeFor(state) {
  const writes = [];
  const record = (name) => async (...args) => {
    writes.push(name);
    if (name.startsWith("restorePlans")) {
      state.documents.plans = structuredClone(name === "restorePlans" ? args[0] : args[1]);
    }
  };
  return {
    writes,
    async editAccess() {
      return "enabled";
    },
    async apiContract() {
      return 2;
    },
    async exportData() {
      return structuredClone(state);
    },
    restorePlans: record("restorePlans"),
    restorePlansIfUnchanged: record("restorePlansIfUnchanged"),
    restoreSettings: record("restoreSettings"),
    restoreCurrentFinances: record("restoreCurrentFinances"),
    updateAccount: record("updateAccount"),
  };
}

const snapshots = {
  guard: (_snapshot, write) => write(),
  async create() {
    return { id: "snap-1" };
  },
  async get() {
    return undefined;
  },
  async list() {
    return [];
  },
};

function tools(bridge) {
  const map = new Map();
  const server = {
    registerTool(name, definition, handler) {
      map.set(name, { definition, handler });
    },
  };
  registerGetPlanTool(server, bridge);
  registerGetPlanSectionTool(server, bridge);
  registerGetPlanSettingsTool(server, bridge);
  registerGetCurrentFinancesTool(server, bridge);
  registerExportTool(server, bridge);
  registerUpdatePlanEventTool(server, bridge, snapshots);
  registerUpdatePlanSettingsTool(server, bridge, snapshots);
  registerUpdatePlanSectionTool(server, bridge, snapshots);
  registerUpdateAccountTool(server, bridge, snapshots);
  registerAddPlanEventTool(server, bridge, snapshots);
  return {
    map,
    call: (name, input = {}) => map.get(name).handler(input),
  };
}

const parse = (result) => JSON.parse(result.content[0].text);
const planHeader = (result) =>
  JSON.parse(result.content[0].text.slice("Plan summary: ".length).split("\n\nFull plan data:\n")[0]);

test("findSwitchedOffPaths lists each switched-off key once and skips _meta", () => {
  const paths = findSwitchedOffPaths({
    a: { _off: { _inner: 1 }, on: 1 },
    list: [{ _x: 1 }, { _meta: { _y: 1 } }],
  });
  assert.deepEqual(paths, ["a._off", "list[0]._x"]);
});

test("changedSwitchedOffPaths ignores copies carried back unchanged and matches items by id", () => {
  const before = { events: [{ id: "a", _x: 1 }, { id: "b" }] };
  assert.deepEqual(
    changedSwitchedOffPaths(before, { events: [{ id: "b" }, { id: "a", _x: 1 }] }),
    [],
  );
  assert.deepEqual(
    changedSwitchedOffPaths(before, { events: [{ id: "a", _x: 2 }, { id: "b", _y: 1 }] }),
    ["events[0]._x", "events[1]._y"],
  );
});

test("changedSwitchedOffPaths ignores key order inside a copy carried back", () => {
  const before = { _x: { a: 1, b: { c: 2, d: 3 } } };
  assert.deepEqual(changedSwitchedOffPaths(before, { _x: { b: { d: 3, c: 2 }, a: 1 } }), []);
  assert.deepEqual(changedSwitchedOffPaths(before, { _x: { b: { d: 3, c: 2 }, a: 1, e: 4 } }), ["_x"]);
});

test("changedSwitchedOffPaths lists a copy lost under a field that stays, not under a deleted item", () => {
  assert.deepEqual(changedSwitchedOffPaths({ a: { _x: 1 } }, { a: null }), ["a._x"]);
  assert.deepEqual(changedSwitchedOffPaths({ a: { b: { _x: 1 } } }, { a: {} }), ["a.b._x"]);
  assert.deepEqual(changedSwitchedOffPaths({ a: { b: { _x: 1 } }, c: 1 }, { c: 1 }), ["a.b._x"]);
  // Deleting an item takes its copies with it.
  assert.deepEqual(
    changedSwitchedOffPaths({ events: [{ id: "a", _x: 1 }, { id: "b" }] }, { events: [{ id: "b" }] }),
    [],
  );
});

test("get_plan adds a top-level note listing the switched-off paths, data unchanged", async () => {
  const state = withSwitchedOff();
  const { call } = tools(bridgeFor(state));
  const result = await call("projectionlab_get_plan", { planIdentifier: "Main Plan" });
  const header = planHeader(result);
  assert.equal(header.switchedOffKeys.meaning, SWITCHED_OFF_MEANING);
  assert.deepEqual([...header.switchedOffKeys.paths].sort(), [
    "accounts.events[0]._rothConversions",
    "variables.bondSettings._allocation",
  ]);
  const text = result.content[0].text;
  assert.ok(text.includes('"_rothConversions"'), "data keeps the stored key");
});

test("get_plan_section notes paths relative to the returned data, with and without listPaths", async () => {
  const { call } = tools(bridgeFor(withSwitchedOff()));
  const section = parse(
    await call("projectionlab_get_plan_section", { planIdentifier: "Main Plan", section: "accounts" }),
  );
  assert.deepEqual(section.switchedOffKeys.paths, ["events[0]._rothConversions"]);
  assert.ok(section.data.events[0]._rothConversions, "data keeps the stored key");

  const listed = parse(
    await call("projectionlab_get_plan_section", {
      planIdentifier: "Main Plan",
      section: "accounts",
      eventIdentifier: "plan_main_ev_brokerage",
      listPaths: true,
    }),
  );
  assert.deepEqual(listed.switchedOffKeys.paths, ["_rothConversions"]);

  const clean = parse(
    await call("projectionlab_get_plan_section", { planIdentifier: "Main Plan", section: "expenses" }),
  );
  assert.equal(clean.switchedOffKeys, undefined, "_meta is not a switched-off copy");
});

test("get_plan_settings and get_current_finances add the note", async () => {
  const { call } = tools(bridgeFor(withSwitchedOff()));
  const settings = parse(
    await call("projectionlab_get_plan_settings", { planIdentifier: "Main Plan" }),
  );
  assert.deepEqual(settings.switchedOffKeys.paths, ["variables.bondSettings._allocation"]);

  const finances = parse(await call("projectionlab_get_current_finances", {}));
  assert.deepEqual(finances.switchedOffKeys.paths, ["accounts.acct_401k._legacyFlag"]);

  const account = parse(
    await call("projectionlab_get_current_finances", { accountId: "acct_401k", listPaths: true }),
  );
  assert.deepEqual(account.switchedOffKeys.paths, ["_legacyFlag"]);
});

test("export_data adds the note beside the unchanged export", async () => {
  const state = withSwitchedOff();
  const { call } = tools(bridgeFor(state));
  const result = await call("projectionlab_export_data");
  const data = JSON.parse(result.content[0].text);
  assert.ok(data.documents.plans[0].accounts.events[0]._rothConversions);
  const note = JSON.parse(result.content[1].text).switchedOffKeys;
  assert.deepEqual(note.paths.sort(), [
    "documents.currentFinances.accounts.acct_401k._legacyFlag",
    "documents.plans[0].accounts.events[0]._rothConversions",
    "documents.plans[0].variables.bondSettings._allocation",
  ]);
});

test("a truncated export's pointer carries a note scanned from the whole file", async () => {
  const state = withSwitchedOff();
  // Pad the second plan so the export goes to a file, and put a switched-off
  // copy past the inline limit.
  state.documents.plans[1].notes = "x".repeat(FILE_THRESHOLD);
  state.documents.plans[1].variables = { _late: { on: false } };
  const { call } = tools(bridgeFor(state));
  const pointer = parse(await call("projectionlab_export_data"));
  assert.equal(pointer.truncated, true);
  assert.ok(pointer.switchedOffKeys.paths.includes("documents.plans[1].variables._late"));
  const saved = JSON.parse(readFileSync(pointer.filePath, "utf8"));
  assert.deepEqual(saved.documents.plans[1].variables, { _late: { on: false } });
});

test("reads of data without switched-off copies add no note", async () => {
  const { call } = tools(bridgeFor(v5Export()));
  assert.equal(planHeader(await call("projectionlab_get_plan", { planIdentifier: "Main Plan" })).switchedOffKeys, undefined);
  assert.equal(
    parse(await call("projectionlab_get_plan_section", { planIdentifier: "Main Plan", section: "accounts" })).switchedOffKeys,
    undefined,
  );
  assert.equal(parse(await call("projectionlab_get_plan_settings", { planIdentifier: "Main Plan" })).switchedOffKeys, undefined);
  assert.equal(parse(await call("projectionlab_get_current_finances", {})).switchedOffKeys, undefined);
  const exported = await call("projectionlab_export_data");
  assert.equal(exported.content.length, 1);
});

test("raw read tool descriptions mention the note", () => {
  const { map } = tools(bridgeFor(v5Export()));
  for (const name of [
    "projectionlab_get_plan",
    "projectionlab_get_plan_section",
    "projectionlab_get_plan_settings",
    "projectionlab_get_current_finances",
    "projectionlab_export_data",
  ]) {
    assert.match(map.get(name).definition.description, /switchedOffKeys/, name);
  }
});

function assertRefused(result, path, active) {
  assert.equal(result.isError, true, result.content[0].text);
  const error = JSON.parse(result.content[0].text);
  assert.equal(error.error, "INVALID_INPUT");
  assert.ok(error.message.includes(path), error.message);
  assert.ok(error.message.includes("switched-off"), error.message);
  assert.ok(error.suggestion.includes(active), error.suggestion);
}

test("writes refuse a path segment starting with _ and name the active field", async () => {
  const bridge = bridgeFor(withSwitchedOff());
  const { call } = tools(bridge);
  assertRefused(
    await call("projectionlab_update_plan_event", {
      planIdentifier: "Main Plan",
      section: "accounts",
      eventIdentifier: "plan_main_ev_brokerage",
      pathChanges: { "_rothConversions.amount": 5 },
    }),
    "_rothConversions.amount",
    "rothConversions.amount",
  );
  assertRefused(
    await call("projectionlab_update_plan_event", {
      planIdentifier: "Main Plan",
      section: "accounts",
      eventIdentifier: "plan_main_ev_brokerage",
      patch: { _rothConversions: { type: "$", amount: 5 } },
    }),
    "_rothConversions",
    "rothConversions",
  );
  assertRefused(
    await call("projectionlab_update_plan_settings", {
      planIdentifier: "Main Plan",
      section: "variables",
      changes: { "bondSettings._allocation.data": [] },
    }),
    "bondSettings._allocation",
    "bondSettings.allocation",
  );
  assertRefused(
    await call("projectionlab_update_plan_settings", {
      planIdentifier: "Main Plan",
      section: "variables",
      changes: { bondSettings: { _allocation: { data: [[1, 2]] }, allocation: { data: [] } } },
    }),
    "bondSettings._allocation",
    "bondSettings.allocation",
  );
  assertRefused(
    await call("projectionlab_update_account", {
      accountId: "acct_401k",
      pathChanges: { "_legacyFlag.on": true },
    }),
    "_legacyFlag.on",
    "legacyFlag.on",
  );
  assertRefused(
    await call("projectionlab_add_plan_event", {
      planIdentifier: "Main Plan",
      section: "expenses",
      type: "living-expenses",
      name: "New",
      amount: 10,
      start: { keyword: "now" },
      pathChanges: { _hidden: true },
    }),
    "_hidden",
    "hidden",
  );
  assert.deepEqual(bridge.writes, []);
});

test("update_plan_section refuses a changed switched-off copy but allows one carried back", async () => {
  const state = withSwitchedOff();
  const bridge = bridgeFor(state);
  const { call } = tools(bridge);
  const accounts = structuredClone(state.documents.plans[0].accounts);

  accounts.events[0].rothConversions.amount = 7;
  const kept = parse(
    await call("projectionlab_update_plan_section", {
      planIdentifier: "Main Plan",
      section: "accounts",
      sectionData: accounts,
    }),
  );
  assert.equal(kept.dryRun, true, JSON.stringify(kept));

  accounts.events[0]._rothConversions.amount = 2;
  assertRefused(
    await call("projectionlab_update_plan_section", {
      planIdentifier: "Main Plan",
      section: "accounts",
      sectionData: accounts,
    }),
    "accounts.events[0]._rothConversions",
    "accounts.events[0].rothConversions",
  );
});

test("a legacy patch that leaves out a switched-off copy goes through", async () => {
  const { call } = tools(bridgeFor(withSwitchedOff()));
  const dry = parse(
    await call("projectionlab_update_plan_event", {
      planIdentifier: "Main Plan",
      section: "accounts",
      eventIdentifier: "plan_main_ev_brokerage",
      patch: { rothConversions: { type: "$", amount: 5 } },
    }),
  );
  assert.equal(dry.dryRun, true, JSON.stringify(dry));
});

test("a write to an ordinary path beside a switched-off copy goes through", async () => {
  const { call } = tools(bridgeFor(withSwitchedOff()));
  const dry = parse(
    await call("projectionlab_update_plan_event", {
      planIdentifier: "Main Plan",
      section: "accounts",
      eventIdentifier: "plan_main_ev_brokerage",
      pathChanges: { "rothConversions.amount": 5 },
    }),
  );
  assert.equal(dry.dryRun, true, JSON.stringify(dry));
});
