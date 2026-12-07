export function makeResponseFrame(requestId, response) {
  return {
    type: "response",
    id: requestId,
    ok: response.ok,
    result: response.result,
    error: response.error,
  };
}

/**
 * The server's close codes (src/types/wire.ts CLOSE_CODES). Only 4001
 * (wrong token) and 4002 (protocol mismatch) block reconnecting: they cannot
 * fix themselves, so retrying until the options page is saved or the browser
 * restarts only repeats a refused handshake. 4003 (replaced by a takeover)
 * and 4004 (another executor holds the connection) do not block; the
 * incumbent may go away at any time, so a slow retry reconnects on its own.
 * 1012 means the server handed its port to another server instance; like
 * any other code it takes the ordinary fast retry, which reaches the new
 * holder.
 * The block is persisted in browser.storage.session so a service-worker
 * restart honors it.
 */
export function reconnectBlockedForClose(code) {
  return code === 4001 || code === 4002;
}

/** Minimum delay between connection attempts once the server says another
 * executor holds the connection (4004) or took it over (4003). */
export const STANDBY_RETRY_MS = 30_000;

/**
 * The delay to wait after a close before the next attempt. 4003 and 4004
 * get the slow standby schedule with no exponential ramp-up from 2 seconds:
 * against a 1.1.0 server, which has no BUSY code, a fast schedule would let
 * two extensions replace each other every few seconds. Other closes reuse
 * the previous delay (the caller doubles it after use), so the first attempt
 * after an ordinary drop comes at 2 seconds.
 */
export function retryDelayForClose(previousDelay, code) {
  return isStandbyClose(code) ? STANDBY_RETRY_MS : previousDelay;
}

/**
 * Whether a close means another executor holds the connection: 4003 (it took
 * over) or 4004 (it was already there). The standby wait runs from this
 * close, so the caller records its time for the alarm and startup gate;
 * otherwise an alarm firing seconds after a takeover would retry at once.
 */
export function isStandbyClose(code) {
  return code === 4003 || code === 4004;
}

/** The delay for the attempt after this one: exponential up to the cap. */
export function doubledDelay(previousDelay) {
  return Math.min(previousDelay * 2, STANDBY_RETRY_MS);
}

/**
 * The connection status to show for a server close. 4003 and 4004 are both
 * standby: the extension is healthy, another browser holds the connection,
 * and a retry on the slow schedule connects by itself when that one goes
 * away.
 */
export function connectionStatusForClose(code) {
  return isStandbyClose(code) ? "standby" : "disconnected";
}

/** The status text shown for a server close. */
export function statusMessageForClose(event) {
  if (event.code === 4001) return "Authentication failed. Check the shared token.";
  if (event.code === 4002) return "Wire protocol version mismatch.";
  if (event.code === 4003) return "Another browser or tab took over the connection. This one connects on its own when that one disconnects.";
  if (event.code === 4004) return "Another browser is connected to the server. This one connects on its own when that one disconnects.";
  return event.reason || `Connection closed (${event.code}).`;
}

/**
 * Whether a storage.local change means the extension should connect now and
 * ask the server for a takeover. A new port or token value always does. An
 * options-page Save with nothing edited (it writes connectRequestedAt) does
 * so only while this executor is not the active one: when it already holds
 * the connection there is nothing to take over, and reconnecting would drop
 * a request in flight.
 *
 * Old and new values are compared because Firefox reports every key passed
 * to storage.set, including keys whose value did not change, while Chrome
 * reports only the keys that changed.
 */
export function isForcedConnectChange(changes, { authed = false } = {}) {
  if (!changes) return false;
  const differs = (change) => Boolean(change) && change.oldValue !== change.newValue;
  if (differs(changes.port) || differs(changes.token)) return true;
  return differs(changes.connectRequestedAt) && !authed;
}

/** The optional behaviors this executor supports (src/types/wire.ts HelloFrame.features). */
export const EXECUTOR_FEATURES = Object.freeze(["expectApiVersion", "appResults", "storeReads", "selectPlan"]);

/**
 * The hello frame. instanceId and takeover are omitted when absent or not
 * exactly true. features and allowEdits are always sent; servers that predate
 * them ignore them. allowEdits is the "Enable agent plan edits" switch, and a
 * server treats an absent field as an executor without the switch.
 */
export function buildHelloFrame({ token, protocolVersion, executor, instanceId, takeover, allowEdits }) {
  const frame = { type: "hello", token, protocolVersion, executor, features: [...EXECUTOR_FEATURES], allowEdits: allowEdits === true };
  if (typeof instanceId === "string" && instanceId) frame.instanceId = instanceId;
  if (takeover === true) frame.takeover = true;
  return frame;
}

/** The frame that reports a change of the switch on an open connection. */
export function buildSettingsFrame(allowEdits) {
  return { type: "settings", allowEdits: allowEdits === true };
}

/**
 * Store-reader and action methods served by src/storeReader.js.
 */
export const STORE_READER_METHODS = Object.freeze(["readStores", "openScreen", "startMonteCarlo", "selectPlan"]);

/**
 * Legacy results methods (src/types/wire.ts AppMethod); appState,
 * getProjection, and getMonteCarlo are served by src/appResultsPage.js for
 * older servers.
 */
export const APP_METHODS = Object.freeze(["appState", "openScreen", "getProjection", "startMonteCarlo", "getMonteCarlo"]);

/**
 * Wire methods allowed while "Enable agent plan edits" is off (src/types/wire.ts
 * READ_METHODS). Every other method counts as a write, so a method added to the
 * protocol is refused while the switch is off until it is listed here.
 * `selectPlan` and `startMonteCarlo` mutate app UI/session state (switching the
 * active plan or pressing Run) without changing plan inputs or settings, and are
 * listed here intentionally.
 */
export const READ_METHODS = Object.freeze(["exportData", "getAccounts", "validateApiKey", "describeApi", "waitForApi", "apiVersion", "readStores", "selectPlan", ...APP_METHODS]);

export function isWriteMethod(method) {
  return !READ_METHODS.includes(method);
}

/**
 * The error a request gets while "Enable agent plan edits" is off, or null
 * when it may run. Only exactly true counts as on.
 */
export function editRefusal(method, allowEdits) {
  if (!isWriteMethod(method) || allowEdits === true) return null;
  return {
    code: "EDITS_DISABLED",
    message: "Agent plan edits are turned off in the MCP Bridge for ProjectionLab extension options.",
  };
}

/**
 * Whether an alarm or worker startup should open a connection. A forced
 * connect (the options page was saved) always proceeds; otherwise a stored
 * block from an auth refusal must be honored, and attempts must stay at
 * least minDelayMs apart (Firefox's 15-second keep-alive alarm would
 * otherwise outrun the standby schedule once the worker slept through the
 * in-worker timer).
 */
export function shouldAttemptReconnect({ blocked, force, lastAttemptAt, now, minDelayMs }) {
  if (force) return true;
  if (blocked) return false;
  // 0 means no attempt has been recorded yet (the storage.session default).
  if (typeof lastAttemptAt === "number" && lastAttemptAt > 0 && now - lastAttemptAt < minDelayMs) return false;
  return true;
}

// Mirrors src/versionCompare.ts on the server; the extension is a separate
// package and cannot import from src/. Keep the two in sync.
function parseVersion(version) {
  if (typeof version !== "string") return null;
  const parts = version.split(".");
  if (parts.length !== 3) return null;
  const numbers = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d*)$/.test(part)) return null;
    numbers.push(Number(part));
  }
  return numbers;
}

function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

/** The ProjectionLab app, granted at install (manifest `host_permissions`). */
export const APP_URL_PATTERN = "https://app.projectionlab.com/*";
/** ProjectionLab Early Access, granted only when the user allows it on the
 * options page (manifest `optional_host_permissions`). */
export const EARLY_ACCESS_URL_PATTERN = "https://ea.projectionlab.com/*";
/** The `tabs.query` URL patterns for the executor's tab: always the main app,
 * plus Early Access once the user has allowed it. */
export function tabPatternsFor(earlyAccessGranted) {
  return earlyAccessGranted ? [APP_URL_PATTERN, EARLY_ACCESS_URL_PATTERN] : [APP_URL_PATTERN];
}

/**
 * Prefer a ready, active ProjectionLab tab (prioritizing `focusedWindowId` when
 * known) when more than one is open, falling back to any ready tab and then
 * `tabs[0]`.
 */
export function pickProjectionLabTab(tabs, focusedWindowId) {
  if (!Array.isArray(tabs) || tabs.length === 0) return undefined;
  const ready = (tab) => Boolean(tab) && tab.discarded !== true && tab.status !== "loading";
  const inFocusedWindow = (tab) => typeof focusedWindowId === "number" && tab?.windowId === focusedWindowId;
  return (
    tabs.find((tab) => tab?.active && inFocusedWindow(tab) && ready(tab)) ??
    tabs.find((tab) => tab?.active && ready(tab)) ??
    tabs.find(ready) ??
    tabs.find((tab) => tab?.active && inFocusedWindow(tab)) ??
    tabs.find((tab) => tab?.active) ??
    tabs[0]
  );
}

/** How long a tab the extension opens may take to finish loading. */
export const NEW_TAB_LOAD_TIMEOUT_MS = 30_000;

// A new tab can report "complete" for its initial about:blank document before
// it navigates. A tab whose URL the extension may not read (no host
// permission) has no url and counts as loaded; the injection then reports
// the missing permission itself.
const isLoaded = (tab) => tab?.status === "complete" && tab.url !== "about:blank";

/**
 * Resolves once the tab finishes loading its page, and rejects when the tab
 * closes first or timeoutMs passes. A script injected into a new tab before
 * then runs in the blank document and is discarded when the page loads.
 * `tabs` is the browser.tabs API, passed in so tests can supply a fake.
 */
export function waitForTabLoad(tabs, tabId, timeoutMs) {
  return new Promise((resolve, reject) => {
    let timer;
    const finish = (settle, value) => {
      clearTimeout(timer);
      tabs.onUpdated.removeListener(onUpdated);
      tabs.onRemoved.removeListener(onRemoved);
      settle(value);
    };
    function onUpdated(id, _changeInfo, tab) {
      if (id === tabId && isLoaded(tab)) finish(resolve);
    }
    function onRemoved(id) {
      if (id === tabId) finish(reject, new Error("ProjectionLab tab was closed before it finished loading."));
    }
    tabs.onUpdated.addListener(onUpdated);
    tabs.onRemoved.addListener(onRemoved);
    timer = setTimeout(() => finish(reject, new Error(`ProjectionLab tab did not finish loading within ${timeoutMs / 1000} seconds.`)), timeoutMs);
    // The page may have finished loading before the listeners were added.
    tabs.get(tabId).then((tab) => { if (isLoaded(tab)) finish(resolve); }, () => {});
  });
}

/**
 * The options-page line about the connected server's minimum extension requirement,
 * or "" when the extension is current or minExtensionVersion is missing/unparsable.
 */
export function updateLineForVersions(extensionVersion, minExtensionVersion) {
  const cmp = compareVersions(extensionVersion, minExtensionVersion);
  if (cmp === -1) {
    return `This extension is version ${extensionVersion}, older than the server's minimum required version (${minExtensionVersion}). Check your browser's extensions page for updates.`;
  }
  return "";
}
