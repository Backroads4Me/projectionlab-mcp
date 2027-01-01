# AGENTS.md

Guidance for AI agents and contributors working in this repository.

## What this is

A local **stdio MCP server** (TypeScript, ESM) that bridges an MCP host to the
ProjectionLab **Plugin API** (`window.projectionlabPluginAPI`). ProjectionLab has
no REST API, so the server opens a localhost WebSocket that a browser-side
executor (the extension in `extension/`, or a pasted bootstrap snippet) connects
to and drives the browser-side API in the user's logged-in tab. See
`HOW-IT-WORKS.md` for the architecture.

## Setup, build, run

```bash
npm install
cp .env.example .env              # set PL_API_KEY
npm run build                     # tsc -> dist/
npm run dev                       # run from source (tsx) for local iteration
npm test                          # build, then node --test over test/*.test.mjs
```

The extension has its own package; check it from `extension/`:

```bash
cd extension
npm ci
npm run check                     # syntax checks + node --test over test/*.test.mjs
npm run build                     # esbuild -> dist/chromium, dist/firefox
```

The browser side connects via the extension (see `extension/README.md`) or the
`projectionlab_get_bootstrap` snippet. Validate changes with `npm run build`
(zero errors), `npm test`, the extension checks above when `extension/`
changed, and, when a browser is connected, `projectionlab_check_connection`.
CI (`.github/workflows/ci.yml`) runs both the server and the extension
checks on Node 22 for every pull request and push to `main`.

## Layout

- `src/index.ts`: server bootstrap; registers all tools, resources, prompts.
- `src/version.ts`: the release version, read from the root `package.json`.
- `src/config.ts`: env parsing; the single source of config (`config.*`).
  Precedence: host env, then `~/.projectionlab-mcp/.env`, then the package-root `.env`.
- `src/bridge.ts`: the `Bridge` interface all consumers type against.
- `src/extensionBridge.ts`: WebSocket relay to the browser executor.
- `src/bootstrap.ts`: generates the Tier-0 console snippet.
- `src/storeReader.js`: the self-contained page function behind `readStores`,
  `openScreen`, `startMonteCarlo`, and `selectPlan`, shared by the extension and
  the snippet. Plain JavaScript (`allowJs`) so the extension's background script
  and its node tests import it directly; keep it self-contained, since both
  executors copy only the function. Enforces a bundled store and root
  allowlist, drops secret-named keys, scrubs `PL_API_KEY`, and enforces the
  premium gate in the page.
- `src/appResults.ts`: interprets ProjectionLab's Pinia stores on the server,
  reading via `readStores` when the executor lists `storeReads` and falling
  back to the legacy methods (`appState`, `getProjection`, `getMonteCarlo`)
  for older executors.
- `src/appResultsPage.js`: the frozen page function behind the legacy app
  methods (`appState`, `getProjection`, `getMonteCarlo`, plus `openScreen` and
  `startMonteCarlo` for older servers), retained in the extension for
  compatibility with 1.5.x servers.
- `src/appBusy.ts`: the `APP_BUSY` error for writes during Compare and What If.
- `src/types/wire.ts`: the wire protocol contract (server ⇄ executor).
- `src/layout.ts`: the Plugin API contract the server supports (2, on
  ProjectionLab 5) and the export layout it reads, with the checks that
  refuse any other contract.
- `src/errors.ts`: the `ErrorCode` list, `ProjectionLabError`, and
  `errorResult`, which turns any error into a tool error result with
  `PL_API_KEY` scrubbed.
- `src/json.ts`: `toJson`, compact unless `PL_PRETTY_JSON` is set.
- `src/instructions.ts`: server instructions sent at initialize, and the
  loader for the agent guide.
- `src/plans.ts`: plan, section, and event lookup helpers shared by the tools.
- `src/planSettings.ts`: the plan settings (`variables`, `montecarlo`,
  `withdrawalStrategy`) that `get_plan_settings` and the reports read and
  `update_plan_settings` changes.
- `src/planAudit.ts`: deterministic checks for common ProjectionLab modeling
  pitfalls behind `projectionlab_audit_plan`; it reads stored fields and runs
  no projection.
- `src/projectionSummary.ts`: deterministic rollups, shortfall extremes and
  milestone-bounded phases for `get_projection`. These are arithmetic over
  ProjectionLab's returned yearly rows, scoped to the returned year window,
  not an independent projection.
- `src/projectionTable.ts`: the compact yearly table behind `get_projection`'s
  `format: "table"`, redacted by field name before names become headers.
- `src/settledProjection.ts`: waits for ProjectionLab to finish a projection
  run and reads it, for `get_projection` and `src/writeEffects.ts`.
- `src/writeEffects.ts`: the `includeEffects` comparison of ProjectionLab's
  projection before and after a confirmed write. It never fails the write.
- `src/outsideChanges.ts`: the `outsideChanges` a confirmed write reports, which
  are plan edits made by someone else since this server's last write or first
  read. `ExtensionBridge` keeps the plans it compares against.
- `src/clonePlan.ts`: builds and verifies the plan copy for `clone_plan`.
- `src/deletePlan.ts`: selects the plan for `delete_plan` by exact plan ID
  only, refuses the plan open in the page and the workspace baseline, removes
  it, and verifies the removal.
- `src/currentFinances.ts`: ProjectionLab 5 Current Finances account records
  (`account`, `debt`, `real-asset`), their lookups, and their shape checks.
- `src/realEstate.ts`: the labeled real-asset block (value, secured debts,
  and equity as arithmetic on stored fields) added to `get_current_finances`
  and the summary.
- `src/editAccess.ts`: the write gate every mutating tool calls first, and its
  `READ_ONLY_MODE` errors.
- `src/versionCompare.ts`: numeric `major.minor.patch` comparison; `null` for
  anything unparsable, which callers treat as "say nothing".
- `src/updateCheck.ts`: the one npm-registry lookup per server process
  (`PL_UPDATE_CHECK`), with the remembered latest version.
- `src/versionNotices.ts`: the plain-language update notices carried by
  `projectionlab_check_connection`.
- `src/summary.ts`: the Current Finances summary shared by `get_summary` and
  `projectionlab://summary`.
- `src/changeSummary.ts`: the plain-language `summary` every write tool
  returns in its dry run and confirmed result, built from redacted values, and
  the wording `projectionlab_list_changes` gives each recorded change.
- `src/diff.ts`: the field-level diff behind `projectionlab_diff`, of the
  same data at two points in time or of two plans, within an output budget.
- `src/settingsReport.ts`: the markdown plan settings report, one plan or two
  side by side, behind `get_settings_report`.
- `src/planReport.ts`: the "Plan Inputs and Assumptions" document, one
  plan's inputs and settings to keep, print or share, behind
  `get_plan_report`.
- `src/printHtml.ts`: the print-ready HTML page made from a markdown report.
- `src/reportCopy.ts`: saves a report's print-ready page owner-only under
  `~/.projectionlab-mcp/reports/` with 30-day retention and words the path
  and `file://` link note, for `get_plan_report` and `get_settings_report`.
- `src/retention.ts`: deletes a folder's files of one extension older than a
  number of days, for the exports and reports folders.
- `src/settingsReportLayout.ts`: the report's topics, tiers, descriptive row
  names and "in effect" conditions, in reading order.
- `src/planVersion.ts`: plan version tokens and the `PLAN_CONFLICT` checks.
- `src/pathPatch.ts`: path-addressed value listing and patching for updates.
- `src/redact.ts`: secret scrubbing for anything persisted or exported.
- `src/logger.ts`: structured stderr logger, scrubbing `PL_API_KEY` from all output.
- `src/largeOutput.ts`: writes oversized tool outputs to `~/.projectionlab-mcp/exports/` with 30-day retention.
- `src/dataModel.ts`: ProjectionLab data model annotations and validation.
- `src/appMap.ts`: the ProjectionLab 5 app map (screens, click paths, routes,
  evidence tags) and the field-to-screen lookup behind `projectionlab://app-map`
  and `projectionlab_find_in_app`.
- `src/linkedFields.ts`: the plan event fields ProjectionLab 5 copies from a
  linked Current Finances item, which plan writes refuse to change.
- `src/eventFields.ts`: event write rules shared by `update_plan_event` and
  `add_plan_event`: the fields a type may add when absent (a health-care
  expense's ACA fields, a `401k` or `ira` account's `rothConversions`, a
  milestone's `relocation`), the refusals for values ProjectionLab cannot model
  (ACA ranges, life expectancy timings, conversion schedules, locations), and the bond-share note on account
  growth changes.
- `src/planEventTemplates.ts`: the income and expense type templates, taken
  from ProjectionLab 5's type registries, that `add_plan_event` builds from.
- `src/snapshot.ts`: pre-write snapshots + retention.
- `src/secureFs.ts`: owner-only directory and file writes.
- `src/tools/*`: one file per tool or closely related group (`restore.ts`,
  `snapshots.ts`, `projection.ts` for the three results tools); each exports
  a `register…Tool(s)(server, …)`.
- `src/tools/auditPlan.ts`: the `projectionlab_audit_plan` read-only wrapper
  around `planAudit`.
- `src/tools/updateAccountBalances.ts`: the batched Current Finances balance
  update with one snapshot and a net-worth delta.
- `src/tools/readExportSlice.ts`: reads character or JSON-path slices of the
  export files that large tool results spill under the exports folder.
- `src/resources/*`: MCP resources (`app-map`, `data-model`, `guide`, `knowledge`, `plan-data`, `summary`).
- `src/prompts/index.ts`: analysis prompt templates.
- `skills/projectionlab/SKILL.md`: the agent guide for *users* of the server,
  shipped in the package and served as `projectionlab://guide`. Keep it in
  step with tool names and behavior. This file (`AGENTS.md`) is for
  contributors.
- `extension/`: the Manifest V3 browser extension (its own package).
- `test/`: server test suites (`node --test`, with a fake executor).
- `.github/workflows/`: CI, npm publish, and extension release.

## Conventions
- **ESM + NodeNext**: local imports use the `.js` extension even from `.ts`.
- **Tools**: register with `server.registerTool`, validate inputs with `zod`,
  serialize output with `toJson` (respects `PL_PRETTY_JSON`), and return errors
  via `errorResult(err)` / throw `ProjectionLabError`.
- **Annotations**: set `readOnlyHint`/`destructiveHint` honestly on every tool.
- **Logging**: all server logging uses `log.*` from `src/logger.ts`, which scrubs
  `PL_API_KEY` from every line and writes to stderr (stdout is strictly for stdio
  MCP JSON-RPC). Direct `console.*` calls are forbidden outside `logger.ts` and
  `bootstrap.ts` (enforced by `test/no-console.test.mjs`).
- **No new deps** without good reason; keep the runtime footprint small.

## Safety model (do not weaken)

- Writes (`update_*`, `add_plan_event`, `remove_plan_event`, `restore_*`,
  `clone_plan`, `delete_plan`) are **dry-run by default**;
  execute only with `confirm: true`.
- Every confirmed mutation **auto-snapshots** the affected section first
  (`SnapshotManager.create`) so `projectionlab_rollback` can undo it.
- Plan writes replace the whole plans array, so each confirmed plan write
  re-reads the plans and refuses with `PLAN_CONFLICT` if any changed since the
  tool read them (`Bridge.restorePlansIfUnchanged`, plus `expectedPlanVersion`
  on `update_plan_section`). The re-read and the write are one entry on the
  bridge's operation chain, so neither a port hand-over to another server
  instance nor another operation can run between them; never split them into
  separate bridge calls. A plan saved in ProjectionLab meanwhile is never
  overwritten.
- Writes refuse payloads carrying the redaction sentinel (`[REDACTED]`) under
  sensitive field names, preventing accidental overwrite with redacted reads.
- `update_plan_section` validates the shape of `sectionData` against the
  section's expected schema before applying changes.
- Writes are disabled unless the extension's "Enable agent plan edits" switch
  is on; no environment variable enables them. The extension refuses every
  non-read wire method in the browser while the switch is off
  (`editRefusal` in `extension/src/wire.js`, checked in `background.js`
  before the tab runs anything). On the server, every mutating tool calls
  `requireEditsEnabled` (`src/editAccess.ts`) first, so a dry run is refused
  before any read, preview, or snapshot, and `ExtensionBridge.request` sends
  no write to an executor whose hello or latest `settings` frame did not
  report `allowEdits: true`. The bootstrap snippet has no switch and only
  reads. `READ_METHODS` in `src/types/wire.ts` and `extension/src/wire.js`
  must list the same methods; any method missing from them counts as a write.
- Writes are refused with `APP_BUSY` while ProjectionLab is in Compare or
  What If mode: `requireEditsEnabled` checks before the dry run, and each
  bridge write reads Compare, What If, and current revisions through
  `src/appResults.ts` (`readStores`, or `appState` on older executors) in the
  same chain entry, just before the write. The check fails open when the
  page's stores cannot be read.
- `readStores` responses pass through `redactSecrets(result, { byName: true })`
  in `ExtensionBridge` before any interpreter sees them, complementing the
  in-page secret-name drop and API-key scrub in `src/storeReader.js`.
- The results tools read only what ProjectionLab computed and never run an
  independent projection. Their rollups, phases and net-worth arithmetic are
  sums or differences over the projection rows ProjectionLab returned, scoped
  to the returned year window.
- Only one browser executor connects at a time; competing connections are
  answered with `BUSY` and stand by without disrupting the active session.
- **Never** print, log, or persist `PL_API_KEY`. Anything written to disk
  (snapshots) or returned as plan data goes through the redaction helpers in
  `src/redact.ts` first: snapshots store the literal key as the restorable
  `SNAPSHOT_KEY_PLACEHOLDER` (put back on every read, so rollback stays
  exact); exports, plan reads (`get_plan`, `get_plan_section`, and similar),
  and resources are scrubbed by name (`byName: true`) as well as by value.

## After changing code

The host keeps compiled `dist/` in memory. Rebuild and restart the MCP host:

```bash
npm run build   # then restart Claude Code / your MCP host
```

## Releasing

The server release version is in root `package.json`. The extension release
version is in `extension/package.json`. The server enforces a minimum required
extension version (`MIN_EXTENSION_VERSION` in `src/types/wire.ts`) rather than
requiring lockstep version parity, allowing the server to release independently
without forcing extension updates. Compatibility on the wire is governed by
`PROTOCOL_VERSION` (`src/types/wire.ts`).

Publishing is gated to CI on a GitHub Release, and the two release
independently, each under its own tag. A server release is tagged `v` followed
by the root `package.json` version: `.github/workflows/publish.yml` publishes
it to npm with provenance. An extension release is tagged `extension-v`
followed by the `extension/package.json` version:
`.github/workflows/extension-release.yml` attaches the extension zips to it.
Each workflow skips the other's tags and fails when its own tag does not match
its version. Do not publish, tag, or bump the
version as part of routine work. That's an explicit, human-initiated step.
