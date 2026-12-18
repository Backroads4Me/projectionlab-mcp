// Batch Current Finances balance updates: resolution, kind rules, net-worth
// delta, one snapshot for the batch, and partial-failure reporting.
//
// Run: npm run build && node --test test/update-account-balances.test.mjs

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { v5Export } from "./fixtures/v5-export.mjs";

process.env.PL_API_KEY = "test-api-key";
process.env.PL_SNAPSHOT_DIR = join(mkdtempSync(join(tmpdir(), "plmcp-balances-")), "snapshots");
process.env.LOG_LEVEL = "error";

const { registerUpdateAccountBalancesTool } = await import(
  "../dist/tools/updateAccountBalances.js"
);

function v5Bridge(state = v5Export(), failKey = null) {
  const writes = [];
  const finances = () => state.documents.currentFinances;
  const refuse = (name) => async () => {
    throw new Error(`${name} must not be called`);
  };
  return {
    state,
    writes,
    async editAccess() {
      return "enabled";
    },
    async apiContract() {
      return 2;
    },
    async exportData() {
      return structuredClone(state);
    },
    async updateAccount(accountId, data, force) {
      writes.push({ name: "updateAccount", accountId, data: structuredClone(data), force });
      if (accountId === failKey) throw new Error(`simulated failure for ${accountId}`);
      const account = finances().accounts[accountId];
      if (!account) throw new Error(`No account matches id "${accountId}".`);
      if (!force) {
        for (const key of Object.keys(data)) {
          if (!(key in account)) throw new Error(`No matching property for assignment: ${key}`);
        }
      }
      Object.assign(account, structuredClone(data));
    },
    async restoreCurrentFinances(submitted) {
      writes.push({ name: "restoreCurrentFinances", submitted: structuredClone(submitted) });
      const next = structuredClone(submitted);
      next.accounts = { ...finances().accounts, ...next.accounts };
      next.lastUpdated = (finances().lastUpdated ?? 0) + 1;
      state.documents.currentFinances = next;
    },
    restorePlans: refuse("restorePlans"),
    restorePlansIfUnchanged: refuse("restorePlansIfUnchanged"),
    restoreSettings: refuse("restoreSettings"),
  };
}

function snapshotStore() {
  const created = [];
  return {
    created,
    guard: (_snapshot, write) => write(),
    async create(operation, sections, data) {
      const snapshot = {
        id: `snap-${created.length + 1}`,
        timestamp: new Date(created.length).toISOString(),
        operation,
        sections,
        layout: "v5",
        data: structuredClone(data),
      };
      created.push(snapshot);
      return snapshot;
    },
  };
}

function tool(bridge, snapshots) {
  const map = new Map();
  const server = {
    registerTool(name, _definition, handler) {
      map.set(name, handler);
    },
  };
  registerUpdateAccountBalancesTool(server, bridge, snapshots);
  return async (input) => JSON.parse((await map.get("projectionlab_update_account_balances")(input)).content[0].text);
}

test("batch dry run resolves IDs and unique names, validates kinds, and computes net-worth delta", async () => {
  const bridge = v5Bridge();
  const snapshots = snapshotStore();
  const call = tool(bridge, snapshots);
  const result = await call({
    updates: [
      { accountIdentifier: "Brokerage", balance: 60_000 },
      { accountIdentifier: "work 401k", costBasis: 5_000 },
      { accountIdentifier: "land loan", balance: 50_000 },
      { accountIdentifier: "acct_old_savings", balance: 100 },
    ],
  });
  assert.equal(result.dryRun, true, JSON.stringify(result));
  assert.equal(result.operation, "updateAccountBalances");
  assert.equal(result.updatedAccountCount, 4);
  assert.equal(result.unchangedAccountCount, 0);
  assert.equal(result.netWorthBefore, 130_000);
  assert.equal(result.netWorthAfter, 150_000);
  assert.equal(result.netWorthChange, 20_000);
  assert.deepEqual(
    result.accounts.map((a) => a.accountId),
    ["acct_brokerage", "acct_401k", "debt_land_loan", "acct_old_savings"],
  );
  assert.deepEqual(result.accounts[0].changes, { balance: { before: 50_000, after: 60_000 } });
  assert.deepEqual(result.accounts[1].changes, { costBasis: { before: 0, after: 5_000 } });
  assert.deepEqual(result.accounts[2].changes, { balance: { before: 60_000, after: 50_000 } });
  assert.match(result.summary, /Brokerage/);
  assert.match(result.summary, /Balance: .*50,000.*60,000/);
  assert.match(result.warning, /Set confirm=true/);
  assert.deepEqual(bridge.writes, []);
  assert.deepEqual(snapshots.created, []);
});

test("batch refuses ambiguous identifiers, missing accounts, duplicate targets and wrong fields", async () => {
  const bridge = v5Bridge();
  const call = tool(bridge, snapshotStore());
  const expectError = async (updates, pattern) => {
    const result = await call({ updates });
    assert.equal(result.error, "INVALID_INPUT", JSON.stringify(result));
    assert.match(result.message, pattern);
  };

  await expectError([{ accountIdentifier: "a", balance: 1 }], /matches more than one Current Finances account/);
  await expectError([{ accountIdentifier: "Nonexistent", balance: 1 }], /No Current Finances account matches/);
  const noMatch = await call({ updates: [{ accountIdentifier: "Nonexistent", balance: 1 }] });
  assert.match(noMatch.suggestion, /Available unarchived Current Finances accounts/);
  await expectError(
    [
      { accountIdentifier: "Brokerage", balance: 1 },
      { accountIdentifier: "acct_brokerage", balance: 2 },
    ],
    /More than one update targets/,
  );
  await expectError([{ accountIdentifier: "Brokerage", value: 1 }], /cannot update "value"/);
  await expectError([{ accountIdentifier: "asset_land", balance: 1 }], /cannot update "balance"/);
  await expectError([{ accountIdentifier: "debt_land_loan", costBasis: 1 }], /cannot update "costBasis"/);
  await expectError(
    [{ accountIdentifier: "acct_401k", purchasePrice: 1 }],
    /cannot update "purchasePrice"/,
  );
  await expectError(
    [{ accountIdentifier: "Brokerage", balance: 1, costBasis: 2, value: 3 }],
    /cannot update "value"/,
  );
  assert.deepEqual(bridge.writes, []);
});

test("confirmed batch takes one snapshot, updates changed fields only, and verifies", async () => {
  const bridge = v5Bridge();
  const snapshots = snapshotStore();
  const call = tool(bridge, snapshots);
  const original = structuredClone(bridge.state.documents.currentFinances);
  const result = await call({
    updates: [
      { accountIdentifier: "Brokerage", balance: 60_000, costBasis: 40_000 },
      { accountIdentifier: "Land Loan", balance: 50_000 },
    ],
    confirm: true,
  });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.verified, true, JSON.stringify(result));
  assert.equal(result.updatedAccountCount, 2);
  assert.equal(result.netWorthChange, 20_000);
  assert.equal(result.snapshotId, "snap-1");
  assert.deepEqual(bridge.writes, [
    { name: "updateAccount", accountId: "acct_brokerage", data: { balance: 60_000 }, force: undefined },
    { name: "updateAccount", accountId: "debt_land_loan", data: { balance: 50_000 }, force: undefined },
  ]);
  assert.equal(snapshots.created.length, 1);
  assert.deepEqual(snapshots.created[0].operation, "updateAccountBalances");
  assert.deepEqual(snapshots.created[0].sections, ["currentFinances"]);
  assert.deepEqual(snapshots.created[0].data.currentFinances, original);
  assert.equal(bridge.state.documents.currentFinances.accounts.acct_brokerage.balance, 60_000);
  assert.equal(bridge.state.documents.currentFinances.accounts.debt_land_loan.balance, 50_000);
});

test("confirmed batch with no actual changes skips snapshots and writes", async () => {
  const bridge = v5Bridge();
  const snapshots = snapshotStore();
  const call = tool(bridge, snapshots);
  const result = await call({
    updates: [{ accountIdentifier: "Brokerage", balance: 50_000 }],
    confirm: true,
  });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.verified, true);
  assert.equal(result.updatedAccountCount, 0);
  assert.equal(result.unchangedAccountCount, 1);
  assert.equal(result.netWorthChange, 0);
  assert.match(result.summary, /Nothing changes/);
  assert.deepEqual(bridge.writes, []);
  assert.deepEqual(snapshots.created, []);
});

test("partial batch failure reports what succeeded, what failed, and the snapshot to roll back", async () => {
  const bridge = v5Bridge(v5Export(), "asset_land");
  const snapshots = snapshotStore();
  const call = tool(bridge, snapshots);
  const result = await call({
    updates: [
      { accountIdentifier: "Brokerage", balance: 60_000 },
      { accountIdentifier: "asset_land", value: 130_000 },
    ],
    confirm: true,
  });
  assert.equal(result.error, "UNKNOWN", JSON.stringify(result));
  assert.match(result.message, /succeeded "Brokerage" \(acct_brokerage\)/);
  assert.match(result.message, /failed on "Land" \(asset_land\)/);
  assert.match(result.message, /Snapshot "snap-1"/);
  assert.match(result.suggestion, /projectionlab_rollback/);
  assert.deepEqual(result.details, { snapshotId: "snap-1", succeeded: ["acct_brokerage"], failed: "asset_land" });
  assert.equal(bridge.writes.length, 2);
  assert.equal(bridge.state.documents.currentFinances.accounts.acct_brokerage.balance, 60_000);
  assert.equal(snapshots.created.length, 1);
});
