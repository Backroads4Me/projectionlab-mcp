// exportData's short-lived cache must not outlive a write in progress:
// writes invalidate it inside the operation chain, even when they fail, and
// starting a Monte Carlo run invalidates it as well.
//
// Run: npm run build && node --test test/export-cache.test.mjs

import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { freePort } from "./helpers/free-port.mjs";
import { v5Export } from "./fixtures/v5-export.mjs";

const PORT = await freePort();
const TOKEN = "export-cache-token";

process.env.HOME = mkdtempSync(join(tmpdir(), "plmcp-export-cache-home-"));
process.env.PL_API_KEY = "test-api-key";
process.env.PL_WS_PORT = String(PORT);
process.env.PL_WS_TOKEN = TOKEN;
process.env.PL_SNAPSHOT_DIR = join(
  mkdtempSync(join(tmpdir(), "plmcp-export-cache-")),
  "snapshots",
);
process.env.LOG_LEVEL = "error";

const { ExtensionBridge } = await import("../dist/extensionBridge.js");
const { PROTOCOL_VERSION } = await import("../dist/types/wire.js");

const bridge = new ExtensionBridge();
await new Promise((r) => setTimeout(r, 200));
after(() => bridge.close());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function defaultReply(frame) {
  if (frame.method === "apiVersion") return { ok: true, result: 2 };
  if (frame.method === "appState") {
    return {
      ok: true,
      result: {
        comparing: false,
        whatIf: false,
        activePlan: { id: "plan_a", name: "Sample plan" },
        projection: { present: true, revision: 7, allFeatures: true },
        monteCarlo: { runRevision: 3 },
      },
    };
  }
  if (frame.method === "exportData") return { ok: true, result: v5Export() };
  return { ok: true, result: true };
}

/** A fake executor with edits on; `handler(frame)` returns the response body. */
async function connect(handler = defaultReply) {
  const methods = [];
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  ws.on("open", () =>
    ws.send(
      JSON.stringify({
        type: "hello",
        token: TOKEN,
        protocolVersion: PROTOCOL_VERSION,
        executor: "fake/1.0",
        allowEdits: true,
        features: ["expectApiVersion", "appResults"],
      }),
    ),
  );
  ws.on("message", async (raw) => {
    const frame = JSON.parse(String(raw));
    if (frame.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
      return;
    }
    if (frame.type !== "request") return;
    methods.push(frame.method);
    const reply = await handler(frame);
    ws.send(JSON.stringify({ type: "response", id: frame.id, ...reply }));
  });
  await new Promise((resolve, reject) => {
    ws.on("message", (raw) => {
      if (JSON.parse(String(raw)).type === "helloAck") resolve();
    });
    ws.on("close", () => reject(new Error("closed before helloAck")));
  });
  const close = async () => {
    if (ws.readyState !== WebSocket.CLOSED) {
      const closed = new Promise((r) => ws.once("close", r));
      ws.close();
      await closed;
    }
    await sleep(50);
  };
  return { methods, close };
}

function taggedExport(version) {
  const data = v5Export();
  data.documents.plans[0].name = version;
  return data;
}

test("a PLAN_CONFLICT invalidates the export cache", async () => {
  let exports = 0;
  const exec = await connect(async (frame) => {
    if (frame.method === "exportData") {
      exports++;
      return { ok: true, result: taggedExport("current") };
    }
    return defaultReply(frame);
  });
  try {
    await bridge.exportData();
    assert.equal(exports, 1);

    const changed = taggedExport("current").documents.plans;
    changed[0].id = "plan_replaced";
    await assert.rejects(
      bridge.restorePlansIfUnchanged(changed, changed),
      { code: "PLAN_CONFLICT" },
    );
    assert.equal(exports, 2);

    await bridge.exportData();
    assert.equal(exports, 3, "the cache should have been invalidated by the conflict");
  } finally {
    await exec.close();
  }
});

test("a failed write invalidates the export cache", async () => {
  let exports = 0;
  const exec = await connect(async (frame) => {
    if (frame.method === "exportData") {
      exports++;
      return { ok: true, result: taggedExport("current") };
    }
    if (frame.method === "restoreSettings") {
      return { ok: false, error: { code: "UNKNOWN", message: "save failed" } };
    }
    return defaultReply(frame);
  });
  try {
    await bridge.exportData();
    assert.equal(exports, 1);

    await assert.rejects(bridge.restoreSettings({}), { code: "UNKNOWN" });
    const afterWrite = exports;
    await bridge.exportData();
    assert.equal(exports, afterWrite + 1, "the cache should have been invalidated by the failed write");
  } finally {
    await exec.close();
  }
});

test("starting Monte Carlo invalidates the export cache", async () => {
  let exports = 0;
  const exec = await connect(async (frame) => {
    if (frame.method === "exportData") {
      exports++;
      return { ok: true, result: taggedExport("current") };
    }
    return defaultReply(frame);
  });
  try {
    await bridge.exportData();
    assert.equal(exports, 1);

    await bridge.appRequest("startMonteCarlo");
    await bridge.exportData();
    assert.equal(exports, 2, "starting Monte Carlo should invalidate the cache");
  } finally {
    await exec.close();
  }
});

test("an export queued behind a write does not reuse pre-write cache data", async () => {
  let exports = 0;
  let version = "before";
  let releaseFirst;
  let firstSeen;
  const gate = new Promise((r) => (releaseFirst = r));
  const seen = new Promise((r) => (firstSeen = r));
  const exec = await connect(async (frame) => {
    if (frame.method === "exportData") {
      exports++;
      if (exports === 1) {
        firstSeen();
        await gate;
      }
      return { ok: true, result: taggedExport(version) };
    }
    if (frame.method === "restoreSettings") {
      version = "after";
      return { ok: true, result: true };
    }
    return defaultReply(frame);
  });
  try {
    const first = bridge.exportData();
    await seen;

    const write = bridge.restoreSettings({});
    const queued = bridge.exportData();
    releaseFirst();

    const oldData = await first;
    await write;
    const freshData = await queued;

    assert.equal(oldData.documents.plans[0].name, "before");
    assert.equal(
      freshData.documents.plans[0].name,
      "after",
      "the queued export must not receive the pre-write cached result",
    );
    assert.equal(exports, 3, "one before the write, the write's own comparison, and one after");
  } finally {
    await exec.close();
  }
});

test("a write reports what someone else changed in the plans since this server's last write", async () => {
  let current = taggedExport("first");
  const exec = await connect(async (frame) => {
    if (frame.method === "exportData") return { ok: true, result: structuredClone(current) };
    if (frame.method === "restorePlans") {
      current.documents.plans = structuredClone(frame.params[0]);
      return { ok: true, result: true };
    }
    return defaultReply(frame);
  });
  const write = async (edit) => {
    const { plans } = structuredClone(await bridge.exportData({ fresh: true })).documents;
    const next = structuredClone(plans);
    edit(next[0]);
    return bridge.restorePlansIfUnchanged(plans, next);
  };
  try {
    bridge.invalidateCache();
    await write((plan) => { plan.endAge = 91; });
    await bridge.exportData();
    const own = await write((plan) => { plan.endAge = 92; });
    assert.equal(own.outsideChanges, undefined, "this server's own writes are not reported");

    await bridge.exportData();
    current.documents.plans[0].endAge = 80;
    const after = await write((plan) => { plan.retirementNote = "x"; });
    assert.deepEqual(after.outsideChanges.changes.map((change) => change.fields), [{ endAge: "92 → 80" }]);

    await bridge.exportData();
    const later = await write((plan) => { plan.endAge = 81; });
    assert.equal(later.outsideChanges, undefined, "a change is reported once");

    await bridge.exportData();
    current.documents.plans[0].endAge = 70;
    const account = await bridge.updateAccount("acct", { balance: 1 });
    assert.deepEqual(account.outsideChanges.changes.map((change) => change.fields), [{ endAge: "81 → 70" }]);
    const second = await bridge.updateAccount("acct", { balance: 2 });
    assert.equal(second.outsideChanges, undefined);
  } finally {
    await exec.close();
  }
});
