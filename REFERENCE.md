# Technical reference

For developers and advanced users. Everyday use needs none of it; the
[README](README.md) covers setup.

## How it works

ProjectionLab has no REST API, so the server reaches its browser-side `window.projectionlabPluginAPI` over a localhost WebSocket that a browser-side executor connects out to: the **extension** for normal use, or a pasted **bootstrap snippet** for a zero-install test. See **[HOW-IT-WORKS.md](HOW-IT-WORKS.md)** for the full architecture: the bridge design, wire protocol, extension internals, and safety model.

## Adding the server to your MCP host

The server is a standard stdio MCP server started with `npx -y projectionlab-mcp`. Put the key in `~/.projectionlab-mcp/.env` (see [Configuration](#configuration)) so no host config holds a secret. The server registers 35 tools, so enable deferred, lazy, or on-demand tool loading on hosts that offer that setting.

**Claude Code:**
```bash
claude mcp add --scope user projectionlab -- npx -y projectionlab-mcp
```

**Claude Desktop** (`claude_desktop_config.json`) and other hosts that use the `mcpServers` JSON format:
```json
{
  "mcpServers": {
    "projectionlab": {
      "command": "npx",
      "args": ["-y", "projectionlab-mcp"]
    }
  }
}
```

**Hermes Agent** (`config.yaml` of the profile):
```yaml
mcp_servers:
  projectionlab:
    command: npx
    args: ["-y", "projectionlab-mcp"]
    enabled: true
```

Only one server instance holds the WebSocket port at a time, and the browser connects to that one. Hosts that start a server per session or window (Claude Desktop keeps one running for every open session) can have several on the same port. The instance in use takes the port: when a waiting instance gets a tool call, it asks the holder to hand over, the holder finishes the operations it has already queued and releases the port, and the browser reconnects to the new holder within a few seconds. Two agents working at once trade the connection back and forth, with that delay on each switch. A waiting instance also takes the port within a few seconds of the holder exiting. Holders older than this mechanism cannot hand over; `projectionlab_check_connection` says so, and closing that session or quitting its host frees the port. It also says when the port is held by a program that is not projectionlab-mcp, in which case set `PL_WS_PORT` to a free port and enter the same port on the extension's options page.

## Agent instructions

The server carries its own instructions for the agents that use it, so no per-host prompt setup is needed:

- **Server instructions**, sent in the MCP initialize result. Hosts that surface them give the model the core rules: check the connection first, the read-only/dry-run/confirm workflow, privacy.
- **The `projectionlab://guide` resource**, the full agent guide: setup walkthrough for each failed connection check, which tool answers which question, the change workflow, and privacy rules. `projectionlab_check_connection` points agents to it.
- **The `projectionlab` skill** at [`skills/projectionlab/SKILL.md`](skills/projectionlab/SKILL.md), the same guide in the Agent Skills format, for hosts that load skills (copy the folder into the host's skills directory).

## Building from source

```bash
git clone https://github.com/Backroads4Me/projectionlab-mcp.git
cd projectionlab-mcp
npm install
npm run build
cd extension && npm install && npm run build && cd ..
```

Save the Plugin API key as `PL_API_KEY=...` in `~/.projectionlab-mcp/.env`
(see [Manual setup](MANUAL-SETUP.md) for where to find it). Register
`node /absolute/path/to/projectionlab-mcp/dist/index.js` with your MCP host
instead of `npx -y projectionlab-mcp`, and restart the host; on first start the
server creates the token at `~/.projectionlab-mcp/ws-token`. Load the built
extension from `extension/dist/chromium` or `extension/dist/firefox`, enter
port `8788` and that token on its options page, then run
`projectionlab_check_connection`.

## Configuration

Each setting is read from the first of these that sets it:

1. The `env` block of the server entry in the MCP host's config.
2. `~/.projectionlab-mcp/.env`, shared by every MCP host on the machine.
3. `.env` at the package root, for a development checkout (copy `.env.example`).

The server starts without `PL_API_KEY` so it can tell the agent what is missing; tools that need the key return `API_KEY_MISSING` until it is set.

## Environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `PL_API_KEY` | Yes | - | ProjectionLab Plugin API key; tools that reach the plan fail until it is set |
| `PL_WS_PORT` | No | `8788` | Localhost WebSocket port |
| `PL_WS_TOKEN` | No | auto-generated | Shared auth token; if unset, generated and saved to `~/.projectionlab-mcp/ws-token` |
| `PL_APP_URL` | No | `https://app.projectionlab.com` | An extra page origin allowed to connect the bootstrap snippet. `https://app.projectionlab.com` and `https://ea.projectionlab.com` are always allowed. The extension does not read it. |
| `PL_API_READY_TIMEOUT_MS` | No | `30000` | Timeout waiting for Plugin API to attach |
| `PL_EXPORT_CACHE_MS` | No | `90000` | How long a full export may be served from cache (writes always invalidate) |
| `PL_PRETTY_JSON` | No | `false` | Pretty-print JSON output (uses ~25–40% more tokens) |
| `PL_SNAPSHOT_DIR` | No | `~/.projectionlab-mcp/snapshots` | Directory for pre-mutation snapshots |
| `PL_UPDATE_CHECK` | No | `true` | One request to `registry.npmjs.org` per start to read the latest release number; off only when this is exactly `false` |
| `LOG_LEVEL` | No | `info` | Log verbosity (`debug`, `info`, `warn`, `error`) |

## Available tools

| Tool | Description | Mutates |
|---|---|---|
| `projectionlab_check_connection` | Verify browser + API connectivity; the result also carries `versions` (server, executor, latest npm release) and `notices` (plain-language update messages) | No |
| `projectionlab_get_bootstrap` | Return a console snippet to connect a ProjectionLab tab | No |
| `projectionlab_describe_plugin_api` | Describe the available Plugin API surface | No |
| `projectionlab_describe_schema` | Describe the data schema (plan names, account IDs) | No |
| `projectionlab_export_data` | Export full plan state as JSON | No |
| `projectionlab_get_summary` | Inventory Current Finances balances and current net worth (not projected outcomes) | No |
| `projectionlab_get_plan` | Retrieve a single plan | No |
| `projectionlab_get_plan_section` | Retrieve a plan section; supports event/path filters and typed field-path listing | No |
| `projectionlab_get_plan_settings` | List discrete plan settings as path-addressable values | No |
| `projectionlab_get_settings_report` | Render one plan's settings, or two plans' side by side with a Differs column, as a readable markdown report, and save a print-ready HTML copy under `~/.projectionlab-mcp/reports/` (kept 30 days) | No |
| `projectionlab_get_plan_report` | Render one plan's inputs and settings as "Plan Inputs and Assumptions", a markdown document to keep, print, or share (for example with a financial advisor), and save a print-ready HTML copy under `~/.projectionlab-mcp/reports/` (kept 30 days); holds no projections | No |
| `projectionlab_get_current_finances` | Get Current Finances or list typed paths for one account | No |
| `projectionlab_audit_plan` | Check one plan's stored fields for common modeling mistakes and return findings with a severity, location and explanation; runs no projection | No |
| `projectionlab_read_export_slice` | Read a character range of an export file that a large tool result was saved to under `~/.projectionlab-mcp/exports/`, or of one JSON path in it (`jsonPath`); needs no local file access or browser connection | No |
| `projectionlab_get_projection` | Read ProjectionLab's own projection of the plan open in the app (outcome, retirement and end-of-plan net worth, a yearly table, milestones, and the Compare reference's projection); `fields` adds yearly values: a category total (`taxes`), one category's line items (`expenses.health-care`, or `category.*` for all), or a dotted row path. `netWorth.*` gives every account, asset and debt balance by year, with debts negative. `format: "table"` returns one header and one list of values per year, and `omitMilestones` drops the milestone list. Opens the plan overview if needed and waits for a settled run. Pass a write's `projection` as `afterProjection` | No plan data; may change the screen |
| `projectionlab_select_plan` | Switch the active plan open in ProjectionLab (by ID, name, or unique substring) | No plan data; changes the active plan in the tab and resets unsaved in-session Chance of Success results. Works with plan edits off, with no confirm step |
| `projectionlab_run_chance_of_success` | Start a run on ProjectionLab's Chance of Success screen, or report the one ProjectionLab starts itself as the screen opens, and return once it has started, with the new run's `runRevision` | No plan input; replaces the previous run's results, and ProjectionLab may reset the stored chart metric. Works with plan edits off, with no confirm step |
| `projectionlab_get_chance_of_success` | Read ProjectionLab's latest Chance of Success run: progress, the chance of success, outcome counts, percentile bands, milestones and run settings. Pass a write's `chanceOfSuccessRunRevision` as `afterRunRevision`, or a started run's `runRevision` as `runRevision` (not both); an older run comes back `stale: true` with a `staleReason` | No |
| `projectionlab_find_in_app` | Find where a screen, setting, field label, data path or older ProjectionLab name is in the ProjectionLab 5 app; needs no browser connection | No |
| `projectionlab_update_account` | Patch one Current Finances account by top-level fields or nested dot paths | Yes |
| `projectionlab_update_account_balances` | Update the balance, cost basis, value or purchase price of up to 100 Current Finances accounts, debts and real assets in one batch, matched by exact ID or unique name; one snapshot covers the batch, and the result includes the net worth change (dry-run by default) | Yes |
| `projectionlab_update_plan_event` | Patch one event by top-level fields or nested dot paths | Yes |
| `projectionlab_add_plan_event` | Add one income or expense item built from ProjectionLab's defaults for its type, or one custom milestone, which may carry a relocation | Yes |
| `projectionlab_remove_plan_event` | Remove one income or expense item or custom milestone; refuses built-in milestones and generated, locked, debt-payment and referenced items | Yes |
| `projectionlab_update_plan_settings` | Patch existing assumptions, Monte Carlo, or withdrawal settings by path | Yes |
| `projectionlab_update_plan_section` | Replace a whole section of a plan (dry-run by default) | Yes |
| `projectionlab_clone_plan` | Copy a plan to a new, named plan for what-if scenarios | Yes |
| `projectionlab_delete_plan` | Delete a plan by exact ID; refuses the last remaining plan, the plan open on the page and the workspace baseline (dry-run by default) | Yes |
| `projectionlab_list_snapshots` | List saved pre-mutation snapshots | No |
| `projectionlab_list_changes` | List the confirmed writes since this server process started, oldest first, each with its plain-language change and the `projectionlab_rollback` call that undoes it; read from the shared snapshot folder, so another MCP host's writes in that window are listed too (`since` sets another window) | No |
| `projectionlab_diff` | Field-level changes between a snapshot and another snapshot or the live data, or between two plans (`planA` and `planB`) | No |
| `projectionlab_restore_current_finances` | Replace Current Finances with the supplied data | Yes |
| `projectionlab_restore_plans` | Replace all plans with the supplied array; an empty array is refused | Yes |
| `projectionlab_restore_settings` | Replace Settings with the supplied data | Yes |
| `projectionlab_rollback` | Roll back to a previous snapshot | Yes |

The three results tools need extension 1.5.0 or newer, or a snippet from the current `projectionlab_get_bootstrap`; `projectionlab_select_plan` needs the updated extension (`selectPlan` capability) or a current snippet; an older extension gets `EXECUTOR_OUTDATED`, and every other tool works with 1.3.0 and later. With extension 1.5.0, `fields` reads category totals and top-level row values only: a category's line items and dotted row paths come back `null`. Extensions after 1.5.0 and the current snippet read every `fields` form, because they pass ProjectionLab's results to the server, which reads them (see [How it works](HOW-IT-WORKS.md)).

## Resources

| URI | Description |
|---|---|
| `projectionlab://plan-data` | Full export of all plans, Current Finances, settings and account history (refreshed per access) |
| `projectionlab://summary` | High-level snapshot: net worth, account breakdown, plan count |
| `projectionlab://knowledge` | Curated ProjectionLab data-model + FIRE/tax reference (static) |
| `projectionlab://data-model` | Field meanings, units, and allowed values for path-addressable reads and writes, version-stamped to the ProjectionLab release it describes |
| `projectionlab://app-map` | Where things are in the ProjectionLab app: each screen's name, click path, route, contents, plan data, help articles and labelled fields (static) |
| `projectionlab://guide` | Agent guide: setup walkthrough, tool selection, change workflow, privacy rules (static) |

## Prompts

| Prompt | Purpose |
|---|---|
| `analyze-plan` | Structured analysis: cash flow, tax, risk, withdrawal, estate |
| `compare-plans` | Side-by-side comparison of two plans |
| `optimize-tax` | Roth conversion / bracket / IRMAA / gain-harvesting review |
| `plan-report` | One plan's inputs and assumptions as a document, with a print-ready copy |
| `review-assumptions` | Stress-test returns, inflation, healthcare, longevity |

## Safety model

Write operations (`update_*`, `add_plan_event`, `remove_plan_event`, `restore_*`, `clone_plan`, `delete_plan`) default to **dry-run mode**. Pass `confirm: true` to execute. Each dry run and confirmed result carries a `summary` field: the change in plain words, naming the plan and item and giving old and new values the way ProjectionLab shows them, built from the same redacted values as the JSON beside it. Before any confirmed mutation, the server automatically snapshots the affected data section to disk so you can roll back with `projectionlab_rollback`, or list the session's confirmed writes and the rollback call for each with `projectionlab_list_changes`. Writes are disabled entirely unless the browser extension's **Enable agent plan edits** switch is on (its options page; off by default, takes effect at once). The extension refuses every write in the browser while the switch is off, and the server sends no write to an executor that does not report it on, so the console bootstrap snippet and extension releases without the switch can only read. `projectionlab_check_connection` reports the current state as `writesEnabled`. Writes are also refused with `APP_BUSY` while ProjectionLab is in Compare or What If mode, checked in the dry run and again just before the write; a confirmed write's result carries `projection` and `chanceOfSuccessRunRevision`, the revisions read just before it, for the results tools.

Two more fields explain what a confirmed write did:

- `effects`, returned when `includeEffects: true` is passed to `projectionlab_update_plan_event`, `projectionlab_add_plan_event`, `projectionlab_remove_plan_event`, `projectionlab_update_plan_settings`, `projectionlab_update_account` or `projectionlab_update_account_balances`, compares ProjectionLab's projection before and after the write: the outcome, final net worth, and the years in which income, taxes, shortfall, Roth conversions, ACA subsidies or ACA MAGI moved. It lists the eight years that moved most for each figure and counts the rest. It covers the plan open in ProjectionLab and may open the plan screen. Figures that the connected extension cannot read are named in `notReadable`. When the projection cannot be read, `available` is `false` with a `reason`, and the write stands.
- `outsideChanges`, returned by confirmed writes, lists what the user or another program changed in the plans since this server's last write or first read, up to 20 fields. The write keeps those changes. `projectionlab_restore_plans` and `projectionlab_rollback` also report them, and replace them when the restored copy differs.

Every write that replaces the plans array re-reads the plans just before writing and refuses with `PLAN_CONFLICT` if any plan was added, removed, or saved in ProjectionLab since the tool read them, so an edit made in the ProjectionLab UI, or a write by another agent's server instance, is never silently overwritten. `projectionlab_update_plan_section` also returns a `planVersion` in its dry run; pass it back as `expectedPlanVersion` when confirming to refuse the write if the plan was saved after the preview.

Plan reads hide secret values: a secret-named field (`apiKey`, `token`, `password`, …) comes back as `[REDACTED]`. A write payload that still holds that sentinel under a secret-named key is refused with `INVALID_INPUT`, dry runs included, naming the offending dot paths: `sectionData` for `projectionlab_update_plan_section`, the payload of `projectionlab_restore_plans` and `projectionlab_restore_current_finances`, and a whole-object value sent to `projectionlab_update_plan_event`, `projectionlab_update_plan_settings` or `projectionlab_update_account`. Supply the real value, or change the fields beside it one at a time by path with `projectionlab_update_plan_event` or `projectionlab_update_plan_settings`, which leaves the hidden value untouched. `projectionlab_restore_settings` is the exception: a secret field left as `[REDACTED]` keeps its stored value, and a payload that leaves a stored secret out is refused.

`projectionlab_update_plan_section` also refuses `sectionData` that does not match the section's current container shape (array for milestones, `{ events: [...] }` for event sections, plain object for `variables`, `montecarlo` and `withdrawalStrategy`), so a wrong or omitted payload can never delete a section or change its type.

`projectionlab_update_plan_event`, `projectionlab_update_plan_settings` and
`projectionlab_update_account` refuse with `INVALID_INPUT` a write that sets a
field to a value outside the choices the app offers for it, and the refusal
lists those choices. `projectionlab_update_plan_section` and the `restore_*`
tools check the shape of what they write, not these choices. The
enforced fields are the ones `projectionlab://data-model` tags `observed`; a
listing carries `allowedValues` for other fields too, as a hint a write does
not enforce. The
check reaches inside a whole-object write and applies to a leaf only when the
write changes it, so a value the plan already stores outside the list rides
through while the field beside it is written.

Keys starting with `_` (other than `_meta`), such as an account event's
`_rothConversions` or `variables.bondSettings._allocation`, are switched-off
copies: ProjectionLab keeps a feature's settings under them while the feature
is off, so turning it back on restores them, and ignores them otherwise. They
say nothing about what the plan currently does. `projectionlab_get_plan`,
`projectionlab_get_plan_section`, `projectionlab_get_plan_settings`,
`projectionlab_get_current_finances` and `projectionlab_export_data` return
the data exactly as stored and add a top-level `switchedOffKeys` note
(`meaning` and `paths`, plus `totalPaths` past 100) whenever it holds such
keys. An export saved to a file carries the note in its pointer, scanned from
the whole export. Every write tool refuses with `INVALID_INPUT` a path segment
starting with `_` (other than `_meta`), and a whole-object or whole-section
value that adds, changes or removes a switched-off copy; the refusal names the
active field to change instead. A `sectionData` payload that carries the
copies back unchanged, as a read returned them, is accepted. The `restore_*`
tools and `projectionlab_rollback` write snapshots back exactly, copies
included.

A confirmed write is checked against a fresh re-read. When a requested path is
missing, holds another JSON type, or holds other contents, the result reports
`verified: false` and names each failed path in `verificationIssues` with a
reason of `absent`, `shape`, or `value`.

For a small assumptions or strategy change, first call
`projectionlab_get_plan_settings` with the plan name. It returns the current
`variables`, `montecarlo`, and `withdrawalStrategy` values as dot paths with
their JSON types. It lists only the paths the plan stores: a setting the user
never changed, such as the Roth conversion annual cap
(`variables.rothConversionStrategy.maxAnnualAmount`), can be absent.
`projectionlab://data-model` lists every known setting, with its label and
where it is in the app. `projectionlab_get_settings_report` lists a setting the plan's current
choices leave unused, such as a custom tax rate while ProjectionLab
estimates taxes, under "Not in effect with the current choices", and shows
account ids as account names. Preview a path-level patch with
`projectionlab_update_plan_settings`, for example:

```json
{
  "planIdentifier": "Retire at 55",
  "section": "variables",
  "changes": {
    "showFutureDollars": true
  }
}
```

The update tool preserves sibling settings, rejects unknown paths and JSON type
changes, and still requires `"confirm": true` before it sends a mutation.
Advanced inflation, stock-growth, dividend-yield, bond-growth, and bond-yield
schedules expose both the complete ordered array and indexed control-point
fields, so one existing year or rate can be adjusted without replacing the
rest of the schedule.

Event forms use the same path workflow. Fetch one event with
`projectionlab_get_plan_section` using its `eventIdentifier` and
`"listPaths": true`, then pass selected paths to
`projectionlab_update_plan_event` as `pathChanges`. The older `patch` input
remains available for shallow top-level changes: existing fields are
validated like `pathChanges` (same JSON type, secret-named fields refused)
and new fields must be plain, non-secret names. Both inputs report each
dry-run change as `{ "before": ..., "after": ... }`; a field the patch adds
reports `"before": "[ABSENT]"`.

Current Finances accounts also support targeted discovery and nested patches.
Call `projectionlab_get_current_finances` with an exact `accountId` and
`"listPaths": true`, then pass selected paths to
`projectionlab_update_account` as `pathChanges`. The legacy `data` input
remains available for top-level fields. Dry runs validate the account and
return before/after values as a safety diff; confirmed no-ops do not create a
snapshot or send a mutation.

## Evaluating plan impact

Projected ending net worth and Chance of Success are the primary outcome
metrics for comparing a plan before and after a change. Current Finances
balances are inputs. Mutation before/after values verify that the requested
input changed, but they do not measure the plan's financial impact.

ProjectionLab's Plugin API has no method that returns results, so the
results tools read them from the app in the user's tab, for the plan open
there. After a confirmed mutation, re-read the targeted input for
verification, then call `projectionlab_get_projection` with the write's
`projection` as `afterProjection`. For Chance of Success, start a new run
with `projectionlab_run_chance_of_success` when the user asks, and read it
with `projectionlab_get_chance_of_success`. The server never computes a
result; every figure is ProjectionLab's.

## Secret handling

The Plugin API key stays on your computer: it is never logged, and the browser side never stores it. The WebSocket accepts only local connections that present a shared token. See [Security in HOW-IT-WORKS.md](HOW-IT-WORKS.md#4-security) for the details.

## After code changes

This server runs over stdio; the host process keeps compiled `dist/` in memory.

```bash
npm run build
# Then restart your MCP host
projectionlab_check_connection  # verify before other operations
```

With the extension the browser side reconnects on its own, so you only restart the MCP host. If you change extension source, rebuild it (`cd extension && npm run build`) and reload it in the browser.
