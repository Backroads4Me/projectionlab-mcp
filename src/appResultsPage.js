/**
 * Reads ProjectionLab's own projection and Chance of Success results from the
 * app's Pinia stores, and opens the screens that make the app compute them.
 * It never calculates a result: every figure comes from a store as
 * ProjectionLab left it.
 *
 * This one function is the page code for both executors. The extension
 * passes it to `scripting.executeScript` as the injected function, and the
 * bootstrap snippet embeds its source text. Both copy only the function, not
 * its module, so everything it uses is declared inside it.
 *
 * Store names and shapes are ProjectionLab 5.0.0's (dev-docs design, section
 * 2). Any missing store or field answers APP_RESULTS_UNAVAILABLE rather than a
 * partial result.
 *
 * @param {{ method: string, params?: unknown[] }} request
 * @returns {Promise<{ ok: true, result: unknown } | { ok: false, error: { code: string, message: string } }>}
 */
export async function appResultsRequest(request) {
  const fail = (code, message) => Object.assign(new Error(message), { code });
  const unavailable = (what) =>
    fail("APP_RESULTS_UNAVAILABLE", `Projection results are not readable in this ProjectionLab version (${what}).`);
  const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const numberOrNull = (value) => (isNumber(value) ? value : null);
  // The metrics of the compact yearly table (design 3.1).
  const TABLE_METRICS = ["netWorth", "liquidNetWorth", "income", "spending", "taxes"];
  const DEFAULT_PERCENTILES = ["Top 10%", "Top 25%", "Median", "Bottom 25%", "Bottom 10%"];
  const OUTCOME_FLAGS = ["succeeded", "failed", "failedEarly", "failedMid", "failedLate", "almostFailed", "comfortable", "largeSurplus", "unknown"];

  function waitForApi(timeoutMs) {
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      const poll = () => {
        if (globalThis.projectionlabPluginAPI) return resolve(globalThis.projectionlabPluginAPI);
        if (Date.now() >= deadline) {
          return reject(fail("API_NOT_AVAILABLE", `ProjectionLab Plugin API did not appear within ${Math.round(timeoutMs / 1000)} seconds`));
        }
        setTimeout(poll, 500);
      };
      poll();
    });
  }

  function classifyError(error) {
    const known = ["API_NOT_AVAILABLE", "APP_BUSY", "APP_RESULTS_UNAVAILABLE", "RUN_IN_PROGRESS", "RUN_UNAVAILABLE"];
    if (known.includes(error?.code)) return error.code;
    const message = error instanceof Error ? error.message : String(error);
    return /api.?key|invalid key|unauthori[sz]ed|forbidden|\b401\b|\b403\b/i.test(message) ? "API_KEY_INVALID" : "UNKNOWN";
  }

  function app() {
    const vueApp = globalThis.document?.querySelector("#app")?.__vue_app__;
    const globals = vueApp?.config?.globalProperties;
    const stores = globals?.$pinia?._s;
    const router = globals?.$router;
    if (!stores || typeof stores.get !== "function") throw unavailable("no Pinia stores");
    if (!router || typeof router.push !== "function") throw unavailable("no router");
    const store = (id) => {
      const found = stores.get(id);
      if (!found) throw unavailable(`no ${id} store`);
      return found;
    };
    return { store, router };
  }

  function routePath(router) {
    const path = router.currentRoute?.value?.path;
    if (typeof path !== "string") throw unavailable("no current route");
    return path;
  }

  // Plan screens other than Plan Settings mount the projection (design 2.2).
  const isPlanScreen = (path) => path === "/plan" || (path.startsWith("/plan/") && !path.startsWith("/plan/settings"));
  const isChanceOfSuccessScreen = (path) => path === "/chance-of-success" || path.startsWith("/chance-of-success/");
  // Vuetify puts v-dialog on the active overlay itself (design section 3, "Navigation").
  const dialogOpen = () => Boolean(globalThis.document?.querySelector(".v-overlay--active.v-dialog"));

  function compareState(store) {
    const compare = store("compare");
    // No comparison state yet means Compare is off; a present one this reader
    // cannot parse is unreadable, like a missing store.
    const raw = compare.compare;
    if (raw !== null && raw !== undefined && !isObject(raw)) throw unavailable("compare state");
    const inner = isObject(raw) ? raw : {};
    return {
      comparing: compare.isComparing === true || inner.active === true,
      whatIf: compare.isWhatIf === true,
      type: typeof inner.type === "string" ? inner.type : null,
      referenceName: typeof inner.referenceName === "string" ? inner.referenceName : null,
      run: inner.simulationRun ?? null,
    };
  }

  function monteCarloStatus(store) {
    const montecarlo = store("monte-carlo").montecarlo;
    const worker = store("worker").monteCarloState;
    if (!isObject(montecarlo) || !isObject(worker) || !isObject(worker.stats)) throw unavailable("Chance of Success stores");
    if (typeof worker.running !== "boolean" || !isNumber(worker.totalTrialCount)) throw unavailable("Chance of Success run state");
    const stats = worker.stats;
    const finished = isNumber(stats.succeeded) && isNumber(stats.failed) ? stats.succeeded + stats.failed : 0;
    return {
      running: worker.running,
      completedTrials: worker.running ? numberOrNull(worker.completedTrialCount) ?? finished : finished,
      totalTrials: worker.totalTrialCount,
      runRevision: numberOrNull(montecarlo.runRevision),
      dirty: montecarlo.dirty === true,
      rerunRequired: montecarlo.rerunRequired === true,
      hasResults: Array.isArray(montecarlo.trialResults) && montecarlo.trialResults.length > 0,
    };
  }

  // The account's tier, the flag ProjectionLab's own premium gates read
  // (the account store's hasAllFeatures). A run's _meta.hasAllFeatures is
  // not that flag: the 5.0.0 build sets it to false and never updates it.
  // null when the store cannot be read.
  function accountAllFeatures(store) {
    let account;
    try {
      account = store("account");
    } catch {
      return null;
    }
    return typeof account.hasAllFeatures === "boolean" ? account.hasAllFeatures : null;
  }

  function requireAllFeaturesFlag(store) {
    const allFeatures = accountAllFeatures(store);
    if (allFeatures === null) throw unavailable("the account's features");
    return allFeatures;
  }

  function state(store, router) {
    const planStore = store("plan");
    const plan = planStore.plan;
    if (!isObject(plan) || typeof plan.id !== "string") throw unavailable("no active plan");
    const run = planStore.simulationRun;
    const compare = compareState(store);
    const path = routePath(router);
    return {
      route: path,
      planScreen: isPlanScreen(path),
      chanceOfSuccessScreen: isChanceOfSuccessScreen(path),
      dialogOpen: dialogOpen(),
      comparing: compare.comparing,
      whatIf: compare.whatIf,
      activePlan: { id: plan.id, name: typeof plan.name === "string" ? plan.name : "" },
      projection: {
        present: isObject(run),
        revision: numberOrNull(planStore.simulationRunRevision),
        allFeatures: accountAllFeatures(store),
      },
      monteCarlo: monteCarloStatus(store),
    };
  }

  // Each run's rows, checked once: the fields every result reads.
  function runRows(run) {
    if (!isObject(run) || !Array.isArray(run.data) || run.data.length === 0) throw unavailable("projection has no yearly data");
    for (const row of run.data) {
      if (!isObject(row) || !isNumber(row.calendarYear) || !isNumber(row.yearIndex) || !isObject(row.summary)) {
        throw unavailable("projection rows");
      }
    }
    return run.data;
  }

  // Chart x values are each year's yearXVal: a partial first year is
  // fractional, later years equal yearIndex.
  function rowAt(rows, x) {
    if (!isNumber(x)) return null;
    return rows.find((row) => isNumber(row.yearXVal) && Math.abs(row.yearXVal - x) < 1e-6) ?? rows.find((row) => row.yearIndex === Math.floor(x)) ?? null;
  }

  const yearOf = (row) => (row ? { year: row.calendarYear, age: numberOrNull(row.age), spouseAge: numberOrNull(row.spouseAge) } : null);

  function metricTotal(row, key) {
    const metric = row.summary[key];
    return isObject(metric) && isNumber(metric.total) ? metric.total : null;
  }

  // A category's line items: its own events and those of its nested
  // sections, as ProjectionLab's year breakdown lists them.
  function categoryItems(category) {
    const items = [];
    const visit = (node) => {
      if (!isObject(node)) return;
      if (Array.isArray(node.events)) for (const event of node.events) if (isObject(event)) items.push(event);
      if (isObject(node.sections)) for (const section of Object.values(node.sections)) visit(section);
    };
    visit(category);
    return items;
  }

  // One requested per-year field:
  // - a summary category key gives its total;
  // - "category.selector" gives the category's line items whose id equals
  //   the selector or starts with "selector:", or whose type equals it, and
  //   "category.*" gives all of them, each as ProjectionLab lists it;
  // - a row field, or a dotted path into one, gives its value.
  function fieldValue(row, field) {
    if (isObject(row.summary[field])) return metricTotal(row, field);
    const dot = field.indexOf(".");
    if (dot > 0 && isObject(row.summary[field.slice(0, dot)])) {
      const selector = field.slice(dot + 1);
      return categoryItems(row.summary[field.slice(0, dot)])
        .filter(
          (item) =>
            selector === "*" ||
            item.id === selector ||
            (typeof item.id === "string" && item.id.startsWith(`${selector}:`)) ||
            item.type === selector,
        )
        .map((item) => ({
          id: typeof item.id === "string" ? item.id : null,
          name: typeof item.name === "string" ? item.name : null,
          type: typeof item.type === "string" ? item.type : null,
          section: typeof item.section === "string" ? item.section : null,
          amount: numberOrNull(item.amount),
        }));
    }
    let value = row;
    for (const part of field.split(".")) {
      if (part === "summary" || !isObject(value) || !(part in value)) return null;
      value = value[part];
    }
    return JSON.parse(JSON.stringify(value ?? null));
  }

  function yearTable(run, options) {
    const rows = runRows(run);
    if (metricTotal(rows[0], "netWorth") === null) throw unavailable("projection net worth");
    const fields = Array.isArray(options.fields) ? options.fields.filter((field) => typeof field === "string") : [];
    const from = isNumber(options.fromYear) ? options.fromYear : -Infinity;
    const to = isNumber(options.toYear) ? options.toYear : Infinity;
    return rows
      .filter((row) => row.calendarYear >= from && row.calendarYear <= to)
      .map((row) => {
        const out = { year: row.calendarYear, age: numberOrNull(row.age), spouseAge: numberOrNull(row.spouseAge) };
        for (const key of TABLE_METRICS) out[key] = metricTotal(row, key);
        out.shortfall = numberOrNull(row.shortfall);
        for (const field of fields) {
          if (field in out) continue;
          out[field] = fieldValue(row, field);
        }
        return out;
      });
  }

  function projection(store, router, options) {
    const planStore = store("plan");
    const run = planStore.simulationRun;
    const current = state(store, router);
    if (!isObject(run)) throw fail("RUN_UNAVAILABLE", "ProjectionLab has no projection for the active plan yet.");
    const meta = run._meta;
    if (!isObject(meta)) throw unavailable("projection metadata");
    const allFeatures = requireAllFeaturesFlag(store);
    const rows = runRows(run);
    const variables = planStore.plan.variables;
    if (!isObject(variables) || typeof variables.showFutureDollars !== "boolean") throw unavailable("the plan's dollars setting");
    const cumulative = run._inflation?.cumulative;
    const outcome = isObject(run.outcome) ? run.outcome : {};
    const flags = {};
    for (const flag of OUTCOME_FLAGS) flags[flag] = outcome[flag] === true;
    const events = Array.isArray(run.notableEvents) ? run.notableEvents : [];
    const compare = compareState(store);
    let comparison = null;
    if (compare.comparing && isObject(compare.run)) {
      comparison = {
        referenceName: compare.referenceName,
        whatIf: compare.whatIf,
        type: compare.type,
        years: referenceYears(compare.run, options),
      };
    } else if (compare.comparing) {
      comparison = { referenceName: compare.referenceName, whatIf: compare.whatIf, type: compare.type, years: null };
    }
    return {
      plan: current.activePlan,
      route: current.route,
      revision: current.projection.revision,
      allFeatures,
      dollars: variables.showFutureDollars ? "future" : "today",
      noInflation: Array.isArray(cumulative) && cumulative.length > 0 && cumulative.every((value) => value === 1),
      outcome: { status: typeof outcome.status === "string" ? outcome.status : null, ...flags },
      start: yearOf(rows[0]),
      retirement: yearOf(rowAt(rows, meta.retirementYearXVal)),
      endOfPlan: yearOf(rows.find((row) => row.yearIndex === meta.endOfPlanYearIndex) ?? rows[rows.length - 1]),
      netWorthAtRetirement: numberOrNull(meta.netWorthAtRetirement),
      finalNetWorth: numberOrNull(meta.finalNetWorth),
      finalNetLegacy: numberOrNull(meta.finalNetLegacy),
      years: yearTable(run, options),
      milestones: events
        .filter((event) => isObject(event) && typeof event.name === "string")
        .map((event) => ({
          name: event.name,
          ...yearOf(rowAt(rows, isNumber(event.yearXVal) ? event.yearXVal : event.yearIndex)),
          critical: event.critical === true,
          end: event.end === true,
        })),
      compare: comparison,
    };
  }

  // A reference run not computed yet reads as no years, as when it is absent.
  function referenceYears(run, options) {
    if (!isObject(run) || !Array.isArray(run.data) || run.data.length === 0) return null;
    return yearTable(run, options);
  }

  function chanceOfSuccess(store, router, options) {
    const current = state(store, router);
    const status = current.monteCarlo;
    const base = { plan: current.activePlan, route: current.route, ...status };
    if (!requireAllFeaturesFlag(store)) return { ...base, gated: true };
    if (status.running) return { ...base, gated: false, ran: status.hasResults };
    if (!status.hasResults) return { ...base, gated: false, ran: false };
    const planStore = store("plan");
    const rows = runRows(planStore.simulationRun);
    const meta = planStore.simulationRun._meta;
    const variables = planStore.plan.variables;
    const montecarlo = store("monte-carlo").montecarlo;
    const stats = store("worker").monteCarloState.stats;
    if (!isNumber(stats.succeeded) || !isNumber(stats.failed) || stats.succeeded + stats.failed === 0) throw unavailable("Chance of Success counts");
    if (!isObject(montecarlo.percentilePlots) || !isObject(montecarlo.milestoneTable)) throw unavailable("Chance of Success results");
    const outcomes = {};
    for (const flag of OUTCOME_FLAGS) outcomes[flag] = numberOrNull(stats[flag]);

    // Which years: a requested range, else the start, retirement, end of
    // plan and every tenth year.
    const ranged = isNumber(options.fromYear) || isNumber(options.toYear);
    const from = isNumber(options.fromYear) ? options.fromYear : -Infinity;
    const to = isNumber(options.toYear) ? options.toYear : Infinity;
    const retirementRow = rowAt(rows, meta?.retirementYearXVal);
    const endRow = rows.find((row) => row.yearIndex === meta?.endOfPlanYearIndex) ?? rows[rows.length - 1];
    const wanted = (row) =>
      ranged
        ? row.calendarYear >= from && row.calendarYear <= to
        : row === rows[0] || row === retirementRow || row === endRow || row.yearIndex % 10 === 0;
    const labels = Array.isArray(options.percentiles) && options.percentiles.length > 0 ? options.percentiles : DEFAULT_PERCENTILES;
    const metricKeys = typeof options.metric === "string" ? [options.metric] : Object.keys(montecarlo.percentilePlots);
    const percentiles = {};
    for (const key of metricKeys) {
      const plot = montecarlo.percentilePlots[key];
      if (!isObject(plot) || !Array.isArray(plot.datasets)) {
        if (typeof options.metric === "string") throw fail("APP_RESULTS_UNAVAILABLE", `ProjectionLab's Chance of Success results have no "${key}" chart. Charts: ${Object.keys(montecarlo.percentilePlots).join(", ")}.`);
        throw unavailable(`percentile chart ${key}`);
      }
      const byYear = new Map();
      for (const dataset of plot.datasets) {
        if (!isObject(dataset) || typeof dataset.label !== "string" || !Array.isArray(dataset.data)) throw unavailable("percentile datasets");
        if (!labels.includes(dataset.label)) continue;
        for (const point of dataset.data) {
          const row = rowAt(rows, point?.x);
          if (!row || !wanted(row)) continue;
          if (!byYear.has(row)) byYear.set(row, { ...yearOf(row), values: {} });
          byYear.get(row).values[dataset.label] = point.inapplicable === true ? null : numberOrNull(point.y);
        }
      }
      percentiles[key] = [...byYear.values()].sort((a, b) => a.year - b.year);
    }

    const table = montecarlo.milestoneTable;
    if (!Array.isArray(table.headers) || !Array.isArray(table.items)) throw unavailable("milestone table");
    const columns = table.headers.filter((header) => isObject(header) && typeof header.value === "string" && header.value.startsWith("%-"));
    const milestones = table.items.map((item) => {
      if (!isObject(item)) throw unavailable("milestone rows");
      const years = {};
      for (const column of columns) {
        const row = rowAt(rows, item[column.value]);
        years[column.title] = row ? row.calendarYear : null;
      }
      return { name: typeof item.name === "string" ? item.name : "", occurrenceRate: numberOrNull(item.completionRate), years };
    });

    const config = {};
    if (isObject(montecarlo.lastRunConfig)) {
      for (const [key, value] of Object.entries(montecarlo.lastRunConfig)) {
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") config[key] = value;
        else if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) config[key] = [...value];
      }
    }
    const fraction = stats.succeeded / (stats.succeeded + stats.failed);
    return {
      ...base,
      gated: false,
      ran: true,
      stale: status.dirty || status.rerunRequired,
      // The page's gauge: succeeded / (succeeded + failed), rounded to two
      // places and shown as a whole percent (design 2.3).
      chanceOfSuccessPercent: Math.round(fraction * 100),
      trials: stats.succeeded + stats.failed,
      outcomes,
      dollars: isObject(variables) && typeof variables.showFutureDollars === "boolean" ? (variables.showFutureDollars ? "future" : "today") : null,
      percentiles,
      milestones,
      runConfig: config,
    };
  }

  async function openScreen(store, router, screen) {
    const path = routePath(router);
    const target = screen === "chanceOfSuccess" ? "/chance-of-success" : screen === "plan" ? "/plan/overview" : null;
    if (!target) throw fail("UNKNOWN", `Not a screen this tool opens: ${screen}`);
    const already = screen === "chanceOfSuccess" ? isChanceOfSuccessScreen(path) : isPlanScreen(path);
    if (already) return { moved: false, route: path };
    if (dialogOpen()) {
      throw fail("APP_BUSY", "A dialog is open in ProjectionLab. Ask the user to finish or close it, then try again.");
    }
    await router.push(target);
    return { moved: true, route: routePath(router) };
  }

  function startMonteCarlo(store, router) {
    const current = state(store, router);
    if (!current.chanceOfSuccessScreen) throw fail("RUN_UNAVAILABLE", "The Chance of Success screen is not open.");
    if (current.dialogOpen) throw fail("APP_BUSY", "A dialog is open in ProjectionLab. Ask the user to finish or close it, then try again.");
    if (current.monteCarlo.running) throw fail("RUN_IN_PROGRESS", "A Chance of Success run is already in progress.");
    const buttons = [...globalThis.document.querySelectorAll('button[aria-label="Run"], button[aria-label="Re-run"]')];
    const button = buttons.find((candidate) => !candidate.disabled && candidate.getClientRects().length > 0);
    if (!button) throw fail("RUN_UNAVAILABLE", "ProjectionLab's Run button is missing or disabled.");
    button.click();
    return { pressed: button.getAttribute("aria-label"), runRevisionBefore: current.monteCarlo.runRevision, plan: current.activePlan, route: current.route };
  }

  try {
    const [options = {}] = Array.isArray(request.params) ? request.params : [];
    const api = await waitForApi(15_000);
    // The same key check as every Plugin API call: without the user's key,
    // nothing is read.
    await api.validateApiKey({ key: options.key });
    const { store, router } = app();
    let result;
    if (request.method === "appState") result = state(store, router);
    else if (request.method === "openScreen") result = await openScreen(store, router, options.screen);
    else if (request.method === "getProjection") result = projection(store, router, options);
    else if (request.method === "startMonteCarlo") result = startMonteCarlo(store, router);
    else if (request.method === "getMonteCarlo") result = chanceOfSuccess(store, router, options);
    else throw new Error(`Not a wire protocol method: ${request.method}`);
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error: { code: classifyError(error), message: error instanceof Error ? error.message : String(error) } };
  }
}
