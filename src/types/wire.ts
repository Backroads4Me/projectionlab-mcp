/**
 * Wire protocol between the MCP server (WebSocket listener) and a browser-side
 * executor - the extension's service worker or a pasted Tier-0 bootstrap
 * snippet. This file is the contract both sides build against; changes here
 * require agreement from both the server and extension implementations
 * (src/extensionBridge.ts, src/bootstrap.ts, extension/src/).
 *
 * Transport: JSON text frames over ws://127.0.0.1:<port>. The browser side is
 * always the WebSocket client. The server accepts one active executor
 * connection at a time. The incumbent keeps it: a second authenticated
 * executor is refused with 4004 and retries until the incumbent goes away,
 * unless it requests takeover or repeats the incumbent's instanceId.
 *
 * Server instances share the port the same way: one holds it, others wait.
 * A waiting instance that has work connects to the port and sends a yield
 * frame; the holder finishes its queued operations, releases the port, drops
 * its executor with an ordinary close (so the executor reconnects within
 * seconds, to the new holder), and closes the yield socket with 4005.
 */

/** Bumped on any breaking change to frame shapes or semantics. */
export const PROTOCOL_VERSION = 1;

/**
 * Minimum extension release required by this server version.
 * Extensions below this version lack features required by the server (e.g.
 * standby, takeover, instanceId, the plan-edits switch).
 */
export const MIN_EXTENSION_VERSION = "1.3.0";

/** Default listen port; override with PL_WS_PORT / the extension options page. */
export const DEFAULT_WS_PORT = 8788;

/** Heartbeat interval. Also keeps the MV3 service worker alive (Chrome >=116). */
export const HEARTBEAT_INTERVAL_MS = 20_000;

/**
 * Plugin API operations the executor must support. `params` for each is an
 * ordered argument list matching window.projectionlabPluginAPI signatures,
 * except the meta-operations `describeApi` (no args; enumerates own +
 * prototype properties of the API object), `waitForApi` (optional
 * `[timeoutMs]`; resolves once the API is attached to the page, waiting up to
 * `timeoutMs`, or 15 seconds when omitted), and `apiVersion` (no args;
 * resolves to the API object's `version` property, or null when it has none).
 * Other operations wait up to 15 seconds for the API before running.
 *
 * `getAccounts` and `updateAccountValues` exist only on Plugin API contract 2
 * (ProjectionLab 5); see src/layout.ts. An executor that predates
 * `apiVersion` rejects it as "Not a wire protocol method".
 */
export type WireMethod =
  | "exportData" // params: [{ key }]
  | "getAccounts" // params: [params?] (contract 2)
  | "updateAccount" // params: [accountId, data, { key, force? }]
  | "updateAccountValues" // params: [{ accountId, values, key }] (contract 2)
  | "restoreCurrentFinances" // params: [state, { key }]
  | "restorePlans" // params: [plans, { key }]
  | "restoreSettings" // params: [settings, { key }]
  | "validateApiKey" // params: [{ key }]
  | "describeApi" // params: []
  | "waitForApi" // params: [timeoutMs?]
  | "apiVersion" // params: []
  | "readStores" // params: [{ key, select }]
  | "selectPlan" // params: [{ key, planId }]
  | AppMethod;

export type StorePathSegment = string | number;

export interface StoreSelection {
  id: string;
  store: string;
  path: StorePathSegment[];
  each?: StorePathSegment[][];
}

export type StoreReadReason = "no-store" | "missing" | "gated" | "too-large" | "not-allowed";

export type StoreReadEntry =
  | { ok: true; value: unknown }
  | { ok: false; reason: StoreReadReason };

export interface ReadStoresResult {
  route: string | null;
  dialogOpen: boolean;
  allFeatures: boolean | null;
  values: Record<string, StoreReadEntry>;
}

/** A plan reference reported by an executor (`id`/`name` are `""` when unreadable). */
export interface PlanRef {
  id: string;
  name: string;
}

export interface SelectPlanResult {
  switched: boolean;
  previousPlan: PlanRef;
  activePlan: PlanRef;
  /** Route open in ProjectionLab after the switch (the screen surfaced by the tool). */
  route: string | null;
}

/**
 * Reads of ProjectionLab's own results from the app's stores, served by
 * src/appResultsPage.js. Each takes `[{ key, ...options }]` and checks the
 * key with the Plugin API before reading. Sent only to an executor whose
 * hello lists the "appResults" feature.
 * - appState: route, open dialog, Compare and What If, the active plan, and
 *   the projection and Chance of Success run state.
 * - openScreen: `{ screen: "plan" | "chanceOfSuccess" }`; opens that screen
 *   unless the user is already on one, and answers APP_BUSY while a dialog
 *   is open.
 * - getProjection: `{ fromYear?, toYear?, fields? }`; the active plan's
 *   projection, shaped in the page.
 * - startMonteCarlo: presses ProjectionLab's Run or Re-run on the Chance of
 *   Success screen.
 * - getMonteCarlo: `{ metric?, percentiles?, fromYear?, toYear? }`; Chance
 *   of Success progress or results.
 */
export type AppMethod = "appState" | "openScreen" | "getProjection" | "startMonteCarlo" | "getMonteCarlo";

export const APP_METHODS: readonly AppMethod[] = [
  "appState",
  "openScreen",
  "getProjection",
  "startMonteCarlo",
  "getMonteCarlo",
];

/**
 * Wire methods allowed to run while the extension's "Enable agent plan edits"
 * switch is off. Every other method counts as a write, which the server sends
 * only when `allowEdits` is on and the extension refuses in the browser while
 * it is off. `selectPlan` and `startMonteCarlo` mutate app UI/session state
 * (switching the active plan or pressing Run) without altering plan inputs or
 * settings, and are listed here intentionally. Mirrored by `READ_METHODS` in
 * `extension/src/wire.js`.
 */
export const READ_METHODS: readonly WireMethod[] = [
  "exportData",
  "getAccounts",
  "validateApiKey",
  "describeApi",
  "waitForApi",
  "apiVersion",
  "readStores",
  // Deliberate carve-out: switches the active plan without editing plan inputs or settings.
  "selectPlan",
  ...APP_METHODS,
];

/** Optional capability flags advertised in `HelloFrame.features`. */
export type HelloFeature = "expectApiVersion" | "appResults" | "storeReads" | "selectPlan";

/**
 * Capability flags advertised by the full browser extension. Kept in sync with
 * `EXECUTOR_FEATURES` in `extension/src/wire.js` via `test/wire-lists.test.mjs`.
 */
export const EXECUTOR_FEATURES: readonly HelloFeature[] = [
  "expectApiVersion",
  "appResults",
  "storeReads",
  "selectPlan",
];

/** First frame the executor sends after the socket opens. */
export interface HelloFrame {
  type: "hello";
  /** Shared secret; server closes the socket with code 4001 on mismatch. */
  token: string;
  protocolVersion: number;
  /** "extension/<version>" or "bootstrap/<version>", the release version from package.json */
  executor: string;
  /**
   * Stable id of this executor installation (one UUID per extension
   * installation, one per page load for the snippet). Additive: absent from
   * 1.1.0 executors, and the server treats it as absent unless it is a
   * string of 1 to 64 characters. A hello whose instanceId equals the
   * connected executor's replaces that connection, so an executor is never
   * locked out by its own stale socket.
   */
  instanceId?: string;
  /**
   * Ask the server to switch to this executor now, closing the incumbent
   * with 4003. Additive: only exactly `true` counts. The extension sends it
   * when the user presses Save on the options page.
   */
  takeover?: boolean;
  /**
   * Optional behaviors this executor supports. Additive: absent from 1.2.x
   * executors, and the server ignores names it does not know.
   * - "expectApiVersion": the executor honors RequestFrame.expectApiVersion.
   * - "appResults": the executor serves the AppMethod reads.
   * - "storeReads": the executor serves readStores, openScreen, and startMonteCarlo.
   * - "selectPlan": the executor serves selectPlan in the page.
   */
  features?: string[];
  /**
   * The extension's "Enable agent plan edits" switch at connect time.
   * Additive: an executor that omits it (the bootstrap snippet, extensions
   * released before the switch) has no switch, and the server sends it no
   * writes. Only a boolean counts.
   */
  allowEdits?: boolean;
}

/**
 * Sent by the extension after its helloAck and whenever the switch changes,
 * so the server knows the current value without a reconnect. Servers that
 * predate it ignore it.
 */
export interface SettingsFrame {
  type: "settings";
  allowEdits: boolean;
}

/** Server acknowledges a valid hello. Requests only flow after this. */
export interface HelloAckFrame {
  type: "helloAck";
  protocolVersion: number;
  /**
   * The server's release version (package.json). Additive: executors that
   * ignore it keep working, and older servers simply omit it.
   */
  serverVersion?: string;
  /**
   * Minimum extension release required by this server version. Additive:
   * older servers omit it. When present and the extension's release is older,
   * the options page shows an update notice.
   */
  minExtensionVersion?: string;
}

export interface RequestFrame {
  type: "request";
  /** Unique per request; the response echoes it. */
  id: string;
  method: WireMethod;
  params: unknown[];
  /**
   * The Plugin API version (`projectionlabPluginAPI.version`, undefined read
   * as null) the server checked before sending this request. Sent only to an
   * executor whose hello lists the "expectApiVersion" feature, and only on
   * writes. When the property is present, the executor runs a Plugin API
   * method only if the page's version is strictly equal to it, and otherwise
   * answers CONTRACT_CHANGED without calling the API. The check and the call
   * run in the same page turn, so a reload onto another ProjectionLab version
   * between the server's check and the write cannot slip the write through.
   */
  expectApiVersion?: unknown;
}

export type WireErrorCode =
  /** No ProjectionLab tab is open and auto-open is disabled or failed. */
  | "NO_TAB"
  /** Tab exists but projectionlabPluginAPI never appeared (not logged in / plugins disabled). */
  | "API_NOT_AVAILABLE"
  /** The Plugin API rejected the key. */
  | "API_KEY_INVALID"
  /** Executor-side timeout waiting on the page. */
  | "TIMEOUT"
  /** The page's Plugin API version differs from RequestFrame.expectApiVersion; nothing was called. */
  | "CONTRACT_CHANGED"
  /** A write arrived while the extension's Enable agent plan edits switch is off. */
  | "EDITS_DISABLED"
  /** A dialog is open, or Compare or What If blocks the step. */
  | "APP_BUSY"
  /** A store or field the results come from is missing or the wrong type. */
  | "APP_RESULTS_UNAVAILABLE"
  /** A Chance of Success run is already going. */
  | "RUN_IN_PROGRESS"
  /** No projection yet, or the Run control is missing or disabled. */
  | "RUN_UNAVAILABLE"
  /** Caller passed an invalid argument (such as an unknown or empty plan id). */
  | "INVALID_INPUT"
  | "UNKNOWN";

export interface ResponseFrame {
  type: "response";
  id: string;
  ok: boolean;
  /** Present when ok. JSON-serializable result of the API call. */
  result?: unknown;
  /** Present when !ok. */
  error?: { code: WireErrorCode; message: string };
}

/** Sent by the server; the executor must reply with pong. */
export interface PingFrame {
  type: "ping";
}

export interface PongFrame {
  type: "pong";
}

/**
 * Sent instead of a hello by another server instance that wants the port.
 * Only a socket with no Origin header and the shared token may send it; the
 * holder answers by closing the socket with 4005 once the port is released.
 * Servers that predate it close the socket with 4001.
 */
export interface YieldFrame {
  type: "yield";
  token: string;
}

export type ClientFrame = HelloFrame | ResponseFrame | PongFrame | YieldFrame | SettingsFrame;
export type ServerFrame = HelloAckFrame | RequestFrame | PingFrame;
export type WireFrame = ClientFrame | ServerFrame;

/** WebSocket close codes used by the server. */
export const CLOSE_CODES = {
  /** hello token mismatch or malformed hello. Executor must not retry without reconfiguring. */
  AUTH_FAILED: 4001,
  /** Protocol version mismatch. */
  VERSION_MISMATCH: 4002,
  /** A takeover replaced this executor; retry slowly, the next attempt normally gets BUSY. */
  REPLACED: 4003,
  /** Another executor holds the connection; retry later. */
  BUSY: 4004,
  /** Sent on a yield socket only: the holder released the port. */
  YIELDED: 4005,
  /**
   * The server handed the port to another server instance. A standard code
   * (RFC 6455 7.4.1 range, IANA "Service Restart"), not 4003 or 4004, so
   * executors reconnect on their fast schedule and reach the new holder.
   */
  HANDED_OVER: 1012,
} as const;
