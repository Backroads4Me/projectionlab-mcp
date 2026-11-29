// A write the bridge refuses before sending it to ProjectionLab changes
// nothing, so it leaves no backup behind; a rollback that stops partway says
// which sections it restored.

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { v5Export } from "./fixtures/v5-export.mjs";

process.env.PL_API_KEY = "test-api-key";
process.env.PL_SNAPSHOT_DIR = join(mkdtempSync(join(tmpdir(), "plmcp-refused-writes-")), "snapshots");
process.env.LOG_LEVEL = "error";

const { SnapshotManager } = await import("../dist/snapshot.js");
const { ProjectionLabError } = await import("../dist/errors.js");
const { registerSnapshotTools } = await import("../dist/tools/snapshots.js");

const refusal = (code) => new ProjectionLabError(code, `${code} refusal`, "try again");

for (const code of ["PLAN_CONFLICT", "APP_BUSY", "READ_ONLY_MODE"]) {
  test(`a write refused with ${code} removes its snapshot`, async () => {
    const snapshots = new SnapshotManager();
    const before = (await snapshots.list()).length;
    const snapshot = await snapshots.create("updatePlanEvent", ["plans"], { plans: [] });
    await assert.rejects(
      snapshots.guard(snapshot, async () => {
        throw refusal(code);
      }),
      { code },
    );
    assert.equal((await snapshots.list()).length, before);
  });
}

test("a write that fails any other way keeps its snapshot", async () => {
  const snapshots = new SnapshotManager();
  const snapshot = await snapshots.create("updatePlanEvent", ["plans"], { plans: [] });
  await assert.rejects(snapshots.guard(snapshot, async () => {
    throw refusal("TIMEOUT");
  }));
  await assert.rejects(snapshots.guard(snapshot, async () => {
    throw new Error("socket closed");
  }));
  assert.ok((await snapshots.list()).some((saved) => saved.id === snapshot.id));
});

test("a successful write keeps its snapshot and returns the write's result", async () => {
  const snapshots = new SnapshotManager();
  const snapshot = await snapshots.create("updatePlanEvent", ["plans"], { plans: [] });
  assert.equal(await snapshots.guard(snapshot, async () => "written"), "written");
  assert.ok((await snapshots.list()).some((saved) => saved.id === snapshot.id));
});

/** A bridge whose plans write succeeds and whose settings write throws `settingsError`. */
function bridgeFor(state, { plansError, settingsError } = {}) {
  const writes = [];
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
    async restorePlansIfUnchanged(_read, plans) {
      if (plansError) throw plansError;
      writes.push("plans");
      state.documents.plans = structuredClone(plans);
    },
    async restoreSettings() {
      if (settingsError) throw settingsError;
      writes.push("settings");
    },
  };
}

function rollbackTool(bridge, snapshots) {
  let handler;
  registerSnapshotTools(
    {
      registerTool(name, _definition, h) {
        if (name === "projectionlab_rollback") handler = h;
      },
    },
    bridge,
    snapshots,
  );
  return async (input) => {
    const result = await handler(input);
    return { isError: result.isError === true, text: result.content[0].text };
  };
}

test("a rollback that stops after the plans names what it restored", async () => {
  const state = v5Export();
  const snapshots = new SnapshotManager();
  const saved = await snapshots.create("restoreSettings", ["plans", "settings"], {
    plans: structuredClone(state.documents.plans),
    settings: structuredClone(state.documents.settings),
  });
  const bridge = bridgeFor(state, { settingsError: refusal("TIMEOUT") });
  const before = (await snapshots.list()).length;

  const result = await rollbackTool(bridge, snapshots)({ snapshotId: saved.id, confirm: true });

  assert.equal(result.isError, true, result.text);
  assert.deepEqual(bridge.writes, ["plans"]);
  assert.match(result.text, /plans restored, settings not/);
  const all = await snapshots.list();
  assert.equal(all.length, before + 1, "the pre-rollback snapshot stays");
  const pre = all.find((s) => s.operation === `rollback_pre_${saved.id}`);
  assert.ok(pre);
  assert.match(result.text, new RegExp(pre.id));
});

test("a rollback refused before any write removes its pre-rollback snapshot", async () => {
  const state = v5Export();
  const snapshots = new SnapshotManager();
  const saved = await snapshots.create("restorePlans", ["plans"], {
    plans: structuredClone(state.documents.plans),
  });
  const bridge = bridgeFor(state, { plansError: refusal("APP_BUSY") });
  const before = (await snapshots.list()).length;

  const result = await rollbackTool(bridge, snapshots)({ snapshotId: saved.id, confirm: true });

  assert.equal(result.isError, true, result.text);
  assert.match(result.text, /APP_BUSY/);
  assert.equal((await snapshots.list()).length, before);
});
