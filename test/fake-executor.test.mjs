// Integration test for ExtensionBridge: plays the browser-side executor over
// a real WebSocket and exercises every Bridge method plus auth-rejection,
// replacement, disconnect, and timeout paths. No browser or Playwright needed.
//
// Run: node --test test/fake-executor.test.mjs

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import net from "node:net";
import { join } from "node:path";
import WebSocket from "ws";
import { freePort } from "./helpers/free-port.mjs";
import { v5Export } from "./fixtures/v5-export.mjs";

const PORT = await freePort();
const TOKEN = "test-token";

process.env.PL_API_KEY = "test-api-key";
process.env.PL_WS_PORT = String(PORT);
process.env.PL_WS_TOKEN = TOKEN;
process.env.PL_SNAPSHOT_DIR = join(mkdtempSync(join(tmpdir(), "plmcp-")), "snapshots");
process.env.LOG_LEVEL = "error";

const { ExtensionBridge } = await import("../dist/extensionBridge.js");
const { PROTOCOL_VERSION, CLOSE_CODES } = await import("../dist/types/wire.js");

/** Minimal scriptable executor: answers requests via the supplied handler.
 * `hello` adds extra hello fields (takeover, instanceId) and can override
 * allowEdits, which defaults to on so the write paths can run. */
function connectExecutor({ token = TOKEN, protocolVersion = PROTOCOL_VERSION, executor = "fake/1.0", handler, hello = {} } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const events = { closed: null, acked: false };
  const done = new Promise((resolve) => {
    ws.on("close", (code) => {
      events.closed = code;
      resolve(events);
    });
  });
  ws.on("open", () => {
    ws.send(JSON.stringify({ type: "hello", token, protocolVersion, executor, allowEdits: true, ...hello }));
  });
  ws.on("message", (raw) => {
    const frame = JSON.parse(String(raw));
    if (frame.type === "helloAck") {
      events.acked = true;
      events.ack = frame;
    }
    if (frame.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
    if (frame.type === "request" && handler) {
      const reply = handler(frame);
      if (reply) ws.send(JSON.stringify({ type: "response", id: frame.id, ...reply }));
    }
  });
  const ready = new Promise((resolve, reject) => {
    ws.on("message", (raw) => {
      if (JSON.parse(String(raw)).type === "helloAck") resolve(ws);
    });
    ws.on("close", () => reject(new Error("closed before helloAck")));
    ws.on("error", reject);
  });
  ready.catch(() => {}); // rejection tests never await ready; keep it handled
  return { ws, ready, done, events };
}

/** Handler mimicking a healthy ProjectionLab 5 tab. */
function healthyHandler(frame) {
  const [first] = frame.params;
  switch (frame.method) {
    case "waitForApi":
      return { ok: true };
    case "apiVersion":
      return { ok: true, result: 2 };
    case "validateApiKey":
      return first?.key === "test-api-key"
        ? { ok: true }
        : { ok: false, error: { code: "API_KEY_INVALID", message: "bad key" } };
    case "describeApi":
      return { ok: true, result: { exportData: "function(1 args)" } };
    case "exportData":
      return { ok: true, result: v5Export() };
    case "updateAccount":
    case "restoreCurrentFinances":
    case "restorePlans":
    case "restoreSettings":
      return { ok: true };
    default:
      return { ok: false, error: { code: "UNKNOWN", message: `unexpected ${frame.method}` } };
  }
}

const bridge = new ExtensionBridge();
await new Promise((r) => setTimeout(r, 100)); // let the server start listening

test("rejects wrong token with AUTH_FAILED", async () => {
  const { done } = connectExecutor({ token: "wrong" });
  const { closed, acked } = await done;
  assert.equal(closed, CLOSE_CODES.AUTH_FAILED);
  assert.equal(acked, false);
});

test("rejects protocol mismatch with VERSION_MISMATCH", async () => {
  const { done } = connectExecutor({ protocolVersion: 999 });
  const { closed } = await done;
  assert.equal(closed, CLOSE_CODES.VERSION_MISMATCH);
});

test("checkConnection with no executor reports EXTENSION_NOT_CONNECTED", async () => {
  const status = await bridge.checkConnection();
  assert.equal(status.browser, false);
  assert.match(status.errors[0], /EXTENSION_NOT_CONNECTED/);
});

test("all Bridge methods round-trip through a healthy executor", async () => {
  const exec = connectExecutor({ handler: healthyHandler });
  await exec.ready;

  const status = await bridge.checkConnection();
  assert.deepEqual(status, {
    browser: true,
    pageLoaded: true,
    apiAvailable: true,
    apiKeyValid: true,
    executor: "fake/1.0",
    apiContract: 2,
    errors: [],
    writesEnabled: true,
  });

  assert.deepEqual(await bridge.describePluginApi(), { exportData: "function(1 args)" });

  const data = await bridge.exportData();
  assert.deepEqual(data.documents.plans, v5Export().documents.plans);
  // Second call must hit the cache (handler would still work, but verify identity)
  assert.equal(await bridge.exportData(), data);

  await bridge.updateAccount("acct-1", { balance: 100 }, true);
  // Write invalidated the cache: next export is a fresh object
  assert.notEqual(await bridge.exportData(), data);

  await bridge.restoreCurrentFinances({});
  await bridge.restorePlans([]);
  await bridge.restorePlansIfUnchanged(v5Export().documents.plans, []);
  await bridge.restoreSettings({});
  exec.ws.close();
  await exec.done;
});

test("executor wire errors map to ProjectionLabError codes", async () => {
  const exec = connectExecutor({
    handler: (frame) =>
      frame.method === "exportData"
        ? { ok: false, error: { code: "API_KEY_INVALID", message: "rejected" } }
        : { ok: false, error: { code: "NO_TAB", message: "no tab" } },
  });
  await exec.ready;

  await assert.rejects(bridge.exportData({ fresh: true }), (err) => {
    assert.equal(err.code, "API_KEY_INVALID");
    return true;
  });
  await assert.rejects(bridge.updateAccount("a", {}, undefined), (err) => {
    assert.equal(err.code, "PAGE_NOT_LOADED");
    return true;
  });
  exec.ws.close();
  await exec.done;
});

test("a connection-check error line ends its message with exactly one period", async () => {
  // The extension's NO_TAB messages already end in a period.
  const exec = connectExecutor({
    handler: () => ({ ok: false, error: { code: "NO_TAB", message: "No ProjectionLab tab is open and auto-open is disabled." } }),
  });
  await exec.ready;
  const status = await bridge.checkConnection();
  assert.equal(status.pageLoaded, false);
  assert.match(status.errors[0], /^PAGE_NOT_LOADED: No ProjectionLab tab: No ProjectionLab tab is open and auto-open is disabled\. Open /);
  exec.ws.close();
  await exec.done;
});

test("a takeover replaces the incumbent; old socket closed with REPLACED", async () => {
  const first = connectExecutor({ handler: healthyHandler });
  await first.ready;
  const second = connectExecutor({ handler: healthyHandler, hello: { takeover: true } });
  await second.ready;
  const { closed } = await first.done;
  assert.equal(closed, CLOSE_CODES.REPLACED);
  // Bridge still works via the second executor
  assert.ok(await bridge.describePluginApi());
  second.ws.close();
  await second.done;
});

test("disconnect mid-request rejects pending calls", async () => {
  const exec = connectExecutor({
    handler: (frame) => {
      if (frame.method === "exportData") {
        setTimeout(() => exec.ws.close(), 50); // never answer; hang up instead
        return null;
      }
      return healthyHandler(frame);
    },
  });
  await exec.ready;
  await assert.rejects(bridge.exportData({ fresh: true }), (err) => {
    assert.equal(err.code, "EXTENSION_NOT_CONNECTED");
    return true;
  });
  await exec.done;
});

test("concurrent cold reads share one exportData round trip", async () => {
  let exportCalls = 0;
  const exec = connectExecutor({
    handler(frame) {
      if (frame.method !== "exportData") return healthyHandler(frame);
      exportCalls++;
      // Answer slowly so the second read queues behind the first.
      setTimeout(() => {
        exec.ws.send(JSON.stringify({
          type: "response",
          id: frame.id,
          ok: true,
          result: { ...v5Export(), exportedAt: exportCalls },
        }));
      }, 100);
      return undefined;
    },
  });
  await exec.ready;
  await bridge.restorePlans([]); // a write clears the export cache

  const [a, b] = await Promise.all([bridge.exportData(), bridge.exportData()]);
  assert.equal(exportCalls, 1);
  assert.equal(a, b);

  // A fresh read still goes to the tab.
  await bridge.exportData({ fresh: true });
  assert.equal(exportCalls, 2);
  exec.ws.close();
  await exec.done;
});

test("a malformed frame before hello closes that socket and the server keeps serving", async () => {
  // A raw client that completes the upgrade, then sends an unmasked text
  // frame, which RFC 6455 5.1 forbids from a client.
  const raw = net.connect(PORT, "127.0.0.1");
  await new Promise((resolve, reject) => {
    raw.once("connect", resolve);
    raw.once("error", reject);
  });
  raw.write(
    "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
  );
  await new Promise((resolve) => raw.once("data", resolve));
  const closed = new Promise((resolve) => raw.once("close", resolve));
  raw.on("error", () => {});
  raw.write(Buffer.from([0x81, 0x02, 0x68, 0x69]));
  await closed;

  const exec = connectExecutor({ handler: healthyHandler });
  await exec.ready;
  assert.ok(await bridge.describePluginApi());
  exec.ws.close();
  await exec.done;
});

test("a connection that sends too much before hello is dropped at once", async () => {
  const raw = net.connect(PORT, "127.0.0.1");
  await new Promise((resolve, reject) => {
    raw.once("connect", resolve);
    raw.once("error", reject);
  });
  raw.write(
    "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
  );
  await new Promise((resolve) => raw.once("data", resolve));
  raw.on("error", () => {});
  const closed = new Promise((resolve) => raw.once("close", resolve));
  const started = Date.now();
  // A masked text frame announcing 1 MiB (RFC 6455 5.2), then 128 KiB of it.
  const header = Buffer.alloc(14);
  header[0] = 0x81;
  header[1] = 0x80 | 127;
  header.writeBigUInt64BE(1024n * 1024n, 2);
  raw.write(Buffer.concat([header, Buffer.alloc(128 * 1024)]));
  await closed;
  // Well before the 5-second hello timeout, which would also close it.
  assert.ok(Date.now() - started < 2_000, `closed after ${Date.now() - started}ms`);

  const exec = connectExecutor({ handler: healthyHandler });
  await exec.ready;
  assert.ok(await bridge.describePluginApi());
  exec.ws.close();
  await exec.done;
});

/** A raw client that completes the upgrade, with an optional Origin header. */
async function rawUpgrade(origin) {
  const raw = net.connect(PORT, "127.0.0.1");
  await new Promise((resolve, reject) => {
    raw.once("connect", resolve);
    raw.once("error", reject);
  });
  raw.write(
    "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n" +
      (origin ? `Origin: ${origin}\r\n` : "") +
      "\r\n",
  );
  await new Promise((resolve) => raw.once("data", resolve));
  raw.on("error", () => {});
  return raw;
}

/** A masked text frame (RFC 6455 5.2) with an all-zero mask key, so the
 * payload goes on the wire as is. */
function maskedTextFrame(payload) {
  const body = Buffer.from(payload);
  const header = Buffer.alloc(14);
  header[0] = 0x81;
  header[1] = 0x80 | 127;
  header.writeBigUInt64BE(BigInt(body.length), 2);
  return Buffer.concat([header, body]);
}

/** Sends a 1 MiB frame announcement and 128 KiB of it, then asserts that the
 * server drops the socket well before ws's 30-second close timeout. */
async function assertLargeFrameDropped(raw) {
  const closed = new Promise((resolve) => raw.once("close", resolve));
  const started = Date.now();
  const header = Buffer.alloc(14);
  header[0] = 0x81;
  header[1] = 0x80 | 127;
  header.writeBigUInt64BE(1024n * 1024n, 2);
  raw.write(Buffer.concat([header, Buffer.alloc(128 * 1024)]));
  await closed;
  assert.ok(Date.now() - started < 2_000, `closed after ${Date.now() - started}ms`);
}

test("a connection refused for a bad token is dropped when it keeps sending", async () => {
  const raw = await rawUpgrade();
  raw.write(maskedTextFrame(JSON.stringify({ type: "hello", token: "wrong", protocolVersion: PROTOCOL_VERSION })));
  await assertLargeFrameDropped(raw);

  const exec = connectExecutor({ handler: healthyHandler });
  await exec.ready;
  assert.ok(await bridge.describePluginApi());
  exec.ws.close();
  await exec.done;
});

test("a connection refused for its origin is dropped when it keeps sending", async () => {
  const raw = await rawUpgrade("https://evil.example");
  await assertLargeFrameDropped(raw);

  const exec = connectExecutor({ handler: healthyHandler });
  await exec.ready;
  assert.ok(await bridge.describePluginApi());
  exec.ws.close();
  await exec.done;
});

test("helloAck carries the server release and checkConnection names the executor", async () => {
  const { VERSION } = await import("../dist/version.js");
  const exec = connectExecutor({ executor: "extension/9.9.9", handler: healthyHandler });
  await exec.ready;
  assert.equal(exec.events.ack.protocolVersion, PROTOCOL_VERSION);
  assert.equal(exec.events.ack.serverVersion, VERSION);
  const status = await bridge.checkConnection();
  assert.equal(status.executor, "extension/9.9.9");
  exec.ws.close();
});

test("checkConnection reports contract 2 on a ProjectionLab 5 page", async () => {
  const exec = connectExecutor({ handler: healthyHandler });
  await exec.ready;
  const status = await bridge.checkConnection();
  assert.equal(status.apiContract, 2);
  assert.equal(status.apiKeyValid, true);
  assert.deepEqual(status.errors, []);
  exec.ws.close();
  await exec.done;
});

test("checkConnection on a ProjectionLab 4 page reports the refusal and no contract", async () => {
  const exec = connectExecutor({
    handler: (frame) => (frame.method === "apiVersion" ? { ok: true, result: null } : healthyHandler(frame)),
  });
  await exec.ready;
  const status = await bridge.checkConnection();
  assert.equal(status.apiAvailable, true);
  assert.equal(status.apiContract, undefined);
  assert.equal(status.errors.length, 1);
  assert.match(status.errors[0], /^UNSUPPORTED_API_VERSION: .*ProjectionLab 4/);
  exec.ws.close();
  await exec.done;
});

test("the bridge offers no restoreProgress write", () => {
  assert.equal(typeof bridge.restoreProgress, "undefined");
});

const WRITE_METHODS = ["updateAccount", "restoreCurrentFinances", "restorePlans", "restoreSettings"];

/** healthyHandler reporting `apiVersion` as the page's Plugin API version,
 * recording every request frame. `onWrite` may answer a write instead. */
function recordingHandler(frames, { apiVersion = 2, onWrite } = {}) {
  return (frame) => {
    frames.push(frame);
    if (frame.method === "apiVersion") return { ok: true, result: apiVersion };
    if (onWrite && WRITE_METHODS.includes(frame.method)) return onWrite(frame);
    return healthyHandler(frame);
  };
}

test("plan, Current Finances and settings writes reach a contract 2 page", async () => {
  const frames = [];
  const exec = connectExecutor({ handler: recordingHandler(frames) });
  await exec.ready;
  await bridge.restorePlans([]);
  await bridge.restorePlansIfUnchanged(v5Export().documents.plans, []);
  await bridge.updateAccount("a", { balance: 1 }, undefined);
  await bridge.restoreCurrentFinances({});
  await bridge.restoreSettings({});
  assert.deepEqual(
    frames.map((f) => f.method).filter((m) => WRITE_METHODS.includes(m)),
    ["restorePlans", "restorePlans", "updateAccount", "restoreCurrentFinances", "restoreSettings"],
  );
  exec.ws.close();
  await exec.done;
});

test("each write carries the checked API version to an executor that honors it", async () => {
  const frames = [];
  const exec = connectExecutor({
    hello: { features: ["expectApiVersion"] },
    handler: recordingHandler(frames),
  });
  await exec.ready;
  await bridge.updateAccount("a", { balance: 1 }, undefined);
  await bridge.restorePlansIfUnchanged(v5Export().documents.plans, []);
  await bridge.restoreCurrentFinances({});
  await bridge.restoreSettings({});
  const writes = frames.filter((f) => WRITE_METHODS.includes(f.method));
  assert.deepEqual(writes.map((f) => f.method), ["updateAccount", "restorePlans", "restoreCurrentFinances", "restoreSettings"]);
  for (const f of writes) assert.equal(f.expectApiVersion, 2, f.method);
  // Reads, including the conflict check's export, are never guarded.
  for (const f of frames.filter((f) => !WRITE_METHODS.includes(f.method))) {
    assert.equal(Object.hasOwn(f, "expectApiVersion"), false, f.method);
  }
  exec.ws.close();
  await exec.done;
});

test("an executor that does not list the feature gets no expectApiVersion", async () => {
  const frames = [];
  const exec = connectExecutor({ handler: recordingHandler(frames) });
  await exec.ready;
  await bridge.updateAccount("a", { balance: 1 }, undefined);
  await bridge.restorePlansIfUnchanged(v5Export().documents.plans, []);
  const writes = frames.filter((f) => WRITE_METHODS.includes(f.method));
  assert.equal(writes.length, 2);
  for (const f of writes) assert.equal(Object.hasOwn(f, "expectApiVersion"), false, f.method);
  exec.ws.close();
  await exec.done;
});

test("a write the page refuses with CONTRACT_CHANGED rejects with that code", async () => {
  const frames = [];
  const exec = connectExecutor({
    hello: { features: ["expectApiVersion"] },
    handler: recordingHandler(frames, {
      onWrite: () => ({
        ok: false,
        error: { code: "CONTRACT_CHANGED", message: "Plugin API version is null, not the 2 the server checked" },
      }),
    }),
  });
  await exec.ready;
  for (const write of [
    () => bridge.updateAccount("a", { balance: 1 }, undefined),
    () => bridge.restorePlansIfUnchanged(v5Export().documents.plans, []),
  ]) {
    await assert.rejects(write(), (err) => {
      assert.equal(err.code, "CONTRACT_CHANGED");
      assert.match(err.suggestion, /Nothing was written/);
      return true;
    });
  }
  exec.ws.close();
  await exec.done;
});

test("every write is refused on a ProjectionLab 4 page before anything is sent", async () => {
  const frames = [];
  const exec = connectExecutor({ handler: recordingHandler(frames, { apiVersion: null }) });
  await exec.ready;
  const writes = [
    () => bridge.updateAccount("a", { balance: 1 }, undefined),
    () => bridge.restoreCurrentFinances({}),
    () => bridge.restorePlans([]),
    () => bridge.restorePlansIfUnchanged(v5Export().documents.plans, []),
    () => bridge.restoreSettings({}),
  ];
  for (const write of writes) {
    await assert.rejects(write(), (err) => {
      assert.equal(err.code, "UNSUPPORTED_API_VERSION");
      assert.match(err.message, /ProjectionLab 4/);
      assert.match(err.suggestion, /Nothing was read or written/);
      return true;
    });
  }
  // Nothing past the contract check reached the page.
  assert.deepEqual(frames.map((f) => f.method).filter((m) => m !== "apiVersion"), []);
  exec.ws.close();
  await exec.done;
});

test("a plan write is refused when its in-entry re-read is not a ProjectionLab 5 export", async () => {
  // The contract check answers ProjectionLab 5, but the export the write
  // re-reads has the ProjectionLab 4 shape.
  const frames = [];
  const exec = connectExecutor({
    handler: (frame) =>
      frame.method === "exportData"
        ? (frames.push(frame), { ok: true, result: { plans: [], today: { accounts: [] }, exportedAt: 1 } })
        : recordingHandler(frames)(frame),
  });
  await exec.ready;
  await assert.rejects(bridge.restorePlansIfUnchanged([], []), (err) => {
    assert.equal(err.code, "UNSUPPORTED_API_VERSION");
    return true;
  });
  assert.deepEqual(frames.filter((f) => WRITE_METHODS.includes(f.method)), []);
  exec.ws.close();
  await exec.done;
});

test("an executor without apiVersion falls back to the member list", async () => {
  // This executor rejects apiVersion and the API lists no version member:
  // a ProjectionLab 4 page.
  const exec = connectExecutor({
    handler: (frame) =>
      frame.method === "apiVersion"
        ? { ok: false, error: { code: "UNKNOWN", message: "unexpected apiVersion" } }
        : healthyHandler(frame),
  });
  await exec.ready;
  await assert.rejects(bridge.apiContract(), (err) => {
    assert.equal(err.code, "UNSUPPORTED_API_VERSION");
    assert.match(err.message, /ProjectionLab 4/);
    return true;
  });
  exec.ws.close();
  await exec.done;

  // An old executor on a page whose API has a version member is refused.
  const outdated = connectExecutor({
    handler: (frame) =>
      frame.method === "apiVersion"
        ? { ok: false, error: { code: "UNKNOWN", message: "unexpected apiVersion" } }
        : frame.method === "describeApi"
          ? { ok: true, result: { exportData: "function(1 args)", version: "number" } }
          : healthyHandler(frame),
  });
  await outdated.ready;
  await assert.rejects(bridge.restorePlans([]), (err) => {
    assert.equal(err.code, "EXECUTOR_OUTDATED");
    return true;
  });
  outdated.ws.close();
  await outdated.done;
});

test("an unknown api.version refuses writes", async () => {
  const seen = [];
  const exec = connectExecutor({
    handler: (frame) => {
      seen.push(frame.method);
      return frame.method === "apiVersion" ? { ok: true, result: 3 } : healthyHandler(frame);
    },
  });
  await exec.ready;
  await assert.rejects(bridge.restoreSettings({}), (err) => {
    assert.equal(err.code, "UNSUPPORTED_API_VERSION");
    return true;
  });
  assert.deepEqual(seen, ["apiVersion"]);
  exec.ws.close();
  await exec.done;
});

test("selectPlan requires the selectPlan feature and invalidates the export cache", async () => {
  const withoutFeature = connectExecutor({
    hello: { features: ["expectApiVersion", "appResults", "storeReads"], allowEdits: false },
    handler: healthyHandler,
  });
  await withoutFeature.ready;
  assert.equal(bridge.supportsSelectPlan(), false);
  await assert.rejects(bridge.selectPlan("plan_b"), (err) => {
    assert.equal(err.code, "EXECUTOR_OUTDATED");
    return true;
  });
  withoutFeature.ws.close();
  await withoutFeature.done;

  await assert.rejects(bridge.selectPlan(""), (err) => {
    assert.equal(err.code, "INVALID_INPUT");
    assert.match(err.suggestion, /plan ID from projectionlab_get_summary/);
    return true;
  });

  let exportsCount = 0;
  let malformed = false;
  let invalidInput = false;
  const selectFrames = [];
  const withFeature = connectExecutor({
    hello: { features: ["expectApiVersion", "storeReads", "selectPlan"], allowEdits: false },
    handler: (frame) => {
      if (frame.method === "exportData") {
        exportsCount += 1;
        return { ok: true, result: v5Export() };
      }
      if (frame.method === "selectPlan") {
        selectFrames.push(frame);
        if (invalidInput) return { ok: false, error: { code: "INVALID_INPUT", message: "Invalid plan" } };
        if (malformed) return { ok: true, result: { switched: true } };
        return {
          ok: true,
          result: {
            switched: true,
            previousPlan: { id: "plan_a", name: "Main Plan" },
            activePlan: { id: "plan_b", name: "Plan B" },
            route: "/plan/overview",
          },
        };
      }
      return healthyHandler(frame);
    },
  });
  await withFeature.ready;
  assert.equal(bridge.supportsSelectPlan(), true);
  bridge.invalidateCache();
  await bridge.exportData();
  const switched = await bridge.selectPlan("plan_b");
  assert.deepEqual(selectFrames[0].params, [{ key: "test-api-key", planId: "plan_b" }]);
  assert.equal(switched.switched, true);
  assert.equal(switched.activePlan.id, "plan_b");
  await bridge.exportData();
  assert.equal(exportsCount, 2);

  invalidInput = true;
  await assert.rejects(bridge.selectPlan("missing"), (err) => {
    assert.equal(err.code, "INVALID_INPUT");
    assert.match(err.suggestion, /projectionlab_export_data/);
    assert.doesNotMatch(err.suggestion, /projectionlab_list_plans/);
    return true;
  });
  invalidInput = false;

  // A malformed executor response invalidates the cache and reports APP_RESULTS_UNAVAILABLE.
  malformed = true;
  await assert.rejects(bridge.selectPlan("plan_b"), (err) => {
    assert.equal(err.code, "APP_RESULTS_UNAVAILABLE");
    return true;
  });
  await bridge.exportData();
  assert.equal(exportsCount, 3);

  withFeature.ws.close();
  await withFeature.done;
  assert.equal(bridge.supportsSelectPlan(), false);
});

test("close() shuts down cleanly and further calls fail fast", async () => {
  await bridge.close();
  await assert.rejects(bridge.describePluginApi(), (err) => {
    assert.equal(err.code, "EXTENSION_NOT_CONNECTED");
    return true;
  });
});

test("a restarted server never reuses an earlier server's request ids", async () => {
  // bridge closed in the previous test; a new one on the same port stands
  // in for a server restart while the executor still holds old requests.
  const seen = [];
  const record = (frame) => { seen.push(frame.id); return healthyHandler(frame); };
  const first = new ExtensionBridge();
  await new Promise((r) => setTimeout(r, 100)); // let it start listening
  try {
    const exec = connectExecutor({ handler: record });
    await exec.ready;
    await first.describePluginApi();
  } finally {
    await first.close();
  }
  const firstIds = [...seen];
  seen.length = 0;
  const second = new ExtensionBridge();
  await new Promise((r) => setTimeout(r, 100)); // let it start listening
  try {
    const exec = connectExecutor({ handler: record });
    await exec.ready;
    await second.describePluginApi();
  } finally {
    await second.close();
  }
  assert.ok(firstIds.length > 0 && seen.length > 0);
  for (const id of seen) assert.equal(firstIds.includes(id), false, `request id ${id} repeated`);
});
