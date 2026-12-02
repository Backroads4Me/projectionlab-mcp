// Writes and ProjectionLab's Compare and What If modes. A real ExtensionBridge
// talks to a fake executor that reports the app results feature and answers
// appState from a scripted page; it records every request, so a refused
// write is shown to never leave the server. Every figure is made up.
//
// Run: npm run build && node --test test/app-busy.test.mjs

import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { freePort } from "./helpers/free-port.mjs";
import { v5Export } from "./fixtures/v5-export.mjs";

const PORT = await freePort();
const TOKEN = "test-token";

process.env.HOME = mkdtempSync(join(tmpdir(), "plmcp-app-busy-home-"));
process.env.PL_API_KEY = "test-api-key";
process.env.PL_WS_PORT = String(PORT);
process.env.PL_WS_TOKEN = TOKEN;
process.env.PL_SNAPSHOT_DIR = join(mkdtempSync(join(tmpdir(), "plmcp-app-busy-")), "snapshots");
process.env.LOG_LEVEL = "error";

const { ExtensionBridge } = await import("../dist/extensionBridge.js");
const { PROTOCOL_VERSION, READ_METHODS } = await import("../dist/types/wire.js");
const { requireEditsEnabled } = await import("../dist/editAccess.js");

const bridge = new ExtensionBridge();
await new Promise((r) => setTimeout(r, 200));
after(() => bridge.close());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A fake executor with edits on. `page` answers appState: an object is the
 * state, a string is the error code the page answers with. `features`
 * replaces the hello's feature list.
 */
async function connect({ page, features = ["expectApiVersion", "appResults"] } = {}) {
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
        features,
      }),
    ),
  );
  ws.on("message", (raw) => {
    const frame = JSON.parse(String(raw));
    if (frame.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
    if (frame.type !== "request") return;
    methods.push(frame.method);
    let reply;
    if (frame.method === "appState" && typeof page === "string") {
      reply = { ok: false, error: { code: page, message: "not readable" } };
    } else {
      const result =
        frame.method === "exportData" ? v5Export()
        : frame.method === "apiVersion" ? 2
        : frame.method === "appState" ? page
        : true;
      reply = { ok: true, result };
    }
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

const writes = (methods) => methods.filter((m) => !READ_METHODS.includes(m));

const pageState = (overrides = {}) => ({
  comparing: false,
  whatIf: false,
  activePlan: { id: "plan_a", name: "Sample plan" },
  projection: { present: true, revision: 9, allFeatures: true },
  monteCarlo: { runRevision: 4 },
  ...overrides,
});

const everyWrite = () => [
  () => bridge.restorePlans([]),
  () => bridge.restorePlansIfUnchanged(v5Export().documents.plans, v5Export().documents.plans),
  () => bridge.restoreCurrentFinances({}),
  () => bridge.restoreSettings({}),
  () => bridge.updateAccount("a1", { balance: 2 }, undefined),
];

test("every write reports the revisions read just before it", async () => {
  const exec = await connect({ page: pageState() });
  try {
    for (const write of everyWrite()) {
      assert.deepEqual(await write(), { projection: { planId: "plan_a", revision: 9 }, chanceOfSuccessRunRevision: 4 });
    }
    assert.equal(writes(exec.methods).length, 5);
  } finally {
    await exec.close();
  }
});

for (const [mode, overrides, pattern] of [
  ["Compare", { comparing: true }, /Compare mode/],
  ["What If", { comparing: true, whatIf: true }, /What If mode/],
]) {
  test(`writes are refused while ${mode} is on, in the dry run and just before the write`, async () => {
    const exec = await connect({ page: pageState(overrides) });
    try {
      await assert.rejects(requireEditsEnabled(bridge), { code: "APP_BUSY", message: pattern });
      for (const write of everyWrite()) {
        await assert.rejects(write(), { code: "APP_BUSY", message: pattern });
      }
      assert.deepEqual(writes(exec.methods), []);
    } finally {
      await exec.close();
    }
  });
}

test("a page whose stores cannot be read lets writes go ahead without revisions", async () => {
  const exec = await connect({ page: "APP_RESULTS_UNAVAILABLE" });
  try {
    await requireEditsEnabled(bridge);
    assert.deepEqual(await bridge.restoreSettings({}), {});
    assert.deepEqual(writes(exec.methods), ["restoreSettings"]);
  } finally {
    await exec.close();
  }
});

test("an executor without the app results reads is never asked for them", async () => {
  const exec = await connect({ page: pageState({ comparing: true }), features: ["expectApiVersion"] });
  try {
    await requireEditsEnabled(bridge);
    assert.deepEqual(await bridge.restoreSettings({}), {});
    assert.ok(!exec.methods.includes("appState"));
    await assert.rejects(bridge.appRequest("appState"), { code: "EXECUTOR_OUTDATED" });
  } finally {
    await exec.close();
  }
});

test("an executor with storeReads uses readStores for the write gate and scrubs secrets", async () => {
  const methods = [];
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  ws.on("open", () =>
    ws.send(
      JSON.stringify({
        type: "hello",
        token: TOKEN,
        protocolVersion: PROTOCOL_VERSION,
        executor: "fake/2.0",
        allowEdits: true,
        features: ["expectApiVersion", "storeReads"],
      }),
    ),
  );
  ws.on("message", (raw) => {
    const frame = JSON.parse(String(raw));
    if (frame.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
    if (frame.type !== "request") return;
    methods.push(frame.method);
    let result;
    if (frame.method === "exportData") result = v5Export();
    else if (frame.method === "apiVersion") result = 2;
    else if (frame.method === "readStores") {
      result = {
        route: "/plan/overview",
        dialogOpen: false,
        allFeatures: true,
        values: {
          planId: { ok: true, value: "plan_a" },
          simRev: { ok: true, value: 9 },
          isComparing: { ok: true, value: false },
          isWhatIf: { ok: true, value: false },
          cmpActive: { ok: true, value: false },
          mcRunRev: { ok: true, value: 4 },
        },
      };
    } else {
      result = true;
    }
    ws.send(JSON.stringify({ type: "response", id: frame.id, ok: true, result }));
  });
  await new Promise((resolve, reject) => {
    ws.on("message", (raw) => {
      if (JSON.parse(String(raw)).type === "helloAck") resolve();
    });
    ws.on("close", () => reject(new Error("closed before helloAck")));
  });
  try {
    assert.deepEqual(await bridge.restoreSettings({}), {
      projection: { planId: "plan_a", revision: 9 },
      chanceOfSuccessRunRevision: 4,
    });
    assert.ok(methods.includes("readStores"));
    assert.ok(!methods.includes("appState"));

    // readStores scrubs secrets by name in the bridge before returning to callers.
    const origListener = ws.listeners("message")[0];
    ws.off("message", origListener);
    ws.on("message", (raw) => {
      const frame = JSON.parse(String(raw));
      if (frame.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      if (frame.type !== "request") return;
      ws.send(
        JSON.stringify({
          type: "response",
          id: frame.id,
          ok: true,
          result: {
            route: "/plan/overview",
            dialogOpen: false,
            allFeatures: true,
            values: {
              leak: { ok: true, value: { apiKey: "raw-secret", note: "contains test-api-key" } },
            },
          },
        }),
      );
    });
    const scrubbed = await bridge.readStores([{ id: "leak", store: "plan", path: ["plan"] }]);
    assert.deepEqual(scrubbed.values.leak.value, { apiKey: "[REDACTED]", note: "contains [REDACTED]" });
  } finally {
    ws.close();
    await sleep(50);
  }
});
