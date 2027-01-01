/**
 * Where things are in the ProjectionLab 5.0.0 web app: each screen's name,
 * how to reach it, its route, what it holds, and which plan data it shows.
 * Served as `projectionlab://app-map` and searched by
 * `projectionlab_find_in_app`.
 *
 * Evidence tags: `observed` means the click path was followed in the
 * signed-in app; `bundle` means it comes from the app's shipped web build
 * (its router table, navigation drawer and page chunks) and was not followed
 * in the app. What a screen holds draws on both.
 */
import { UI_LABELS_V5 } from "./dataModel.js";

export const APP_MAP_PROJECTIONLAB_VERSION = "5.0.1";

export type AppMapEvidence = "bundle" | "observed";

export type AppMapArea =
  | "Overview"
  | "Plan"
  | "Results"
  | "Optimize"
  | "Plan Settings"
  | "Account";

export interface AppScreen {
  /** Stable key for the screen. */
  id: string;
  /**
   * The screen's name as this server writes locations, e.g. "Plan Settings >
   * Tax". `UI_LABELS_V5` locations start with a screen's name or one of its
   * `locationNames`.
   */
  name: string;
  area: AppMapArea;
  /** How to reach it, starting from the left sidebar or the profile menu. */
  clickPath: string;
  /** The URL path, when the screen has its own route. */
  route?: string;
  /** What the screen shows or edits, in the app's own words. */
  holds: string;
  /** Plan sections (`projectionlab_get_plan_section`) or export areas it edits. */
  data?: readonly string[];
  /** ProjectionLab help articles about it. */
  help?: readonly string[];
  /** Other names people use for it, including ProjectionLab 4 names. */
  aliases?: readonly string[];
  /** Further location heads in `UI_LABELS_V5` that point at this screen. */
  locationNames?: readonly string[];
  evidence: AppMapEvidence;
}

const HELP = "https://projectionlab.com/help/";

export const APP_SCREENS: readonly AppScreen[] = [
  {
    id: "home",
    name: "Home",
    area: "Overview",
    clickPath: "Sidebar > Home",
    route: "/home",
    holds:
      "Summary cards: Net Worth, Investable Assets, Cash Flow, Chance of Success, Taxes, " +
      "Tax Strategy, Estate, Household, Milestones and Plan, each linking to its screen. " +
      "The app's / and /dashboard addresses open this screen.",
    aliases: ["Dashboard"],
    evidence: "observed",
  },
  {
    id: "net-worth",
    name: "Net Worth",
    area: "Overview",
    clickPath: "Sidebar > Net Worth",
    route: "/net-worth/:entityId?",
    holds:
      "Today's accounts, real assets and debts (mortgages, loans and credit cards) in a " +
      "rail with search, and Update values. Opening an item shows a panel with the tabs " +
      "Details, Plan, History and Settings. The top bar has Milestones, Display Options, " +
      "History and Events.",
    data: ["currentFinances.accounts"],
    help: [
      `${HELP}plugins`,
      `${HELP}update-account-balances`,
      `${HELP}add-an-account`,
      `${HELP}add-property-or-an-asset-you-own`,
      `${HELP}add-a-loan-or-other-debt`,
      `${HELP}when-you-can-use-each-account`,
      `${HELP}early-withdrawal-penalty`,
    ],
    aliases: ["Current Finances", "Today", "Debts", "Unsecured Debts", "Balance Sheet", "accounts"],
    locationNames: ["Net Worth > account or asset"],
    evidence: "observed",
  },
  {
    id: "net-worth-history",
    name: "Net Worth > History",
    area: "Overview",
    clickPath: "Sidebar > Net Worth, then History in the top bar",
    route: "/net-worth/history",
    holds:
      "Past balances by account and date, with add, import, export and clear. The Net " +
      "Worth chart plots them as Actual Progress.",
    data: ["accountHistory"],
    help: [
      `${HELP}add-or-correct-past-balances`,
      `${HELP}import-or-export-balance-history`,
    ],
    aliases: ["Progress", "Actual Progress", "past balances", "account history"],
    evidence: "observed",
  },
  {
    id: "household",
    name: "Household",
    area: "Account",
    clickPath: "Profile menu (avatar, top right) > Household",
    route: "/household",
    holds: "The people in the plan: first name, birth year and life expectancy, for you and a partner.",
    data: ["currentFinances.household"],
    help: [`${HELP}add-someone-to-your-household`],
    aliases: ["About You", "partner", "spouse", "birth year", "life expectancy"],
    locationNames: ["Profile menu > Household"],
    evidence: "observed",
  },
  {
    id: "plan-overview",
    name: "Plan overview",
    area: "Plan",
    clickPath: "Sidebar > Plan > Overview",
    route: "/plan/overview",
    holds:
      "The plan's chart and yearly summary, with tabs for Accounts, Income, Expenses, Real " +
      "Assets and Flows below it. Its drawers are Textbook Withdrawals, Effective Tax Rate, " +
      "Liquidity, Spending, Estate Settings, Plan Notes, Rates and Tax Strategy (Optimize, " +
      "Compare or Target, Tax Bracket, Capital Gains Bracket, Avoid NIIT, Avoid IRMAA " +
      "Surcharges, Preserve ACA Subsidies, Time Range).",
    data: ["variables", "withdrawalStrategy"],
    help: [
      `${HELP}textbook-withdrawals`,
      `${HELP}medicare-premium-change`,
      `${HELP}set-up-a-tax-strategy`,
      `${HELP}compare-tax-strategies`,
      `${HELP}set-up-gain-harvesting`,
      `${HELP}set-up-withdrawal-shielding`,
      `${HELP}withdrawal-order`,
    ],
    aliases: [
      "plan chart",
      "Estate Settings",
      "Tax Strategy",
      "Textbook Withdrawals",
      "Plan Notes",
    ],
    evidence: "observed",
  },
  {
    id: "plan-accounts",
    name: "Plan > Accounts",
    area: "Plan",
    clickPath: "Sidebar > Plan > Overview, then the Accounts tab below the chart, then an account",
    holds:
      "An account as this plan treats it, in a panel with the tabs Details, Plan, History " +
      "and Settings. The Plan tab covers Growth, Bonds, Fees, Withdrawals, RMDs and Roth " +
      "conversions; Settings covers early-withdrawal rules. The same panel opens from Net Worth.",
    data: ["accounts"],
    help: [
      `${HELP}roth-conversion`,
      `${HELP}schedule-a-manual-roth-conversion`,
      `${HELP}set-account-growth-dividends-and-fees`,
      `${HELP}dividends-and-bonds`,
      `${HELP}plan-required-withdrawals`,
      `${HELP}plan-with-an-inherited-ira`,
    ],
    aliases: ["plan accounts", "account overrides", "growth rate", "Roth conversions", "RMD"],
    evidence: "observed",
  },
  {
    id: "plan-milestones",
    name: "Plan > Milestones",
    area: "Plan",
    clickPath: "Sidebar > Plan > Milestones",
    route: "/plan/milestones",
    holds:
      "Milestones such as retirement and life expectancy, with the criteria that trigger them. Add milestone > " +
      "Move has a Relocation setting that changes the tax country and state from that year on. Start a Chapter on " +
      "a milestone names a section of the Life Map.",
    data: ["milestones"],
    help: [`${HELP}manage-milestones`, `${HELP}use-life-map`],
    aliases: ["retirement age", "life events", "Move", "relocation", "change state", "tax residence", "Start a Chapter", "chapter"],
    evidence: "observed",
  },
  {
    id: "plan-income",
    name: "Plan > Income",
    area: "Plan",
    clickPath: "Sidebar > Plan > Income",
    route: "/plan/income",
    holds: "Income events: salary, Social Security, pensions and other income, with Change Over Time.",
    data: ["income"],
    help: [
      `${HELP}add-income-to-your-plan`,
      `${HELP}retirement-contributions`,
      `${HELP}social-security`,
      `${HELP}add-pension-or-annuity-income`,
      `${HELP}model-self-employment-income`,
      `${HELP}rsu-grants`,
    ],
    aliases: ["salary", "Social Security", "pension"],
    locationNames: ["Plan > income event"],
    evidence: "observed",
  },
  {
    id: "plan-expenses",
    name: "Plan > Expenses",
    area: "Plan",
    clickPath: "Sidebar > Plan > Expenses",
    route: "/plan/expenses",
    holds: "Expense events, with Pay From, Flexibility, Change Over Time and More Options.",
    data: ["expenses"],
    help: [
      `${HELP}adding-expenses-to-your-plan`,
      `${HELP}plan-for-aca-marketplace-coverage`,
      `${HELP}medicare-costs`,
      `${HELP}plan-charitable-giving-during-your-lifetime`,
      `${HELP}flex-spending`,
      `${HELP}change-an-amount-over-time`,
      `${HELP}future-amounts`,
    ],
    aliases: ["spending", "healthcare", "Medicare"],
    locationNames: ["Plan > expense event"],
    evidence: "observed",
  },
  {
    id: "plan-real-assets",
    name: "Plan > Real Assets",
    area: "Plan",
    clickPath: "Sidebar > Plan > Real Assets",
    route: "/plan/real-assets",
    holds:
      "Homes, vehicles and other real assets in this plan: Purchase, Financing, Usage, " +
      "Taxes, Expenses, Sale and Recurrence.",
    data: ["assets"],
    help: [
      `${HELP}plan-a-home-or-property-purchase`,
      `${HELP}plan-a-property-sale`,
      `${HELP}rental-property`,
      `${HELP}recurring-purchases`,
    ],
    aliases: ["home", "house", "mortgage", "vehicle", "rental property"],
    locationNames: ["Plan > real asset"],
    evidence: "observed",
  },
  {
    id: "plan-flows",
    name: "Plan > Flows",
    area: "Plan",
    clickPath: "Sidebar > Plan > Flows",
    route: "/plan/flows",
    holds:
      "Where surplus income goes: savings goals, contributions, extra debt payments and " +
      "transfers, in order, with Always Fund goals paid first.",
    data: ["priorities"],
    help: [
      `${HELP}plan-your-savings-with-flows`,
      `${HELP}build-a-cash-reserve-or-emergency-fund`,
      `${HELP}extra-debt-payments`,
      `${HELP}backdoor-roth`,
      `${HELP}model-mega-backdoor-roth`,
      `${HELP}account-transfers`,
    ],
    aliases: ["Priorities", "cash flow priorities", "contributions", "Always Fund"],
    evidence: "observed",
  },
  {
    id: "plan-compare",
    name: "Plan > Compare",
    area: "Plan",
    clickPath: "Sidebar > Plan > Compare (opens a menu; no screen of its own)",
    holds:
      "What If, which tries temporary changes and keeps them only when you choose, and one " +
      "entry per other plan to compare the current plan against it.",
    aliases: ["What If", "compare plans"],
    evidence: "observed",
  },
  {
    id: "all-plans",
    name: "All Plans",
    area: "Plan",
    clickPath: "Not seen in the app; the plan switcher sits at the bottom of the sidebar",
    route: "/plans",
    holds: "Every plan, with rename, clone, delete, icon, notes and rearranging.",
    help: [
      `${HELP}create-new-plan`,
      `${HELP}set-a-main-plan`,
      `${HELP}set-custom-starting-conditions-for-a-plan`,
      `${HELP}fixed-date-plans`,
    ],
    aliases: ["plan manager", "switch plan"],
    evidence: "bundle",
  },
  {
    id: "cash-flow",
    name: "Cash Flow",
    area: "Results",
    clickPath: "Sidebar > Cash Flow",
    route: "/cash-flow",
    holds: "A yearly cash flow breakdown chart, computed by the app; it edits nothing.",
    aliases: ["Sankey"],
    evidence: "observed",
  },
  {
    id: "chance-of-success",
    name: "Chance of Success",
    area: "Results",
    clickPath: "Sidebar > Chance of Success",
    route: "/chance-of-success",
    holds:
      "Monte Carlo results and settings in sections (?section=): About, Data Sources, " +
      "Methodology, Metrics, Outcome Categories, Success Rates and More Options. One " +
      "trial opens at /chance-of-success/trial/<n>.",
    data: ["montecarlo"],
    help: [
      `${HELP}plan-vs-chance-of-success`,
      `${HELP}run-chance-of-success`,
      `${HELP}set-account-growth-dividends-and-fees`,
    ],
    aliases: ["Monte Carlo", "success rate", "simulation"],
    evidence: "observed",
  },
  {
    id: "tax-analytics",
    name: "Tax Analytics",
    area: "Results",
    clickPath: "Sidebar > Tax Analytics",
    route: "/tax-analytics",
    holds:
      "Income, deductions, credits and tax by year at the federal, state and local levels, " +
      "with the effective tax rate; computed by the app.",
    help: [`${HELP}tax-analytics`, `${HELP}tax-withheld-vs-tax-owed`],
    aliases: ["taxes", "effective tax rate", "tax brackets"],
    evidence: "observed",
  },
  {
    id: "optimize-tax-strategy",
    name: "Optimize > Tax Strategy",
    area: "Optimize",
    clickPath: "Sidebar > Optimize > Tax Strategy",
    route: "/optimize/tax-strategy",
    holds: "Runs the strategy optimizer, shows the top strategy against the current plan, and applies it.",
    data: ["variables"],
    help: [
      `${HELP}set-up-a-tax-strategy`,
      `${HELP}compare-tax-strategies`,
      `${HELP}use-strategy-optimizer`,
      `${HELP}roth-conversion`,
    ],
    aliases: ["optimizer", "Optimize"],
    evidence: "observed",
  },
  {
    id: "optimize-drawdown",
    name: "Optimize > Drawdown Strategy",
    area: "Optimize",
    clickPath: "Sidebar > Optimize > Drawdown",
    route: "/optimize/drawdown",
    holds: "Drawdown Order, withdrawal shielding and Textbook Withdrawals.",
    data: ["variables", "withdrawalStrategy"],
    help: [
      `${HELP}withdrawal-order`,
      `${HELP}textbook-withdrawals`,
      `${HELP}set-up-withdrawal-shielding`,
    ],
    aliases: ["Drawdown", "Drawdown Order", "withdrawal order", "Textbook Withdrawals"],
    evidence: "observed",
  },
  {
    id: "optimize-flexible-spending",
    name: "Optimize > Flexible Spending",
    area: "Optimize",
    clickPath: "Sidebar > Optimize > Flexible Spending",
    route: "/optimize/flexible-spending",
    holds:
      "Rules that raise or cut spending with market performance against earlier highs, " +
      "applied to all spending or discretionary spending only.",
    data: ["variables"],
    help: [`${HELP}flex-spending`],
    aliases: ["Spending Strategy", "Flex Spending", "guardrails"],
    evidence: "observed",
  },
  {
    id: "optimize-gain-harvesting",
    name: "Optimize > Gain Harvesting",
    area: "Optimize",
    clickPath: "Sidebar > Optimize > Gain Harvesting",
    route: "/optimize/gain-harvesting",
    holds: "Capital gains harvesting up to a bracket target.",
    data: ["variables"],
    help: [`${HELP}set-up-gain-harvesting`],
    aliases: ["Gain Harvesting Strategy", "capital gains"],
    evidence: "observed",
  },
  {
    id: "optimize-roth-conversions",
    name: "Optimize > Roth Conversions",
    area: "Optimize",
    clickPath: "Sidebar > Optimize > Roth Conversions",
    route: "/optimize/roth-conversions",
    holds: "The Roth conversion strategy and the conversions it plans.",
    data: ["variables", "accounts"],
    help: [
      `${HELP}roth-conversion`,
      `${HELP}schedule-a-manual-roth-conversion`,
    ],
    aliases: ["Roth Conversion Strategy", "conversions"],
    evidence: "observed",
  },
  {
    id: "optimize-comparison",
    name: "Optimize > Compare Strategies",
    area: "Optimize",
    clickPath: "Not seen in the app; reached from the tax strategy pages, not the sidebar",
    route: "/optimize/comparison",
    holds: "A heatmap comparing strategies against a reference, with Apply Strategy.",
    help: [`${HELP}compare-tax-strategies`],
    aliases: ["strategy comparison"],
    evidence: "bundle",
  },
  {
    id: "estate",
    name: "Estate",
    area: "Results",
    clickPath: "Sidebar > Estate",
    route: "/estate",
    holds:
      "Gross and net estate, the estate flow to heirs, and its costs. Its assumptions are " +
      "the plan's Estate Settings.",
    data: ["variables"],
    help: [
      `${HELP}set-estate-assumptions-and-heirs`,
      `${HELP}net-legacy`,
    ],
    aliases: ["legacy", "Net Legacy", "heirs", "inheritance"],
    evidence: "observed",
  },
  {
    id: "reports",
    name: "Reports",
    area: "Results",
    clickPath: "Sidebar > Reports",
    route: "/reports",
    holds:
      "A chart and year-by-year table. A view picker offers Explore (choose the metrics " +
      "to show), Tables and Plots; a metrics picker sits beside it.",
    help: [
      `${HELP}choose-what-your-plan-metrics-include`,
      `${HELP}how-each-year-is-estimated`,
    ],
    aliases: ["table", "yearly table", "spreadsheet"],
    evidence: "observed",
  },
  {
    id: "plan-settings-start-date",
    name: "Plan Settings > Start Date",
    area: "Plan Settings",
    clickPath: "Sidebar > Settings > Start Date (shown only for some plans)",
    route: "/plan/settings/start-date",
    holds: "The plan's start date.",
    evidence: "bundle",
  },
  {
    id: "plan-settings-rates",
    name: "Plan Settings > Rates",
    area: "Plan Settings",
    clickPath: "Sidebar > Settings > Rates (also the Rates drawer on the plan overview)",
    route: "/plan/settings/rates",
    holds:
      "Inflation, stock growth and dividend yield, bond growth and yield, and the benefit " +
      "COLA modifier, in Fixed or Historical mode.",
    data: ["variables"],
    aliases: ["inflation", "growth rate", "returns", "assumptions"],
    help: [
      `${HELP}set-growth-and-inflation-rates`,
      `${HELP}change-an-amount-over-time`,
      `${HELP}future-amounts`,
    ],
    evidence: "observed",
  },
  {
    id: "plan-settings-dividends",
    name: "Plan Settings > Dividends",
    area: "Plan Settings",
    clickPath: "Sidebar > Settings > Dividends",
    route: "/plan/settings/dividends",
    holds: "Stock Dividend Composition (qualified and ordinary) and dividend reinvestment.",
    data: ["variables"],
    help: [`${HELP}dividends-and-bonds`],
    evidence: "observed",
  },
  {
    id: "plan-settings-bonds",
    name: "Plan Settings > Bonds",
    area: "Plan Settings",
    clickPath: "Sidebar > Settings > Bonds",
    route: "/plan/settings/bonds",
    holds: "Bond Allocation, Bond Location and Bond Income Composition.",
    data: ["variables"],
    help: [`${HELP}dividends-and-bonds`],
    aliases: ["bond allocation"],
    evidence: "observed",
  },
  {
    id: "plan-settings-tax",
    name: "Plan Settings > Tax",
    area: "Plan Settings",
    clickPath: "Sidebar > Settings > Tax",
    route: "/plan/settings/tax",
    holds:
      "Sections opened with ?section=: Tax Estimation (Estimate for Me, or Custom " +
      "Configuration for unsupported locations, then Country and State), Filing Status, " +
      "Withholding, Assumptions and More Options (the income and capital gains tax " +
      "modifiers). Tax-law switches include SALT Deduction Cap Expiration and Senior " +
      "Bonus Deduction Expiration.",
    data: ["variables"],
    aliases: ["filing status", "withholding", "tax law", "TCJA", "state tax"],
    help: [
      `${HELP}set-your-tax-assumptions`,
      `${HELP}use-a-custom-tax-model`,
      `${HELP}tax-withheld-vs-tax-owed`,
    ],
    evidence: "observed",
  },
  {
    id: "plan-settings-metrics",
    name: "Plan Settings > Metrics",
    area: "Plan Settings",
    clickPath: "Sidebar > Settings > Metrics",
    route: "/plan/settings/metrics",
    holds: "Plan Metrics and Global Metrics shown on the charts.",
    help: [`${HELP}choose-what-your-plan-metrics-include`],
    evidence: "observed",
  },
  {
    id: "plan-settings-other",
    name: "Plan Settings > Other Settings",
    area: "Plan Settings",
    clickPath: "Sidebar > Settings > Other Settings",
    route: "/plan/settings/other",
    holds:
      "Override Year Alignment. By default the plan follows the year alignment in the " +
      "account Settings.",
    help: [`${HELP}change-year-alignment`],
    aliases: ["year alignment", "calendar year"],
    evidence: "observed",
  },
  {
    id: "settings",
    name: "Settings",
    area: "Account",
    clickPath: "Profile menu (avatar, top right) > Settings",
    route: "/settings",
    holds:
      "Account settings: Household, Location, Subscription, Appearance, Authentication, " +
      "Plugins, Data, Early Access, Danger Zone and Other Settings (plans and year " +
      "alignment, display currency and more).",
    help: [`${HELP}set-a-main-plan`, `${HELP}change-year-alignment`],
    aliases: ["Account Settings", "preferences"],
    evidence: "observed",
  },
  {
    id: "settings-plugins",
    name: "Settings > Plugins",
    area: "Account",
    clickPath: "Profile menu > Settings > Plugins",
    route: "/settings/plugins",
    holds: "The Plugin API switch and the Plugin API Key (reveal, copy, regenerate).",
    help: [`${HELP}plugins`],
    aliases: ["Plugin API Key", "API key", "plugins"],
    evidence: "observed",
  },
  {
    id: "settings-data",
    name: "Settings > Data",
    area: "Account",
    clickPath: "Profile menu > Settings > Data",
    route: "/settings/data",
    holds: "Export Data (download a backup) and Restore Data (from a backup file).",
    aliases: ["backup", "export", "import", "restore"],
    evidence: "observed",
  },
  {
    id: "help",
    name: "Help",
    area: "Account",
    clickPath: "Sidebar > Help (at the bottom)",
    route: "/help",
    holds: "Links to the Help Center, support email, community, video tutorials and Financial Terms.",
    aliases: ["support", "documentation"],
    evidence: "observed",
  },
];

/** The names a `UI_LABELS_V5` location can start with, for each screen. */
function locationHeads(screen: AppScreen): string[] {
  return [screen.name, ...(screen.locationNames ?? [])];
}

/**
 * The screen a `UI_LABELS_V5` location belongs to: the one whose name or
 * location name is the longest that starts the location and ends at a
 * segment boundary.
 */
export function screenForLocation(location: string): AppScreen | undefined {
  let best: { screen: AppScreen; length: number } | undefined;
  for (const screen of APP_SCREENS) {
    for (const head of locationHeads(screen)) {
      if (!location.startsWith(head)) continue;
      const next = location.charAt(head.length);
      if (next !== "" && !" ,(>".includes(next)) continue;
      if (!best || head.length > best.length) best = { screen, length: head.length };
    }
  }
  return best?.screen;
}

export interface AppField {
  /** `<scope>.<path>`, as `projectionlab://data-model` names it. */
  path: string;
  label: string;
  location: string;
  screenId?: string;
}

/** Every labelled field, with the screen its location starts at. */
export function appFields(): AppField[] {
  const fields: AppField[] = [];
  for (const [scope, labels] of Object.entries(UI_LABELS_V5)) {
    for (const [path, [label, location]] of Object.entries(labels)) {
      fields.push({
        path: `${scope}.${path}`,
        label,
        location,
        screenId: screenForLocation(location)?.id,
      });
    }
  }
  return fields;
}

const AREA_ORDER: readonly AppMapArea[] = [
  "Overview",
  "Plan",
  "Results",
  "Optimize",
  "Plan Settings",
  "Account",
];

export function renderAppMapMarkdown(): string {
  const fields = appFields();
  const lines: string[] = [
    `# ProjectionLab ${APP_MAP_PROJECTIONLAB_VERSION} App Map`,
    "",
    "Where things are in the ProjectionLab web app, for telling the user where to look " +
      "or click. Use the screen names and click paths as written. The left sidebar's " +
      "groups are Plan, Optimize and Settings (the plan's settings); the profile menu " +
      "(avatar, top right) holds Household, Settings (the account's settings) and Sign out.",
    "",
    "Evidence tags: [observed] means the click path was followed in the signed-in app; " +
      "[bundle] means it comes from the app's shipped web build and was not followed in " +
      "the app. Say so when you give the user a [bundle] path.",
    "",
    "Data names the plan sections (projectionlab_get_plan_section) or export areas the " +
      "screen edits. Screens without data show results the app computes; this server " +
      "reads only the projection (projectionlab_get_projection) and Chance of Success " +
      "(projectionlab_get_chance_of_success) results.",
    "",
  ];
  for (const area of AREA_ORDER) {
    lines.push(`## ${area}`, "");
    for (const screen of APP_SCREENS.filter((s) => s.area === area)) {
      lines.push(`### ${screen.name} [${screen.evidence}]`, "");
      lines.push(`- Reach it: ${screen.clickPath}`);
      if (screen.route) lines.push(`- Route: \`${screen.route}\``);
      lines.push(`- Holds: ${screen.holds}`);
      if (screen.data) lines.push(`- Data: ${screen.data.map((d) => `\`${d}\``).join(", ")}`);
      if (screen.aliases) lines.push(`- Also called: ${screen.aliases.join(", ")}`);
      for (const url of screen.help ?? []) lines.push(`- Help: ${url}`);
      const own = fields.filter((f) => f.screenId === screen.id);
      if (own.length > 0) {
        lines.push("- Fields:");
        for (const f of own) lines.push(`  - "${f.label}" (\`${f.path}\`) under ${f.location}`);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

export interface FindResult {
  query: string;
  projectionLabVersion: string;
  screens: Array<Omit<AppScreen, "locationNames">>;
  fields: AppField[];
  note?: string;
}

const MAX_SCREENS = 8;
const MAX_FIELDS = 15;

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9%]+/)
    .filter((w) => w.length > 0);
}

/** How well `query` matches `text`: 3 exact, 2 contains the phrase, 1 all words, 0 none. */
function matchScore(query: string, text: string): number {
  const q = query.toLowerCase().trim();
  const t = text.toLowerCase();
  if (t === q) return 3;
  if (t.includes(q)) return 2;
  const tw = new Set(words(text));
  const qw = words(query);
  return qw.length > 0 && qw.every((w) => tw.has(w)) ? 1 : 0;
}

/**
 * The screens and labelled fields that match a query, best first. A screen
 * matches on its name, aliases, data sections and contents; a field on its
 * label, path or location.
 */
export function findInApp(query: string): FindResult {
  const scored = APP_SCREENS.map((screen) => {
    const score = Math.max(
      matchScore(query, screen.name) * 4,
      ...(screen.aliases ?? []).map((a) => matchScore(query, a) * 3),
      ...(screen.data ?? []).map((d) => matchScore(query, d) * 2),
      matchScore(query, screen.holds),
      matchScore(query, screen.clickPath),
    );
    return { screen, score };
  }).filter((s) => s.score > 0);

  const fieldScored = appFields()
    .map((field) => ({
      field,
      score: Math.max(
        matchScore(query, field.label) * 3,
        matchScore(query, field.path) * 2,
        matchScore(query, field.location),
      ),
    }))
    .filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score);

  // A matched field's screen is a match too, ranked just below a direct hit.
  for (const { field, score } of fieldScored) {
    if (!field.screenId || scored.some((s) => s.screen.id === field.screenId)) continue;
    const screen = APP_SCREENS.find((s) => s.id === field.screenId);
    if (screen) scored.push({ screen, score: Math.min(score, 2) });
  }
  scored.sort((a, b) => b.score - a.score);

  const result: FindResult = {
    query,
    projectionLabVersion: APP_MAP_PROJECTIONLAB_VERSION,
    screens: scored.slice(0, MAX_SCREENS).map(({ screen }) => {
      const { locationNames: _locationNames, ...rest } = screen;
      return rest;
    }),
    fields: fieldScored.slice(0, MAX_FIELDS).map(({ field }) => field),
  };
  if (result.screens.length === 0 && result.fields.length === 0) {
    result.note =
      "Nothing matched. Read projectionlab://app-map for every screen, or try another word. " +
      `Screens: ${APP_SCREENS.map((s) => s.name).join("; ")}.`;
  }
  return result;
}
