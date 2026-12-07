# How the ProjectionLab MCP Works

Here is a breakdown of exactly how the ProjectionLab Model Context Protocol (MCP) server works, from the underlying problem it solves to the step-by-step data flow.

## 1. The Core Problem It Solves

ProjectionLab exposes its supported automation surface through a JavaScript object (`window.projectionlabPluginAPI`) inside the logged-in browser tab rather than through a public REST API or webhook endpoint.

Because an MCP host runs outside that page, it cannot directly call a JavaScript object inside the browser. This MCP server bridges that gap.

## 2. The Architecture

The server speaks the Model Context Protocol (MCP) over `stdio` to its host and exposes tools (`projectionlab_update_account`, `projectionlab_export_data`, …), resources, and prompts. Everything above the browser transport depends only on the `Bridge` interface (`src/bridge.ts`), which `ExtensionBridge` implements.

The server opens a WebSocket listener on `127.0.0.1:<PL_WS_PORT>`. A browser-side **executor** (either the packaged browser extension or a pasted bootstrap snippet) connects *out* to it, receives command frames, calls `window.projectionlabPluginAPI` in the real, already-logged-in ProjectionLab tab, and returns results. No second browser, no second login.

### The wire protocol

`src/types/wire.ts` is the contract shared by the server and every executor:

- The executor connects and sends a `hello` frame with a shared token, the protocol version, and an `instanceId` (a stable id for the installation: the extension persists one UUID, the snippet generates one per page load). The server validates the `Origin` header (extension or app origin only), checks the token, and replies `helloAck`, or closes with code `4001` (auth), `4002` (version), `4003` (a takeover replaced this executor), or `4004` (busy: another executor holds the connection, retry later). The server keeps one active executor and the incumbent keeps it: a second authenticated executor is refused with `4004`, retries on a slow schedule, and connects by itself when the active one goes away. It takes over only by sending `takeover: true` in the hello (the extension does that when the user presses Save on its options page) or by repeating the incumbent's `instanceId`, which lets an executor replace its own stale socket. Several server instances (one per host session) can share the port the same way: one holds it and the others retry the bind. A waiting instance with an operation to run connects to the port and sends a `yield` frame carrying the token instead of a `hello`; the holder finishes its queued operations, releases the port, closes its executor with `1012` (an ordinary close, so the executor reconnects within seconds rather than standing by), and closes the yield socket with `4005`. The waiting instance binds the port at once and waits for the executor to reconnect. When several instances wait, the one that loses the bind asks the new holder in turn. A yield from a socket with an `Origin` header is refused, since only another server sends one. The `helloAck` carries the server's release version in `serverVersion` so the extension can show a mismatch line; executors that ignore the field are unaffected, and servers older than the field simply omit it.
- Requests are `{ id, method, params }`; responses are `{ id, ok, result | error }`. Methods map directly to Plugin API calls plus `describeApi`, `waitForApi`, and `apiVersion` (the page's `projectionlabPluginAPI.version`, or `null` when it has none). An executor whose `hello` lists the `storeReads` feature serves `readStores`, `openScreen`, and `startMonteCarlo` (plus `selectPlan` when `hello` lists `selectPlan`) via `src/storeReader.js`, shared by the extension and the snippet: it checks the API key with `validateApiKey`, then reads plain property paths inside a bundled store and root allowlist in one synchronous page turn (scrubbing secrets and enforcing the premium gate in the page), opens an allowlisted screen through the app's router (never while a dialog is open), switches the active plan through the Pinia plan store (never while a dialog, Compare, or What If is open), or presses the screen's Run button. `src/appResults.ts` interprets those store values on the server and never computes a figure; for older extensions that list `appResults` without `storeReads`, it falls back to the legacy app methods (`appState`, `openScreen`, `getProjection`, `startMonteCarlo`, `getMonteCarlo`) served by `src/appResultsPage.js`. The server does the waiting: it polls via `readStores` (or `appState`) as separate operations until the projection revision is past the one a write reported and has been quiet for 1.5 seconds, so a hidden tab's throttled timers cannot stretch the wait. `readStores`, `selectPlan`, and the app methods change no plan input and count as reads for the edits switch; pressing Run lets ProjectionLab reset the plan's stored chart metric when it is not one of the plan's metrics, as a press by the user does. Each write checks Compare, What If, and current revisions through `src/appResults.ts` in the same operation, just before writing, refuses with `APP_BUSY` while Compare or What If is on, and returns the revisions it read; a page whose stores cannot be read lets the write go ahead without them.
- Writes are checked against the Plugin API contract three times. Each write tool reads the contract before it previews or snapshots anything and refuses a write the contract does not support (`WRITE_NOT_SUPPORTED`). The bridge reads it again in the same operation as the write and refuses a page that is not ProjectionLab 5 (`UNSUPPORTED_API_VERSION`); a plan write also refuses when the export it re-reads for its conflict check is not a ProjectionLab 5 export. An executor whose `hello` lists the `expectApiVersion` feature also gets that version on the write request as `expectApiVersion`, and calls the Plugin API only if the page still reports exactly that version, answering `CONTRACT_CHANGED` otherwise; the check and the call run in the same page turn, so a tab reloaded onto another ProjectionLab version in between is never written to. Every executor gets the write only on the socket the version was read from, so a browser that takes the connection over in between is not written to either.
- A ~20 s `ping`/`pong` heartbeat keeps the connection healthy (and keeps a Manifest V3 service worker from being suspended).

### The browser extension

Manifest V3, in `extension/`. A background service worker owns the WebSocket, reconnects with exponential backoff, and uses an `alarms` wake after suspension. An authentication refusal (bad token or protocol mismatch) blocks reconnecting; the block is stored in `storage.session` so the alarm-driven worker restarts honor it, and saving the options page clears it (Save also asks the server for a takeover, making this browser the active one even when no field was edited). A takeover (4003) or a busy refusal (4004) does not block: the extension shows "Standing by", retries at least 30 seconds apart, and connects on its own once the active browser disconnects. For each request it locates a ProjectionLab tab (opening one in the background when configured to do so) and uses `scripting.executeScript` to run the operation directly in the page's **MAIN world**, where `window.projectionlabPluginAPI` is visible. The structured result returns through the scripting API without a content-script relay. Chrome/Edge/Brave use the service-worker manifest; Firefox 140 or newer uses an event-page manifest with MAIN-world scripting support.

### The bootstrap snippet

`src/bootstrap.ts` generates a self-contained snippet (returned by the `projectionlab_get_bootstrap` tool) that plays the same executor role from the page's console, with the same protocol and methods. It's the zero-install path and a handy debugging harness, but it lives only until the tab reloads, and it can only read: it has no plan-edits switch.

## 3. Step-by-Step Execution Lifecycle

### A. Initialization

The server starts listening immediately. Tool calls made before an executor connects return an actionable `EXTENSION_NOT_CONNECTED` error. Once the extension (or snippet) connects and authenticates, requests flow.

### B. Read Operations (`export_data`, `get_plan`, `get_summary`, …)

1. The MCP tool validates input with Zod.
2. The bridge sends an `exportData({ key })` request over the WebSocket to the executor, which calls it in the browser context.
3. The browser serializes your financial state to JSON and returns it.
4. The server selects or summarizes the requested data, redacts secrets where appropriate, and returns it to the MCP host. Results above the inline size limit are written to a protected local export file and returned as a file pointer. A short-lived export cache avoids re-serializing the complete state on every read; every write invalidates it.

### C. Write Operations & Safety Flow (`update_*`, `add_plan_event`, `remove_plan_event`, `restore_*`, `clone_plan`, `delete_plan`)

The Plugin API provides a targeted `updateAccount` operation for Current Finances and whole-area restore operations (`restorePlans` and the others) for everything else. Plan edits, including `clone_plan`, are built as a complete new plans array and written with `restorePlans`. The server builds safe patches on top of those primitives and enforces a multi-layered safety net:

1. **Dry-Run by Default:** without `confirm: true`, the tool returns a structured diff preview instead of mutating anything.
2. **Fresh State:** the tool requests an uncached export and validates the requested change against the current data.
3. **Auto-Snapshotting:** on `confirm: true`, the tool passes the affected current section to `SnapshotManager`, which writes a restore-safe local JSON snapshot with an ID and timestamp.
4. **Conflict Check:** because `restorePlans` replaces every plan, a plan write re-reads the plans just before writing and refuses with `PLAN_CONFLICT` if any plan was added, removed, or saved in ProjectionLab since the tool read them (`restorePlansIfUnchanged` in `src/extensionBridge.ts`). The re-read and the write run as one operation on the bridge, so a port hand-over to another server instance cannot fall between them: of two instances writing plans at once, one write lands and the other is refused. `projectionlab_update_plan_section` also accepts the dry run's `planVersion` as `expectedPlanVersion` and refuses if the plan was saved after the preview.
5. **Execution:** only then does the bridge call `updateAccount()` or the appropriate `restore*()` method.
6. **Verification:** the tool performs a fresh re-read and checks, by value, that every field the write sent is stored, so the key order ProjectionLab saves in and the defaults it fills in do not hide a change that landed. A failed check reports `verified: false` and names each path in `verificationIssues` with a reason of `absent`, `shape`, or `value`; the snapshot stays on disk for recovery.

### D. Rollbacks & Recovery

`projectionlab_rollback` reads a saved snapshot and pipes it back through the matching `restore_*` method, reverting the tab's state. A pre-rollback snapshot is also saved.

## 4. Security

- The Plugin API key is read only from the MCP host's `env` block, `~/.projectionlab-mcp/.env`, or a development `.env` (gitignored). It is never logged. It stays in the server process and is passed to the page only as an argument to Plugin API calls; the extension does not persist it.
- The WebSocket binds to `127.0.0.1` only, accepts only the ProjectionLab app and browser-extension origins, and requires a shared token (`PL_WS_TOKEN`, or auto-generated at `~/.projectionlab-mcp/ws-token` with owner-only permissions), so neither other local processes nor arbitrary web pages can drive your data. Native clients without an `Origin` header still need the token.
- Snapshots scrub the literal Plugin API key while preserving restore data. Exports, plan reads, and the `plan-data` resource additionally redact secret-named fields before they are returned or written to disk.
- Writes are off unless the extension's **Enable agent plan edits** switch is on (options page, off by default). The switch is enforced in the browser, where an agent with access to the computer's files cannot change it: the extension refuses every wire method other than `exportData`, `getAccounts`, `validateApiKey`, `describeApi`, `waitForApi`, `apiVersion`, `readStores`, `selectPlan`, and the app methods (`appState`, `openScreen`, `getProjection`, `startMonteCarlo`, `getMonteCarlo`) while it is off, reading the switch from extension storage for each request. The extension also reports the switch to the server (`allowEdits` in its hello, then a `settings` frame on every change), and the server refuses mutation tools before they read, snapshot, or write plan data unless the connected executor reports it on. An executor that does not report it, such as the bootstrap snippet, can only read.
- The published npm package ships only `dist/`, the agent skill, and docs (the `files` allowlist in `package.json`), so source and `.env` files are never distributed.
