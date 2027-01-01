// The ProjectionLab 5 data model (src/dataModel.ts) and the
// projectionlab://data-model and projectionlab://knowledge resources.

import assert from "node:assert/strict";
import test from "node:test";
import { v5Export } from "./fixtures/v5-export.mjs";

const {
  DATA_MODEL_V5_GROUPS,
  DATA_MODEL_V5_PROJECTIONLAB_VERSION,
  getDataModelGroups,
  matchDataModelField,
  annotateAddressableValues,
  refusedEnumChoices,
  enumRefusalError,
} = await import("../dist/dataModel.js");

const {
  renderDataModelMarkdown,
  registerDataModelResource,
} = await import("../dist/resources/dataModel.js");

const { KNOWLEDGE, registerKnowledgeResource } = await import(
  "../dist/resources/knowledge.js"
);

const { exportSections, sectionOf } = await import("../dist/layout.js");

function fakeServer() {
  const resources = new Map();
  return {
    resources,
    registerResource(name, uri, meta, handler) {
      resources.set(uri, { name, meta, handler });
    },
  };
}

test("getDataModelGroups returns the ProjectionLab 5 groups", () => {
  const v5Groups = getDataModelGroups();
  assert.equal(v5Groups, DATA_MODEL_V5_GROUPS);

  // v5 includes envelope, currentFinances, accounts, assets, income, expenses, settings, accountHistory
  const scopes = new Set(v5Groups.map((g) => g.scope));
  assert.ok(scopes.has("envelope"));
  assert.ok(scopes.has("currentFinances"));
  assert.ok(scopes.has("accounts"));
  assert.ok(scopes.has("assets"));
  assert.ok(scopes.has("income"));
  assert.ok(scopes.has("expenses"));
  assert.ok(scopes.has("priorities"));
  assert.ok(scopes.has("milestones"));
  assert.ok(scopes.has("variables"));
  assert.ok(scopes.has("montecarlo"));
  assert.ok(scopes.has("withdrawalStrategy"));
  assert.ok(scopes.has("settings"));
  assert.ok(scopes.has("accountHistory"));

  // v5 fields are export-shape unless a stored-value test on ProjectionLab 5 confirmed them
  const observedV5 = new Set([
    "milestones.removable",
    "milestones.createdOn",
    // Written to a plan copy in ProjectionLab 5.0.1 and read back in its projection.
    "milestones.relocation",
    "milestones.relocation.enabled",
    "milestones.relocation.config.country",
    "milestones.relocation.config.state",
    "milestones.relocation.config.locality",
    "accounts.rothConversions",
    "accounts.rothConversions.type",
    "accounts.rothConversions.start.type",
    "accounts.rothConversions.start.value",
    "accounts.rothConversions.start.modifier",
    "accounts.rothConversions.data",
    "variables.bondSettings.allocation",
    "variables.alignment.type",
    "variables.alignment.date",
    "settings.plan.alignment.type",
    "settings.plan.alignment.date",
    "expenses.fundWithAccounts",
    // Confirmed against the ProjectionLab 5.0.0 web build: the option arrays the
    // app ships, the labels it renders, and the code that binds each array to its
    // field.
    "assets.interestType",
    "assets.compounding",
    "assets.yearlyChange.type",
    "income.yearlyChange.type",
    "income.yearlyChange.amount",
    "income.yearlyChange.limit",
    "income.yearlyChange.limitType",
    "income.yearlyChange.custom",
    "expenses.spendingType",
    "expenses.yearlyChange.type",
    "expenses.yearlyChange.amount",
    "expenses.yearlyChange.limit",
    "expenses.yearlyChange.limitType",
    "expenses.yearlyChange.custom",
    "priorities.desiredContribution",
    "accounts.owner",
    "accounts.liquidity",
    "accounts.withdraw",
    "accounts.withdrawAge",
    "accounts.investmentGrowthType",
    "accounts.investmentGrowthRate",
    "accounts.dividendType",
    "accounts.dividendRate",
    "accounts.yearlyFee",
    "accounts.yearlyFeeType",
    "accounts.rmdType",
    "accounts.EWAge",
    "accounts.hasEWPenalty",
    "accounts.EWPenaltyRate",
    "expenses.healthcareType",
    // Stored values seen on a plan copy after setting them in the app.
    "expenses.benchmarkAmount",
    "variables.flexSpending.enabled",
    "variables.flexSpending.scope",
    "variables.flexSpending.interpolation",
    "variables.flexSpending.points",
    "variables.flexSpending.start",
    "variables.flexSpending.end",
    "settings.layout.cardDensity",
    "settings.montecarlo.chart.type",
    // Seen in the ProjectionLab 5 settings survey: the on-screen control and the
    // stored value it writes.
    "assets.assessedValue",
    "assets.assessedValueGrowthRateLimit",
    "assets.assessedValueGrowthRateLimitType",
    "assets.assessedValueType",
    "assets.brokersFee",
    "assets.cancelRent",
    "assets.capGainsTaxFreePercent",
    "assets.classification",
    "assets.downPaymentType",
    "assets.end.value",
    "assets.estimateQBI",
    "assets.estimateRentalDeductions",
    "assets.fundWithAccounts",
    "assets.improvementRate",
    "assets.improvementRateType",
    "assets.incomeRate",
    "assets.incomeRateType",
    "assets.initialBuildingValue",
    "assets.initialBuildingValueType",
    "assets.insuranceRate",
    "assets.insuranceRateType",
    "assets.investable",
    "assets.liquidity",
    "assets.maintenanceRate",
    "assets.maintenanceRateType",
    "assets.managementRate",
    "assets.managementRateType",
    "assets.monthlyHOA",
    "assets.monthlyHOAType",
    "assets.monthlyPaymentType",
    "assets.offsetAccounts",
    "assets.owner",
    "assets.percentRented",
    "assets.purchasePriceType",
    "assets.repeat",
    "assets.repeatEnd.modifier",
    "assets.repeatEnd.type",
    "assets.repeatEnd.value",
    "assets.repeatInterval",
    "assets.repeatIntervalType",
    "assets.repeatKeepLast",
    "assets.repeatScaler",
    "assets.routeToAccounts",
    "assets.selfEmployment",
    "assets.sellIfNeeded",
    "assets.subtractFromLiquidNetWorth",
    "assets.taxRate",
    "assets.taxRateType",
    "assets.valueType",
    "assets.yearlyChange.amount",
    "assets.yearlyChange.custom",
    "assets.yearlyChange.limit",
    "assets.yearlyChange.limitEnabled",
    "assets.yearlyChange.limitType",
    "expenses.amountType",
    "expenses.deductFromIncomeId",
    "expenses.discretionaryPercent",
    "expenses.frequency",
    "expenses.itemized",
    "expenses.routeToAccounts",
    "expenses.taxDeductible",
    "expenses.yearlyChange.limitEnabled",
    "income.amountType",
    "income.frequency",
    "income.isPassiveIncome",
    "income.repeat",
    "income.routeToAccounts",
    "income.taxCharacter",
    "income.taxExempt",
    "income.withholdingMode",
    "income.withholdingRate",
    "income.yearlyChange.limitEnabled",
    "montecarlo.metric",
    "montecarlo.splitPoint",
    "montecarlo.splitPointModifier",
    "montecarlo.statsMetric",
    "variables.bondDividendRateCustom.data",
    "variables.bondDividendRateCustom.type",
    "variables.bondDividendRateModifier",
    "variables.bondDividendTax.brackets",
    "variables.bondDividendTax.brackets.*.end",
    "variables.bondDividendTax.brackets.*.rate",
    "variables.bondDividendTax.brackets.*.start",
    "variables.bondDividendTax.offset",
    "variables.bondDividendTaxMode",
    "variables.bondDividendTaxRate",
    "variables.bondInvestmentReturnCustom.data",
    "variables.bondInvestmentReturnCustom.type",
    "variables.bondInvestmentReturnModifier",
    "variables.capGains.allowance",
    "variables.capGains.brackets",
    "variables.capGains.brackets.*.end",
    "variables.capGains.brackets.*.rate",
    "variables.capGains.brackets.*.start",
    "variables.capGains.notProgressive",
    "variables.capGains.offset",
    "variables.capGainsMode",
    "variables.capGainsTaxAsIncome",
    "variables.capGainsTaxRate",
    "variables.capGainsTaxablePercent",
    "variables.dividendRateCustom.data",
    "variables.dividendRateCustom.type",
    "variables.dividendRateModifier",
    "variables.dividendTax.allowance",
    "variables.dividendTax.brackets",
    "variables.dividendTax.brackets.*.end",
    "variables.dividendTax.brackets.*.rate",
    "variables.dividendTax.brackets.*.start",
    "variables.dividendTax.offset",
    "variables.dividendTaxMode",
    "variables.dividendTaxRate",
    "variables.drawdownBlendingStrategy.end",
    "variables.drawdownBlendingStrategy.start",
    "variables.effectiveIncomeTaxRate",
    "variables.fttMode",
    "variables.fttRate",
    "variables.fttTaxableEvent",
    "variables.gainHarvestingStrategy.capGainsBracketRate",
    "variables.gainHarvestingStrategy.end",
    "variables.gainHarvestingStrategy.maxAnnualGain",
    "variables.gainHarvestingStrategy.sourceAccountIds",
    "variables.gainHarvestingStrategy.start",
    "variables.incomeTaxExtra",
    "variables.incomeTaxExtra.*.brackets",
    "variables.incomeTaxExtra.*.brackets.*.end",
    "variables.incomeTaxExtra.*.brackets.*.rate",
    "variables.incomeTaxExtra.*.brackets.*.start",
    "variables.incomeTaxExtra.*.icon",
    "variables.incomeTaxExtra.*.isPercentOfNationalIncomeTax",
    "variables.incomeTaxExtra.*.name",
    "variables.incomeTaxExtra.*.notProgressive",
    "variables.incomeTaxExtra.*.reducesTaxableIncome",
    "variables.incomeTaxExtra.*.standardDeduction",
    "variables.incomeTaxMode",
    "variables.incomeTaxNational",
    "variables.incomeTaxNational.brackets",
    "variables.incomeTaxNational.brackets.*.end",
    "variables.incomeTaxNational.brackets.*.rate",
    "variables.incomeTaxNational.brackets.*.start",
    "variables.incomeTaxNational.icon",
    "variables.incomeTaxNational.name",
    "variables.incomeTaxNational.standardDeduction",
    "variables.inflationCustom.data",
    "variables.inflationCustom.type",
    "variables.inflationModifier",
    "variables.investmentReturnCustom.data",
    "variables.investmentReturnCustom.type",
    "variables.investmentReturnModifier",
    "variables.rothConversionStrategy.enabled",
    "variables.rothConversionStrategy.sourceAccountIds",
    "variables.rothConversionStrategy.start",
    "variables.rothConversionStrategy.end",
    "variables.rothConversionStrategy.maxAnnualAmount",
    "variables.taxStrategy.enabled",
    "variables.taxStrategy.end",
    "variables.taxStrategy.incomeThreshold",
    "variables.taxStrategy.incomeThresholdType",
    "variables.taxStrategy.start",
    "variables.taxStrategy.type",
    "variables.usDependentCareCredit",
    "variables.wealthTax.allowance",
    "variables.wealthTax.brackets",
    "variables.wealthTax.brackets.*.end",
    "variables.wealthTax.brackets.*.rate",
    "variables.wealthTax.brackets.*.start",
    "variables.wealthTax.notProgressive",
    "variables.wealthTax.standardDeduction",
    "variables.wealthTaxMetric",
    "variables.wealthTaxMode",
    "variables.wealthTaxRate",
    "withdrawalStrategy.1/N.max",
    "withdrawalStrategy.1/N.maxEnabled",
    "withdrawalStrategy.1/N.maxType",
    "withdrawalStrategy.1/N.min",
    "withdrawalStrategy.1/N.minEnabled",
    "withdrawalStrategy.1/N.minType",
    "withdrawalStrategy.clyatt-95%.max",
    "withdrawalStrategy.clyatt-95%.maxEnabled",
    "withdrawalStrategy.clyatt-95%.maxType",
    "withdrawalStrategy.clyatt-95%.min",
    "withdrawalStrategy.clyatt-95%.minEnabled",
    "withdrawalStrategy.clyatt-95%.minType",
    "withdrawalStrategy.fixed-%.max",
    "withdrawalStrategy.fixed-%.maxEnabled",
    "withdrawalStrategy.fixed-%.maxType",
    "withdrawalStrategy.fixed-%.min",
    "withdrawalStrategy.fixed-%.minEnabled",
    "withdrawalStrategy.fixed-%.minType",
    "withdrawalStrategy.guyton-klinger.max",
    "withdrawalStrategy.guyton-klinger.maxEnabled",
    "withdrawalStrategy.guyton-klinger.maxType",
    "withdrawalStrategy.guyton-klinger.min",
    "withdrawalStrategy.guyton-klinger.minEnabled",
    "withdrawalStrategy.guyton-klinger.minType",
    "withdrawalStrategy.initial-%.max",
    "withdrawalStrategy.initial-%.maxEnabled",
    "withdrawalStrategy.initial-%.maxType",
    "withdrawalStrategy.initial-%.min",
    "withdrawalStrategy.initial-%.minEnabled",
    "withdrawalStrategy.initial-%.minType",
    "withdrawalStrategy.kitces-ratchet.max",
    "withdrawalStrategy.kitces-ratchet.maxEnabled",
    "withdrawalStrategy.kitces-ratchet.maxType",
    "withdrawalStrategy.kitces-ratchet.min",
    "withdrawalStrategy.kitces-ratchet.minEnabled",
    "withdrawalStrategy.kitces-ratchet.minType",
    "withdrawalStrategy.vpw.max",
    "withdrawalStrategy.vpw.maxEnabled",
    "withdrawalStrategy.vpw.maxType",
    "withdrawalStrategy.vpw.min",
    "withdrawalStrategy.vpw.minEnabled",
    "withdrawalStrategy.vpw.minType",
  ]);
  // Read from the ProjectionLab 5.0.0 web build's form and engine code only.
  const appCodeV5 = new Set([
    "expenses.advanceCreditPercent",
    "expenses.householdSize",
    "variables.localIncomeTaxRate",
    "accounts.hidden",
    "accounts.isPassiveIncome",
    "accounts.monteCarloTreatment",
    "accounts.withdrawContribsFree",
    "assets.customIcon",
    "assets.hidden",
    "assets.icon",
    "assets.isPassiveIncome",
    "assets.modifyAccount",
    "expenses._meta.deletion",
    "expenses.customIcon",
    "expenses.displaySection",
    "expenses.fundWithAccount",
    "expenses.generated",
    "expenses.healthcareInflationModifier",
    "expenses.hidden",
    "expenses.icon",
    "expenses.modifyAccount",
    "expenses.partAPremium",
    "expenses.partBPremium",
    "expenses.partDPremium",
    "expenses.supplementalPremium",
    "expenses.supplementalType",
    "income.customIcon",
    "income.displaySection",
    "income.fundWithAccount",
    "income.hidden",
    "income.icon",
    "income.modifyAccount",
    "priorities.customIcon",
    "priorities.goalIntent",
    "priorities.hidden",
    "priorities.icon",
  ]);
  // Account-level metric switches seen in their drawers and in the settings
  // store, not changed.
  const uiLabelV5 = new Set([
    "settings.spending.taxes",
    "settings.spending.mortgage",
    "settings.spending.mortgagePrincipal",
    "settings.spending.consumerDebtPrincipal",
    "settings.effectiveTaxRate.income.nonTaxableCapitalWithdrawals",
    "settings.effectiveTaxRate.income.nonTaxableSaleProceeds",
    "settings.effectiveTaxRate.income.taxFreeDistributions",
    "settings.effectiveTaxRate.tax.local",
    "settings.effectiveTaxRate.tax.property",
  ]);
  for (const group of v5Groups) {
    for (const [pattern, field] of Object.entries(group.fields)) {
      const key = `${group.scope}.${pattern}`;
      assert.equal(
        field.evidence,
        observedV5.has(key)
          ? "observed"
          : appCodeV5.has(key)
            ? "app-code"
            : uiLabelV5.has(key)
              ? "ui-label"
              : "export-shape",
        `Field ${key} has the wrong evidence`,
      );
    }
  }
});

test("matchDataModelField matches v5 fields", () => {
  // v5 field matches
  const kindField = matchDataModelField("accounts", "kind");
  assert.ok(kindField);
  assert.equal(kindField.evidence, "export-shape");
  assert.deepEqual(kindField.allowedValues, ["account", "debt", "real-asset"]);

  const archivedField = matchDataModelField("accounts", "archivedOn");
  assert.ok(archivedField);
  assert.equal(archivedField.evidence, "export-shape");
  assert.match(archivedField.note ?? "", /archived accounts/);

  const securedField = matchDataModelField("accounts", "securedByAssetId");
  assert.ok(securedField);
  assert.equal(securedField.evidence, "export-shape");
  assert.match(securedField.note ?? "", /secured by an asset/);

  const incomeTypeField = matchDataModelField("income", "start.type");
  assert.ok(incomeTypeField);
  assert.equal(incomeTypeField.evidence, "export-shape");
  assert.deepEqual(incomeTypeField.allowedValues, [
    "date",
    "year",
    "age",
    "milestone",
    "lifeExpectancy",
    "lastLifeExpectancy",
    "keyword",
  ]);

  const expenseTypeField = matchDataModelField("expenses", "spendingType");
  assert.ok(expenseTypeField);
  assert.equal(expenseTypeField.evidence, "observed");
  assert.deepEqual(expenseTypeField.allowedValues, [
    "essential",
    "discretionary",
    "hybrid",
    "none",
  ]);

  const historyBalanceField = matchDataModelField(
    "accountHistory",
    "acct_brokerage.2025.balance.acct_brokerage",
  );
  assert.ok(historyBalanceField);
  assert.equal(historyBalanceField.evidence, "export-shape");
  assert.equal(historyBalanceField.units, "dollars");

  const settingsPlanActive = matchDataModelField("settings", "plan.activeId");
  assert.ok(settingsPlanActive);
  assert.equal(settingsPlanActive.evidence, "export-shape");

  // ProjectionLab 4 Current Finances collections are not in the data model.
  assert.equal(matchDataModelField("savingsAccounts", "balance"), undefined);
});

test("annotateAddressableValues annotates v5 values", () => {
  const v5Values = [
    { path: "kind", value: "account" },
    { path: "balance", value: 1000 },
    { path: "unrecognized", value: "foo" },
  ];
  const annotatedV5 = annotateAddressableValues("accounts", v5Values);
  assert.equal(annotatedV5[0].description !== undefined, true);
  assert.deepEqual(annotatedV5[0].allowedValues, ["account", "debt", "real-asset"]);
  assert.equal(annotatedV5[1].units, "dollars");
  // An export-shape list is a hint: a write is not held to it.
  assert.equal(annotatedV5[0].allowedValuesEnforced, false);
  assert.equal(annotatedV5[1].allowedValuesEnforced, undefined);
  assert.equal(annotatedV5[2].description, undefined);

  const [inflation] = annotateAddressableValues("variables", [{ path: "inflation", value: 3 }]);
  assert.equal(inflation.units, "percentage points");
});

test("annotateAddressableValues flags an observed v5 list as enforced", () => {
  const [growth] = annotateAddressableValues(
    "accounts",
    [{ path: "investmentGrowthType", value: "plan" }],
  );
  assert.deepEqual(growth.allowedValues, ["plan", "fixed", "custom", "none"]);
  assert.equal(growth.allowedValuesEnforced, true);
});

test("refusedEnumChoices and enumRefusalError refuse only observed option lists", () => {
  // v5 fields carry export-shape evidence; writes are refused only on observed option lists
  const v5Choices = refusedEnumChoices("accounts", "kind", "unsupported");
  assert.equal(v5Choices, undefined);

  // variables.assumptionsMode is export-shape on ProjectionLab 5, so its list is a hint.
  assert.equal(refusedEnumChoices("variables", "assumptionsMode", "invalid"), undefined);

  const refusal = enumRefusalError("variables", "alignment.type", "fiscal");
  assert.ok(refusal);
  assert.equal(refusal.code, "INVALID_INPUT");
  assert.equal(enumRefusalError("variables", "alignment.type", "rolling"), undefined);

  // v5 year alignment is an observed enum, on a plan and in settings
  const alignments = ["calendar", "rolling", "au-tax", "uk-tax", "custom"];
  assert.deepEqual(refusedEnumChoices("variables", "alignment.type", "fiscal"), alignments);
  assert.deepEqual(refusedEnumChoices("settings", "plan.alignment.type", "fiscal"), alignments);
  for (const value of alignments) {
    assert.equal(refusedEnumChoices("variables", "alignment.type", value), undefined);
  }
});

test("v5 account growth and dividend sources accept every option the app offers", () => {
  // The build's Stock Growth Rate and Stock Dividend Yield menus each offer
  // plan, fixed, custom and none, with no account-type filter.
  const sources = ["plan", "fixed", "custom", "none"];
  for (const field of ["investmentGrowthType", "dividendType"]) {
    for (const value of sources) {
      assert.equal(
        refusedEnumChoices("accounts", field, value),
        undefined,
        `${field} refuses "${value}"`,
      );
    }
    assert.deepEqual(refusedEnumChoices("accounts", field, "rate"), sources);
  }
});

test("projectionlab://data-model renders the ProjectionLab 5 data model", async () => {
  const server = fakeServer();
  registerDataModelResource(server);

  const handler = server.resources.get("projectionlab://data-model").handler;
  const res = await handler(new URL("projectionlab://data-model"));
  const markdown = res.contents[0].text;
  assert.equal(markdown, renderDataModelMarkdown());
  assert.equal(markdown.includes("ProjectionLab 4"), false);

  assert.match(markdown, /ProjectionLab 5\.0\.0/);
  assert.match(markdown, /documents\.currentFinances\.accounts/);
  assert.match(markdown, /`kind` \[export-shape\]/);
  assert.match(markdown, /Allowed values: account, debt, real-asset/);
  assert.match(markdown, /`archivedOn` \[export-shape\]/);
  assert.match(markdown, /`securedByAssetId` \[export-shape\]/);
  assert.match(markdown, /`start\.type` \[export-shape\]/);
  assert.match(
    markdown,
    /Allowed values: date, year, age, milestone, lifeExpectancy, lastLifeExpectancy, keyword/,
  );
  assert.match(markdown, /## Application and plan settings/);
  assert.match(markdown, /`plan\.activeId` \[export-shape\]/);
  assert.match(markdown, /## Account history/);

  // Evidence legend check
  assert.match(markdown, /Evidence tags: \[export-shape\] means/);
  assert.match(markdown, /\[observed\] means a value was set through the ProjectionLab 5 UI/);
  assert.match(markdown, /\[ui-label\] means the control was seen in the ProjectionLab 5 UI/);
  assert.match(markdown, /\[app-code\] means the field was read from ProjectionLab 5\.0\.0/);
  assert.match(markdown, /`plan\.alignment\.type` \[observed\]/);
  assert.match(
    markdown,
    /Allowed values: calendar, rolling, au-tax, uk-tax, custom\. A write of any other value is refused\./,
  );
  assert.equal(
    /Allowed values: account, debt, real-asset\. A write/.test(markdown),
    false,
    "an export-shape list is printed without the enforcement sentence",
  );

  // Requirement: solo 401k prose without guessed string
  assert.match(markdown, /Solo 401k, Roth Solo 401k, and SEP IRA/);
  assert.match(markdown, /"roth-401k"/);
  assert.match(markdown, /subtype "sep"/);
  assert.equal(markdown.includes("solo-401k"), false);

  // Requirement: no em dashes
  assert.equal(markdown.includes("\u2014"), false);

  // No unescaped dollar amounts resembling regex capture groups
  assert.equal(/\$\d/.test(markdown), false);
});

test("projectionlab://knowledge renders the ProjectionLab 5 reference", async () => {
  const server = fakeServer();
  registerKnowledgeResource(server);

  const handler = server.resources.get("projectionlab://knowledge").handler;
  const res = await handler(new URL("projectionlab://knowledge"));
  const markdown = res.contents[0].text;
  assert.equal(markdown, KNOWLEDGE);

  assert.match(markdown, /# ProjectionLab 5 & FIRE Reference/);
  assert.match(markdown, /Plugin API contract 2/);
  assert.match(markdown, /documents: { currentFinances, plans, settings, accountHistory }/);
  assert.match(markdown, /documents\.currentFinances/);
  assert.match(markdown, /`"account"`/);
  assert.match(markdown, /`"debt"`/);
  assert.match(markdown, /`"real-asset"`/);
  assert.match(markdown, /`archivedOn`/);
  assert.match(markdown, /`securedByAssetId`/);
  assert.match(markdown, /`settings\.plan\.activeId`/);
  assert.match(markdown, /documents\.accountHistory/);

  // Evidence legend check
  assert.match(markdown, /## Evidence legend/);
  for (const tag of ["observed", "ui-label", "app-code", "export-shape"]) {
    assert.match(markdown, new RegExp(`- \`\\[${tag}\\]\`: `), `legend explains [${tag}]`);
  }
  assert.match(markdown, /Writes are refused only on an `\[observed\]` option list/);

  // Requirement: solo 401k prose without guessed string
  assert.match(markdown, /Solo 401k, Roth Solo 401k, and SEP IRA/);
  assert.match(markdown, /"roth-401k"/);
  assert.match(markdown, /subtype: "sep"/);
  assert.equal(markdown.includes("solo-401k"), false);

  // Requirement: no em dashes
  assert.equal(markdown.includes("\u2014"), false);

  // Requirement: no changelog wording
  assert.equal(/\bpreviously\b/i.test(markdown), false);
  assert.equal(/\bchanged to\b/i.test(markdown), false);
});

test("exportSections and sectionOf operate on synthetic v5 export", () => {
  const raw = v5Export();

  const sections = exportSections(raw);
  assert.ok(sections.currentFinances);
  assert.ok(sections.plans);
  assert.ok(sections.settings);
  assert.ok(sections.accountHistory);

  assert.equal(sections.accountHistory, raw.documents.accountHistory);
  assert.equal(sectionOf(raw, "currentFinances"), raw.documents.currentFinances);
  assert.equal(sectionOf(raw, "plans"), raw.documents.plans);
  assert.equal(sectionOf(raw, "settings"), raw.documents.settings);
});
