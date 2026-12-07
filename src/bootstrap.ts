import { storeReaderRequest } from "./storeReader.js";
import { APP_METHODS, PROTOCOL_VERSION, type HelloFeature, type WireMethod } from "./types/wire.js";
import { VERSION } from "./version.js";

const STORE_READER_METHODS = ["readStores", "openScreen", "startMonteCarlo", "selectPlan"] as const;
const EXECUTOR_FEATURES: readonly HelloFeature[] = ["expectApiVersion", "storeReads", "selectPlan"];

/** The Plugin API calls the snippet will run; the meta-operations
 * `describeApi`, `waitForApi`, and `apiVersion` are handled by the snippet itself. */
const PLUGIN_METHODS: readonly Exclude<
  WireMethod,
  "describeApi" | "waitForApi" | "apiVersion" | (typeof STORE_READER_METHODS)[number] | (typeof APP_METHODS)[number]
>[] = [
  "exportData",
  "getAccounts",
  "updateAccount",
  "updateAccountValues",
  "restoreCurrentFinances",
  "restorePlans",
  "restoreSettings",
  "validateApiKey",
];

/**
 * Tier 0 transport: a self-contained snippet the user pastes into the
 * ProjectionLab tab's devtools console. It plays the same executor role as
 * the browser extension - connects to the local WebSocket server, answers
 * ping and request frames against window.projectionlabPluginAPI - but lives
 * only until the tab reloads. Keep the executor logic in sync with
 * extension/src/page-main.js. Store reads and UI actions run
 * src/storeReader.js, embedded from its source.
 */
export function buildBootstrapSnippet(port: number, token: string): string {
  const cfg = JSON.stringify({
    port,
    token,
    protocolVersion: PROTOCOL_VERSION,
    executor: `bootstrap/${VERSION}`,
  });
  return `(() => {
  const cfg = ${cfg};
  const PLUGIN_METHODS = ${JSON.stringify(PLUGIN_METHODS)};
  const STORE_READER_METHODS = ${JSON.stringify(STORE_READER_METHODS)};
  const EXECUTOR_FEATURES = ${JSON.stringify(EXECUTOR_FEATURES)};
  const storeReaderRequest = ${storeReaderRequest.toString()};
  if (window.__plmcpBootstrap) { console.log("[plmcp] bootstrap already running"); return; }
  window.__plmcpBootstrap = true;
  let stopped = false;
  const instanceId = crypto.randomUUID();
  const log = (m) => console.log("[plmcp]", m);
  function waitForApi(timeoutMs) {
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      (function poll() {
        if (window.projectionlabPluginAPI) return resolve(window.projectionlabPluginAPI);
        if (Date.now() >= deadline) { const e = new Error("Plugin API did not appear within " + Math.round(timeoutMs / 1000) + "s - log in and enable plugins"); e.code = "API_NOT_AVAILABLE"; return reject(e); }
        setTimeout(poll, 500);
      })();
    });
  }
  function describeApi(api) {
    const out = {}; const seen = new Set(); let o = api;
    while (o && o !== Object.prototype) {
      for (const k of Object.getOwnPropertyNames(o)) {
        if (k === "constructor" || seen.has(k)) continue;
        seen.add(k);
        const v = api[k];
        out[k] = typeof v === "function" ? "function(" + v.length + " args)" : typeof v;
      }
      o = Object.getPrototypeOf(o);
    }
    return out;
  }
  async function handle(frame, ws) {
    if (STORE_READER_METHODS.includes(frame.method)) {
      try {
        const response = await storeReaderRequest(frame);
        ws.send(JSON.stringify({ type: "response", id: frame.id, ok: response.ok, result: response.result, error: response.error }));
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        try { ws.send(JSON.stringify({ type: "response", id: frame.id, ok: false, error: { code: "UNKNOWN", message: msg } })); } catch { /* the socket closed */ }
      }
      return;
    }
    try {
      if (frame.method !== "waitForApi" && frame.method !== "describeApi" && frame.method !== "apiVersion" && !PLUGIN_METHODS.includes(frame.method)) {
        throw new Error("Not a wire protocol method: " + frame.method);
      }
      const requested = frame.method === "waitForApi" ? Number((frame.params || [])[0]) : NaN;
      const api = await waitForApi(Number.isFinite(requested) && requested > 0 ? requested : 15000);
      let result;
      if (frame.method === "waitForApi") result = true;
      else if (frame.method === "apiVersion") result = api.version === undefined ? null : api.version;
      else if (frame.method === "describeApi") result = describeApi(api);
      else {
        if (Object.prototype.hasOwnProperty.call(frame, "expectApiVersion")) {
          const actual = api.version === undefined ? null : api.version;
          if (actual !== frame.expectApiVersion) {
            const e = new Error("Plugin API version is " + JSON.stringify(actual) + ", not the " + JSON.stringify(frame.expectApiVersion) + " the server checked");
            e.code = "CONTRACT_CHANGED";
            throw e;
          }
        }
        const fn = api[frame.method];
        if (typeof fn !== "function") throw new Error("Plugin API method unavailable: " + frame.method);
        result = await fn.apply(api, frame.params);
      }
      ws.send(JSON.stringify({ type: "response", id: frame.id, ok: true, result }));
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      const code = err && err.code === "API_NOT_AVAILABLE" ? "API_NOT_AVAILABLE"
        : err && err.code === "CONTRACT_CHANGED" ? "CONTRACT_CHANGED"
        : /api.?key|invalid key|unauthori[sz]ed|forbidden|\\b401\\b|\\b403\\b/i.test(msg) ? "API_KEY_INVALID" : "UNKNOWN";
      ws.send(JSON.stringify({ type: "response", id: frame.id, ok: false, error: { code, message: msg } }));
    }
  }
  function connect() {
    if (stopped) return;
    const ws = new WebSocket("ws://127.0.0.1:" + cfg.port);
    ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token: cfg.token, protocolVersion: cfg.protocolVersion, executor: cfg.executor, instanceId, features: EXECUTOR_FEATURES }));
    ws.onmessage = (ev) => {
      let frame;
      try { frame = JSON.parse(ev.data); } catch { return; }
      if (frame.type === "helloAck") log("connected to projectionlab-mcp");
      else if (frame.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      else if (frame.type === "request") handle(frame, ws);
    };
    ws.onclose = (ev) => {
      if (stopped) return;
      if (ev.code === 4001 || ev.code === 4002) { stopped = true; window.__plmcpBootstrap = false; log("stopped: " + (ev.reason || ev.code)); return; }
      if (ev.code === 4004) { log("another executor is connected; this tab will connect if that one goes away (retrying in 30s)"); setTimeout(connect, 30000); return; }
      if (ev.code === 4003) { log("another executor took over the connection (retrying in 30s)"); setTimeout(connect, 30000); return; }
      log("disconnected; retrying in 3s");
      setTimeout(connect, 3000);
    };
  }
  connect();
  log("bootstrap installed - keep this tab open; re-paste after a page reload");
})();`;
}
