// projectionlab_list_changes: the confirmed writes recorded by the snapshot
// store, listed oldest first with the projectionlab_rollback call that undoes
// each one. Covers the default window (this server process), the `since`
// override and its strict ISO rule, the plain-language lines rebuilt from the
// record, that unreadable records cannot break the list, that the tool reads
// local snapshots only, and that the Plugin API key never comes back.
//
// Run: node --test test/list-changes.test.mjs

import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const API_KEY = "test-api-key";

process.env.PL_API_KEY = API_KEY;
const SNAPSHOT_DIR = join(
  mkdtempSync(join(tmpdir(), "plmcp-list-changes-")),
  "snapshots",
);
process.env.PL_SNAPSHOT_DIR = SNAPSHOT_DIR;
process.env.LOG_LEVEL = "error";

const { registerListChangesTool } = await import("../dist/tools/listChanges.js");
const { SnapshotManager } = await import("../dist/snapshot.js");

function fakeServer() {
  const tools = new Map();
  return {
    tools,
    registerTool(name, definition, handler) {
      tools.set(name, { definition, handler });
    },
  };
}

/** The one tool this module registers, with its definition and handler. */
function register(snapshots) {
  const server = fakeServer();
  registerListChangesTool(server, snapshots);
  assert.deepEqual([...server.tools.keys()], ["projectionlab_list_changes"]);
  return server.tools.get("projectionlab_list_changes");
}

async function call(tool, args = {}) {
  const result = await tool.handler(args);
  return { result, body: JSON.parse(result.content[0].text) };
}

function resetDir() {
  rmSync(SNAPSHOT_DIR, { recursive: true, force: true });
  mkdirSync(SNAPSHOT_DIR, { recursive: true });
}

/**
 * A snapshot file written directly, so a test names its timestamp instead of
 * racing the clock. `data` stands in for the saved section; the tool must
 * never read it.
 */
function writeSnapshot(id, { timestamp, operation, sections, data }) {
  writeFileSync(
    join(SNAPSHOT_DIR, `${id}.json`),
    JSON.stringify({
      id,
      timestamp,
      operation,
      sections,
      layout: "v5",
      data: data ?? { plans: [{ id: "p1", name: "Retire at 55" }] },
    }),
  );
}

const LONG_AGO = "2020-01-01T00:00:00.000Z";

test("the tool is registered as a read of the local snapshots only", () => {
  resetDir();
  const tool = register(new SnapshotManager());
  assert.deepEqual(tool.definition.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  });
  // Two arguments, the server and the snapshot manager: no bridge, so nothing
  // here can reach a browser, and no edit switch stands in its way.
  assert.equal(registerListChangesTool.length, 2);
});

test("lists the changes made since this server process started", async () => {
  resetDir();
  const snapshots = new SnapshotManager();
  const account = await snapshots.create("updateAccount", ["currentFinances"], {
    currentFinances: { accounts: [{ id: "a1", name: "Brokerage", balance: 1 }] },
  });
  // A later millisecond, so the order checked below is by time. Within one
  // millisecond the tool orders by id, which is random here.
  const afterAccount = Date.parse(account.timestamp);
  while (Date.now() <= afterAccount) await new Promise((r) => setTimeout(r, 1));
  const event = await snapshots.create("updatePlanEvent", ["plans"], {
    plans: [{ id: "p1", name: "Retire at 55" }],
  });
  // Written by an earlier server process: outside this session.
  writeSnapshot("00000000-0000-4000-8000-000000000001", {
    timestamp: LONG_AGO,
    operation: "deletePlan",
    sections: ["plans"],
  });

  const { body } = await call(register(snapshots));

  assert.equal(body.session.sinceSource, "processStart");
  const since = Date.parse(body.session.since);
  assert.ok(Number.isFinite(since), "the window start is a real instant");
  // The window is this process, not the folder: it starts now-ish, so the
  // backup an earlier process left in the same folder falls outside it.
  assert.ok(
    since <= Date.now() && Date.now() - since < 60_000,
    `the window starts when this process began (${body.session.since})`,
  );
  assert.equal(body.session.changesOutsideWindow, 1);
  assert.equal(body.count, 2);
  assert.deepEqual(
    body.changes.map((change) => change.snapshotId),
    [account.id, event.id],
    "only this session's changes, oldest first",
  );
});

test("each change carries the rollback call that undoes it", async () => {
  resetDir();
  const snapshots = new SnapshotManager();
  const created = await snapshots.create("clonePlan", ["plans"], {
    plans: [{ id: "p1", name: "Retire at 55" }],
  });

  const { body } = await call(register(snapshots));

  const [change] = body.changes;
  assert.equal(change.snapshotId, created.id);
  assert.equal(change.timestamp, created.timestamp);
  assert.equal(change.operation, "clonePlan");
  assert.deepEqual(change.sections, ["plans"]);
  assert.deepEqual(change.undo, {
    tool: "projectionlab_rollback",
    arguments: { snapshotId: created.id },
  });
  assert.equal(
    change.summary,
    "A plan copy; the backup holds Plans.",
    "the plain-language line is rebuilt from the record",
  );
  assert.match(
    change.undoSummary,
    /^Restore the backup taken .* before a plan copy:\n- Restored: Plans\n/,
  );
});

test("a rollback recorded by rollback is listed as a change too", async () => {
  resetDir();
  const snapshots = new SnapshotManager();
  await snapshots.create("rollback_pre_9c2f1e0a-0000-4000-8000-000000000009", [
    "plans",
  ], { plans: [] });

  const { body } = await call(register(snapshots));

  assert.equal(body.changes[0].summary, "A rollback; the backup holds Plans.");
});

test("since widens the window to changes an earlier process took", async () => {
  resetDir();
  const snapshots = new SnapshotManager();
  writeSnapshot("00000000-0000-4000-8000-000000000002", {
    timestamp: "2021-03-04T09:00:00.000Z",
    operation: "deletePlan",
    sections: ["plans"],
  });
  writeSnapshot("00000000-0000-4000-8000-000000000003", {
    timestamp: "2021-03-04T08:00:00.000Z",
    operation: "restoreSettings",
    sections: ["settings"],
  });

  const { body } = await call(register(snapshots), {
    since: "2021-01-01T00:00:00Z",
  });

  assert.equal(body.session.sinceSource, "since");
  assert.equal(body.session.since, "2021-01-01T00:00:00.000Z");
  assert.equal(body.count, 2);
  assert.deepEqual(
    body.changes.map((change) => change.operation),
    ["restoreSettings", "deletePlan"],
    "oldest first, whatever order the store returns",
  );
  assert.equal(body.changes[0].summary, "A Settings replacement; the backup holds Settings.");
});

test("changes taken before the window are left out and counted", async () => {
  resetDir();
  const snapshots = new SnapshotManager();
  writeSnapshot("00000000-0000-4000-8000-000000000004", {
    timestamp: "2021-03-04T08:00:00Z",
    operation: "deletePlan",
    sections: ["plans"],
  });
  writeSnapshot("00000000-0000-4000-8000-000000000005", {
    timestamp: "2021-03-04T09:00:00Z",
    operation: "deletePlan",
    sections: ["plans"],
  });

  const { body } = await call(register(snapshots), {
    since: "2021-03-04T08:30:00Z",
  });

  assert.equal(body.count, 1);
  assert.equal(body.session.changesOutsideWindow, 1);
  assert.equal(body.changes[0].snapshotId, "00000000-0000-4000-8000-000000000005");
});

test("an empty window says so plainly", async () => {
  resetDir();
  const snapshots = new SnapshotManager();
  writeSnapshot("00000000-0000-4000-8000-000000000006", {
    timestamp: LONG_AGO,
    operation: "deletePlan",
    sections: ["plans"],
  });

  const { body } = await call(register(snapshots));

  assert.equal(body.count, 0);
  assert.deepEqual(body.changes, []);
  assert.match(body.message, /No confirmed writes since /);
  assert.match(body.message, /pass since to widen the window/);
});

test("since carries an offset, the way beforeTime does", async () => {
  resetDir();
  const snapshots = new SnapshotManager();
  for (const since of ["2026-11-08", "2026-11-08T15:30:00", "12345", "yesterday"]) {
    const { result, body } = await call(register(snapshots), { since });
    assert.equal(result.isError, true, `${since} is refused`);
    assert.equal(body.error, "INVALID_INPUT");
    assert.match(body.message, /since is not a usable time/);
    assert.match(body.suggestion, /explicit Z or ±HH:MM offset/);
  }
});

test("an operation name carrying the Plugin API key is scrubbed, and saved data is never read", async () => {
  resetDir();
  const snapshots = new SnapshotManager();
  writeSnapshot("00000000-0000-4000-8000-000000000007", {
    timestamp: "2021-03-04T09:00:00Z",
    operation: `updatePlanSection-${API_KEY}`,
    sections: ["plans"],
    data: {
      plans: [{ id: "p1", name: "Savings Never Surf", note: `key ${API_KEY}` }],
      settings: { plugins: { apiKey: API_KEY } },
    },
  });

  const { result } = await call(register(snapshots), {
    since: "2021-01-01T00:00:00Z",
  });

  assert.doesNotMatch(result.content[0].text, new RegExp(API_KEY, "i"));
  assert.match(result.content[0].text, /\[REDACTED\]/);
  assert.doesNotMatch(
    result.content[0].text,
    /Savings Never Surf/,
    "the sections a backup saved are read by no part of this list",
  );
});

test("a record without a time or sections cannot break the list", async () => {
  resetDir();
  const snapshots = new SnapshotManager();
  // No timestamp at all, and no sections: neither can be placed or named.
  writeFileSync(
    join(SNAPSHOT_DIR, "00000000-0000-4000-8000-000000000008.json"),
    JSON.stringify({ id: "00000000-0000-4000-8000-000000000008", operation: "deletePlan" }),
  );
  // Not a snapshot file at all.
  writeFileSync(join(SNAPSHOT_DIR, "broken.json"), "not json");
  const kept = await snapshots.create("deletePlan", ["plans"], { plans: [] });

  const { body } = await call(register(snapshots));

  assert.deepEqual(
    body.changes.map((change) => change.snapshotId),
    [kept.id],
  );
  // Neither file is a readable snapshot, so neither is counted in a window.
  assert.equal(body.session.changesOutsideWindow, 0);
});

test("a record with a mistyped operation or sections is not listed", async () => {
  resetDir();
  const snapshots = new SnapshotManager();
  const now = new Date().toISOString();
  writeFileSync(
    join(SNAPSHOT_DIR, "00000000-0000-4000-8000-000000000009.json"),
    JSON.stringify({ id: "00000000-0000-4000-8000-000000000009", timestamp: now, operation: 42, sections: ["plans"] }),
  );
  writeFileSync(
    join(SNAPSHOT_DIR, "00000000-0000-4000-8000-00000000000a.json"),
    JSON.stringify({ id: "00000000-0000-4000-8000-00000000000a", timestamp: now, operation: "deletePlan", sections: ["plans", 5] }),
  );
  const kept = await snapshots.create("deletePlan", ["plans"], { plans: [] });

  const { result, body } = await call(register(snapshots));

  assert.notEqual(result.isError, true);
  assert.deepEqual(body.changes.map((change) => change.snapshotId), [kept.id]);
  assert.equal(body.session.changesOutsideWindow, 0);
  assert.deepEqual((await snapshots.list()).map((saved) => saved.id), [kept.id]);
});

test("plan item additions and removals are named in words", async () => {
  const { changeSummary } = await import("../dist/changeSummary.js");
  assert.equal(
    changeSummary({ operation: "addPlanEvent", sections: ["plans"] }),
    "A plan item addition; the backup holds Plans.",
  );
  assert.equal(
    changeSummary({ operation: "removePlanEvent", sections: ["plans"] }),
    "A plan item removal; the backup holds Plans.",
  );
});
