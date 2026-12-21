import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Bridge } from "../bridge.js";
import {
  resolveSnapshot,
  type SnapshotManager,
  type SnapshotSelectorArgs,
} from "../snapshot.js";
import { ProjectionLabError, errorResult } from "../errors.js";
import { toJson } from "../json.js";
import { textOrFile } from "../largeOutput.js";
import { redactSecrets } from "../redact.js";
import {
  FIELD_CHANGE_CAP,
  createDiffBudget,
  diffPlanPair,
  diffSectionData,
  planKey,
} from "../diff.js";
import {
  PLAN_SECTIONS,
  resolvePlanIndex,
  planNotFoundError,
  type PlanObj,
  type PlanSection,
} from "../plans.js";
import type { Snapshot } from "../types/projectionlab.js";
import { assertSnapshotLayout, exportSections } from "../layout.js";

/** The data areas a snapshot can hold and this tool knows how to compare. */
const COMPARED_SECTIONS: readonly string[] = [
  "plans",
  "currentFinances",
  "progress",
  "accountHistory",
  "settings",
];

/** Read a snapshot section. */
function getSnapshotSection(snapshot: Snapshot, name: string): unknown {
  return snapshot.data[name];
}

function describeSnapshot(snapshot: Snapshot) {
  return {
    source: "snapshot" as const,
    snapshotId: snapshot.id,
    timestamp: snapshot.timestamp,
    operation: snapshot.operation,
    sections: snapshot.sections,
  };
}

function plansOf(...values: unknown[]): unknown[] {
  return values.flatMap((value) => (Array.isArray(value) ? value : []));
}

const selectorSchema = z
  .object({
    snapshotId: z
      .string()
      .optional()
      .describe("Exact snapshot ID from projectionlab_list_snapshots."),
    nBack: z
      .number()
      .optional()
      .describe(
        "Snapshots back (positive integer, 1 = newest, matching projectionlab_list_snapshots order).",
      ),
    beforeTime: z
      .string()
      .optional()
      .describe(
        "Latest snapshot strictly before an ISO 8601 time with explicit Z or ±HH:MM offset.",
      ),
  })
  .strict();

/** Everything the tool accepts, before the mode check narrows it. */
interface DiffArgs {
  from?: SnapshotSelectorArgs;
  to?: SnapshotSelectorArgs;
  planIdentifier?: string;
  planA?: string;
  planB?: string;
  section?: PlanSection;
  pathsOnly?: boolean;
}

/**
 * The tool compares one data set at two points in time (`time`) or two
 * different plans side by side (`plans`). Which one is asked for decides which
 * arguments are required, and the two modes share no argument, so a mixed call
 * is refused with what to drop rather than guessed at.
 */
function requireMode(
  args: DiffArgs,
): { mode: "time" } | { mode: "plans"; planA: string; planB: string } {
  if (args.planA === undefined && args.planB === undefined) {
    if (args.from === undefined) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        "No from snapshot selector supplied",
        "Supply from with exactly one of snapshotId, nBack or beforeTime to compare a snapshot against another snapshot or the live data, or supply planA and planB together to compare two plans",
      );
    }
    return { mode: "time" };
  }
  if (args.planA === undefined || args.planB === undefined) {
    const missing = args.planA === undefined ? "planA" : "planB";
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `planA and planB compare two plans together, and ${missing} is missing`,
      "Name both plans, or drop planA and planB to compare a snapshot against another snapshot or the live data",
    );
  }
  const { planA, planB } = args;
  for (const name of ["to", "planIdentifier"] as const) {
    if (args[name] !== undefined) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `planA and planB compare two plans, and ${name} belongs to the points-in-time comparison`,
        `Drop ${name}. planA and planB read both plans from the live app, or from one snapshot with from. Compare points in time with from and to alone`,
      );
    }
  }
  return { mode: "plans", planA, planB };
}

/** A missing plan names the side it was asked for, so the fix is unambiguous. */
function planSideNotFoundError(
  plans: unknown[],
  identifier: string,
  side: "planA" | "planB",
): ProjectionLabError {
  const notFound = planNotFoundError(plans, identifier);
  const position = side === "planA" ? "first" : "second";
  return new ProjectionLabError(
    "INVALID_INPUT",
    `${notFound.message} for ${side}`,
    `${side}'s values are reported ${position} in each "A → B" pair. ${notFound.suggestion}`,
  );
}

/** A plan-to-plan request whose two plan identifiers are present. */
interface PairRequest {
  planA: string;
  planB: string;
  from?: SnapshotSelectorArgs;
  section?: PlanSection;
  pathsOnly?: boolean;
}

/** How a plan is named to the user: its name, falling back to its id. */
function planLabel(plan: unknown): string {
  const obj = (plan ?? {}) as PlanObj;
  return String(obj.name ?? obj.id ?? "unnamed");
}

const DIFF_SNAPSHOT_FIX =
  "Compare snapshots taken from ProjectionLab 5, or drop the snapshot to compare against ProjectionLab now. Nothing was compared.";

export function registerDiffTool(
  server: McpServer,
  bridge: Bridge,
  snapshots: SnapshotManager,
) {
  /** The plans a plan-to-plan comparison reads, and where they came from. */
  async function readPlansForPair(from?: SnapshotSelectorArgs): Promise<{
    plans: unknown[];
    readFrom: Record<string, unknown>;
  }> {
    if (from) {
      const snapshot = await resolveSnapshot(snapshots, from, "from snapshot");
      assertSnapshotLayout(snapshot.layout, DIFF_SNAPSHOT_FIX);
      const stored = snapshot.data.plans;
      if (!Array.isArray(stored)) {
        throw new ProjectionLabError(
          "INVALID_INPUT",
          `The snapshot "${snapshot.id}" holds no plans data`,
          "Drop from to compare the plans in ProjectionLab now, or pick a snapshot whose sections include plans; projectionlab_list_snapshots shows what each snapshot holds",
        );
      }
      return {
        plans: stored,
        readFrom: describeSnapshot(snapshot),
      };
    }
    const live = await bridge.exportData({ fresh: true });
    const plans = exportSections(live).plans;
    if (plans.length === 0) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        "No plans found in ProjectionLab",
        "Create the plans in ProjectionLab first, or name two saved plans with from",
      );
    }
    return {
      plans,
      readFrom: {
        source: "live" as const,
        readAt: new Date().toISOString(),
        note: "both plans read from ProjectionLab when this diff ran",
      },
    };
  }

  /** Compare two different plans field by field, planA's values reported first. */
  async function comparePlans(args: PairRequest) {
    const budget = createDiffBudget({
      pathsOnly: args.pathsOnly === true,
    });
    const { plans, readFrom } = await readPlansForPair(args.from);
    const indexA = resolvePlanIndex(plans, args.planA);
    if (indexA === -1) {
      throw planSideNotFoundError(plans, args.planA, "planA");
    }
    const indexB = resolvePlanIndex(plans, args.planB);
    if (indexB === -1) {
      throw planSideNotFoundError(plans, args.planB, "planB");
    }
    if (indexA === indexB) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `planA and planB both name the same plan ("${planLabel(plans[indexA])}")`,
        "Name two different plans; projectionlab_describe_schema lists them by name and ID",
      );
    }

    const pair = diffPlanPair(
      plans[indexA] as PlanObj,
      plans[indexB] as PlanObj,
      budget,
      args.section,
    );
    const result = {
      mode: "plans" as const,
      planA: pair.a,
      planB: pair.b,
      readFrom,
      ...(args.section ? { section: args.section } : {}),
      ...(args.pathsOnly ? { pathsOnly: true } : {}),
      changed: pair.changed,
      ...(pair.changed
        ? {}
        : {
            message:
              "No differences in the fields compared. The plan's own id and name, each event's own id and random key, and the computed fields (lastUpdated, simKey, meta) are excluded, and a reference to another event of the same plan is compared by the event it names, so a plan rebuilt by hand reads as unchanged.",
          }),
      planSettings: pair.settings,
      ...(pair.sections ? { sections: pair.sections } : {}),
      ...(pair.changedSections
        ? { changedSections: pair.changedSections }
        : {}),
      fieldChangeCap: budget.fieldChangeCap,
      ...(budget.omittedFieldChanges > 0
        ? { omittedFieldChanges: budget.omittedFieldChanges }
        : {}),
      ...(budget.omittedEntries > 0
        ? { omittedEntries: budget.omittedEntries }
        : {}),
    };

    const redacted = redactSecrets(result, { byName: true });
    const json = toJson(redacted);
    // A spilled result keeps the facts that name the comparison; the
    // sections themselves stay in the file it points at.
    const { sections: _sections, ...summary } = redacted;
    return {
      content: [
        { type: "text" as const, text: await textOrFile(json, "diff", summary) },
      ],
    };
  }

  server.registerTool(
    "projectionlab_diff",
    {
      title: "Diff Snapshots Over Time, or Two Plans Against Each Other",
      description:
        "Read-only field-level diff (never writes or snapshots; works while plan edits are off). " +
        "Two modes: " +
        "(1) Points in time: pass `from` (required snapshot) and optional `to` (snapshot, or omit for live data) " +
        "to verify a write or preview what projectionlab_rollback would undo; narrow plans with planIdentifier and section. " +
        "Compares overlapping saved sections (plans, Current Finances rows by id, settings, progress, accountHistory), omitting computed plan fields (lastUpdated, simKey, meta), and reports " +
        "dot-path \"before → after\" changes usable with projectionlab_get_plan_section or projectionlab_update_plan_event. " +
        "(2) Two plans: pass `planA` and `planB` (never with `to` or `planIdentifier`; optional `from` reads both from one snapshot) " +
        "to compare two plans, matching events by name plus occurrence and normalizing plan/event IDs, random keys, and same-plan milestone references so a hand-rebuilt plan matches its original. " +
        `Output is capped at ${FIELD_CHANGE_CAP} field changes; credentials are [REDACTED].`,
      inputSchema: {
        from: selectorSchema
          .optional()
          .describe(
            "Baseline snapshot (supply one of snapshotId, nBack, or beforeTime). Required for points-in-time diffs; optional with planA/planB to read both plans from that snapshot.",
          ),
        to: selectorSchema
          .optional()
          .describe(
            "Comparison snapshot (one of snapshotId, nBack, or beforeTime), or omit for live ProjectionLab data. Points-in-time mode only.",
          ),
        planIdentifier: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(
            "Filter points-in-time diff to one plan by name (case-insensitive exact or unique partial match) or exact ID. Never combine with planA/planB.",
          ),
        planA: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(
            "First plan in a plan-to-plan diff (case-insensitive exact or unique partial name, or exact ID). Must be paired with planB; never combine with to or planIdentifier.",
          ),
        planB: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(
            "Second plan in a plan-to-plan diff (case-insensitive exact or unique partial name, or exact ID), paired with planA.",
          ),
        section: z
          .enum(PLAN_SECTIONS)
          .optional()
          .describe("Compare one plan section only (plan settings outside sections are still compared)."),
        pathsOnly: z
          .boolean()
          .optional()
          .describe("Report differing paths without values for privacy."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const request = requireMode(args);
        if (request.mode === "plans") {
          return await comparePlans({
            planA: request.planA,
            planB: request.planB,
            from: args.from,
            section: args.section,
            pathsOnly: args.pathsOnly,
          });
        }
        // The points-in-time mode: one data set read at two moments.
        const { from = {}, to, planIdentifier, section } = args;
        const fromSnapshot = await resolveSnapshot(
          snapshots,
          from,
          "from snapshot",
        );
        const toSnapshot = to
          ? await resolveSnapshot(snapshots, to, "to snapshot")
          : null;

        const live = toSnapshot ? null : await bridge.exportData({ fresh: true });

        assertSnapshotLayout(fromSnapshot.layout, DIFF_SNAPSHOT_FIX);
        if (toSnapshot) assertSnapshotLayout(toSnapshot.layout, DIFF_SNAPSHOT_FIX);

        // Against the live data every section the from snapshot holds is
        // available; against another snapshot, only the sections both hold.
        const comparedSections = fromSnapshot.sections.filter(
          (name) =>
            COMPARED_SECTIONS.includes(name) &&
            (toSnapshot === null || toSnapshot.sections.includes(name)),
        );

        const notCompared: { section: string; reason: string }[] = [];
        const mentioned = new Set([
          ...fromSnapshot.sections,
          ...(toSnapshot ? toSnapshot.sections : []),
        ]);
        for (const name of [...mentioned].sort()) {
          if (comparedSections.includes(name)) continue;
          if (!COMPARED_SECTIONS.includes(name)) {
            notCompared.push({
              section: name,
              reason: "this tool does not compare that section",
            });
          } else if (!fromSnapshot.sections.includes(name)) {
            notCompared.push({
              section: name,
              reason: "the from snapshot does not hold it",
            });
          } else {
            notCompared.push({
              section: name,
              reason: "the to snapshot does not hold it",
            });
          }
        }

        if (comparedSections.length === 0) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            toSnapshot
              ? `The two snapshots share no comparable data section; from holds [${fromSnapshot.sections.join(", ")}] and to holds [${toSnapshot.sections.join(", ")}]`
              : `The from snapshot holds no comparable data section: [${fromSnapshot.sections.join(", ")}]`,
            "Compare a snapshot whose sections overlap, or diff against the live data by omitting to. Snapshots record the sections they saved; projectionlab_list_snapshots shows them",
          );
        }

        // `to` is either a snapshot or the live export; one reader covers both.
        const liveSections = live ? exportSections(live) : null;
        const newerValue = (name: string): unknown => {
          if (toSnapshot) return getSnapshotSection(toSnapshot, name);
          if (!liveSections) return undefined;
          switch (name) {
            case "plans":
              return liveSections.plans;
            case "currentFinances":
              return liveSections.currentFinances;
            case "settings":
              return liveSections.settings;
            case "progress":
              return liveSections.progress;
            case "accountHistory":
              return liveSections.accountHistory;
            default:
              return undefined;
          }
        };

        const olderValue = (name: string): unknown =>
          getSnapshotSection(fromSnapshot, name);

        // A section one side carries no data for is not a difference, it is
        // nothing to compare: rollback skips such a section rather than
        // restoring nothing, so diffing it would report every field as
        // "(absent)" and describe a change no rollback would make.
        const compared: {
          section: string;
          before: unknown;
          after: unknown;
        }[] = [];
        for (const name of comparedSections) {
          const before = olderValue(name);
          const after = newerValue(name);
          if (before === undefined) {
            notCompared.push({
              section: name,
              reason: "the from snapshot holds no data for it",
            });
            continue;
          }
          if (after === undefined) {
            notCompared.push({
              section: name,
              reason: toSnapshot
                ? "the to snapshot holds no data for it"
                : "the live export returned no such section",
            });
            continue;
          }
          compared.push({ section: name, before, after });
        }

        if (compared.length === 0) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            `Both sides list [${comparedSections.join(", ")}] but no section carries data on both sides`,
            "Confirm what the snapshot saved with projectionlab_list_snapshots and read the current data with projectionlab_export_data",
          );
        }

        const wantsPlans = compared.some((entry) => entry.section === "plans");
        if (section && !wantsPlans) {
          throw new ProjectionLabError(
            "INVALID_INPUT",
            `section "${section}" narrows the plans comparison, but no plans data is being compared`,
            `Drop section, or pick a snapshot whose sections include plans; projectionlab_list_snapshots shows what each snapshot holds`,
          );
        }

        const newerPlans = wantsPlans ? plansOf(newerValue("plans")) : [];

        let planOnlyKey: string | undefined;
        if (planIdentifier) {
          if (!wantsPlans) {
            throw new ProjectionLabError(
              "INVALID_INPUT",
              `planIdentifier "${planIdentifier}" narrows the plans comparison, but no plans data is being compared`,
              "Drop planIdentifier, or pick a snapshot whose sections include plans; projectionlab_list_snapshots shows what each snapshot holds",
            );
          }
          const olderPlans = plansOf(olderValue("plans"));
          const beforeIndex = resolvePlanIndex(olderPlans, planIdentifier);
          const afterIndex = resolvePlanIndex(newerPlans, planIdentifier);
          const match =
            beforeIndex !== -1
              ? olderPlans[beforeIndex]
              : afterIndex !== -1
                ? newerPlans[afterIndex]
                : undefined;
          if (match === undefined) {
            const byKey = new Map(
              plansOf(olderPlans, newerPlans).map((plan) => [
                planKey(plan),
                plan,
              ]),
            );
            throw planNotFoundError([...byKey.values()], planIdentifier);
          }
          planOnlyKey = planKey(match);
        }

        const budget = createDiffBudget({
          pathsOnly: args.pathsOnly === true,
        });
        const sections: Record<string, unknown> = {};
        let changed = false;
        for (const entry of compared) {
          const payload = diffSectionData(
            entry.section,
            entry.before,
            entry.after,
            budget,
            {
              planSection:
                entry.section === "plans" ? section : undefined,
              planOnlyKey:
                entry.section === "plans" ? planOnlyKey : undefined,
            },
          );
          sections[entry.section] = payload;
          if (payload.changed) changed = true;
        }

        const result = {
          from: describeSnapshot(fromSnapshot),
          to: toSnapshot
            ? describeSnapshot(toSnapshot)
            : {
                source: "live" as const,
                readAt: new Date().toISOString(),
                note: "read from ProjectionLab when this diff ran",
              },
          comparedSections: compared.map((entry) => entry.section),
          ...(notCompared.length > 0 ? { notCompared } : {}),
          ...(planIdentifier ? { planIdentifier } : {}),
          ...(section ? { section } : {}),
          changed,
          ...(changed
            ? {}
            : {
                message:
                  "No differences in the compared sections. Computed plan fields (lastUpdated, simKey, meta) are excluded, so a plan ProjectionLab only re-saved reads as unchanged.",
              }),
          sections,
          fieldChangeCap: budget.fieldChangeCap,
          ...(budget.omittedFieldChanges > 0
            ? { omittedFieldChanges: budget.omittedFieldChanges }
            : {}),
          ...(budget.omittedEntries > 0
            ? { omittedEntries: budget.omittedEntries }
            : {}),
        };

        const redacted = redactSecrets(result, { byName: true });
        const json = toJson(redacted);
        // A spilled result keeps the facts that name the comparison; the
        // sections themselves stay in the file it points at.
        const { sections: _sections, ...summary } = redacted;
        return {
          content: [
            { type: "text", text: await textOrFile(json, "diff", summary) },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
