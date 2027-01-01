import { getEvents, isCustomMilestone, type PlanObj } from "./plans.js";

/**
 * Deterministic checks for common ProjectionLab modeling pitfalls. Every
 * check reads only stored plan fields; nothing here runs ProjectionLab's
 * projection engine or invents a computed figure.
 */

export type AuditSeverity = "high" | "medium" | "info";

export interface AuditFinding {
  code: string;
  severity: AuditSeverity;
  title: string;
  detail: string;
  /** UI path or tool hint for where to inspect or change the setting. */
  where?: string;
  section?: string;
  eventId?: string;
}

export interface AuditResult {
  findingCount: number;
  countsBySeverity: Record<AuditSeverity, number>;
  findings: AuditFinding[];
  summary: string;
}

function asObject(value: unknown): PlanObj | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as PlanObj)
    : undefined;
}

function isHidden(event: PlanObj): boolean {
  return event.hidden === true;
}

function eventName(event: PlanObj): string {
  return typeof event.name === "string" && event.name.trim() !== ""
    ? event.name
    : "(unnamed)";
}

function eventId(event: PlanObj): string | undefined {
  return typeof event.id === "string" && event.id !== "" ? event.id : undefined;
}

function visibleEvents(value: unknown): PlanObj[] {
  return getEvents(value)
    .map(asObject)
    .filter((event): event is PlanObj => event !== undefined && !isHidden(event));
}

function hasPositiveNumber(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** A plan's milestones, whether stored as a list or under `events`. */
function milestonesOf(plan: PlanObj): PlanObj[] {
  return getEvents(plan.milestones)
    .map(asObject)
    .filter((milestone): milestone is PlanObj => milestone !== undefined);
}

/**
 * The calendar date a stored timing names, or undefined when it takes
 * ProjectionLab to place it: an age, a net worth or another condition, a
 * milestone with several criteria, or an offset.
 */
function timingDate(timing: unknown, milestones: PlanObj[], seen: readonly string[] = []): Date | undefined {
  const ref = asObject(timing);
  if (!ref) return undefined;
  if (ref.modifier !== undefined && ref.modifier !== "include" && ref.modifier !== "exclude") return undefined;
  if (ref.type === "date" || ref.type === "year") {
    const date = typeof ref.value === "string" ? new Date(`${ref.value.slice(0, 10)}T00:00:00Z`) : undefined;
    return date && !Number.isNaN(date.getTime()) ? date : undefined;
  }
  if (ref.type !== "milestone" || typeof ref.value !== "string" || seen.includes(ref.value)) return undefined;
  const criteria = milestones.find((milestone) => milestone.id === ref.value)?.criteria;
  return Array.isArray(criteria) && criteria.length === 1
    ? timingDate(criteria[0], milestones, [...seen, ref.value])
    : undefined;
}

/**
 * The first day an event no longer applies, or undefined when it cannot be
 * placed. An end that includes its date counts as running to the end of that
 * year, so a finding never rests on a partial year. A one-time event's stored
 * end is unused, so its start stands in.
 */
function endedBy(event: PlanObj, milestones: PlanObj[]): Date | undefined {
  const ref = event.frequency === "once" ? event.start : event.end;
  const date = timingDate(ref, milestones);
  if (!date) return undefined;
  if (event.frequency !== "once" && asObject(ref)?.modifier === "exclude") return date;
  return new Date(Date.UTC(date.getUTCFullYear() + 1, 0, 1));
}

const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

/** Shortest space between ACA coverage and Medicare that counts as a gap. */
const GAP_MS = 28 * 24 * 60 * 60 * 1000;

const idField = (event: PlanObj) => (eventId(event) ? { eventId: eventId(event) } : {});

/**
 * Run the checks against one plan and return findings in a stable order: ACA
 * benchmark, ACA ceiling, greedy priorities, shadowed account growth, grow$
 * compounding, Textbook Withdrawals, repeated Medicare premiums, a gap before
 * Medicare, past events, then unused milestones. `now` sets the current year.
 */
export function auditPlan(plan: PlanObj, now: Date = new Date()): AuditResult {
  const findings: AuditFinding[] = [];

  // 1. An ACA Marketplace expense needs its benchmark (SLCSP) premium.
  for (const event of visibleEvents(plan.expenses)) {
    if (
      event.type === "health-care" &&
      event.healthcareType === "aca" &&
      !hasPositiveNumber(event.benchmarkAmount)
    ) {
      findings.push({
        code: "aca-missing-benchmark",
        severity: "high",
        title: "ACA Marketplace expense has no benchmark premium",
        detail:
          `The health-care expense "${eventName(event)}" is ACA Marketplace (healthcareType "aca") but ` +
          "benchmarkAmount is not a positive number. ProjectionLab models $0 Premium Tax Credit unless " +
          "benchmarkAmount (the monthly SLCSP premium) is set.",
        where: `Plan > Expenses > ${eventName(event)} > Healthcare`,
        section: "expenses",
        ...(eventId(event) ? { eventId: eventId(event) } : {}),
      });
    }
  }

  // 2. An ACA ceiling with no ACA expense has nothing to apply to.
  const taxStrategy = asObject(asObject(plan.variables)?.taxStrategy);
  if (
    taxStrategy &&
    taxStrategy.enabled !== false &&
    taxStrategy.acaCeiling === true &&
    visibleEvents(plan.expenses).every(
      (event) =>
        !(event.type === "health-care" && event.healthcareType === "aca"),
    )
  ) {
    findings.push({
      code: "aca-ceiling-without-aca-expense",
      severity: "medium",
      title: "ACA ceiling is on without an ACA Marketplace expense",
      detail:
        "Plan Settings > Tax Strategy has the ACA ceiling enabled, but no visible expenses event is an " +
        "ACA Marketplace health-care expense. The ceiling has nothing to act on; check whether the ACA " +
        "expense is missing, hidden, or mistyped.",
      where: "Plan Settings > Tax Strategy > ACA ceiling",
      section: "variables",
    });
  }

  // 3. A Max Contribution flow ordered above other flows absorbs all
  //    remaining surplus cash flow before they can be funded. ProjectionLab
  //    priorities store no cap, target, persistent or alwaysFund field.
  const priorities = visibleEvents(plan.priorities);
  for (const [index, greedy] of priorities.entries()) {
    if (
      greedy.desiredContribution !== "max" ||
      greedy.type !== "taxable"
    ) {
      continue;
    }
    const later = priorities.slice(index + 1);
    if (later.length === 0) continue;
    const starving = later.map((event) => `"${eventName(event)}"`).join(", ");
    findings.push({
      code: "greedy-flow-starves-later-priorities",
      severity: "medium",
      title: "Maximize Contribution priority starves later priorities",
      detail:
        `Priority "${eventName(greedy)}" is a Maximize Contribution ${greedy.type} flow, which takes all ` +
        `remaining surplus cash flow. It appears before ${starving}, so ${later.length === 1 ? "that flow" : "those flows"} ` +
        "may never be funded. Move it below the flows that should be funded first, or change its goal to an " +
        "amount or a percentage of remaining income.",
      where: `Plan > Priorities > ${eventName(greedy)}`,
      section: "priorities",
      ...(eventId(greedy) ? { eventId: eventId(greedy) } : {}),
    });
  }

  // 4. Prioritize Accounts bond placement can fill an early account with
  //    bonds, so its stock growth setting is not what grows the balance.
  const bondSettings = asObject(asObject(plan.variables)?.bondSettings);
  const location = asObject(bondSettings?.location);
  if (
    bondSettings &&
    bondSettings.allocationType !== "none" &&
    location?.type === "account-order" &&
    Array.isArray(location.accountOrder) &&
    location.accountOrder.length > 0
  ) {
    const first = location.accountOrder[0];
    for (const account of visibleEvents(plan.accounts)) {
      if (!["fixed", "custom"].includes(String(account.investmentGrowthType))) {
        continue;
      }
      if (asObject(account.bondSettings)?.allocation !== undefined) continue;
      if (account.id !== first && account.accountId !== first) continue;
      findings.push({
        code: "shadowed-account-growth-rate",
        severity: "medium",
        title: "Bond placement overrides this account's growth rate",
        detail:
          `Account "${eventName(account)}" uses investmentGrowthType "${account.investmentGrowthType}" ` +
          "and has no per-account bond allocation, but plan bond placement is Prioritize Accounts with " +
          "this account first. Bond prioritization fills it with bonds first, which grow at the plan's " +
          "bond rate rather than the account's stock growth rate.",
        where: `Plan > Accounts > ${eventName(account)} > Growth`,
        section: "accounts",
        ...(eventId(account) ? { eventId: eventId(account) } : {}),
      });
    }
  }

  // 5. "grow$" compounds from today, not from the event's start, which makes
  //    an event that starts later than now grow before it begins.
  for (const section of ["income", "expenses"] as const) {
    for (const event of visibleEvents(plan[section])) {
      if (event.amountType !== "grow$") continue;
      const start = asObject(event.start);
      const startsAtToday =
        start?.type === "keyword" &&
        (start.value === "beforeCurrentYear" || start.value === "now");
      if (startsAtToday) continue;
      const changeType = asObject(event.yearlyChange)?.type;
      if (changeType === "none" || changeType === "match-inflation") continue;
      findings.push({
        code: "future-grow-dollar-compounding",
        severity: "info",
        title: '"grow$" compounds from today before the event starts',
        detail:
          `The ${section} event "${eventName(event)}" has amountType "grow$" and does not start at ` +
          "beforeCurrentYear or now. Its yearlyChange rate compounds the amount starting today, before " +
          'the event even begins, unlike "today$", which starts compounding at the event\'s start. ' +
          'Check that this is intended; switch to "today$" or set yearlyChange to "none" or ' +
          '"match-inflation" if not.',
        where: `Plan > ${section === "income" ? "Income" : "Expenses"} > ${eventName(event)} > Amount`,
        section,
        ...(eventId(event) ? { eventId: eventId(event) } : {}),
      });
    }
  }

  // 6. Textbook Withdrawals supersedes discretionary spending after its start.
  const withdrawalStrategy = asObject(plan.withdrawalStrategy);
  if (withdrawalStrategy?.enabled === true) {
    findings.push({
      code: "textbook-withdrawals-override-active",
      severity: "info",
      title: "Textbook Withdrawals overrides discretionary spending events",
      detail:
        "Textbook Withdrawals is enabled. It overrides standard discretionary spending events from its " +
        "start milestone onward, so editing regular discretionary expense events after that point will " +
        "have no effect while Textbook Withdrawals is enabled.",
      where: "Plan Settings > Withdrawals > Textbook Withdrawals",
      section: "withdrawalStrategy",
    });
  }

  const milestones = milestonesOf(plan);
  const expenses = visibleEvents(plan.expenses);
  const medicare = expenses.filter((event) => event.type === "medicare");

  // 7. ProjectionLab generates an expense for Medicare premiums, so a manual
  //    one may repeat them.
  if (medicare.some((event) => event.generated === true)) {
    for (const event of expenses) {
      if (event.type === "medicare" || !/\b(medicare|part\s*[bd]|irmaa)\b/i.test(eventName(event))) continue;
      findings.push({
        code: "medicare-may-be-counted-twice",
        severity: "info",
        title: "A manual expense may repeat ProjectionLab's Medicare premiums",
        detail:
          `ProjectionLab generates a Medicare expense in this plan that covers Part B and Part D premiums, and ` +
          `the plan also has the expense "${eventName(event)}". Check that its amount leaves those premiums out ` +
          "and covers only other costs, such as dental, vision and out-of-pocket costs.",
        where: `Plan > Expenses > ${eventName(event)}`,
        section: "expenses",
        ...idField(event),
      });
    }
  }

  // 8. ACA coverage that ends before the same person's Medicare starts. A
  //    person is skipped when any end that covers them cannot be placed.
  for (const start of medicare) {
    if (start.owner !== "me" && start.owner !== "spouse") continue;
    const medicareStart = timingDate(start.start, milestones);
    const coverage = expenses.filter(
      (event) =>
        event.type === "health-care" &&
        event.healthcareType === "aca" &&
        (event.owner === start.owner || event.owner === "joint"),
    );
    if (!medicareStart || coverage.length === 0) continue;
    const ends = coverage.map((event) => ({ event, end: endedBy(event, milestones) }));
    if (ends.some(({ end }) => end === undefined)) continue;
    const last = ends.reduce((a, b) => (b.end!.getTime() > a.end!.getTime() ? b : a));
    if (medicareStart.getTime() - last.end!.getTime() < GAP_MS) continue;
    const person = start.owner === "me" ? "the plan's owner" : "the spouse";
    findings.push({
      code: "coverage-gap-before-medicare",
      severity: "medium",
      title: "ACA coverage ends before Medicare starts",
      detail:
        `The last ACA Marketplace expense that covers ${person}, "${eventName(last.event)}", ends by ` +
        `${isoDay(last.end!)}, and their Medicare starts ${isoDay(medicareStart)}. The plan may leave out ` +
        "health insurance in between. Ignore this if other coverage fills the gap.",
      where: `Plan > Expenses > ${eventName(last.event)} > End`,
      section: "expenses",
      ...idField(last.event),
    });
  }

  // 9. Income and expenses that ended before this year do nothing.
  const thisYear = Date.UTC(now.getUTCFullYear(), 0, 1);
  for (const section of ["income", "expenses"] as const) {
    for (const event of visibleEvents(plan[section])) {
      const end = endedBy(event, milestones);
      if (!end || end.getTime() > thisYear) continue;
      findings.push({
        code: "event-in-the-past",
        severity: "info",
        title: "An event ended before this year",
        detail:
          `The ${section} event "${eventName(event)}" ended before ${now.getUTCFullYear()}, so it no longer affects ` +
          "the projection. Remove it, or update its dates if it still applies.",
        where: `Plan > ${section === "income" ? "Income" : "Expenses"} > ${eventName(event)}`,
        section,
        ...idField(event),
      });
    }
  }

  // 10. Custom milestones that nothing in the plan is timed by. A milestone
  //     with a relocation acts on its own.
  const unused = milestones.filter((milestone) => {
    const id = eventId(milestone);
    if (!id || !isCustomMilestone(milestone) || asObject(milestone.relocation)?.enabled === true) return false;
    const others = { ...plan, milestones: milestones.filter((other) => other !== milestone) };
    return !JSON.stringify(others).includes(JSON.stringify(id));
  });
  if (unused.length > 0) {
    findings.push({
      code: "unused-milestones",
      severity: "info",
      title: "Custom milestones time nothing in the plan",
      detail:
        `No event, account or setting uses ${unused.map((milestone) => `"${eventName(milestone)}"`).join(", ")}. ` +
        "Something may have been meant to start or end there. A milestone kept only as a marker is fine.",
      where: "Plan > Milestones",
      section: "milestones",
    });
  }

  const countsBySeverity: Record<AuditSeverity, number> = {
    high: 0,
    medium: 0,
    info: 0,
  };
  for (const finding of findings) countsBySeverity[finding.severity]++;

  const planName = typeof plan.name === "string" && plan.name !== "" ? plan.name : "unnamed";
  const summary =
    findings.length === 0
      ? `Plan "${planName}": 0 findings from the modeling checks.`
      : `Plan "${planName}": ${findings.length} finding${findings.length === 1 ? "" : "s"} ` +
        `(${countsBySeverity.high} high, ${countsBySeverity.medium} medium, ${countsBySeverity.info} info).`;

  return { findings, findingCount: findings.length, countsBySeverity, summary };
}
