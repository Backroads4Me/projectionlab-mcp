import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export const KNOWLEDGE = `# ProjectionLab 5 & FIRE Reference

Curated concepts for analyzing retirement plans through this MCP server on ProjectionLab 5.

ProjectionLab 5 operates under Plugin API contract 2, using a multi-document export envelope.

## How to use this reference

- **Suggest, then verify in ProjectionLab.** Explain what a term means and what
  ProjectionLab does with it, point out weak spots in the plan, and suggest
  changes worth trying. Whether a change helps is settled by ProjectionLab's
  results once the change is made, on a clone or with the user's approval, not
  by your own estimate. Do not recommend specific securities, funds or
  products; the decision belongs to the user.
- **ProjectionLab is the authority on what it computes.** Projections, Chance
  of Success, yearly taxes, MAGI, RMDs, ACA subsidies and IRMAA come from
  ProjectionLab: read them with projectionlab_get_projection and
  projectionlab_get_chance_of_success, or ask the user to read them in the app
  (Tax Analytics, Cash Flow). Never present your own number in place of one.
  You may calculate or estimate to guide the user, for example the rough room
  left below a bracket edge starting from ProjectionLab's taxable income; label
  it an estimate, and where it and ProjectionLab disagree, ProjectionLab stands.
- **ProjectionLab owns the yearly figures.** The app applies the current tax
  brackets, standard deduction, IRMAA tiers, RMD ages, contribution limits and
  ACA subsidies; starting in ProjectionLab 5.0.1, it also uses published nominal
  schedules for upcoming years (such as next year's published brackets and
  limits) directly before the calendar rolls over rather than scaling current
  year figures by the plan's inflation assumption. Do not state one from
  memory: they change every year, and a stale figure is the likeliest way an
  estimate ends up contradicting ProjectionLab. Ask the user to read the
  current one in the app.

## Evidence legend

Data model entries (\`projectionlab://data-model\`) carry one of four tags,
explained in full in that resource's legend:
- \`[observed]\`: a value was set through the ProjectionLab 5 UI and the stored
  value was read back. Writes are refused only on an \`[observed]\` option list.
- \`[ui-label]\`: the control was seen in the UI; its stored value is not yet
  confirmed by a stored-value test.
- \`[app-code]\`: read from ProjectionLab 5.0.0's shipped app code; not yet
  confirmed by a stored-value test.
- \`[export-shape]\`: the field and its value type appear in a ProjectionLab 5
  export; its meaning is not yet confirmed by a stored-value test.

When evaluating plan elements or answering user questions, anchor claims with tags:
- **[EXACT]**: Verified directly from plan JSON via tool inspection or output.
- **[INFERRED]**: Derived logically from adjacent plan data or standard rule interactions.
- **[ASSUMPTION]**: A placeholder, default, or external benchmark where plan data is absent.

## ProjectionLab 5 data model (quick map)

- **Root envelope**: \`{ schema: 1, exportedAt, documents: { currentFinances, plans, settings, accountHistory } }\`.
  Each document carries its own internal \`schema\` version.
- **documents.currentFinances**: actual financial state and baseline balance sheet.
  - **household**: member demographics under \`household.people.me\` and \`household.people.spouse\`,
    with partnership filing status under \`household.partnerStatus\`.
  - **accounts**: all financial accounts, debts, and real property, stored as a map keyed by account ID.
    - Each record carries a \`kind\` discriminator: \`"account"\` (cash, investment, and retirement accounts
      with \`balance\` and \`costBasis\`), \`"debt"\` (liabilities with \`balance\` and optional \`securedByAssetId\`),
      or \`"real-asset"\` (physical property with \`value\` and \`purchasePrice\`).
    - Archived accounts carry an \`archivedOn\` ISO date string.
    - Supported account types: the Solo 401k, Roth Solo 401k, and SEP IRA account types store as
      \`"401k"\` or \`"roth-401k"\` with \`subtype: "solo"\`, and \`"ira"\` with \`subtype: "sep"\`.
      Observed type strings include \`"taxable"\`, \`"401k"\`, \`"savings"\`, \`"land"\`, and \`"secured-loan"\`.
- **documents.plans[]**: milestone-driven simulation plans.
  - Plans carry no \`active\` flag. \`settings.plan.activeId\` and \`settings.plan.baselineId\` are
    reported as stored; no plan is treated as the selected plan.
  - Every plan event item carries a \`kind\` discriminator: \`"account"\`, \`"real-asset"\`,
    \`"income"\`, \`"expense"\`, or \`"priority"\`.
  - Timing for event start and end is defined by structured objects:
    \`{ type: "date" | "milestone" | "keyword", value, modifier? }\`.
  - **milestones[]**: lifecycle events (retirement, Medicare, death) triggered by date, year, age,
    or milestone-relative criteria. Other events anchor timing to milestone IDs.
  - **income.events[]**: salary, pensions, social security, other income.
  - **expenses.events[]**: living expenses carrying a \`spendingType\` (\`"essential"\` vs \`"discretionary"\`).
  - **accounts.events[]**: plan investment accounts, linking to Current Finances via \`accountId\`.
  - **assets.events[]**: real estate and physical assets with appreciation and depreciation, linking
    to Current Finances via \`assetId\`.
  - **variables**: tax settings, inflation, returns, drawdown order, IRMAA, estate rules.
  - **withdrawalStrategy**: alternative withdrawal policy mode (such as fixed percentage or Guyton-Klinger).
  - **montecarlo**: Chance of Success simulation parameters.
  - **priorities.events[]**: savings contribution ordering and cash flow routing. A priority's
    \`accountId\` is the id of the plan account event it routes cash to, not a Current Finances account id.
  - Event names need not be unique within a section; address an event by id when its name is ambiguous.
- **documents.settings**:
  - **plan**: viewing preferences including \`activeId\` and \`baselineId\` (reported as stored),
    the account's year alignment (\`alignment.type\`: \`"calendar"\`, \`"rolling"\`, \`"au-tax"\`,
    \`"uk-tax"\` or \`"custom"\`), and pinned tabs. A plan can override the alignment in
    \`variables.alignment\`; null or absent means it follows the account.
  - **plugins**: plugin configuration with \`enabled\` status and \`apiKey\` (authentication secret,
    redacted on reads; sits at \`documents.settings.plugins.apiKey\`).
- **documents.accountHistory**:
  - End-of-year balances, tax cost basis, and asset values tracked by account ID and calendar year
    under \`documents.accountHistory.<accountId>.<year>\`. Replaces the separate progress section.
- Simulation math and Chance of Success trials run only in the ProjectionLab app.
  This server never computes them: it reads the results ProjectionLab computed for
  the plan open in the app (projectionlab_get_projection,
  projectionlab_get_chance_of_success).

## ProjectionLab Modeling Gotchas

These storage rules explain mistakes that show up in otherwise reasonable plans.

- **Rate-scale split.** Almost every rate in ProjectionLab is stored in
  **percentage points** (\`inflation: 3\` = 3%, \`investmentReturn: 7\` = 7%,
  \`estate.taxDeferredRate: 22\` = 22%). The exceptions are
  \`variables.taxStrategy.bracketRate\`,
  \`variables.taxStrategy.capGainsBracketRate\`, and
  \`variables.gainHarvestingStrategy.capGainsBracketRate\`, which are **decimal
  fractions** (\`0.22\` = 22%, \`0.15\` = 15%, \`0\` = 0%).
- **Two account-ID namespaces.** Current Finances account IDs
  (\`documents.currentFinances.accounts[id]\`) are used by
  \`plan.accounts.events[].accountId\`, \`plan.assets.events[].assetId\`,
  \`securedByAssetId\`, \`projectionlab_update_account\`, and
  \`projectionlab_update_account_balances\`. Plan account event IDs
  (\`plan.accounts.events[].id\`) are used by
  \`plan.priorities.events[].accountId\`, \`fundWithAccounts\`,
  \`routeToAccounts\`, \`offsetAccounts\`,
  \`variables.rothConversionStrategy.sourceAccountIds\`, and
  \`variables.gainHarvestingStrategy.sourceAccountIds\`. Never mix the two.
- **\`today$\` vs. \`grow$\` vs. \`$\`.** Healthcare, Medical, and Long-Term Care
  templates default to \`amountType: "grow$"\` with \`yearlyChange: { type:
  "inflation+", amount: 2 }\`. Under \`"grow$"\`, an event starting 25 years in
  the future compounds at inflation + 2% for all 25 years *before* it starts,
  whereas \`"today$"\` inflates only at baseline inflation. \`"$"\` is an actual
  (future-dollar) amount, not a today's-dollar amount, so confirm which basis
  the entered amount is meant on.
- **Dynamic strategy vs. manual Roth conversions.** Automated
  \`variables.rothConversionStrategy\` + \`variables.taxStrategy\` follows the
  plan's bracket, ceiling and time-range settings instead of fixed year-by-year
  conversion amounts. A manual \`rothConversions\` schedule on an account
  converts amounts the user already knows, in the years they name. Both can
  run at once and draw on the same account. Never model a conversion as income
  and expense events: the money would stay in the pre-tax account.

## Plan-change outcome metrics

Evaluate a plan change primarily with ProjectionLab's projected ending net worth
and Chance of Success from a completed simulation. Current Finances net worth is
an input balance sheet, not an outcome. Mutation before/after values verify that
the requested input changed; they do not measure its financial impact. Pass
\`includeEffects: true\` with a confirmed write to get ProjectionLab's ending net
worth and the yearly figures that moved, before and after. Read
both outcomes from ProjectionLab after a change: projectionlab_get_projection
(passing the write's \`projection\` as \`afterProjection\`) for ending net
worth, and projectionlab_get_chance_of_success for a run the user has started
or asked you to start with projectionlab_run_chance_of_success. Pass that
run's \`runRevision\` (from the run result, or from \`details\` of a
RUN_IN_PROGRESS error) as \`runRevision\`; without a run result, pass the
write's \`chanceOfSuccessRunRevision\` unchanged as \`afterRunRevision\`.
Pass one of the two, never both, and never add 1 yourself. A result that is
not fresh names why in \`staleReason\`.

## projectionlab_get_projection fields cookbook

The yearly table always returns \`year\`, \`age\`, \`spouseAge\`,
\`netWorth\`, \`liquidNetWorth\`, \`income\`, \`spending\`, \`taxes\`, and
\`shortfall\`. The result also carries \`rollups\` (\`totals\`,
\`shortfallYears\`, \`extremes\`) and, with \`groupByPhase: true\`, \`phases\`.
Rollups and phases cover only the returned year window: all plan years when
neither \`fromYear\` nor \`toYear\` is set, and only the requested range otherwise.
\`fields\` adds per-year values or filters categories:

- **Summary metric totals:** a bare metric key returns that chart metric's
  total: \`"investableAssets"\`, \`"netIncome"\`, \`"effectiveTaxRate"\`,
  \`"wr"\` (withdrawal rate), \`"savingsRate"\`, \`"drawdown"\`.
- **Category line items:** \`"category.selector"\` returns populated items
  (\`id\`, \`name\`, \`type\`, \`section\`, \`amount\`) whose id is the selector
  or starts with \`"selector:"\`, or whose type is the selector;
  \`"category.*"\` returns every populated item. Examples:
  \`"income.rothConversions"\`, \`"income.*"\`,
  \`"expenses.health-care"\`, \`"expenses.*"\`,
  \`"subsidies.acaSubsidies"\`, \`"subsidies.acaMagi"\`,
  \`"subsidies.federalPovertyLevelPercent"\`,
  \`"taxableIncome.acaPremiumTaxCredit"\`, \`"taxes.*"\`.
- **Balances by year:** \`"netWorth.*"\` lists every account, asset and debt
  balance; debts are negative, and the items of a year add up to its
  \`netWorth\`. A jointly owned item appears as two halves, \`me\` and \`spouse\`.
- **Many years at once:** \`format: "table"\` returns \`table\` with one header
  and one list of values per year, with joint halves added together. Combine
  it with \`omitMilestones: true\` to read a whole plan's balances in one call.
- **Row and filer paths:** a dotted path into a projection row returns that
  value: \`"endingValues"\`, \`"filerVariables.total.irmaaMagi"\`.
- **One-year discovery trick:** when you need exact line-item IDs for RMDs,
  specific taxes, or withdrawals, read a single year with
  \`fromYear: Y, toYear: Y\` and
  \`fields: ["income.*", "expenses.*", "taxes.*", "subsidies.*"]\` to see
  every populated line item without bloating context.

## Account tax vocabulary

Use three words for every account, and use them consistently:

- **taxable**: funded with after-tax money; interest, dividends and gains are
  taxed in the year they are received.
- **tax-deferred**: traditional 401(k) and IRA. Contributions lower taxable
  income now; withdrawals are taxed as ordinary income later.
- **tax-free**: Roth accounts, and an HSA spent on healthcare. Qualified
  withdrawals are not taxed.

Do not use "pre-tax" or "post-tax" as account names; they blur the line between
tax-deferred and taxable.

## Core FIRE / decumulation concepts

- **Safe Withdrawal Rate (SWR)**: the share of the portfolio taken out in the
  first year of drawdown. The classic "4% rule" (Trinity study) is a starting
  heuristic for a 30-year horizon, not a guarantee; a longer horizon argues for
  a lower start. The portfolio withdrawal a plan needs falls as guaranteed
  income (Social Security, pension) switches on.
- **Sequence-of-returns risk**: poor returns in the first years of drawdown do
  far more damage than the same returns later. Common mitigations: a cash/bond
  bridge, and a **rising-equity glidepath** ("bond tent" - most bonds at
  retirement, equity rising after).
- **Asset location**: which account holds which asset. A common convention
  places bonds in tax-deferred accounts, high-growth equity in tax-free (Roth,
  HSA) accounts, and tax-efficient equity and cash in taxable. Location changes
  after-tax return without changing the overall allocation.
- **Roth conversion**: moving money from a tax-deferred account into a tax-free
  one. The converted amount is taxed as ordinary income in the year of the
  conversion. A "Roth conversion ladder" converts in low-income years (often
  the window after work ends and before Social Security or RMDs start) to fill
  a low bracket, lower later RMDs, and shrink the taxable estate. Paying that
  year's tax from a taxable account rather than from withholding keeps more
  money inside the tax-free account.

ProjectionLab's glossary of the everyday financial terms used above:
https://projectionlab.com/financial-terms

## Tax concepts that gate conversions

Only the shape of each rule is here. ProjectionLab computes with the
current-year figures, and the user reads them in Tax Analytics. MAGI means
modified adjusted gross income; each program (ACA, IRMAA, NIIT) defines it
slightly differently.

- **Federal income tax brackets**: ordinary income is taxed in bands. Income
  that fills an unused low band is cheap; income pushed into the next band
  costs more. What a conversion costs depends on where it lands.
- **ACA premium subsidies**: marketplace health coverage is income-tested. In
  some income ranges extra income can cut a subsidy faster than tax does, so
  the effective marginal rate in those pre-Medicare years is higher than the
  bracket alone suggests. Not a factor with employer, retiree or other
  non-marketplace coverage.
- **IRMAA**: an extra charge on Medicare Part B and Part D premiums. It is set
  by the person's MAGI from two years earlier and comes in tiers, so income
  just over a tier boundary pays the whole higher charge. A conversion in one
  year can raise premiums two years later. If the user is already on Medicare
  when the plan starts, ProjectionLab estimates that lookback income in the
  first two plan years, and the actual rule applies from year 3.
- **NIIT (net investment income tax)**: a surtax on investment income (gains,
  dividends, interest, rent) once MAGI is above an income threshold. It raises
  the cost of a year that mixes a conversion with investment income.
- **Long-term capital gains rate**: while taxable income stays under a
  threshold, long-term gains are taxed at 0%. A low-income year can realize
  some gains at no tax cost before that room is gone.
- **RMDs (Required Minimum Distributions)**: once a person reaches the RMD age,
  tax-deferred accounts require a withdrawal every year, whether or not the
  cash is needed. A large tax-deferred balance can push those forced
  withdrawals into higher brackets and IRMAA tiers, which is the usual reason
  people convert while their income is still low.
- **Survivor filing status**: after one spouse dies, the survivor generally
  files as single from the year after the death, so the same income meets
  narrower brackets and lower IRMAA tiers, and the smaller of the two Social
  Security benefits stops. Income that was cheap to realize as a couple can
  cost more for the survivor, which bears on how much to convert while both
  are alive. Check how the plan's death milestone and survivor income are set
  up, and read the survivor years' taxes from ProjectionLab.

## Analysis checklist

1. Build a lifecycle timeline (phase, date range, milestone trigger).
2. Cash flow by phase; flag pure-drawdown years and the gap before Social
   Security starts.
3. Withdrawal rate now and after guaranteed income begins.
4. Sequence risk: what a poor-return start does to the plan. Only a
   ProjectionLab Chance of Success run can show it; read it with
   projectionlab_get_chance_of_success.
5. Roth conversion efficiency: bracket headroom versus the ACA, IRMAA and NIIT
   ceilings; compare lifetime taxes and net legacy, not just the tax now.
6. Longevity: does the plan last well past life expectancy?
7. Inflation: healthcare and long-term care costs rise with inflation and are
   often decades out; check how the plan assumes them.

## Planning playbooks

- **Sandbox Experiment Playbook.** Never mutate the user's primary plan to test a
  hypothesis. (1) Read the baseline \`projectionlab_get_projection\` and keep
  its \`rollups\`. (2) \`projectionlab_clone_plan\` to
  \`"<Plan> - Test: <Scenario>"\`. (3) Patch the clone with
  \`projectionlab_update_plan_settings\` or
  \`projectionlab_update_plan_event\`. (4) Ask the user's permission to
  \`projectionlab_select_plan\` the clone and read
  \`projectionlab_get_projection\`. (5) Compare \`finalNetWorth\`,
  \`rollups.totals.taxes\`, \`rollups.shortfallYears\`, and
  \`rollups.extremes.minLiquidNetWorth\`. (6) Select the main plan again with
  \`projectionlab_select_plan\`, then offer to keep the clone, apply the change
  to the main plan, or \`projectionlab_delete_plan\` the scratch clone;
  deletion refuses the plan open on the page.
- **ACA income target.** In years with an ACA income target, read
  \`subsidies.acaMagi\` and \`subsidies.acaSubsidies\` again after any change
  that can move taxable income, including an account balance or cost basis.
- **Early-Retirement ACA-to-Medicare Bridge Playbook.** Run
  \`projectionlab_audit_plan\`; inspect \`subsidies.acaMagi\` and
  \`subsidies.acaSubsidies\` in pre-65 years; compare
  \`taxStrategy.acaCeiling: true\` with aggressively filling the 12%/22% Roth
  conversion bracket while watching the 2-year-lookback
  \`filerVariables.total.irmaaMagi\` starting at age 63.
- **Survivor / Single-Filer Tax Compression Playbook.** For couples, suggest cloning the
  plan to test an earlier first-spouse life expectancy, then check how
  single-filer brackets, lower IRMAA cliffs, and reduced Social Security
  affect the surviving spouse's taxes and drawdown.

## ProjectionLab help articles

ProjectionLab's own pages, linked for the user and summarized here for a model
with no web access. Group headings name the plan section or Current Finances
area a page writes to, and the bracketed tag names the fields in it that the
page sets. Pages that set nothing the data model records are listed under
"Other pages" rather than guessed into a section. Link the page for the user
when a how-to question needs the app's own steps. The summaries are ours, not
ProjectionLab's wording.

### Current Finances: household, accounts, debts, balances [currentFinances, accounts, accountHistory]

- **Add someone to your household** [household]
  https://projectionlab.com/help/add-someone-to-your-household - a partner, a
  child, or someone else you support, with their costs and accounts.
- **Add an account** [accounts: balance, costBasis]
  https://projectionlab.com/help/add-an-account - the bank, investment, and
  retirement accounts you already hold; what you add later is a Flow.
- **Update your current balances** [accounts: balance]
  https://projectionlab.com/help/update-account-balances - today's account,
  property, and debt values together on Net Worth.
- **Add or edit past balances** [accountHistory]
  https://projectionlab.com/help/add-or-correct-past-balances - a balance dated
  before today, which leaves today's balance as it is.
- **Import or export balance history** [accountHistory]
  https://projectionlab.com/help/import-or-export-balance-history - past
  balances in from a spreadsheet, or the history out as CSV.
- **Keep balances updated with plugins** [settings: plugins; Current Finances balances]
  https://projectionlab.com/help/plugins - ProjectionLab does not link to banks;
  plugins (Lunch Money, YNAB, Monarch, or your own code) write balances into
  Current Finances through the Plugin API, which has to be enabled in account
  settings. This server uses that same API.
- **Change the type of an account or plan item** [accounts: type, subtype]
  https://projectionlab.com/help/change-the-type-of-an-account-or-plan-item -
  retype an account, asset, debt, income, or expense and keep its history.
- **Add a loan or other debt** [accounts: kind debt]
  https://projectionlab.com/help/add-a-loan-or-other-debt - a mortgage, student
  loan, credit card, or line of credit you owe today.
- **Plan student loan payments and forgiveness** [accounts: kind debt]
  https://projectionlab.com/help/student-loans - when payments begin, an earlier
  payoff, and a forgiveness date.
- **Add property or another asset you already own** [accounts: kind real-asset]
  https://projectionlab.com/help/add-property-or-an-asset-you-own - a home,
  rental, or vehicle at its full value today, with its loan entered separately.
- **Choose when you can use each account** [accounts: withdraw, withdrawAge, liquidity]
  https://projectionlab.com/help/when-you-can-use-each-account - when an account
  becomes available to draw on, and which available account comes first.
- **Why is there an early withdrawal penalty?** [accounts: EWAge, hasEWPenalty, EWPenaltyRate]
  https://projectionlab.com/help/early-withdrawal-penalty - the account being
  used before its qualified age and the settings behind the penalty.
- **Plan RMDs and other required withdrawals** [accounts: rmdType]
  https://projectionlab.com/help/plan-required-withdrawals - each account's
  required-withdrawal regime and the taxable income it adds.
- **Add an Inherited IRA** [accounts: rmdType]
  https://projectionlab.com/help/plan-with-an-inherited-ira - the inherited
  account type that drives its required distributions.
- **Set account growth, dividends, and fees** [accounts: investmentGrowthType, dividendType, yearlyFee]
  https://projectionlab.com/help/set-account-growth-dividends-and-fees - a
  custom rate covers the account's stock share; its bond share follows the
  plan's bond rates unless the account sets its own. Without an account bond
  setting, plan Bond Placement can fill it with bonds first and make its growth
  setting ineffective. projectionlab_update_plan_event notes this on a growth
  change.
- **Schedule a manual Roth conversion** [accounts: the event's rothConversions]
  https://projectionlab.com/help/schedule-a-manual-roth-conversion - set
  conversion amounts and years on one retirement account instead of following a
  tax target.

### Plan income events [income]

- **Add income to your plan** [income]
  https://projectionlab.com/help/add-income-to-your-plan - salary, hourly pay,
  bonus, side income, and one-time money, with raises and part-time cutbacks.
- **Add retirement contributions** [income]
  https://projectionlab.com/help/retirement-contributions - a contribution hangs
  off the salary that funds it, along with the employer match.
- **Add Social Security and other government benefits** [income: estimateIncome, primaryInsuranceAmount, expectedPercent]
  https://projectionlab.com/help/social-security - estimate the benefit from
  earnings history or enter a known figure, and compare claiming ages.
- **Add pension or annuity income** [income]
  https://projectionlab.com/help/add-pension-or-annuity-income - payments you
  already know, a pension estimated from salary, and survivor payments.
- **Model self-employment income** [income]
  https://projectionlab.com/help/model-self-employment-income - Side Hustle
  income entered as business profit before personal tax.
- **Model RSU grants and vesting** [income]
  https://projectionlab.com/help/rsu-grants - the value that vests each year,
  the tax on it, and what is left to save or spend.

### Plan expense events [expenses]

- **Add expenses to your plan** [expenses: spendingType, healthcareType, taxDeductible, fundWithAccounts]
  https://projectionlab.com/help/adding-expenses-to-your-plan - everyday and
  later spending, essential versus discretionary, and which account pays.
- **Plan for ACA Marketplace coverage** [expenses: healthcareType aca, benchmarkAmount, advanceCreditPercent, householdSize]
  https://projectionlab.com/help/plan-for-aca-marketplace-coverage - the full
  premium, the Premium Tax Credit, and the coverage years. The expense amount
  is the full premium; benchmarkAmount is the monthly second-lowest-cost Silver
  premium behind the credit, and without it ProjectionLab models no credit.
  advanceCreditPercent (0-100, default 100) is the share paid in advance;
  householdSize defaults to the plan's household. Read yearly values from
  projectionlab_get_projection (subsidies.acaSubsidies, subsidies.acaMagi,
  taxableIncome.acaPremiumTaxCredit).
- **Plan for Medicare costs** [expenses: healthcareType]
  https://projectionlab.com/help/medicare-costs - the Medicare expense each
  adult carries from 65, with coverage and premium choices.
- **Plan charitable giving during your lifetime** [expenses]
  https://projectionlab.com/help/plan-charitable-giving-during-your-lifetime -
  gifts entered as expenses; giving from the estate is a separate setting.
- **Set up Flexible Spending** [expenses: spendingType; variables: flexSpending]
  https://projectionlab.com/help/flex-spending - spending rules keyed to how the
  portfolio sits against its previous high, scoped to all spending or to
  discretionary spending only. Each rule is a point { x, y } in
  variables.flexSpending.points: x is the market change from the all-time
  high and y the spending change, both signed percentage points, so "down
  20%, decrease 30%" is { "x": -20, "y": -30 }. The rules apply in the
  projection and in every Chance of Success trial; Step (interpolation
  "none") applies a rule once its threshold is met, Linear interpolates.

### Plan priorities (Flows) [priorities]

- **Plan your savings with Flows** [priorities: desiredContribution, amount, accountId]
  https://projectionlab.com/help/plan-your-savings-with-flows - Fund with Income
  flows are funded in the order you set within each section; an Always Fund flow
  runs ahead of them all and can use other eligible accounts when income falls
  short. An unlimited Maximize Contribution flow takes everything left at its
  position, so it normally goes last.
- **Build a cash reserve or emergency fund** [priorities]
  https://projectionlab.com/help/build-a-cash-reserve-or-emergency-fund - a flow
  that builds an account to a target balance and tops it back up.
- **Plan extra debt payments** [priorities]
  https://projectionlab.com/help/extra-debt-payments - a flow that pays a debt
  beyond its required payment.
- **Plan a Backdoor Roth IRA contribution** [priorities]
  https://projectionlab.com/help/backdoor-roth - the yearly-contribution-limit
  choice on a Roth IRA flow, which lifts the direct income restriction.
- **Plan a Mega Backdoor Roth contribution** [priorities]
  https://projectionlab.com/help/model-mega-backdoor-roth - a Roth workplace
  flow with the Mega Backdoor contribution type and the salary it comes from.

### Plan assets and real property [assets]

- **Plan a home or property purchase** [assets: start, downPayment, interestRate, monthlyPayment]
  https://projectionlab.com/help/plan-a-home-or-property-purchase - when and how
  to buy, with the tax, insurance, and maintenance the property starts with.
- **Plan a property sale** [assets]
  https://projectionlab.com/help/plan-a-property-sale - the sale date, selling
  costs, and where the proceeds go.
- **Model a rental property** [assets: generateIncome, maintenanceRate, insuranceRate, monthlyHOA, taxRate]
  https://projectionlab.com/help/rental-property - the rent it brings in, what
  it costs to own, and a future sale.
- **Plan recurring purchases and replacements** [assets: repeat]
  https://projectionlab.com/help/recurring-purchases - the same asset bought
  again on a cadence.

### Plan milestones [milestones]

- **Use milestones to time changes in your plan** [milestones: criteria]
  https://projectionlab.com/help/manage-milestones - lifecycle markers triggered
  by age, date, year, or balance; other events anchor their start and end to
  them. Retirement and Life Expectancy cannot be deleted. An event timed to a
  life expectancy stores people, not a milestone id: { "type":
  "lifeExpectancy", "personId" } or { "type": "lastLifeExpectancy",
  "personIds": [a, b] } with two different household person ids in ascending
  order. A milestone's criteria are addressable by index, criteria.0.value
  or criteria[0].value.
- **Use Life Map to see your plan's milestones** [milestones; the timeline is app only]
  https://projectionlab.com/help/use-life-map - the milestones on one timeline,
  with how long each chapter of the plan runs.

### Plan settings: variables [variables]

- **Set growth and inflation rates** [variables: assumptionsMode, inflation, investmentReturn, dividendRate, bondInvestmentReturn, bondDividendRate]
  https://projectionlab.com/help/set-growth-and-inflation-rates - steady rates, a
  backtested sequence of good and bad years, or custom curves.
- **Reinvest dividends or spend them, and set your bond mix** [variables: dividendSettings, bondSettings]
  https://projectionlab.com/help/dividends-and-bonds - whether dividends stay
  invested or pay into cash flow, the bond percentage over time that the plan
  rebalances to each year, and which accounts hold bonds first. An account with
  its own bond setting keeps it.
- **Change an amount over time** [income, expenses, assets: yearlyChange]
  https://projectionlab.com/help/change-an-amount-over-time - one steady rate for
  a salary or cost, or a different pattern at each life stage.
- **Choose how to enter future amounts** [income, expenses: amount]
  https://projectionlab.com/help/future-amounts - whether an amount starting in a
  later year means today's money, the money actually paid then, or money grown
  from today.
- **Set a Surplus Strategy for leftover income** [variables: cashFlowDefault]
  https://projectionlab.com/help/leftover-income - Save Anything Left Over adds
  the remainder to cash; Spend Anything Left Over makes it discretionary
  spending.
- **Set up taxes for your plan** [variables: filingStatus, estimateTaxes; currentFinances: location]
  https://projectionlab.com/help/set-your-tax-assumptions - location, filing
  status, and the tax assumptions the plan estimates with.
- **Use a custom tax model** [variables: estimateTaxes]
  https://projectionlab.com/help/use-a-custom-tax-model - replace the built-in
  estimate with your own rates where it does not cover the location, or to test
  another tax system.
- **Set up a Tax Strategy** [variables: taxStrategy]
  https://projectionlab.com/help/set-up-a-tax-strategy - conversions,
  withdrawals, and sales working toward one limit, such as a bracket, a Medicare
  surcharge cliff, or a subsidy, with guardrails.
- **Compare tax strategies** [variables: taxStrategy.type compare]
  https://projectionlab.com/help/compare-tax-strategies - ready-made strategies
  side by side across taxes, withdrawals, and end-of-plan results.
- **Plan Roth conversions** [variables: rothConversionStrategy, taxStrategy; the search runs in the app]
  https://projectionlab.com/help/roth-conversion - yearly conversions up to a tax
  target you choose, from a ready-made strategy, one you build, or a search.
  The schedule lands in the plan's accounts, which this server can read and
  edit; it cannot run the search.
- **Use Strategy Optimizer to find a tax strategy** [variables: taxStrategy; the search runs in the app]
  https://projectionlab.com/help/use-strategy-optimizer - searches combinations
  of targets, guardrails, and actions against a goal such as lower lifetime tax
  or a larger legacy, then ranks the results.
- **Use Gain Harvesting** [variables: gainHarvestingStrategy.enabled]
  https://projectionlab.com/help/set-up-gain-harvesting - realize gains up to a
  tax target, such as the 0% federal capital gains bracket, and rebuild cost
  basis by buying back.
- **Keep withdrawals under a tax limit with Withdrawal Shielding** [variables: drawdownBlendingStrategy.enabled]
  https://projectionlab.com/help/set-up-withdrawal-shielding - prefer tax-free
  sources when a taxable withdrawal would pass the income limit you set.
- **Choose your withdrawal order** [variables: drawdownOrder]
  https://projectionlab.com/help/withdrawal-order - the order account categories
  cover a shortfall. The chart beside each source and its early-withdrawal
  warning are a view of that order.
- **Set your estate assumptions and heirs** [variables: estate]
  https://projectionlab.com/help/set-estate-assumptions-and-heirs - the taxes and
  costs expected when the estate is settled, and who receives the remainder.

### Plan settings: montecarlo (Chance of Success) [montecarlo]

- **Run Chance of Success** [montecarlo: trials, sampling, mode, trialMetric]
  https://projectionlab.com/help/run-chance-of-success - run the trials, choose
  the market data, and choose how trials are drawn and scored. The Random
  Sequences control there is account-wide, stored in the settings document as
  montecarlo.randomSeed: absent (Automatic) follows the profile, so repeated
  runs of an unchanged plan match; a number is a Custom Seed; false draws New
  Sequences Each Run, so results move between runs with no plan change.
- **Why Chance of Success can differ from your Plan** [montecarlo; results are app only]
  https://projectionlab.com/help/plan-vs-chance-of-success - the Plan tab is one
  fixed path at fixed growth; Chance of Success runs many trials over historical
  or randomized market data. All other tabs follow the Plan tab, not the trial
  outcomes.

### Plan settings: withdrawalStrategy [withdrawalStrategy]

- **Use Textbook Withdrawals** [withdrawalStrategy: strategy, start, income, spendMode]
  https://projectionlab.com/help/textbook-withdrawals - systematic rules such as
  Initial Percentage, Fixed Percentage, Variable Percentage Withdrawal, and
  Guyton-Klinger, starting at a year or milestone. From that start it replaces
  ordinary spending with its own withdrawal expense, while property purchases
  and sales, transfers, and required distributions still run; the plan's
  drawdown order still funds them.

### Application and plan settings [settings]

- **Change when a plan year starts** [settings: plan.alignment]
  https://projectionlab.com/help/change-year-alignment - calendar years, a tax
  year, or a month you choose, for every plan without its own alignment.
- **Set a Main Plan** [settings: plan]
  https://projectionlab.com/help/set-a-main-plan - which plan represents the
  real household and Net Worth, and what changing it moves across plans.

### How the app works the numbers out [app only]

- **How ProjectionLab estimates a year of your plan** [app only]
  https://projectionlab.com/help/how-each-year-is-estimated - the order of
  contributions, withdrawals, and growth inside a year, which is why a balance
  is not balance times return.
- **Explore a year in Tax Analytics** [app only]
  https://projectionlab.com/help/tax-analytics - the income, taxes, deductions,
  and credits behind the plan, with one year open in detail.
- **Why is tax withheld different from tax owed?** [variables: withholding; the figures are app only]
  https://projectionlab.com/help/tax-withheld-vs-tax-owed - withholding paid
  during the year against the tax owed, settled by the next year's refund or
  payment, including after a Roth conversion.
- **Why did my Medicare premium change?** [variables: taxStrategy.irmaaCeiling; the surcharge is computed in the app]
  https://projectionlab.com/help/medicare-premium-change - the IRMAA surcharge on
  Parts B and D, set by the income of the year two years earlier and charged in
  tiers, so crossing a cliff by any amount costs the whole surcharge. Where the
  user is already on Medicare at plan start, ProjectionLab estimates that
  lookback income for the first two plan years.
- **Why did my ACA subsidy change?** [variables: taxStrategy.acaCeiling; computed in the app]
  https://projectionlab.com/help/aca-subsidy-reconciliation - the Premium Tax
  Credit follows the whole year's household income, so a conversion or a sale
  moves it even when the healthcare expense did not change.
- **What is Net Legacy and how is it calculated?** [variables: estate; the figure is app only]
  https://projectionlab.com/help/net-legacy - what heirs and charities could
  receive at the end of the plan, after tax and the costs of settling the
  estate.

### Other pages [no field the data model records]

- **Transfer money between accounts**
  https://projectionlab.com/help/account-transfers - a Transfer under Plan >
  Flows moves an existing balance between accounts, to a debt, or to Gift or
  External; the data model records no transfer fields.
- **Plan early withdrawals with 72(t)/SEPP**
  https://projectionlab.com/help/plan-72t-sepp-withdrawals - an equal-payment
  schedule on the account's 72(t) settings, which lifts the early-withdrawal
  penalty but not the tax.
- **Create, copy, and switch plans**
  https://projectionlab.com/help/create-new-plan - another saved plan for
  another possibility, what a copy takes, and what every plan shares.
- **Set Custom Starting Conditions for a plan**
  https://projectionlab.com/help/set-custom-starting-conditions-for-a-plan - one
  plan keeps its own starting accounts and balances instead of the latest Net
  Worth.
- **Use a Fixed Date plan and track Actual Progress**
  https://projectionlab.com/help/fixed-date-plans - a projection frozen at one
  date and its starting finances, compared with the balances actually recorded.
- **Choose what your plan metrics include**
  https://projectionlab.com/help/choose-what-your-plan-metrics-include - what
  counts as Spending, Effective Tax Rate, Liquid Net Worth, and Net Legacy.
`;

export function registerKnowledgeResource(server: McpServer) {
  server.registerResource(
    "knowledge",
    "projectionlab://knowledge",
    {
      title: "ProjectionLab & FIRE Knowledge",
      description:
        "Curated reference: ProjectionLab data model, FIRE/decumulation concepts, " +
        "retirement tax concepts without yearly figures, an analysis checklist, and an " +
        "index of ProjectionLab help articles. Concepts to guide plan changes; " +
        "ProjectionLab's computed results are the authority, and it recommends no investments.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [{ uri: uri.href, text: KNOWLEDGE, mimeType: "text/markdown" }],
    }),
  );
}
