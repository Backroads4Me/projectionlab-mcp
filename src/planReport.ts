import { listV5Accounts, type V5AccountEntry } from "./currentFinances.js";
import { matchDataModelField } from "./dataModel.js";
import { exportSections } from "./layout.js";
import { eventLink, isOverridden } from "./linkedFields.js";
import {
  eventDisplayNames,
  eventLabel,
  getEvents,
  milestoneNames,
  planDisplayName,
  startLabel,
  type PlanObj,
} from "./plans.js";
import { buildRealAssetBlock } from "./realEstate.js";
import { redactSecrets } from "./redact.js";
import {
  calendarYear,
  cell,
  choiceText,
  formatValue,
  parseEnabledBy,
  renderSettingsReport,
  words,
} from "./settingsReport.js";
import { buildSummary, type HouseholdPerson } from "./summary.js";

/**
 * Fields that shape only how ProjectionLab draws an item, or that identify
 * it internally, and say nothing about the plan's inputs.
 */
const COSMETIC = new Set([
  "id",
  "kind",
  "icon",
  "customIcon",
  "color",
  "hidden",
  "order",
  "_meta",
  "generated",
  "displaySection",
  "removable",
  "version",
]);

/**
 * Settings the report leaves out because they do not bear on rebuilding the
 * plan elsewhere: how ProjectionLab's own Chance of Success simulation treats
 * an account, an account's RMD rules, and an asset's Modify account switch.
 */
const OMITTED = new Set(["monteCarloTreatment", "rmdType", "modifyAccount"]);

/** Plan settings rows the report leaves out, by stored path. */
const OMITTED_SETTINGS = ["drawdownBlendingStrategy.enabled"];

/** The plan settings topics the report includes, by settings report title. */
const SETTINGS_TOPICS = [
  "Growth and inflation",
  "Spending and withdrawals",
  "Tax strategy and Roth conversions",
  "Taxes",
  "Bonds and dividends",
  "Estate",
];

/** Units a numeric field's `<field>Type` sibling can carry. */
const AMOUNT_BASES = new Set(["$", "today$", "future$", "grow$", "%", "%-earnings"]);

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** A calendar year, and the month when one is known. */
interface When {
  year: number;
  month?: number;
}

/** Names in a plan the report writes in place of stored ids and codes. */
interface Context {
  milestones: Map<string, string>;
  /** When each milestone with a fixed date falls, by milestone id. */
  milestoneDates: Map<string, When>;
  people: Map<string, string>;
  /** Account and asset names by Current Finances id and by plan event id. */
  items: Map<string, string>;
  /** The calendar year of plan year 1: the year the data was read. */
  currentYear: number;
  /** The plan's own rate behind an account choice of "plan", by choice field. */
  planRates: Map<string, string>;
}

interface DetailRow {
  label: string;
  /** "label": an on-screen label; "described": the report's wording; "path": a stored name. */
  style: "label" | "described" | "path";
  /** The stored path, relative to the item. */
  path: string;
  text: string;
}

/**
 * The on-screen names of an account's `withdraw` choices, per the data
 * model's note on accounts.withdraw.
 */
const WITHDRAW_NAMES: Record<string, string> = {
  true: "Always",
  false: "Never",
  "when-liquid": "When Liquid",
  after: "Reach Specific Year",
  EWAge: "After Qualified Withdrawal Age",
};

/**
 * One plan's inputs and settings as a markdown document to keep, print or
 * share, complete enough for someone to rebuild the plan from: the household,
 * Current Finances, milestones, income, expenses, flows, how the plan treats
 * each account and asset, and every plan setting. Projected outcomes are not
 * part of the export, so the document holds none.
 */
export function renderPlanReport(data: unknown, plan: PlanObj): string {
  const sections = exportSections(data);
  const finances = (redactSecrets(sections.currentFinances, { byName: true }) ?? {}) as PlanObj;
  const safePlan = redactSecrets(plan, { byName: true }) as PlanObj;
  const summary = buildSummary(data as never);
  const entries = listV5Accounts(finances);
  const people = new Map<string, string>();
  for (const person of summary.household?.people ?? []) {
    if (person.name) people.set(person.role, person.name);
  }
  people.set("joint", "Joint");
  const items = new Map<string, string>();
  for (const entry of entries) items.set(entry.id, entry.name);
  for (const section of ["accounts", "assets"]) {
    for (const event of getEvents(safePlan[section])) {
      const obj = event as PlanObj;
      if (typeof obj?.id === "string" && typeof obj.name === "string") {
        items.set(obj.id, obj.name);
      }
    }
  }
  const readAt = (data as PlanObj | undefined)?.exportedAt;
  const ctx: Context = {
    milestones: milestoneNames(safePlan),
    milestoneDates: milestoneDates(safePlan, summary.household?.people ?? []),
    people,
    items,
    currentYear:
      typeof readAt === "number" && Number.isFinite(readAt)
        ? new Date(readAt).getFullYear()
        : new Date().getFullYear(),
    planRates: planRates(safePlan),
  };

  const name = planDisplayName(safePlan);
  const lines: string[] = ["# Plan Inputs and Assumptions", ""];
  lines.push(`**Plan:** ${name}  `);
  const read = dateText(readAt);
  if (read) lines.push(`**Data read:** ${read}  `);
  const saved = dateText(safePlan.lastUpdated);
  if (saved) lines.push(`**Plan last saved:** ${saved}  `);
  lines.push(
    "",
    "Names in plain text are the labels ProjectionLab 5 shows. Names in *italics* " +
      "describe a field the app shows with no recorded label, and names in `code` " +
      "are stored field names. A plan amount is either in today's dollars, adjusted " +
      "for inflation to the year it applies, or in future dollars, the nominal amount " +
      "in that year, and says which. Current Finances balances are today's figures. " +
      "A milestone's date is worked out from its own definition; one reached by a " +
      "condition such as net worth has no fixed date.",
    "",
  );

  lines.push(...householdSection(summary.household, finances));
  lines.push(...currentFinancesSection(entries, summary.totalNetWorth, ctx));
  lines.push(...startingConditionsNote(safePlan, ctx));
  lines.push(...milestonesSection(safePlan, ctx));
  lines.push(...cashFlowSection("Income", "income", safePlan, ctx));
  lines.push(...cashFlowSection("Expenses", "expenses", safePlan, ctx));
  lines.push(...cashFlowSection("Flows", "priorities", safePlan, ctx));
  lines.push(...planItemsSection("Accounts", "accounts", safePlan, ctx));
  lines.push(...planItemsSection("Assets", "assets", safePlan, ctx));

  lines.push(
    "## Plan settings",
    "",
    "The settings the plan uses, by topic.",
    "",
    renderSettingsReport([plan], {
      embedded: true,
      topics: SETTINGS_TOPICS,
      firstPlanYear: ctx.currentYear,
      omit: OMITTED_SETTINGS,
    }).trimEnd(),
    "",
  );
  return lines.join("\n").trimEnd() + "\n";
}

function householdSection(
  household: { people: HouseholdPerson[] } | undefined,
  finances: PlanObj,
): string[] {
  const lines = ["## Household", ""];
  const people = household?.people ?? [];
  if (people.length > 0) {
    lines.push("| Name | Born | Life Expectancy |", "| --- | --- | --- |");
    for (const person of people) {
      const born =
        person.birthYear === undefined
          ? "not set"
          : person.birthMonth !== undefined && MONTHS[person.birthMonth - 1]
            ? `${MONTHS[person.birthMonth - 1]} ${person.birthYear}`
            : String(person.birthYear);
      lines.push(
        `| ${cell(person.name ?? "not set")} | ${born} | ${
          person.lifeExpectancy ?? "not set"
        } |`,
      );
    }
    lines.push("");
  }
  const facts: string[] = [];
  const location = finances.location as PlanObj | undefined;
  if (location && typeof location === "object") {
    const place = [location.state, location.country].filter(
      (part) => typeof part === "string" && part !== "",
    );
    if (place.length > 0) facts.push(`*Location:* ${place.join(", ")}`);
  }
  if (facts.length > 0) lines.push(facts.join("  \n"), "");
  if (lines.length === 2) lines.push("No household is recorded.", "");
  return lines;
}

function currentFinancesSection(
  entries: readonly V5AccountEntry[],
  netWorth: number,
  ctx: Context,
): string[] {
  const lines = [
    "## Current Finances",
    "",
    `Net worth: ${formatValue(netWorth, "dollars")} (balances and values, less debts).`,
    "",
  ];
  const active = entries.filter((entry) => !entry.archived);
  const recordSkip = (shown: string[]) => (path: string) =>
    shown.includes(path) || path === "archivedOn";

  const accounts = active.filter((entry) => entry.kind === "account");
  if (accounts.length > 0) {
    lines.push(
      "| Name | Type | Owner | Balance | Cost Basis | Details |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const entry of accounts) {
      const a = entry.account;
      lines.push(
        row([
          entry.name,
          String(entry.type ?? "not set"),
          ownerText(a.owner, ctx),
          money(a.balance),
          money(a.costBasis),
          detailsText(
            detailRows("accounts", a, ctx, recordSkip(["name", "type", "owner", "balance", "costBasis"])),
          ),
        ]),
      );
    }
    lines.push("");
  }

  const realAssets = active.filter((entry) => entry.kind === "real-asset");
  if (realAssets.length > 0) {
    lines.push(
      "### Real assets",
      "",
      "| Name | Type | Owner | Current Value | Purchase Price | Loans | Details |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const entry of realAssets) {
      const a = entry.account;
      const block = buildRealAssetBlock(entry, entries);
      const loans = Number(block?.loanBalance ?? 0);
      lines.push(
        row([
          entry.name,
          String(entry.type ?? "not set"),
          ownerText(a.owner, ctx),
          money(a.value),
          money(a.purchasePrice),
          loans > 0 ? formatValue(loans, "dollars") : "none",
          detailsText(
            detailRows("assets", a, ctx, recordSkip(["name", "type", "owner", "value", "purchasePrice"])),
          ),
        ]),
      );
    }
    lines.push("");
  }

  const debts = active.filter((entry) => entry.kind === "debt");
  if (debts.length > 0) {
    lines.push(
      "### Debts",
      "",
      "| Name | Type | Owner | Balance | Secured By | Details |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const entry of debts) {
      const a = entry.account;
      const secured =
        typeof a.securedByAssetId === "string"
          ? (ctx.items.get(a.securedByAssetId) ?? a.securedByAssetId)
          : "none";
      lines.push(
        row([
          entry.name,
          String(entry.type ?? "not set"),
          ownerText(a.owner, ctx),
          typeof a.balance === "number" ? formatValue(Math.abs(a.balance), "dollars") : "not set",
          secured,
          detailsText(
            detailRows(
              "accounts",
              a,
              ctx,
              recordSkip(["name", "type", "owner", "balance", "securedByAssetId"]),
            ),
          ),
        ]),
      );
    }
    lines.push("");
  }

  const other = active.filter(
    (entry) => !["account", "real-asset", "debt"].includes(entry.kind ?? ""),
  );
  if (other.length > 0) {
    lines.push(
      "### Other records",
      "",
      "Records of a kind this report does not recognize, left out of net worth.",
      "",
      "| Name | Kind | Details |",
      "| --- | --- | --- |",
    );
    for (const entry of other) {
      lines.push(
        row([
          entry.name,
          String(entry.kind ?? "not set"),
          detailsText(detailRows("accounts", entry.account, ctx, recordSkip(["name"]))),
        ]),
      );
    }
    lines.push("");
  }

  if (active.length === 0) lines.push("No accounts, assets or debts are recorded.", "");
  return lines;
}

/**
 * Plans start from Current Finances. ProjectionLab 5 exports store that as
 * `startingConditionsType: "default"` with empty `startingConditions`, so any
 * other value is called out with whatever conditions the plan stores.
 */
function startingConditionsNote(plan: PlanObj, ctx: Context): string[] {
  const type = plan.startingConditionsType;
  if (type === undefined || type === "default" || type === "currentFinances") return [];
  const lines = [
    "### Starting conditions",
    "",
    `This plan's starting conditions setting is \`${String(type)}\` rather than the ` +
      "usual `default`, so it may start from its own figures instead of Current Finances.",
    "",
  ];
  const conditions = plan.startingConditions;
  if (conditions && typeof conditions === "object" && !Array.isArray(conditions)) {
    const rows = detailRows("startingConditions", conditions as PlanObj, ctx, () => false);
    if (rows.length > 0) {
      lines.push("| Setting | Value |", "| --- | --- |");
      for (const detail of rows) lines.push(`| ${labelText(detail)} | ${cell(detail.text)} |`);
      lines.push("");
    }
  }
  return lines;
}

function milestonesSection(plan: PlanObj, ctx: Context): string[] {
  const milestones = getEvents(plan.milestones).filter(
    (m): m is PlanObj => Boolean(m) && typeof m === "object" && !Array.isArray(m),
  );
  const lines = ["## Milestones", ""];
  if (milestones.length === 0) return [...lines, "No milestones.", ""];
  const rows = milestones.map((milestone) => {
    const id = String(milestone.id ?? "");
    const when = criteriaOf(milestone)
      .map((c) => criterionText(c, id, ctx))
      .join("; ");
    const date = ctx.milestoneDates.get(id);
    return [
      typeof milestone.name === "string" ? milestone.name : String(milestone.id ?? "unnamed"),
      date ? whenText(date) : "no fixed date",
      when || "not set",
      detailsText(
        detailRows("milestones", milestone, ctx, (path) => path === "name" || path === "criteria"),
      ),
    ];
  });
  // The Details column is left out when no milestone has any.
  const withDetails = rows.some((cells) => cells[3] !== "");
  lines.push(
    withDetails
      ? "| Milestone | Date | Reached When | Details |"
      : "| Milestone | Date | Reached When |",
    withDetails ? "| --- | --- | --- | --- |" : "| --- | --- | --- |",
  );
  for (const cells of rows) lines.push(row(withDetails ? cells : cells.slice(0, 3)));
  lines.push("");
  return lines;
}

/** The income, expense and flow events of a plan, one table row each. */
function cashFlowSection(
  title: string,
  section: "income" | "expenses" | "priorities",
  plan: PlanObj,
  ctx: Context,
): string[] {
  const events = getEvents(plan[section]).filter(
    (e): e is PlanObj => Boolean(e) && typeof e === "object" && !Array.isArray(e),
  );
  const lines = [`## ${title}`, ""];
  if (section === "priorities") {
    lines.push(
      "Where the plan sends surplus cash, in priority order.",
      "",
    );
  }
  if (events.length === 0) return [...lines, `No ${title.toLowerCase()} events.`, ""];
  // The Start column tells apart events that share a name.
  const names = events.map(eventLabel);
  const flows = section === "priorities";
  const shown = [
    "name",
    "owner",
    "amount",
    "amountType",
    "frequency",
    "start",
    "end",
    "yearlyChange",
    ...(flows ? ["accountId", "desiredContribution"] : []),
  ];
  lines.push(
    flows
      ? "| Name | Account | Owner | Goal | Amount | Frequency | Start | End | Details |"
      : "| Name | Owner | Amount | Frequency | Start | End | Change Over Time | Details |",
    flows
      ? "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"
      : "| --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  events.forEach((event, index) => {
    const amount = amountText(event.amount, event.amountType, "dollars");
    // A one-time event happens at its start; a stored end has no effect.
    const timing = [
      timingText(event.start, ctx) ?? "not set",
      event.frequency === "once" ? "n/a (one time)" : (timingText(event.end, ctx) ?? "not set"),
    ];
    const details = detailsText(detailRows(section, event, ctx, (path) => shown.includes(path)));
    if (flows) {
      const account =
        typeof event.accountId === "string"
          ? (ctx.items.get(event.accountId) ?? event.accountId)
          : "none";
      const goal =
        choiceText(
          "desiredContribution",
          event.desiredContribution,
          matchDataModelField(section, "desiredContribution")?.allowedValues,
        ) ?? formatValue(event.desiredContribution);
      lines.push(
        row([
          names[index],
          account,
          ownerText(event.owner, ctx),
          event.desiredContribution === undefined ? "not set" : goal,
          amount,
          frequencyText(event.frequency),
          ...timing,
          details,
        ]),
      );
    } else {
      lines.push(
        row([
          names[index],
          ownerText(event.owner, ctx),
          amount,
          frequencyText(event.frequency),
          ...timing,
          changeText(event),
          details,
        ]),
      );
    }
  });
  lines.push("");
  return lines;
}

/** How the plan treats each account or asset: one table per item. */
function planItemsSection(
  title: string,
  section: "accounts" | "assets",
  plan: PlanObj,
  ctx: Context,
): string[] {
  const events = getEvents(plan[section]).filter(
    (e): e is PlanObj => Boolean(e) && typeof e === "object" && !Array.isArray(e),
  );
  const lines = [`## ${title}`, ""];
  if (events.length === 0) return [...lines, `No ${title.toLowerCase()} in this plan.`, ""];
  lines.push(
    section === "accounts"
      ? "How this plan treats each account. An account's balance, owner and other " +
          "details shared by every plan are under Current Finances."
      : "How this plan treats each real asset, including purchases the plan makes " +
          "later. A current asset's value and other details shared by every plan are " +
          "under Current Finances.",
    "",
  );
  const names = eventDisplayNames(events, ctx.milestones);
  events.forEach((event, index) => {
    const link = eventLink(section, event);
    const skip = (path: string) => {
      if (path === "name") return true;
      if (!link) return false;
      if (path === link.linkKey) return true;
      // A linked amount's `<field>Type` unit travels with it.
      const top = path.split(".")[0];
      const field =
        top.endsWith("Type") && link.fields.includes(top.slice(0, -4)) ? top.slice(0, -4) : top;
      return link.fields.includes(field) && !isOverridden(event, field);
    };
    const rows = detailRows(section, event, ctx, skip);
    if (section === "assets") rows.sort((a, b) => timingRank(a.path) - timingRank(b.path));
    lines.push(`### ${names[index]}`, "");
    if (!link) lines.push("Not in Current Finances: the plan adds this item.", "");
    if (rows.length === 0) {
      lines.push("No plan-specific settings.", "");
    } else {
      lines.push("| Setting | Value |", "| --- | --- |");
      for (const detail of rows) {
        lines.push(`| ${labelText(detail)} | ${cell(detail.text)} |`);
      }
      lines.push("");
    }
  });
  return lines;
}

/**
 * The fields of a stored object in effect, as labeled values, nested objects
 * flattened to dot paths. A start or end reference reads as its timing, a
 * curve as its points, and a number takes the unit its `<field>Type` sibling
 * names, which is then not listed on its own. Settings switched off, or left
 * unused by the item's own choices, are not listed.
 */
function detailRows(
  scope: string,
  obj: PlanObj,
  ctx: Context,
  skip: (path: string) => boolean,
  prefix = "",
  root: PlanObj = obj,
): DetailRow[] {
  const rows: DetailRow[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (COSMETIC.has(key) || OMITTED.has(key) || skip(path) || value === "" || value === null) {
      continue;
    }
    // ProjectionLab keeps a switched-off setting under its name with a
    // leading underscore, such as `_rothConversions`.
    if (key.startsWith("_") || !inEffect(scope, path, root)) continue;
    if (
      typeof value === "string" &&
      AMOUNT_BASES.has(value) &&
      ((key.endsWith("Type") && typeof obj[key.slice(0, -4)] === "number") ||
        (key === "type" && (typeof obj.amount === "number" || Array.isArray(obj.data))))
    ) {
      continue;
    }
    // An object holding { amount, type } or { data, type } keeps the unit in `type`.
    const ownBasis =
      typeof obj.type === "string" && AMOUNT_BASES.has(obj.type) ? obj.type : undefined;
    let text: string | undefined;
    // A yearly change that stores only its type, such as { type: "none" },
    // has the shape of a timing reference, so it is read first.
    if (key === "yearlyChange" && value && typeof value === "object" && !Array.isArray(value)) {
      text = changeText(obj);
    } else if (isTiming(value)) {
      text = timingText(value, ctx);
    } else if (isCurve(value) && key === "allocation") {
      // A bond allocation is on the plan timeline: x is the plan year and y
      // a percentage, per the data model note on bondSettings.allocation.
      text = pointsText((value as PlanObj).data as unknown[], "%", ctx.currentYear);
    } else if (isCurve(value)) {
      text = pointsText((value as PlanObj).data as unknown[], (value as PlanObj).type);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      rows.push(...detailRows(scope, value as PlanObj, ctx, skip, path, root));
      continue;
    } else if (Array.isArray(value) && value.every(isPoint) && value.length > 0) {
      text = pointsText(value, key === "data" ? ownBasis : undefined);
    } else if (key === "withdraw" && String(value) in WITHDRAW_NAMES) {
      text = WITHDRAW_NAMES[String(value)];
    } else if (typeof value === "number") {
      const field = matchDataModelField(scope, path);
      const basis = obj[`${key}Type`] ?? (key === "amount" ? ownBasis : undefined);
      text = amountText(value, basis, field?.units);
    } else if (key === "owner" || key === "recipient") {
      text = ownerText(value, ctx);
    } else {
      const field = matchDataModelField(scope, path);
      text = choiceText(path, value, field?.allowedValues) ?? formatValue(value, field?.units);
      // "plan" takes the rate the plan settings set, shown beside it.
      const rate = value === "plan" ? ctx.planRates.get(path) : undefined;
      if (rate !== undefined) text += ` (${rate})`;
    }
    rows.push({ ...rowLabel(scope, path), path, text: text ?? formatValue(value) });
  }
  return prefix === "" ? distinctLabels(rows) : rows;
}

/** An asset's timing first: start, end, then repeat and its settings. */
function timingRank(path: string): number {
  if (path === "start" || path.startsWith("start.")) return 0;
  if (path === "end" || path.startsWith("end.")) return 1;
  if (path === "repeat") return 2;
  return path.startsWith("repeat") ? 3 : 4;
}

/**
 * Whether a setting is in effect, from its data model `enabledBy`: each
 * controlling field holds the value it needs. A condition naming a choice,
 * such as withdraw "after", is not met when the item stores no choice: the
 * choice that reveals a setting is one the user picked. An on/off control
 * the item does not store, whose default is not recorded, counts as met, as
 * does a condition in another form.
 */
function inEffect(scope: string, path: string, root: PlanObj): boolean {
  for (const condition of parseEnabledBy(matchDataModelField(scope, path)?.enabledBy)) {
    let value: unknown = root;
    for (const segment of condition.path.split(".")) {
      value = value && typeof value === "object" ? (value as PlanObj)[segment] : undefined;
    }
    if (value === undefined && condition.equals === undefined) continue;
    const met = condition.equals === undefined ? Boolean(value) : value === condition.equals;
    if (!met) return false;
  }
  return true;
}

/** Rows that share an on-screen label, told apart by their stored field. */
function distinctLabels(rows: DetailRow[]): DetailRow[] {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.label, (counts.get(row.label) ?? 0) + 1);
  return rows.map((row) =>
    (counts.get(row.label) ?? 0) > 1 && row.style === "label"
      ? { ...row, label: `${row.label} (${words(row.path.split(".").pop() ?? row.path)})` }
      : row,
  );
}

function rowLabel(scope: string, path: string): Pick<DetailRow, "label" | "style"> {
  const label = matchDataModelField(scope, path)?.uiLabel;
  if (label) return { label, style: "label" };
  const segments = path.split(".");
  if (segments.every((segment) => /^[a-z][a-zA-Z0-9]*$/.test(segment))) {
    const described = segments
      .map((segment, i) => (i === 0 ? words(segment) : lowerFirst(words(segment))))
      .join(": ");
    return { label: described, style: "described" };
  }
  return { label: path, style: "path" };
}

/** A later segment of a described name: "Part A premium" reads "part A premium". */
function lowerFirst(text: string): string {
  return /^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** A row's label styled by where its name comes from; `escape` for a table cell. */
function labelText(detail: DetailRow, escape = true): string {
  const text = escape ? cell(detail.label) : detail.label;
  if (detail.style === "described") return `*${text}*`;
  if (detail.style === "path") return `\`${text}\``;
  return text;
}

/** Labeled values in one line, left unescaped for `row` to escape. */
function detailsText(rows: readonly DetailRow[]): string {
  return rows
    .map((detail) => `${labelText(detail, false)}: ${detail.text}`)
    .join("; ");
}

/** A start, end or similar reference: { type, value, modifier }. */
function isTiming(value: unknown): value is PlanObj {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as PlanObj;
  return (
    typeof obj.type === "string" &&
    Object.keys(obj).every((key) => ["type", "value", "modifier", "precision", "years"].includes(key))
  );
}

/** A stored curve: { type?, data: [{ x, y }] }. */
function isCurve(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as PlanObj;
  return (
    Array.isArray(obj.data) &&
    obj.data.every(isPoint) &&
    Object.keys(obj).every((key) => key === "data" || key === "type")
  );
}

function isPoint(value: unknown): boolean {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "x" in (value as PlanObj) &&
    "y" in (value as PlanObj)
  );
}

/**
 * A curve's points as "x: y" pairs, its dollar basis stated once at the end.
 * With `firstPlanYear`, x is a plan year and reads as its calendar year.
 */
function pointsText(points: readonly unknown[], type: unknown, firstPlanYear?: number): string {
  if (points.length === 0) return "(empty list)";
  const dollars = type === "$" || type === "future$" || type === "today$";
  const text = points
    .map((point) => {
      const { x, y } = point as PlanObj;
      const value =
        typeof y !== "number"
          ? String(y)
          : dollars
            ? formatValue(y, "dollars")
            : amountText(y, type, undefined);
      return `${String(calendarYear(x, firstPlanYear))}: ${value}`;
    })
    .join(", ");
  if (!dollars) return text;
  return `${text} (${type === "today$" ? "in today's dollars" : "in future dollars"})`;
}

/**
 * When an event starts or ends, in the words the app names it by, with the
 * date it falls on when that is fixed. A string modifier ("include" or
 * "exclude") says whether the named point's own year belongs to the event,
 * and is shown as stored. `withDate: false` leaves the date out.
 */
function timingText(reference: unknown, ctx: Context, withDate = true): string | undefined {
  if (!isTiming(reference)) return undefined;
  const fixed = reference.type === "date" || reference.type === "year";
  const when = timingWhen(reference, ctx);
  let text: string | undefined;
  if (fixed && when) {
    text = whenText(when);
  } else if (reference.type === "keyword" && typeof reference.value === "string") {
    text = words(reference.value);
  } else {
    text = startLabel(reference, ctx.milestones);
  }
  if (text === undefined) return undefined;
  const notes: string[] = [];
  if (withDate && when && !fixed) notes.push(whenText(when));
  if (reference.modifier === "include") notes.push("included");
  if (reference.modifier === "exclude") notes.push("excluded");
  return notes.length > 0 ? `${text} (${notes.join(", ")})` : text;
}

/** The year, and month when stored, that a start or end reference falls on. */
function timingWhen(reference: PlanObj, ctx: Context): When | undefined {
  switch (reference.type) {
    case "date":
    case "year":
      return parseWhen(reference.value, reference.type === "date");
    case "milestone": {
      const base = ctx.milestoneDates.get(String(reference.value));
      if (!base) return undefined;
      return typeof reference.modifier === "number"
        ? { ...base, year: base.year + reference.modifier }
        : base;
    }
    case "keyword":
      if (reference.value === "now") return { year: ctx.currentYear };
      if (reference.value === "endOfPlan") return planEnd(ctx);
      return undefined;
    default:
      return undefined;
  }
}

/**
 * The plan's last year: the plan year that holds the household's latest
 * life expectancy, per the data model note on alignment.
 */
function planEnd(ctx: Context): When | undefined {
  const years = ["lifeExpectancy", "spouseLifeExpectancy"]
    .map((id) => ctx.milestoneDates.get(id)?.year)
    .filter((year): year is number => year !== undefined);
  return years.length > 0 ? { year: Math.max(...years) } : undefined;
}

/** A stored "YYYY-MM-DD" date as its year and, when `withMonth`, its month. */
function parseWhen(value: unknown, withMonth: boolean): When | undefined {
  const match = typeof value === "string" ? /^(\d{4})-(\d{2})/.exec(value) : null;
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  return withMonth && month >= 1 && month <= 12 ? { year, month } : { year };
}

/** A year, with the month's short name before it when the month is 1 to 12. */
function whenText(when: When): string {
  const month = when.month === undefined ? undefined : MONTHS[when.month - 1];
  return month === undefined ? String(when.year) : `${month.slice(0, 3)} ${when.year}`;
}

function criteriaOf(milestone: PlanObj): unknown[] {
  return Array.isArray(milestone.criteria)
    ? milestone.criteria
    : milestone.criteria && typeof milestone.criteria === "object"
      ? [milestone.criteria]
      : [];
}

/**
 * When each milestone falls, by id, for the milestones whose single
 * criterion fixes a date: a date, a year, an age, or another such milestone
 * with an optional offset in years. A milestone reached by a condition, such
 * as net worth, or by several criteria, has no fixed date.
 */
function milestoneDates(plan: PlanObj, people: readonly HouseholdPerson[]): Map<string, When> {
  const byId = new Map<string, PlanObj>();
  for (const milestone of getEvents(plan.milestones)) {
    const obj = milestone as PlanObj;
    if (obj && typeof obj === "object" && typeof obj.id === "string") byId.set(obj.id, obj);
  }
  const dates = new Map<string, When>();
  const visiting = new Set<string>();
  const resolve = (id: string): When | undefined => {
    if (dates.has(id)) return dates.get(id);
    const milestone = byId.get(id);
    if (!milestone || visiting.has(id)) return undefined;
    visiting.add(id);
    const criteria = criteriaOf(milestone);
    const when = criteria.length === 1 ? criterionWhen(criteria[0] as PlanObj, id) : undefined;
    visiting.delete(id);
    if (when) dates.set(id, when);
    return when;
  };
  const criterionWhen = (c: PlanObj, id: string): When | undefined => {
    if (!c || typeof c !== "object") return undefined;
    switch (c.type) {
      case "date":
      case "year":
        return parseWhen(c.value, c.type === "date");
      case "milestone": {
        const base = resolve(String(c.value));
        if (!base) return undefined;
        return typeof c.modifier === "number" ? { ...base, year: base.year + c.modifier } : base;
      }
      case "age": {
        const age = Number(c.years ?? c.value);
        const person = people.find((p) => p.role === criterionOwner(c, id));
        if (!Number.isFinite(age) || person?.birthYear === undefined) return undefined;
        return { year: person.birthYear + age, month: person.birthMonth };
      }
      default:
        return undefined;
    }
  };
  for (const id of byId.keys()) resolve(id);
  return dates;
}

/**
 * Whose age an age criterion counts: its stored owner, or for the built-in
 * life expectancy milestones, which store none, the person the id names.
 */
function criterionOwner(criterion: PlanObj, milestoneId: string): string {
  if (typeof criterion.owner === "string" && criterion.owner !== "") return criterion.owner;
  return milestoneId.startsWith("spouse") ? "spouse" : "me";
}

/**
 * The rate an account choice of "plan" takes from the plan settings, by
 * choice field: the Stock Growth Rate and Stock Dividend Yield under Growth
 * Rates, per the data model notes on investmentGrowthType and dividendType.
 * A plan whose rates are not fixed points to its settings instead.
 */
function planRates(plan: PlanObj): Map<string, string> {
  const rates = new Map<string, string>();
  const variables = plan.variables as PlanObj | undefined;
  if (!variables || typeof variables !== "object") return rates;
  const fixed = variables.assumptionsMode === undefined || variables.assumptionsMode === "fixed";
  const sources: [string, string][] = [
    ["investmentGrowthType", "investmentReturn"],
    ["dividendType", "dividendRate"],
  ];
  for (const [field, source] of sources) {
    const value = variables[source];
    rates.set(
      field,
      fixed && typeof value === "number"
        ? formatValue(value, "percentage points")
        : "see Growth and inflation under Plan settings",
    );
  }
  return rates;
}

/** One criterion of the milestone `milestoneId` in words. */
function criterionText(criterion: unknown, milestoneId: string, ctx: Context): string {
  if (!criterion || typeof criterion !== "object" || Array.isArray(criterion)) {
    return formatValue(criterion);
  }
  const c = criterion as PlanObj;
  switch (c.type) {
    case "age": {
      const age = c.years ?? c.value;
      const who = ctx.people.get(criterionOwner(c, milestoneId));
      if (age === undefined) return "age not set";
      return who ? `${who} at age ${String(age)}` : `age ${String(age)}`;
    }
    case "netWorth":
      return `Net worth reaches ${amountText(c.value, c.valueType, "dollars")}`;
    case "totalDebt":
      return `Total debt reaches ${amountText(c.value, c.valueType, "dollars")}`;
    case "date":
    case "year":
      return "On a set date";
    default:
      return timingText(
        { type: c.type, value: c.value, ...(c.modifier !== undefined ? { modifier: c.modifier } : {}) },
        ctx,
        false,
      ) ?? formatValue(c.value);
  }
}

/** A number in the unit its basis names: a percent or dollars. */
function amountText(value: unknown, basis: unknown, units: string | undefined): string {
  if (value === undefined) return "not set";
  if (typeof value !== "number") return formatValue(value, units);
  switch (basis) {
    case "%":
      return formatValue(value, "percentage points");
    case "$":
    case "future$":
      return `${formatValue(value, "dollars")} in future dollars`;
    case "%-earnings":
      return `${formatValue(value, "percentage points")} of earnings`;
    case "today$":
      return `${formatValue(value, "dollars")} in today's dollars`;
    case "grow$":
      return `${formatValue(value, "dollars")}, grown by its Change Over Time setting`;
    default:
      return formatValue(value, units);
  }
}

function money(value: unknown): string {
  return value === undefined ? "not set" : formatValue(value, "dollars");
}

function ownerText(owner: unknown, ctx: Context): string {
  if (typeof owner !== "string" || owner === "") return "not set";
  return ctx.people.get(owner) ?? owner;
}

function frequencyText(frequency: unknown): string {
  return typeof frequency === "string" && frequency !== "" ? words(frequency) : "not set";
}

/**
 * An event's Change Over Time setting. A one-time event has none unless its
 * amount grows ("grow$"), per the yearlyChange.type note in the data model.
 */
function changeText(event: PlanObj): string {
  const change = event.yearlyChange as PlanObj | undefined;
  if (!change || typeof change !== "object") return "not set";
  if (event.frequency === "once" && event.amountType !== "grow$") return "n/a (one time)";
  // An amount the plan does not store is unknown, not zero.
  const percent =
    typeof change.amount === "number"
      ? formatValue(change.amount, "percentage points")
      : "percent not set";
  let text: string;
  switch (change.type) {
    case "none":
      text = "None";
      break;
    case "match-inflation":
      text = "Match inflation";
      break;
    case "inflation+":
      text = `Inflation + ${percent}`;
      break;
    case "inflation-":
      text = `Inflation - ${percent}`;
      break;
    case "custom": {
      const custom = change.custom as PlanObj | undefined;
      text =
        custom && Array.isArray(custom.data)
          ? `Advanced: ${pointsText(custom.data, custom.type)}`
          : "Advanced";
      break;
    }
    default:
      text =
        typeof change.type === "string"
          ? typeof change.amount === "number"
            ? `${words(change.type)} ${percent} per year`
            : `${words(change.type)}, percent not set`
          : "not set";
  }
  if (change.limitEnabled === true && typeof change.limit === "number") {
    text += `, maximum ${amountText(change.limit, change.limitType, "dollars")}`;
  }
  return text;
}

/** A timestamp as a local YYYY-MM-DD date, the day the user saw it happen. */
function dateText(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function row(cells: readonly string[]): string {
  return `| ${cells.map((text) => cell(text)).join(" | ")} |`;
}
