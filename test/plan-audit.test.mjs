// The deterministic plan audit: every check, each with a positive trigger,
// a clean case, and no findings for hidden events.

import assert from "node:assert/strict";
import test from "node:test";
import { asV5Export } from "./helpers/v5-envelope.mjs";

process.env.PL_API_KEY = "test-api-key";
process.env.LOG_LEVEL = "error";

const { auditPlan } = await import("../dist/planAudit.js");
const { registerAuditPlanTool } = await import("../dist/tools/auditPlan.js");

const plan = (overrides = {}) => ({ id: "plan-1", name: "Main", ...overrides });
const codes = (result) => result.findings.map((finding) => finding.code);
const has = (result, code) => codes(result).includes(code);

test("a plan with no risky setup has no findings", () => {
  const result = auditPlan(
    plan({
      income: {
        events: [
          {
            id: "salary",
            type: "salary",
            amountType: "today$",
            start: { type: "keyword", value: "beforeCurrentYear" },
            yearlyChange: { type: "match-inflation" },
          },
        ],
      },
      expenses: { events: [{ id: "living", type: "living-expenses", amountType: "today$" }] },
      priorities: { events: [{ id: "save", desiredContribution: "amount", type: "taxable" }] },
      accounts: { events: [{ id: "acct", investmentGrowthType: "fixed" }] },
      variables: { bondSettings: { allocationType: "none" } },
      withdrawalStrategy: { enabled: false },
    }),
  );
  assert.equal(result.findingCount, 0);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.countsBySeverity, { high: 0, medium: 0, info: 0 });
  assert.match(result.summary, /0 findings/);
});

test("ACA Marketplace expense without a positive benchmarkAmount is a high finding", () => {
  const event = (extra = {}) => ({
    id: "aca",
    name: "ACA Plan",
    type: "health-care",
    healthcareType: "aca",
    ...extra,
  });
  for (const extra of [{}, { benchmarkAmount: 0 }, { benchmarkAmount: 650 }]) {
    const result = auditPlan(plan({ expenses: { events: [event(extra)] } }));
    assert.equal(has(result, "aca-missing-benchmark"), extra.benchmarkAmount !== 650, JSON.stringify(extra));
    if (extra.benchmarkAmount !== 650) {
      const finding = result.findings.find((f) => f.code === "aca-missing-benchmark");
      assert.equal(finding.severity, "high");
      assert.equal(finding.section, "expenses");
      assert.equal(finding.eventId, "aca");
      assert.match(finding.detail, /benchmarkAmount/);
    }
  }
  const hidden = auditPlan(plan({ expenses: { events: [event({ hidden: true })] } }));
  assert.equal(has(hidden, "aca-missing-benchmark"), false);
});

test("ACA ceiling without a visible ACA expense is a medium finding", () => {
  const withCeiling = (expenses, tax = { enabled: true, acaCeiling: true }) =>
    auditPlan(
      plan({
        variables: { taxStrategy: tax },
        expenses: { events: expenses },
      }),
    );
  const aca = { type: "health-care", healthcareType: "aca", name: "ACA" };
  assert.equal(has(withCeiling([]), "aca-ceiling-without-aca-expense"), true);
  assert.equal(has(withCeiling([{ ...aca, hidden: true }]), "aca-ceiling-without-aca-expense"), true);
  assert.equal(has(withCeiling([aca]), "aca-ceiling-without-aca-expense"), false);
  assert.equal(
    has(withCeiling([], { enabled: false, acaCeiling: true }), "aca-ceiling-without-aca-expense"),
    false,
  );
  assert.equal(
    has(withCeiling([], { enabled: true, acaCeiling: false }), "aca-ceiling-without-aca-expense"),
    false,
  );
  const finding = withCeiling([]).findings.find((f) => f.code === "aca-ceiling-without-aca-expense");
  assert.equal(finding.severity, "medium");
  assert.match(finding.detail, /ACA ceiling/);
});

test("a Maximize Contribution priority above later priorities is a medium finding", () => {
  const priority = (extra = {}) => ({
    id: "greedy",
    name: "Greedy",
    desiredContribution: "max",
    type: "taxable",
    ...extra,
  });
  const later = (extra = {}) => ({ id: "later", name: "Later", ...extra });

  const result = auditPlan(
    plan({ priorities: { events: [priority(), later()] } }),
  );
  assert.equal(has(result, "greedy-flow-starves-later-priorities"), true);
  const finding = result.findings.find((f) => f.code === "greedy-flow-starves-later-priorities");
  assert.equal(finding.severity, "medium");
  assert.equal(finding.section, "priorities");
  assert.equal(finding.eventId, "greedy");

  const cleanCases = [
    [priority({ hidden: true }), later()],
    [priority(), later({ hidden: true })],
    [priority({ desiredContribution: "amount" }), later()],
    [priority({ type: "tax-deferred" }), later()],
    [priority()],
  ];
  for (const events of cleanCases) {
    assert.equal(
      has(auditPlan(plan({ priorities: { events } })), "greedy-flow-starves-later-priorities"),
      false,
      JSON.stringify(events),
    );
  }

  // Fields ProjectionLab does not store on a priority neither cap a Max
  // Contribution flow nor exempt a later flow from being starved.
  const unsupportedFields = [
    [priority({ limitEnabled: true }), later()],
    [priority({ target: 100_000 }), later()],
    [priority({ limit: 100_000 }), later()],
    [priority(), later({ persistent: true })],
    [priority(), later({ alwaysFund: true })],
  ];
  for (const events of unsupportedFields) {
    assert.equal(
      has(auditPlan(plan({ priorities: { events } })), "greedy-flow-starves-later-priorities"),
      true,
      JSON.stringify(events),
    );
  }
});

test("Prioritize Accounts bond placement shadowing a stock growth rate is a medium finding", () => {
  const account = (extra = {}) => ({
    id: "acct",
    accountId: "cf-acct",
    name: "Brokerage",
    investmentGrowthType: "fixed",
    ...extra,
  });
  const shadowed = (events, bond = {}, extraVariables = {}) =>
    auditPlan(
      plan({
        accounts: { events },
        variables: {
          bondSettings: {
            allocationType: "custom",
            location: { type: "account-order", accountOrder: ["acct"] },
            ...bond,
          },
          ...extraVariables,
        },
      }),
    );

  const result = shadowed([account()]);
  assert.equal(has(result, "shadowed-account-growth-rate"), true);
  const finding = result.findings.find((f) => f.code === "shadowed-account-growth-rate");
  assert.equal(finding.severity, "medium");
  assert.equal(finding.section, "accounts");
  assert.equal(finding.eventId, "acct");
  assert.equal(
    has(
      shadowed(
        [account({ id: "different", accountId: "cf-acct" })],
        { location: { type: "account-order", accountOrder: ["cf-acct"] } },
      ),
      "shadowed-account-growth-rate",
    ),
    true,
  );
  assert.equal(has(shadowed([account({ bondSettings: { allocation: { data: [] } } })]), "shadowed-account-growth-rate"), false);
  assert.equal(has(shadowed([account()], { allocationType: "none" }), "shadowed-account-growth-rate"), false);
  assert.equal(has(shadowed([account()], { location: { type: "distribute", accountOrder: ["acct"] } }), "shadowed-account-growth-rate"), false);
  assert.equal(has(shadowed([account()], { location: { type: "account-order", accountOrder: ["another"] } }), "shadowed-account-growth-rate"), false);
  assert.equal(has(shadowed([account({ investmentGrowthType: "none" })]), "shadowed-account-growth-rate"), false);
  assert.equal(has(shadowed([account({ hidden: true })]), "shadowed-account-growth-rate"), false);
});

test("grow$ with a rate and a later start is an info finding in both income and expenses", () => {
  const growEvent = (extra = {}) => ({
    id: "grow",
    name: "Raise",
    amountType: "grow$",
    start: { type: "year", value: "2030-01-01" },
    yearlyChange: { type: "increase", amount: 3 },
    ...extra,
  });
  for (const section of ["income", "expenses"]) {
    const result = auditPlan(plan({ [section]: { events: [growEvent()] } }));
    assert.equal(has(result, "future-grow-dollar-compounding"), true, section);
    const finding = result.findings.find((f) => f.code === "future-grow-dollar-compounding");
    assert.equal(finding.severity, "info");
    assert.equal(finding.section, section);
    assert.equal(finding.eventId, "grow");
  }
  const cleanCases = [
    growEvent({ start: { type: "keyword", value: "beforeCurrentYear" } }),
    growEvent({ start: { type: "keyword", value: "now" } }),
    growEvent({ yearlyChange: { type: "none" } }),
    growEvent({ yearlyChange: { type: "match-inflation" } }),
    growEvent({ amountType: "today$" }),
    growEvent({ hidden: true }),
  ];
  for (const event of cleanCases) {
    assert.equal(
      has(auditPlan(plan({ expenses: { events: [event] } })), "future-grow-dollar-compounding"),
      false,
      JSON.stringify(event),
    );
  }
});

test("Textbook Withdrawals enabled is an info finding", () => {
  const enabled = auditPlan(plan({ withdrawalStrategy: { enabled: true } }));
  assert.equal(has(enabled, "textbook-withdrawals-override-active"), true);
  const finding = enabled.findings.find((f) => f.code === "textbook-withdrawals-override-active");
  assert.equal(finding.severity, "info");
  assert.equal(finding.section, "withdrawalStrategy");
  assert.match(finding.detail, /from its start milestone onward/);
  assert.equal(has(auditPlan(plan({ withdrawalStrategy: { enabled: false } })), "textbook-withdrawals-override-active"), false);
  assert.equal(has(auditPlan(plan()), "textbook-withdrawals-override-active"), false);
});

test("the audit tool is read-only, returns the required shape, and names an unknown plan", async () => {
  const state = {
    plans: [
      plan({
        expenses: {
          events: [
            { id: "aca", name: "ACA Plan", type: "health-care", healthcareType: "aca" },
          ],
        },
      }),
      { id: "plan-2", name: "Clean" },
    ],
  };
  const bridge = {
    async exportData() {
      return asV5Export(structuredClone(state));
    },
  };
  const handlers = new Map();
  const definitions = new Map();
  const server = {
    registerTool(name, definition, handler) {
      handlers.set(name, handler);
      definitions.set(name, definition);
    },
  };
  registerAuditPlanTool(server, bridge);
  const definition = definitions.get("projectionlab_audit_plan");
  assert.equal(definition.annotations.readOnlyHint, true);
  assert.equal(definition.annotations.destructiveHint, false);
  assert.equal(definition.annotations.idempotentHint, true);
  assert.equal(definition.annotations.openWorldHint, true);

  const output = JSON.parse(
    (await handlers.get("projectionlab_audit_plan")({ planIdentifier: "Main" })).content[0].text,
  );
  assert.equal(output.planName, "Main");
  assert.equal(output.planId, "plan-1");
  assert.equal(output.findingCount, 1);
  assert.deepEqual(output.countsBySeverity, { high: 1, medium: 0, info: 0 });
  assert.equal(output.findings[0].code, "aca-missing-benchmark");
  assert.match(output.summary, /1 finding/);

  const clean = JSON.parse(
    (await handlers.get("projectionlab_audit_plan")({ planIdentifier: "plan-2" })).content[0].text,
  );
  assert.equal(clean.findingCount, 0);
  const missing = JSON.parse(
    (await handlers.get("projectionlab_audit_plan")({ planIdentifier: "Nope" })).content[0].text,
  );
  assert.equal(missing.error, "INVALID_INPUT");
});

const NOW = new Date("2030-06-15T00:00:00Z");
const ms = (id, value, extra = {}) => ({ id, name: id, criteria: [{ type: "date", value }], removable: true, ...extra });
const at = (value, modifier = "exclude") => ({ type: "milestone", value, modifier });
const medicare = (owner, value) => ({
  id: `medicare-${owner}`, name: "Medicare", type: "medicare", generated: true, owner,
  start: { type: "date", value }, end: { type: "keyword", value: "endOfPlan", modifier: "include" },
});
const aca = (id, owner, end, extra = {}) => ({
  id, name: id, type: "health-care", healthcareType: "aca", benchmarkAmount: 500, owner, end, ...extra,
});
const auditExpenses = (events, milestones = []) => auditPlan(plan({ expenses: { events }, milestones }), NOW);

test("a manual Medicare expense beside the generated one may repeat its premiums", () => {
  const manual = (name, extra = {}) => ({ id: "m", name, type: "health-care", healthcareType: "standard", ...extra });
  const code = "medicare-may-be-counted-twice";
  const generated = medicare("me", "2040-01-01");
  const found = auditExpenses([generated, manual("Medicare extras")]).findings.find((f) => f.code === code);
  assert.equal(found.severity, "info");
  assert.equal(found.eventId, "m");
  assert.ok(has(auditExpenses([generated, manual("Part B premium")]), code));
  assert.ok(!has(auditExpenses([generated, manual("Dental")]), code));
  assert.ok(!has(auditExpenses([generated, manual("Spare part before trip")]), code));
  assert.ok(!has(auditExpenses([manual("Medicare extras")]), code));
  assert.ok(!has(auditExpenses([generated, manual("Medicare extras", { hidden: true })]), code));
});

test("ACA coverage that ends before the same person's Medicare is a gap", () => {
  const code = "coverage-gap-before-medicare";
  const milestones = [ms("early", "2038-01-01"), ms("birthday", "2040-09-01"), ms("follows", "x", { criteria: [at("early", "include")] })];
  const check = (events) => auditExpenses([medicare("me", "2040-09-01"), ...events], milestones);
  const gap = check([aca("joint plan", "joint", at("early"))]).findings.find((f) => f.code === code);
  assert.equal(gap.severity, "medium");
  assert.match(gap.detail, /2038-01-01.*2040-09-01/);
  assert.ok(has(check([aca("a", "me", at("follows"))]), code), "a milestone set by another milestone");
  assert.ok(!has(check([aca("a", "me", at("birthday"))]), code));
  assert.ok(!has(check([aca("a", "joint", at("early")), aca("b", "me", at("birthday"))]), code), "a later expense covers it");
  assert.ok(!has(check([aca("a", "spouse", at("early"))]), code), "another person's coverage");
  assert.ok(!has(check([aca("a", "me", { type: "milestone", value: "early", modifier: 2 })]), code), "an offset is not guessed");
  assert.ok(!has(check([aca("a", "me", { type: "keyword", value: "endOfPlan" })]), code));
});

test("income and expenses that ended before this year are listed", () => {
  const code = "event-in-the-past";
  const check = (event) => has(auditPlan(plan({ income: { events: [{ id: "i", name: "Job", ...event }] } }), NOW), code);
  assert.ok(check({ end: { type: "year", value: "2030-01-01", modifier: "exclude" } }));
  assert.ok(!check({ end: { type: "year", value: "2030-01-01", modifier: "include" } }));
  assert.ok(check({ end: { type: "year", value: "2029-01-01", modifier: "include" } }));
  const once = (value) => ({ frequency: "once", start: { type: "date", value }, end: at("none") });
  assert.ok(check(once("2029-05-01")));
  assert.ok(!check(once("2030-05-01")));
  assert.ok(!check({}));
});

test("custom milestones that nothing uses are listed together", () => {
  const code = "unused-milestones";
  const milestones = [
    ms("used", "2040-01-01"),
    ms("chained", "2041-01-01"),
    ms("follower", "", { criteria: [at("chained")] }),
    ms("idle", "2042-01-01"),
    ms("move", "2043-01-01", { relocation: { enabled: true } }),
    ms("college", "2044-01-01", { removable: undefined, createdOn: "2030-01-01" }),
    { id: "retirement", name: "Retirement", criteria: [] },
  ];
  const result = auditPlan(plan({ milestones, expenses: { events: [{ id: "e", start: at("used", "include") }] } }), NOW);
  const found = result.findings.filter((f) => f.code === code);
  assert.equal(found.length, 1);
  assert.match(found[0].detail, /"follower", "idle", "college"/);
  assert.doesNotMatch(found[0].detail, /used"|chained|move|Retirement/);
});
