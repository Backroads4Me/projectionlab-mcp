import assert from "node:assert/strict";
import test from "node:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { v5Export } from "./fixtures/v5-export.mjs";

process.env.PL_API_KEY = "test-api-key";
process.env.PL_SNAPSHOT_DIR = join(
  mkdtempSync(join(tmpdir(), "plmcp-plan-report-")),
  "snapshots",
);
process.env.LOG_LEVEL = "error";
// Dates read in local time; UTC keeps the fixture's timestamps on their day.
process.env.TZ = "UTC";
// The tool saves its print-ready copy under the home directory.
process.env.HOME = mkdtempSync(join(tmpdir(), "plmcp-plan-report-home-"));

const { renderPlanReport } = await import("../dist/planReport.js");
const { renderSettingsReport } = await import("../dist/settingsReport.js");
const { registerPlanReportTool } = await import("../dist/tools/planReport.js");
const { printableHtml } = await import("../dist/printHtml.js");

function fakeServer() {
  const handlers = new Map();
  return {
    handlers,
    registerTool(name, _definition, handler) {
      handlers.set(name, handler);
    },
  };
}

/** The v5 fixture with a fuller Main Plan: timed events, milestones, settings. */
function exportForReport() {
  const data = v5Export();
  const main = data.documents.plans[0];
  main.milestones = [
    { id: "retirement", name: "Retirement", criteria: [{ type: "year", value: "2040-01-01" }] },
    { id: "plan_main_ms_fi", name: "Financial Independence", criteria: [{ type: "netWorth", value: 2_000_000 }] },
    { id: "lifeExpectancy", name: "Life Expectancy", criteria: { type: "age", years: 95, precision: "yearly" } },
    { id: "plan_main_ms_later", name: "Five Years In", criteria: [{ type: "milestone", value: "retirement", modifier: 5 }] },
    { id: "plan_main_ms_move", name: "Move", criteria: [{ type: "date", value: "2041-06-01" }] },
  ];
  main.income.events = [
    {
      id: "plan_main_ev_salary", kind: "income", type: "salary", name: "Salary", owner: "me",
      amount: 90_000, amountType: "today$", frequency: "yearly",
      start: { type: "keyword", value: "now" },
      end: { type: "milestone", value: "retirement", modifier: "exclude" },
      yearlyChange: { type: "inflation+", amount: 1, limitEnabled: false },
    },
    {
      id: "plan_main_ev_salary2", kind: "income", type: "salary", name: "Salary", owner: "spouse",
      amount: 60_000, amountType: "$", frequency: "yearly",
      start: { type: "year", value: "2030-01-01" },
      end: { type: "milestone", value: "retirement", modifier: 2 },
      yearlyChange: { type: "match-inflation" },
    },
  ];
  main.expenses.events = [
    {
      id: "plan_main_ev_trip", kind: "expense", type: "travel", name: "Trip", owner: "joint",
      amount: 15_000, amountType: "today$", frequency: "once",
      start: { type: "milestone", value: "plan_main_ms_fi" },
      yearlyChange: { type: "none" },
    },
  ];
  main.assets.events.push({
    id: "plan_main_ev_cabin", kind: "real-asset", type: "real-estate", name: "Cabin",
    value: 300_000, valueType: "today$", start: { type: "year", value: "2035-01-01" },
  });
  // A linked field the plan overrides is shown; the others are not.
  const brokerage = main.accounts.events[0];
  brokerage.balance = 50_000;
  brokerage.liquidity = false;
  brokerage._meta = { overriddenFields: { liquidity: true } };
  brokerage.investmentGrowthType = "plan";
  brokerage.investmentGrowthRate = 0;
  brokerage.withdraw = "after";
  brokerage.withdrawAge = { type: "milestone", value: "retirement" };
  brokerage._rothConversions = { amount: 10_000, type: "$" };
  brokerage.monteCarloTreatment = "auto";
  brokerage.bondSettings = { allocation: { data: [{ x: 1, y: 20 }, { x: 10, y: 40 }] } };
  main.variables = {
    inflation: 3,
    assumptionsMode: "fixed",
    investmentReturn: 6,
    dividendRate: 1.5,
    bondSettings: { allocationType: "custom", allocation: [{ x: 1, y: 30 }, { x: 5, y: 50 }] },
    integration: { authToken: "sensitive-token" },
  };
  main.montecarlo = { trials: 500 };
  main.startingConditionsType = "default";
  data.documents.currentFinances.accounts.asset_land.subtype = "";
  return data;
}

async function runTool(args, data = exportForReport()) {
  const server = fakeServer();
  registerPlanReportTool(server, {
    async exportData() {
      return data;
    },
  });
  return server.handlers.get("projectionlab_get_plan_report")(args);
}

async function report(planIdentifier = "Main Plan") {
  const result = await runTool({ planIdentifier });
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.content[0].text;
}

function section(text, heading) {
  const start = text.indexOf(`\n## ${heading}\n`);
  assert.notEqual(start, -1, `missing section ${heading}`);
  const end = text.indexOf("\n## ", start + 1);
  return text.slice(start, end === -1 ? undefined : end);
}

test("the header names the plan and the read date", async () => {
  const text = await report();
  assert.ok(text.startsWith("# Plan Inputs and Assumptions\n"));
  assert.match(text, /\*\*Plan:\*\* Main Plan/);
  assert.match(text, /\*\*Data read:\*\* 2023-11-14/);
  assert.doesNotMatch(text, /plan ID|plan_main\b/);
  assert.doesNotMatch(text, /independent review|holds no projections/);
});

test("the household lists each person with birth month and life expectancy", async () => {
  const household = section(await report(), "Household");
  assert.match(household, /\| Name \| Born \| Life Expectancy \|/);
  assert.match(household, /\| Alex \| April 1980 \| 95 \|/);
  assert.match(household, /\| Sam \| September 1982 \| 95 \|/);
  assert.doesNotMatch(household, /Primary|Partner \||Partner status/);
  assert.match(household, /\*Location:\* CO, US/);
});

test("Current Finances lists accounts, real assets and debts, leaving out archived ones", async () => {
  const finances = section(await report(), "Current Finances");
  assert.doesNotMatch(finances, /shared by every plan/);
  assert.doesNotMatch(finances, /### Accounts/);
  assert.match(finances, /### Real assets/);
  assert.match(finances, /Net worth: \$130,000/);
  assert.match(finances, /\| Brokerage \| taxable \| Alex \| \$50,000 \| \$40,000 \|/);
  assert.match(finances, /\| Land \| land \| Joint \| \$120,000 \| \$100,000 \| \$60,000 \|/);
  assert.match(finances, /\| Land Loan \| secured-loan \| Joint \| \$60,000 \| Land \|/);
  assert.doesNotMatch(finances, /Old Savings/);
  assert.doesNotMatch(finances, /archived/);
});

test("milestones follow Current Finances, each with its date and criteria", async () => {
  const text = await report();
  const at = text.indexOf("\n## Milestones\n");
  assert.ok(at > text.indexOf("\n## Current Finances\n") && at < text.indexOf("\n## Income\n"));
  const milestones = section(text, "Milestones");
  assert.match(milestones, /\| Milestone \| Date \| Reached When \|\n/);
  assert.match(milestones, /\| Retirement \| 2040 \| On a set date \|/);
  assert.match(
    milestones,
    /\| Financial Independence \| no fixed date \| Net worth reaches \$2,000,000 \|/,
  );
  // Alex, born April 1980, reaches 95 in April 2075.
  assert.match(milestones, /\| Life Expectancy \| Apr 2075 \| Alex at age 95 \|/);
  assert.match(milestones, /\| Five Years In \| 2045 \| Retirement \+5 \|/);
  assert.match(milestones, /\| Move \| Jun 2041 \| On a set date \|/);
});

test("income and expenses show amount basis, timing and change over time", async () => {
  const text = await report();
  const income = section(text, "Income");
  assert.match(
    income,
    /\| Salary \| Alex \| \$90,000 in today's dollars \| Yearly \| Now \(2023\) \| Retirement \(2040, excluded\) \| Inflation \+ 1% \|/,
  );
  assert.match(
    income,
    /\| Salary \| Sam \| \$60,000 in future dollars \| Yearly \| 2030 \| Retirement \+2 \(2042\) \| Match inflation \|/,
  );
  const expenses = section(text, "Expenses");
  assert.match(
    expenses,
    /\| Trip \| Joint \| \$15,000 in today's dollars \| Once \| Financial Independence \| n\/a \(one time\) \| n\/a \(one time\) \|/,
  );
});

test("plan accounts and assets leave out linked fields unless the plan overrides them", async () => {
  const text = await report();
  const accounts = section(text, "Accounts");
  assert.match(accounts, /### Brokerage/);
  assert.match(accounts, /\| \*Liquidity\* \| Off \|/);
  assert.doesNotMatch(accounts, /50,000/);
  const assets = section(text, "Assets");
  assert.match(assets, /### Land\n\nNo plan-specific settings\./);
  assert.match(assets, /### Cabin\n\nNot in Current Finances: the plan adds this item\./);
  assert.match(assets, /\$300,000 in today's dollars/);
  assert.doesNotMatch(assets, /Value type/);
});

test("plan settings are embedded with headings nested under Plan settings", async () => {
  const settings = section(await report(), "Plan settings");
  assert.match(settings, /\n### Main settings\n/);
  assert.match(settings, /\n#### Growth and inflation\n/);
  assert.doesNotMatch(settings, /\n# /);
});

test("plan settings leave out withdrawal strategy, Chance of Success and what follows", async () => {
  const data = exportForReport();
  const plan = data.documents.plans[0];
  assert.match(renderSettingsReport([plan]), /Chance of Success/);
  const settings = section(renderPlanReport(data, plan), "Plan settings");
  assert.doesNotMatch(settings, /Withdrawal strategy/);
  assert.doesNotMatch(settings, /Chance of Success|Trials/);
  assert.doesNotMatch(settings, /Not in effect|Other stored settings|integration/);
});

test("bond allocation points read as calendar years", async () => {
  const text = await report();
  // Plan year 1 is 2023, the year the data was read.
  assert.match(section(text, "Plan settings"), /\| 2023: 30%, 2027: 50% \|/);
  assert.match(section(text, "Accounts"), /\| \*Bond settings: allocation\* \| 2023: 20%, 2032: 40% \|/);
});

test("an account choice of Plan shows the plan's rate beside it", async () => {
  assert.match(section(await report(), "Accounts"), /\| \*Investment growth type\* \| Plan \(6%\) \|/);
  const data = exportForReport();
  data.documents.plans[0].variables.assumptionsMode = "historical";
  const accounts = section(renderPlanReport(data, data.documents.plans[0]), "Accounts");
  assert.match(
    accounts,
    /\| \*Investment growth type\* \| Plan \(see Growth and inflation under Plan settings\) \|/,
  );
});

test("an account's Chance of Success treatment is left out", async () => {
  assert.doesNotMatch(await report(), /Monte carlo|monteCarloTreatment/i);
});

test("secret-named fields are redacted", async () => {
  const text = await report();
  assert.doesNotMatch(text, /sensitive-token/);
});

test("an unknown plan is an error", async () => {
  const result = await runTool({ planIdentifier: "No Such Plan" });
  assert.equal(result.isError, true);
});

test("renderPlanReport reads the plan it is given", () => {
  const data = exportForReport();
  const text = renderPlanReport(data, data.documents.plans[1]);
  assert.match(text, /\*\*Plan:\*\* Retire Early/);
  assert.doesNotMatch(text, /Main Plan/);
});

test("a settings report limited to topics lists only those topics' settings in effect", () => {
  const plan = exportForReport().documents.plans[0];
  const text = renderSettingsReport([plan], { topics: ["Growth and inflation"] });
  assert.match(text, /## Growth and inflation/);
  assert.doesNotMatch(text, /Chance of Success|Bonds and dividends/);
  assert.doesNotMatch(text, /Not in effect|Other stored settings/);
});

test("an embedded settings report has no title or introduction and nests its headings", () => {
  const plan = exportForReport().documents.plans[0];
  const full = renderSettingsReport([plan]);
  const embedded = renderSettingsReport([plan], { embedded: true });
  assert.ok(full.startsWith("# "));
  assert.ok(embedded.startsWith("### "));
  assert.ok(!embedded.split("\n").some((line) => /^#{1,2} /.test(line)));
});

test("a pipe in a value is escaped once in a table cell", async () => {
  const data = exportForReport();
  data.documents.plans[0].expenses.events[0].notes = "a | b";
  const result = await runTool({ planIdentifier: "Main Plan" }, data);
  const expenses = section(result.content[0].text, "Expenses");
  assert.match(expenses, /a \\\| b/);
  assert.doesNotMatch(expenses, /a \\\\\\\| b/);
});

test("a plan on the default starting conditions has no starting conditions note", async () => {
  const text = await report();
  assert.doesNotMatch(text, /### Starting conditions/);
  const data = exportForReport();
  data.documents.plans[0].startingConditionsType = "custom";
  data.documents.plans[0].startingConditions = { netWorth: 5 };
  const result = await runTool({ planIdentifier: "Main Plan" }, data);
  assert.match(result.content[0].text, /### Starting conditions\n\nThis plan's starting conditions setting is `custom`/);
});

test("empty stored values are left out of details", async () => {
  const finances = section(await report(), "Current Finances");
  assert.doesNotMatch(finances, /Subtype/);
});

test("settings an item stores but does not use are left out", async () => {
  const accounts = section(await report(), "Accounts");
  assert.doesNotMatch(accounts, /Not in effect|Growth Rate|Roth conversions|Disabled/);
  assert.match(accounts, /\| Withdrawals \(Withdraw\) \| Reach Specific Year \|/);
  assert.match(accounts, /\| Withdrawals \(Withdraw age\) \| Retirement \(2040\) \|/);
});

test("a setting another choice leaves unused does not share its label", async () => {
  const data = exportForReport();
  data.documents.plans[0].accounts.events[0].withdraw = "EWAge";
  const result = await runTool({ planIdentifier: "Main Plan" }, data);
  const accounts = section(result.content[0].text, "Accounts");
  assert.match(accounts, /\| Withdrawals \| After Qualified Withdrawal Age \|/);
  assert.doesNotMatch(accounts, /Retirement/);
});

test("an account's RMD rules and an asset's Modify account switch are left out", async () => {
  const data = exportForReport();
  const main = data.documents.plans[0];
  main.accounts.events[0].rmdType = "us";
  main.assets.events.find((e) => e.name === "Cabin").modifyAccount = false;
  const text = (await runTool({ planIdentifier: "Main Plan" }, data)).content[0].text;
  assert.doesNotMatch(section(text, "Accounts"), /Rules/);
  assert.doesNotMatch(section(text, "Assets"), /Modify account/);
});

test("an asset lists its start, end and repeat settings first", async () => {
  const data = exportForReport();
  const assets = data.documents.plans[0].assets.events;
  const at = assets.findIndex((e) => e.name === "Cabin");
  assets[at] = {
    brokersFee: 5,
    ...assets[at],
    repeatInterval: 8,
    end: { type: "year", value: "2050-01-01" },
    repeat: true,
  };
  const cabin = section((await runTool({ planIdentifier: "Main Plan" }, data)).content[0].text, "Assets")
    .split("### Cabin")[1]
    .split("\n")
    .filter((line) => line.startsWith("| ") && !/^\| (Setting|---) /.test(line))
    .map((line) => line.split(" | ")[0].slice(2));
  assert.deepEqual(cabin.slice(0, 4), ["*Start*", "*End*", "Repeat", "*Repeat interval*"]);
});

test("the plan settings leave out withdrawal shielding and blending", async () => {
  const data = exportForReport();
  data.documents.plans[0].variables.drawdownBlendingStrategy = { enabled: true };
  const text = (await runTool({ planIdentifier: "Main Plan" }, data)).content[0].text;
  assert.doesNotMatch(section(text, "Plan settings"), /shielding/);
  assert.match(renderSettingsReport([data.documents.plans[0]]), /Withdrawal shielding and blending/);
});

test("a setting revealed by a choice the item does not store is left out", async () => {
  const data = exportForReport();
  delete data.documents.plans[0].accounts.events[0].withdraw;
  const result = await runTool({ planIdentifier: "Main Plan" }, data);
  const accounts = section(result.content[0].text, "Accounts");
  assert.doesNotMatch(accounts, /Withdrawals|Retirement/);
});

test("a setting behind an on/off control the item does not store is shown", async () => {
  const data = exportForReport();
  data.documents.currentFinances.accounts.acct_401k.EWPenaltyRate = 10;
  const result = await runTool({ planIdentifier: "Main Plan" }, data);
  assert.match(section(result.content[0].text, "Current Finances"), /Penalty Rate: 10%/);
});

test("the tool saves a print-ready owner-only HTML copy and gives its path", async () => {
  const result = await runTool({ planIdentifier: "Main Plan" });
  const note = result.content[1].text;
  const match = /Print-ready copy: (\S+\.html)/.exec(note);
  assert.ok(match, note);
  assert.ok(match[1].startsWith(join(process.env.HOME, ".projectionlab-mcp", "reports")));
  assert.match(match[1], /main-plan-\d{4}-\d{2}-\d{2}-\d{6}\.html$/);
  assert.equal(statSync(match[1]).mode & 0o777, 0o600);
  const html = readFileSync(match[1], "utf8");
  assert.match(html, /<h1>Plan Inputs and Assumptions<\/h1>/);
  assert.match(html, /<th>Milestone<\/th>/);
  assert.match(html, /@page/);
  assert.doesNotMatch(html, /sensitive-token/);
  const link = /Link: (file:\/\/\S+\.html)/.exec(note);
  assert.ok(link, note);
  assert.equal(fileURLToPath(link[1]), match[1]);
});

test("the printable page reads tables, escapes and inline styles", () => {
  const html = printableHtml(
    [
      "# Title <x>",
      "",
      "**Plan:** A & B  ",
      "*Note* and `code`",
      "",
      "| Name | Value |",
      "| --- | --- |",
      "| a \\| b | c \\\\ d |",
    ].join("\n"),
    "T",
  );
  assert.match(html, /<h1>Title &lt;x&gt;<\/h1>/);
  assert.match(html, /<button class="print-button" type="button" onclick="window\.print\(\)">Print or save as PDF<\/button>/);
  assert.match(html, /@media print \{[^}]*\}\s*\.print-button \{ display: none; \}/);
  assert.match(html, /<p><strong>Plan:<\/strong> A &amp; B<br>\n<em>Note<\/em> and <code>code<\/code><\/p>/);
  assert.match(html, /<thead><tr><th>Name<\/th><th>Value<\/th><\/tr><\/thead>/);
  assert.match(html, /<td>a \| b<\/td><td>c \\ d<\/td>/);
});

test("saving a copy prunes report copies older than 30 days", async () => {
  const dir = join(process.env.HOME, ".projectionlab-mcp", "reports");
  await runTool({ planIdentifier: "Main Plan" });
  const age = (path, days) => {
    const when = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    utimesSync(path, when, when);
  };
  const expired = join(dir, "old-plan-2020-01-01.html");
  const recent = join(dir, "recent-plan-2026-01-01.html");
  const other = join(dir, "notes.txt");
  for (const path of [expired, recent, other]) writeFileSync(path, "x");
  age(expired, 40);
  age(recent, 10);
  age(other, 40);
  const result = await runTool({ planIdentifier: "Main Plan" });
  assert.match(result.content[1].text, /kept for 30 days/);
  const deadline = Date.now() + 3000;
  while (existsSync(expired) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(!existsSync(expired), "an expired copy is pruned");
  assert.ok(existsSync(recent), "a copy inside retention stays");
  assert.ok(existsSync(other), "other files are left alone");
});

test("a birth month outside 1 to 12 dates an age milestone by its year alone", async () => {
  const data = exportForReport();
  data.documents.currentFinances.household.people.me.birthMonth = 0;
  const text = (await runTool({ planIdentifier: "Main Plan" }, data)).content[0].text;
  assert.match(section(text, "Milestones"), /\| Life Expectancy \| 2075 \| Alex at age 95 \|/);
});

test("an asset's yearly change that stores only its type reads as words", async () => {
  const data = exportForReport();
  data.documents.plans[0].assets.events.push({
    id: "plan_main_ev_car", kind: "real-asset", type: "car", name: "Car",
    value: 20_000, valueType: "today$", start: { type: "year", value: "2030-01-01" },
    yearlyChange: { type: "depreciate" },
  });
  const text = (await runTool({ planIdentifier: "Main Plan" }, data)).content[0].text;
  assert.match(section(text, "Assets"), /\| \*Yearly change\* \| Depreciate, percent not set \|/);
  assert.doesNotMatch(text, /\{"type"/);
});

test("an export without Current Finances still renders", () => {
  const data = exportForReport();
  delete data.documents.currentFinances;
  const text = renderPlanReport(data, data.documents.plans[0]);
  assert.match(text, /## Current Finances/);
});

test("a grown amount says how it grows", async () => {
  const data = exportForReport();
  Object.assign(data.documents.plans[0].expenses.events[0], { amountType: "grow$" });
  const text = (await runTool({ planIdentifier: "Main Plan" }, data)).content[0].text;
  assert.match(section(text, "Expenses"), /\$15,000, grown by its Change Over Time setting/);
  assert.doesNotMatch(text, /\(grow\$\)/);
});

test("a Change Over Time percent the plan does not store is not shown as 0%", async () => {
  const data = exportForReport();
  delete data.documents.plans[0].income.events[0].yearlyChange.amount;
  const text = (await runTool({ planIdentifier: "Main Plan" }, data)).content[0].text;
  assert.match(section(text, "Income"), /Inflation \+ percent not set/);
  assert.doesNotMatch(section(text, "Income"), /Inflation \+ 0%/);
});

test("an unnamed plan's copy is titled and named by its id", async () => {
  const data = exportForReport();
  data.documents.plans[0].name = "";
  const result = await runTool({ planIdentifier: data.documents.plans[0].id }, data);
  const path = /Print-ready copy: (\S+\.html)/.exec(result.content[1].text)?.[1];
  assert.ok(path, result.content[1].text);
  assert.match(path, new RegExp(`${data.documents.plans[0].id.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-\\d{4}`));
  assert.match(readFileSync(path, "utf8"), new RegExp(`<title>Plan Inputs and Assumptions: ${data.documents.plans[0].id}</title>`));
});

test("a print copy that cannot be saved still returns the report", async (t) => {
  if (process.platform === "win32") return t.skip("POSIX modes only");
  const home = process.env.HOME;
  process.env.HOME = mkdtempSync(join(tmpdir(), "plmcp-plan-report-readonly-"));
  mkdirSync(join(process.env.HOME, ".projectionlab-mcp"));
  chmodSync(join(process.env.HOME, ".projectionlab-mcp"), 0o500);
  try {
    const result = await runTool({ planIdentifier: "Main Plan" });
    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /^# Plan Inputs and Assumptions/);
    assert.match(result.content[1].text, /could not be saved/);
  } finally {
    chmodSync(join(process.env.HOME, ".projectionlab-mcp"), 0o700);
    process.env.HOME = home;
  }
});

test("an omitted setting is left out of Other stored settings too", () => {
  const plan = exportForReport().documents.plans[0];
  plan.variables.drawdownBlendingStrategy = { enabled: true };
  const text = renderSettingsReport([plan], { omit: ["drawdownBlendingStrategy.enabled"] });
  assert.doesNotMatch(text, /drawdownBlendingStrategy|Withdrawal shielding and blending/);
});

test("an empty topic list filters nothing", () => {
  const plan = exportForReport().documents.plans[0];
  assert.equal(renderSettingsReport([plan], { topics: [] }), renderSettingsReport([plan]));
});

test("the tool is not marked read-only, since it saves a print-ready copy", () => {
  let annotations;
  registerPlanReportTool({ registerTool(name, definition) { if (name === "projectionlab_get_plan_report") annotations = definition.annotations; } }, {});
  assert.equal(annotations.readOnlyHint, false);
  assert.equal(annotations.destructiveHint, false);
});
