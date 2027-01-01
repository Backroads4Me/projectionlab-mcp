import { matchDataModelField } from "./dataModel.js";
import { MAX_VALUE_CHARS } from "./diff.js";
import { startLabel } from "./plans.js";
import { REDACTED } from "./redact.js";
import { choiceText, formatValue, words } from "./settingsReport.js";

/**
 * Plain-language summaries of write-tool changes, carried as `summary` in each
 * write tool's dry-run and confirmed output. A summary names the plan, item,
 * and setting, and shows old and new values the way ProjectionLab displays
 * them, so an agent can relay it to the user as is.
 *
 * Every builder takes values already passed through `redactSecrets`, so a
 * summary never carries more than the JSON beside it. Each builder depends
 * only on the computed change, not on whether the write is confirmed.
 */

/** The most lines a summary lists before "and N more changes". */
export const SUMMARY_MAX_LINES = 20;

/** The marker `applyExistingPathChanges` stores for a field that is absent. */
const ABSENT = "[ABSENT]";

export interface SummaryFieldChange {
  before: unknown;
  after: unknown;
}

/** A section or collection name in words: "withdrawalStrategy" as
 * "Withdrawal strategy", "currentFinances" as "Current Finances". */
export function sectionTitle(section: string): string {
  if (section === "currentFinances") return "Current Finances";
  if (section === "montecarlo") return "Monte Carlo";
  return words(section);
}

/** A field path in words, for a field with no recorded on-screen label:
 * "allocation.stocks" as "Allocation stocks", "points.0.rate" as
 * "Points #1 rate". */
export function pathWords(path: string): string {
  const text = path
    .split(".")
    .map((segment) =>
      /^\d+$/.test(segment) ? `#${Number(segment) + 1}` : words(segment).toLowerCase(),
    )
    .join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function quoted(name: unknown): string {
  return `"${typeof name === "string" && name.length > 0 ? name : "unnamed"}"`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** One stored value as ProjectionLab shows it, in the units the data model
 * records for its field; a value with no recorded units is shown plain. */
function valueText(
  value: unknown,
  path: string,
  units: string | undefined,
  allowedValues: readonly string[] | undefined,
): string {
  if (value === ABSENT || value === undefined || value === null) return "not set";
  if (value === REDACTED) return "(hidden)";
  if (
    Array.isArray(value) &&
    value.some((item) => isPlainObject(item) && Object.keys(item).length > 2)
  ) {
    return `${value.length} entr${value.length === 1 ? "y" : "ies"}`;
  }
  const leaf = path.split(".").pop() ?? path;
  const text =
    choiceText(path, value, allowedValues) ??
    choiceText(leaf, value, allowedValues) ??
    formatValue(value, units);
  // The same bound the diff puts on a value, so one long note cannot flood
  // the summary.
  return text.length > MAX_VALUE_CHARS
    ? `${text.slice(0, MAX_VALUE_CHARS)}… (${text.length} characters)`
    : text;
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/** A whole Roth conversion schedule or relocation in words, or undefined for
 * any other value, so a dry run shows what the user is approving. */
function groupText(path: string, value: unknown, milestones: ReadonlyMap<string, string>): string | undefined {
  if (path !== "rothConversions" && path !== "relocation") return undefined;
  if (value === ABSENT || value === undefined || value === null) return "not set";
  if (!isPlainObject(value)) return undefined;
  if (path === "relocation") {
    const config = isPlainObject(value.config) ? value.config : {};
    const place = [config.state, config.country].filter((part) => typeof part === "string").join(", ");
    return `${place || "no location"}${value.enabled === false ? " (off)" : ""}`;
  }
  const points = (Array.isArray(value.data) ? value.data : []).filter(isPlainObject);
  const amounts = points.map((point) => `year ${String(point.x)}: ${formatValue(point.y, "dollars")}`);
  const shown = amounts.length > 12 ? [...amounts.slice(0, 12), `and ${amounts.length - 12} more points`] : amounts;
  const dollars = value.type === "today$" ? "today's dollars" : "future dollars";
  return `starting at ${timingText(value.start, milestones) ?? "the stored start"}, ${shown.join(", ")} (${dollars})`;
}

/** "Label: old → new" lines for path-addressed changes in one data-model
 * scope (a settings section, an event section, or "accounts"). */
export function fieldChangeLines(
  scope: string | undefined,
  changes: Record<string, SummaryFieldChange>,
  milestones: ReadonlyMap<string, string> = NO_NAMES,
): string[] {
  return Object.entries(changes).map(([path, { before, after }]) => {
    const field = scope ? matchDataModelField(scope, path) : undefined;
    const label = field?.uiLabel ?? pathWords(path);
    const groupFrom = groupText(path, before, milestones);
    const groupTo = groupText(path, after, milestones);
    if (groupFrom !== undefined && groupTo !== undefined) return `${label}: ${groupFrom} → ${groupTo}`;
    // A group of values is named, not listed: its contents may hold fields
    // the summary has no words for.
    if (isPlainObject(before) || isPlainObject(after)) return `${label}: changed`;
    const from = valueText(before, path, field?.units, field?.allowedValues);
    const to = valueText(after, path, field?.units, field?.allowedValues);
    return `${label}: ${from} → ${to}`;
  });
}

/** Lines past the cap folded into "and N more changes". */
export function capLines(
  lines: readonly string[],
  max: number = SUMMARY_MAX_LINES,
): string[] {
  if (lines.length <= max) return [...lines];
  const shown = lines.slice(0, max);
  const rest = lines.length - max;
  shown.push(`and ${rest} more change${rest === 1 ? "" : "s"}`);
  return shown;
}

function render(head: string, lines: readonly string[], tail?: string): string {
  const body = capLines(lines).map((line) => `- ${line}`);
  return [head, ...body, ...(tail ? [tail] : [])].join("\n");
}

/** "income item", "expenses item", or "milestone" for an event summary. */
function eventItemNoun(section: string): string {
  return section === "milestones" ? "milestone" : `${sectionTitle(section).toLowerCase()} item`;
}

const NO_CHANGE = "Nothing changes: every supplied value already matches.";
const BACKUP = "A backup is taken first, so this can be undone.";

/** A word list's entry for `key`, ignoring keys inherited from
 * Object.prototype, since the keys come from stored documents. */
function ownWord(table: Record<string, string>, key: string): string | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** A Current Finances record's kind as ProjectionLab names it. */
const KIND_WORDS: Record<string, string> = {
  account: "account",
  debt: "debt",
  "real-asset": "real asset",
};

export function accountChangeSummary(input: {
  accountName: unknown;
  kind?: string;
  changes: Record<string, SummaryFieldChange>;
}): string {
  const what = `Current Finances ${ownWord(KIND_WORDS, input.kind ?? "") ?? "account"} ${quoted(input.accountName)}`;
  if (Object.keys(input.changes).length === 0) return `${what}: ${NO_CHANGE}`;
  return render(`${what}:`, fieldChangeLines("accounts", input.changes), BACKUP);
}

/** One batch balance update across several Current Finances accounts. */
export function accountBalancesBatchSummary(input: {
  accounts: {
    accountName: unknown;
    kind?: string;
    changes: Record<string, SummaryFieldChange>;
  }[];
}): string {
  const changed = input.accounts.filter(
    (account) => Object.keys(account.changes).length > 0,
  );
  if (changed.length === 0) {
    return `Current Finances account balances: ${NO_CHANGE}`;
  }
  const lines = input.accounts.map((account) => {
    const what = `Current Finances ${ownWord(KIND_WORDS, account.kind ?? "") ?? "account"} ${quoted(account.accountName)}`;
    if (Object.keys(account.changes).length === 0) return `${what}: ${NO_CHANGE}`;
    return `${what}: ${fieldChangeLines("accounts", account.changes).join("; ")}`;
  });
  return render(`Updating ${changed.length} Current Finances account(s):`, lines, BACKUP);
}

/** The event fields that hold when an event starts and ends, with their
 * words. */
const TIMING_FIELDS: readonly [string, string][] = [
  ["start", "Starts"],
  ["end", "Ends"],
];

/** A start or end as the plan shows it: "not set" when absent, a keyword in
 * words, undefined for a kind the summary has no words for. */
function timingText(
  value: unknown,
  milestones: ReadonlyMap<string, string>,
): string | undefined {
  if (value === undefined || value === null || value === ABSENT) return "not set";
  const label = startLabel(value, milestones);
  if (label === undefined) return undefined;
  return isPlainObject(value) && value.type === "keyword" ? words(label).toLowerCase() : label;
}

/** One milestone criterion in words: "age 18", "2032-01-01", "net worth
 * $1,000,000 (today's dollars)", or "2 years after Retirement". */
function milestoneCriterionText(
  value: unknown,
  milestones: ReadonlyMap<string, string>,
): string {
  if (!isPlainObject(value)) return "not set";
  const criterion = value;
  const target = criterion.value;
  switch (criterion.type) {
    case "year":
    case "date":
      return typeof target === "string" ? target : "not set";
    case "age": {
      const age = formatValue(criterion.years, undefined);
      return `age ${age}`;
    }
    case "netWorth":
    case "totalDebt": {
      const what = criterion.type === "netWorth" ? "net worth" : "total debt";
      return `${what} ${formatValue(target, "dollars")}`;
    }
    case "milestone": {
      const name = milestones.get(String(target)) ?? String(target ?? "");
      if (typeof criterion.modifier === "number") {
        const years = Math.abs(criterion.modifier);
        const relation = criterion.modifier >= 0 ? "after" : "before";
        return `${years} year${years === 1 ? "" : "s"} ${relation} ${quoted(name)}`;
      }
      return criterion.modifier === undefined
        ? quoted(name)
        : `${quoted(name)} (${String(criterion.modifier)})`;
    }
    default:
      return valueText(target, "criteria", undefined, undefined);
  }
}

export function planEventChangeSummary(input: {
  planName: unknown;
  section: string;
  eventName: string;
  changes: Record<string, SummaryFieldChange>;
  /** The event's start and end before and after the change, and the plan's
   * milestone names, so a start or end reads as the plan shows it
   * ("Retirement", "age 65"). */
  timing?: {
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    milestones: ReadonlyMap<string, string>;
  };
}): string {
  const what = `Plan ${quoted(input.planName)}, ${sectionTitle(input.section).toLowerCase()} item ${quoted(input.eventName)}`;
  if (Object.keys(input.changes).length === 0) return `${what}: ${NO_CHANGE}`;
  const rest: Record<string, SummaryFieldChange> = { ...input.changes };
  const lines: string[] = [];
  const timing = input.timing;
  if (timing) {
    for (const [field, label] of TIMING_FIELDS) {
      const paths = Object.keys(rest).filter(
        (path) => path === field || path.startsWith(`${field}.`),
      );
      if (paths.length === 0) continue;
      const from = timingText(timing.before[field], timing.milestones);
      const to = timingText(timing.after[field], timing.milestones);
      // A start or end of a kind with no words, or a change the words do not
      // show (such as a modifier on an age), stays as its field changes.
      if (from === undefined || to === undefined || from === to) continue;
      for (const path of paths) delete rest[path];
      lines.push(`${label}: ${from} → ${to}`);
    }
  }
  lines.push(...fieldChangeLines(input.section, rest, input.timing?.milestones));
  return render(`${what}:`, lines, BACKUP);
}

/** A new plan event: its type, then the values it is added with. */
export function planEventAddSummary(input: {
  planName: unknown;
  section: string;
  eventName: unknown;
  typeTitle: string;
  /** Path-addressed values shown as "Label: value". */
  fields: Record<string, unknown>;
  /** Path-addressed values the type's template supplies, shown as
   * "Label: value (default)". */
  defaults?: Record<string, unknown>;
  /** Milestone criteria in words; milestones carry no start or end. */
  criteria?: readonly unknown[];
  timing: {
    start: unknown;
    end: unknown;
    milestones: ReadonlyMap<string, string>;
  };
}): string {
  const lines = [`Type: ${input.typeTitle}`];
  if (input.section === "milestones") {
    for (const [i, criterion] of (input.criteria ?? []).entries()) {
      lines.push(`Criterion ${i + 1}: ${milestoneCriterionText(criterion, input.timing.milestones)}`);
    }
  }
  const line = (path: string, value: unknown, suffix: string) => {
    const field = matchDataModelField(input.section, path);
    const label = field?.uiLabel ?? pathWords(path);
    lines.push(
      isPlainObject(value)
        ? `${label}: ${groupText(path, value, input.timing.milestones) ?? "set"}${suffix}`
        : `${label}: ${valueText(value, path, field?.units, field?.allowedValues)}${suffix}`,
    );
  };
  for (const [path, value] of Object.entries(input.fields)) line(path, value, "");
  for (const [field, label] of input.section === "milestones" ? [] : TIMING_FIELDS) {
    const text = timingText(input.timing[field as "start" | "end"], input.timing.milestones);
    if (text !== undefined) lines.push(`${label}: ${text}`);
  }
  for (const [path, value] of Object.entries(input.defaults ?? {})) line(path, value, " (default)");
  return render(
    `Plan ${quoted(input.planName)}, add ${eventItemNoun(input.section)} ${quoted(input.eventName)}:`,
    lines,
    BACKUP,
  );
}

export function planEventRemoveSummary(input: {
  planName: unknown;
  section: string;
  eventName: string;
}): string {
  return [
    `Plan ${quoted(input.planName)}: remove ${eventItemNoun(input.section)} ${quoted(input.eventName)}.`,
    BACKUP,
  ].join("\n");
}

export function planSettingsChangeSummary(input: {
  planName: unknown;
  section: string;
  changes: Record<string, SummaryFieldChange>;
}): string {
  const what = `Plan ${quoted(input.planName)} settings, ${sectionTitle(input.section)}`;
  if (Object.keys(input.changes).length === 0) return `${what}: ${NO_CHANGE}`;
  return render(
    `${what}:`,
    fieldChangeLines(input.section, input.changes),
    BACKUP,
  );
}

/** A section replacement, item by item: field names only, since the values
 * of a whole-section write are listed in the diff beside it. */
export function planSectionChangeSummary(input: {
  planName: unknown;
  section: string;
  currentCount: number;
  newCount: number;
  added?: readonly string[];
  removed?: readonly string[];
  modified?: readonly { name: string; changes: Record<string, unknown> }[];
  fieldChanges?: Record<string, unknown>;
}): string {
  const lines: string[] = [];
  for (const name of input.added ?? []) lines.push(`Add ${quoted(name)}`);
  for (const name of input.removed ?? []) lines.push(`Remove ${quoted(name)}`);
  for (const { name, changes } of input.modified ?? []) {
    lines.push(`Change ${quoted(name)}: ${fieldNames(input.section, changes)}`);
  }
  const fields = Object.keys(input.fieldChanges ?? {});
  if (fields.length > 0) {
    lines.push(`Change ${fieldNames(input.section, input.fieldChanges ?? {})}`);
  }
  const what = `Plan ${quoted(input.planName)}, ${sectionTitle(input.section).toLowerCase()} section`;
  if (lines.length === 0) return `${what}: ${NO_CHANGE}`;
  // A settings-shaped section (variables, montecarlo, withdrawalStrategy)
  // holds fields, not items, so it has no count to show.
  if (fields.length > 0 && input.currentCount === 0 && input.newCount === 0) {
    return render(`${what}:`, lines, BACKUP);
  }
  const counts =
    input.currentCount === input.newCount
      ? itemsText(input.newCount)
      : `${input.currentCount} → ${itemsText(input.newCount)}`;
  return render(`${what} (${counts}):`, lines, BACKUP);
}

function itemsText(count: number): string {
  return `${count} item${count === 1 ? "" : "s"}`;
}

/** How many field names one summary line lists before folding the rest. */
const FIELD_NAMES_MAX = 8;

function fieldNames(scope: string, changes: Record<string, unknown>): string {
  return namesText(
    Object.keys(changes).map(
      (path) => matchDataModelField(scope, path)?.uiLabel ?? pathWords(path),
    ),
    FIELD_NAMES_MAX,
    "field",
  );
}

/** A comma-separated list of names, the ones past `max` folded into
 * "and N more <noun>s". */
function namesText(names: readonly string[], max: number, noun: string): string {
  if (names.length <= max) return names.join(", ");
  const rest = names.length - max;
  return [...names.slice(0, max), `and ${rest} more ${noun}${rest === 1 ? "" : "s"}`].join(", ");
}

/** Item counts by section: "income: 3, expenses: 12, accounts: 4". */
function countsText(counts: Record<string, number>): string {
  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([section, count]) => `${sectionTitle(section).toLowerCase()}: ${count}`);
  return parts.length > 0 ? parts.join(", ") : "no items";
}

export function clonePlanSummary(input: {
  sourceName: unknown;
  newName: unknown;
  counts: Record<string, number>;
}): string {
  return [
    `Add plan ${quoted(input.newName)} as a copy of ${quoted(input.sourceName)} (${countsText(input.counts)}).`,
    "A plan copy does not change Current Finances or the other plans.",
    BACKUP,
  ].join("\n");
}

export function deletePlanSummary(input: {
  planName: unknown;
  counts: Record<string, number>;
}): string {
  return [
    `Delete plan ${quoted(input.planName)} and everything in it (${countsText(input.counts)}).`,
    BACKUP,
  ].join("\n");
}

/** How many kept accounts one summary line names before folding the rest. */
const KEPT_ACCOUNTS_MAX = 10;

function keptAccountsLine(kept: readonly unknown[] | undefined): string[] {
  if (!kept || kept.length === 0) return [];
  const names = kept.map((entry) =>
    isPlainObject(entry) ? quoted(entry.name ?? entry.id) : quoted(entry),
  );
  return [
    `Kept as they are (not in the replacement): ${namesText(names, KEPT_ACCOUNTS_MAX, "account")}`,
  ];
}

export function restoreCurrentFinancesSummary(input: {
  topLevelKeys: readonly string[];
  keptAccounts?: readonly unknown[];
}): string {
  return render(
    "Replace Current Finances with the supplied data:",
    [
      `Replaced: ${input.topLevelKeys.map((key) => sectionTitle(key)).join(", ") || "nothing"}`,
      ...keptAccountsLine(input.keptAccounts),
    ],
    BACKUP,
  );
}

export function restorePlansSummary(input: {
  currentCount: number;
  incomingCount: number;
  planDiff: readonly {
    name: string;
    status: "unchanged" | "modified" | "added" | "removed";
    changedSections?: readonly string[];
    changes?: Record<string, string>;
  }[];
}): string {
  const lines = input.planDiff
    .filter((entry) => entry.status !== "unchanged")
    .map((entry) => {
      if (entry.status === "added") return `Add plan ${quoted(entry.name)}`;
      if (entry.status === "removed") return `Remove plan ${quoted(entry.name)}`;
      const fields = new Set(Object.keys(entry.changes ?? {}).map((path) => path.split(".")[0]));
      const parts = [
        ...(entry.changedSections ?? []).map((section) => sectionTitle(section).toLowerCase()),
        ...[...fields].map((field) => pathWords(field).toLowerCase()),
      ];
      return parts.length > 0
        ? `Change plan ${quoted(entry.name)}: ${parts.join(", ")}`
        : `Replace plan ${quoted(entry.name)}`;
    });
  const unchanged = input.planDiff.filter((e) => e.status === "unchanged").length;
  if (unchanged > 0) {
    lines.push(`${unchanged} other plan${unchanged === 1 ? "" : "s"} replaced, with the same contents`);
  }
  return render(
    `Replace all plans (${input.currentCount} → ${input.incomingCount}):`,
    lines,
    BACKUP,
  );
}

export function restoreSettingsSummary(input: {
  topLevelKeys: readonly string[];
  keptSecrets?: readonly string[];
}): string {
  const lines = [
    `Replaced: ${input.topLevelKeys.map((key) => sectionTitle(key)).join(", ") || "nothing"}`,
  ];
  if (input.keptSecrets && input.keptSecrets.length > 0) {
    lines.push(
      `Kept from the current settings (hidden values): ${input.keptSecrets.map(pathWords).join(", ")}`,
    );
  }
  return render("Replace all Settings with the supplied data:", lines, BACKUP);
}

/** What a backup was taken before, by the operation that took it. */
const OPERATION_WORDS: Record<string, string> = {
  updateAccount: "a Current Finances account change",
  updatePlanEvent: "a plan item change",
  addPlanEvent: "a plan item addition",
  removePlanEvent: "a plan item removal",
  updatePlanSection: "a plan section change",
  updatePlanSettings: "a plan settings change",
  clonePlan: "a plan copy",
  deletePlan: "a plan deletion",
  restoreCurrentFinances: "a Current Finances replacement",
  restorePlans: "a replacement of all plans",
  restoreSettings: "a Settings replacement",
};

function operationText(operation: string): string {
  if (operation.startsWith("rollback_pre_")) return "a rollback";
  return ownWord(OPERATION_WORDS, operation) ?? `"${words(operation).toLowerCase()}"`;
}

/** A backup's time as a reader names it, in the server's time zone. */
function timeText(timestamp: string): string {
  const time = new Date(timestamp);
  if (Number.isNaN(time.getTime())) return timestamp;
  return time.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

/**
 * What a confirmed write was, in words, named by the backup it took first:
 * "A plan section change; the backup holds Plans." A backup saves whole
 * sections, so this names the kind of write and the data it saved, and no
 * more: which plan or item changed is not recorded, and projectionlab_diff
 * shows the values.
 */
export function changeSummary(input: {
  operation: string;
  sections: readonly string[];
}): string {
  const phrase = operationText(input.operation);
  const opening = phrase.charAt(0).toUpperCase() + phrase.slice(1);
  const sections = input.sections
    .map((section) => sectionTitle(section))
    .join(", ");
  return sections ? `${opening}; the backup holds ${sections}.` : `${opening}.`;
}

export function rollbackSummary(input: {
  timestamp: string;
  operation: string;
  sections: readonly string[];
  keptAccounts?: readonly unknown[];
}): string {
  return render(
    `Restore the backup taken ${timeText(input.timestamp)}, before ${operationText(input.operation)}:`,
    [
      `Restored: ${input.sections.map((section) => sectionTitle(section)).join(", ")}`,
      ...keptAccountsLine(input.keptAccounts),
    ],
    "The current state is backed up first, so this rollback can itself be undone.",
  );
}
