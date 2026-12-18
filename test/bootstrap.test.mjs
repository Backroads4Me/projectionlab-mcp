// Runs the generated Tier 0 bootstrap snippet in a vm sandbox that fakes a
// ProjectionLab tab (window + projectionlabPluginAPI + WebSocket), against a
// real ExtensionBridge. Verifies the snippet is a working executor.
//
// Run: node --test test/bootstrap.test.mjs

import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import { freePort } from "./helpers/free-port.mjs";
import { v5Export } from "./fixtures/v5-export.mjs";

const PORT = await freePort();

process.env.PL_API_KEY = "test-api-key";
process.env.PL_WS_PORT = String(PORT);
process.env.PL_WS_TOKEN = "test-token";
process.env.PL_SNAPSHOT_DIR = join(mkdtempSync(join(tmpdir(), "plmcp-")), "snapshots");
process.env.LOG_LEVEL = "error";

const { ExtensionBridge } = await import("../dist/extensionBridge.js");
const { buildBootstrapSnippet } = await import("../dist/bootstrap.js");

const calls = [];
const pluginApi = {
  version: 2,
  exportData: async ({ key }) => {
    if (key !== "test-api-key") throw new Error("invalid key");
    return v5Export();
  },
  updateAccount: async (id, data, opts) => {
    calls.push(["updateAccount", id, data, opts]);
  },
};

test("bootstrap snippet acts as a full executor", async () => {
  const bridge = new ExtensionBridge();
  await new Promise((r) => setTimeout(r, 100));

  const sandbox = {
    window: { projectionlabPluginAPI: pluginApi },
    WebSocket,
    crypto: { randomUUID: () => "sandbox-instance-id" },
    console: { log: () => {} },
    // unref'd so the snippet's reconnect loop can't hold the process open
    // after the bridge shuts down at the end of the test
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    },
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(bridge.bootstrapSnippet(), sandbox);

  try {
    // Wait for the snippet to authenticate
    for (let i = 0; i < 50; i++) {
      const status = await bridge.checkConnection();
      if (status.browser) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const status = await bridge.checkConnection();
    assert.equal(status.browser, true);
    assert.equal(status.apiAvailable, true);
    // The fake API reports version 2: a ProjectionLab 5 page.
    assert.equal(status.apiContract, 2);
    // validateApiKey is absent from the fake API object; the snippet reports
    // "method unavailable" and the bridge records a key error. Not asserting
    // apiKeyValid here.

    const described = await bridge.describePluginApi();
    assert.equal(described.exportData, "function(1 args)");
    assert.equal(described.updateAccount, "function(3 args)");

    const data = await bridge.exportData({ fresh: true });
    assert.deepEqual(data.documents.plans, v5Export().documents.plans);

    // The snippet has no plan-edits switch, so it only reads: the bridge
    // refuses the write before sending it, and the page never sees it.
    assert.equal(status.writesEnabled, false);
    assert.equal(await bridge.editAccess(), "unsupported");
    await assert.rejects(bridge.updateAccount("acct-1", { balance: 42 }, true), {
      code: "READ_ONLY_MODE",
      message: /no plan-edits switch/,
    });
    assert.deepEqual(calls, []);

    // A page whose API has no version is ProjectionLab 4, which is refused.
    delete pluginApi.version;
    await assert.rejects(bridge.apiContract(), {
      code: "UNSUPPORTED_API_VERSION",
      message: /ProjectionLab 4/,
    });
    pluginApi.version = 2;

    // Second install in the same tab is a no-op
    vm.runInContext(bridge.bootstrapSnippet(), sandbox);
    assert.equal(sandbox.window.__plmcpBootstrap, true);
  } finally {
    // Stub out WebSocket so the snippet's reconnect loop can't create live
    // sockets after shutdown and hold the process open.
    sandbox.WebSocket = class {
      send() {}
      close() {}
    };
    await bridge.close();
  }
});

test("bootstrap snippet answers the app results reads with the page code", async () => {
  const bridge = new ExtensionBridge();
  await new Promise((r) => setTimeout(r, 100));

  const keys = [];
  const api = {
    version: 2,
    validateApiKey: async ({ key }) => {
      keys.push(key);
    },
  };
  // In a browser the page's globals and window are one object; the page code
  // reads them through globalThis.
  const sandbox = {
    projectionlabPluginAPI: api,
    document: { querySelector: () => null, querySelectorAll: () => [] },
    WebSocket,
    crypto: { randomUUID: () => "sandbox-instance-id" },
    console: { log: () => {} },
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    },
    clearTimeout,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(bridge.bootstrapSnippet(), sandbox);

  try {
    for (let i = 0; i < 50; i++) {
      if ((await bridge.checkConnection()).browser) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const checked = keys.length;
    // A page with no Vue app has no stores to read.
    await assert.rejects(
      bridge.readStores([{ id: "planId", store: "plan", path: ["plan", "id"] }]),
      {
        code: "APP_RESULTS_UNAVAILABLE",
        message: /no Pinia stores/,
      },
    );
    // The page code checked the key before reading anything.
    assert.deepEqual(keys.slice(checked), ["test-api-key"]);
  } finally {
    sandbox.WebSocket = class {
      send() {}
      close() {}
    };
    await bridge.close();
  }
});

test("bootstrap snippet reads stores, opens a screen, presses Run, and switches plans with the page code", async () => {
  const bridge = new ExtensionBridge();
  await new Promise((r) => setTimeout(r, 100));

  // Made-up stores in the shapes ProjectionLab 5 uses.
  const plans = [
    { id: "plan_a", name: "Sample plan" },
    { id: "plan_b", name: "Early Retirement" },
  ];
  let activePlan = plans[0];
  const stores = new Map([
    [
      "plan",
      {
        get plan() {
          return activePlan;
        },
        selectPlan(id) {
          const found = plans.find((p) => p.id === id);
          if (!found) return false;
          activePlan = found;
          return true;
        },
        simulationRunRevision: 2,
      },
    ],
    ["account", { hasAllFeatures: true }],
    ["compare", { isComparing: false, isWhatIf: false }],
    ["monte-carlo", { montecarlo: { runRevision: 5, trialResults: [{}, {}] } }],
    ["worker", { monteCarloState: { running: false } }],
  ]);
  const router = {
    currentRoute: { value: { path: "/plan/overview" } },
    async push(path) {
      this.currentRoute.value = { path };
    },
  };
  let clicks = 0;
  const runButton = {
    disabled: false,
    getClientRects: () => [{}],
    getAttribute: () => "Run",
    click: () => (clicks += 1),
  };
  const vueApp = { config: { globalProperties: { $pinia: { _s: stores }, $router: router } } };
  const sandbox = {
    projectionlabPluginAPI: { version: 2, validateApiKey: async () => {} },
    document: {
      querySelector: (selector) => (selector === "#app" ? { __vue_app__: vueApp } : null),
      querySelectorAll: () => [runButton],
    },
    WebSocket,
    crypto: { randomUUID: () => "sandbox-instance-id" },
    console: { log: () => {} },
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    },
    clearTimeout,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(bridge.bootstrapSnippet(), sandbox);

  try {
    for (let i = 0; i < 50; i++) {
      if ((await bridge.checkConnection()).browser) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(bridge.supportsStoreReads(), true);
    assert.equal(bridge.supportsSelectPlan(), true);

    const read = await bridge.readStores([
      { id: "planId", store: "plan", path: ["plan", "id"] },
      { id: "trials", store: "monte-carlo", path: ["montecarlo", "trialResults", "length"] },
      { id: "settings", store: "settings", path: ["settings"] },
    ]);
    assert.equal(read.route, "/plan/overview");
    assert.equal(read.allFeatures, true);
    assert.deepEqual(read.values.planId, { ok: true, value: "plan_a" });
    assert.deepEqual(read.values.trials, { ok: true, value: 2 });
    assert.deepEqual(read.values.settings, { ok: false, reason: "not-allowed" });

    assert.deepEqual(await bridge.appRequest("openScreen", { screen: "chanceOfSuccess" }), {
      moved: true,
      route: "/chance-of-success",
    });
    const run = await bridge.appRequest("startMonteCarlo");
    assert.equal(clicks, 1);
    assert.equal(run.pressed, "Run");
    assert.equal(run.runRevisionBefore, 5);
    assert.deepEqual(run.plan, { id: "plan_a", name: "Sample plan" });

    assert.deepEqual(await bridge.selectPlan("plan_b"), {
      switched: true,
      previousPlan: { id: "plan_a", name: "Sample plan" },
      activePlan: { id: "plan_b", name: "Early Retirement" },
      route: "/chance-of-success",
    });
    assert.deepEqual(await bridge.selectPlan("plan_b"), {
      switched: false,
      previousPlan: { id: "plan_b", name: "Early Retirement" },
      activePlan: { id: "plan_b", name: "Early Retirement" },
      route: "/chance-of-success",
    });
    await assert.rejects(bridge.selectPlan("nope"), { code: "INVALID_INPUT" });
  } finally {
    sandbox.WebSocket = class {
      send() {}
      close() {}
    };
    await bridge.close();
  }
});

test("bootstrap snippet refuses a method outside the wire protocol", async () => {
  // A stand-in server, so the test can send a request the bridge never would.
  const port = await freePort();
  const wss = new WebSocketServer({ host: "127.0.0.1", port });
  await new Promise((resolve) => wss.once("listening", resolve));
  let called = false;
  const sandbox = {
    window: { projectionlabPluginAPI: { wipeEverything: () => { called = true; } } },
    WebSocket,
    crypto: { randomUUID: () => "sandbox-instance-id" },
    console: { log: () => {} },
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    },
    clearTimeout,
  };
  const response = new Promise((resolve) => {
    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const frame = JSON.parse(String(raw));
        if (frame.type === "hello") {
          ws.send(JSON.stringify({ type: "helloAck", protocolVersion: frame.protocolVersion }));
          ws.send(JSON.stringify({ type: "request", id: "1", method: "wipeEverything", params: [] }));
        } else if (frame.type === "response") {
          resolve(frame);
        }
      });
    });
  });
  vm.createContext(sandbox);
  vm.runInContext(buildBootstrapSnippet(port, "test-token"), sandbox);

  const frame = await response;
  assert.equal(frame.ok, false);
  assert.equal(frame.error.code, "UNKNOWN");
  assert.match(frame.error.message, /Not a wire protocol method: wipeEverything/);
  assert.equal(called, false);

  sandbox.WebSocket = class {
    send() {}
    close() {}
  };
  for (const client of wss.clients) client.terminate();
  await new Promise((resolve) => wss.close(resolve));
});

test("bootstrap snippet refuses every plugin write method", async () => {
  const port = await freePort();
  const wss = new WebSocketServer({ host: "127.0.0.1", port });
  await new Promise((resolve) => wss.once("listening", resolve));
  const writeMethods = [
    "updateAccount",
    "updateAccountValues",
    "restoreCurrentFinances",
    "restorePlans",
    "restoreSettings",
  ];
  const called = [];
  const api = { version: 2 };
  for (const method of writeMethods) {
    api[method] = () => called.push(method);
  }
  const responses = new Map();
  const responsesDone = new Promise((resolve) => {
    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const frame = JSON.parse(String(raw));
        if (frame.type === "hello") {
          ws.send(JSON.stringify({ type: "helloAck", protocolVersion: frame.protocolVersion }));
          for (const method of writeMethods) {
            ws.send(
              JSON.stringify({
                type: "request",
                id: method,
                method,
                params: [{ key: "test-api-key" }],
              }),
            );
          }
        } else if (frame.type === "response") {
          responses.set(frame.id, frame);
          if (responses.size === writeMethods.length) resolve();
        }
      });
    });
  });
  const done = Promise.race([
    responsesDone,
    new Promise((_, reject) => {
      const t = setTimeout(() => reject(new Error("snippet never answered")), 10000);
      t.unref();
    }),
  ]);
  const sandbox = {
    window: { projectionlabPluginAPI: api },
    WebSocket,
    crypto: { randomUUID: () => "sandbox-instance-id" },
    console: { log: () => {} },
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    },
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(buildBootstrapSnippet(port, "test-token"), sandbox);

  try {
    await done;
    for (const method of writeMethods) {
      const frame = responses.get(method);
      assert.equal(frame.ok, false, method);
      assert.equal(frame.error.code, "UNKNOWN", method);
      assert.match(frame.error.message, new RegExp(`Not a wire protocol method: ${method}`));
    }
    assert.deepEqual(called, []);
  } finally {
    sandbox.WebSocket = class {
      send() {}
      close() {}
    };
    for (const client of wss.clients) client.terminate();
    await new Promise((resolve) => wss.close(resolve));
  }
});

test("the snippet classifies key errors by whole-number 401/403 only", async () => {
  const port = await freePort();
  const wss = new WebSocketServer({ host: "127.0.0.1", port });
  await new Promise((resolve) => wss.once("listening", resolve));
  const responses = new Map();
  const responsesDone = new Promise((resolve) => {
    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const frame = JSON.parse(String(raw));
        if (frame.type === "hello") {
          ws.send(JSON.stringify({ type: "helloAck", protocolVersion: frame.protocolVersion }));
          ws.send(JSON.stringify({ type: "request", id: "bare-401", method: "exportData", params: [{ key: "status 401 from the api" }] }));
          ws.send(JSON.stringify({ type: "request", id: "digits", method: "exportData", params: [{ key: "your balance is 14010 and 40300" }] }));
        } else if (frame.type === "response") {
          responses.set(frame.id, frame);
          if (responses.size === 2) resolve();
        }
      });
    });
  });
  // A snippet that stops answering fails the test instead of hanging it.
  const done = Promise.race([
    responsesDone,
    new Promise((_, reject) => {
      const t = setTimeout(() => reject(new Error("snippet never answered")), 10000);
      t.unref();
    }),
  ]);
  const sandbox = {
    window: {
      projectionlabPluginAPI: {
        exportData: async ({ key }) => {
          throw new Error(key);
        },
      },
    },
    WebSocket,
    crypto: { randomUUID: () => "sandbox-instance-id" },
    console: { log: () => {} },
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    },
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(buildBootstrapSnippet(port, "test-token"), sandbox);

  try {
    await done;
    assert.equal(responses.get("bare-401").ok, false);
    assert.equal(responses.get("bare-401").error.code, "API_KEY_INVALID");
    assert.equal(responses.get("digits").ok, false);
    assert.equal(responses.get("digits").error.code, "UNKNOWN");
  } finally {
    sandbox.WebSocket = class {
      send() {}
      close() {}
    };
    for (const client of wss.clients) client.terminate();
    await new Promise((resolve) => wss.close(resolve));
  }
});

test("the snippet and page-main carry one identical key-error regex", async () => {
  // The two executors must classify errors the same way; bootstrap.ts says
  // its executor logic stays in sync with extension/src/page-main.js.
  const { readFile } = await import("node:fs/promises");
  const pageMain = await readFile(
    new URL("../extension/src/page-main.js", import.meta.url),
    "utf8",
  );
  const literal = /\/api\.\?key\|[^/\n]*\/i/;
  const snippetCopy = buildBootstrapSnippet(1, "t").match(literal)[0];
  const pageMainCopy = pageMain.match(literal)[0];
  assert.equal(snippetCopy, pageMainCopy);
  assert.match(snippetCopy, /\\b401\\b\|\\b403\\b/);
});

/**
 * Runs the snippet against a stand-in server that acks the hello and then
 * closes with closeCode. Collects the hellos sent, the snippet's console
 * lines, and the reconnect delays it scheduled.
 */
async function snippetCloseScenario(closeCode) {
  const port = await freePort();
  const wss = new WebSocketServer({ host: "127.0.0.1", port });
  await new Promise((resolve) => wss.once("listening", resolve));
  const hellos = [];
  const logs = [];
  const retryDelays = [];
  wss.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const frame = JSON.parse(String(raw));
      if (frame.type === "hello") {
        hellos.push(frame);
        ws.send(JSON.stringify({ type: "helloAck", protocolVersion: frame.protocolVersion }));
        ws.close(closeCode, "scenario");
      }
    });
  });
  const sandbox = {
    window: {},
    WebSocket,
    crypto: { randomUUID: () => "11111111-2222-3333-4444-555555555555" },
    console: { log: (_prefix, m) => logs.push(m) },
    setTimeout: (fn, ms) => {
      retryDelays.push(ms);
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    },
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(buildBootstrapSnippet(port, "test-token"), sandbox);
  await new Promise((resolve) => {
    const t = setTimeout(resolve, 300);
    t.unref();
  });
  return { hellos, logs, retryDelays, sandbox, wss };
}

test("the snippet lists expectApiVersion and refuses a read on another API version", async () => {
  const port = await freePort();
  const wss = new WebSocketServer({ host: "127.0.0.1", port });
  await new Promise((resolve) => wss.once("listening", resolve));
  const calls = [];
  const sandbox = {
    window: {
      projectionlabPluginAPI: {
        exportData: async () => {
          calls.push("exportData");
          return { schema: 5 };
        },
      },
    },
    WebSocket,
    crypto: { randomUUID: () => "sandbox-instance-id" },
    console: { log: () => {} },
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    },
    clearTimeout,
  };
  const responses = new Map();
  let hello;
  const done = new Promise((resolve) => {
    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const frame = JSON.parse(String(raw));
        if (frame.type === "hello") {
          hello = frame;
          ws.send(JSON.stringify({ type: "helloAck", protocolVersion: frame.protocolVersion }));
          ws.send(JSON.stringify({ type: "request", id: "1", method: "exportData", params: [], expectApiVersion: 2 }));
          ws.send(JSON.stringify({ type: "request", id: "2", method: "exportData", params: [], expectApiVersion: null }));
        } else if (frame.type === "response") {
          responses.set(frame.id, frame);
          if (responses.size === 2) resolve();
        }
      });
    });
  });
  vm.createContext(sandbox);
  vm.runInContext(buildBootstrapSnippet(port, "test-token"), sandbox);
  try {
    await done;
    assert.deepEqual(hello.features, ["expectApiVersion", "storeReads", "selectPlan"]);
    assert.equal(responses.get("1").ok, false);
    assert.equal(responses.get("1").error.code, "CONTRACT_CHANGED");
    assert.equal(responses.get("2").ok, true);
    assert.deepEqual(responses.get("2").result, { schema: 5 });
    assert.deepEqual(calls, ["exportData"]);
  } finally {
    await cleanupScenario(sandbox, wss);
  }
});

async function cleanupScenario(sandbox, wss) {
  sandbox.WebSocket = class {
    send() {}
    close() {}
  };
  for (const client of wss.clients) client.terminate();
  await new Promise((resolve) => wss.close(resolve));
}

test("the snippet sends a stable instance id and never asks for takeover", async () => {
  const s = await snippetCloseScenario(4004);
  try {
    assert.ok(s.hellos.length >= 1);
    assert.equal(s.hellos[0].instanceId, "11111111-2222-3333-4444-555555555555");
    assert.equal("takeover" in s.hellos[0], false);
  } finally {
    await cleanupScenario(s.sandbox, s.wss);
  }
});

test("on 4004 the snippet waits 30 seconds and stays installed", async () => {
  const s = await snippetCloseScenario(4004);
  try {
    assert.match(s.logs.join("\n"), /another executor is connected/);
    assert.equal(s.retryDelays[0], 30000);
    assert.equal(s.sandbox.window.__plmcpBootstrap, true);
  } finally {
    await cleanupScenario(s.sandbox, s.wss);
  }
});

test("on 4003 the snippet logs the takeover and waits 30 seconds", async () => {
  const s = await snippetCloseScenario(4003);
  try {
    assert.match(s.logs.join("\n"), /took over the connection/);
    assert.equal(s.retryDelays[0], 30000);
    assert.equal(s.sandbox.window.__plmcpBootstrap, true);
  } finally {
    await cleanupScenario(s.sandbox, s.wss);
  }
});

test("on 4001 the snippet stops and clears the installed flag", async () => {
  const s = await snippetCloseScenario(4001);
  try {
    assert.match(s.logs.join("\n"), /stopped:/);
    assert.deepEqual(s.retryDelays, []);
    assert.equal(s.sandbox.window.__plmcpBootstrap, false);
  } finally {
    await cleanupScenario(s.sandbox, s.wss);
  }
});
