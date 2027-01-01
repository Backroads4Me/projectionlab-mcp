import { ProjectionLabError } from "./errors.js";

/**
 * Verified field knowledge for the values this server reads and writes.
 * Single source for the `projectionlab://data-model` resource, the
 * `listPaths` annotations, and the enum refusals in the shared write path.
 *
 * Entries carry evidence:
 * - "observed": a value was set through the UI and the stored value was
 *   read back (or matched field-for-field against a known plan).
 * - "ui-label": the control was seen in the UI but not confirmed by a
 *   stored-value test.
 * - "export-shape": the field and its value type appear in a ProjectionLab 5
 *   export; its meaning is not yet confirmed by a stored-value test.
 * - "app-code": read from ProjectionLab 5.0.0's shipped app code (its field
 *   registries, forms and simulation engine); not yet confirmed by a
 *   stored-value test.
 * Only fields confirmed against ProjectionLab 5.0.0, or plan settings
 * confirmed against ProjectionLab 4.6.0 and carried as export-shape, are
 * listed; fields known from names alone are left out entirely.
 */
export const DATA_MODEL_V5_PROJECTIONLAB_VERSION = "5.0.1";

export type DataModelEvidence = "observed" | "ui-label" | "export-shape" | "app-code";

export interface DataModelField {
  description: string;
  /** Scale for numeric fields, e.g. "percentage points" or "decimal fraction". */
  units?: string;
  /** Complete set of values an enum field accepts. */
  allowedValues?: readonly string[];
  /** Which other field must be set for this field to matter. */
  enabledBy?: string;
  note?: string;
  /** Label of the control that shows this field in ProjectionLab 5.0.0. */
  uiLabel?: string;
  /** Where that control is in ProjectionLab 5.0.0, including the mode or
   * choice that must be selected for it to appear. */
  uiLocation?: string;
  evidence: DataModelEvidence;
}

export interface DataModelGroup {
  /** Prefix the paths are listed and written under: a settings section,
   * an event section, or a Current Finances collection. */
  scope: string;
  title: string;
  fields: Record<string, DataModelField>;
}

const PCT = "percentage points";
const FRAC = "decimal fraction";
const DOLLARS = "dollars";
const YEARS = "years";

// Roth conversion time range shapes, observed in ProjectionLab 5.0.0's Roth
// Conversion Settings drawer.
const ROTH_TIME_NOTE =
  'Shapes: keyword { "type": "keyword", "value": "now" | "beforeCurrentYear" | "endOfPlan", "modifier": "include" }; ' +
  'milestone { "type": "milestone", "value": <milestone id>, "modifier": "include" }; ' +
  'year { "type": "year", "value": "YYYY-01-01" }; ' +
  'age { "type": "age", "personId": "me" | <person id>, "years": <number>, "precision": "yearly", "modifier": "include" | "exclude" }, ' +
  'where "include" is the age picker\'s From and "exclude" its After.';

// Life expectancy timing shapes, from ProjectionLab 5.0.0's time-binding
// constructors (app-code).
const TIMING_NOTE =
  'The life expectancy types carry people, not a value: { "type": "lifeExpectancy", "personId": <id> } ' +
  'and { "type": "lastLifeExpectancy", "personIds": [<id>, <id>] }, the later of two people\'s life ' +
  "expectancies, with the two ids different and in ascending order. Ids are household.people.*.id of " +
  "the plan's household (Current Finances, or the plan's own Starting Conditions when it is custom); " +
  "lastLifeExpectancy needs two people. Either may carry modifier. Write the whole start or end object.";

// Plan settings groups as confirmed against ProjectionLab 4.6.0. ProjectionLab
// 5 stores the same fields; DATA_MODEL_V5_GROUPS carries them as
// export-shape until each is confirmed there by a stored-value test.
const PLAN_SETTINGS_GROUPS: readonly DataModelGroup[] = [
  {
    scope: "variables",
    title: "Plan settings: variables (assumptions, tax, estate, flows)",
    fields: {
      assumptionsMode: {
        description:
          "Return and inflation modeling mode: static baseline rates, a backtested historical sequence, or custom piecewise curves.",
        allowedValues: ["fixed", "historical", "custom"],
        evidence: "observed",
        note: '"historical" enables startYear and loopYear; "custom" enables the *Custom curve objects.',
      },
      inflation: {
        description:
          "Annual baseline inflation rate applied to living expenses and cost escalations.",
        units: PCT,
        evidence: "observed",
        note: "Write 3.25 for 3.25%, not 0.0325.",
      },
      investmentReturn: {
        description: "Expected annual capital appreciation of stock equity investments.",
        units: PCT,
        evidence: "observed",
        note: "Write 5 for 5%.",
      },
      dividendRate: {
        description: "Annual dividend yield on stock equity investments.",
        units: PCT,
        evidence: "observed",
      },
      bondInvestmentReturn: {
        description: "Capital appreciation rate of fixed-income holdings.",
        units: PCT,
        evidence: "observed",
      },
      bondDividendRate: {
        description: "Annual coupon or interest yield on bond holdings.",
        units: PCT,
        evidence: "observed",
      },
      benefitColaModifier: {
        description:
          "Adjustment to the cost-of-living raise applied to Social Security benefits relative to baseline inflation.",
        units: PCT,
        evidence: "ui-label",
        note: "0 applies baseline inflation unchanged.",
      },
      startYear: {
        description: "Historical calendar year that anchors the projection start.",
        units: "calendar year",
        enabledBy: 'assumptionsMode "historical"',
        evidence: "ui-label",
      },
      loopYear: {
        description:
          "Historical year to jump back to when the projection outlasts the historical data range.",
        units: "calendar year",
        enabledBy: 'assumptionsMode "historical"',
        evidence: "ui-label",
      },
      "dividendSettings.reinvestment.enabled": {
        description:
          "When true, stock dividends are reinvested into the originating account instead of paid out.",
        evidence: "ui-label",
      },
      "dividendSettings.composition.qualifiedPercent": {
        description:
          "Share of stock dividends taxed at preferential capital gains rates; the remainder is ordinary income.",
        units: PCT,
        evidence: "ui-label",
      },
      "dividendSettings.composition.country": {
        description: "Tax jurisdiction country as an ISO country string.",
        evidence: "ui-label",
      },
      "bondSettings.allocationType": {
        description: "How the target portfolio bond allocation is modeled.",
        allowedValues: ["none", "target", "custom"],
        evidence: "observed",
      },
      "bondSettings.allocation": {
        description:
          "Timeline coordinate points defining the target bond allocation percentage over time.",
        evidence: "ui-label",
        note: "Array of { x, y } points where y is a percentage (0-100).",
      },
      "bondSettings.location.type": {
        description: "How target bonds are placed across individual accounts.",
        allowedValues: ["evenly", "account-order"],
        evidence: "observed",
        note: '"account-order" uses bondSettings.location.accountOrder.',
      },
      "bondSettings.location.accountOrder": {
        description:
          "Ordered account UUIDs giving the priority in which accounts are filled with bonds.",
        enabledBy: 'bondSettings.location.type "account-order"',
        evidence: "observed",
      },
      "bondSettings.composition.municipalPercent": {
        description:
          "Share of bond income that is federally tax-exempt municipal income; the remainder is fully taxable.",
        units: PCT,
        evidence: "ui-label",
      },
      "bondSettings.composition.treasuryPercent": {
        description:
          "Share of bond income that is state tax-exempt treasury income.",
        units: PCT,
        evidence: "ui-label",
      },
      estimateTaxes: {
        description: "Enables or disables algorithmic tax estimation for the plan.",
        evidence: "ui-label",
      },
      filingStatus: {
        description: "Tax filing status used by tax estimation.",
        allowedValues: ["single", "joint", "head-of-household", "separate"],
        evidence: "ui-label",
      },
      "withholding.taxDeferred": {
        description:
          "Rate withheld at tax-deferred withdrawal to model interim cash flow before annual tax reconciliation.",
        units: PCT,
        evidence: "observed",
      },
      "withholding.taxable": {
        description: "Rate withheld at taxable withdrawal.",
        units: PCT,
        evidence: "observed",
      },
      "withholding.conversions": {
        description: "Rate withheld at Roth conversions.",
        units: PCT,
        evidence: "observed",
      },
      bbbSaltReversion: {
        description:
          "When true, assumes the increased SALT deduction cap expires on its statutory schedule.",
        evidence: "observed",
      },
      bbbSeniorReversion: {
        description:
          "When true, assumes the senior bonus deduction expires on its statutory schedule.",
        evidence: "ui-label",
      },
      incomeTaxModifier: {
        description: "Shifts statutory ordinary income bracket rates up or down across the board.",
        units: PCT,
        evidence: "ui-label",
      },
      capGainsModifier: {
        description: "Shifts statutory capital gains rates up or down across the board.",
        units: PCT,
        evidence: "ui-label",
      },
      "taxStrategy.type": {
        description: "Tax strategy mode: fill a target bracket, optimize, or compare.",
        allowedValues: ["bracket", "optimize", "compare"],
        evidence: "ui-label",
      },
      "taxStrategy.bracketRate": {
        description:
          "Marginal ordinary income bracket to fill with strategic Roth conversions.",
        units: FRAC,
        evidence: "observed",
        note: "Write 0.22 for 22%, not 22. Typical choices: 0.1, 0.12, 0.22, 0.24, 0.32, 0.35.",
      },
      "taxStrategy.capGainsBracketRate": {
        description: "Capital gains bracket to stay within.",
        units: FRAC,
        evidence: "observed",
        note: "Write 0.15 for the 15% bracket or 0 for the tax-free threshold.",
      },
      "taxStrategy.niitCeiling": {
        description:
          "When true, caps investment income below the net investment income tax threshold.",
        evidence: "observed",
      },
      "taxStrategy.irmaaCeiling": {
        description: "When true, caps MAGI below Medicare premium surcharge cliffs.",
        evidence: "observed",
      },
      "taxStrategy.irmaaCliffIndex": {
        description: "Which Medicare premium surcharge cliff to stay below.",
        units: "count",
        enabledBy: "taxStrategy.irmaaCeiling",
        note: "0 is the first cliff (no surcharges); higher indexes are later cliffs.",
        evidence: "observed",
      },
      "taxStrategy.acaCeiling": {
        description: "When true, caps MAGI to protect ACA premium tax credits.",
        evidence: "observed",
      },
      "taxStrategy.federalPovertyLevelMultiple": {
        description: "Federal poverty level multiplier the ACA subsidy cap targets.",
        units: "count",
        enabledBy: "taxStrategy.acaCeiling",
        note: "An integer multiplier: 4 means 400% of the federal poverty level.",
        evidence: "observed",
      },
      "rothConversionStrategy.enabled": {
        description: "Enables strategic Roth conversions.",
        evidence: "ui-label",
      },
      "gainHarvestingStrategy.enabled": {
        description: "Enables systematic harvesting within the zero capital gains bracket.",
        evidence: "ui-label",
      },
      "drawdownBlendingStrategy.enabled": {
        description: "Enables withdrawal shielding and blended account decumulation.",
        evidence: "ui-label",
      },
      drawdownOrder: {
        description:
          "Ordered account categories used to cover cash deficits, liquidated front to back.",
        evidence: "ui-label",
        note: 'Elements include "excess-cash", "taxable", "hsa-medical", "ira/401k", "free-roth-ira-contributions", "roth-ira", "non-qualified-ira/401k", "non-qualified-roth", "non-qualified-hsa", "all-cash".',
      },
      "estate.taxDeferredRate": {
        description: "Ordinary income rate heirs pay on inherited pre-tax accounts.",
        units: PCT,
        evidence: "ui-label",
      },
      "estate.taxableGainsRate": {
        description:
          "Capital gains rate on taxable accounts when no basis step-up is assumed.",
        units: PCT,
        enabledBy: 'estate.stepUpBasis false',
        evidence: "ui-label",
      },
      "estate.stepUpBasis": {
        description:
          "When true, taxable holdings are assumed to receive a full basis step-up at death.",
        evidence: "ui-label",
      },
      "estate.assetLiquidationFee": {
        description: "Transaction, legal, and broker fees on liquidating real property.",
        units: PCT,
        evidence: "ui-label",
      },
      "estate.charityRate": {
        description: "Share of the gross estate bequeathed to charity.",
        units: PCT,
        evidence: "ui-label",
      },
      "estate.adminRate": {
        description: "Probate, legal, and executor settlement costs.",
        units: PCT,
        evidence: "ui-label",
      },
      cashFlowDefault: {
        description: "What happens to leftover annual cash after all priorities are funded.",
        allowedValues: ["save", "spend"],
        evidence: "observed",
        note: '"save" adds it to cash holdings; "spend" treats it as discretionary spending.',
      },
    },
  },
  {
    scope: "montecarlo",
    title: "Plan settings: montecarlo (Chance of Success simulation)",
    fields: {
      trials: {
        description: "Number of simulated trial paths to run.",
        units: "count",
        evidence: "observed",
      },
      iterations: {
        description: "Concurrent simulation worker tasks.",
        units: "count",
        evidence: "ui-label",
      },
      sampling: {
        description: "How historical market data is sampled for each trial.",
        allowedValues: [
          "random-start-random-restart",
          "block-bootstrap",
          "random-year",
        ],
        evidence: "observed",
        note: '"block-bootstrap" samples blocks of blockSize consecutive years.',
      },
      blockSize: {
        description: "Length of the consecutive-year blocks sampled per trial.",
        units: YEARS,
        enabledBy: 'sampling "block-bootstrap"',
        evidence: "ui-label",
      },
      mode: {
        description: "Data sources feeding the simulation.",
        allowedValues: ["backtest", "custom", "blended"],
        evidence: "ui-label",
      },
      trialMetric: {
        description: "Metric that decides success or failure of each trial.",
        evidence: "ui-label",
        note: 'Typically "netWorth".',
      },
      statsMetric: {
        description: "Metric plotted as the primary percentile-band distribution.",
        evidence: "ui-label",
        note: 'Typically "liquidNetWorth".',
      },
      metrics: {
        description: "Metrics monitored during the simulation.",
        evidence: "ui-label",
        note: 'Array of strings such as "netWorth", "liquidNetWorth", "expenses", "taxes", "effectiveTaxRate", "savingsRate", "wr".',
      },
      investmentReturn: {
        description: "Source of the stock growth rate distribution.",
        allowedValues: ["custom", "backtest"],
        evidence: "observed",
      },
      investmentReturnMean: {
        description: "Mean annual stock growth used when sampling is custom.",
        units: PCT,
        enabledBy: 'investmentReturn "custom"',
        evidence: "observed",
      },
      investmentReturnStdDev: {
        description: "Standard deviation of annual stock growth.",
        units: PCT,
        enabledBy: 'investmentReturn "custom"',
        evidence: "observed",
      },
      dividendRate: {
        description: "Source of the stock dividend distribution.",
        allowedValues: ["custom", "backtest"],
        evidence: "observed",
      },
      dividendRateMean: {
        description: "Mean annual dividend yield used when sampling is custom.",
        units: PCT,
        enabledBy: 'dividendRate "custom"',
        evidence: "observed",
      },
      dividendRateStdDev: {
        description: "Standard deviation of the annual dividend yield.",
        units: PCT,
        enabledBy: 'dividendRate "custom"',
        evidence: "observed",
      },
      inflation: {
        description: "Source of the inflation distribution.",
        allowedValues: ["custom", "backtest"],
        evidence: "observed",
      },
      inflationMean: {
        description: "Mean annual inflation used when sampling is custom.",
        units: PCT,
        enabledBy: 'inflation "custom"',
        evidence: "observed",
      },
      inflationStdDev: {
        description: "Standard deviation of annual inflation.",
        units: PCT,
        enabledBy: 'inflation "custom"',
        evidence: "observed",
      },
      bondReturn: {
        description: "Source of the bond return distribution.",
        allowedValues: ["custom", "backtest"],
        evidence: "observed",
      },
      bondReturnMean: {
        description: "Mean annual bond return used when sampling is custom.",
        units: PCT,
        enabledBy: 'bondReturn "custom"',
        evidence: "observed",
      },
      bondReturnStdDev: {
        description: "Standard deviation of the annual bond return.",
        units: PCT,
        enabledBy: 'bondReturn "custom"',
        evidence: "observed",
      },
      cryptoReturn: {
        description: "Source of the crypto return distribution.",
        allowedValues: ["custom", "backtest"],
        evidence: "observed",
      },
      cryptoReturnMean: {
        description: "Mean annual crypto return used when sampling is custom.",
        units: PCT,
        enabledBy: 'cryptoReturn "custom"',
        evidence: "observed",
      },
      cryptoReturnStdDev: {
        description: "Standard deviation of the annual crypto return.",
        units: PCT,
        enabledBy: 'cryptoReturn "custom"',
        evidence: "observed",
      },
    },
  },
  {
    scope: "withdrawalStrategy",
    title: "Plan settings: withdrawalStrategy (textbook withdrawals)",
    fields: {
      enabled: {
        description:
          "When true, overrides standard plan discretionary events and applies the active withdrawal rule from start onward.",
        evidence: "observed",
      },
      strategy: {
        description: "Active withdrawal rule.",
        allowedValues: [
          "initial-%",
          "fixed-%",
          "fixed-amount",
          "kitces-ratchet",
          "vpw",
          "1/N",
          "clyatt-95%",
          "guyton-klinger",
        ],
        evidence: "observed",
        note: 'The parameter block for the active rule lives under a key of the same name, e.g. "fixed-%.amount".',
      },
      "start.type": {
        description: "Kind of the begin-strategy reference.",
        allowedValues: ["milestone"],
        evidence: "ui-label",
      },
      "start.value": {
        description: "Milestone ID at which the strategy begins.",
        evidence: "ui-label",
      },
      "start.modifier": {
        description: "Offset applied to the begin-strategy milestone.",
        evidence: "ui-label",
      },
      income: {
        description: "How planned income interacts with the withdrawal amount.",
        allowedValues: ["decrease-drawdown", "add-to-drawdown", "ignore"],
        evidence: "ui-label",
      },
      spendMode: {
        description:
          'Whether the strategy targets net withdrawals ("withdraw", spend is reduced when taxes are incurred) or gross annual spend ("spend", withdrawals are grossed up to cover taxes).',
        allowedValues: ["withdraw", "spend"],
        evidence: "ui-label",
      },
      "initial-%.amount": {
        description: "Initial withdrawal rate of the starting portfolio.",
        units: PCT,
        evidence: "ui-label",
      },
      "initial-%.minType": {
        description: "Basis of the minimum drawdown bound.",
        allowedValues: ["today$", "future$", "%"],
        evidence: "ui-label",
      },
      "initial-%.maxType": {
        description: "Basis of the maximum drawdown bound.",
        allowedValues: ["today$", "future$", "%"],
        evidence: "ui-label",
      },
      "fixed-%.amount": {
        description: "Withdrawal rate of the current portfolio balance each year.",
        units: PCT,
        evidence: "ui-label",
      },
      "fixed-%.minType": {
        description: "Basis of the minimum drawdown bound.",
        allowedValues: ["today$", "future$", "%"],
        evidence: "ui-label",
      },
      "fixed-%.maxType": {
        description: "Basis of the maximum drawdown bound.",
        allowedValues: ["today$", "future$", "%"],
        evidence: "ui-label",
      },
      "fixed-amount.amount": {
        description: "Fixed dollar amount withdrawn each year.",
        units: DOLLARS,
        evidence: "ui-label",
      },
      "fixed-amount.amountType": {
        description: "Currency basis of the fixed withdrawal amount.",
        allowedValues: ["today$", "future$"],
        evidence: "ui-label",
      },
      "fixed-amount.adjust": {
        description: "When true, adjusts the fixed amount for inflation.",
        evidence: "ui-label",
      },
      "kitces-ratchet.amount": {
        description: "Initial withdrawal rate of the current portfolio.",
        units: PCT,
        evidence: "ui-label",
      },
      "kitces-ratchet.threshold": {
        description: "Portfolio change that triggers a ratchet adjustment.",
        units: PCT,
        evidence: "ui-label",
      },
      "kitces-ratchet.ratchet": {
        description: "Adjustment applied to the withdrawal when a ratchet fires.",
        units: PCT,
        evidence: "ui-label",
      },
      "kitces-ratchet.cooldown": {
        description: "Years before the ratchet may adjust again.",
        units: YEARS,
        evidence: "ui-label",
      },
      "clyatt-95%.amount": {
        description: "Initial withdrawal rate of the current portfolio.",
        units: PCT,
        evidence: "ui-label",
      },
      "clyatt-95%.percentOfPrevious": {
        description: "Share of the previous year's withdrawal taken when the portfolio fell.",
        units: PCT,
        evidence: "ui-label",
        note: "95 implements the 95% rule.",
      },
      "guyton-klinger.amount": {
        description: "Initial withdrawal rate of the starting portfolio.",
        units: PCT,
        evidence: "ui-label",
      },
      "guyton-klinger.guardrail": {
        description: "Deviation from the initial rate that trips a guardrail.",
        units: PCT,
        evidence: "ui-label",
      },
      "guyton-klinger.adjustment": {
        description: "Adjustment applied to the withdrawal when a guardrail trips.",
        units: PCT,
        evidence: "ui-label",
      },
    },
  },
];

function asExportShapeGroup(group: DataModelGroup): DataModelGroup {
  const fields: Record<string, DataModelField> = {};
  for (const [pattern, field] of Object.entries(group.fields)) {
    fields[pattern] = { ...field, evidence: "export-shape" };
  }
  return { ...group, fields };
}

// Year alignment in ProjectionLab 5. Every choice was set in a plan's Override
// Year Alignment control and read back; Account Settings offers the same
// choices, and "calendar" and "custom" were read back from it as well.
const ALIGNMENT_TYPES = ["calendar", "rolling", "au-tax", "uk-tax", "custom"] as const;
const ALIGNMENT_NOTE =
  '"calendar" runs January to December; "rolling" stores no date and counts plan years from the current month; "au-tax" stores date "2000-07-01" and "uk-tax" stores "2000-04-01"; "custom" stores the chosen starting month as "2000-MM-01". The plan ends on the last day of the plan year that holds the household\'s latest life expectancy, so changing the alignment can add or remove a plan year.';
const ALIGNMENT_DATE_DESCRIPTION =
  'Month each plan year starts, as "2000-MM-01"; only the month is meaningful.';

const VARIABLES_V5_BASE = asExportShapeGroup(
  PLAN_SETTINGS_GROUPS.find((g) => g.scope === "variables")!,
);
const VARIABLES_V5_GROUP: DataModelGroup = {
  ...VARIABLES_V5_BASE,
  fields: {
    ...VARIABLES_V5_BASE.fields,
    "bondSettings.allocation": {
      ...VARIABLES_V5_BASE.fields["bondSettings.allocation"],
      evidence: "observed",
      note:
        "Array of { x, y } points: x is the plan year (1 is the current plan year) and y is a percentage (0-100). " +
        "ProjectionLab keeps the last point on the plan's final year. When a change of year alignment shortens the plan, the app moves that point to the new final year; when the plan lengthens again, it adds a point at the new final year and keeps the moved one.",
    },
    "flexSpending.enabled": {
      description: "When true, the plan's Flexible Spending rules scale spending with market performance.",
      evidence: "observed",
      note:
        'The None / Flexible toggle: None stores false, Flexible stores true. Flexible Spending is a premium feature. It applies in every simulation ProjectionLab runs, the projection and each Chance of Success trial alike.',
    },
    "flexSpending.scope": {
      description: "Which spending the rules flex.",
      allowedValues: ["discretionary", "all"],
      evidence: "observed",
      note:
        '"discretionary" is Discretionary Spending, "Flex discretionary spending only." (observed). "all" is All Spending, "Flex all spending except taxes, debt payments, real asset insurance, and HOA fees." (observed).',
    },
    "flexSpending.interpolation": {
      description: "How spending changes between rules.",
      allowedValues: ["none", "linear"],
      evidence: "observed",
      note:
        '"none" is Step, "Apply rules only when the threshold is met." (observed). "linear" is Linear, "Interpolate between rules." (observed).',
    },
    "flexSpending.points": {
      description:
        "The rules, as an array of { x, y } points. x is the market change from the return index's prior all-time high; y is the spending response.",
      units: PCT,
      evidence: "observed",
      note:
        'Both are signed percentage points. Negative x is "Down from ATH", positive "Up from ATH"; negative y is "Decrease Spending", positive "Increase Spending". The rule "When performance is down 20% from ATH, flex discretionary spending, decrease 30%" stores { "x": -20, "y": -30 }, the default rule. The app keeps x and y each from -100 to 10000 and the points sorted by x, and adds an implicit { "x": 0, "y": 0 }, so performance at the all-time high leaves spending unchanged. Writes are refused unless points is a non-empty array of finite { x, y } numbers in those ranges, sorted by x with no repeated x.',
    },
    "flexSpending.start": {
      description: "Start of the Time Range the rules apply in, a timing reference like an event's start.",
      evidence: "observed",
      note:
        'Stored only while the Time Range switch is on, as { "type": "keyword", "value": "beforeCurrentYear" } by default; with the switch off ("Flex spending will apply throughout the entire plan.") the export has neither start nor end. The range applies only when both start and end are set. Turn the switch on in ProjectionLab before changing it here.',
    },
    "flexSpending.end": {
      description: "End of the Time Range the rules apply in, a timing reference like an event's end.",
      evidence: "observed",
      note: 'Stored only while the Time Range switch is on, as { "type": "keyword", "value": "endOfPlan", "modifier": "include" } by default.',
    },
    "alignment.type": {
      description:
        "This plan's own year alignment. null or absent means the plan follows the account's settings plan.alignment.",
      allowedValues: ALIGNMENT_TYPES,
      evidence: "observed",
      note: ALIGNMENT_NOTE,
    },
    "alignment.date": {
      description: ALIGNMENT_DATE_DESCRIPTION,
      enabledBy: 'alignment.type "custom", "au-tax" or "uk-tax"',
      evidence: "observed",
    },
  },
};
const MONTECARLO_V5_GROUP = asExportShapeGroup(
  PLAN_SETTINGS_GROUPS.find((g) => g.scope === "montecarlo")!,
);
const WITHDRAWAL_STRATEGY_V5_GROUP = asExportShapeGroup(
  PLAN_SETTINGS_GROUPS.find((g) => g.scope === "withdrawalStrategy")!,
);

export const DATA_MODEL_V5_GROUPS: readonly DataModelGroup[] = [
  {
    scope: "envelope",
    title: "Document envelope",
    fields: {
      schema: {
        description: "Root envelope schema version (1 in ProjectionLab 5 exports).",
        units: "count",
        evidence: "export-shape",
      },
      exportedAt: {
        description: "Timestamp in milliseconds when the export was generated.",
        units: "milliseconds",
        evidence: "export-shape",
      },
      documents: {
        description: "Container holding currentFinances, plans, settings, and accountHistory documents.",
        evidence: "export-shape",
      },
    },
  },
  {
    scope: "currentFinances",
    title: "Current Finances document",
    fields: {
      schema: {
        description: "Current Finances document schema version (5 in ProjectionLab 5).",
        units: "count",
        evidence: "export-shape",
      },
      lastUpdated: {
        description: "Timestamp in milliseconds of the last modification.",
        units: "milliseconds",
        evidence: "export-shape",
      },
      "location.country": {
        description: "Tax residence country code of the household.",
        evidence: "export-shape",
      },
      "location.state": {
        description: "State or province code of the household.",
        evidence: "export-shape",
      },
      "household.partnerStatus": {
        description: "Household partnership status.",
        evidence: "export-shape",
      },
      "household.people.me.id": {
        description: "Identifier of the primary household person.",
        evidence: "export-shape",
      },
      "household.people.me.name": {
        description: "Display label of the primary household person.",
        evidence: "export-shape",
      },
      "household.people.me.birthYear": {
        description: "Birth year of the primary household person.",
        units: "count",
        evidence: "export-shape",
      },
      "household.people.me.birthMonth": {
        description: "Birth month index of the primary household person.",
        units: "count",
        evidence: "export-shape",
      },
      "household.people.me.lifeExpectancy": {
        description: "Target life expectancy age for modeling the primary household person.",
        units: "age",
        evidence: "export-shape",
      },
      "household.people.me.color": {
        description: "Display color code for the primary household person.",
        evidence: "export-shape",
      },
      "household.people.me.icon": {
        description: "Icon identifier for the primary household person.",
        evidence: "export-shape",
      },
      "household.people.me.character": {
        description: "Character avatar string for the primary household person.",
        evidence: "export-shape",
      },
      "household.people.spouse.id": {
        description: "Identifier of the spouse.",
        evidence: "export-shape",
      },
      "household.people.spouse.name": {
        description: "Display label of the spouse.",
        evidence: "export-shape",
      },
      "household.people.spouse.birthYear": {
        description: "Birth year of the spouse.",
        units: "count",
        evidence: "export-shape",
      },
      "household.people.spouse.birthMonth": {
        description: "Birth month index of the spouse.",
        units: "count",
        evidence: "export-shape",
      },
      "household.people.spouse.lifeExpectancy": {
        description: "Target life expectancy age for modeling the spouse.",
        units: "age",
        evidence: "export-shape",
      },
      "household.people.spouse.color": {
        description: "Display color code for the spouse.",
        evidence: "export-shape",
      },
      "household.people.spouse.icon": {
        description: "Icon identifier for the spouse.",
        evidence: "export-shape",
      },
      "household.people.spouse.character": {
        description: "Character avatar string for the spouse.",
        evidence: "export-shape",
      },
    },
  },
  {
    scope: "accounts",
    title: "Current Finances accounts and debts (keyed by account ID) and plan account events",
    fields: {
      id: {
        description: "Unique account identifier.",
        evidence: "export-shape",
      },
      name: {
        description: "Display label of the account.",
        evidence: "export-shape",
      },
      kind: {
        description: "Account category discriminator.",
        allowedValues: ["account", "debt", "real-asset"],
        evidence: "export-shape",
      },
      type: {
        description: "Account classification type.",
        allowedValues: ["taxable", "401k", "roth-401k", "ira", "savings", "land", "secured-loan"],
        evidence: "export-shape",
        note:
          'The Solo 401k, Roth Solo 401k, and SEP IRA account types store as type "401k" or "roth-401k" with subtype "solo", and type "ira" with subtype "sep".',
      },
      subtype: {
        description: "Sub-classification of the record.",
        evidence: "export-shape",
        note:
          'Real assets use values such as "lot"; a 401k or roth-401k account uses subtype "solo" for the Solo 401k and Roth Solo 401k types, and an ira account uses subtype "sep" for the SEP IRA type.',
      },
      owner: {
        description: "Which household member owns the account.",
        evidence: "observed",
        note:
          '"joint" is offered only for savings, taxable and crypto accounts, "spouse" only while the household has a partner, and household person identifiers plus "dependent" are valid for every non-inherited type. No allowedValues list is recorded because the identifiers are app-assigned.',
      },
      order: {
        description: "Display sort order index.",
        units: "count",
        evidence: "export-shape",
      },
      icon: {
        description: "Icon identifier displayed in the interface.",
        evidence: "export-shape",
      },
      archivedOn: {
        description: "ISO date string (YYYY-MM-DD) indicating when the account was archived.",
        evidence: "export-shape",
        note: "Present only on archived accounts.",
      },
      balance: {
        description: "Current balance in dollars for accounts and outstanding principal for debts.",
        units: DOLLARS,
        evidence: "export-shape",
        note: "Present on account and debt kinds.",
      },
      costBasis: {
        description: "Unadjusted tax cost basis in dollars for capital gains tracking on taxable accounts.",
        units: DOLLARS,
        evidence: "export-shape",
        note: "Present on account kind.",
      },
      value: {
        description: "Estimated fair market value in dollars for real assets.",
        units: DOLLARS,
        evidence: "export-shape",
        note: "Present on real-asset kind.",
      },
      purchasePrice: {
        description: "Historical acquisition cost in dollars for real assets.",
        units: DOLLARS,
        evidence: "export-shape",
        note: "Present on real-asset kind.",
      },
      securedByAssetId: {
        description: "Identifier of the real asset securing this debt.",
        evidence: "export-shape",
        note: "Present on debt kind when secured by an asset.",
      },
      accountId: {
        description: "Identifier of the associated Current Finances account on plan events.",
        evidence: "export-shape",
      },
      liquidity: {
        description:
          "Whether the balance counts toward liquid net worth: true, false, \"EWAge\" for once the account's qualified withdrawal age has passed, or a { date, type } object that starts or stops counting on a date.",
        enabledBy: "the account's Liquidity control",
        evidence: "observed",
        note:
          'Labelled Liquid, "Whether this counts toward your liquid assets." type "from" is the From Date control and "until" the Until Date control. An EWAge value counts the balance once the qualified withdrawal age has passed. The plan event key liquid does not exist: v5 normalization strips it.',
      },
      withdraw: {
        description:
          "When the account may be drawn down: true for any time, false for never, \"when-liquid\", \"after\" for a specific year given by withdrawAge, or \"EWAge\" for once the qualified withdrawal age has passed.",
        evidence: "observed",
        note:
          'Labelled Always, Never, When Liquid, Reach Specific Year and After Qualified Withdrawal Age. The control is offered only to account types that support it; When Liquid appears only while it is the stored value, and EWAge only for types with a qualified age. No allowedValues list is recorded: the list holds strings only, so listing "when-liquid", "after" and "EWAge" would read as ruling out the true and false values the field also takes.',
      },
      // Plan account events are listed and written under this scope by
      // section name, so their plan-side fields are carried from the
      // ProjectionLab 4 registry into this group as well.
      investmentGrowthType: {
        description:
          "Where the account's stock growth rate comes from.",
        allowedValues: ["plan", "fixed", "custom", "none"],
        evidence: "observed",
        note:
          'Labelled Stock Growth Rate ("plan", inherit from Plan Settings > Growth Rates), Fixed Rate ("fixed"), Advanced ("custom"), which stores the curve in investmentGrowthCustom as { type, data: [ { x, y } ] }, and None ("none", no investment growth).',
      },
      investmentGrowthRate: {
        description: "Custom annual growth rate for the account.",
        units: PCT,
        enabledBy: 'investmentGrowthType "fixed"',
        evidence: "observed",
      },
      dividendType: {
        description: "Where the account's dividend yield comes from.",
        allowedValues: ["plan", "fixed", "custom", "none"],
        evidence: "observed",
        note:
          'Labelled Stock Dividend Yield ("plan", inherit from Plan Settings > Growth Rates), Fixed Yield ("fixed", which uses dividendRate), Advanced ("custom"), which stores the curve in dividendRateCustom as { type, data: [ { x, y } ] }, and None ("none", no dividend yield).',
      },
      dividendRate: {
        description: "Custom annual dividend yield for the account.",
        units: PCT,
        enabledBy: 'dividendType "fixed"',
        evidence: "observed",
      },
      yearlyFee: {
        description: "Recurring account fee.",
        enabledBy: "the account's Fees control",
        evidence: "observed",
        note:
          'Labelled Yearly Fee, "Annual fee deducted from this account." Interpreted per yearlyFeeType: a percentage, a percentage of earnings, or a dollar amount.',
      },
      yearlyFeeType: {
        description: "How yearlyFee is read.",
        allowedValues: ["$", "today$", "%", "%-earnings"],
        enabledBy: "yearlyFee",
        evidence: "observed",
        note:
          'Rendered as a dollar amount a year ("$"), a dollar amount in today\'s currency ("today$"), a percentage of the balance ("%"), or a percentage of earnings a year ("%-earnings").',
      },
      withdrawAge: {
        description:
          "Timing reference after which the account becomes eligible for drawdown.",
        enabledBy: 'withdraw "after"',
        evidence: "observed",
        note:
          'The Reach Specific Year withdraw option, shown beside the Years control. Labelled "When withdrawals become available."',
      },
      rmdType: {
        description: "Statutory required minimum distribution regime.",
        allowedValues: [
          "us",
          "us-inherited",
          "stretch",
          "ten-year",
          "CA",
          "custom",
          "none",
        ],
        evidence: "observed",
        note:
          'Options carry applicableAccountTypes and inapplicableAccountTypes, so a given account offers the subset valid for its type and jurisdiction: "us" current US retirement rules, "us-inherited" inherited retirement rules, "stretch" pre-SECURE Act stretch IRA estimates for inherited ira and roth-ira accounts, "ten-year" a smoothed schedule divesting over ten years, "CA" Canadian RRIF rules, "custom" a schedule held in requiredDistributions, and "none".',
      },
      EWAge: {
        description: "Age used to determine qualified withdrawals.",
        units: "age",
        enabledBy: "account types that support a qualified withdrawal age",
        evidence: "observed",
        note:
          'Labelled Qualified Age, "Age used to determine qualified withdrawals." Offered by the account type rather than gated on hasEWPenalty, and the stored value also backs the liquidity and withdraw "EWAge" options.',
      },
      hasEWPenalty: {
        description:
          "Whether withdrawals before EWAge incur a penalty.",
        evidence: "observed",
        note:
          'Labelled Early Withdrawal Penalties, "Penalty for withdrawals before the qualified age." Switching it on reveals Penalty Rate and Freely Withdraw Contributions.',
      },
      EWPenaltyRate: {
        description: "Penalty applied to early withdrawals.",
        units: PCT,
        enabledBy: "hasEWPenalty",
        evidence: "observed",
        note:
          'Labelled Penalty Rate, "Penalty applied to early withdrawals." Commonly 10 for retirement accounts and 20 for an HSA.',
      },
    },
  },
  {
    scope: "assets",
    title: "Plan assets and real property",
    fields: {
      id: {
        description: "Unique event identifier.",
        evidence: "export-shape",
      },
      name: {
        description: "Display label of the asset.",
        evidence: "export-shape",
      },
      kind: {
        description: "Event category discriminator.",
        allowedValues: ["real-asset"],
        evidence: "export-shape",
      },
      assetId: {
        description: "Identifier of the corresponding Current Finances real asset.",
        evidence: "export-shape",
      },
      type: {
        description: "Asset classification type.",
        allowedValues: ["land"],
        evidence: "export-shape",
      },
      subtype: {
        description: "Sub-classification of the asset (such as lot).",
        evidence: "export-shape",
      },
      value: {
        description: "Market value in dollars.",
        units: DOLLARS,
        evidence: "export-shape",
      },
      valueType: {
        description: "Currency basis of the asset value.",
        evidence: "export-shape",
      },
      purchasePrice: {
        description: "Historical acquisition cost in dollars.",
        units: DOLLARS,
        evidence: "export-shape",
      },
      purchasePriceType: {
        description: "Currency basis of the purchase price.",
        evidence: "export-shape",
      },
      loans: {
        description: "Array of linked financing structures.",
        evidence: "export-shape",
      },
      // Entries carried from the ProjectionLab 4 registry for fields the
      // ProjectionLab 5 export shows.
      "start.type": {
        description:
          "Kind of the start reference: a calendar year, an age, a fixed date, a milestone, a life expectancy, or a keyword.",
        allowedValues: [
          "date",
          "year",
          "age",
          "milestone",
          "lifeExpectancy",
          "lastLifeExpectancy",
          "keyword",
        ],
        evidence: "export-shape",
      },
      paymentMethod: {
        description: "Whether the asset was bought outright or financed.",
        allowedValues: ["pay-in-full", "financed"],
        evidence: "export-shape",
      },
      downPayment: {
        description: "Cash down payment at acquisition.",
        units: DOLLARS,
        enabledBy: 'paymentMethod "financed"',
        evidence: "export-shape",
      },
      interestRate: {
        description: "Annual percentage rate of the asset's loan.",
        units: PCT,
        enabledBy: 'paymentMethod "financed"',
        evidence: "export-shape",
      },
      interestType: {
        description: "How interest accrues on the asset's loan.",
        allowedValues: ["simple", "compound"],
        evidence: "observed",
        note: 'Defaults to "simple"; "compound" is what reveals the Compounding control.',
      },
      compounding: {
        description: "Frequency at which loan interest compounds.",
        allowedValues: ["daily", "monthly"],
        enabledBy: 'interestType "compound"',
        evidence: "observed",
        note:
          'The Financing panel offers Daily and Monthly and defaults to monthly. It is a companion of Interest Type and stays hidden while Interest Type is "simple".',
      },
      monthlyPayment: {
        description: "Scheduled monthly financing payment.",
        units: DOLLARS,
        enabledBy: 'paymentMethod "financed"',
        evidence: "export-shape",
      },
      generateIncome: {
        description: "When true, the property generates modeled rental income.",
        evidence: "export-shape",
      },
      "yearlyChange.type": {
        description:
          "How the asset's value moves each year. \"custom\" stores the curve in yearlyChange.custom.",
        allowedValues: [
          "none",
          "appreciate",
          "depreciate",
          "custom",
          "match-inflation",
          "inflation+",
          "inflation-",
        ],
        evidence: "observed",
        note:
          "The asset control labels the pair Appreciate and Depreciate and the curve option Advanced, where income and expense spell the same option Increase and Decrease. The app validates nothing on write, so a token outside this list stores and renders as nothing.",
      },
      taxRate: {
        description: "Annual property tax figure.",
        note: "A dollar amount or a percentage of assessedValue, per taxRateType.",
        evidence: "export-shape",
      },
      maintenanceRate: {
        description: "Annual maintenance cost.",
        note: "A dollar amount or a percentage of market value, per maintenanceRateType.",
        evidence: "export-shape",
      },
      insuranceRate: {
        description: "Annual insurance cost.",
        note: "A dollar amount or a percentage of market value, per insuranceRateType.",
        evidence: "export-shape",
      },
      monthlyHOA: {
        description: "Monthly homeowners association dues.",
        units: DOLLARS,
        enabledBy: "generateIncome",
        evidence: "export-shape",
      },
      "end.type": {
        description:
          "Kind of the end reference: a calendar year, an age, a fixed date, a milestone, a life expectancy, or a keyword.",
        allowedValues: [
          "date",
          "year",
          "age",
          "milestone",
          "lifeExpectancy",
          "lastLifeExpectancy",
          "keyword",
        ],
        evidence: "export-shape",
        note: 'On a one-time event (frequency "once") the end reference is a leftover default: the UI hides it and the simulation ignores it, so it is not a user setting.',
      },
      repeat: {
        description: "When true, the asset is re-acquired on a cadence.",
        evidence: "export-shape",
      },
      sellIfNeeded: {
        description: "When true, the asset is liquidated automatically if the portfolio depletes.",
        evidence: "export-shape",
      },
    },
  },
  {
    scope: "income",
    title: "Plan income events",
    fields: {
      id: {
        description: "Unique event identifier.",
        evidence: "export-shape",
      },
      name: {
        description: "Display label of the income event.",
        evidence: "export-shape",
      },
      kind: {
        description: "Event category discriminator.",
        allowedValues: ["income"],
        evidence: "export-shape",
      },
      type: {
        description: "Income classification type.",
        allowedValues: ["other"],
        evidence: "export-shape",
      },
      amount: {
        description: "Scheduled income amount in dollars.",
        units: DOLLARS,
        evidence: "export-shape",
      },
      "start.type": {
        description: "Timing reference mode for when the income event begins.",
        allowedValues: ["date", "year", "age", "milestone", "lifeExpectancy", "lastLifeExpectancy", "keyword"],
        note: TIMING_NOTE,
        evidence: "export-shape",
      },
      "start.value": {
        description: "Target date, milestone identifier, or keyword for the start timing.",
        evidence: "export-shape",
      },
      "start.modifier": {
        description: "Optional offset modifier for the start timing.",
        evidence: "export-shape",
      },
      "end.type": {
        description: "Timing reference mode for when the income event ends.",
        allowedValues: ["date", "year", "age", "milestone", "lifeExpectancy", "lastLifeExpectancy", "keyword"],
        note: TIMING_NOTE,
        evidence: "export-shape",
      },
      "end.value": {
        description: "Target date, milestone identifier, or keyword for the end timing.",
        evidence: "export-shape",
      },
      "end.modifier": {
        description: "Optional offset modifier for the end timing.",
        evidence: "export-shape",
      },
      // Entries carried from the ProjectionLab 4 registry for fields the
      // ProjectionLab 5 export shows.
      owner: {
        description: "Which household member the event belongs to.",
        allowedValues: ["me", "spouse", "joint"],
        evidence: "export-shape",
      },
      estimateIncome: {
        description:
          "When true, the Social Security benefit is estimated from earnings history; when false, amount is entered manually.",
        evidence: "export-shape",
      },
      primaryInsuranceAmount: {
        description:
          "Monthly benefit at full retirement age used by the automatic estimate.",
        units: DOLLARS,
        enabledBy: "estimateIncome",
        evidence: "export-shape",
      },
      expectedPercent: {
        description: "Share of the statutory benefit expected to be paid.",
        units: PCT,
        enabledBy: "estimateIncome",
        note: "100 assumes full benefits; a lower figure models trust fund exhaustion.",
        evidence: "export-shape",
      },
      "yearlyChange.type": {
        description:
          "How the amount changes each year. \"increase\" and \"decrease\" take yearlyChange.amount as a percent, \"custom\" stores a curve in yearlyChange.custom, and \"match-inflation\", \"inflation+\" and \"inflation-\" follow the plan's inflation rate.",
        allowedValues: [
          "none",
          "increase",
          "decrease",
          "custom",
          "match-inflation",
          "inflation+",
          "inflation-",
        ],
        enabledBy: 'frequency other than "once", or amountType "grow$"',
        evidence: "observed",
        note:
          'The Change control offers Increase, Decrease, Advanced ("custom"), Match inflation, and Match inflation plus or minus a percent. A once-frequency event such as an inheritance or a windfall shows no Change control at all, and an amountType of "grow$" brings it back. The app validates nothing on write.',
      },
      "yearlyChange.amount": {
        description:
          "Percent per year applied by yearlyChange.type \"increase\" or \"decrease\".",
        units: PCT,
        enabledBy: 'yearlyChange.type "increase" or "decrease"',
        evidence: "observed",
        note: "The percent per year field in the Change Over Time dialog, beside the Maximum field.",
      },
      "yearlyChange.limit": {
        description: "Dollar ceiling on the value the yearly change may reach.",
        units: DOLLARS,
        enabledBy: 'yearlyChange.limitEnabled with yearlyChange.type "increase" or "decrease"',
        evidence: "observed",
        note:
          'The Maximum field in the Change Over Time dialog is a dollar field. Its unit is held by yearlyChange.limitType, so a percent token there changes nothing on screen.',
      },
      "yearlyChange.limitType": {
        description: "Unit of yearlyChange.limit.",
        allowedValues: ["$", "today$"],
        enabledBy: "yearlyChange.limitEnabled",
        evidence: "observed",
        note:
          'Present on every yearlyChange object examined and always written "today$". The Maximum control offers no percent form.',
      },
      "yearlyChange.custom": {
        description:
          "The curve behind yearlyChange.type \"custom\": { type, data } where type is \"%\", \"$\" or \"today$\" and data is an array of { x, y } points.",
        enabledBy: 'yearlyChange.type "custom"',
        evidence: "observed",
        note:
          "Advanced opens a separate window with the curve editor. x is the year offset from the event start and y is the rate or amount in the unit named by type.",
      },
    },
  },
  {
    scope: "expenses",
    title: "Plan expense events",
    fields: {
      id: {
        description: "Unique event identifier.",
        evidence: "export-shape",
      },
      name: {
        description: "Display label of the expense event.",
        evidence: "export-shape",
      },
      kind: {
        description: "Event category discriminator.",
        allowedValues: ["expense"],
        evidence: "export-shape",
      },
      type: {
        description: "Expense classification type.",
        allowedValues: ["living-expenses"],
        evidence: "export-shape",
      },
      spendingType: {
        description: "How the expense counts towards total spending.",
        allowedValues: ["essential", "discretionary", "hybrid", "none"],
        evidence: "observed",
        note:
          'Offered as Essential, Discretionary, Hybrid ("Count a percentage of this expense as discretionary", the only state that uses discretionaryPercent) and Not Spending.',
      },
      amount: {
        description: "Scheduled expense amount in dollars.",
        units: DOLLARS,
        evidence: "export-shape",
      },
      "start.type": {
        description: "Timing reference mode for when the expense event begins.",
        allowedValues: ["date", "year", "age", "milestone", "lifeExpectancy", "lastLifeExpectancy", "keyword"],
        note: TIMING_NOTE,
        evidence: "export-shape",
      },
      "start.value": {
        description: "Target date, milestone identifier, or keyword for the start timing.",
        evidence: "export-shape",
      },
      "start.modifier": {
        description: "Optional offset modifier for the start timing.",
        evidence: "export-shape",
      },
      "end.type": {
        description: "Timing reference mode for when the expense event ends.",
        allowedValues: ["date", "year", "age", "milestone", "lifeExpectancy", "lastLifeExpectancy", "keyword"],
        note: TIMING_NOTE,
        evidence: "export-shape",
      },
      "end.value": {
        description: "Target date, milestone identifier, or keyword for the end timing.",
        evidence: "export-shape",
      },
      "end.modifier": {
        description: "Optional offset modifier for the end timing.",
        evidence: "export-shape",
      },
      // Entries carried from the ProjectionLab 4 registry for fields the
      // ProjectionLab 5 export shows.
      owner: {
        description: "Which household member the event belongs to.",
        allowedValues: ["me", "spouse", "joint"],
        evidence: "export-shape",
      },
      healthcareType: {
        description: "How a healthcare expense is modeled for tax treatment.",
        allowedValues: ["standard", "aca"],
        evidence: "observed",
        note:
          'Labelled Healthcare Type. Offered as Standard, "Regular healthcare expense with no special tax treatment.", and ACA Marketplace, "ACA marketplace plan, with estimated Premium Tax Credit subsidy." The control is offered only on a US plan. The Auto and Manual deductibility selector is a derived chip, not a stored field: taxDeductible is the stored value.',
      },
      benchmarkAmount: {
        description:
          "Monthly premium of the benchmark plan (the second-lowest-cost Silver plan, SLCSP) that ProjectionLab uses to estimate the ACA Premium Tax Credit.",
        units: "dollars per month",
        enabledBy: "healthcareType",
        evidence: "observed",
        note:
          'Used only when healthcareType is "aca". Monthly whatever the expense\'s frequency: the engine multiplies it by 12. It grows each year at the expense\'s own Change Over Time rate, so a match-inflation expense keeps the credit level in today\'s dollars (observed). The expense amount is the full, unsubsidized premium; ProjectionLab computes the credit from the benchmark. No default: absent or 0, the run shows "ACA marketplace expenses require a benchmark premium" and computes no credit. The health-care type template does not include it, so ProjectionLab stores it only once it is entered; it may be added to a health-care expense that lacks it.',
      },
      advanceCreditPercent: {
        description:
          "Share of the estimated Premium Tax Credit paid in advance during the year; the rest is settled on the next year's tax return.",
        units: PCT,
        enabledBy: "healthcareType",
        evidence: "app-code",
        note: 'Used only when healthcareType is "aca". 0 to 100; ProjectionLab treats absent as 100. May be added to a health-care expense that lacks it.',
      },
      householdSize: {
        description: "Household size for the ACA federal poverty level calculation.",
        enabledBy: "healthcareType",
        evidence: "app-code",
        note: 'Used only when healthcareType is "aca". Absent, ProjectionLab derives the size from the plan\'s household. May be added to a health-care expense that lacks it.',
      },
      taxDeductible: {
        description: "When true, the expense reduces taxable income.",
        evidence: "export-shape",
      },
      repeat: {
        description: "When true, the event repeats on a cadence instead of occurring once.",
        evidence: "export-shape",
      },
      "yearlyChange.type": {
        description:
          "How the amount changes each year. \"increase\" and \"decrease\" take yearlyChange.amount as a percent, \"custom\" stores a curve in yearlyChange.custom, and \"match-inflation\", \"inflation+\" and \"inflation-\" follow the plan's inflation rate.",
        allowedValues: [
          "none",
          "increase",
          "decrease",
          "custom",
          "match-inflation",
          "inflation+",
          "inflation-",
        ],
        enabledBy: 'frequency other than "once", or amountType "grow$"',
        evidence: "observed",
        note:
          "On an expense the pair is labelled Increase Spending and Decrease Spending, each described as changing spending by a certain percentage. The app validates nothing on write, so a token outside this list stores and renders as nothing.",
      },
      "yearlyChange.amount": {
        description:
          "Percent per year applied by yearlyChange.type \"increase\" or \"decrease\".",
        units: PCT,
        enabledBy: 'yearlyChange.type "increase" or "decrease"',
        evidence: "observed",
        note: "The percent per year field in the Change Over Time dialog, beside the Maximum field.",
      },
      "yearlyChange.limit": {
        description: "Dollar ceiling on the value the yearly change may reach.",
        units: DOLLARS,
        enabledBy: 'yearlyChange.limitEnabled with yearlyChange.type "increase" or "decrease"',
        evidence: "observed",
        note:
          'The Maximum field in the Change Over Time dialog is a dollar field. Its unit is held by yearlyChange.limitType, so a percent token there changes nothing on screen.',
      },
      "yearlyChange.limitType": {
        description: "Unit of yearlyChange.limit.",
        allowedValues: ["$", "today$"],
        enabledBy: "yearlyChange.limitEnabled",
        evidence: "observed",
        note:
          'Present on every yearlyChange object examined and always written "today$". The Maximum control offers no percent form.',
      },
      "yearlyChange.custom": {
        description:
          "The curve behind yearlyChange.type \"custom\": { type, data } where type is \"%\", \"$\" or \"today$\" and data is an array of { x, y } points.",
        enabledBy: 'yearlyChange.type "custom"',
        evidence: "observed",
        note:
          "Advanced opens a separate window with the curve editor. x is the year offset from the event start and y is the rate or amount in the unit named by type.",
      },
      fundWithAccounts: {
        description:
          "Plan account event IDs prioritized to pay this expense, such as an HSA for health care or a 529 for education.",
        evidence: "observed",
        note: "Array of accounts.events[].id values in the same plan, not Current Finances account IDs.",
      },
    },
  },
  {
    scope: "priorities",
    title: "Plan priorities (cash flow routing)",
    fields: {
      id: {
        description: "Unique event identifier.",
        evidence: "export-shape",
      },
      name: {
        description: "Display label of the priority flow.",
        evidence: "export-shape",
      },
      kind: {
        description: "Event category discriminator.",
        allowedValues: ["priority"],
        evidence: "export-shape",
      },
      type: {
        description: "Priority routing target type.",
        allowedValues: ["taxable"],
        evidence: "export-shape",
      },
      accountId: {
        description:
          "Identifier of the plan account event this priority routes cash to (an accounts.events[].id in the same plan), not a Current Finances account ID.",
        evidence: "export-shape",
      },
      // Entries carried from the ProjectionLab 4 registry for fields the
      // ProjectionLab 5 export shows.
      desiredContribution: {
        description: "How much the flow receives from surplus cash flow.",
        allowedValues: ["max", "%-remaining", "amount", "%-balance"],
        evidence: "observed",
        note:
          'Offered as Maximize Contribution ("max"), % of Remaining Income ("%-remaining") and Specific Amount ("amount"). "%-balance", % of Remaining Balance, is a real token the flow editor does not request: only the extra-contribution control asks for it, so a flow normally holds one of the first three.',
      },
      amount: {
        description: 'Dollar amount the flow takes when desiredContribution is "amount".',
        units: DOLLARS,
        evidence: "export-shape",
      },
    },
  },
  {
    scope: "milestones",
    title: "Plan milestones",
    fields: {
      id: {
        description: "Unique identifier of the milestone.",
        evidence: "export-shape",
      },
      name: {
        description: "Display label of the milestone.",
        evidence: "export-shape",
      },
      "criteria.*.type": {
        description: "Kind of milestone criterion.",
        allowedValues: ["date", "year", "milestone", "netWorth", "totalDebt", "age"],
        evidence: "export-shape",
      },
      "criteria.*.value": {
        description: "Target value of the criterion.",
        evidence: "export-shape",
      },
      "criteria.*.modifier": {
        description: "Offset modifier for the criterion.",
        evidence: "export-shape",
      },
      "criteria.*.years": {
        description: "Age the criterion is met at, for an age criterion.",
        units: YEARS,
        evidence: "export-shape",
      },
      "criteria.*.precision": {
        description: "How finely an age criterion is resolved.",
        evidence: "export-shape",
        note: 'Observed value: "yearly".',
      },
    },
  },
  VARIABLES_V5_GROUP,
  MONTECARLO_V5_GROUP,
  WITHDRAWAL_STRATEGY_V5_GROUP,
  {
    scope: "settings",
    title: "Application and plan settings",
    fields: {
      schema: {
        description: "Settings document schema version (5 in ProjectionLab 5).",
        units: "count",
        evidence: "export-shape",
      },
      seenVersion: {
        description: "Last recorded application version.",
        evidence: "export-shape",
      },
      "plan.activeId": {
        description: "Active plan identifier in the application interface. Reported as stored; it does not tell which plan the user is working in, and the server never treats it as the selected plan.",
        evidence: "export-shape",
      },
      "plan.baselineId": {
        description: "Baseline comparison plan identifier. Reported as stored.",
        evidence: "export-shape",
      },
      "plan.alignment.type": {
        description:
          "Account year alignment: where each plan year starts, for every plan without its own alignment.",
        allowedValues: ALIGNMENT_TYPES,
        evidence: "observed",
        note: ALIGNMENT_NOTE,
      },
      "plan.alignment.date": {
        description: ALIGNMENT_DATE_DESCRIPTION,
        enabledBy: 'plan.alignment.type "custom", "au-tax" or "uk-tax"',
        evidence: "observed",
      },
      "plan.tabs.pinned": {
        description: "Whether plan tabs are pinned in the interface.",
        evidence: "export-shape",
      },
      "plugins.enabled": {
        description: "Whether the Plugin API is enabled.",
        evidence: "export-shape",
      },
      "plugins.apiKey": {
        description: "Secret authentication key for the Plugin API (redacted on reads).",
        evidence: "export-shape",
      },
    },
  },
  {
    scope: "accountHistory",
    title: "Account history",
    fields: {
      "*.*.schema": {
        description: "History record schema version (5 in ProjectionLab 5).",
        units: "count",
        evidence: "export-shape",
        note: "Keyed by account ID then calendar year.",
      },
      "*.*.kind": {
        description: "Account category discriminator.",
        allowedValues: ["account", "real-asset"],
        evidence: "export-shape",
      },
      "*.*.balance.*": {
        description: "Historical end-of-year balance in dollars for an account, keyed by account ID.",
        units: DOLLARS,
        evidence: "export-shape",
      },
      "*.*.costBasis.*": {
        description: "Historical end-of-year cost basis in dollars for an account, keyed by account ID.",
        units: DOLLARS,
        evidence: "export-shape",
      },
      "*.*.value.*": {
        description: "Historical end-of-year estimated value in dollars for a real asset, keyed by asset ID.",
        units: DOLLARS,
        evidence: "export-shape",
      },
    },
  },
];

/**
 * On-screen labels in ProjectionLab 5.0.0, keyed by scope then path. Each was
 * found in the app by writing a distinct value to the field, or by matching a
 * stored value to the control that shows it.
 */
const RATES = "Plan Settings > Rates";
const TAX = "Plan Settings > Tax";
const ESTATE = "Plan overview > Estate Settings";
const MC_DATA = "Chance of Success > Data Sources";
const TEXTBOOK = "Optimize > Drawdown Strategy > Textbook Withdrawals";
const strategyAt = (name: string) => `${TEXTBOOK}, Strategy "${name}"`;
const INCOME = "Plan > income event";
const FLEX = "Optimize > Flexible Spending";
const ROTH = "Optimize > Roth Conversions > Roth Conversion Settings";
const EXPENSE = "Plan > expense event";
const DETAILS = "Net Worth > account or asset > Details (also the Details tab in the plan)";
const ACCOUNT_PLAN = "Plan > Accounts > account > Plan";
const ACCOUNT_SETTINGS = "Plan > Accounts > account > Settings";
const ASSET_PLAN = "Plan > real asset > Plan";
const FLOW = "Plan > Flows > flow";
const HOUSEHOLD = "Profile menu > Household";
const changeOverTime = (event: string) => ({
  "yearlyChange.type": ["Change", `${event} > Change Over Time`],
  "yearlyChange.amount": ["Percent per year", `${event} > Change Over Time (Increase or Decrease)`],
  "yearlyChange.limit": ["Maximum", `${event} > Change Over Time (Increase or Decrease)`],
}) as const;

// Fields from the ProjectionLab 5.0.0 settings survey (December 2026): each
// observed entry was set in the app and read back from the plan store, each
// app-code entry was read from the ProjectionLab 5.0.0 bundle, and each
// export-shape entry is stored with no control found for it. They are merged
// into DATA_MODEL_V5_GROUPS below, replacing an entry of the same path.
const TAX_STRATEGY = "Optimize > Tax Strategy > Tax Strategy card";
const GAIN_HARVESTING = "Optimize > Gain Harvesting > Gain Harvesting Settings";
const SHIELDING = "Optimize > Drawdown > Withdrawal Shielding";
const CHANCE = "Chance of Success";
const REAL_ESTATE = ASSET_PLAN;
const taxCard = (card: string, mode?: string) =>
  `${TAX} > ${card}${mode ? ` (${mode})` : ""}`;
const CUSTOM_TAX = "Custom Configuration";
const CUSTOM_TAX_NOTE =
  "Shown under Custom Configuration (estimateTaxes false). Stored, and ignored, while ProjectionLab estimates taxes.";

const at = (uiLabel: string, uiLocation: string) => ({ uiLabel, uiLocation });
const observed = (description: string, extra: Partial<DataModelField> = {}): DataModelField => ({
  description,
  ...extra,
  evidence: "observed",
});
const appCode = (description: string, extra: Partial<DataModelField> = {}): DataModelField => ({
  description,
  ...extra,
  evidence: "app-code",
});
const exportShape = (description: string, extra: Partial<DataModelField> = {}): DataModelField => ({
  description,
  ...extra,
  evidence: "export-shape",
});

const UNITS_WITH_GROW = ["$", "today$", "grow$"] as const;
const UNITS_MONEY = ["$", "today$"] as const;
const UNITS_MONEY_OR_PERCENT = ["$", "today$", "%"] as const;
const UNITS_NOTE =
  '"$" is Actual Currency, "today$" Today\'s Currency, "grow$" Grow from Today and "%" a percent of the value.';
const BRACKETS_NOTE =
  "Array of { rate, start, end }: rate in whole percent, start and end in dollars. Every bracket but the last stores end; the last runs on (\"Or more\").";
const TIME_RANGE_NOTE =
  'Absent with no time range ("any time during the plan"). "+ Add time range" writes start { "type": "keyword", "value": "beforeCurrentYear" } and end { "type": "keyword", "value": "endOfPlan", "modifier": "include" }. ' +
  ROTH_TIME_NOTE;
const LEGACY_ACCOUNT_LINK_NOTE =
  "Residue in older items: ProjectionLab's schema 4.2 migration moved this to fundWithAccounts and routeToAccounts, and the app no longer reads it.";

// The settings of one ProjectionLab 5 tax bracket table, stored under `prefix`.
function bracketFields(
  prefix: string,
  location: string,
  enabledBy: string,
): Record<string, DataModelField> {
  return {
    [`${prefix}.brackets`]: observed("Tax brackets.", { enabledBy, note: BRACKETS_NOTE, ...at("Tax Brackets", location) }),
    [`${prefix}.brackets.*.rate`]: observed("Tax rate of the bracket.", { units: PCT, ...at("Tax Rate", location) }),
    [`${prefix}.brackets.*.start`]: observed("Income the bracket starts at.", { units: DOLLARS, ...at("Bracket Start", location) }),
    [`${prefix}.brackets.*.end`]: observed("Income the bracket ends at; absent on the last bracket.", { units: DOLLARS }),
  };
}

// The rate curves of the Rates page's Advanced mode and the Historical mode
// modifiers, for each rate.
const RATE_NAMES: ReadonlyArray<readonly [key: string, label: string]> = [
  ["inflation", "Inflation Rate"],
  ["investmentReturn", "Stock Growth Rate"],
  ["dividendRate", "Stock Dividend Yield"],
  ["bondInvestmentReturn", "Bond Growth Rate"],
  ["bondDividendRate", "Bond Yield"],
];
const RATE_CURVE_FIELDS: Record<string, DataModelField> = Object.fromEntries(
  RATE_NAMES.flatMap(([key, label]) => [
    [
      `${key}Modifier`,
      observed(`Shift applied to the historical ${label.toLowerCase()} each year.`, {
        units: PCT,
        enabledBy: 'assumptionsMode "historical"',
        ...at(`${label} Modifier`, `${RATES} (Historical mode)`),
      }),
    ],
    [
      `${key}Custom.type`,
      observed(`Unit of the ${label.toLowerCase()} curve.`, {
        enabledBy: 'assumptionsMode "custom"',
        note: 'Observed "%".',
      }),
    ],
    [
      `${key}Custom.data`,
      observed(`The ${label.toLowerCase()} curve, as an array of { x, y } points.`, {
        enabledBy: 'assumptionsMode "custom"',
        note: "x is the plan year counted from 1 (the editor shows calendar years); y is the rate in whole percent.",
        ...at(`${label} (Edit)`, `${RATES} (Advanced mode)`),
      }),
    ],
  ]),
);

const VARIABLES_SURVEY_FIELDS: Record<string, DataModelField> = {
  ...RATE_CURVE_FIELDS,
  usDependentCareCredit: observed("Whether the US dependent care credit is in this plan's tax calculations.", {
    enabledBy: "estimateTaxes",
    note: "Absent reads as on. Switching it off stores false; switching it back on deletes the key.",
    ...at("Dependent Care Credit", taxCard("Assumptions", "Estimate for Me")),
  }),
  incomeTaxMode: observed("How income tax is configured.", {
    allowedValues: ["fixed", "custom"],
    note: CUSTOM_TAX_NOTE,
    ...at("Income Tax (Fixed / Custom)", taxCard("Income Tax", CUSTOM_TAX)),
  }),
  effectiveIncomeTaxRate: observed("Flat income tax rate.", {
    units: PCT,
    enabledBy: 'incomeTaxMode "fixed"',
    ...at("Effective Income Tax Rate", taxCard("Income Tax", `${CUSTOM_TAX}, Fixed`)),
  }),
  incomeTaxNational: observed("The national income tax: { name, icon, standardDeduction, brackets }.", {
    enabledBy: 'incomeTaxMode "custom"',
    note: "The Tax Strategy bracket list follows these brackets.",
  }),
  "incomeTaxNational.name": observed('Name of the national income tax, "National Income Tax".'),
  "incomeTaxNational.icon": observed('Icon of the national income tax, "mdi-flag".'),
  "incomeTaxNational.standardDeduction": observed("Deduction before the national brackets apply.", {
    enabledBy: 'incomeTaxMode "custom"',
    units: DOLLARS,
    ...at("Deduction", taxCard("Income Tax", `${CUSTOM_TAX}, Custom`)),
  }),
  ...bracketFields("incomeTaxNational", taxCard("Income Tax", `${CUSTOM_TAX}, Custom`), 'incomeTaxMode "custom"'),
  incomeTaxExtra: observed("Additional income taxes, such as a state or city tax, as an array.", {
    enabledBy: 'incomeTaxMode "custom"',
    note: 'Add another kind of income tax appends { "name": "Additional Income Tax", "icon": "mdi-city-variant", "brackets": [], "standardDeduction": <number> }.',
    ...at("Add another kind of income tax", taxCard("Income Tax", `${CUSTOM_TAX}, Custom`)),
  }),
  "incomeTaxExtra.*.name": observed("Name of the additional income tax."),
  "incomeTaxExtra.*.icon": observed('Icon of the additional income tax, an "mdi-..." name.'),
  "incomeTaxExtra.*.standardDeduction": observed("Deduction before this tax's brackets apply.", {
    enabledBy: 'incomeTaxMode "custom"',
    units: DOLLARS,
    ...at("Deduction", taxCard("Income Tax", `${CUSTOM_TAX}, Custom, additional tax`)),
  }),
  ...bracketFields("incomeTaxExtra.*", taxCard("Income Tax", `${CUSTOM_TAX}, Custom, additional tax`), 'incomeTaxMode "custom"'),
  "incomeTaxExtra.*.notProgressive": observed("When true, only the highest applicable rate is used.", {
    enabledBy: 'incomeTaxMode "custom"',
    ...at("Brackets are not progressive", taxCard("Income Tax", `${CUSTOM_TAX}, Custom, additional tax > Advanced settings`)),
  }),
  "incomeTaxExtra.*.reducesTaxableIncome": observed("When true, this tax reduces national taxable income.", {
    enabledBy: 'incomeTaxMode "custom"',
    ...at("Reduces national taxable income", taxCard("Income Tax", `${CUSTOM_TAX}, Custom, additional tax > Advanced settings`)),
  }),
  "incomeTaxExtra.*.isPercentOfNationalIncomeTax": observed("When true, the rates are a percent of the national income tax.", {
    enabledBy: 'incomeTaxMode "custom"',
    note: "Hidden while reducesTaxableIncome is on.",
    ...at("Rates are a percent of national income tax", taxCard("Income Tax", `${CUSTOM_TAX}, Custom, additional tax > Advanced settings`)),
  }),
  capGainsMode: observed("How capital gains tax is configured.", {
    allowedValues: ["fixed", "custom"],
    note: CUSTOM_TAX_NOTE,
    ...at("Capital Gains Tax (Fixed / Custom)", taxCard("Capital Gains Tax", CUSTOM_TAX)),
  }),
  capGainsTaxRate: observed("Flat capital gains tax rate.", {
    units: PCT,
    enabledBy: 'capGainsMode "fixed"',
    ...at("Capital Gains Tax Rate", taxCard("Capital Gains Tax", `${CUSTOM_TAX}, Fixed`)),
  }),
  capGainsTaxAsIncome: observed("When true, capital gains are added to income and taxed as income.", {
    enabledBy: 'capGainsMode "custom"',
    note: "On hides the capital gains brackets.",
    ...at("Tax as Income", taxCard("Capital Gains Tax", `${CUSTOM_TAX}, Custom`)),
  }),
  capGainsTaxablePercent: observed("Share of capital gains that is taxable.", {
    units: PCT,
    enabledBy: 'capGainsMode "custom"',
    ...at("Taxable Percentage", taxCard("Capital Gains Tax", `${CUSTOM_TAX}, Custom`)),
  }),
  ...bracketFields("capGains", taxCard("Capital Gains Tax", `${CUSTOM_TAX}, Custom`), 'capGainsMode "custom"'),
  "capGains.offset": observed("Where the capital gains brackets start.", {
    enabledBy: 'capGainsMode "custom"',
    allowedValues: ["income", "none"],
    note: '"income" is Added to Income ("Brackets will be computed on top of taxable income"); "none" is No Offset.',
    ...at("Bracket Source", taxCard("Capital Gains Tax", `${CUSTOM_TAX}, Custom > Advanced settings`)),
  }),
  "capGains.allowance": observed("Capital gains free of tax each year.", {
    enabledBy: 'capGainsMode "custom"',
    units: DOLLARS,
    ...at("Allowance", taxCard("Capital Gains Tax", `${CUSTOM_TAX}, Custom > Advanced settings`)),
  }),
  "capGains.notProgressive": observed("When true, only the highest applicable capital gains rate is used.", {
    enabledBy: 'capGainsMode "custom"',
    ...at("Brackets are not progressive", taxCard("Capital Gains Tax", `${CUSTOM_TAX}, Custom > Advanced settings`)),
  }),
  dividendTaxMode: observed("How stock dividends are taxed.", {
    allowedValues: ["income", "capGains", "fixed", "custom"],
    note: CUSTOM_TAX_NOTE + " " + '"income" is Income Tax Rate, "capGains" Cap. Gains Rate, "fixed" Fixed Rate, "custom" Custom.',
    ...at("Tax stock dividends at", taxCard("Dividend Treatment", CUSTOM_TAX)),
  }),
  dividendTaxRate: observed("Flat tax rate on stock dividends.", {
    units: PCT,
    enabledBy: 'dividendTaxMode "fixed"',
    ...at("Dividend Tax Rate", taxCard("Dividend Treatment", `${CUSTOM_TAX}, stock Fixed Rate`)),
  }),
  ...bracketFields("dividendTax", taxCard("Dividend Treatment", `${CUSTOM_TAX}, stock Custom`), 'dividendTaxMode "custom"'),
  "dividendTax.offset": observed("Where the stock dividend brackets start.", {
    enabledBy: 'dividendTaxMode "custom"',
    allowedValues: ["income", "none"],
    note: 'As capGains.offset: "income" is Added to Income, "none" No Offset.',
    ...at("Bracket Source", taxCard("Dividend Treatment", `${CUSTOM_TAX}, stock Custom > Advanced settings`)),
  }),
  "dividendTax.allowance": observed("Stock dividends free of tax each year.", {
    enabledBy: 'dividendTaxMode "custom"',
    units: DOLLARS,
    ...at("Allowance", taxCard("Dividend Treatment", `${CUSTOM_TAX}, stock Custom > Advanced settings`)),
  }),
  bondDividendTaxMode: observed("How bond dividends are taxed.", {
    allowedValues: ["income", "capGains", "fixed", "custom"],
    note: CUSTOM_TAX_NOTE + " " + '"income" is Income Tax Rate, "capGains" Cap. Gains Rate, "fixed" Fixed Rate, "custom" Custom.',
    ...at("Tax bond dividends at", taxCard("Dividend Treatment", CUSTOM_TAX)),
  }),
  bondDividendTaxRate: observed("Flat tax rate on bond dividends.", {
    units: PCT,
    enabledBy: 'bondDividendTaxMode "fixed"',
    ...at("Bond Dividend Tax Rate", taxCard("Dividend Treatment", `${CUSTOM_TAX}, bond Fixed Rate`)),
  }),
  ...bracketFields("bondDividendTax", taxCard("Dividend Treatment", `${CUSTOM_TAX}, bond Custom`), 'bondDividendTaxMode "custom"'),
  "bondDividendTax.offset": observed("Where the bond dividend brackets start.", {
    enabledBy: 'bondDividendTaxMode "custom"',
    allowedValues: ["income", "none"],
    note: 'As capGains.offset: "income" is Added to Income, "none" No Offset.',
    ...at("Bracket Source", taxCard("Dividend Treatment", `${CUSTOM_TAX}, bond Custom > Advanced settings`)),
  }),
  fttMode: observed("Whether a financial transaction tax applies.", {
    allowedValues: ["none", "fixed"],
    note: CUSTOM_TAX_NOTE,
    ...at("Financial Transaction Tax (None / Fixed Rate)", taxCard("Financial Transaction Tax", CUSTOM_TAX)),
  }),
  fttRate: observed("Financial transaction tax rate.", {
    units: PCT,
    enabledBy: 'fttMode "fixed"',
    note: "Write 0.2 for 0.2%.",
    ...at("FTT Rate", taxCard("Financial Transaction Tax", `${CUSTOM_TAX}, Fixed Rate`)),
  }),
  fttTaxableEvent: observed("Which trades the financial transaction tax applies to.", {
    allowedValues: ["buy", "sell", "buy-sell"],
    enabledBy: 'fttMode "fixed"',
    note: '"buy" is Purchase, "sell" Sale, "buy-sell" Purchase and Sale.',
    ...at("Apply FTT At", taxCard("Financial Transaction Tax", `${CUSTOM_TAX}, Fixed Rate`)),
  }),
  wealthTaxMode: observed("Whether and how a wealth tax applies.", {
    allowedValues: ["none", "fixed", "custom"],
    note: CUSTOM_TAX_NOTE + " " + '"fixed" is Fixed % of Net Worth.',
    ...at("Wealth Tax (None / Fixed % of Net Worth / Custom)", taxCard("Wealth Tax", CUSTOM_TAX)),
  }),
  wealthTaxMetric: observed("What the wealth tax is levied on.", {
    allowedValues: ["netWorth", "liquidNetWorth"],
    enabledBy: 'wealthTaxMode "fixed" or "custom"',
    ...at("Metric to Tax", taxCard("Wealth Tax", `${CUSTOM_TAX}, Fixed or Custom`)),
  }),
  wealthTaxRate: observed("Flat yearly wealth tax rate.", {
    units: PCT,
    enabledBy: 'wealthTaxMode "fixed"',
    note: "Write 0.5 for 0.5%.",
    ...at("Wealth Tax Rate", taxCard("Wealth Tax", `${CUSTOM_TAX}, Fixed`)),
  }),
  "wealthTax.standardDeduction": observed("Wealth free of the wealth tax.", {
    units: DOLLARS,
    enabledBy: 'wealthTaxMode "custom"',
    ...at("Deduction", taxCard("Wealth Tax", `${CUSTOM_TAX}, Custom`)),
  }),
  "wealthTax.allowance": observed("Wealth tax allowance.", {
    units: DOLLARS,
    enabledBy: 'wealthTaxMode "custom"',
  }),
  ...bracketFields("wealthTax", taxCard("Wealth Tax", `${CUSTOM_TAX}, Custom`), 'wealthTaxMode "custom"'),
  "wealthTax.notProgressive": observed("When true, only the highest applicable wealth tax rate is used.", {
    enabledBy: 'wealthTaxMode "custom"',
    note: "Absent until first set.",
    ...at("Brackets are not progressive", taxCard("Wealth Tax", `${CUSTOM_TAX}, Custom > Advanced settings`)),
  }),
  irmaa: exportShape("Stored boolean with no control on the Tax page in either Tax Estimation mode."),
  medicare: exportShape("Stored boolean with no control on the Tax page in either Tax Estimation mode."),
  tcjaReversion: exportShape("Stored boolean with no control on the Tax page in either Tax Estimation mode."),
  localIncomeTaxRate: appCode("Local income tax rate ProjectionLab's tax estimate applies when the location's locality is Custom.", {
    units: "percentage points",
    note: "ProjectionLab's tax estimate applies it as a single local bracket at this rate. ProjectionLab 5.0.0's location form has a Local Income Tax Rate control for it.",
  }),
  showFutureDollars: exportShape("Stored display flag with no control found on the settings pages."),
  showRothConversionIcons: exportShape("Stored display flag with no control found on the settings pages."),
  projectFrom: exportShape('Where the projection starts; observed "now". No control found on the settings pages.'),
  startDate: exportShape('Plan start date, "YYYY-MM-DD". No control found on the settings pages.'),
  "rothConversionStrategy.enabled": observed("Enables strategic Roth conversions.", {
    note:
      "Turning conversions off stores only enabled: false; start, end, sourceAccountIds and " +
      "maxAnnualAmount stay stored as they were, with no underscore copy.",
  }),
  "rothConversionStrategy.sourceAccountIds": observed(
    "Tax-deferred accounts Roth conversions draw from, as plan account event ids " +
      "(accounts.events[].id). Absent or null means all tax-deferred accounts.",
    {
      enabledBy: "rothConversionStrategy.enabled",
      note:
        "Specific Accounts stores an array of plan account event ids, starting as []. All " +
        "Tax-Deferred stores null once the key exists; a plan that never chose Specific " +
        "Accounts has no key.",
    },
  ),
  "rothConversionStrategy.start": observed(
    "When Roth conversions may begin. Absent means any time during the plan.",
    { enabledBy: "rothConversionStrategy.enabled", note: ROTH_TIME_NOTE },
  ),
  "rothConversionStrategy.end": observed("When Roth conversions stop.", {
    enabledBy: "rothConversionStrategy.enabled",
    note: `${ROTH_TIME_NOTE} Added with start; the default end is { "type": "keyword", "value": "endOfPlan", "modifier": "include" }. The time menu's Adjust stores modifier as a number of years, negative for Years Before ({ "type": "keyword", "value": "endOfPlan", "modifier": -2 }); "Through the end of the plan" stores "include" again.`,
  }),
  "rothConversionStrategy.maxAnnualAmount": observed(
    "Most that may be converted in one year. Absent means no annual cap.",
    { units: DOLLARS, enabledBy: "rothConversionStrategy.enabled", note: "Remove annual cap deletes the key." },
  ),
  "taxStrategy.enabled": observed("Whether the Tax Strategy is on.", {
    note: "Absent until first switched, and absent reads as on. Off keeps every other taxStrategy key.",
    ...at("Off / On", TAX_STRATEGY),
  }),
  "taxStrategy.type": observed("What the Tax Strategy fills up to each year.", {
    allowedValues: ["bracket", "irmaa", "federalPovertyLevel", "income"],
    enabledBy: "taxStrategy.enabled",
    note:
      '"bracket" is Tax Bracket, "irmaa" IRMAA Cliff, "federalPovertyLevel" ACA / FPL, "income" Income Target. Leaving "bracket" deletes bracketRate and returning writes 0.1; "income" adds incomeThreshold and incomeThresholdType and leaving it deletes both.',
    ...at("Target", TAX_STRATEGY),
  }),
  "taxStrategy.incomeThreshold": observed("Income the Tax Strategy fills up to, adjusted for inflation.", {
    units: DOLLARS,
    enabledBy: 'taxStrategy.type "income"',
    ...at("Income Target", TAX_STRATEGY),
  }),
  "taxStrategy.incomeThresholdType": observed("Unit of taxStrategy.incomeThreshold.", {
    enabledBy: 'taxStrategy.type "income"',
    note: 'Observed "today$".',
  }),
  "taxStrategy.start": observed("Start of the Tax Strategy's time range.", {
    enabledBy: "taxStrategy.enabled",
    note: TIME_RANGE_NOTE,
    ...at("Time Range Start", TAX_STRATEGY),
  }),
  "taxStrategy.end": observed("End of the Tax Strategy's time range.", {
    enabledBy: "taxStrategy.enabled",
    note: 'Absent with no time range. The Start menu\'s "Remove time range" deletes start and end.',
    ...at("Time Range End", TAX_STRATEGY),
  }),
  "gainHarvestingStrategy.capGainsBracketRate": observed("Capital gains bracket that gain harvesting fills.", {
    units: FRAC,
    enabledBy: "gainHarvestingStrategy.enabled",
    note: "0 is 0% (Tax-Free Threshold) and 0.15 is 15%. Absent until a bracket other than the default is picked.",
    ...at("Bracket Target", GAIN_HARVESTING),
  }),
  "gainHarvestingStrategy.sourceAccountIds": observed("Taxable accounts gain harvesting sells from.", {
    enabledBy: "gainHarvestingStrategy.enabled",
    note: "Absent until Specific Accounts is first chosen; then an array of plan account event ids (accounts.events[].id), and null after All Taxable is chosen again.",
    ...at("Source Accounts", GAIN_HARVESTING),
  }),
  "gainHarvestingStrategy.start": observed("Start of gain harvesting's time range.", {
    enabledBy: "gainHarvestingStrategy.enabled",
    note: TIME_RANGE_NOTE,
    ...at("Time Range Start", GAIN_HARVESTING),
  }),
  "gainHarvestingStrategy.end": observed("End of gain harvesting's time range.", {
    enabledBy: "gainHarvestingStrategy.enabled",
    note: "Absent with no time range.",
    ...at("Time Range End", GAIN_HARVESTING),
  }),
  "gainHarvestingStrategy.maxAnnualGain": observed("Most gain harvested in a year.", {
    units: DOLLARS,
    enabledBy: "gainHarvestingStrategy.enabled",
    note: 'Absent with no cap ("No annual cap").',
    ...at("Annual Cap", GAIN_HARVESTING),
  }),
  "drawdownBlendingStrategy.start": observed("Start of withdrawal shielding's time range.", {
    enabledBy: "drawdownBlendingStrategy.enabled",
    note: TIME_RANGE_NOTE,
    ...at("Time Range Start", SHIELDING),
  }),
  "drawdownBlendingStrategy.end": observed("End of withdrawal shielding's time range.", {
    enabledBy: "drawdownBlendingStrategy.enabled",
    note: 'Absent with no time range. "Reset Withdrawal Shielding" deletes start and end and keeps enabled.',
    ...at("Time Range End", SHIELDING),
  }),
};

const MC_METRICS = ["netWorth", "liquidNetWorth", "expenses", "drawdown", "wr"] as const;
const MC_METRICS_NOTE =
  '"netWorth" is Net Worth, "liquidNetWorth" Liquid Net Worth, "expenses" Expenses, "drawdown" Withdrawals, "wr" Withdrawal Rate.';
const MONTECARLO_SURVEY_FIELDS: Record<string, DataModelField> = {
  metric: observed("Metric the Chance of Success chart plots.", {
    allowedValues: MC_METRICS,
    note: MC_METRICS_NOTE,
    ...at("Chart metric", `${CHANCE}, chart card (after a run)`),
  }),
  statsMetric: observed("Metric the Chance of Success statistics card reports.", {
    allowedValues: MC_METRICS,
    note: MC_METRICS_NOTE,
    ...at("Stats metric", `${CHANCE}, statistics card (after a run)`),
  }),
  splitPoint: observed("Milestone the statistics card reports the metric at.", {
    note: 'A milestone id, such as "retirement".',
    ...at("Stats split point (the milestone after \"at\")", `${CHANCE}, statistics card (after a run)`),
  }),
  splitPointModifier: observed('Modifier of splitPoint; observed "include", with no control.'),
};

const LIMITED_STRATEGIES: ReadonlyArray<readonly [key: string, name: string]> = [
  ["initial-%", "Initial Percentage"],
  ["fixed-%", "Fixed Percentage"],
  ["kitces-ratchet", "Ratcheting Safe Withdrawal Rate"],
  ["vpw", "Variable Percentage Withdrawal (VPW)"],
  ["1/N", "1 / YearsRemaining"],
  ["clyatt-95%", "Clyatt 95% Rule"],
  ["guyton-klinger", "Guyton-Klinger"],
];
const WITHDRAWAL_LIMIT_FIELDS: Record<string, DataModelField> = Object.fromEntries(
  LIMITED_STRATEGIES.flatMap(([key, name]) =>
    (
      [
        ["min", "Minimum", "floor under"],
        ["max", "Maximum", "ceiling over"],
      ] as const
    ).flatMap(([field, label, role]) => [
      [
        `${key}.${field}Enabled`,
        observed(`Whether the ${label.toLowerCase()} yearly withdrawal applies.`, {
          note: `Applies with withdrawalStrategy.enabled and strategy "${key}". Off keeps ${field} and ${field}Type.`,
          ...at(`${label} Yearly Withdrawal`, strategyAt(name)),
        }),
      ],
      [
        `${key}.${field}`,
        observed(`A ${role} the strategized yearly withdrawal.`, {
          note: `Applies while ${field}Enabled is true. Dollars, or whole percent of the starting balance when ${field}Type is "%".`,
          ...at(`${label} Yearly Withdrawal`, `${strategyAt(name)} (switch on, then ${label})`),
        }),
      ],
      [
        `${key}.${field}Type`,
        observed(`Unit of ${key}.${field}.`, {
          allowedValues: UNITS_MONEY_OR_PERCENT,
          note: '"$" is Actual Currency, "today$" Today\'s Currency, "%" Percent of Starting Balance.',
          ...at(`${label} currency menu`, strategyAt(name)),
        }),
      ],
    ]),
  ),
);

// Fields every plan event carries, set outside its form.
const EVENT_COMMON_FIELDS: Record<string, DataModelField> = {
  hidden: appCode("When true, the event is deactivated and the simulation skips it.", {
    note: "Set by the card menu's Deactivate and Reactivate.",
  }),
  icon: appCode('Header icon, an "mdi-..." name, chosen with the icon picker.'),
  customIcon: appCode("Stored flag that the current app code does not read."),
};

const MONEY_FREQUENCIES = [
  "yearly",
  "yearly-lump-sum",
  "quarterly",
  "monthly",
  "bi-weekly",
  "weekly",
  "daily",
  "once",
] as const;
const FREQUENCY_NOTE =
  '"yearly" is Yearly, "yearly-lump-sum" Once Per Year, "bi-weekly" Bi-Weekly and "once" Once.';

// Income and expense fields the two drawers share.
function cashFlowFields(event: string): Record<string, DataModelField> {
  return {
    ...EVENT_COMMON_FIELDS,
    amountType: observed("Unit of amount.", {
      allowedValues: UNITS_WITH_GROW,
      note: UNITS_NOTE,
      ...at("Amount units", `${event}, drawer header`),
    }),
    "yearlyChange.limitEnabled": observed("Whether yearlyChange.limit applies.", {
      note: "The Maximum menu's None stores false; Actual Currency and Today's Currency store true.",
      ...at("Maximum", `${event} > Change Over Time`),
    }),
    "yearlyChange.amountType": exportShape('Unit of yearlyChange.amount; observed "today$".'),
    displaySection: appCode('Plan list section an "other" item shows under, such as "healthcare".'),
    routeToAccounts: observed("Plan account event ids the money goes to.", {
      note: "Automatic: absent. Specific Account: an array of accounts.events[].id values.",
      ...at("Destination", `${event} > Send To`),
    }),
    fundWithAccount: appCode("Legacy account link.", { note: LEGACY_ACCOUNT_LINK_NOTE }),
    modifyAccount: appCode("Legacy account link.", { note: LEGACY_ACCOUNT_LINK_NOTE }),
  };
}

const INCOME_SURVEY_FIELDS: Record<string, DataModelField> = {
  ...cashFlowFields(INCOME),
  frequency: observed("How often amount is paid.", {
    note: `Social Security offers Yearly, Quarterly, Monthly, Bi-Weekly, Weekly, Daily and Once; other income types were not exercised. ${FREQUENCY_NOTE}`,
    ...at("Amount frequency", `${INCOME}, drawer header`),
  }),
  taxCharacter: observed("How the income is taxed.", {
    allowedValues: ["auto", "wage", "selfEmployment", "ordinary", "dividend", "capGains"],
    note: "Social Security shows Ordinary, fixed.",
    ...at("Type", `${INCOME} > Tax Handling`),
  }),
  withholdingMode: observed("How tax is withheld from the income.", {
    allowedValues: ["auto", "fixed", "none"],
    note: '"fixed" adds withholdingRate and leaving it deletes withholdingRate. Social Security without the key shows None.',
    ...at("Withholding", `${INCOME} > Tax Handling`),
  }),
  withholdingRate: observed("Withholding rate.", {
    enabledBy: 'withholdingMode "fixed"',
    ...at("Withholding rate", `${INCOME} > Tax Handling (Fixed Rate)`),
  }),
  isPassiveIncome: observed("Whether the income is passive for tax purposes.", {
    note: "Auto: absent. Yes: true. No: false.",
    ...at("Passive", `${INCOME} > Tax Handling`),
  }),
  taxExempt: observed("Where the income is exempt from tax.", {
    note: 'Off: false. On: an array of "federal", "state" and "local", starting as [].',
    ...at("Tax-Exempt / Exempt In", `${INCOME} > Tax Handling`),
  }),
  repeat: observed("Whether the income recurs.", {
    note: "On writes the Recurrence fields; off deletes them.",
    ...at("Repeat", `${INCOME} > Recurrence`),
  }),
};

const EXPENSE_SURVEY_FIELDS: Record<string, DataModelField> = {
  ...cashFlowFields(EXPENSE),
  frequency: observed("How often amount is paid.", {
    allowedValues: MONEY_FREQUENCIES,
    note: FREQUENCY_NOTE,
    ...at("Amount frequency", `${EXPENSE}, drawer header`),
  }),
  taxDeductible: observed("Where the expense is tax-deductible.", {
    note:
      'Tax Handling Auto: absent. Manual writes ["federal", "state"]. The Tax-Deductible switch off stores false; on, an array of "federal", "state" and "local". Healthcare type "aca" deletes it.',
    ...at("Tax-Deductible / Jurisdictions", `${EXPENSE} > Healthcare Type or Tax Options`),
  }),
  itemized: observed("Whether the deduction is itemized only.", {
    enabledBy: "taxDeductible",
    note: 'Tax Handling Auto: absent. Healthcare type "aca" deletes it.',
    ...at("Itemized Only", `${EXPENSE} > Healthcare Type`),
  }),
  deductFromIncomeId: observed("Income event the expense is deducted from as a payroll deduction.", {
    note: "An income.events[].id; absent with Payroll Deduction off.",
    ...at("Payroll Deduction / Deduct From", `${EXPENSE} > Pay From`),
  }),
  discretionaryPercent: observed("Discretionary share of a hybrid expense.", {
    enabledBy: 'spendingType "hybrid"',
    note: 'Added by spendingType "hybrid" and deleted on leaving it.',
    ...at("Discretionary Portion", `${EXPENSE} > Flexibility (Hybrid)`),
  }),
  generated: appCode("Marks an expense ProjectionLab generates and manages, such as Medicare."),
  "_meta.deletion": appCode('"locked" on generated expenses, which cannot be deleted.'),
  partAPremium: appCode("Monthly Medicare Part A premium.", { units: DOLLARS, note: "Default 0." }),
  partBPremium: appCode("Optional monthly Medicare Part B premium override.", { units: DOLLARS }),
  partDPremium: appCode("Optional monthly Medicare Part D premium override.", { units: DOLLARS }),
  supplementalType: appCode("Medicare supplemental coverage.", {
    allowedValues: ["none", "medigap", "medicare-advantage"],
    ...at("Supplemental Type", `${EXPENSE} (Medicare)`),
  }),
  supplementalPremium: appCode("Monthly premium of the supplemental coverage.", { units: DOLLARS }),
  healthcareInflationModifier: appCode("Medical inflation above general inflation.", {
    units: PCT,
    note: "Default 2.",
    ...at("Medical Inflation Modifier", `${EXPENSE} (Medicare)`),
  }),
};

const realEstateUnits = (
  field: string,
  label: string,
  page: string,
  values: readonly string[],
): DataModelField =>
  observed(`Unit of ${field}.`, {
    allowedValues: values,
    note: UNITS_NOTE,
    ...at(`${label} units`, `${REAL_ESTATE} > ${page}`),
  });

const ASSET_SURVEY_FIELDS: Record<string, DataModelField> = {
  ...EVENT_COMMON_FIELDS,
  owner: observed("Who owns the asset.", {
    allowedValues: ["me", "spouse", "joint"],
    ...at("Who owns it", `${REAL_ESTATE}, drawer header`),
  }),
  "start.value": exportShape("Value of the start reference."),
  "start.modifier": exportShape("Modifier of the start reference.", { note: TIMING_NOTE }),
  "end.value": observed("Value of the end reference: the sale timing.", {
    note: 'Sale Timing Now and Never store { "type": "keyword", "value": "now" | "never", "modifier": "include" }; a milestone stores its reference.',
    ...at("Timing", `${REAL_ESTATE} > Sale`),
  }),
  "end.modifier": exportShape("Modifier of the end reference.", { note: TIMING_NOTE }),
  valueType: realEstateUnits("value", "Market Value", "Purchase", UNITS_WITH_GROW),
  purchasePriceType: realEstateUnits("purchasePrice", "Purchase Price", "Purchase", UNITS_WITH_GROW),
  downPaymentType: realEstateUnits("downPayment", "Down Payment", "Financing", UNITS_MONEY),
  monthlyPaymentType: realEstateUnits("monthlyPayment", "Monthly Payment", "Financing", UNITS_MONEY),
  fundWithAccounts: observed("Plan account event ids that fund the purchase or down payment.", {
    note: "Automatic: absent. Specific Account: an array of accounts.events[].id values.",
    ...at("Funding Source / Down Payment Source", `${REAL_ESTATE} > Purchase or Financing`),
  }),
  cancelRent: observed("Whether the property is a primary residence, which cancels rent.", {
    note: "Primary Residence stores true, Other Property false.",
    ...at("Property Type", `${REAL_ESTATE} > Usage`),
  }),
  incomeRate: observed("Yearly rental income.", {
    enabledBy: "generateIncome",
    note: "Dollars, or a percent of value, per incomeRateType.",
    ...at("Yearly Income", `${REAL_ESTATE} > Rental Income`),
  }),
  incomeRateType: realEstateUnits("incomeRate", "Yearly Income", "Rental Income", UNITS_MONEY_OR_PERCENT),
  managementRate: observed("Property management costs.", {
    enabledBy: "generateIncome",
    note: "Dollars, or a percent, per managementRateType.",
    ...at("Property Management Costs", `${REAL_ESTATE} > Rental Income`),
  }),
  managementRateType: realEstateUnits("managementRate", "Property Management Costs", "Rental Income", UNITS_MONEY_OR_PERCENT),
  selfEmployment: observed("Whether the rental income is self-employment income.", {
    enabledBy: "generateIncome",
    ...at("Self-Employment Income", `${REAL_ESTATE} > Rental Income`),
  }),
  estimateRentalDeductions: observed("Whether ProjectionLab estimates rental deductions.", {
    enabledBy: "generateIncome",
    note: "Default true. On shows estimateQBI, percentRented, initialBuildingValue and classification.",
    ...at("Estimate Rental Deductions", `${REAL_ESTATE} > Rental Income`),
  }),
  estimateQBI: observed("Whether the QBI deduction applies to the rental income.", {
    enabledBy: "estimateRentalDeductions",
    ...at("Apply QBI Deduction", `${REAL_ESTATE} > Rental Income`),
  }),
  percentRented: observed("Share of a primary residence that is rented.", {
    units: PCT,
    enabledBy: "estimateRentalDeductions",
    note: "Shown on a primary residence.",
    ...at("Rental Use Percentage", `${REAL_ESTATE} > Rental Income`),
  }),
  initialBuildingValue: observed("Value of the building, apart from the land, for depreciation.", {
    units: DOLLARS,
    enabledBy: "estimateRentalDeductions",
    ...at("Initial Building Value", `${REAL_ESTATE} > Rental Income`),
  }),
  initialBuildingValueType: realEstateUnits("initialBuildingValue", "Initial Building Value", "Rental Income", UNITS_WITH_GROW),
  classification: observed("Tax treatment of the rental property.", {
    allowedValues: ["residential", "commercial"],
    enabledBy: "estimateRentalDeductions",
    ...at("Tax Treatment", `${REAL_ESTATE} > Rental Income`),
  }),
  isPassiveIncome: appCode("Whether the rental income is passive for tax purposes.", {
    note: "Auto: absent. Yes: true. No: false.",
  }),
  "yearlyChange.amount": observed("Percent per year the value changes.", {
    units: PCT,
    enabledBy: 'yearlyChange.type "appreciate", "depreciate", "inflation+" or "inflation-"',
    ...at("Per Year", `${REAL_ESTATE} > Change Over Time`),
  }),
  "yearlyChange.amountType": exportShape('Unit of yearlyChange.amount; observed "today$".'),
  "yearlyChange.custom": observed("The curve behind yearlyChange.type \"custom\": { type, data }.", {
    enabledBy: 'yearlyChange.type "custom"',
    note: 'type is "%"; data is an array of { x, y } points where x is the plan year counted from 1 and y a whole percent.',
    ...at("Value Over Time", `${REAL_ESTATE} > Change Over Time (Advanced)`),
  }),
  "yearlyChange.limitEnabled": observed("Whether yearlyChange.limit applies.", {
    note: "The Maximum menu's None stores false (Minimum on a car).",
    ...at("Maximum", `${REAL_ESTATE} > Change Over Time`),
  }),
  "yearlyChange.limit": observed("Limit on the value the yearly change may reach.", {
    units: DOLLARS,
    enabledBy: "yearlyChange.limitEnabled",
    note: "A maximum, or a minimum on a car.",
    ...at("Maximum", `${REAL_ESTATE} > Change Over Time`),
  }),
  "yearlyChange.limitType": observed("Unit of yearlyChange.limit.", {
    allowedValues: UNITS_MONEY,
    enabledBy: "yearlyChange.limitEnabled",
    ...at("Maximum units", `${REAL_ESTATE} > Change Over Time`),
  }),
  taxRate: observed("Yearly property tax.", {
    note: "Dollars, or a percent of the assessed value, per taxRateType.",
    ...at("Yearly Property Tax", `${REAL_ESTATE} > Taxes`),
  }),
  taxRateType: realEstateUnits("taxRate", "Yearly Property Tax", "Taxes", UNITS_MONEY_OR_PERCENT),
  assessedValueType: observed("What the property tax percent applies to.", {
    allowedValues: ["market-value", "today$"],
    enabledBy: 'taxRateType "%"',
    note: '"market-value" is Market Value; "today$" is Specific Value, held in assessedValue.',
    ...at("Assessed Value", `${REAL_ESTATE} > Taxes`),
  }),
  assessedValue: observed("Specific assessed value.", {
    units: DOLLARS,
    enabledBy: 'assessedValueType "today$"',
    ...at("Assessed Value", `${REAL_ESTATE} > Taxes`),
  }),
  assessedValueGrowthRateLimitType: observed("How reassessment limits the assessed value's growth.", {
    allowedValues: ["auto", "%", "%-ratchet"],
    note: '"auto" is Default, "%" Specific Growth Rate Limit, "%-ratchet" Ratcheting Growth Rate Limit.',
    ...at("Reassessment Behavior / Growth Rate Limit", `${REAL_ESTATE} > Taxes`),
  }),
  assessedValueGrowthRateLimit: observed("Growth rate limit of the assessed value.", {
    units: PCT,
    enabledBy: 'assessedValueGrowthRateLimitType "%" or "%-ratchet"',
    ...at("Growth Rate Limit", `${REAL_ESTATE} > Taxes`),
  }),
  maintenanceRate: observed("Yearly maintenance costs.", {
    note: "Dollars, or a percent of value, per maintenanceRateType.",
    ...at("Yearly Maintenance Costs", `${REAL_ESTATE} > Expenses`),
  }),
  maintenanceRateType: realEstateUnits("maintenanceRate", "Yearly Maintenance Costs", "Expenses", UNITS_MONEY_OR_PERCENT),
  improvementRate: observed("Yearly improvement costs.", {
    note: "Dollars, or a percent of value, per improvementRateType. Not shown on a car.",
    ...at("Yearly Improvement Costs", `${REAL_ESTATE} > Expenses`),
  }),
  improvementRateType: realEstateUnits("improvementRate", "Yearly Improvement Costs", "Expenses", UNITS_MONEY_OR_PERCENT),
  insuranceRate: observed("Yearly insurance costs.", {
    note: "Dollars, or a percent of value, per insuranceRateType.",
    ...at("Yearly Insurance Costs", `${REAL_ESTATE} > Expenses`),
  }),
  insuranceRateType: realEstateUnits("insuranceRate", "Yearly Insurance Costs", "Expenses", UNITS_MONEY_OR_PERCENT),
  monthlyHOA: observed("Monthly homeowners association fees.", {
    units: DOLLARS,
    ...at("Monthly HOA Fees", `${REAL_ESTATE} > Expenses`),
  }),
  monthlyHOAType: realEstateUnits("monthlyHOA", "Monthly HOA Fees", "Expenses", UNITS_MONEY),
  brokersFee: observed("Broker's fee on sale.", {
    units: PCT,
    note: "Shown unless the sale Timing is Never.",
    ...at("Broker's Fee", `${REAL_ESTATE} > Sale`),
  }),
  capGainsTaxFreePercent: observed("Share of the sale's capital gain that is tax-free.", {
    units: PCT,
    note: "Shown unless the sale Timing is Never. Absent with Reduce Capital Gains Tax off; on writes 50.",
    ...at("Reduce Capital Gains Tax / Reduce By", `${REAL_ESTATE} > Sale`),
  }),
  routeToAccounts: observed("Plan account event ids the sale proceeds go to.", {
    note: "Shown unless the sale Timing is Never. Automatic: absent. Specific Account: an array of accounts.events[].id values.",
    ...at("Send Proceeds To", `${REAL_ESTATE} > Sale`),
  }),
  repeat: observed("Whether the asset is bought again after it is sold.", {
    note: "On writes repeatIntervalType \"between\", repeatInterval, repeatScaler, repeatEnd and repeatKeepLast false; off deletes them. The key also flips between false and absent with no change on screen.",
    ...at("Repeat", `${REAL_ESTATE} > Recurrence`),
  }),
  repeatIntervalType: observed("How repeatInterval is counted.", {
    allowedValues: ["between", "every"],
    enabledBy: "repeat",
    note: '"between" is After Sale (Years Between); "every" is After Purchase (Years After).',
    ...at("Interval", `${REAL_ESTATE} > Recurrence`),
  }),
  repeatInterval: observed("Years between purchases.", {
    units: YEARS,
    enabledBy: "repeat",
    ...at("Interval", `${REAL_ESTATE} > Recurrence`),
  }),
  repeatScaler: observed("Scaling applied to each repeat purchase.", {
    enabledBy: "repeat",
    ...at("Scaling", `${REAL_ESTATE} > Recurrence`),
  }),
  "repeatEnd.type": observed("Kind of the repeatEnd reference.", {
    enabledBy: "repeat",
    note: 'Until offers Now, End of Plan and each milestone; the default is { "type": "keyword", "value": "endOfPlan", "modifier": "include" }.',
    ...at("Until", `${REAL_ESTATE} > Recurrence`),
  }),
  "repeatEnd.value": observed("Value of the repeatEnd reference.", { enabledBy: "repeat" }),
  "repeatEnd.modifier": observed("Modifier of the repeatEnd reference.", { enabledBy: "repeat" }),
  repeatKeepLast: observed("Whether the last repeat is kept at the end.", {
    enabledBy: "repeat",
    ...at("Keep the Last One", `${REAL_ESTATE} > Recurrence (car)`),
  }),
  investable: observed("Whether the asset counts as investable.", {
    note: "Absent is off; on stores true.",
    ...at("Investable", `${REAL_ESTATE} > More Options`),
  }),
  liquidity: observed("Whether, and when, the asset counts as liquid.", {
    note: 'Yes: true. No: absent. From Date: { "type": "from", "date": "YYYY-MM-01" }. Until Date: { "type": "until", "date": "YYYY-MM-01" }.',
    ...at("Liquid", `${REAL_ESTATE} > More Options`),
  }),
  subtractFromLiquidNetWorth: observed("Whether the asset's debt is subtracted from liquid net worth.", {
    note: "Absent means on; off stores false.",
    ...at("Subtract from Liquid Net Worth", `${REAL_ESTATE} > More Options`),
  }),
  offsetAccounts: observed("Plan account event ids that offset the loan's interest.", {
    note: "Absent with Has Offset Account off.",
    ...at("Has Offset Account / Offset Account", `${REAL_ESTATE} > More Options`),
  }),
  sellIfNeeded: observed("Whether the asset is sold if the plan runs short of money.", {
    ...at("Liquidate if Necessary", `${REAL_ESTATE} > More Options`),
  }),
  modifyAccount: appCode("Legacy account link.", { note: LEGACY_ACCOUNT_LINK_NOTE }),
};

const ACCOUNT_SURVEY_FIELDS: Record<string, DataModelField> = {
  hidden: EVENT_COMMON_FIELDS.hidden,
  monteCarloTreatment: appCode("How Chance of Success trials treat the account's own rates.", {
    allowedValues: ["auto", "static"],
    note: '"auto" is Auto; "static" is Fixed, which keeps the account\'s own rates in every trial.',
    ...at("Chance of Success Treatment", `${ACCOUNT_PLAN}`),
  }),
  isPassiveIncome: appCode("Whether the account's income is passive for tax purposes.", {
    note: "Auto: absent. Yes: true. No: false.",
    ...at("Passive income", ACCOUNT_PLAN),
  }),
  withdrawContribsFree: appCode("Whether contributions can be withdrawn free of tax and penalty.", {
    note: "Default true on Roth account types; no control.",
  }),
  "bondSettings.allocation.data": exportShape("The account's own bond allocation curve, as an array of { x, y } points.", {
    note: "As the plan's bondSettings.allocation: x is the plan year counted from 1 and y the percent in bonds.",
  }),
  rothConversions: observed("The account's manual Roth conversion schedule. Absent means none.", {
    note:
      "May be added to a 401k or ira account event that lacks it. It runs beside the plan's automatic Roth " +
      "conversion strategy, which can convert from the same account.",
    ...at("Roth Conversions (Manual Schedule)", ACCOUNT_PLAN),
  }),
  "rothConversions.type": observed("Unit of the schedule's amounts.", {
    allowedValues: ["$", "today$"],
    note: '"$" is future dollars and "today$" today\'s dollars. This field sets the unit, not rothConversions.amountType.',
  }),
  "rothConversions.amount": exportShape("Stored beside the schedule; observed 0, with the amounts in rothConversions.data."),
  "rothConversions.amountType": exportShape('Stored beside the schedule; observed "$". rothConversions.type sets the unit.'),
  "rothConversions.start.type": observed("Kind of the schedule's start reference.", { note: TIMING_NOTE }),
  "rothConversions.start.value": observed("Value of the schedule's start reference."),
  "rothConversions.start.modifier": observed("Modifier of the schedule's start reference."),
  "rothConversions.data": observed("Amounts to convert, as an array of { x, y } points.", {
    note:
      "x counts years from the start, whose year is 1, and y is that year's amount. Years between two points " +
      "are filled in on a straight line, and nothing converts after the last point, so [{ x: 1, y: 10000 }] " +
      "converts in the start year only.",
  }),
};

const PRIORITY_SURVEY_FIELDS: Record<string, DataModelField> = {
  ...EVENT_COMMON_FIELDS,
  goalIntent: appCode('Set from the flow type when it is created, such as "transfer" or "invest".'),
  owner: exportShape('Whose flow it is; observed "joint".'),
  amountType: exportShape('Unit of amount; observed "today$".'),
  frequency: exportShape('How often the flow contributes; observed "monthly".'),
  "start.type": exportShape("Kind of the start reference.", { note: TIMING_NOTE }),
  "start.value": exportShape("Value of the start reference."),
  "start.modifier": exportShape("Modifier of the start reference."),
  "end.type": exportShape("Kind of the end reference.", { note: TIMING_NOTE }),
  "end.value": exportShape("Value of the end reference."),
  "end.modifier": exportShape("Modifier of the end reference."),
};

const MILESTONE_SURVEY_FIELDS: Record<string, DataModelField> = {
  color: exportShape('Chart color of the milestone, a palette name such as "blue-lighten-1".'),
  icon: exportShape('Icon of the milestone, an "mdi-..." name.'),
  removable: observed("true on custom milestones made in older ProjectionLab versions; absent on built-in milestones."),
  createdOn: observed('Date a custom milestone was made in ProjectionLab\'s UI, such as "2026-12-18"; absent on built-in milestones.'),
  version: exportShape('Milestone format version; observed "0.2".'),
  relocation: observed("A change of tax residence when the milestone is reached. Absent means none.", {
    note:
      "ProjectionLab's Move milestone stores it, and it may be added to any milestone that lacks it. Taxes use " +
      "the new location from the year of the move; expenses and property costs stay as entered.",
    ...at("Relocation", "Plan > Milestones > Add milestone > Move"),
  }),
  "relocation.enabled": observed("Whether the relocation applies."),
  "relocation.config.country": observed('Country code of the new location, such as "US".'),
  "relocation.config.state": observed('State or province code of the new location, such as "KY".'),
  "relocation.config.locality": observed('Locality of the new location; observed "default".'),
};

// Account-level settings: one value for every plan. The metric switches were
// seen in their drawers and in the settings store, and not changed.
const METRICS = "Plan Settings > Metrics > Global Metrics";
const metricSwitch = (description: string, label: string, drawer: string): DataModelField => ({
  description,
  evidence: "ui-label",
  note: "Account level: applies to every plan.",
  ...at(label, `${METRICS} > ${drawer}`),
});
const SETTINGS_SURVEY_FIELDS: Record<string, DataModelField> = {
  "layout.cardDensity": observed("Card layout of the Drawdown Order list.", {
    allowedValues: ["default", "compact"],
    note: "Account level: applies to every plan.",
    ...at("Default View / Compact View", "Optimize > Drawdown > Drawdown Order (menu)"),
  }),
  "montecarlo.chart.type": observed("Chance of Success chart type.", {
    allowedValues: ["line", "fan"],
    note: '"line" is Line Chart and "fan" Fan Chart. Account level: applies to every plan.',
    ...at("Chart type", `${CHANCE}, chart card`),
  }),
  "spending.taxes": metricSwitch("Whether tax liability counts as spending.", "Tax Liability", "Spending"),
  "spending.mortgage": metricSwitch("Whether mortgage payments count as spending.", "Mortgage Payments", "Spending"),
  "spending.mortgagePrincipal": metricSwitch("Whether mortgage principal counts as spending.", "Mortgage Principal", "Spending"),
  "spending.consumerDebtPrincipal": metricSwitch("Whether consumer debt principal counts as spending.", "Consumer Debt Principal", "Spending"),
  "effectiveTaxRate.income.nonTaxableCapitalWithdrawals": metricSwitch("Whether return of capital counts toward total income in the effective tax rate.", "Return of Capital", "Effective Tax Rate"),
  "effectiveTaxRate.income.nonTaxableSaleProceeds": metricSwitch("Whether non-taxable sale proceeds count toward total income in the effective tax rate.", "Non-Taxable Sale Proceeds", "Effective Tax Rate"),
  "effectiveTaxRate.income.taxFreeDistributions": metricSwitch("Whether tax-free distributions count toward total income in the effective tax rate.", "Tax-Free Distributions", "Effective Tax Rate"),
  "effectiveTaxRate.tax.local": metricSwitch("Whether local income tax counts as tax in the effective tax rate.", "Local Income Tax", "Effective Tax Rate"),
  "effectiveTaxRate.tax.property": metricSwitch("Whether property tax counts as tax in the effective tax rate.", "Property Tax", "Effective Tax Rate"),
};

const V5_SURVEY_FIELDS: Readonly<Record<string, Record<string, DataModelField>>> = {
  settings: SETTINGS_SURVEY_FIELDS,
  variables: VARIABLES_SURVEY_FIELDS,
  montecarlo: MONTECARLO_SURVEY_FIELDS,
  withdrawalStrategy: WITHDRAWAL_LIMIT_FIELDS,
  income: INCOME_SURVEY_FIELDS,
  expenses: EXPENSE_SURVEY_FIELDS,
  assets: ASSET_SURVEY_FIELDS,
  accounts: ACCOUNT_SURVEY_FIELDS,
  priorities: PRIORITY_SURVEY_FIELDS,
  milestones: MILESTONE_SURVEY_FIELDS,
};

for (const group of DATA_MODEL_V5_GROUPS) {
  Object.assign(group.fields, V5_SURVEY_FIELDS[group.scope] ?? {});
}

export const UI_LABELS_V5: Readonly<
  Record<string, Readonly<Record<string, readonly [label: string, location: string]>>>
> = {
  variables: {
    inflation: ["Inflation Rate", `${RATES} (Fixed mode)`],
    investmentReturn: ["Stock Growth Rate", `${RATES} (Fixed mode)`],
    dividendRate: ["Stock Dividend Yield", `${RATES} (Fixed mode)`],
    bondInvestmentReturn: ["Bond Growth Rate", `${RATES} (Fixed mode)`],
    bondDividendRate: ["Bond Yield", `${RATES} (Fixed mode)`],
    benefitColaModifier: ["Benefit COLA Modifier", RATES],
    "flexSpending.enabled": ["Flexible Spending (None / Flexible)", FLEX],
    "flexSpending.scope": ["Scope (Discretionary Spending / All Spending)", FLEX],
    "flexSpending.interpolation": ["Interpolation (Step / Linear)", FLEX],
    "flexSpending.points": [
      "Rules: When performance is [Up/Down from ATH] [Market Change], flex [scope] [Increase/Decrease Spending] [Spending Response]",
      `${FLEX} (Add rule adds a point)`,
    ],
    "flexSpending.start": ["Time Range: start", `${FLEX} (Time Range switch on)`],
    "flexSpending.end": ["Time Range: end", `${FLEX} (Time Range switch on)`],
    startYear: ["Start Year", `${RATES} (Historical mode)`],
    loopYear: ["Loopback Year", `${RATES} (Historical mode)`],
    "dividendSettings.composition.qualifiedPercent": [
      "Qualified Dividends",
      "Plan Settings > Dividends > Stock Dividend Composition",
    ],
    "bondSettings.composition.municipalPercent": [
      "Municipal Bonds",
      "Plan Settings > Bonds > Bond Income Composition",
    ],
    "bondSettings.composition.treasuryPercent": [
      "Treasury / Government",
      "Plan Settings > Bonds > Bond Income Composition",
    ],
    "withholding.taxDeferred": ["Tax-Deferred Withdrawals", `${TAX} > Withholding`],
    "withholding.taxable": ["Taxable Withdrawals", `${TAX} > Withholding`],
    "withholding.conversions": ["Conversions", `${TAX} > Withholding`],
    "rothConversionStrategy.enabled": ["Roth Conversions", ROTH],
    "rothConversionStrategy.sourceAccountIds": [
      "Source Accounts (All Tax-Deferred / Specific Accounts)",
      `${ROTH} (Roth Conversions on)`,
    ],
    "rothConversionStrategy.start": ["Time Range Start", `${ROTH} (Roth Conversions on, + Add time range)`],
    "rothConversionStrategy.end": ["Time Range End", `${ROTH} (Roth Conversions on, + Add time range)`],
    "rothConversionStrategy.maxAnnualAmount": [
      "Annual Cap",
      `${ROTH} (Roth Conversions on, + Add annual cap)`,
    ],
    incomeTaxModifier: ["Income Tax Modifier", `${TAX} > More Options`],
    capGainsModifier: ["Capital Gains Tax Modifier", `${TAX} > More Options`],
    "taxStrategy.bracketRate": ["Tax Bracket", "Plan overview > Tax Strategy"],
    "estate.taxDeferredRate": ["Tax-Deferred Account Tax Rate", ESTATE],
    "estate.assetLiquidationFee": ["Liquidation Costs", ESTATE],
    "estate.charityRate": ["Charitable Giving", ESTATE],
    "estate.adminRate": ["Administrative Costs", ESTATE],
  },
  montecarlo: {
    investmentReturnMean: ["Mean", `${MC_DATA} > Stock Growth Rate`],
    investmentReturnStdDev: ["Std. Dev.", `${MC_DATA} > Stock Growth Rate`],
    dividendRateMean: ["Mean", `${MC_DATA} > Stock Dividend Yield`],
    dividendRateStdDev: ["Std. Dev.", `${MC_DATA} > Stock Dividend Yield`],
    inflationMean: ["Mean", `${MC_DATA} > Inflation`],
    inflationStdDev: ["Std. Dev.", `${MC_DATA} > Inflation`],
    bondReturnMean: ["Mean", `${MC_DATA} > Bond Returns (Normal Distribution)`],
    bondReturnStdDev: ["Std. Dev.", `${MC_DATA} > Bond Returns (Normal Distribution)`],
  },
  withdrawalStrategy: {
    enabled: ["Textbook Strategy", TEXTBOOK],
    "initial-%.amount": ["Initial Withdrawal", strategyAt("Initial Percentage")],
    "fixed-%.amount": ["Yearly Withdrawal", strategyAt("Fixed Percentage")],
    "fixed-amount.amount": ["The amount withdrawn each year", strategyAt("Fixed Amount")],
    "kitces-ratchet.amount": [
      "Initial Withdrawal",
      strategyAt("Ratcheting Safe Withdrawal Rate"),
    ],
    "kitces-ratchet.threshold": [
      "Ratchet Threshold",
      strategyAt("Ratcheting Safe Withdrawal Rate"),
    ],
    "kitces-ratchet.ratchet": [
      "Ratchet Increase",
      strategyAt("Ratcheting Safe Withdrawal Rate"),
    ],
    "kitces-ratchet.cooldown": [
      "The years to wait between ratchets",
      strategyAt("Ratcheting Safe Withdrawal Rate"),
    ],
    "clyatt-95%.amount": ["Portfolio Share", strategyAt("Clyatt 95% Rule")],
    "clyatt-95%.percentOfPrevious": [
      "Previous Withdrawal Floor",
      strategyAt("Clyatt 95% Rule"),
    ],
    "guyton-klinger.amount": ["Initial Withdrawal", strategyAt("Guyton-Klinger")],
    "guyton-klinger.guardrail": ["Guardrail", strategyAt("Guyton-Klinger")],
    "guyton-klinger.adjustment": ["Adjustment", strategyAt("Guyton-Klinger")],
  },
  income: {
    amount: ["Amount", `${INCOME} (Enter Amount mode for Social Security)`],
    owner: ["Earner", INCOME],
    estimateIncome: ["Estimate Benefit or Enter Amount", `${INCOME} (Social Security)`],
    primaryInsuranceAmount: [
      "Primary Insurance Amount",
      `${INCOME} (Social Security, Estimate Benefit mode)`,
    ],
    expectedPercent: ["Expected Percentage", `${INCOME} (Social Security)`],
    ...changeOverTime(INCOME),
  },
  expenses: {
    amount: ["Amount", EXPENSE],
    owner: ["Spender", EXPENSE],
    spendingType: ["Spending Type", `${EXPENSE} > Flexibility`],
    healthcareType: ["Healthcare Type", `${EXPENSE} (health care)`],
    benchmarkAmount: ["Benchmark Premium", `${EXPENSE} (health care, ACA Marketplace; help title "SLCSP Benchmark Premium")`],
    advanceCreditPercent: ["Advance Credit", `${EXPENSE} (health care, ACA Marketplace)`],
    householdSize: ["Household Size", `${EXPENSE} (health care, ACA Marketplace)`],
    taxDeductible: ["Tax-Deductible", EXPENSE],
    fundWithAccounts: ["Funding Source", `${EXPENSE} > Pay From`],
    repeat: ["Recurrence", `${EXPENSE} (More Options > Advanced Options on)`],
    ...changeOverTime(EXPENSE),
  },
  accounts: {
    name: ["Name", DETAILS],
    owner: ["Owner", DETAILS],
    type: ["Type", DETAILS],
    balance: ["Balance", DETAILS],
    costBasis: ["Cost Basis", `${DETAILS} ("Past Contributions" on a Roth account)`],
    value: ["Current Value", DETAILS],
    purchasePrice: ["Purchase Price", DETAILS],
    investmentGrowthRate: ["Growth Rate", `${ACCOUNT_PLAN} > Growth`],
    dividendRate: ["Dividend Yield", `${ACCOUNT_PLAN} > Growth`],
    yearlyFee: ["Yearly Fee", `${ACCOUNT_PLAN} > Fees`],
    withdraw: ["Withdrawals", `${ACCOUNT_PLAN} > Withdrawals`],
    withdrawAge: ["Withdrawals", `${ACCOUNT_PLAN} > Withdrawals`],
    rmdType: ["Rules", `${ACCOUNT_PLAN} > RMDs`],
    EWAge: ["Qualified Age", ACCOUNT_SETTINGS],
    hasEWPenalty: ["Early Withdrawal Penalties", ACCOUNT_SETTINGS],
    EWPenaltyRate: ["Penalty Rate", ACCOUNT_SETTINGS],
  },
  assets: {
    value: ["Current Value", DETAILS],
    purchasePrice: ["Purchase Price", DETAILS],
    "start.type": ["Purchase Date", `${ASSET_PLAN} > Purchase (future purchase)`],
    paymentMethod: ["Payment Method", `${ASSET_PLAN} > Purchase (future purchase)`],
    downPayment: ["Down Payment", `${ASSET_PLAN} > Financing`],
    interestRate: ["Annual Percentage Rate", `${ASSET_PLAN} > Financing`],
    interestType: ["Interest Type", `${ASSET_PLAN} > Financing`],
    compounding: ["Compounding", `${ASSET_PLAN} > Financing`],
    monthlyPayment: ["Monthly Payment", `${ASSET_PLAN} > Financing`],
    generateIncome: ["Generate rental income", `${ASSET_PLAN} > Usage`],
    "yearlyChange.type": ["Change Over Time", `${ASSET_PLAN} > Change Over Time`],
    taxRate: ["Yearly Property Tax", `${ASSET_PLAN} > Taxes ("Taxes" on a vehicle)`],
    maintenanceRate: ["Yearly Maintenance Costs", `${ASSET_PLAN} > Expenses`],
    insuranceRate: ["Yearly Insurance Costs", `${ASSET_PLAN} > Expenses`],
    monthlyHOA: ["Monthly HOA Fees", `${ASSET_PLAN} > Expenses`],
    "end.type": ["Timing", `${ASSET_PLAN} > Sale`],
    repeat: ["Repeat", `${ASSET_PLAN} > Recurrence`],
    sellIfNeeded: ["Liquidate if Necessary", `${ASSET_PLAN} > More Options`],
  },
  priorities: {
    accountId: ["Account", FLOW],
    amount: ["Funding", FLOW],
    desiredContribution: ["Goal", `${FLOW} (offered as Maximize Contribution, % of Remaining Income or Specific Amount)`],
  },
  currentFinances: {
    "household.people.me.name": ["First Name", HOUSEHOLD],
    "household.people.me.birthYear": ["Born", HOUSEHOLD],
    "household.people.me.lifeExpectancy": ["Life Expectancy", HOUSEHOLD],
    "household.people.spouse.name": ["First Name", `${HOUSEHOLD} (partner)`],
    "household.people.spouse.birthYear": ["Born", `${HOUSEHOLD} (partner)`],
    "household.people.spouse.lifeExpectancy": ["Life Expectancy", `${HOUSEHOLD} (partner)`],
  },
};

for (const [scope, labels] of Object.entries(UI_LABELS_V5)) {
  const groups = DATA_MODEL_V5_GROUPS.filter(
    (candidate) => candidate.scope === scope,
  );
  for (const [path, [label, location]] of Object.entries(labels)) {
    const fields = groups.flatMap((group) => group.fields[path] ?? []);
    if (fields.length === 0) {
      throw new Error(`UI label for unknown data model path ${scope}.${path}`);
    }
    for (const field of fields) {
      field.uiLabel = label;
      field.uiLocation = location;
    }
  }
}

interface CompiledEntry {
  pattern: string;
  segments: string[];
  field: DataModelField;
}

const compiledByScope = new Map<string, CompiledEntry[]>();
for (const group of DATA_MODEL_V5_GROUPS) {
  const entries: CompiledEntry[] = [];
  for (const [pattern, field] of Object.entries(group.fields)) {
    entries.push({ pattern, segments: pattern.split("."), field });
  }
  compiledByScope.set(group.scope, entries);
}

function entryMatches(segments: string[], pathSegments: string[]): boolean {
  if (segments.length !== pathSegments.length) return false;
  for (let i = 0; i < segments.length; i++) {
    if (segments[i] !== "*" && segments[i] !== pathSegments[i]) return false;
  }
  return true;
}

/** The data model groups. */
export function getDataModelGroups(): readonly DataModelGroup[] {
  return DATA_MODEL_V5_GROUPS;
}

/** Field entry for a scope-prefixed concrete path, or undefined. */
export function matchDataModelField(
  scope: string,
  path: string,
): DataModelField | undefined {
  const entries = compiledByScope.get(scope);
  if (!entries) return undefined;
  const exact = entries.find((entry) => entry.pattern === path);
  if (exact) return exact.field;
  const pathSegments = path.split(".");
  for (const entry of entries) {
    if (!entry.pattern.includes("*")) continue;
    if (entryMatches(entry.segments, pathSegments)) return entry.field;
  }
  return undefined;
}

/**
 * Whether a write of a value outside an entry's `allowedValues` is refused.
 * Only an observed entry binds a write: its field is confirmed by a
 * stored-value test and its list is held as the app's own set of choices. A
 * ui-label or export-shape list is a hint and may leave choices the app offers
 * out of it.
 */
export function enforcesAllowedValues(field: DataModelField): boolean {
  return field.evidence === "observed";
}

export interface DataModelAnnotation {
  description?: string;
  units?: string;
  allowedValues?: readonly string[];
  /**
   * Present whenever `allowedValues` is: true when a write outside the list is
   * refused, false when the list is a hint that may leave choices out.
   */
  allowedValuesEnforced?: boolean;
  uiLabel?: string;
  uiLocation?: string;
}

/**
 * Copy listed values, attaching description, units, allowedValues with its
 * allowedValuesEnforced, and the ProjectionLab 5.0.0 uiLabel and uiLocation for
 * paths with a registry entry. Entries for unknown paths are returned
 * unchanged, so existing listPaths fields never change.
 */
export function annotateAddressableValues<T extends { path: string }>(
  scope: string | undefined,
  values: readonly T[],
): (T & DataModelAnnotation)[] {
  return values.map((value) => {
    const field = scope ? matchDataModelField(scope, value.path) : undefined;
    if (!field) return value;
    const annotated: T & DataModelAnnotation = { ...value };
    annotated.description = field.description;
    if (field.units) annotated.units = field.units;
    if (field.allowedValues) {
      annotated.allowedValues = field.allowedValues;
      annotated.allowedValuesEnforced = enforcesAllowedValues(field);
    }
    if (field.uiLabel) annotated.uiLabel = field.uiLabel;
    if (field.uiLocation) annotated.uiLocation = field.uiLocation;
    return annotated;
  });
}

/**
 * Choices to refuse a value over: an observed enum's list when value is a
 * string outside it. undefined when no refusal applies. Numeric and boolean
 * values are never refused; ui-label enums are annotated but not enforced.
 */
export function refusedEnumChoices(
  scope: string | undefined,
  path: string,
  value: unknown,
): readonly string[] | undefined {
  if (scope === undefined || typeof value !== "string") return undefined;
  const field = matchDataModelField(scope, path);
  if (!field?.allowedValues || !enforcesAllowedValues(field)) return undefined;
  if (field.allowedValues.includes(value)) return undefined;
  return field.allowedValues;
}

/** Refusal for a value a write sets outside an observed enum's choices. */
export function enumRefusalError(
  scope: string,
  path: string,
  value: unknown,
): ProjectionLabError | undefined {
  const choices = refusedEnumChoices(scope, path, value);
  if (!choices) return undefined;
  const shown = typeof value === "string" ? JSON.stringify(value) : String(value);
  return new ProjectionLabError(
    "INVALID_INPUT",
    `Invalid value ${shown} for "${scope}.${path}". Allowed values: ${choices.join(", ")}.`,
    `Write one of the listed values, or inspect projectionlab://data-model for what "${path}" means and what enables it.`,
  );
}
