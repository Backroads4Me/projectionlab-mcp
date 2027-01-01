---
name: projectionlab
description: Reads and edits a user's ProjectionLab retirement and financial plan through the projectionlab MCP server - plans, Current Finances, assumptions, Chance of Success (Monte Carlo) and withdrawal-strategy settings, and ProjectionLab's own projection and Chance of Success results - with previewed, snapshotted, reversible changes. Use when the user asks about their ProjectionLab plan, retirement readiness, FIRE or decumulation, Roth conversions, comparing scenarios, or changing plan values, or when projectionlab tools fail to connect and the user needs setup help.
license: MIT
compatibility: Requires the projectionlab MCP server (npx -y projectionlab-mcp, Node.js 22+) and a ProjectionLab tab open in Chrome or Firefox 140+ (both tested; Edge and Brave use the same builds and are unverified), connected through the MCP Bridge for ProjectionLab extension or the bootstrap snippet.
---

# ProjectionLab MCP

The `projectionlab` MCP server reads and edits a user's
[ProjectionLab](https://projectionlab.com) plan through the ProjectionLab Plugin
API. ProjectionLab has no REST API, so every call runs in the user's own
logged-in browser tab, relayed by a browser extension (or a pasted console
snippet) over a localhost WebSocket. If the browser side is not connected, no
tool can reach the plan.

Every tool name starts with `projectionlab_`. Hosts may add their own prefix
for the server (for example `mcp__projectionlab__` in Claude Code). The server
also serves this guide as the MCP resource `projectionlab://guide`.

## Start every session with a connection check

Call `projectionlab_check_connection` before any other ProjectionLab tool. It
returns `browser`, `pageLoaded`, `apiAvailable`, `apiKeyValid`, `errors`,
`writesEnabled`, `versions` and `notices`, and `apiContract` once the page has
answered. When the first four flags are `true`, proceed. Otherwise fix the
first failing item with the user, one step at a time, then check again.

`apiContract` is the Plugin API contract the page offers: `2` on
ProjectionLab 5. A page that reports no contract or another one fails the
check with `UNSUPPORTED_API_VERSION`, and nothing is read or written there.

`notices` are plain sentences about the server's release, never connection
failures. When the list is not empty, tell the user each one once, in plain
words, with the steps it gives; do not repeat them later in the session and do
not refuse to work because of them. For an available server update, ask the
user whether they want to update now; if they would rather wait, carry on with
their request. Updating means quitting and reopening the AI assistant's host,
which ends the conversation, so `npx` fetches the new release; if it still
reports the old version, set the server args to
`["-y", "projectionlab-mcp@latest"]`. If you can edit the host's configuration,
you may offer to set those args; the restart is the user's to do. The extension's release is not locked
to the server's release: the browser's store keeps it current on its own, and
the server speaks only if the connected extension is older than its minimum
required version. When guiding a user to install the store version over an older
unpacked copy, have them remove the unpacked extension from `chrome://extensions`
and copy the token from `~/.projectionlab-mcp/ws-token` into the new extension's
options page (browsers isolate extension storage by ID, so settings do not transfer).

| Failing item | What it means | What to do with the user |
|---|---|---|
| `API_KEY_MISSING` in `errors` | The server has no Plugin API key | See "Setting the API key" |
| `browser: false`, port held by another process that did not hand it over | Another agent or session on this machine runs an older server that cannot hand the port over, or one with a different `PL_WS_TOKEN` | Ask the user to close that session or quit its MCP host (or update its projectionlab-mcp); this server takes over within seconds |
| `browser: false`, holder still busy with its own operations | Another instance is mid-operation and did not release the port in time | Wait a moment and run `projectionlab_check_connection` again |
| `browser: false`, port held by a program that is not projectionlab-mcp | Some other program is listening on the WebSocket port | Ask the user to stop that program, or set `PL_WS_PORT` to a free port for this server and enter the same port on the extension's options page |
| `browser: false`, handing the port over did not complete | Another instance holds the port and the browser did not reconnect here in time | Run `projectionlab_check_connection` again; if it keeps failing, ask the user to close the other agent's session |
| `browser: false` otherwise | No extension or snippet is connected | See "Connecting the browser" |
| `pageLoaded: false` | No ProjectionLab tab is open, or the account is on Early Access and the extension has not been allowed to use it | Ask the user to open https://app.projectionlab.com and log in. If ProjectionLab sends them to https://ea.projectionlab.com, ask them to press **Allow ea.projectionlab.com** on the extension's options page and approve the browser's prompt |
| `apiAvailable: false` | Plugins are off, or the user is logged out | ProjectionLab -> Account Settings -> Plugins -> enable plugins |
| `apiKeyValid: false` | The key does not match the account | Ask the user to copy the key again from Account Settings -> Plugins |

### Setting the API key

The user copies the **Plugin API Key** from ProjectionLab -> Account Settings ->
Plugins. Each setting is read from the first of these that sets it:

1. The `env` block of this server in the MCP host's config.
2. `~/.projectionlab-mcp/.env`, shared by every MCP host on the machine, as the
   line `PL_API_KEY=...`. Keep the file readable only by the user
   (`chmod 600`).

The MCP host must restart the server after the key changes. Never invent a key,
and never print, echo, log or store the key in a conversation, file or commit.
If you write the file for the user, do not repeat the value back.

### Connecting the browser

Recommended, persistent: the **MCP Bridge for ProjectionLab** browser extension.

1. Have the user add **MCP Bridge for ProjectionLab** from their browser's
   store; you cannot click the install button for them. Chrome, Edge or Brave:
   https://chromewebstore.google.com/detail/mcp-bridge-for-projection/njgjmcihabchffonldcgfjiocjalpoaf
   then **Add to Chrome** (Edge asks once to allow extensions from other
   stores). Firefox 140+:
   https://addons.mozilla.org/en-US/firefox/addon/mcp-bridge-for-projectionlab/
   then **Install Add-on**. The store keeps the extension updated.
   Chrome and Firefox are tested with this server; Edge and Brave run the same
   builds and are unverified, so pick one of the tested two when the user has a
   choice.
2. Install it from one source only. An unpacked copy alongside a store copy
   gives the browser two extensions competing for the server's single
   connection, and the loser stands by.
3. Open the extension's options page (click its toolbar icon). Enter the port
   (`8788` unless `PL_WS_PORT` is set) and the token from
   `~/.projectionlab-mcp/ws-token`, which the server creates on first start.
   The status changes to **Connected** and the toolbar icon shows a green
   check.
4. Open https://app.projectionlab.com and log in. If ProjectionLab sends the
   user to https://ea.projectionlab.com (Early Access), they press
   **Allow ea.projectionlab.com** on the options page and approve the
   browser's prompt.

If another browser is already connected to the server, the status reads
**Standing by** instead: that extension connects on its own when the other
browser disconnects, and pressing Save on the options page makes this
browser the active one now.

Quick, no install: call `projectionlab_get_bootstrap` and have the user paste
the returned snippet into the ProjectionLab tab's developer console (F12 ->
Console). It must be pasted again after every page reload.

## What to offer the user

When the user asks what this server is good for, or seems unsure where to
start, offer workflows like these:

- **Balance refresh**: the user pastes statement figures, or another
  connected tool supplies them, and `projectionlab_update_account` updates one
  matching Current Finances account or `projectionlab_update_account_balances`
  updates several in one previewed, snapshotted batch.
- **Plan audit**: `projectionlab_audit_plan` runs deterministic checks for
  common modeling pitfalls; also read the plan and flag stale balances,
  expenses that end too early or never end, inconsistent growth or inflation
  settings, and benefit start ages that look unintended.
- **Explain the plan**: `projectionlab_get_settings_report` for one plan or two
  side by side; `projectionlab_diff` for exact differences between plans or
  against a snapshot.
- **Export a plan's inputs**: `projectionlab_get_plan_report` writes one
  plan's inputs and assumptions as a document the user can keep, print, or
  share, such as with a financial advisor who builds an independent plan
  from it.
- **Scenarios**: `projectionlab_clone_plan`, then change the copy (retire
  earlier, lower returns, add a home purchase) and compare ProjectionLab's
  results for the copy and the original (see "Reading ProjectionLab's
  results").
- **Read the results**: `projectionlab_get_projection` and
  `projectionlab_get_chance_of_success` report what ProjectionLab computed for
  the plan open in the app.
- **Bulk edits**: the same change across many items or plans, each previewed
  before it is confirmed.
- **Tax strategy**: the `optimize-tax` prompt for Roth conversions, brackets
  and IRMAA against the user's real ages and income, then plan copies for
  ProjectionLab's Optimizer and projections to judge.
- **History and undo**: `projectionlab_list_changes` for what this session
  changed, in plain words with the undo for each;
  `projectionlab_list_snapshots` and `projectionlab_rollback`.

Say plainly that ProjectionLab computes every result: the server reads
ProjectionLab's figures and never calculates its own. You may calculate or
estimate to guide the user, such as a range of conversion amounts worth
trying; call it an estimate, never present it in place of a figure
ProjectionLab computes, and let ProjectionLab's figure stand where the two
disagree.

## Planning playbooks

- **Sandbox Experiment Playbook.** Never mutate the user's primary plan to test a
  hypothesis. (1) Read the baseline `projectionlab_get_projection` and keep
  its `rollups`. (2) `projectionlab_clone_plan` to
  `"<Plan> - Test: <Scenario>"`. (3) Patch the clone with
  `projectionlab_update_plan_settings` or
  `projectionlab_update_plan_event`. (4) Ask the user's permission to
  `projectionlab_select_plan` the clone and read
  `projectionlab_get_projection`. (5) Compare `finalNetWorth`,
  `rollups.totals.taxes`, `rollups.shortfallYears`, and
  `rollups.extremes.minLiquidNetWorth`. (6) Select the main plan again with
  `projectionlab_select_plan`, then offer to keep the clone, apply the change
  to the main plan, or `projectionlab_delete_plan` the scratch clone;
  deletion refuses the plan open on the page.
- **ACA income target.** When the plan holds income to a target in a year with
  ACA coverage, read `subsidies.acaMagi` and `subsidies.acaSubsidies` for
  those years again after any change that can move taxable income: a
  conversion, an account balance or cost basis, a growth rate, a sale, or
  spending paid from a taxable or pre-tax account. A small move across an
  income limit can cost a whole year's subsidy.
- **Early-Retirement ACA-to-Medicare Bridge Playbook.** Run
  `projectionlab_audit_plan`; inspect `subsidies.acaMagi` and
  `subsidies.acaSubsidies` in pre-65 years; compare
  `taxStrategy.acaCeiling: true` with aggressively filling the 12%/22% Roth
  conversion bracket while watching the 2-year-lookback
  `filerVariables.total.irmaaMagi` starting at age 63.
- **Survivor / Single-Filer Tax Compression Playbook.** For couples, suggest cloning the
  plan to test an earlier first-spouse life expectancy, then check how
  single-filer brackets, lower IRMAA cliffs, and reduced Social Security
  affect the surviving spouse's taxes and drawdown.

## Reading the plan

Plans are addressed by `planIdentifier`: a plan name (case-insensitive; a
partial match must identify exactly one plan, and an ambiguous one is refused
with the candidates listed) or an exact plan ID. The same rule covers
`eventIdentifier` and the `planA`/`planB` names of `projectionlab_diff`, so a
read and the following write can never target different items. Prefer the
narrowest read that answers the question.

| Question | Tool |
|---|---|
| Plan names, account IDs, counts | `projectionlab_describe_schema` |
| Deterministic audit for common modeling pitfalls | `projectionlab_audit_plan` |
| Today's balances and net worth | `projectionlab_get_summary` |
| One whole plan (large; use only when a targeted read cannot answer) | `projectionlab_get_plan` |
| One section of a plan, one event, or one path in it | `projectionlab_get_plan_section` |
| Assumptions, Chance of Success, withdrawal strategy | `projectionlab_get_plan_settings` |
| A readable report of a plan's settings, or two plans' settings side by side | `projectionlab_get_settings_report` |
| One plan's inputs and assumptions as a document to keep, print, or share | `projectionlab_get_plan_report` |
| Current Finances, or one account's editable paths | `projectionlab_get_current_finances` |
| ProjectionLab's projection of the open plan (outcome, rollups, optional phases, yearly rows, milestones) | `projectionlab_get_projection` |
| ProjectionLab's latest Chance of Success run | `projectionlab_get_chance_of_success` |
| A slice or JSON sub-path of a spilled export, without local file access | `projectionlab_read_export_slice` |
| Where something is in the ProjectionLab app | `projectionlab_find_in_app` |
| Everything (rarely needed) | `projectionlab_export_data` |
| Snapshots already saved (id, time, operation, sections) | `projectionlab_list_snapshots` |
| What changed between a snapshot and now, or between two snapshots | `projectionlab_diff` |
| Does a plan I rebuilt by hand match the original | `projectionlab_diff` with `planA` and `planB` |
| The confirmed writes since this server started, with the undo for each | `projectionlab_list_changes` |

- `projectionlab_describe_schema` lists accounts by kind and type. A real
  asset shows `value` and `purchasePrice` instead of a `balance`; its loan is
  a separate debt record whose `securedByAssetId` names the asset.
- `projectionlab_get_plan_section` takes a `section` (`income`, `expenses`,
  `accounts`, `assets`, `milestones`, `priorities`, `variables`,
  `withdrawalStrategy`, `montecarlo`), and optionally an `eventIdentifier`
  (event name or ID), a `path` such as `events[2].rothConversions`, and
  `listPaths: true` to list editable dot paths with their JSON types.
- For a plan review, start with `projectionlab_check_connection`,
  `projectionlab_audit_plan`, `projectionlab_get_plan_settings`, targeted
  `projectionlab_get_plan_section` calls for `milestones`, `income`,
  `expenses`, `accounts`, and `priorities`, then
  `projectionlab_get_projection` with `groupByPhase: true` when the plan is
  active. Reserve `projectionlab_get_plan` for cases targeted reads cannot
  answer.
- `projectionlab_get_plan_settings` returns `variables`, `montecarlo` and
  `withdrawalStrategy` as dot paths with JSON types; pass `section` for one.
- `projectionlab_get_settings_report` renders the same three sections as a
  markdown report for the user, grouped by topic with everyday settings first
  (growth and inflation, withdrawals, tax strategy, taxes, bonds), then more
  and advanced ones. Settings use their on-screen label where one is known and
  an italic descriptive name otherwise, with values as the app shows them.
  Settings the plan's current choices leave unused (a withdrawal rule that is
  not selected, custom rate curves in fixed mode, the custom tax fields while
  ProjectionLab estimates taxes) are listed near the end, under "Not in
  effect with the current choices", with the choice that would use them.
  Account ids, such as Roth conversion source accounts, show as the
  account's name. Add
  `comparePlanIdentifier` for a second plan's column and a Differs marker, and
  `differencesOnly: true` to list only what differs. Show the report as
  returned. Like the plan report, it also saves a print-ready HTML copy
  under `~/.projectionlab-mcp/reports/` and gives its path and a `file://`
  link; give the user the link and the same step. Use it when the user asks to see, review or compare settings; use
  `projectionlab_get_plan_settings` for the paths a write needs, and
  `projectionlab_diff` with `planA` and `planB` for events and accounts.
- `projectionlab_get_plan_report` returns "Plan Inputs and Assumptions" for
  one plan: the household and life expectancies, Current
  Finances (shared by every plan), each milestone with its date, income,
  expenses, flows, how the plan treats each account and asset, and the plan
  settings in effect. Only settings in effect are listed, and a start or
  end at a milestone shows the date it falls on. It holds no projections or
  Chance of Success; a reviewer builds their own result from the same
  inputs. Names follow the on-screen labels and secret-named fields are
  redacted. It also saves a print-ready HTML copy, owner-only, under
  `~/.projectionlab-mcp/reports/` and gives its path and a `file://` link.
  The folder is hidden in Finder and File Explorer, so give the user the
  link with one plain step: click it, or paste it into the browser's address
  bar, then use the page's "Print or save as PDF" button. Copies are deleted
  30 days after they were written, so tell the user to save the PDF wherever
  they want to keep it. Show the report as
  returned; it holds the user's private figures, so never send it outside
  the conversation yourself.
- `projectionlab_get_current_finances` with an exact `accountId` and
  `listPaths: true` lists that account's editable paths. Without `listPaths`,
  each real asset carries a `realAsset` block: `value`, `purchasePrice`, `loanBalance` (the
  debts secured by it, added together), `equity` (value minus `loanBalance`)
  and `securedDebts`. Answer questions about a property's value or equity from
  that block.
- `projectionlab_diff` answers "what changed?" in one read-only call, so it
  works while plan edits are turned off. `from` selects a saved snapshot with exactly
  one of `snapshotId`, `nBack` or `beforeTime`, the same selectors
  `projectionlab_rollback` takes and resolves the same way; `to` selects another
  snapshot, or omit it to compare against the data in ProjectionLab now. Only
  the sections the `from` snapshot holds are compared, and `comparedSections`
  names them. Each changed event comes back as
  `"path": "before → after"` dot paths, the form
  `projectionlab_get_plan_section` reads and `projectionlab_update_plan_event`
  patches, so a reported path is also the path to fix. `lastUpdated`, `simKey`
  and `meta` are left out, so a plan ProjectionLab merely re-saved reads as
  unchanged; a renamed event reads as one removed plus one added. Narrow with
  `planIdentifier` and `section`. Output is capped: a value over 200 characters
  is truncated with its length, a path naming a credential (`credentials.apiKey`,
  `auth.token`, `access.0.password`) reads as `[REDACTED]`, and what the cap left
  out is counted in `omittedFieldChanges` and per-entry `omittedChanges` rather
  than dropped, so a difference past the cap still reads as changed. Use it to
  confirm a write landed as intended, to tell the user what changed, or to see
  what a rollback would undo. An event whose name repeats in its section is
  reported by its start, as in `Travel (starts Stop RV life)` or
  `Medicare (starts 2034-10-01)`, and by occurrence (`Travel #2`) only when
  it has no start or shares one with another event of that name; a modified
  event also carries its `id` when it has one. The section dry run of
  `projectionlab_update_plan_section` and the plan-to-plan mode name events
  the same way.
- `projectionlab_diff` compares two different plans when you give it `planA` and
  `planB` (plan name or exact ID) instead of a snapshot, which answers "does the
  plan I rebuilt by hand match the original?". Both plans come from the live app,
  or from one snapshot when `from` is also given, and every value reads
  `"planA value → planB value"`. Events match by name plus occurrence; the plan's
  own id and name, each event's own id, each event's random `key` (which
  ProjectionLab assigns when the event is created) and the computed fields are
  excluded; and a reference to another event of the same plan (a milestone id in
  a start or end condition) is compared by the event it names, so two plans that
  store different ids for the same milestone still compare equal. Each section
  reports `onlyInA`, `onlyInB`, `different` and `sameCount`, and `planSettings`
  reports the plan's own fields outside the sections. `pathsOnly: true` works in
  either mode and reports the paths that differ with no values at all, which is
  what to use when the user wants to know whether two plans agree without sending
  their contents to the model.
- `projectionlab_list_changes` answers "what has this session changed?" in one
  read-only call: the confirmed writes since this server process started, oldest
  first, each with its time, its operation, the sections its backup holds, the
  change in plain words, and the exact `projectionlab_rollback` call that
  undoes it. A dry run saves no backup, so nothing is listed until a write is
  confirmed. A backup holds whole sections, so an entry names the kind of write
  and the data it saved, not which plan or item changed; use
  `projectionlab_diff` with the entry's `snapshotId` for the values. A rollback
  restores a whole section, so undoing one change also undoes every later write
  to that section. The window starts when this server process started, so
  writes an earlier session made are left out; pass `since` (an ISO 8601 time
  carrying an explicit `Z` or `±HH:MM` offset) to widen it. The backups sit in
  a folder every server process on the machine shares and do not record which
  one took them, so a write another MCP host made in the same window is listed
  too.
- Results over about 100,000 characters are written to
  `~/.projectionlab-mcp/exports/` and returned as a file path (pruned
  automatically after 30 days). `projectionlab_read_export_slice` reads a
  character slice or a redacted JSON sub-path from one of those files, given
  its bare `fileName` or full `filePath`; it reads only files directly in the
  exports folder and rejects traversal, symlinks and other extensions. If
  local file tools are available, you can also read `filePath` directly with
  offset/limit or jq.
- `projectionlab_describe_plugin_api` lists the Plugin API methods the running
  app exposes. Use it before concluding that a capability does not exist.

Resources: `projectionlab://knowledge` (data model, modeling gotchas,
`projectionlab_get_projection` fields cookbook, FIRE and decumulation concepts,
retirement tax concepts without yearly figures, planning playbooks, an
analysis checklist, and an index of ProjectionLab help articles grouped by the
plan section each one writes to; when the user asks how to do something in
ProjectionLab, answer from that index and link the page it lists),
`projectionlab://data-model` (field meanings, units, and allowed values for
`listPaths` writes, version-stamped), `projectionlab://app-map` (where each
screen and labelled field is in the app, with click paths),
`projectionlab://summary` and
`projectionlab://plan-data` (full export).
Prompts: `analyze-plan`, `optimize-tax` and `plan-report` (`planName`),
`compare-plans` (`plan1`, `plan2`), `review-assumptions` (`planName`).

Account vocabulary: `projectionlab://knowledge` defines the account types. Say
`taxable`, `tax-deferred` or `tax-free`; do not say "pre-tax" or "post-tax".

### Finding things in the app

When you tell the user where to look or click, take the screen name and click
path from `projectionlab_find_in_app` or `projectionlab://app-map`, not from
memory, and use them as written. ProjectionLab 5 renamed several screens:
Current Finances is Net Worth, Progress is the History button on Net Worth,
About You is Household in the profile menu, Unsecured Debts are Debts in Net
Worth, and Priorities are Flows. Translate a user's older name to the current
one. The sidebar's Settings group holds the plan's settings; Settings in the
profile menu holds the account's. A path tagged `[bundle]` comes from the
app's build and was not followed in the app, so say so. Apart from the
projection and Chance of Success results, the results the app computes (Cash
Flow, Tax Analytics, Reports, the Optimizer) are not readable here.

### Reading ProjectionLab's results

ProjectionLab computes every projection and Chance of Success figure; the
server never calculates one. Four tools work in the user's ProjectionLab
tab. None needs "Enable agent plan edits", because none changes plan data.

- `projectionlab_select_plan` switches which plan is active in ProjectionLab
  (by plan ID, name, or unique substring) without changing plan or settings
  backups; switching plans resets any unsaved in-session Chance of Success
  results for the previous plan.

- `projectionlab_get_projection` reads the open plan's projection: its
  outcome, net worth at retirement and at the end of the plan, a yearly table
  (net worth, liquid net worth, income, spending, taxes, shortfall, and any
  `fields` asked for), rollups and milestone years, sorted by year. The
  `rollups` and `phases` cover the returned year window (all plan years when
  neither `fromYear` nor `toYear` is set): `rollups` has totals for income,
  spending, taxes and shortfall, plus `shortfallYears` and `extremes` (lowest
  net worth and liquid net worth, highest taxes and spending).
  `groupByPhase: true` adds milestone-bounded `phases`; with
  `omitYears: true` and `groupByPhase: true`, the raw yearly rows are omitted.
  `milestones` holds the plan's milestones and the events ProjectionLab marks
  as key, such as running out of money; `allEvents: true` adds the start and
  end of every income, expense and asset event. When the user is on another
  screen it opens the plan overview and leaves them there. It waits until
  ProjectionLab has finished computing.
- `projectionlab_run_chance_of_success` presses Run (or Re-run) on the Chance
  of Success screen, as the user would, and returns once the run has started,
  leaving the user on that screen. A new run replaces the previous results, so
  start one only when the user asks. Its result carries the new run's
  `runRevision`. ProjectionLab often starts a run by itself when that screen
  opens after a plan change; the tool then reports that run, with
  `pressedRun: false`. A `RUN_IN_PROGRESS` error means a run was
  already going before the call, which ProjectionLab may have started itself,
  so do not tell the user that they started it. Its `details` carry the
  `runRevision`.
- `projectionlab_get_chance_of_success` reads the latest run without starting
  one: progress while it runs (call again while `running: true`), then the
  chance of success, the outcome counts, percentile bands for each chart
  metric, the milestone table and the run's settings. The bands begin with
  the first projected year and leave out the starting balance.

Using them:

- Only the plan open in ProjectionLab has results. A `planId` for another
  plan is refused with `PLAN_NOT_ACTIVE`. Call `projectionlab_select_plan`
  (by plan ID or name) to switch the active plan in the tab, with no "Enable
  agent plan edits" or `confirm` step needed, noting that switching plans
  resets any
  unsaved in-session Chance of Success results for the previous plan.
- Figures are in the units the user's charts show: `dollars` is `today` or
  `future`.
- After a confirmed write, pass its `projection` to
  `projectionlab_get_projection` as `afterProjection`, so the results reflect
  the change. For Chance of Success, pass the `runRevision` of the run you
  started (or of `RUN_IN_PROGRESS`) as `runRevision`; without one, pass the
  write's `chanceOfSuccessRunRevision` unchanged as `afterRunRevision`. Pass
  one, never both, and never add 1. A result older than that comes back
  `stale: true` with `staleReason` (`older-than-write`, `older-than-run`,
  `rerun-required` or `page-dirty`); offer a new run, and say so when the
  summary says the run may have failed.
- To see what a confirmed write did in one call, add `includeEffects: true`
  to an update, add or remove of a plan event, to
  `projectionlab_update_plan_settings`, or to a Current Finances account
  write. `effects` gives ProjectionLab's final net worth before and after, and
  the years in which income, taxes, shortfall, Roth conversions, ACA
  subsidies or ACA MAGI moved. It covers only the plan open in ProjectionLab;
  `available: false` comes with a `reason`, and the write is saved all the
  same. Use it for any change that can move income in a year with an ACA
  subsidy, including a cost basis or an account balance.
- `outsideChanges` on a confirmed write lists what the user or another
  program changed in the plans since this server's last write or first read. The write keeps those changes. Mention them, and do not credit your
  write with a difference they can explain.
- Before crediting a change with a new result, rule out the other causes:
  check `outsideChanges`, or `projectionlab_diff` against a snapshot, for
  edits the user made in between, and compare runs made with the same
  settings. Runs repeat exactly unless `settings.montecarlo.randomSeed` is
  `false` (New Sequences Each Run); only then treat a Chance of Success
  difference of a point or two as possible noise, and say so.
- `gated: true` means the account does not have all of ProjectionLab's
  features; no figures are returned, and the user reads what their account
  shows in the app.
- `APP_BUSY` means a dialog is open in ProjectionLab, or, for a write,
  Compare or What If mode is on. Writes are refused while either mode is on.
  Ask the user to finish, then try again.
- `EXECUTOR_OUTDATED` means the extension is older than these tools; ask the
  user to update it.
- `RUN_UNAVAILABLE` means ProjectionLab has no projection for the plan yet, or
  its Run button is missing or disabled, so nothing was pressed; ask the user
  to check the ProjectionLab screen.
- `APP_RESULTS_UNAVAILABLE` means this ProjectionLab release stores its
  results, or its run state, in a way the server does not read; nothing was
  pressed. Ask the user to read the figure, or start the run, in
  ProjectionLab.
- Attribute every figure to ProjectionLab ("ProjectionLab projects...",
  "ProjectionLab puts the chance of success at..."), and relay each result's
  `summary` as written. Results describe the plan as entered; present them as
  information, not a recommendation. To explore a change, offer to test it in
  a copy (`projectionlab_clone_plan`): once the user opens the copy in
  ProjectionLab, read its results and compare them with the original's.

#### `projectionlab_get_projection` fields cookbook

- **Always returned yearly columns:** `year`, `age`, `spouseAge`,
  `netWorth`, `liquidNetWorth`, `income`, `spending`, `taxes`, and
  `shortfall`; the result also carries `rollups` (`totals`, `shortfallYears`,
  `extremes`). Rollups and phases cover only the returned year window: all plan
  years when neither `fromYear` nor `toYear` is set, and only the requested
  range otherwise.
- **Summary metric totals:** a bare metric key returns that chart metric's
  total: `"investableAssets"`, `"netIncome"`, `"effectiveTaxRate"`, `"wr"`
  (withdrawal rate), `"savingsRate"`, `"drawdown"`.
- **Category line-item selectors:** `"category.selector"` returns populated
  items (`id`, `name`, `type`, `section`, `amount`) whose id is the selector
  or starts with `"selector:"`, or whose type is the selector;
  `"category.*"` returns all populated items. Examples:
  `"income.rothConversions"`, `"income.*"`,
  `"expenses.health-care"`, `"expenses.*"`,
  `"subsidies.acaSubsidies"`, `"subsidies.acaMagi"`,
  `"subsidies.federalPovertyLevelPercent"`,
  `"taxableIncome.acaPremiumTaxCredit"`, `"taxes.*"`.
- **Balances by year:** `"netWorth.*"` lists every account, asset and debt
  balance; debts are negative, and the items of a year add up to its
  `netWorth`. A jointly owned item appears as two halves, `me` and `spouse`.
- **Many years at once:** `format: "table"` returns `table` with one header
  and one list of values per year, with joint halves added together. Combine
  it with `omitMilestones: true` to read a whole plan's balances in one call.
- **Row and filer paths:** a dotted path into a row gives its value, such as
  `"endingValues"` or `"filerVariables.total.irmaaMagi"`.
- **One-year discovery trick:** when you need exact line-item IDs for RMDs,
  specific taxes or withdrawals, call `projectionlab_get_projection` for one
  year (`fromYear: Y, toYear: Y`) with
  `fields: ["income.*", "expenses.*", "taxes.*", "subsidies.*"]` to see every
  populated line item without bloating context. Extension 1.5.0 reads only
  totals and top-level row values: there, line items and dotted paths come
  back `null`, which means "update the extension", not "no amount".

### What the server cannot tell you

The server reads only the results ProjectionLab has computed for the plan
open in the app. `projectionlab_get_summary` reports today's balances, not
outcomes, and a write's before/after values confirm that an input changed,
not what the change did to the plan; read the results again to see that.

### The data is a backup export, not the app's logic

The tools read the same data ProjectionLab saves for backups. It holds stored
values; it is not an API, and it does not contain the application logic.

- A field being present does not mean the app uses it. Some fields are left
  over from older versions; others matter only when another setting is on.
- Defaults, how settings interact, tax rules, and how milestones resolve live in
  the app, not in the data. Do not infer what a field does from its name or its
  value alone.
- When a write reports that a value was stored, that proves the value was
  stored. It does not prove the app reads it or acts on it.
- A one-time event (`frequency: "once"`) still stores an `end` reference, such
  as `"exclude"` `"retirement"`. The UI hides it and the simulation ignores
  it, so do not report it as a setting or as a reason the event might not pay.

When a change's effect matters, the stored data cannot show it. Read
ProjectionLab's results again (see "Reading ProjectionLab's results"); for
results those tools do not cover, such as Cash Flow or Tax Analytics, have
the user look in the app.

### How ProjectionLab 5 stores the data

These traits of the ProjectionLab 5 data show through the tools:

- **No active plan.** A ProjectionLab 5 plan has no `active` flag, so
  `projectionlab_get_plan` reports `active: "not reported"`. Never call a plan
  active or inactive from that, and never pick one plan as "the" plan: ask the
  user which plan they mean.
- **`planSelection`.** `projectionlab_get_plan_settings` also returns the
  workspace's plan settings (`activeId`, `baselineId`, `alignment`, `tabs`).
  Report them as stored values; they do not tell you which plan the user is
  working in, and a value the export leaves empty reads `"not reported"`.
- **Two account-ID namespaces.** A plan account or asset event names its
  Current Finances item in `accountId` or `assetId`; those are Current
  Finances account IDs (`documents.currentFinances.accounts[id]`), used by
  `plan.accounts.events[].accountId`, `plan.assets.events[].assetId`,
  `securedByAssetId`, `projectionlab_update_account`, and
  `projectionlab_update_account_balances`. Plan account event IDs
  (`plan.accounts.events[].id`) are used by
  `plan.priorities.events[].accountId`, `fundWithAccounts`,
  `routeToAccounts`, `offsetAccounts`,
  `variables.rothConversionStrategy.sourceAccountIds`, and
  `variables.gainHarvestingStrategy.sourceAccountIds`. A priority's `accountId`
  is therefore the plan account event id, not the Current Finances id; never
  mix the two. `projectionlab_get_plan_section` also finds a plan account or
  asset event by its linked Current Finances id when `eventIdentifier` matches
  no event id or name.
- **Linked fields belong to Current Finances.** A linked event takes some fields from the item it links to, and ProjectionLab
  overwrites a value written to them in the plan. An account event takes its
  name, type, balance, owner, icon, liquidity, cost basis and withdrawal terms
  (`EWAge`, `hasEWPenalty`, `EWPenaltyRate`, `withdrawContribsFree`), among
  others. An asset event takes its name, type, owner, purchase price, value
  and loans, among others. A priority takes `owner` and `icon` from the
  account it routes to. `projectionlab_get_plan_section` with `listPaths`
  marks these paths `syncedFrom` on one linked event, and
  `projectionlab_update_plan_event` and `projectionlab_update_plan_section`
  refuse to change them. Change them with `projectionlab_update_account`
  instead, after telling the user it changes every plan linked to that
  item. projectionlab://data-model lists every linked field.
- **Current Finances is shared by every plan.** An account has one Current
  Finances document, not one per plan, so `projectionlab_update_account`,
  `projectionlab_update_account_balances` and a Current Finances restore
  change what every plan starts from. Say so in the preview before
  confirming. Plans keep their own copies of the linked
  fields. Those copies refresh when a plan is opened or saved, so an export
  can show an old value in a plan nobody has opened since. Read today's
  figure from Current Finances, not from a plan event. A balance or value
  edit also overwrites that account's `accountHistory` entry for the current
  day.
- **Current Finances restores keep missing accounts.**
  `projectionlab_restore_current_finances` and a rollback of a Current
  Finances snapshot replace every non-account field and each account they
  hold, but never delete an account: one missing from the submission or the
  snapshot, such as an account added since, stays as it is. The preview
  lists those as `keptAccounts`; tell the user, and have them archive or
  delete such an account in the ProjectionLab app if it should go.
- **Settings restores replace the whole document.**
  With `projectionlab_restore_settings`, the submission replaces every
  setting, and ProjectionLab refuses a settings document it cannot read. Settings are account-wide, not per plan.
- **Year alignment can change plans.** The account's year alignment
  (`settings.plan.alignment`) and a plan's override (`variables.alignment`)
  decide where each plan year starts, and so how many plan years the plan
  has. When that number changes, ProjectionLab moves the last point of a
  plan's glide path, such as `bondSettings.allocation`, to the new final year
  in each plan it saves meanwhile, not only the plan being edited. Changing
  the alignment back adds a point at the final year and keeps the moved one,
  and a settings rollback does not undo either change, because settings
  snapshots hold no plans. Before
  changing the alignment, warn the user; afterwards, compare the plans with
  the export from before the change and offer to remove an extra point.
- **Changes made in the app take time to show.** ProjectionLab saves an
  edit a minute or two after the user makes it, and reads return only saved
  data. When the user says they changed something and a read does not show
  it, wait and read again before calling it a bug. Never write to a plan or
  document the user has just edited until a read shows the edit: a write
  replaces the unsaved change.
- **Progress cannot be written.** ProjectionLab 5 records Progress history
  by itself whenever a current value changes and offers no way to replace
  it, so no tool writes it. Tell the user plainly; to bring back Progress
  from a backup file, they use Restore in the ProjectionLab app.
- **Old snapshots.** A snapshot taken on ProjectionLab 4 cannot be compared
  with or restored onto ProjectionLab 5 data: `projectionlab_diff` and
  `projectionlab_rollback` refuse it with `LAYOUT_MISMATCH`. A ProjectionLab 4
  backup goes back only through the Restore action in the app.

### ProjectionLab Modeling Gotchas

- **Rate-scale split.** Almost every rate in ProjectionLab is in percentage
  points (`inflation: 3` = 3%, `investmentReturn: 7` = 7%,
  `estate.taxDeferredRate: 22` = 22%). The exceptions are
  `variables.taxStrategy.bracketRate`,
  `variables.taxStrategy.capGainsBracketRate`, and
  `variables.gainHarvestingStrategy.capGainsBracketRate`, which are decimal
  fractions (`0.22` = 22%, `0.15` = 15%, `0` = 0%).
- **`today$` vs. `grow$` vs. `$`.** Healthcare, Medical and Long-Term Care
  templates default to `amountType: "grow$"` with
  `yearlyChange: { type: "inflation+", amount: 2 }`. An event starting 25 years
  out under `"grow$"` compounds at inflation + 2% for all 25 years *before* it
  starts; `"today$"` inflates at baseline inflation, and `"$"` is an actual
  future-dollar amount, not today's dollars.
- **Dynamic strategy vs. manual Roth conversions.** Automated
  `variables.rothConversionStrategy` + `variables.taxStrategy` follows the
  plan's bracket, ceiling and time-range settings instead of fixed year-by-year
  conversion amounts. Use it to find how much to convert. When the user
  already knows the amount and year, write a manual schedule on the source
  account: `pathChanges: { "rothConversions": { "type": "$", "start": { "type":
  "year", "value": "2030-01-01" }, "data": [{ "x": 1, "y": 10000 }] } }`
  converts $10,000 in 2030 only. `x` counts years from the start, which is 1;
  years between two points are filled in on a straight line, and nothing
  converts after the last point. Use `"today$"` for today's dollars. Both can
  run at once and draw on the same account, so start the automatic strategy
  after the manual years when only the manual amount is wanted. Never stand in
  for a conversion with income and expense events: the money would stay in the
  pre-tax account and spending would be overstated.
- **Changing tax state.** Taxes follow the starting location until a milestone
  with a relocation. Add `relocation: { "config": { "country": "US", "state":
  "KY" } }` to a milestone, or create one with it; taxes change from that year
  on, while expenses and property costs stay as entered. The app's Start a
  Chapter option only labels a stretch of the Life Map and changes no result.
- **Medicare.** ProjectionLab generates a Medicare expense for each adult from
  65 that estimates Part B and Part D premiums, with any income surcharge.
  Medigap or Medicare Advantage counts only once it is chosen on that expense
  in the app. Dental, vision and out-of-pocket costs need an expense of their
  own, which must leave the Part B and D premiums out.
- **Coverage that ends at 65.** Tie the end of an ACA expense to the month
  that person turns 65, with a milestone dated that month. A milestone dated
  January of that year leaves months with no insurance in the plan, and a
  couple of different ages needs one end each.

## Changing the plan

Change the plan only when the user explicitly asks for that change.

### Never do

- Never guess a path. Read it first with `projectionlab_get_plan_settings`,
  `projectionlab_get_plan_section` or `projectionlab_get_current_finances`,
  the last two with `listPaths: true`.
- Never assume a rate's scale: most are percentage points, a few are
  fractions (see "Rate-scale split"). Read the current value first and write
  the new one on the same scale.
- Never skip the dry run, and never pass `confirm: true` until the user has
  said yes to the change that exact dry run showed.
- Never write to a plan the user did not name. If the user named no plan and
  more than one exists, ask which one before calling any write tool.
- Never invent an ID. Copy plan, account and event IDs exactly from
  `projectionlab_describe_schema` or the read tool you just called. Most write
  tools also accept a plan name; `projectionlab_delete_plan` takes an exact
  plan ID only.
- Never remove the Retirement or the Life Expectancy milestone. ProjectionLab
  always keeps both.
- Never state a yearly tax figure, bracket, threshold or deduction from
  memory; they change every year, and ProjectionLab 5.0.1+ also applies
  published nominal schedules for upcoming years before January 1 instead of
  inflating the current year's figures. Use `projectionlab://knowledge` for
  the concepts and have the user check current figures.
- Never call a write tool before `projectionlab_check_connection` returns
  `browser`, `pageLoaded`, `apiAvailable` and `apiKeyValid` all `true`.
- Never replace a whole section when a targeted tool can make the change.
  `projectionlab_update_plan_section` overwrites the complete array, so any
  event missing from what you send is gone.
- Never write payloads carrying `[REDACTED]` under secret fields. Reads scrub
  secrets with this placeholder, and write tools refuse payloads containing it
  to prevent overwriting real credentials or keys with placeholder text.

**Writes are off by default.** `writesEnabled` in the connection check shows
the current mode. While it is `false`, every write tool, dry runs included,
fails with `READ_ONLY_MODE` until the user turns on **Enable agent plan edits**
on the browser extension's options page (they click the extension's toolbar
icon). It takes effect at once, with no restart; no file or environment
variable enables writes. If the error says the executor has no plan-edits
switch, the browser is running the console bootstrap snippet or an extension
release without the switch, which can only read: the fix is the current
extension from the browser's store. Explain this and let the user decide; do
not enable writes on your own.

### Units

The scale of a number is the easiest thing to get wrong. "Rate-scale split"
covers rates; for amounts:

- Dollar amounts are plain numbers.
- An amount field carries an `amountType` beside it (for example `"today$"`)
  that says what basis the number is on, and a property carrying cost
  (`taxRate`, `maintenanceRate`, `insuranceRate`) carries a rate type
  (`"%"` or `"today$"`) that decides whether the number is a percentage or a
  dollar amount.

For any field's units and allowed values read `projectionlab://data-model`; with `listPaths: true`
each listed path also comes back with `units` and `allowedValues` when the
registry knows the field, each list with `allowedValuesEnforced`: only an
enforced list refuses a write, and an unenforced one is a hint that may leave
choices the app offers out of it. In `projectionlab_update_plan_event`,
`projectionlab_update_plan_settings` and `projectionlab_update_account`,
writing a string outside the allowed values of a field tagged `observed` is
refused with `INVALID_INPUT`, and the refusal lists the choices: pick one of them and re-run the dry run. Numbers and booleans are
never refused this way, and `ui-label` fields are annotated but not enforced.
The same check reaches inside a whole-object or whole-array value, and it
applies to a leaf only when the write changes it: an out-of-list value the plan
already stores rides through a write that changes another field beside it.

Users know plan settings, events and accounts by their on-screen labels, not
by paths. A listed value can also carry `uiLabel` and `uiLocation`: the control's label and
where it is in ProjectionLab, with any mode that must be selected for it
to appear in parentheses (for example `inflation` is "Inflation Rate" under
"Plan Settings > Rates (Fixed mode)"). Use them when describing a change or
telling the user where to check it, and say "inflation rate", not
`variables.inflation`. A value without them has no recorded label; describe
it from its `description`. `projectionlab://data-model` lists every recorded
label under "Fields in the app".

### Fields you cannot change

Some things the user sees in the app cannot be changed through these tools.
Do not guess a path for them or force a change through another field; tell the
user where to change them in the app.

- Milestone settings (Whose Milestone, Count Progress From, Start a Chapter,
  Active in This Plan, Marker on Charts, Warn if Never Reached) are not in the
  export.
- Built-in milestones (retirement, life expectancy) cannot be deleted.
- Events ProjectionLab generates, such as the Medicare expenses, carry
  `_meta.deletion: "locked"`. Leave them in place.
- Monthly Benefit, Full Retirement Age, Years to Pay Off, Real Return, and a
  real asset's equity and loan balance are computed by the app and have no
  stored field.
- Keys starting with an underscore (`_rothConversions`,
  `bondSettings._allocation`), other than `_meta`, are switched-off copies:
  ProjectionLab keeps them so the feature can be turned back on and ignores
  them otherwise, so they say nothing about what the plan does now. Raw reads
  (`get_plan`, `get_plan_section`, `get_plan_settings`,
  `get_current_finances`, `export_data`) list their paths in a top-level
  `switchedOffKeys` note. Writes to them are refused; change the active field
  without the underscore instead.
- `get_plan_settings` lists only stored paths. A setting the user never
  changed, such as the Roth conversion annual cap, can be absent; the data
  model (`projectionlab://data-model`) lists every known setting.
- A field that only applies in a mode, such as `incomeRate` while
  `generateIncome` is off, has no effect until the user selects that mode.
- A plan asset with an `assetId` shows its Details (Name, Owner, Purchase
  Price, Current Value, Type) from Current Finances, so changing them changes
  every plan. Say so before proposing the change.
- Progress history is recorded by ProjectionLab 5, and writing it is refused.
- Switching a Social Security income to Estimate Benefit in the app also
  changes its end and `taxExempt`. Read the event again after the user
  switches modes.

### Choose the write tool

Every tool below also takes `confirm` (default `false`, a dry run).

| Change | Tool | Input |
|---|---|---|
| Assumption, Chance of Success or withdrawal setting | `projectionlab_update_plan_settings` | `planIdentifier`, `section`, `changes` (path -> value) |
| One income, expense, account, asset, milestone or priority event in a plan | `projectionlab_update_plan_event` | `planIdentifier`, `section`, `eventIdentifier`, `pathChanges` |
| A new income or expense item in a plan | `projectionlab_add_plan_event` | `planIdentifier`, `section` (`income` or `expenses`), `type`, optional `name`, `amount`, `start`, `end`, `pathChanges` |
| A new custom milestone in a plan | `projectionlab_add_plan_event` | `planIdentifier`, `section` (`"milestones"`), `type` (`"milestone"` or `"custom"`), `name`, `milestoneCriteria` (1-5 criteria), optional `icon`, `color` or `relocation` via `pathChanges` |
| A Roth conversion of a known amount in a known year | `projectionlab_update_plan_event` | `section: "accounts"`, the source account, `pathChanges: { "rothConversions": ... }` (see "Dynamic strategy vs. manual Roth conversions") |
| Remove an income, expense or custom milestone item | `projectionlab_remove_plan_event` | `planIdentifier`, `section` (`income`, `expenses` or `milestones`), `eventIdentifier` |
| One Current Finances account, debt or real asset | `projectionlab_update_account` | `accountId` (exact), `pathChanges` |
| Several Current Finances accounts, debts or real assets in one batch | `projectionlab_update_account_balances` | `updates`: `[{ accountIdentifier, balance?, costBasis?, value?, purchasePrice? }]` |
| A what-if copy of a plan | `projectionlab_clone_plan` | `planIdentifier`, `newName` |
| Remove a plan the user has decided to discard | `projectionlab_delete_plan` | `planId` (exact ID only) |
| A whole plan section, rebuilt deliberately | `projectionlab_update_plan_section` | `planIdentifier`, `section`, complete `sectionData`, plus `expectedPlanVersion` from the dry run |
| Replace a whole data area (rare) | `projectionlab_restore_plans`, `projectionlab_restore_current_finances`, `projectionlab_restore_settings` | `plans`, `currentFinances`, `settings`: the complete replacement |
| Undo a confirmed change | `projectionlab_rollback` | exactly one of `snapshotId`, `nBack`, `beforeTime` |

New items other than plan income, expenses and custom milestones are created in
ProjectionLab, not here: no tool adds a Current Finances account, debt or real
asset, or a plan account, asset or priority. Give the user the screen and click
path from `projectionlab_find_in_app`, and once the item exists, change it
with the tools above.

Prefer the targeted tools: they change only the paths given and keep sibling
values intact. Paths must already exist and keep their JSON type; get them from
the matching read tool (`get_plan_settings`, `get_plan_section` with
`listPaths: true`, or `get_current_finances` with `listPaths: true`). An
array index is a path segment, `criteria.0.value` or `criteria[0].value`;
one milestone's `listPaths` lists its criteria by index. The exceptions that
may be added when absent are a health-care expense's ACA fields
(`benchmarkAmount`, the monthly benchmark premium, required with
`healthcareType: "aca"`; `advanceCreditPercent`; `householdSize`), a
`401k` or `ira` account's `rothConversions` (a manual conversion schedule),
and a milestone's `relocation` (a change of tax state). An event `start` or `end` at a life expectancy is written whole:
`{ "type": "lifeExpectancy", "personId": "<id>" }` or
`{ "type": "lastLifeExpectancy", "personIds": ["<id>", "<id>"] }`, two
different household person ids in ascending order. A `milestone` timing
names a milestone id of the plan (`retirement`, `lifeExpectancy`, and the
like; there is no `lastLifeExpectancy` milestone), or it is refused. The
older `patch` (events) and `data` (accounts) inputs merge top-level fields
only; existing fields keep their JSON type and are validated like
`pathChanges`, and new fields must be plain, non-secret names. Supply
exactly one of the patch inputs.

Milestones: ProjectionLab always keeps a Retirement and a Life Expectancy
milestone and disables deleting them in the app, so never remove either one.
`projectionlab_remove_plan_event` removes a custom milestone (one with
`removable: true` or a `createdOn` date) only when nothing references it;
built-in milestones are refused.
`projectionlab_update_plan_section` replaces the whole `milestones` array, so
send both of them back in it. Its `sectionData` must also match the section's
current container shape - an array for milestones, an object with an `events`
array for event sections, an object for `variables`, `montecarlo` and
`withdrawalStrategy` - or it is refused with `INVALID_INPUT`, dry runs
included.

`projectionlab_add_plan_event` builds an income or expense item from
ProjectionLab's own template for its type; the dry run's `summary` lists the
template values it applies, marked "(default)", so the user can see them before
confirming. In the `milestones` section it creates a custom milestone from
`name` and `milestoneCriteria` (1-5 criteria), always marking it `removable:
true`; it cannot create the built-in Retirement or Life Expectancy milestones.
An age criterion is the primary person's age, `{ "type": "age", "years": 65 }`.
A milestone on another person's age is refused, so add that one in
ProjectionLab.

Flexible Spending rules (Optimize > Flexible Spending) are
`variables.flexSpending.points`, an array of `{ x, y }`: x is the market
change from the all-time high, y the spending change, both signed
percentage points ("down 20%, decrease 30%" is `{ "x": -20, "y": -30 }`).
Write the whole array, sorted by x with no repeated x; each value stays
from -100 to 10000.

A change to an account event's growth or dividend settings comes back with
a `note`: ProjectionLab applies them to the account's stock share only, and
the bond share follows the plan's bond rates, so check the effect with
`projectionlab_get_projection`.

To explore a what-if without touching the original, clone the plan first and
patch the copy.

`projectionlab_delete_plan` takes an exact plan ID only, never a name. It
refuses the last remaining plan, the plan open on the page (read from
ProjectionLab, not from workspace settings), and the workspace's baseline
(Main) plan. Switch the page away with `projectionlab_select_plan` before
deleting the open plan. Its snapshot lets `projectionlab_rollback` restore the
deleted plan.

`projectionlab_restore_current_finances`, `projectionlab_restore_plans` and
`projectionlab_restore_settings` replace an entire data area. Use them only when the user wants exactly that.
`projectionlab_restore_plans` refuses an empty array, which would delete every
plan.

Reads hide secret values: a secret-named field reads back as `[REDACTED]`. A
`sectionData` or `restore_*` payload that still carries that sentinel under a
secret-named key is refused with `INVALID_INPUT`, dry runs included, naming the
paths. So is a whole-object value sent to `projectionlab_update_plan_event`,
`projectionlab_update_plan_settings` or `projectionlab_update_account`. Type
the real value, or change the fields beside it one at a time by path, which
leaves the hidden value untouched.

`projectionlab_restore_settings` is the exception. Settings hold the Plugin
API key this server connects with, and the restore replaces the whole
document. Leave each hidden field as `[REDACTED]`: the server writes the
stored value back and lists those paths under `keptSecrets`. A payload that
leaves out a stored secret, such as the key, is refused, since the
replacement would erase it and disconnect the server.

### Change workflow

Copy this checklist and work through it for each change:

```
Change progress:
- [ ] 1. Read the current value and its path
- [ ] 2. Dry run (no confirm) and describe the change in plain words
- [ ] 3. Get the user's approval for this specific change
- [ ] 4. Re-run the same call with confirm: true
- [ ] 5. Re-read the field to verify it landed
- [ ] 6. If impact matters, read ProjectionLab's results again, passing the write's revisions
```

- **Every write tool is a dry run unless `confirm: true` is passed.** Pass it
  only after the user approves the change the dry run showed.
- **Describe previews in the user's terms, never as JSON.** Name the plan and
  the item as they appear in ProjectionLab, and give each value the way the
  app shows it: "In Retire at 55, Travel goes from $10,000 to $12,000 a
  year." Leave out field paths, IDs, and internal codes. For a whole-section
  replacement, list what is added, removed, and changed rather than every
  field. Every write tool's dry run and confirmed result carry a `summary`
  field that already says this in plain words; relay it as written, and add
  context from the conversation where it helps.
- **Every confirmed change is snapshotted first.** Tell the user before the
  first change that it can be undone: `projectionlab_list_snapshots` lists the
  snapshots and `projectionlab_rollback` restores one (also a dry run until
  confirmed). Choose the snapshot with exactly one of `snapshotId`, `nBack`
  (how many snapshots back, 1 being the most recent) or `beforeTime` (an ISO
  8601 time carrying an explicit `Z` or `±HH:MM` offset, such as
  `2026-11-08T15:30:00Z` or `2026-11-08T15:30:00+02:00`; the latest snapshot
  strictly before it. A time with no offset is refused rather than read as
  local time). `nBack` counts snapshots in the order
  `projectionlab_list_snapshots` shows them, including the pre-rollback
  snapshot a confirmed rollback saves, so a rollback is undone by rolling
  back once more with `nBack: 1`.
- **Answer "what have we changed?" with the change log, not memory.**
  `projectionlab_list_changes` lists the confirmed writes since this server started, oldest
  first, each with the change in plain words and the exact
  `projectionlab_rollback` call that undoes it, so a rollback is named by its
  `snapshotId` rather than counted back by hand. It is a read of the saved
  backups, so it works with no browser connected and while plan edits are
  turned off.
- **`PLAN_CONFLICT`** means a plan was saved after the tool read it, in
  ProjectionLab or by another agent, so the write was refused to avoid
  overwriting that change. Re-run the
  dry run to pick up the latest data, show the user the new preview, and
  confirm again. When confirming `projectionlab_update_plan_section`, pass the
  dry run's `planVersion` as `expectedPlanVersion`.
- **`verified: false`** from `projectionlab_update_plan_event`,
  `projectionlab_update_plan_settings` or `projectionlab_update_account`
  means the write was sent and snapshotted, but a fresh read did not show
  every changed field. The reply lists `verificationIssues`, one per field,
  each with its `path`, the `expected` value sent, the `stored` value read
  back (left out when nothing is stored), and a `reason`: `absent` (the
  field, or the whole event, plan or account, is missing from the read),
  `shape` (a different kind of value is stored, such as an object where a
  number was sent, or `null`) or `value` (the same kind of value with
  different contents). Values are compared by content, so an object stored
  in a different key order, or with extra fields the app filled in, still
  verifies. Tell the user which fields did not land, re-read them, and offer
  `projectionlab_rollback` when the change is partial. A
  `projectionlab_update_account` reply with no `verified` field means the
  fresh read itself failed; re-read the account to check.
- **`INVALID_INPUT`** usually means an unknown path or a changed JSON type.
  List the paths again and correct the call.
- **`WRITE_NOT_SUPPORTED`** means the account is on ProjectionLab 5, which
  has no way to make that change, such as replacing Progress (see
  "How ProjectionLab 5 stores the data"). Nothing was written; help the user make the change in
  the app.
- **`CONTRACT_CHANGED`** means the ProjectionLab page changed between the
  server's version check and the write (for example, a tab on the other
  ProjectionLab version took over). Nothing was written. Run
  `projectionlab_check_connection`, then re-run the dry run and confirm again.

## Worked examples

The ids and names below are placeholders; use what the read tools returned.

**Change a setting.** User: "Raise my inflation assumption to 3% in my Retire
at 55 plan."

1. `projectionlab_get_plan_settings` with `planIdentifier: "Retire at 55"`,
   `section: "variables"` shows the path `inflation` with JSON type `number`
   and its current value in percentage points, such as `2.5` for 2.5%.
2. `projectionlab_update_plan_settings` with
   `{"planIdentifier": "Retire at 55", "section": "variables", "changes": {"inflation": 3}}`
   returns the dry-run diff. Show it to the user.
3. After the user approves, repeat the call with `"confirm": true`, then
   re-read the setting, and if the effect matters, call
   `projectionlab_get_projection` with the write's `projection` as
   `afterProjection`.

**Change an event.** User: "Raise my Groceries expense to 600 a month in my
Retire at 55 plan."

1. `projectionlab_get_plan_section` with `planIdentifier: "Retire at 55"`,
   `section: "expenses"`, `eventIdentifier: "Groceries"` and `listPaths: true`
   lists that event's editable dot paths with their JSON types, including
   `amount` (type `number`), `amountType` and `frequency`. Here `frequency` is
   `"monthly"`, which matches how the user stated the amount, so 600 is
   written as is. When `frequency` does not match how the user stated the
   amount, ask the user rather than converting it yourself.
2. `projectionlab_update_plan_event` with
   `{"planIdentifier": "Retire at 55", "section": "expenses", "eventIdentifier": "Groceries", "pathChanges": {"amount": 600}}`
   returns `dryRun: true`, the `planName`, `section`, the `event` label, and
   `changes` such as `{"amount": {"before": 500, "after": 600}}`; the `patch`
   input reports the same before/after objects, and a field it adds reports
   `"before": "[ABSENT]"`. Use `pathChanges`, not `patch`, so sibling fields
   are kept. Show the before and
   after values to the user in plain words: "In Retire at 55, Groceries goes
   from $500 to $600 a month. Want me to make that change?"
3. After the user approves, repeat the call with `"confirm": true`. The reply
   gives `verified` and saves a snapshot, so `projectionlab_rollback` can undo
   the change. Then re-read the event, and if the effect matters, call
   `projectionlab_get_projection` with the write's `projection` as
   `afterProjection`.

**Write a wrong enum value.** User: "Mark my Groceries expense as a
must-have." Same plan and event as the example above.

1. `projectionlab_update_plan_event` with
   `{"planIdentifier": "Retire at 55", "section": "expenses", "eventIdentifier": "Groceries", "pathChanges": {"spendingType": "must-have"}}`
   is refused during validation, so no dry run comes back. The reply is:

   ```json
   {
     "error": "INVALID_INPUT",
     "message": "Invalid value \"must-have\" for \"expenses.spendingType\". Allowed values: essential, discretionary.",
     "suggestion": "Write one of the listed values, or inspect projectionlab://data-model for what \"spendingType\" means and what enables it."
   }
   ```

2. Pick one of the listed values and re-run the same call with
   `"pathChanges": {"spendingType": "essential"}`. The dry run comes back with
   `changes` such as
   `{"spendingType": {"before": "discretionary", "after": "essential"}}`.
   Show it, get the user's approval, then confirm.

**Change a Current Finances account.** User: "Our rental property is worth
480000 now; update Current Finances." Current Finances accounts are records
of `documents.currentFinances.accounts`, keyed by id and narrowed by `kind`,
and a property keeps its loan in a separate debt record.

1. `projectionlab_describe_schema` reports `layout: "v5"` and lists every
   account with its stored `kind` and `type`: the property is a
   `kind: "real-asset"` record such as `asset_abc123`, and its loan is its own
   `kind: "debt"` record such as `debt_abc123`, which names the property in
   `securedByAssetId` and holds the outstanding loan in `balance`. A real
   asset's row reports `value` and `purchasePrice` instead of a `balance`.
2. `projectionlab_get_current_finances` with `accountId: "asset_abc123"`
   returns the record with a `realAsset` block: `value`, `loanBalance`,
   `equity`, and the `securedDebts` that make up that loan. That is where to
   read the loan figure and confirm which debt carries it before editing.
3. `projectionlab_get_current_finances` with the same `accountId` and
   `listPaths: true` lists the record's editable paths, including `value` and
   `purchasePrice`. Then `projectionlab_update_account` with
   `{"accountId": "asset_abc123", "pathChanges": {"value": 480000}}` returns
   `dryRun: true`, the `accountName`, `kind: "real-asset"`, and `changes` such as
   `{"value": {"before": 450000, "after": 480000}}`. A property's market value
   is stored in `value`, never in `balance`: `balance` belongs to the debt, so
   the loan itself changes only by patching `debt_abc123`. Say in the preview
   that Current Finances is shared by every plan, so this changes what every
   plan starts from. Show the preview.
4. After the user approves, repeat the call with `"confirm": true`. The reply
   gives `verified` and saves a snapshot of Current Finances.

**Clone a plan.** User: "Copy my Retire at 55 plan so I can try retiring
at 60."

1. `projectionlab_describe_schema` gives the source plan's exact id and shows
   the new name is not already taken.
2. `projectionlab_clone_plan` with
   `{"planIdentifier": "plan_abc123", "newName": "Retire at 60 what-if"}`
   returns `dryRun: true`, the source plan, `planCount` such as `2 → 3`, and
   the per-section event counts. Its plan id is provisional: the new id is
   assigned again on confirm. Show the preview to the user.
3. After the user approves, repeat with `"confirm": true`. The reply gives
   `verified` and a `snapshotId`; `projectionlab_rollback` to that snapshot
   removes the copy. Then edit the copy with the targeted write tools.

**Delete a plan.** User: "Delete the Test Scenario plan."

1. `projectionlab_describe_schema` gives the plan's exact id, such as
   `plan_abc123`. Deletion accepts only that id, never a name, and refuses the
   last remaining plan, the plan open on the page and the workspace's baseline
   (Main) plan. If the target is open, switch to another plan with
   `projectionlab_select_plan` first.
2. `projectionlab_delete_plan` with `{"planId": "plan_abc123"}` returns
   `dryRun: true`, the plan name and id, `planCount` such as `2 → 1`, and the
   event counts that go with the plan. Show the preview; wait for the go-ahead.
3. Repeat with `{"planId": "plan_abc123", "confirm": true}`. The reply gives
   `verified` and a `snapshotId`; `projectionlab_rollback` to that snapshot
   restores the deleted plan.

**Undo the last change.** User: "Undo that."

1. `projectionlab_list_snapshots` lists snapshots newest first with `id`,
   `timestamp`, `operation` and `sections`.
2. `projectionlab_rollback` with `{"nBack": 1}` resolves the selector and
   returns `dryRun: true`, the `snapshotId` it picked, its `timestamp`,
   `operation`, and the `sections` it would restore. Show the preview.
3. `projectionlab_diff` with `{"from": {"nBack": 1}}` takes the same selector
   and picks the same snapshot, so its field-level list of what differs from the
   live data shows exactly what that rollback would undo. Show it with the
   preview when the user asks what will come back.
4. After the user approves, repeat with `{"nBack": 1, "confirm": true}`. The
   reply reports `verified: true` (or lists `unverifiedSections` if the
   re-read differed). A confirmed rollback saves the current state first, so
   another `nBack: 1` right after a rollback undoes that rollback.
5. `snapshotId` names one id from the list. `beforeTime` takes an ISO 8601
   time carrying a `Z` or `±HH:MM` offset, such as `2026-11-08T15:30:00Z`,
   and restores the latest snapshot strictly before it; a time with no
   offset is refused.

## Privacy and advice

- Every figure in the plan is private financial data. Do not send, upload,
  publish or paste balances, positions, account identifiers or exports anywhere
  outside the conversation with the user.
- Never reveal `PL_API_KEY` or the WebSocket token.
- Describe the risk in proportion when the user asks. ProjectionLab holds only
  what the user typed in (names, balances, income, expenses, ages, goals,
  notes), with no bank logins, account numbers or live account connections.
  The Plugin API key works only in a tab signed in to the user's own account;
  ProjectionLab has no API that accepts the key on its own. What leaves the
  computer is the plan figures sent to the AI model the user chose. The risk
  worth managing is an unwanted plan edit, which read-only mode, previews and
  snapshots address.
- Help the user improve the plan: point out weak spots, explain the
  tradeoffs, and suggest changes worth trying. Whether a change helps is
  settled by ProjectionLab's results once it is made, on a copy or with the
  user's approval, not by your estimate. Do not recommend specific securities,
  funds or products; the decision belongs to the user. For tax filing or legal
  questions, point the user to a professional. Take current-year tax figures
  from ProjectionLab, not memory; they change annually.
