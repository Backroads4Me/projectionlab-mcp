import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Bridge, type WriteContext, writeContextFields } from "../bridge.js";
import type { SnapshotManager } from "../snapshot.js";
import { requireEditsEnabled } from "../editAccess.js";
import {
  listV5Accounts,
  v5NetWorthContribution,
  type V5AccountEntry,
} from "../currentFinances.js";
import { errorResult, ProjectionLabError } from "../errors.js";
import { toJson } from "../json.js";
import { log } from "../logger.js";
import { findPathChangeMismatches, type PathChangeMismatch, type PathValueChange } from "../pathPatch.js";
import type { PlanObj } from "../plans.js";
import { redactSecrets } from "../redact.js";
import { exportSections } from "../layout.js";
import { assertWritesSupported } from "./writeGuard.js";
import { accountBalancesBatchSummary } from "../changeSummary.js";
import { mergeOutsideChanges } from "../outsideChanges.js";
import { effectsField, includeEffectsArg, readEffectsBaseline } from "../writeEffects.js";

const ACCOUNT_FIELD_CONTEXT = {
  label: "Current Finances account field",
  discoveryTool: "projectionlab_get_current_finances with accountId and listPaths=true",
  example: '{ "balance": 50000 }',
} as const;

const ACCOUNT_FIELDS = ["balance", "costBasis", "value", "purchasePrice"] as const;
type AccountField = (typeof ACCOUNT_FIELDS)[number];

const KIND_FIELDS: Record<string, readonly AccountField[]> = {
  account: ["balance", "costBasis"],
  debt: ["balance"],
  "real-asset": ["value", "purchasePrice"],
};

const KIND_WORDS: Record<string, string> = {
  account: "account",
  debt: "debt",
  "real-asset": "real asset",
};

interface UpdateItem {
  accountIdentifier: string;
  balance?: number;
  costBasis?: number;
  value?: number;
  purchasePrice?: number;
}

interface ResolvedTarget {
  entry: V5AccountEntry;
  /** The changed top-level fields sent to bridge.updateAccount. */
  patch: Record<string, number>;
  changes: Record<string, PathValueChange>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function availableAccounts(entries: V5AccountEntry[]): string {
  const list = entries
    .filter((entry) => !entry.archived)
    .map((entry) => `"${entry.name}" (${entry.id}, ${entry.kind ?? "unknown kind"})`);
  return list.length === 0
    ? "No unarchived Current Finances accounts are available."
    : `Available unarchived Current Finances accounts: ${list.join(", ")}.`;
}

function resolveAccount(entries: V5AccountEntry[], identifier: string): V5AccountEntry {
  const exact = entries.find((entry) => entry.id === identifier || entry.key === identifier);
  if (exact) return exact;

  const unarchived = entries.filter((entry) => !entry.archived);
  const wanted = identifier.toLowerCase();
  const exactName = unarchived.filter((entry) => entry.name.toLowerCase() === wanted);
  const candidates =
    exactName.length > 0
      ? exactName
      : unarchived.filter((entry) => entry.name.toLowerCase().includes(wanted));

  if (candidates.length === 0) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `No Current Finances account matches "${identifier}"`,
      availableAccounts(entries),
    );
  }
  if (candidates.length > 1) {
    const listed = candidates.map((entry) => `"${entry.name}" (${entry.id})`).join(", ");
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `"${identifier}" matches more than one Current Finances account: ${listed}`,
      "Use the exact account ID or a more specific name.",
    );
  }
  return candidates[0];
}

function validateTargetFields(entry: V5AccountEntry, item: UpdateItem): void {
  const supplied = ACCOUNT_FIELDS.filter((field) => item[field] !== undefined);
  if (supplied.length === 0) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `Update for Current Finances account "${entry.name}" (${entry.key}) has no numeric field to change`,
      "Supply at least one of balance, costBasis, value or purchasePrice.",
    );
  }
  const kind = entry.kind ?? "";
  const allowed = Object.hasOwn(KIND_FIELDS, kind) ? KIND_FIELDS[kind] : undefined;
  if (!allowed) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `Current Finances account "${entry.name}" (${entry.key}) has kind "${kind}", which this tool cannot update`,
      "Only accounts of kind account, debt or real-asset can be updated.",
    );
  }
  for (const field of supplied) {
    if (!allowed.includes(field)) {
      const kindWord = Object.hasOwn(KIND_WORDS, kind) ? KIND_WORDS[kind] : kind;
      const hint =
        kind === "account"
          ? "Use balance or costBasis for an account."
          : kind === "debt"
            ? "Use balance for a debt."
            : "Use value or purchasePrice for a real asset.";
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `Current Finances ${kindWord} "${entry.name}" (${entry.key}) cannot update "${field}"`,
        hint,
      );
    }
    if (!Object.hasOwn(entry.account, field)) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `Current Finances ${KIND_WORDS[kind] ?? kind} "${entry.name}" (${entry.key}) has no ${field} field to update`,
        `Inspect the account with projectionlab_get_current_finances using accountId "${entry.key}" and listPaths=true.`,
      );
    }
  }
}

function resolveTargets(entries: V5AccountEntry[], updates: UpdateItem[]): ResolvedTarget[] {
  const seenKeys = new Set<string>();
  const targets: ResolvedTarget[] = [];
  for (const item of updates) {
    const entry = resolveAccount(entries, item.accountIdentifier);
    if (seenKeys.has(entry.key)) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `More than one update targets Current Finances account "${entry.name}" (${entry.key})`,
        "Combine its fields into one update entry.",
      );
    }
    seenKeys.add(entry.key);
    validateTargetFields(entry, item);
    const patch: Record<string, number> = {};
    const changes: Record<string, PathValueChange> = {};
    for (const field of ACCOUNT_FIELDS) {
      const value = item[field];
      if (value === undefined) continue;
      const before = entry.account[field];
      if (before !== value) {
        patch[field] = value;
        changes[field] = { before, after: value };
      }
    }
    targets.push({ entry, patch, changes });
  }
  return targets;
}

function netWorthOf(entries: V5AccountEntry[], overrides: Map<string, PlanObj>): number {
  let total = 0;
  for (const entry of entries) {
    if (entry.archived) continue;
    const account = overrides.get(entry.key) ?? entry.account;
    const contribution = v5NetWorthContribution({ ...entry, account });
    if (contribution !== undefined) total += contribution;
  }
  return total;
}

function renderedAccounts(targets: ResolvedTarget[]): Record<string, unknown>[] {
  return targets.map((target) => ({
    accountId: target.entry.key,
    accountName: target.entry.name,
    kind: target.entry.kind,
    changes: redactSecrets(target.changes, { byName: true }),
  }));
}

export function registerUpdateAccountBalancesTool(
  server: McpServer,
  bridge: Bridge,
  snapshots: SnapshotManager,
) {
  server.registerTool(
    "projectionlab_update_account_balances",
    {
      title: "Update Multiple Current Finances Balances",
      description:
        "Safely updates multiple Current Finances accounts, debts and real assets in one dry-run + confirm cycle, " +
        "matched by exact account ID or by unique case-insensitive name. Supply balance (account/debt), " +
        "costBasis (account, only when the account already has one), value (real asset), or purchasePrice " +
        "(real asset, only when it already has one). One snapshot backs the whole batch. Dry runs validate " +
        "every account and return before/after field changes and the net-worth delta; confirmed writes send " +
        "only changed fields and verify each account.",
      inputSchema: {
        updates: z
          .array(
            z
              .object({
                accountIdentifier: z
                  .string()
                  .trim()
                  .min(1)
                  .describe(
                    "Exact Current Finances account ID or case-insensitive account name (must match one unarchived " +
                      "account uniquely; exact ID also matches archived accounts).",
                  ),
                balance: z
                  .number()
                  .finite()
                  .optional()
                  .describe("New balance in dollars (for kind 'account' or 'debt')."),
                costBasis: z
                  .number()
                  .finite()
                  .optional()
                  .describe("New tax cost basis in dollars (for kind 'account' where costBasis exists)."),
                value: z
                  .number()
                  .finite()
                  .optional()
                  .describe("New market value in dollars (for kind 'real-asset')."),
                purchasePrice: z
                  .number()
                  .finite()
                  .optional()
                  .describe("New purchase price in dollars (for kind 'real-asset')."),
              })
              .strict(),
          )
          .min(1)
          .max(100),
        includeEffects: includeEffectsArg,
        confirm: z
          .boolean()
          .default(false)
          .describe("Set to true to execute. Default false returns a dry-run preview."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ updates, confirm, includeEffects }) => {
      try {
        await requireEditsEnabled(bridge);
        await assertWritesSupported(bridge, ["updateAccount"]);
        const exportData = await bridge.exportData({ fresh: true });
        const { currentFinances } = exportSections(exportData);
        const entries = listV5Accounts(currentFinances);
        const targets = resolveTargets(entries, updates as UpdateItem[]);

        const overrides = new Map<string, PlanObj>();
        for (const target of targets) {
          if (Object.keys(target.changes).length > 0) {
            overrides.set(target.entry.key, { ...target.entry.account, ...target.patch });
          }
        }
        const netWorthBefore = netWorthOf(entries, new Map());
        const netWorthAfter = netWorthOf(entries, overrides);
        const changedTargets = targets.filter((target) => Object.keys(target.changes).length > 0);
        const updatedAccountCount = changedTargets.length;
        const unchangedAccountCount = targets.length - updatedAccountCount;
        const accounts = renderedAccounts(targets);
        const renderedForSummary = targets.map((target) => ({
          accountName: target.entry.name,
          kind: target.entry.kind,
          changes: redactSecrets(target.changes, { byName: true }),
        }));
        const summary = accountBalancesBatchSummary({ accounts: renderedForSummary });
        const base = {
          ...writeContextFields(undefined),
          operation: "updateAccountBalances",
          updatedAccountCount,
          unchangedAccountCount,
          netWorthBefore,
          netWorthAfter,
          netWorthChange: netWorthAfter - netWorthBefore,
          accounts,
          summary,
        };

        if (!confirm) {
          return {
            content: [
              {
                type: "text",
                text: toJson({
                  dryRun: true,
                  ...base,
                  warning:
                    updatedAccountCount === 0
                      ? "All supplied values already match the accounts - nothing would change."
                      : `This will update ${updatedAccountCount} Current Finances account(s). Set confirm=true to proceed.`,
                }),
              },
            ],
          };
        }

        if (changedTargets.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: toJson({
                  success: true,
                  ...base,
                  verified: true,
                  message: "All supplied values already match the accounts; no mutation was sent.",
                }),
              },
            ],
          };
        }

        const effectsBaseline = includeEffects ? await readEffectsBaseline(bridge) : undefined;
        const snapshot = await snapshots.create("updateAccountBalances", ["currentFinances"], {
          currentFinances,
        });
        log.info(
          "updateAccountBalances",
          `Updating ${changedTargets.length} Current Finances account(s)`,
        );

        const applied: ResolvedTarget[] = [];
        let written: WriteContext = {};
        try {
          for (const target of changedTargets) {
            const write = () => bridge.updateAccount(target.entry.key, target.patch, undefined);
            if (applied.length === 0) {
              written = (await snapshots.guard(snapshot, write)) ?? {};
            } else {
              const latest: WriteContext | void = await write();
              written = { ...latest, outsideChanges: mergeOutsideChanges(written.outsideChanges, latest?.outsideChanges) };
            }
            applied.push(target);
          }
        } catch (err) {
          if (applied.length === 0) throw err;
          const failed = changedTargets[applied.length];
          const succeeded = applied.map((target) => `"${target.entry.name}" (${target.entry.key})`);
          const failedText = failed ? `"${failed.entry.name}" (${failed.entry.key})` : "a later account";
          throw new ProjectionLabError(
            "UNKNOWN",
            `Current Finances batch update stopped partway through: succeeded ${succeeded.join(", ")}; ` +
              `failed on ${failedText}. Snapshot "${snapshot.id}" was saved.`,
            `Roll back with projectionlab_rollback using snapshotId "${snapshot.id}", then inspect Current Finances.`,
            { snapshotId: snapshot.id, succeeded: applied.map((target) => target.entry.key), failed: failed?.entry.key },
          );
        }

        let verified: boolean | undefined;
        const verificationIssues: (PathChangeMismatch & { accountId: string; accountName: string })[] = [];
        try {
          await sleep(1000);
          const freshData = await bridge.exportData({ fresh: true });
          const fresh = exportSections(freshData);
          const freshEntries = listV5Accounts(fresh.currentFinances);
          for (const target of changedTargets) {
            const freshEntry = freshEntries.find((entry) => entry.key === target.entry.key);
            const issues = findPathChangeMismatches(
              freshEntry?.account,
              target.changes,
              ACCOUNT_FIELD_CONTEXT,
            );
            for (const issue of issues) {
              verificationIssues.push({
                ...issue,
                accountId: target.entry.key,
                accountName: target.entry.name,
              });
            }
          }
          verified = verificationIssues.length === 0;
        } catch (err) {
          log.warn("updateAccountBalances", `Post-write verification failed: ${err}`);
        }

        return {
          content: [
            {
              type: "text",
              text: toJson({
                success: true,
                ...writeContextFields(written),
                ...(await effectsField(bridge, effectsBaseline, written)),
                ...base,
                verified,
                ...(verified === false
                  ? { verificationIssues: redactSecrets(verificationIssues, { byName: true }) }
                  : {}),
                snapshotId: snapshot.id,
                message:
                  verified === true
                    ? "Current Finances account balances updated and verified. Snapshot saved automatically."
                    : verified === false
                      ? `Account balances were sent but these fields did not verify: ${verificationIssues
                          .map((issue) => `${issue.accountId}.${issue.path}`)
                          .join(", ")}. A snapshot was saved; inspect Current Finances and roll back if needed.`
                      : "Account balances were sent but verification could not run. A snapshot was saved; inspect Current Finances and roll back if needed.",
              }),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
