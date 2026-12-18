import { getEvents, type PlanObj } from "./plans.js";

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

/** A Max Contribution flow is capped only by a switch or a positive target/limit. */
function hasPriorityCap(event: PlanObj): boolean {
  if (event.limitEnabled === true) return true;
  return hasPositiveNumber(event.target) || hasPositiveNumber(event.limit);
}

/**
 * Run the six checks against one plan and return findings in a stable order:
 * ACA benchmark, ACA ceiling, greedy priorities, shadowed account growth,
 * grow$ compounding, then Textbook Withdrawals.
 */
export function auditPlan(plan: PlanObj): AuditResult {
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

  // 3. An uncapped Max Contribution flow ordered above other flows absorbs
  //    all remaining surplus cash flow before they can be funded.
  const priorities = visibleEvents(plan.priorities);
  for (const [index, greedy] of priorities.entries()) {
    if (
      greedy.desiredContribution !== "max" ||
      !["taxable", "savings"].includes(String(greedy.type)) ||
      hasPriorityCap(greedy)
    ) {
      continue;
    }
    const later = priorities
      .slice(index + 1)
      .filter((event) => event.persistent !== true && event.alwaysFund !== true);
    if (later.length === 0) continue;
    const starving = later.map((event) => `"${eventName(event)}"`).join(", ");
    findings.push({
      code: "greedy-flow-starves-later-priorities",
      severity: "medium",
      title: "Uncapped Maximize Contribution flow starves later priorities",
      detail:
        `Priority "${eventName(greedy)}" is an uncapped Maximize Contribution ${greedy.type} flow. ` +
        `It appears before ${starving}, which ${later.length === 1 ? "is" : "are"} not marked persistent or ` +
        "always-fund, so it absorbs all remaining surplus cash flow and the later flows may never be funded. " +
        "Add a cap or target, or move it below the flows that should be funded first.",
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
          "beforeCurrentYear or now. Its yearlyChange rate compounds the amount starting today—before " +
          'the event even begins—unlike "today$", which starts compounding at the event\'s start. ' +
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

  const countsBySeverity: Record<AuditSeverity, number> = {
    high: 0,
    medium: 0,
    info: 0,
  };
  for (const finding of findings) countsBySeverity[finding.severity]++;

  const planName = typeof plan.name === "string" && plan.name !== "" ? plan.name : "unnamed";
  const summary =
    findings.length === 0
      ? `Plan "${planName}": 0 findings from the six modeling checks.`
      : `Plan "${planName}": ${findings.length} finding${findings.length === 1 ? "" : "s"} ` +
        `(${countsBySeverity.high} high, ${countsBySeverity.medium} medium, ${countsBySeverity.info} info).`;

  return { findings, findingCount: findings.length, countsBySeverity, summary };
}
