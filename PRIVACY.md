# Privacy Policy: MCP Bridge for ProjectionLab

This policy covers the **MCP Bridge for ProjectionLab** browser extension
(Chrome Web Store and Firefox Add-ons) and the `projectionlab-mcp` server it
connects to. Both are open source at
<https://github.com/Backroads4Me/projectionlab-mcp>. The project is
independent and is not affiliated with or endorsed by ProjectionLab.

## Summary

- The extension sends data to one place: a server on your own computer, at
  `ws://127.0.0.1` (loopback), which you install and run yourself.
- The developer runs no servers and receives no data. There is no analytics,
  telemetry, advertising, tracking, or crash reporting.
- Nothing is sold, and nothing about you or your plan data is shared with the
  developer or any third party.
- ProjectionLab data is only what you entered in ProjectionLab: account names,
  balances, income, expenses, ages, goals, and notes. It contains no bank
  logins, account numbers, or live connections to financial institutions.
- The Plugin API key works only inside a browser tab signed in to your own
  ProjectionLab account. ProjectionLab offers no API that accepts the key on
  its own.
- When the server starts, it makes one request to
  `https://registry.npmjs.org` to read the latest release number of
  `projectionlab-mcp`. The request contains no personal, plan, or
  configuration data; npm sees the IP address of your computer, as it does
  whenever `npx` installs the package. Set `PL_UPDATE_CHECK=false` to turn
  the check off entirely.

## What the extension does

The extension relays requests between the `projectionlab-mcp` server running on
your computer and the ProjectionLab tab (`https://app.projectionlab.com`, or
`https://ea.projectionlab.com` for ProjectionLab Early Access once you
allow it) in which you are already signed in. For each request from the local server, it
calls ProjectionLab's Plugin API inside that tab and returns the result to the
local server.

## Data the extension handles

| Data | Where it comes from | Where it goes |
| --- | --- | --- |
| Your ProjectionLab data (plans, accounts, balances, income, expenses, and other details you entered in ProjectionLab) and the projection and Chance of Success results ProjectionLab computed from it | ProjectionLab's Plugin API and the ProjectionLab app in your signed-in tab | The local server at `127.0.0.1` only |
| Your ProjectionLab Plugin API key | The local server, which reads it from your own configuration | Passed to the Plugin API in your ProjectionLab tab for each request. The extension never stores it. |
| The local server's port and shared token, the auto-open setting, and the Enable agent plan edits setting | You enter them on the options page | Stored in the browser's extension storage on your computer. The token is sent only to the local server, to authenticate the connection. |
| Connection status and the last error message | The extension itself | Stored in the browser's extension storage, to show on the options page and toolbar icon |
| The connected server's release version (`serverVersion`) | The local server's handshake reply | Stored in the browser's extension storage, to show on the options page when the two releases differ |
| A random installation id (`instanceId`) and the time you last pressed Save (`connectRequestedAt`) | The extension generates the id on first use; the time is recorded when you save the options page | Stored in the browser's extension storage. The id identifies this browser to the local server, so the browser you are using is not displaced by another one; it is random, carries no personal information, and goes only to `127.0.0.1` |

The extension does not read your browsing history, does not access any site
other than `https://app.projectionlab.com` and, only if you allow it on the
options page, `https://ea.projectionlab.com`, and does not read the content of
ProjectionLab pages beyond what the local server asks for: Plugin API results,
and selected fields of the projection, Chance of Success, and comparison
results ProjectionLab has computed for the plan open in the tab. It reads
those results only within a fixed list of ProjectionLab's app data built into
the extension, drops fields with secret-sounding names (such as `apiKey` or
`password`) in the page, and, for an account without all of ProjectionLab's
features, returns no result figures. To have those results computed, it can
open the plan overview or Chance of Success screen and press Run there, as
you would.

## Where your data goes after the local server

The `projectionlab-mcp` server passes ProjectionLab data to the AI assistant
(MCP host) that you connected it to, so the assistant can answer your
questions or make changes you request. If that assistant uses a cloud AI
model, the data reaches that model's provider, under that provider's privacy
policy and your agreement with them. You choose the assistant; this project
has no relationship with it and receives nothing from it.

The server also stores, on your computer only:

- pre-change snapshots of plan data, with secrets removed, so a change can be
  undone (`~/.projectionlab-mcp/snapshots` unless you set `PL_SNAPSHOT_DIR`);
- copies of results too large to return in the conversation, so you or the
  assistant can read them from disk (`~/.projectionlab-mcp/exports`);
- a print-ready copy of each plan report and settings report you ask for,
  holding that report's plan figures, owner-only, so you can open it in a
  browser to print or save as PDF (`~/.projectionlab-mcp/reports`);
- the shared token (`~/.projectionlab-mcp/ws-token`).

ProjectionLab itself handles your account and data under its own privacy
policy. The Plugin API calls and results reads the extension makes run in
ProjectionLab's page, under your own session.

## Retention and deletion

- Extension settings stay in your browser until you remove the extension,
  which deletes them.
- The server deletes snapshots, large-result export files and report copies
  older than 30 days. You can delete them, or the whole
  `~/.projectionlab-mcp/` folder, at any time.

## Permissions

- **Access to `https://app.projectionlab.com/*`**: to find your ProjectionLab
  tab and call its Plugin API.
- **Optional access to `https://ea.projectionlab.com/*`**: the same, for an
  account on ProjectionLab Early Access. The browser grants it only when
  you press **Allow ea.projectionlab.com** on the options page, and you can
  remove it there at any time.
- **`scripting`**: to run the Plugin API call inside that tab, read the
  results ProjectionLab computed there, and open the results screens or press
  Run when the local server asks.
- **`storage`**: to remember the port, token, and settings.
- **`alarms`**: to retry the connection to the local server periodically.

## Children

The extension is not directed at children and collects nothing from anyone.

## Changes

Changes to this policy are published in this file, and its history is visible
in the repository.

## Contact

Open an issue at <https://github.com/Backroads4Me/projectionlab-mcp/issues>.
