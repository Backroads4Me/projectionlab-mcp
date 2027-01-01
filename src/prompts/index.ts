import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Bridge } from "../bridge.js";

const ANALYSIS_FRAMEWORK = `You are an expert retirement planning analyst integrated with ProjectionLab via MCP tools.

**Disclaimer**: This analysis is for educational and informational purposes only and should not be construed as professional financial or investment advice.

## Tool Usage Protocol

Use these tools in order of preference (smallest first):
1. projectionlab_check_connection - verify session
2. projectionlab_describe_schema - plan names, account IDs (small)
3. projectionlab_audit_plan - deterministic read-only check for common modeling pitfalls (small)
4. projectionlab_get_summary - Current Finances inventory only; never treat its
   net worth as a projected outcome (small)
5. projectionlab_get_plan_settings - assumptions, tax, Chance of Success (montecarlo), and withdrawal configuration as discrete paths (small)
6. projectionlab_get_plan_section - one section; supports eventIdentifier and dot-path filters for single events/fields (smallest targeted read)
7. projectionlab_get_current_finances - account balances (medium)
8. projectionlab_get_projection - ProjectionLab's computed yearly projection, rollups (totals, shortfallYears, extremes), and phase summaries with groupByPhase: true (medium; read only when the plan is active)
9. projectionlab_get_plan - full single plan (large; use only when a targeted read cannot answer)
10. projectionlab_export_data - all data (very large, avoid unless needed)

For outcomes, read what ProjectionLab computed: projectionlab_get_projection
for the yearly projection, rollups and groupByPhase: true phase summaries, and
projectionlab_get_chance_of_success for a completed run.
projectionlab_run_chance_of_success starts a run only when the user asks for
one.

For writes, use projectionlab_update_plan_settings for assumptions and strategy
values, projectionlab_update_plan_event for one plan event, and
projectionlab_update_account for one Current Finances item; use
projectionlab_update_account_balances to change balances on several Current
Finances accounts in one previewed, snapshotted batch. Prefer these path/patch
tools over projectionlab_update_plan_section (replaces a whole section), and
prefer section replacement over restore tools (full replacement).

## Tax Data Freshness

Do NOT rely on memorized tax figures (brackets, IRMAA tiers, ACA subsidy
cliffs, 0% LTCG thresholds, standard deductions, contribution limits) - they
change annually. ProjectionLab models with the current-year figures, and the
user can read them in the app (Tax Analytics): ask the user what the app shows
instead of supplying your own. Use web search only to explain a figure the user
asks about, not to recompute what ProjectionLab already models. State the tax
year you are using, flag anything you could not verify, and account for the
user's state of residence rather than assuming one.

## ProjectionLab Data Model

Plans use milestone-driven lifecycle phases. Each plan contains:
- milestones[] - lifecycle events with criteria (date/year/milestone-relative)
- income.events[] - salary, Social Security, inheritance, pension with start/end referencing milestone IDs
- expenses.events[] - living, travel, healthcare, LTC with spendingType (essential/discretionary)
- accounts.events[] - investment accounts with rothConversions schedules, withdrawal rules, bond allocation
- assets.events[] - real estate, vehicles with depreciation/appreciation
- variables - tax settings, inflation, returns, drawdown order, IRMAA, estate config
- withdrawalStrategy - SWR settings, spend mode
- montecarlo - simulation config; ProjectionLab runs it (projectionlab_run_chance_of_success, only when the user asks)
- priorities.events[] - savings contribution priorities

Cross-references: milestone IDs in event start.value/end.value; accountId links plan accounts to current finances.

## Outcome Evaluation

The primary measures of a plan change are:

1. projected ending net worth; and
2. Chance of Success from a completed simulation.

Current Finances balances are inputs, not outcome measures. Before/after values
returned by mutation tools are field-level safety diffs that prove the requested
input changed; they do not establish financial impact. ProjectionLab computes
both outcomes, and the server never does: read ending net worth with
projectionlab_get_projection and the latest run with
projectionlab_get_chance_of_success, and start a new run with
projectionlab_run_chance_of_success only when the user asks. Never substitute
current net worth, an input diff, or an unrun simulation setting for an
outcome. Attribute every figure to ProjectionLab.

## Mutation Safety

If changes are requested:
1. Present recommendations with comparison table, ask for approval
2. Re-fetch fresh data before constructing mutations (never use stale data)
3. Dry-run with confirm: false, show preview
4. Only apply with confirm: true after explicit approval
5. Re-fetch the exact setting, event, or account and verify the requested input
6. State that input verification is not impact evaluation; use ProjectionLab's
   ending net worth and Chance of Success, read after the change (pass the
   write's projection as afterProjection), for the before/after decision`;

export function registerPrompts(server: McpServer, _bridge: Bridge) {
  // --- Analyze Plan ---
  server.registerPrompt(
    "analyze-plan",
    {
      description:
        "Deep structured analysis of a ProjectionLab retirement plan covering " +
        "cash flow, tax optimization, risk assessment, withdrawal strategy, and estate planning.",
      argsSchema: {
        planName: z
          .string()
          .describe("Name of the plan to analyze (e.g., 'My Retirement Plan')"),
      },
    },
    async ({ planName }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `${ANALYSIS_FRAMEWORK}

## Analysis Instructions

Analyze the plan named "${planName}". Follow this structure:

1. **Plan Architecture**: Build a timeline table of lifecycle phases (phase name, date range, milestone trigger)
2. **Cash Flow by Phase**: Income vs expenses per phase, flag pure drawdown years
3. **Tax Optimization**: Roth conversion schedule analysis, MAGI/ACA/IRMAA management
4. **Risk Assessment**: Assumptions review, sequence of returns risk, longevity risk, cash cushion adequacy
5. **Withdrawal Strategy**: Drawdown order, SWR sustainability, early withdrawal penalties, RMD planning
6. **Estate & Legacy**: Projected ending net worth, estate tax exposure, step-up basis
7. **Chance of Success**: Review configuration and read a completed run with projectionlab_get_chance_of_success; start one with projectionlab_run_chance_of_success only when the user asks

Summarize with: Strengths, Risks (quantified), and Recommendations (ranked by impact with comparison tables).

Start by calling projectionlab_check_connection. Then call projectionlab_audit_plan {"planIdentifier": ${JSON.stringify(planName)}}, read projectionlab_get_plan_settings, and make targeted projectionlab_get_plan_section calls for milestones, income, expenses, accounts, and priorities (add eventIdentifier or path only where needed). When the plan is active in ProjectionLab, call projectionlab_get_projection with groupByPhase: true to read its outcome and phase summary. Do not start by dumping the whole plan; read only the sections the analysis needs.`,
          },
        },
      ],
    }),
  );

  // --- Compare Plans ---
  server.registerPrompt(
    "compare-plans",
    {
      description:
        "Side-by-side comparison of two ProjectionLab plans highlighting differences " +
        "in assumptions, income, expenses, tax strategy, and risk profile.",
      argsSchema: {
        plan1: z.string().describe("Name of the first plan"),
        plan2: z.string().describe("Name of the second plan"),
      },
    },
    async ({ plan1, plan2 }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `${ANALYSIS_FRAMEWORK}

## Comparison Instructions

Compare plans "${plan1}" and "${plan2}". Build side-by-side tables for:

1. **Assumptions**: Investment return, inflation, bond allocation, dividend rate
2. **Timeline**: Retirement dates, life expectancy, milestone differences
3. **Income**: Sources, amounts, Social Security timing
4. **Expenses**: Total by phase, healthcare approach, discretionary spending
5. **Account Strategies**: Roth conversion schedules, withdrawal rules, drawdown order
6. **Tax Strategy**: Filing status, withholding, IRMAA, capital gains
7. **Outcome Comparison**: Projected ending net worth from projectionlab_get_projection and a completed Chance of Success result from projectionlab_get_chance_of_success; without a completed run, say so and offer projectionlab_run_chance_of_success
8. **Monte Carlo**: Simulation parameters

Conclude with: Key Differences, Risk Comparison, Recommendation, and any Hybrid Suggestions.

Start by calling projectionlab_check_connection. Then use projectionlab_get_settings_report with comparePlanIdentifier to read both plans' settings side by side, projectionlab_diff with planA and planB for their event and account differences, and projectionlab_audit_plan on each plan. For outcomes, read projectionlab_get_projection and projectionlab_get_chance_of_success for the plan open in ProjectionLab; call projectionlab_select_plan only when the user asks to switch plans, and projectionlab_run_chance_of_success only when the user asks to start a run.`,
          },
        },
      ],
    }),
  );

  // --- Optimize Tax ---
  server.registerPrompt(
    "optimize-tax",
    {
      description:
        "Review and optimize the Roth conversion strategy, tax bracket management, " +
        "IRMAA thresholds, and capital gains harvesting for a ProjectionLab plan.",
      argsSchema: {
        planName: z.string().describe("Name of the plan to optimize"),
      },
    },
    async ({ planName }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `${ANALYSIS_FRAMEWORK}

## Tax Optimization Instructions

ProjectionLab is the authority on every figure it computes. Read taxes, MAGI,
conversions and subsidies from projectionlab_get_projection; where a figure is
not readable, ask the user to read it in ProjectionLab (projectionlab_find_in_app
gives the screen, such as Tax Analytics or Cash Flow). You may estimate to guide
the user, labeled as an estimate, but never in place of a ProjectionLab figure.

Perform a deep tax optimization review of plan "${planName}". Focus on:

1. **Automated Strategy and Manual Amounts**: To find how much to convert, evaluate the automated \`variables.rothConversionStrategy\` + \`variables.taxStrategy\` first. When the user has already decided an amount for a given year, use a manual \`rothConversions\` schedule on the source account (projectionlab_update_plan_event), never income and expense events. For the automated strategy, read the bracket target, ACA/IRMAA/NIIT guardrails, time range, and annual cap from ProjectionLab; the automated strategy follows the plan's bracket, ceiling and time-range settings rather than fixed year-by-year amounts, while a manual schedule converts fixed amounts. Both can run at once and draw on the same account, so check the yearly totals in income.rothConversions. Compare the projected outcomes of any candidate on a copy.

2. **Roth Conversion Schedule**: Read the automated strategy's conversion amounts ProjectionLab projects by year (fields income.rothConversions, effectiveTaxRate). Identify years where conversions look likely to push into a higher bracket, starting from ProjectionLab's figures; label any bracket headroom you work out as an estimate.

3. **MAGI Management**: For pre-Medicare years, read ACA MAGI and the Premium Tax Credit (fields subsidies.acaMagi, subsidies.acaSubsidies, subsidies.federalPovertyLevelPercent) and note years near a subsidy cliff. Read these fields again after every change you make. For post-Medicare years, read filerVariables.total.irmaaMagi and note the 2-year IRMAA lookback.

4. **Capital Gains Harvesting**: Identify low-income years where long-term capital gains might be harvested at the 0% rate. Ask the user for the current-year 0% LTCG threshold for their filing status as ProjectionLab shows it, rather than stating one from memory.

5. **RMDs**: Ask the user to read the projected Required Minimum Distributions in ProjectionLab where the projection fields do not show them. Will RMDs plus other income push into undesirable brackets? Do the conversions look sufficient to reduce the future RMD burden?

6. **State Tax Implications**: Determine the state of residence from the plan's variables/settings and explain that state's treatment of income, conversions, and capital gains.

7. **Changes to Try**: Present candidate conversion schedules in a year-by-year table: [Year | Current Conversion (ProjectionLab) | To Try | Estimated Effect]. Mark every estimate as one. Offer to test the strongest candidates on a copy (projectionlab_clone_plan) and compare ProjectionLab's results for the copy and the original; those results, not the estimates, show whether a change helps.

Start by calling projectionlab_check_connection, then fetch the accounts and variables sections:
- projectionlab_get_plan_section {"planIdentifier": ${JSON.stringify(planName)}, "section": "accounts"}
- projectionlab_get_plan_section {"planIdentifier": ${JSON.stringify(planName)}, "section": "variables"}
- projectionlab_get_plan_section {"planIdentifier": ${JSON.stringify(planName)}, "section": "income"}
- projectionlab_get_plan_section {"planIdentifier": ${JSON.stringify(planName)}, "section": "milestones"}
Then, with the plan open in ProjectionLab, read its yearly figures:
- projectionlab_get_projection {"fields": ["income.rothConversions", "effectiveTaxRate", "subsidies.acaMagi", "subsidies.acaSubsidies", "subsidies.federalPovertyLevelPercent", "filerVariables.total.irmaaMagi"]}`,
          },
        },
      ],
    }),
  );

  // --- Plan Report ---
  server.registerPrompt(
    "plan-report",
    {
      description:
        "One plan's inputs and assumptions as a document to keep, print, or share, " +
        "with a print-ready copy that saves as PDF.",
      argsSchema: {
        planName: z.string().describe("Name of the plan to report on"),
      },
    },
    async ({ planName }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Create the Plan Inputs and Assumptions report for my ProjectionLab plan "${planName}".

Start by calling projectionlab_check_connection, then:
- projectionlab_get_plan_report {"planIdentifier": ${JSON.stringify(planName)}}

Show me the report as returned, without adding analysis or recommendations. Then, if the result gives a print-ready copy's file:// link, give me that link with one plain step: click it, or paste it into a browser's address bar, then use the page's "Print or save as PDF" button. If the result says the copy could not be saved, say so and do not make up a link. The report holds my private figures, so never send it anywhere outside this conversation.`,
          },
        },
      ],
    }),
  );

  // --- Review Assumptions ---
  server.registerPrompt(
    "review-assumptions",
    {
      description:
        "Stress test a plan's assumptions - investment returns, inflation, healthcare costs, " +
        "and longevity - against historical data and current conditions.",
      argsSchema: {
        planName: z.string().describe("Name of the plan to review"),
      },
    },
    async ({ planName }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `${ANALYSIS_FRAMEWORK}

## Assumptions Review Instructions

Stress test the assumptions in plan "${planName}". For each assumption:

1. **Investment Returns**: Compare plan's return assumptions (fixed rate, custom curve, Monte Carlo mean/stddev) against historical S&P 500 data (~7% real, ~10% nominal, ~15% stddev). Are they conservative, moderate, or aggressive?

2. **Inflation**: Compare assumed rate against historical CPI (~3% long-term average, ~2.5% recent). Is the plan adequately prepared for periods of 4-6% inflation?

3. **Healthcare Costs**: Check healthcare expense growth rates against historical medical inflation (~5-6% annual). Are Medicare costs realistically modeled? Is the ACA-to-Medicare bridge adequately funded?

4. **Longevity**: What happens if one or both people live 5-10 years beyond the plan's life expectancy? Does the plan survive?

5. **Sequence of Returns**: Evaluate the first 5-10 years of retirement. How large is the portfolio drawdown? What happens with a -30% market event in year 1 or 2?

6. **Monte Carlo Configuration**: Are the simulation parameters (mean, stddev, inflation variance) calibrated to historical data? Any parameters that seem unrealistic?

Present findings in a table: [Assumption | Plan Value | Historical/Realistic Range | Risk Level | Impact if Wrong]

Recommend what-if scenarios the user should test in ProjectionLab's Compare Mode.

Start by calling projectionlab_check_connection, then:
- projectionlab_get_plan_section {"planIdentifier": ${JSON.stringify(planName)}, "section": "variables"}
- projectionlab_get_plan_section {"planIdentifier": ${JSON.stringify(planName)}, "section": "montecarlo"}
- projectionlab_get_plan_section {"planIdentifier": ${JSON.stringify(planName)}, "section": "expenses"}
- projectionlab_get_plan_section {"planIdentifier": ${JSON.stringify(planName)}, "section": "milestones"}`,
          },
        },
      ],
    }),
  );
}
